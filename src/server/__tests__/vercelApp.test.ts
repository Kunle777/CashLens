import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { ANALYST_CAUSAL_GUARDRAILS, createApiApp, formatAnalystConversationContext, isAnalystResponseGrounded, sanitizeAnalystUserHistory } from '../app.ts';
import { buildAnalystMetricEvidence, filterUngroundedAnalystClaims, normalizeGroundedAnalystEvidence, truncateAnalystProseToSentence, validateAnalystResponseGrounding } from '../analystGrounding.ts';
import { buildAnalystPromptPack, measurePromptPackBytes, resolvePromptFocus } from '../analystPromptContext.ts';
import { buildQuestionFinancialContext, retrieveScopedBusinessLedger } from '../financialContextService.ts';
import { classifyAnalystTier } from '../analystModelRouter.ts';
import { classifyAnalystIntent, formatUnavailableAnalystAnswer, isAmbiguousAnalystFollowUp, resolveAnalystQuestion } from '../deterministicAnalyst.ts';

async function withTestServer(
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('Vercel serverless Express app serves /api/health JSON without HTML or wildcard CORS', async () => {
  await withTestServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);

    const body = (await res.json()) as {
      status: string;
      service: string;
      configuredModel: string;
      fallbackModel: string;
      buildSha: string;
    };
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'cashlens-ai');
    assert.ok(body.configuredModel.startsWith('gemini-'));
    assert.ok(body.fallbackModel.startsWith('gemini-'));
    assert.match(body.buildSha, /^(unknown|[0-9a-f]{7,40})$/);
  });
});

test('AI Analyst returns an authorized deterministic financial summary when Gemini is unavailable', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await withTestServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/ai/analyst`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId: 'demo-zaria-wholesale', selectedPeriod: '30d', question: 'How much cash did I collect?' }),
      });
      assert.equal(response.status, 200);
      const body = await response.json() as { analysisSource: string; answer: string; structured: { directAnswer: string } };
      assert.equal(body.analysisSource, 'deterministic');
      assert.match(body.answer, /collected .* in cash/);
      assert.match(body.structured.directAnswer, /collected/);
    });
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
});

test('Analyst resolves a short follow-up from user history and handles thanks without a model call', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await withTestServer(async (baseUrl) => {
      const followUp = await fetch(`${baseUrl}/api/ai/analyst`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId: 'demo-zaria-wholesale', historyBusinessId: 'demo-zaria-wholesale', selectedPeriod: '30d', question: 'Okay, check it',
          history: [
            { role: 'user', text: 'Why is my cash position reducing even though sales increased?' },
            { role: 'model', text: 'An earlier answer, which is not financial evidence.' },
          ],
        }),
      });
      assert.equal(followUp.status, 200);
      const result = await followUp.json() as { analysisSource: string; answer: string };
      assert.equal(result.analysisSource, 'deterministic');
      assert.match(result.answer, /closing cash/i);

      const acknowledgement = await fetch(`${baseUrl}/api/ai/analyst`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId: 'demo-zaria-wholesale', question: 'Okay, thank you',
          history: [{ role: 'user', text: 'Why is my cash position reducing?' }],
        }),
      });
      assert.equal(acknowledgement.status, 200);
      const thanks = await acknowledgement.json() as { analysisSource: string; answer: string };
      assert.equal(thanks.analysisSource, 'acknowledgement');
      assert.match(thanks.answer, /welcome/i);
    });
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
});

test('Analyst passes only scoped prior user questions to its model context', () => {
  const submitted = [
    ...Array.from({ length: 9 }, (_, index) => ({ role: 'user' as const, text: `Previous question ${index + 1}` })),
    { role: 'model' as const, text: 'Unverified AI claim: cash fell because a named customer delayed payment.' },
  ];
  const history = sanitizeAnalystUserHistory(submitted, 'biz-one', 'biz-one');
  assert.equal(history.length, 8);
  assert.equal(history[0].text, 'Previous question 2');
  const promptContext = formatAnalystConversationContext(history);
  assert.match(promptContext, /Previous question 9/);
  assert.doesNotMatch(promptContext, /Unverified AI claim|named customer/);
  assert.deepEqual(sanitizeAnalystUserHistory(submitted, 'biz-one', 'biz-two'), []);
});

function groundingFixture() {
  return {
    referenceToday: '2026-11-24',
    resolvedPeriod: {
      label: 'November 1–24', startDate: '2026-11-01', endDate: '2026-11-24',
      comparisonPeriodLabel: 'October 1–24', comparisonStartDate: '2026-10-01', comparisonEndDate: '2026-10-24',
    },
    coreCashMetrics: {
      totalIncomeReceivedInPeriod: '₦600', recordedInvoiceSalesInPeriod: '₦1,200',
      totalExpensesPaidInPeriod: '₦900', openingCashAtPeriodStart: '₦1,000',
      closingCashAtPeriodEnd: '₦700', netCashMovementInPeriod: '-₦300',
      outstandingReceivablesTotal: '₦500', overdueReceivablesTotal: '₦200',
      outstandingPayablesTotal: '₦450', upcomingPayablesWithin30Days: '₦100',
    },
    periodOverPeriodComparison: {
      previousIncome: '₦500', incomeDelta: '+₦100', incomeDeltaPct: 20,
      recordedInvoiceSalesPrevious: '₦1,000', recordedInvoiceSalesDelta: '+₦200', recordedInvoiceSalesDeltaPct: 20,
      previousExpenses: '₦600', expenseDelta: '+₦300', expenseDeltaPct: 50,
      topCategoryChanges: [],
    },
    categoryTotals: { expenseCategories: [{ category: 'Stock purchases', totalFormatted: '₦700' }] },
  };
}

function figure(metricId: string, value: string, start = '2026-11-01', end = '2026-11-24') {
  return { metricId, label: 'untrusted model label', value, basis: 'untrusted model basis', periodStartDate: start, periodEndDate: end };
}

function answer(directAnswer: string, relevantFigures: ReturnType<typeof figure>[], explanation = '', practicalNextConsideration = '', illustrativeAssumptions = '') {
  return {
    directAnswer, relevantFigures, explanation, evidenceTransactions: [],
    missingInfoOrAssumptions: '', practicalNextConsideration, illustrativeAssumptions,
  };
}

test('Analyst grounding validates metric identity, exact values, units, periods and percentage denominators', () => {
  const context = groundingFixture();
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was $600.', [figure('cash_collections.current', '$600')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600.', [figure('cash_collections.current', '₦600')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦900.', [figure('expenses_paid.current', '₦900')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600.', [figure('cash_collections.current', '₦500')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600.', [figure('cash_collections.current', '₦600', '2026-10-26', '2026-11-24')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Expenses paid increased by 50%.', [figure('expenses_paid.change_percent', '50%')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Expenses paid increased by 60%.', [figure('expenses_paid.change_percent', '60%')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Opening cash was ₦1,000 and closing cash was ₦700.', [
    figure('opening_cash.current', '₦1,000'), figure('closing_cash.current', '₦700'),
  ]), context), true);
});

test('Analyst grounding rejects mismatched rolling-period labels and unsupported causes', () => {
  const context = groundingFixture();
  const monthly = answer('November 1–24 expenses paid were ₦900.', [figure('expenses_paid.current', '₦900')]);
  assert.equal(isAnalystResponseGrounded(monthly, context), true);
  const rolling = {
    ...context,
    resolvedPeriod: { ...context.resolvedPeriod, label: 'Last 30 Days', startDate: '2026-10-26', endDate: '2026-11-24' },
  };
  assert.equal(isAnalystResponseGrounded(answer('November expenses paid were ₦900.', [
    figure('expenses_paid.current', '₦900', '2026-10-26', '2026-11-24'),
  ]), rolling), false);
  assert.equal(isAnalystResponseGrounded(answer('Last 30 days (October 26–November 24), expenses paid were ₦900.', [
    figure('expenses_paid.current', '₦900', '2026-10-26', '2026-11-24'),
  ]), rolling), true);
  assert.equal(isAnalystResponseGrounded(answer('Stock purchases caused the cash position to fall.', []), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Expenses paid exceeded cash collected because expenses paid exceeded cash collected.', []), context), true);
});

test('CORS preflight allows same-host or explicitly configured origins and rejects untrusted origins', async () => {
  const prevAllowed = process.env.ALLOWED_ORIGINS;
  process.env.ALLOWED_ORIGINS = 'https://cashlens-prod.vercel.app';
  try {
    await withTestServer(async (baseUrl) => {
      // Allowed configured production origin
      const okPreflight = await fetch(`${baseUrl}/api/ai/weekly-insight`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://cashlens-prod.vercel.app' },
      });
      assert.equal(okPreflight.status, 204);
      assert.equal(
        okPreflight.headers.get('access-control-allow-origin'),
        'https://cashlens-prod.vercel.app'
      );
      assert.notEqual(okPreflight.headers.get('access-control-allow-origin'), '*');

      // Same-host origin
      const sameHostPreflight = await fetch(`${baseUrl}/api/health`, {
        method: 'OPTIONS',
        headers: { Origin: baseUrl },
      });
      assert.equal(sameHostPreflight.status, 204);
      assert.equal(sameHostPreflight.headers.get('access-control-allow-origin'), baseUrl);

      // Untrusted external origin
      const blocked = await fetch(`${baseUrl}/api/ai/weekly-insight`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil-site.example.com' },
      });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers.get('access-control-allow-origin'), null);
      const blockedJson = (await blocked.json()) as { code: string };
      assert.equal(blockedJson.code, 'CORS_ORIGIN_FORBIDDEN');
    });
  } finally {
    if (prevAllowed === undefined) {
      delete process.env.ALLOWED_ORIGINS;
    } else {
      process.env.ALLOWED_ORIGINS = prevAllowed;
    }
  }
});

test('Unauthenticated requests for registered businesses return 401 JSON and unknown /api routes return 404 JSON', async () => {
  await withTestServer(async (baseUrl) => {
    const authRes = await fetch(`${baseUrl}/api/ai/weekly-insight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessId: 'biz-registered-123',
        selectedPeriod: '30d',
      }),
    });
    assert.equal(authRes.status, 401);
    const authBody = (await authRes.json()) as { code: string };
    assert.equal(authBody.code, 'AUTH_REQUIRED');

    const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    assert.match(notFoundRes.headers.get('content-type') || '', /application\/json/);
    const notFoundBody = (await notFoundRes.json()) as { code: string };
    assert.equal(notFoundBody.code, 'API_NOT_FOUND');

    const rootApiRes = await fetch(`${baseUrl}/api`);
    assert.equal(rootApiRes.status, 404);
    assert.match(rootApiRes.headers.get('content-type') || '', /application\/json/);
    const rootApiBody = (await rootApiRes.json()) as { code: string };
    assert.equal(rootApiBody.code, 'API_NOT_FOUND');
  });
});

test('vercel.json routes /api and /api/* to /api/index while excluding /api from SPA index.html fallback', () => {
  const raw = fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8');
  const config = JSON.parse(raw) as {
    buildCommand: string;
    outputDirectory: string;
    functions: Record<string, { includeFiles?: string }>;
    rewrites: Array<{ source: string; destination: string }>;
  };

  assert.equal(config.buildCommand, 'npm run build');
  assert.equal(config.outputDirectory, 'dist');
  assert.equal(config.functions['api/index.ts']?.includeFiles, 'firebase-applet-config.json');

  const apiExact = config.rewrites.find((r) => r.source === '/api');
  const apiWildcard = config.rewrites.find((r) => r.source === '/api/(.*)');
  const spaFallback = config.rewrites.find((r) => r.destination === '/index.html');

  assert.equal(apiExact?.destination, '/api/index');
  assert.equal(apiWildcard?.destination, '/api/index');
  assert.ok(spaFallback);

  // Simulate SPA negative-lookahead regex check against paths
  const spaRegex = new RegExp(`^${spaFallback.source}$`);
  assert.equal(spaRegex.test('/'), true);
  assert.equal(spaRegex.test('/demo'), true);
  assert.equal(spaRegex.test('/app'), true);
  assert.equal(spaRegex.test('/api'), false);
  assert.equal(spaRegex.test('/api/health'), false);
});
test('Verified ledger claims require exact metric evidence', () => {
  const context = groundingFixture();
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was NGN 950.', [figure('cash_collections.current', 'NGN 600')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was NGN 950.', []), context), false);
});

test('Clearly marked illustrative percentages pass while unmarked invented percentages fail', () => {
  const context = groundingFixture();
  const marked = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], '',
    '', 'For example, assuming an 85% collection rate, overdue balances would clear faster.');
  assert.equal(isAnalystResponseGrounded(marked, context), true);
  const unmarked = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], '',
    '', 'An 85% collection rate would clear overdue balances faster.');
  assert.equal(isAnalystResponseGrounded(unmarked, context), false);
  const verifiedInvented = answer('Collections rose 85% this period.', [figure('cash_collections.current', 'NGN 600')]);
  assert.equal(isAnalystResponseGrounded(verifiedInvented, context), false);
  const wrongCurrency = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], '',
    '', 'For example, save $100 each week.');
  assert.equal(isAnalystResponseGrounded(wrongCurrency, context), false);
});

test('Recommendations with suggested amounts pass without becoming ledger facts', () => {
  const context = groundingFixture();
  const advised = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], '',
    'Consider setting aside NGN 50,000 weekly as a cash buffer.');
  assert.equal(isAnalystResponseGrounded(advised, context), true);
  const unmarked = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], '',
    'Pay NGN 50,000 weekly into a reserve account.');
  assert.equal(isAnalystResponseGrounded(unmarked, context), false);
  const statedAsFact = answer('You set aside NGN 50,000 this period.', [figure('cash_collections.current', 'NGN 600')]);
  assert.equal(isAnalystResponseGrounded(statedAsFact, context), false);
});

test('Excluded and flagged amounts are discussable without entering active totals', () => {
  const context = {
    ...groundingFixture(),
    excludedTransactionsInPeriod: [{
      date: '2026-11-10', counterparty: 'Self Transfer', category: 'Internal Transfer',
      account: 'Main', amount: 'NGN 120,000', reference: 'TX-9', description: 'Sweep',
      status: 'valid', exclusionReason: 'internal_transfer', inResolvedPeriod: true,
    }],
    anomaliesRequiringReview: [{
      kind: 'unusually_large', title: 'Large outflow',
      detail: 'A payment of NGN 700 exceeded the usual range.', reviewNote: 'Review before acting.',
    }],
  };
  const excluded = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')],
    'A transfer of NGN 120,000 was excluded from totals.');
  assert.equal(isAnalystResponseGrounded(excluded, context), true);
  const unmarkedExcluded = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')],
    'A transfer of NGN 120,000 moved between accounts.');
  assert.equal(isAnalystResponseGrounded(unmarkedExcluded, context), false);
  const flagged = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')],
    'Please review the flagged unusual payment of NGN 700.');
  assert.equal(isAnalystResponseGrounded(flagged, context), true);
  const metricValues = buildAnalystMetricEvidence(context).map((entry) => entry.value.replace(/[^0-9]/g, ''));
  assert.ok(!metricValues.includes('120000'));
});
async function buildPromptPackFor(question: string, history: Array<{ role: 'user' | 'model'; text: string }> = []) {
  const ledger = await retrieveScopedBusinessLedger({ businessId: 'demo-zaria-wholesale' });
  const intent = classifyAnalystIntent(question.trim());
  const safeHistory = sanitizeAnalystUserHistory(history, 'demo-zaria-wholesale', 'demo-zaria-wholesale');
  const contextQuestion = resolveAnalystQuestion(question.trim(), safeHistory);
  const { scopedContext } = buildQuestionFinancialContext({ ledger, question: contextQuestion, selectedPeriod: '30d' });
  const metricEvidence = buildAnalystMetricEvidence(scopedContext);
  const classification = classifyAnalystTier({
    question: question.trim(), resolvedQuestion: contextQuestion, intent, history: safeHistory,
    availableMetricIds: metricEvidence.map((item) => item.metricId),
  });
  const pack = buildAnalystPromptPack({ scopedContext, metricEvidence, tier: classification.tier, question: contextQuestion });
  const legacyBytes = Buffer.byteLength(JSON.stringify(scopedContext, null, 2), 'utf8')
    + Buffer.byteLength(JSON.stringify(metricEvidence), 'utf8');
  return { classification, pack, scopedContext, metricEvidence, legacyBytes, packedBytes: measurePromptPackBytes(pack) };
}

test('narrow prompt focus does not expand a bare cash question into every section', () => {
  const focus = resolvePromptFocus('Why is my cash reducing?');
  assert.equal(focus.cash, true);
  assert.equal(focus.expenses, false);
  assert.equal(focus.income, false);
  assert.equal(focus.receivables, false);
  assert.equal(focus.payables, false);
  assert.equal(focus.comparison, false);
  const collections = resolvePromptFocus('How much did I collect?');
  assert.equal(collections.income, true);
  assert.equal(collections.comparison, false);
});

test('routine brief is compact yet keeps required evidence and discloses omissions', async () => {
  const { classification, pack, metricEvidence, legacyBytes, packedBytes } = await buildPromptPackFor('How much did I collect?');
  assert.equal(classification.tier, 'routine');
  assert.ok(packedBytes < legacyBytes * 0.6, `routine ${packedBytes}b not < 60% of legacy ${legacyBytes}b`);
  assert.ok('coreCashMetrics' in pack.promptContext);
  assert.ok(pack.promptMetrics.some((item) => item.metricId === 'cash_collections.current'));
  assert.ok(!('periodOverPeriodComparison' in pack.promptContext));
  assert.ok(pack.coverageNotes.length > 0);
  assert.ok(pack.coverageNotes.some((note) => /omitted/i.test(note)));
  for (const item of pack.promptMetrics) {
    const source = metricEvidence.find((entry) => entry.metricId === item.metricId);
    assert.ok(source, `prompt metric ${item.metricId} missing from authoritative evidence`);
    assert.equal(item.value, source.value);
    assert.equal(item.periodStartDate, source.periodStartDate);
    assert.equal(item.periodEndDate, source.periodEndDate);
  }
});

test('intermediate brief keeps comparisons and cash-supporting snapshots', async () => {
  const { classification, pack, legacyBytes, packedBytes } = await buildPromptPackFor('Why is my cash position reducing?');
  assert.equal(classification.tier, 'intermediate');
  assert.ok(packedBytes < legacyBytes * 0.8, `intermediate ${packedBytes}b not < 80% of legacy ${legacyBytes}b`);
  assert.ok('periodOverPeriodComparison' in pack.promptContext);
  assert.ok('openCustomerReceivables' in pack.promptContext);
  assert.ok('openSupplierPayables' in pack.promptContext);
  assert.ok(pack.promptMetrics.some((item) => item.metricId === 'cash_collections.change_percent'));
});

test('advanced brief keeps every evidence group with consistent omitted counts', async () => {
  const { classification, pack, scopedContext, legacyBytes, packedBytes } = await buildPromptPackFor(
    'Investigate how cash flow, receivables and supplier obligations interact across the last two reporting periods.'
  );
  assert.equal(classification.tier, 'advanced');
  assert.ok(packedBytes < legacyBytes * 0.85, `advanced ${packedBytes}b not < 85% of legacy ${legacyBytes}b`);
  for (const key of ['expenseBreakdownAndEvidence', 'incomeBreakdownAndEvidence', 'periodOverPeriodComparison', 'categoryTotals', 'openCustomerReceivables', 'openSupplierPayables']) {
    assert.ok(key in pack.promptContext, `advanced brief missing ${key}`);
  }
  const expenses = pack.promptContext.expenseBreakdownAndEvidence as { largestExpenseTransactionsInPeriod: unknown[]; omittedExpenseEvidenceCount: number };
  const baseExpenses = scopedContext.expenseBreakdownAndEvidence as { largestExpenseTransactionsInPeriod: unknown[]; omittedExpenseEvidenceCount: number };
  assert.equal(
    expenses.largestExpenseTransactionsInPeriod.length + expenses.omittedExpenseEvidenceCount,
    baseExpenses.largestExpenseTransactionsInPeriod.length + baseExpenses.omittedExpenseEvidenceCount
  );
  assert.ok(pack.coverageNotes.some((note) => /totals cover all/i.test(note)) || pack.coverageNotes.length === 0);
});

test('follow-ups cannot resolve across business boundaries', () => {
  const crossBusiness = sanitizeAnalystUserHistory(
    [{ role: 'user' as const, text: 'What are my biggest expenses?' }], 'biz-one', 'biz-two');
  assert.deepEqual(crossBusiness, []);
  assert.equal(isAmbiguousAnalystFollowUp('Like what?', crossBusiness), true);
  const sameBusiness = sanitizeAnalystUserHistory(
    [{ role: 'user' as const, text: 'What are my biggest expenses?' }], 'biz-one', 'biz-one');
  assert.equal(isAmbiguousAnalystFollowUp('Like what?', sameBusiness), false);
});

test('metric evidence marks snapshots and grounding rejects unsupported balance trends', () => {
  const context = groundingFixture();
  const evidence = buildAnalystMetricEvidence(context);
  const byId = new Map(evidence.map((item) => [item.metricId, item]));
  assert.equal(byId.get('receivables.total')?.kind, 'snapshot');
  assert.equal(byId.get('payables.total')?.kind, 'snapshot');
  assert.equal(byId.get('cash_collections.current')?.kind, 'period_total');
  assert.equal(byId.get('expenses_paid.change_percent')?.kind, 'period_total');
  assert.equal(isAnalystResponseGrounded(answer('Outstanding receivables increased this period.', []), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Unpaid supplier bills fell this quarter.', []), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Your payables fell due this week.', []), context), true);
});
test('month validation ignores ordinary may and march wording', () => {
  const context = groundingFixture();
  const fig = figure('cash_collections.current', '₦600');
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600 and may rise with follow-up.', [fig]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600.', [fig], 'You may want to follow up overdue invoices.'), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600 and costs march upward each week.', [fig]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('May collections improve with follow-up. Cash collected was ₦600.', [fig]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Marching costs should be reviewed for waste. Cash collected was ₦600.', [fig]), context), true);
});

test('month validation still rejects unsupported calendar-month claims', () => {
  const context = groundingFixture();
  const fig = figure('cash_collections.current', '₦600');
  assert.equal(isAnalystResponseGrounded(answer('November cash collected was ₦600.', [fig]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was ₦600 in June alone.', [fig]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('May collections were ₦600.', [fig]), context), false);
});

function evidenceItem(date: string, counterparty: string, amount: string, referenceOrNote: string) {
  return { date, counterparty, amount, referenceOrNote };
}

function evidenceFixtureContext() {
  return {
    ...groundingFixture(),
    business: { currency: 'NGN' },
    expenseBreakdownAndEvidence: {
      largestExpenseTransactionsInPeriod: [
        { date: '2026-11-10', counterparty: 'Acme Supplies', category: 'Stock', amount: '₦1,200', reference: 'TX-1', description: 'Stock purchase' },
      ],
      omittedExpenseEvidenceCount: 0,
    },
    openCustomerReceivables: [
      { customerName: 'Beta Stores', invoiceReference: 'INV-9', invoiceAmount: '₦5,000', amountPaid: '₦0', outstandingBalance: '₦5,000', dueDate: '2026-11-20', issueDate: '2026-11-01', dueDateStatus: 'overdue' },
    ],
  };
}

test('evidence validation keeps a genuine transaction citation', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-10', 'Acme Supplies', '₦1,200', 'TX-1')], context);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].referenceOrNote, 'TX-1');
  const composite = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-10', 'Acme Supplies', '₦1,200', '')], context);
  assert.equal(composite.length, 1);
  const invoice = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-20', 'Beta Stores', '₦5,000', 'INV-9')], context);
  assert.equal(invoice.length, 1);
});

test('evidence validation drops a fabricated transaction reference', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-10', 'Acme Supplies', '₦1,200', 'TX-999')], context);
  assert.equal(kept.length, 0);
});

test('evidence validation drops a real amount paired with a fabricated counterparty', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-10', 'Ghost Traders', '₦1,200', 'TX-1')], context);
  assert.equal(kept.length, 0);
});

test('evidence validation drops a real counterparty paired with a fabricated amount', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-10', 'Acme Supplies', '₦9,999', 'TX-1')], context);
  assert.equal(kept.length, 0);
});

test('evidence validation drops a citation with a mismatched date', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-11-11', 'Acme Supplies', '₦1,200', 'TX-1')], context);
  assert.equal(kept.length, 0);
});

test('evidence validation drops a transaction from another business context', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence(
    [evidenceItem('2026-01-05', 'Foreign Corp', '₦77,000', 'EXT-1')], context);
  assert.equal(kept.length, 0);
});

test('evidence validation keeps the genuine citation when mixed with a fabricated one', () => {
  const context = evidenceFixtureContext();
  const kept = normalizeGroundedAnalystEvidence([
    evidenceItem('2026-11-10', 'Acme Supplies', '₦1,200', 'TX-1'),
    evidenceItem('2026-11-10', 'Acme Supplies', '₦1,200', 'TX-999'),
  ], context);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].referenceOrNote, 'TX-1');
});

test('grounding failures report the exact failed rule as a stable reason code', () => {
  const context = groundingFixture();
  const valid = validateAnalystResponseGrounding(answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')]), context);
  assert.equal(valid.grounded, true);
  assert.equal(valid.reasonCode, null);
  const inventedAmount = validateAnalystResponseGrounding(answer('Cash collected was NGN 950.', []), context);
  assert.equal(inventedAmount.grounded, false);
  assert.equal(inventedAmount.reasonCode, 'money_value_mismatch');
  const inventedPercent = validateAnalystResponseGrounding(answer('Collections rose 85% this period.', [figure('cash_collections.current', 'NGN 600')]), context);
  assert.equal(inventedPercent.grounded, false);
  assert.equal(inventedPercent.reasonCode, 'ungrounded_percentage');
  const unknownMetric = validateAnalystResponseGrounding(answer('Cash collected was NGN 600.', [figure('cash_collections.fabricated', 'NGN 600')]), context);
  assert.equal(unknownMetric.reasonCode, 'relevant_figure_unknown_metric');
  const wrongValue = validateAnalystResponseGrounding(answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 500')]), context);
  assert.equal(wrongValue.reasonCode, 'relevant_figure_value_mismatch');
  const causal = validateAnalystResponseGrounding(answer('Stock purchases caused the cash position to fall.', []), context);
  assert.equal(causal.reasonCode, 'unsupported_causal_claim');
});
test('computed expense shares pass only when supported by deterministic evidence', () => {
  const context = {
    ...groundingFixture(),
    categoryTotals: { expenseCategories: [{ category: 'Stock purchases', totalFormatted: 'NGN 700', sharePercent: 77.8 }] },
  };
  const evidence = buildAnalystMetricEvidence(context);
  const share = evidence.find((entry) => entry.metricId === 'expense_share.current:Stock purchases');
  assert.ok(share);
  assert.equal(share.value, '77.8%');
  assert.equal(share.unit, 'percent');
  assert.equal(share.denominatorMetricId, 'expenses_paid.current');
  assert.equal(share.shareOfMetricId, 'expenses_paid.current');
  const supported = validateAnalystResponseGrounding(answer('Stock purchases were 77.8% of expenses paid.', [
    figure('expense_share.current:Stock purchases', '77.8%'),
  ]), context);
  assert.equal(supported.grounded, true);
  const inventedShare = validateAnalystResponseGrounding(answer('Stock purchases were 50% of expenses paid.', [
    figure('expense_share.current:Stock purchases', '77.8%'),
  ]), context);
  assert.equal(inventedShare.grounded, false);
  assert.equal(inventedShare.reasonCode, 'ungrounded_percentage');
  const wrongFigureValue = validateAnalystResponseGrounding(answer('Stock purchases were 77.8% of expenses paid.', [
    figure('expense_share.current:Stock purchases', '50%'),
  ]), context);
  assert.equal(wrongFigureValue.reasonCode, 'relevant_figure_value_mismatch');
  const noDenominator = {
    ...context,
    coreCashMetrics: { ...context.coreCashMetrics, totalExpensesPaidInPeriod: 'unavailable' },
  };
  const missing = validateAnalystResponseGrounding(answer('Stock purchases were 77.8% of expenses paid.', [
    figure('expense_share.current:Stock purchases', '77.8%'),
  ]), noDenominator);
  assert.equal(missing.grounded, false);
  assert.equal(missing.reasonCode, 'relevant_figure_denominator_missing');
});

test('rolling-period month protection keeps rejecting invented calendar-month figures', () => {
  const context = groundingFixture();
  const rolling = {
    ...context,
    resolvedPeriod: { ...context.resolvedPeriod, label: 'Last 30 Days', startDate: '2026-10-26', endDate: '2026-11-24' },
  };
  const invented = validateAnalystResponseGrounding(answer('November expenses paid were NGN 900.', [
    figure('expenses_paid.current', 'NGN 900', '2026-10-26', '2026-11-24'),
  ]), rolling);
  assert.equal(invented.grounded, false);
  assert.equal(invented.reasonCode, 'unsupported_month_label');
  const ordinary = validateAnalystResponseGrounding(answer('Collections may rise if customers pay on time.', []), context);
  assert.equal(ordinary.grounded, true);
});
test('short explanation follow-ups inherit the previous question topic', () => {
  const fragments = ['so explain', 'please explain', 'explain please', 'and explain', 'explain', 'So explain?'];
  for (const fragment of fragments) {
    assert.equal(classifyAnalystIntent(fragment), 'explanation');
    const resolved = resolveAnalystQuestion(fragment, [{ role: 'user', text: 'What are my largest expenses?' }]);
    assert.match(resolved, /recorded expenses and spending/);
    assert.notEqual(resolved, fragment);
  }
  const receivables = resolveAnalystQuestion('so explain', [{ role: 'user', text: 'Show my receivables.' }]);
  assert.match(receivables, /customers with unpaid invoices/);
  assert.equal(resolveAnalystQuestion('so explain'), 'so explain');
});

test('short explanation follow-ups never cross business boundaries', () => {
  const fragments = ['so explain', 'please explain', 'explain please', 'and explain'];
  for (const fragment of fragments) {
    const scoped = sanitizeAnalystUserHistory(
      [{ role: 'user', text: 'What are my largest expenses?' }], 'biz-two', 'biz-one'
    );
    assert.deepEqual(scoped, []);
    assert.equal(resolveAnalystQuestion(fragment, scoped), fragment);
  }
  const sameBusiness = sanitizeAnalystUserHistory(
    [{ role: 'user', text: 'What are my largest expenses?' }], 'biz-one', 'biz-one'
  );
  assert.match(resolveAnalystQuestion('so explain', sameBusiness), /recorded expenses and spending/);
});

test('existing comparison, recommendation, receivables, payables and cash-movement intents are unchanged', () => {
  assert.equal(classifyAnalystIntent('Compare this month with last month.'), 'comparison');
  assert.equal(classifyAnalystIntent('How can I improve this?'), 'recommendations');
  assert.equal(classifyAnalystIntent('Show my receivables.'), 'receivables');
  assert.equal(classifyAnalystIntent('What do I owe suppliers?'), 'payables');
  assert.equal(classifyAnalystIntent('Explain my cash movement.'), 'explanation');
  assert.equal(classifyAnalystIntent('What are my largest expenses?'), 'expenses');
});

test('a resolved explanation follow-up keeps expense evidence in the routine brief', async () => {
  const { pack } = await buildPromptPackFor('so explain', [
    { role: 'user', text: 'What are my largest expenses?' },
  ]);
  assert.ok('categoryTotals' in pack.promptContext);
  assert.ok(pack.promptMetrics.some((item) => item.metricId.startsWith('expense_share.current:')));
  assert.ok(pack.promptMetrics.some((item) => item.metricId.startsWith('expense_category.current:')));
});
test('grounding accepts natural verb phrasings when amounts exactly match evidence', () => {
  const context = groundingFixture();
  assert.equal(isAnalystResponseGrounded(answer('You collected NGN 600 in cash during the period.', [figure('cash_collections.current', 'NGN 600')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('You received NGN 600 in cash during the period.', [figure('cash_collections.current', 'NGN 600')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('You spent NGN 900 during the period.', [figure('expenses_paid.current', 'NGN 900')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Your spending was NGN 900 during the period.', [figure('expenses_paid.current', 'NGN 900')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Your sales were NGN 1,200 during the period.', [figure('invoice_sales.current', 'NGN 1,200')]), context), true);
});

test('natural verb phrasings never validate invented amounts', () => {
  const context = groundingFixture();
  assert.equal(isAnalystResponseGrounded(answer('You collected NGN 950 in cash during the period.', [figure('cash_collections.current', 'NGN 600')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('You spent NGN 950 during the period.', [figure('expenses_paid.current', 'NGN 900')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Your sales were NGN 9,900 during the period.', [figure('invoice_sales.current', 'NGN 1,200')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('You spent NGN 600 during the period.', [figure('cash_collections.current', 'NGN 600')]), context), false);
});

test('money rejections distinguish missing attribution, value mismatch, and missing citation', () => {
  const context = groundingFixture();
  const unattributed = validateAnalystResponseGrounding(answer('The total comes to NGN 600.', [figure('cash_collections.current', 'NGN 600')]), context);
  assert.equal(unattributed.grounded, false);
  assert.equal(unattributed.reasonCode, 'money_missing_attribution');
  const mismatch = validateAnalystResponseGrounding(answer('Cash collected was NGN 950.', [figure('cash_collections.current', 'NGN 600')]), context);
  assert.equal(mismatch.grounded, false);
  assert.equal(mismatch.reasonCode, 'money_value_mismatch');
  const uncited = validateAnalystResponseGrounding(answer('Cash collected was NGN 600.', []), context);
  assert.equal(uncited.grounded, false);
  assert.equal(uncited.reasonCode, 'money_missing_citation');
});

test('generic totals stay insufficient while specified total phrasings validate', () => {
  const context = groundingFixture();
  assert.equal(isAnalystResponseGrounded(answer('The total comes to NGN 600.', [figure('cash_collections.current', 'NGN 600')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Total collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Total spent was NGN 900.', [figure('expenses_paid.current', 'NGN 900')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Overall spending was NGN 900.', [figure('expenses_paid.current', 'NGN 900')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Total sales were NGN 1,200.', [figure('invoice_sales.current', 'NGN 1,200')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Total collected was NGN 900.', [figure('expenses_paid.current', 'NGN 900')]), context), false);
});

test('signed money amounts keep their sign through parsing and comparison', () => {
  const context = groundingFixture();
  const naira = String.fromCharCode(0x20a6);
  const unicodeMinus = String.fromCharCode(0x2212);
  assert.equal(isAnalystResponseGrounded(answer('Net cash movement was -NGN 300.', [figure('cash_movement.current', '-' + naira + '300')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Net cash movement was (NGN 300).', [figure('cash_movement.current', '-NGN300')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Net cash movement was ' + unicodeMinus + 'NGN 300.', [figure('cash_movement.current', '-NGN300')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Net cash movement was -' + naira + '300.', [figure('cash_movement.current', '-NGN300')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Expenses paid were NGN 900.', [figure('expenses_paid.current', 'NGN 900')]), context), true);
  assert.equal(isAnalystResponseGrounded(answer('Expenses paid were -NGN 900.', [figure('expenses_paid.current', 'NGN 900')]), context), false);
  assert.equal(isAnalystResponseGrounded(answer('Net cash movement was (NGN 300.', [figure('cash_movement.current', '-NGN300')]), context), false);
  const zeroContext = { ...groundingFixture(), coreCashMetrics: { ...groundingFixture().coreCashMetrics, totalIncomeReceivedInPeriod: 'NGN0' } };
  assert.equal(isAnalystResponseGrounded(answer('Cash collected was NGN 0.', [figure('cash_collections.current', 'NGN0')]), zeroContext), true);
});

test('grounding validates every cited figure past the eight-item display cap', () => {
  const context = groundingFixture();
  const tenValidFigures = [
    figure('cash_collections.current', 'NGN 600'),
    figure('invoice_sales.current', 'NGN 1,200'),
    figure('expenses_paid.current', 'NGN 900'),
    figure('opening_cash.current', 'NGN 1,000'),
    figure('closing_cash.current', 'NGN 700'),
    figure('cash_movement.current', '-NGN300'),
    figure('cash_movement.shortfall', 'NGN 300'),
    figure('expense_category.current:Stock purchases', 'NGN 700'),
    figure('cash_collections.change', '+NGN 100'),
    figure('invoice_sales.change', '+NGN 200'),
  ];
  const prose = 'Here is the full breakdown for the period.';
  assert.equal(validateAnalystResponseGrounding(answer(prose, tenValidFigures), context).grounded, true);
  const invalidTenth = [...tenValidFigures.slice(0, 9), figure('invoice_sales.change', 'NGN 999')];
  const rejected = validateAnalystResponseGrounding(answer(prose, invalidTenth), context);
  assert.equal(rejected.grounded, false);
  assert.equal(rejected.reasonCode, 'relevant_figure_value_mismatch');
});

test('sentence-boundary truncation never splits a monetary claim', () => {
  assert.equal(truncateAnalystProseToSentence('Cash collected was NGN 600.', 900), 'Cash collected was NGN 600.');
  assert.equal(truncateAnalystProseToSentence('  padded  ', 900), 'padded');
  assert.equal(truncateAnalystProseToSentence(undefined, 900), '');
  // A naive slice(0, 900) would end mid-amount inside NGN 600.
  const head = 'First part ends. ';
  const padLength = 900 - head.length - 1 - 'Cash collected was NGN 60'.length;
  const text = head + 'p'.repeat(padLength) + ' Cash collected was NGN 600. Trailing sentence here.';
  assert.equal(text.slice(0, 900).endsWith('NGN 60'), true);
  assert.equal(truncateAnalystProseToSentence(text, 900), 'First part ends.');
  // Decimals never count as sentence boundaries; the fallback keeps words whole.
  assert.equal(truncateAnalystProseToSentence('Value is 77.8% today ' + 'z'.repeat(900), 100), 'Value is 77.8% today');
  // A single over-long token still respects the size limit.
  assert.equal(truncateAnalystProseToSentence('z'.repeat(1000), 100), 'z'.repeat(100));
});

test('unavailable formatter prefixes the deterministic summary with the AI notice', () => {
  const text = formatUnavailableAnalystAnswer(answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')]));
  assert.match(text, /temporarily unavailable/);
  assert.match(text, /system-generated summary/);
  assert.match(text, /Cash collected was NGN 600/);
});

test('Analyst deterministic fallback tells the user AI analysis is temporarily unavailable', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await withTestServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/ai/analyst`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId: 'demo-zaria-wholesale', selectedPeriod: '30d', question: 'How much cash did I collect?' }),
      });
      assert.equal(response.status, 200);
      const body = await response.json() as { analysisSource: string; answer: string; structured: { directAnswer: string } };
      assert.equal(body.analysisSource, 'deterministic');
      assert.match(body.answer, /AI analysis is temporarily unavailable/);
      assert.match(body.answer, /system-generated summary/);
      assert.match(body.answer, /collected .* in cash/);
      assert.match(body.structured.directAnswer, /AI analysis is temporarily unavailable/);
      assert.match(body.structured.directAnswer, /collected/);
    });
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
});

test('causal guardrails ban invented explanations and require observation wording', () => {
  const text = ANALYST_CAUSAL_GUARDRAILS.join(' ');
  assert.ok(ANALYST_CAUSAL_GUARDRAILS.length >= 3);
  assert.match(text, /because/);
  assert.match(text, /due to/);
  assert.match(text, /caused by/);
  assert.match(text, /observation/);
  assert.match(text, /do not establish/);
  assert.match(text, /uncertainty/);
  assert.match(text, /three layers/);
  assert.match(text, /established fact/);
  for (const line of ANALYST_CAUSAL_GUARDRAILS) assert.ok(line.length > 0);
});

test('claim filter retains valid statements while dropping one unsupported causal sentence', () => {
  const context = groundingFixture();
  const bad = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], 'Collections held steady this period because a named customer delayed payment.');
  assert.equal(validateAnalystResponseGrounding(bad, context).grounded, false);
  assert.equal(validateAnalystResponseGrounding(bad, context).reasonCode, 'unsupported_causal_claim');
  const filtered = filterUngroundedAnalystClaims(bad, context);
  if (!filtered.answer) assert.fail('expected surviving answer');
  assert.equal(filtered.removedClaims, 1);
  assert.deepEqual(filtered.removedReasonCodes, ['unsupported_causal_claim']);
  assert.equal(filtered.reasonCode, null);
  assert.equal(filtered.answer.directAnswer, 'Cash collected was NGN 600.');
  assert.doesNotMatch(filtered.answer.explanation, /delayed payment/);
  assert.equal(validateAnalystResponseGrounding(filtered.answer, context).grounded, true);
});

test('claim filter drops an unsupported figure while keeping valid claims', () => {
  const context = groundingFixture();
  const bad = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600'), figure('expenses_paid.current', 'NGN 111')]);
  assert.equal(validateAnalystResponseGrounding(bad, context).reasonCode, 'relevant_figure_value_mismatch');
  const filtered = filterUngroundedAnalystClaims(bad, context);
  if (!filtered.answer) assert.fail('expected surviving answer');
  assert.equal(filtered.removedClaims, 1);
  assert.deepEqual(filtered.removedReasonCodes, ['relevant_figure_value_mismatch']);
  assert.equal(filtered.answer.relevantFigures.length, 1);
  assert.equal(filtered.answer.relevantFigures[0].metricId, 'cash_collections.current');
  assert.equal(validateAnalystResponseGrounding(filtered.answer, context).grounded, true);
});

test('claim filter returns null when no claims are safely retainable', () => {
  const context = groundingFixture();
  const bad = answer('Stock purchases caused the cash position to fall.', []);
  const filtered = filterUngroundedAnalystClaims(bad, context);
  assert.equal(filtered.answer, null);
  assert.equal(filtered.reasonCode, 'unsupported_causal_claim');
  assert.equal(filtered.removedClaims, 1);
});

test('claim filter drops an uncited money sentence while keeping cited claims', () => {
  const context = groundingFixture();
  const bad = answer('Cash collected was NGN 600. Expenses paid were NGN 900.', [figure('cash_collections.current', 'NGN 600')]);
  assert.equal(validateAnalystResponseGrounding(bad, context).reasonCode, 'money_missing_citation');
  const filtered = filterUngroundedAnalystClaims(bad, context);
  if (!filtered.answer) assert.fail('expected surviving answer');
  assert.deepEqual(filtered.removedReasonCodes, ['money_missing_citation']);
  assert.equal(filtered.answer.directAnswer, 'Cash collected was NGN 600.');
  assert.doesNotMatch(filtered.answer.directAnswer, /Expenses paid/);
  assert.equal(validateAnalystResponseGrounding(filtered.answer, context).grounded, true);
});

test('claim filter preserves evidence and never weakens strict validation', () => {
  const context = groundingFixture();
  const tx = { date: '2026-11-06', counterparty: 'Test', amount: 'NGN 100', referenceOrNote: 'X' };
  const bad = { ...answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], 'Collections held steady because suppliers raised prices.'), evidenceTransactions: [tx] };
  assert.equal(validateAnalystResponseGrounding(bad, context).grounded, false);
  const filtered = filterUngroundedAnalystClaims(bad, context);
  if (!filtered.answer) assert.fail('expected surviving answer');
  assert.deepEqual(filtered.answer.evidenceTransactions, [tx]);
  assert.equal(filtered.answer.relevantFigures.length, 1);
  assert.equal(validateAnalystResponseGrounding(filtered.answer, context).grounded, true);
  assert.equal(validateAnalystResponseGrounding(bad, context).reasonCode, 'unsupported_causal_claim');
});

test('claim filter removes multiple unsupported sentences across passes', () => {
  const context = groundingFixture();
  const bad = answer('Cash collected was NGN 600.', [figure('cash_collections.current', 'NGN 600')], 'Expenses rose because suppliers raised prices. Sales fell because customers delayed payment.');
  const filtered = filterUngroundedAnalystClaims(bad, context);
  if (!filtered.answer) assert.fail('expected surviving answer');
  assert.equal(filtered.removedClaims, 2);
  assert.deepEqual(filtered.removedReasonCodes, ['unsupported_causal_claim', 'unsupported_causal_claim']);
  assert.equal(filtered.answer.explanation, '');
  assert.equal(validateAnalystResponseGrounding(filtered.answer, context).grounded, true);
});

test('production Analyst entry point makes exactly one provider attempt and never falls back', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'invalid-key-for-single-attempt-test';
  const infos: string[] = [];
  const warns: string[] = [];
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.info = ((...args: unknown[]) => { infos.push(args.map(String).join(' ')); }) as typeof console.info;
  console.warn = ((...args: unknown[]) => { warns.push(args.map(String).join(' ')); }) as typeof console.warn;
  console.error = ((...args: unknown[]) => { warns.push(args.map(String).join(' ')); }) as typeof console.error;
  try {
    await withTestServer(async (baseUrl) => {
      const response = await fetch(baseUrl + '/api/ai/analyst', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId: 'demo-zaria-wholesale', selectedPeriod: '30d', question: 'How much cash did I collect?' }),
      });
      assert.equal(response.status, 200);
      const body = await response.json() as { analysisSource: string; answer: string };
      assert.equal(body.analysisSource, 'deterministic');
      assert.match(body.answer, /temporarily unavailable/);
    });
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
    console.error = originalError;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
  const attempts = infos.filter((line) => line.includes('[Analyst] Model attempt'));
  assert.equal(attempts.length, 1);
  assert.match(attempts[0], /gemini-3\.1-flash-lite/);
  const everything = [...infos, ...warns].join('\n');
  assert.equal(everything.includes('Fallback activated'), false);
  assert.equal(everything.includes('gemini-3.5'), false);
  assert.equal(everything.includes('gemini-3.8'), false);
});

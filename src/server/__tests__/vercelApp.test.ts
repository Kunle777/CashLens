import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createApiApp, formatAnalystConversationContext, isAnalystResponseGrounded, sanitizeAnalystUserHistory } from '../app.ts';
import { buildAnalystMetricEvidence, normalizeGroundedAnalystEvidence } from '../analystGrounding.ts';
import { buildAnalystPromptPack, measurePromptPackBytes, resolvePromptFocus } from '../analystPromptContext.ts';
import { buildQuestionFinancialContext, retrieveScopedBusinessLedger } from '../financialContextService.ts';
import { routeAnalystModel } from '../analystModelRouter.ts';
import { getAnalystModelConfig } from '../geminiClient.ts';
import { classifyAnalystIntent, isAmbiguousAnalystFollowUp, resolveAnalystQuestion } from '../deterministicAnalyst.ts';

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
    };
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'cashlens-ai');
    assert.ok(body.configuredModel.startsWith('gemini-'));
    assert.ok(body.fallbackModel.startsWith('gemini-'));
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
  const route = routeAnalystModel({
    question: question.trim(), resolvedQuestion: contextQuestion, intent, history: safeHistory,
    availableMetricIds: metricEvidence.map((item) => item.metricId), models: getAnalystModelConfig({}),
  });
  const pack = buildAnalystPromptPack({ scopedContext, metricEvidence, tier: route.tier, question: contextQuestion });
  const legacyBytes = Buffer.byteLength(JSON.stringify(scopedContext, null, 2), 'utf8')
    + Buffer.byteLength(JSON.stringify(metricEvidence), 'utf8');
  return { route, pack, scopedContext, metricEvidence, legacyBytes, packedBytes: measurePromptPackBytes(pack) };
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
  const { route, pack, metricEvidence, legacyBytes, packedBytes } = await buildPromptPackFor('How much did I collect?');
  assert.equal(route.tier, 'routine');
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
  const { route, pack, legacyBytes, packedBytes } = await buildPromptPackFor('Why is my cash position reducing?');
  assert.equal(route.tier, 'intermediate');
  assert.ok(packedBytes < legacyBytes * 0.8, `intermediate ${packedBytes}b not < 80% of legacy ${legacyBytes}b`);
  assert.ok('periodOverPeriodComparison' in pack.promptContext);
  assert.ok('openCustomerReceivables' in pack.promptContext);
  assert.ok('openSupplierPayables' in pack.promptContext);
  assert.ok(pack.promptMetrics.some((item) => item.metricId === 'cash_collections.change_percent'));
});

test('advanced brief keeps every evidence group with consistent omitted counts', async () => {
  const { route, pack, scopedContext, legacyBytes, packedBytes } = await buildPromptPackFor(
    'Investigate how cash flow, receivables and supplier obligations interact across the last two reporting periods.'
  );
  assert.equal(route.tier, 'advanced');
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
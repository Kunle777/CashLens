import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createApiApp, formatAnalystConversationContext, isAnalystResponseGrounded, sanitizeAnalystUserHistory } from '../app.ts';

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

function answer(directAnswer: string, relevantFigures: ReturnType<typeof figure>[], explanation = '') {
  return {
    directAnswer, relevantFigures, explanation, evidenceTransactions: [],
    missingInfoOrAssumptions: '', practicalNextConsideration: '',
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

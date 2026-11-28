import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createApiApp, isAnalystResponseGrounded } from '../app.ts';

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

test('Analyst grounding rejects unsupported financial values and causal claims', () => {
  const baseAnswer = {
    directAnswer: 'Cash expenses paid were ₦900.',
    relevantFigures: [{ label: 'Expenses', value: '₦900', basis: 'Verified current period' }],
    explanation: 'Recorded collections were lower than recorded expenses.',
    evidenceTransactions: [],
    missingInfoOrAssumptions: 'Based on authorized ledger records.',
    practicalNextConsideration: 'Consider the figures carefully.',
  };
  const context = { coreCashMetrics: { totalExpensesPaidInPeriod: '₦900', totalIncomeReceivedInPeriod: '₦600' } };
  assert.equal(isAnalystResponseGrounded(baseAnswer, context), true);
  assert.equal(isAnalystResponseGrounded({ ...baseAnswer, directAnswer: 'Cash expenses were ₦9,000.' }, context), false);
  assert.equal(isAnalystResponseGrounded({ ...baseAnswer, explanation: 'Customers delayed their payments because of poor service.' }, context), false);
  assert.equal(isAnalystResponseGrounded({
    ...baseAnswer,
    directAnswer: 'Expenses were NGN 900.',
    relevantFigures: [],
  }, context), true);
  assert.equal(isAnalystResponseGrounded({
    ...baseAnswer,
    explanation: 'Expenses increased by 80%.',
  }, context), false);
  assert.equal(isAnalystResponseGrounded({
    ...baseAnswer,
    explanation: 'This changed on 2026-10-01.',
  }, context), false);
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

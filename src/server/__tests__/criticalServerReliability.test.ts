import assert from 'node:assert/strict';
import test from 'node:test';
import type express from 'express';
import { BusinessAccessError, fetchBusinessFromFirestoreRest } from '../financialContextService';
import {
  classifyGeminiError,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODEL,
  executeGeminiWithFallback,
  executeWithRetry,
  GeminiExecutionError,
  GeminiRequestTimeoutError,
  getGeminiConfig,
} from '../geminiClient';
import { sendClassifiedGeminiError } from '../app';

function createFirestoreBusinessDoc() {
  return {
    name: 'projects/test-proj/databases/(default)/documents/businesses/biz-paginated',
    fields: {
      id: { stringValue: 'biz-paginated' },
      ownerId: { stringValue: 'owner-123' },
      name: { stringValue: 'Lagos Paginated Wholesale' },
      businessType: { stringValue: 'wholesale_distribution' },
      currency: { stringValue: 'NGN' },
      openingCashBalance: { integerValue: '500000' },
      reportingPeriod: { stringValue: '30d' },
      lowCashThreshold: { integerValue: '100000' },
      paymentTermsDays: { integerValue: '14' },
      fiscalYearStartMonth: { integerValue: '1' },
    },
  };
}

function createFirestoreTxDoc(idx: number) {
  return {
    name: `projects/test-proj/databases/(default)/documents/businesses/biz-paginated/transactions/tx-${idx}`,
    fields: {
      id: { stringValue: `tx-${idx}` },
      businessId: { stringValue: 'biz-paginated' },
      date: { stringValue: '2026-11-20' },
      description: { stringValue: `Ledger entry ${idx}` },
      amount: { doubleValue: 1000 },
      type: { stringValue: idx % 2 === 0 ? 'income' : 'expense' },
      category: { stringValue: 'Sales' },
      paymentMethod: { stringValue: 'Bank Transfer' },
      account: { stringValue: 'Main Bank Account' },
      reference: { stringValue: `REF-${idx}` },
      counterparty: { stringValue: `Counterparty ${idx}` },
      status: { stringValue: 'valid' },
      source: { stringValue: 'manual' },
    },
  };
}

function createFirestoreReceivableDoc(idx: number) {
  return {
    name: `projects/test-proj/databases/(default)/documents/businesses/biz-paginated/receivables/rec-${idx}`,
    fields: {
      id: { stringValue: `rec-${idx}` },
      businessId: { stringValue: 'biz-paginated' },
      customerName: { stringValue: `Customer ${idx}` },
      invoiceReference: { stringValue: `INV-${idx}` },
      amount: { doubleValue: 25000 },
      amountPaid: { doubleValue: 0 },
      dueDate: { stringValue: '2026-12-15' },
      status: { stringValue: 'open' },
    },
  };
}

test('fetchBusinessFromFirestoreRest paginates beyond 500 transactions and deduplicates overlapping page tokens', async () => {
  const prevApiKey = process.env.FIREBASE_WEB_API_KEY;
  process.env.FIREBASE_WEB_API_KEY = 'fake-web-key';

  try {
    // 650 distinct transactions across 3 pages (plus 1 overlapping doc ID repeated between page 1 & page 2)
    const txDocsAll = Array.from({ length: 650 }, (_, i) => createFirestoreTxDoc(i + 1));
    const recDocsAll = Array.from({ length: 320 }, (_, i) => createFirestoreReceivableDoc(i + 1));

    const fetchCalls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchCalls.push(url);

      if (url.endsWith('/documents/businesses/biz-paginated')) {
        return new Response(JSON.stringify(createFirestoreBusinessDoc()), { status: 200 });
      }
      if (url.includes('identitytoolkit.googleapis.com')) {
        return new Response(
          JSON.stringify({ users: [{ localId: 'owner-123' }] }),
          { status: 200 }
        );
      }

      if (url.includes('/transactions?')) {
        assert.ok(url.includes('pageSize=300'));
        if (!url.includes('pageToken=')) {
          return new Response(
            JSON.stringify({
              documents: txDocsAll.slice(0, 300),
              nextPageToken: 'tx-page-2',
            }),
            { status: 200 }
          );
        }
        if (url.includes('pageToken=tx-page-2')) {
          return new Response(
            JSON.stringify({
              // Include tx-300 overlap to verify doc ID deduplication
              documents: [txDocsAll[299], ...txDocsAll.slice(300, 600)],
              nextPageToken: 'tx-page-3',
            }),
            { status: 200 }
          );
        }
        if (url.includes('pageToken=tx-page-3')) {
          return new Response(
            JSON.stringify({
              documents: txDocsAll.slice(600, 650),
            }),
            { status: 200 }
          );
        }
      }

      if (url.includes('/receivables?')) {
        if (!url.includes('pageToken=')) {
          return new Response(
            JSON.stringify({
              documents: recDocsAll.slice(0, 300),
              nextPageToken: 'rec-page-2',
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ documents: recDocsAll.slice(300, 320) }),
          { status: 200 }
        );
      }

      if (url.includes('/payables?')) {
        return new Response(JSON.stringify({ documents: [] }), { status: 200 });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const ledger = await fetchBusinessFromFirestoreRest(
      'biz-paginated',
      'fake-id-token',
      'owner-123',
      mockFetch
    );

    assert.equal(ledger.transactions.length, 650);
    assert.equal(ledger.receivables.length, 320);
    assert.equal(ledger.payables.length, 0);
    assert.equal(new Set(ledger.transactions.map((t) => t.id)).size, 650);
    assert.ok(fetchCalls.some((u) => u.includes('pageToken=tx-page-3')));
  } finally {
    if (prevApiKey === undefined) delete process.env.FIREBASE_WEB_API_KEY;
    else process.env.FIREBASE_WEB_API_KEY = prevApiKey;
  }
});

test('fetchBusinessFromFirestoreRest fails loudly when a paginated page fails or maxPages cap is exceeded', async () => {
  const prevApiKey = process.env.FIREBASE_WEB_API_KEY;
  process.env.FIREBASE_WEB_API_KEY = 'fake-web-key';

  try {
    // 1. Page 2 returns 503 — must throw BusinessAccessError rather than returning partial page 1
    await assert.rejects(
      () =>
        fetchBusinessFromFirestoreRest(
          'biz-paginated',
          'fake-id-token',
          'owner-123',
          async (input) => {
            const url = String(input);
            if (url.endsWith('/documents/businesses/biz-paginated')) {
              return new Response(JSON.stringify(createFirestoreBusinessDoc()), { status: 200 });
            }
            if (url.includes('/transactions?') && !url.includes('pageToken=')) {
              return new Response(
                JSON.stringify({
                  documents: [createFirestoreTxDoc(1)],
                  nextPageToken: 'page-2-fail',
                }),
                { status: 200 }
              );
            }
            if (url.includes('pageToken=page-2-fail')) {
              return new Response('Upstream Unavailable', { status: 503 });
            }
            return new Response(JSON.stringify({ documents: [] }), { status: 200 });
          }
        ),
      (err: unknown) => err instanceof BusinessAccessError && err.code === 'FIRESTORE_UNAVAILABLE'
    );

    // 2. Exceeding maxPages throws explicit FIRESTORE_PAGINATION_LIMIT_EXCEEDED error
    let pageCounter = 0;
    await assert.rejects(
      () =>
        fetchBusinessFromFirestoreRest(
          'biz-paginated',
          'fake-id-token',
          'owner-123',
          async (input) => {
            const url = String(input);
            if (url.endsWith('/documents/businesses/biz-paginated')) {
              return new Response(JSON.stringify(createFirestoreBusinessDoc()), { status: 200 });
            }
            if (url.includes('/transactions?')) {
              pageCounter += 1;
              return new Response(
                JSON.stringify({
                  documents: [createFirestoreTxDoc(pageCounter)],
                  nextPageToken: `token-${pageCounter}`,
                }),
                { status: 200 }
              );
            }
            return new Response(JSON.stringify({ documents: [] }), { status: 200 });
          },
          { maxPages: 2 }
        ),
      (err: unknown) =>
        err instanceof BusinessAccessError && err.code === 'FIRESTORE_PAGINATION_LIMIT_EXCEEDED'
    );
  } finally {
    if (prevApiKey === undefined) delete process.env.FIREBASE_WEB_API_KEY;
    else process.env.FIREBASE_WEB_API_KEY = prevApiKey;
  }
});

test('Server Gemini deadline aborts hung calls cleanly with 504 timeout and caps total execution within Vercel maxDuration', async () => {
  let abortSignalTriggered = false;
  let attempts = 0;
  const startedAt = Date.now();

  await assert.rejects(
    () =>
      executeGeminiWithFallback(
        async (_model, signal) => {
          attempts += 1;
          return await new Promise<string>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                abortSignalTriggered = true;
                reject(new GeminiRequestTimeoutError('aborted'));
              },
              { once: true }
            );
          });
        },
        {
          defaultModel: DEFAULT_GEMINI_MODEL,
          fallbackModel: DEFAULT_FALLBACK_MODEL,
          maxRetries: 5,
          baseRetryDelayMs: 1000,
          maxJitterMs: 100,
          attemptTimeoutMs: 60,
          totalDeadlineMs: 140,
        },
        {
          operation: 'shared-fallback-path',
          logger: { info: () => {}, warn: () => {}, error: () => {} },
        }
      ),
    (err: unknown) =>
      err instanceof GeminiExecutionError && err.effectiveClassified.status === 504
  );

  const elapsedMs = Date.now() - startedAt;
  assert.equal(abortSignalTriggered, true);
  assert.ok(elapsedMs < 500, `Expected bounded completion well under 500ms, got ${elapsedMs}ms`);
  assert.ok(attempts <= 3, `Expected bounded retries + single fallback, got ${attempts}`);
});

test('Retry budget defaults to 1 retry and never exceeds server cap', async () => {
  const defaultCfg = getGeminiConfig({});
  assert.equal(defaultCfg.maxRetries, 1);

  const overMaxCfg = getGeminiConfig({ GEMINI_MAX_RETRIES: '99' });
  assert.equal(overMaxCfg.maxRetries, 3);

  let callCount = 0;
  await assert.rejects(
    () =>
      executeWithRetry(
        async () => {
          callCount += 1;
          throw new Error('503 UNAVAILABLE');
        },
        {
          maxRetries: 1,
          baseRetryDelayMs: 1,
          maxJitterMs: 0,
          attemptTimeoutMs: 500,
          totalDeadlineMs: 2000,
        }
      ),
    /503/
  );
  assert.equal(callCount, 2);
});

test('AI error responses sanitize all internal configuration, model IDs, quota details, and secrets while logging diagnostics', () => {
  const capturedLogs: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const cases: Array<{ name: string; err: unknown; expectedStatus: number }> = [
      {
        name: 'missing key',
        err: new Error('GEMINI_API_KEY_MISSING in process.env'),
        expectedStatus: 503,
      },
      {
        name: 'auth error',
        err: new Error('403 PERMISSION_DENIED: API_KEY_INVALID for AIzaSySecret123'),
        expectedStatus: 403,
      },
      {
        name: 'billing error',
        err: new Error('402 Billing must be enabled on project'),
        expectedStatus: 402,
      },
      {
        name: 'zero-limit quota error',
        err: new GeminiExecutionError(
          {
            model: 'gemini-4-hydrogen',
            classified: classifyGeminiError(
              new Error('429 Quota exceeded for free_tier_requests, limit: 0, model: gemini-4-hydrogen')
            ),
            upstreamDetail: 'limit: 0 on free_tier_requests gemini-4-hydrogen',
          },
          {
            model: 'gemini-3.1-flash-lite',
            classified: classifyGeminiError(new Error('404 NOT_FOUND gemini-3.1-flash-lite')),
            upstreamDetail: '404 model not found gemini-3.1-flash-lite',
          }
        ),
        expectedStatus: 429,
      },
      {
        name: 'timeout',
        err: new GeminiRequestTimeoutError('Timed out after 9500ms on gemini-4-hydrogen'),
        expectedStatus: 504,
      },
    ];

    for (const c of cases) {
      let sentStatus = 0;
      let sentBody: Record<string, unknown> | null = null;
      const mockRes = {
        status(code: number) {
          sentStatus = code;
          return this;
        },
        json(payload: Record<string, unknown>) {
          sentBody = payload;
          return this;
        },
      } as unknown as express.Response;

      sendClassifiedGeminiError(mockRes, c.err, 'test-op');

      assert.equal(sentStatus, c.expectedStatus, `Status mismatch for ${c.name}`);
      assert.ok(sentBody);
      const serialized = JSON.stringify(sentBody);
      assert.equal(serialized.includes('GEMINI_API_KEY'), false, `${c.name} leaked env var name`);
      assert.equal(serialized.includes('Settings > Secrets'), false, `${c.name} leaked UI instructions`);
      assert.equal(serialized.includes('gemini-'), false, `${c.name} leaked internal model name`);
      assert.equal(serialized.includes('limit: 0'), false, `${c.name} leaked quota internals`);
      assert.equal(serialized.includes('primaryAttempt'), false, `${c.name} leaked diagnostics object`);
      assert.equal(serialized.includes('fallbackModel'), false, `${c.name} leaked fallback model`);
      assert.equal(serialized.includes('AIza'), false, `${c.name} leaked API key`);
      assert.deepEqual(Object.keys(sentBody).sort(), ['category', 'code', 'error', 'ok', 'retryable']);
    }

    assert.equal(capturedLogs.length, cases.length);
    assert.ok(capturedLogs.some((line) => line.includes('configuredModel')));
  } finally {
    console.error = origError;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGeminiError,
  computeBackoffDelayMs,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODEL,
  executeGeminiWithFallback,
  executeWithRetry,
  GeminiExecutionError,
  getGeminiConfig,
  isGeminiApiKeyConfigured,
} from '../geminiClient';

test('getGeminiConfig defaults to gemini-2.5-flash-lite with gemini-3.5-flash-lite fallback and respects overrides', () => {
  const defaults = getGeminiConfig({});
  assert.equal(defaults.defaultModel, DEFAULT_GEMINI_MODEL);
  assert.equal(defaults.defaultModel, 'gemini-2.5-flash-lite');
  assert.equal(defaults.fallbackModel, DEFAULT_FALLBACK_MODEL);
  assert.equal(defaults.fallbackModel, 'gemini-3.5-flash-lite');

  const overridden = getGeminiConfig({
    GEMINI_MODEL: 'gemini-2.5-flash-lite',
    GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
    GEMINI_MAX_RETRIES: '3',
  });
  assert.equal(overridden.defaultModel, 'gemini-2.5-flash-lite');
  assert.equal(overridden.fallbackModel, 'gemini-3.1-flash-lite');
  assert.equal(overridden.maxRetries, 3);

  const sanitized = getGeminiConfig({
    GEMINI_MODEL: 'AIzaSyFakeSecretValue123456',
    GEMINI_FALLBACK_MODEL: 'AQ.Ab8RN6FakeTokenValue',
  });
  assert.equal(sanitized.defaultModel, DEFAULT_GEMINI_MODEL);
  assert.equal(sanitized.fallbackModel, DEFAULT_FALLBACK_MODEL);

  const legacyEnvOverridden = getGeminiConfig({
    GEMINI_MODEL: 'gemini-4-hydrogen',
    GEMINI_FALLBACK_MODEL: 'gemini-4-argon',
  });
  assert.equal(legacyEnvOverridden.defaultModel, 'gemini-2.5-flash-lite');
  assert.equal(legacyEnvOverridden.fallbackModel, 'gemini-3.5-flash-lite');

  const explicitEnvOverride = getGeminiConfig({
    CASHLENS_GEMINI_MODEL: 'gemini-3.1-flash-lite',
    GEMINI_MODEL: 'gemini-4-hydrogen',
  });
  assert.equal(explicitEnvOverride.defaultModel, 'gemini-3.1-flash-lite');

  assert.equal(isGeminiApiKeyConfigured({}), false);
  assert.equal(isGeminiApiKeyConfigured({ GEMINI_API_KEY: 'MY_GEMINI_API_KEY' }), false);
  assert.equal(isGeminiApiKeyConfigured({ GEMINI_API_KEY: 'test-key-value' }), true);
});

test('classifyGeminiError distinguishes auth, billing, daily quota, transient 429, 503, and 404', () => {
  const authErr = classifyGeminiError({ status: 403, message: 'PERMISSION_DENIED: API_KEY_INVALID' });
  assert.equal(authErr.category, 'auth');
  assert.equal(authErr.retryable, false);
  assert.equal(authErr.shouldTryFallback, false);

  const billingErr = classifyGeminiError(new Error('402 Billing must be enabled for this project'));
  assert.equal(billingErr.category, 'billing');
  assert.equal(billingErr.retryable, false);
  assert.equal(billingErr.shouldTryFallback, false);

  const dailyQuotaErr = classifyGeminiError(
    new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for metric GenerateRequestsPerDayPerProjectPerModel')
  );
  assert.equal(dailyQuotaErr.category, 'daily_quota');
  assert.equal(dailyQuotaErr.code, 'GEMINI_DAILY_QUOTA_EXHAUSTED');
  assert.equal(dailyQuotaErr.retryable, false);
  assert.equal(dailyQuotaErr.shouldTryFallback, false);

  const zeroLimitErr = classifyGeminiError(
    new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for free_tier_requests, limit: 0')
  );
  assert.equal(zeroLimitErr.category, 'daily_quota');
  assert.equal(zeroLimitErr.retryable, false);
  assert.equal(zeroLimitErr.shouldTryFallback, true);

  const transientRateLimit = classifyGeminiError(
    new Error('429 RESOURCE_EXHAUSTED: Too Many Requests per minute')
  );
  assert.equal(transientRateLimit.category, 'rate_limit');
  assert.equal(transientRateLimit.retryable, true);
  assert.equal(transientRateLimit.shouldTryFallback, true);

  const unavailableErr = classifyGeminiError(new Error('503 UNAVAILABLE: model overloaded'));
  assert.equal(unavailableErr.category, 'transient_unavailable');
  assert.equal(unavailableErr.status, 503);
  assert.equal(unavailableErr.retryable, true);
  assert.equal(unavailableErr.shouldTryFallback, true);

  const notFoundErr = classifyGeminiError(new Error('404 NOT_FOUND: model is not found'));
  assert.equal(notFoundErr.category, 'model_not_found');
  assert.equal(notFoundErr.retryable, false);
  assert.equal(notFoundErr.shouldTryFallback, true);
});

test('computeBackoffDelayMs applies exponential backoff with bounded jitter', () => {
  const d0 = computeBackoffDelayMs(0, 400, 200, () => 0.5);
  const d1 = computeBackoffDelayMs(1, 400, 200, () => 0.5);
  assert.equal(d0, 500);
  assert.equal(d1, 900);
});

test('executeWithRetry retries transient 429/503 with bounded attempts and stops immediately on daily quota or auth', async () => {
  const recordedDelays: number[] = [];
  let transientAttempts = 0;

  const ok = await executeWithRetry(
    async () => {
      transientAttempts += 1;
      if (transientAttempts < 3) {
        throw new Error('429 Too Many Requests per minute');
      }
      return 'recovered';
    },
    {
      maxRetries: 2,
      baseRetryDelayMs: 100,
      maxJitterMs: 50,
      randomFn: () => 0,
      sleepFn: async (ms) => {
        recordedDelays.push(ms);
      },
    }
  );
  assert.equal(ok, 'recovered');
  assert.equal(transientAttempts, 3);
  assert.deepEqual(recordedDelays, [100, 200]);

  // Daily quota must NOT be retried automatically
  let dailyAttempts = 0;
  await assert.rejects(
    () =>
      executeWithRetry(
        async () => {
          dailyAttempts += 1;
          throw new Error('429 RESOURCE_EXHAUSTED: RequestsPerDay quota exceeded');
        },
        {
          maxRetries: 3,
          sleepFn: async () => {},
        }
      ),
    /RequestsPerDay/
  );
  assert.equal(dailyAttempts, 1);

  // Auth error must NOT be retried
  let authAttempts = 0;
  await assert.rejects(
    () =>
      executeWithRetry(
        async () => {
          authAttempts += 1;
          throw new Error('403 PERMISSION_DENIED: API_KEY_INVALID');
        },
        {
          maxRetries: 3,
          sleepFn: async () => {},
        }
      ),
    /API_KEY_INVALID/
  );
  assert.equal(authAttempts, 1);
});

test('executeGeminiWithFallback falls back from gemini-2.5-flash-lite to gemini-3.5-flash-lite, logs activation, and blocks auth fallback', async () => {
  const calledModels: string[] = [];
  const logs: Array<{ level: string; message: string }> = [];
  const logger = {
    info: (message: string) => logs.push({ level: 'info', message }),
    warn: (message: string) => logs.push({ level: 'warn', message }),
    error: (message: string) => logs.push({ level: 'error', message }),
  };
  const cfg = getGeminiConfig({});

  const fallbackRes = await executeGeminiWithFallback(
    async (model) => {
      calledModels.push(model);
      if (model === 'gemini-2.5-flash-lite') {
        throw new Error('503 UNAVAILABLE: Model temporarily busy');
      }
      return `ok-from-${model}`;
    },
    { ...cfg, maxRetries: 1, baseRetryDelayMs: 1, maxJitterMs: 0 },
    { sleepFn: async () => {}, operation: 'analyst', logger }
  );

  assert.deepEqual(calledModels, [
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash-lite',
    'gemini-3.5-flash-lite',
  ]);
  assert.equal(fallbackRes.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(fallbackRes.usedFallback, true);
  assert.equal(fallbackRes.result, 'ok-from-gemini-3.5-flash-lite');
  assert.ok(logs.some((l) => l.level === 'warn' && l.message.includes('Fallback activated (analyst)')));
  assert.ok(logs.some((l) => l.level === 'info' && l.message.includes('Fallback succeeded (analyst)')));

  // Auth errors must NOT attempt fallback
  const authModels: string[] = [];
  await assert.rejects(
    () =>
      executeGeminiWithFallback(
        async (model) => {
          authModels.push(model);
          throw new Error('403 API_KEY_INVALID');
        },
        cfg,
        { sleepFn: async () => {}, operation: 'health', logger }
      ),
    (err: unknown) =>
      err instanceof Error &&
      err.name === 'GeminiExecutionError' &&
      err.message.includes('authentication failed')
  );
  assert.deepEqual(authModels, ['gemini-2.5-flash-lite']);

  // If primary fails with 503 and fallback returns 404 NOT_FOUND, preserve primary 503 error
  await assert.rejects(
    () =>
      executeGeminiWithFallback(
        async (model) => {
          if (model === 'gemini-2.5-flash-lite') {
            throw new Error('503 UNAVAILABLE: experiencing high demand');
          }
          throw new Error('404 NOT_FOUND: model not available');
        },
        { ...cfg, maxRetries: 0 },
        { sleepFn: async () => {}, operation: 'weekly-insight', logger }
      ),
    (err: unknown) =>
      err instanceof GeminiExecutionError && err.effectiveClassified.status === 503
  );
  assert.ok(logs.some((l) => l.level === 'error' && l.message.includes('Fallback model failed (weekly-insight)')));
});

test('real Google 429 free_tier_requests error containing billing boilerplate triggers single fallback attempt without infinite retries', async () => {
  const realGoogle429 = {
    status: 429,
    message:
      'You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-2.5-flash-lite',
  };
  const classified = classifyGeminiError(realGoogle429);
  assert.equal(classified.category, 'daily_quota');
  assert.equal(classified.status, 429);
  assert.equal(classified.retryable, false);
  assert.equal(classified.shouldTryFallback, true);

  const called: string[] = [];
  const res = await executeGeminiWithFallback(
    async (model) => {
      called.push(model);
      if (model === 'gemini-2.5-flash-lite') throw realGoogle429;
      return 'OK-fallback';
    },
    getGeminiConfig({}),
    { sleepFn: async () => {}, logger: { info: () => {}, warn: () => {}, error: () => {} } }
  );
  assert.deepEqual(called, ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite']);
  assert.equal(res.usedFallback, true);
  assert.equal(res.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(res.result, 'OK-fallback');

  // When both primary and fallback exhaust daily quota, stop after 1 call each (never retry indefinitely)
  const bothQuotaCalls: string[] = [];
  await assert.rejects(
    () =>
      executeGeminiWithFallback(
        async (model) => {
          bothQuotaCalls.push(model);
          throw realGoogle429;
        },
        { ...getGeminiConfig({}), maxRetries: 3 },
        { sleepFn: async () => {}, logger: { info: () => {}, warn: () => {}, error: () => {} } }
      ),
    (err: unknown) =>
      err instanceof GeminiExecutionError && err.effectiveClassified.status === 429
  );
  assert.deepEqual(bothQuotaCalls, ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite']);
});

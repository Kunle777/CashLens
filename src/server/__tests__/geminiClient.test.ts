import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGeminiError,
  computeBackoffDelayMs,
  createChatMessageConfig,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODEL,
  ANALYST_MODEL,
  GeminiStructuredResponseError,
  executeGeminiWithFallback,
  executeGeminiOnce,
  getAnalystThinkingLevel,
  GeminiRequestTimeoutError,
  executeWithRetry,
  GeminiExecutionError,
  getGeminiConfig,
  isAnalystStructuredAnswer,
  isRawExtractedEntryPayload,
  isGeminiApiKeyConfigured,
  parseAnalystStructuredResponse,
  parseValidatedGeminiJson,
  getAnalystOutputTokenConfig,
  getGeminiSafeResponseMetadata,
  isThinkingEnabledForModel,
  createAttemptMetadataHolder,
  resolveAttemptDiagnosticMetadata,
} from '../geminiClient';
import { ANALYST_ADVANCED_ATTEMPT_TIMEOUT_MS, classifyAnalystTier, resolveAnalystAttemptTimeoutMs } from '../analystModelRouter.ts';

test('chat message config preserves system instruction and uses SDK JSON schema output config', () => {
  const controller = new AbortController();
  const responseSchema = {
    type: 'OBJECT' as const,
    properties: { answer: { type: 'STRING' as const } },
    required: ['answer'],
  };
  const chatConfig = createChatMessageConfig(
    {
      systemInstruction: 'Answer using the required response schema.',
      responseMimeType: 'application/json',
      responseSchema,
    },
    controller.signal
  );

  assert.equal(chatConfig.systemInstruction, 'Answer using the required response schema.');
  assert.deepEqual(chatConfig.responseJsonSchema, {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  });
  assert.equal(chatConfig.responseMimeType, 'application/json');
  assert.equal(chatConfig.responseSchema, undefined);
  assert.equal(chatConfig.abortSignal, controller.signal);
});

const validAnalystAnswer = {
  directAnswer: 'Cash received was greater than cash paid.',
  relevantFigures: [{
    metricId: 'cash_movement.current', label: 'Net movement', value: 'NGN 20', basis: 'Ledger total',
    periodStartDate: '2026-11-01', periodEndDate: '2026-11-24',
  }],
  explanation: 'Based on recorded transactions.',
  evidenceTransactions: [],
  missingInfoOrAssumptions: 'None',
  practicalNextConsideration: 'Review upcoming bills.',
};

test('structured Gemini parser accepts valid JSON', () => {
  assert.deepEqual(
    parseValidatedGeminiJson(JSON.stringify(validAnalystAnswer), isAnalystStructuredAnswer),
    validAnalystAnswer
  );
});

test('structured Gemini parser accepts a complete Markdown-fenced JSON response', () => {
  assert.deepEqual(
    parseValidatedGeminiJson(`\`\`\`json\n${JSON.stringify(validAnalystAnswer)}\n\`\`\``, isAnalystStructuredAnswer),
    validAnalystAnswer
  );
});

test('ordinary prose beginning with "This is a" is rejected without extracting embedded JSON', () => {
  assert.throws(
    () => parseValidatedGeminiJson(`This is a response: ${JSON.stringify(validAnalystAnswer)}`, isAnalystStructuredAnswer),
    GeminiStructuredResponseError
  );
});

test('truncated structured JSON is rejected as a controlled response error', () => {
  assert.throws(
    () => parseValidatedGeminiJson('{"directAnswer":"unfinished"', isAnalystStructuredAnswer),
    (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === 'malformed_json'
  );
});

test('empty model response is rejected as a controlled response error', () => {
  assert.throws(
    () => parseValidatedGeminiJson('  ', isAnalystStructuredAnswer),
    (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === 'empty_response'
  );
});

test('missing required fields and incorrect field types are rejected before answer construction', () => {
  const { practicalNextConsideration: _omitted, ...missingField } = validAnalystAnswer;
  assert.throws(() => parseValidatedGeminiJson(JSON.stringify(missingField), isAnalystStructuredAnswer), GeminiStructuredResponseError);

  const wrongType = { ...validAnalystAnswer, relevantFigures: 'NGN 20' };
  assert.throws(() => parseValidatedGeminiJson(JSON.stringify(wrongType), isAnalystStructuredAnswer), GeminiStructuredResponseError);
});

test('Analyst parser accepts minimal JSON and defaults optional response sections', () => {
  const parsed = parseAnalystStructuredResponse({
    text: JSON.stringify({ directAnswer: 'You collected NGN 100.' }),
    candidates: [{ finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 8 },
    modelVersion: 'test-model-1',
  });
  assert.deepEqual(parsed.answer, {
    directAnswer: 'You collected NGN 100.', relevantFigures: [], explanation: '',
    evidenceTransactions: [], missingInfoOrAssumptions: '', practicalNextConsideration: '',
    illustrativeAssumptions: '',
  });
  assert.deepEqual(parsed.providerMetadata, {
    finishReason: 'STOP', candidateCount: 1, promptTokenCount: 15,
    responseTokenCount: 8, modelVersion: 'test-model-1', totalOutputTokenCount: 8,
  });
});

test('Analyst parser classifies unsupported shapes, missing fields, bad types and incomplete responses', () => {
  const cases: Array<[unknown, string]> = [
    [{ text: '' }, 'empty_response'],
    [{ text: '{"directAnswer":"unfinished"', candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'incomplete_response'],
    [{ text: 'This is a plain response.' }, 'malformed_json'],
    [{ text: '[]' }, 'unsupported_response_shape'],
    [{ text: '{}' }, 'missing_required_field'],
    [{ text: '{"directAnswer":12}' }, 'invalid_field_type'],
  ];
  for (const [response, reason] of cases) {
    assert.throws(
      () => parseAnalystStructuredResponse(response),
      (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === reason
    );
  }
});

test('Analyst parser classifies every provider-blocked finish reason', () => {
  for (const finishReason of ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']) {
    assert.throws(
      () => parseAnalystStructuredResponse({
        text: '', candidates: [{ finishReason }],
      }),
      (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === 'provider_blocked_response'
    );
  }
  assert.throws(
    () => parseAnalystStructuredResponse({ text: '', promptFeedback: { blockReason: 'SAFETY' } }),
    (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === 'provider_blocked_response'
  );
});

test('conversational extraction validates required fields and rejects incorrect numeric/type fields', () => {
  const validEntry = {
    recordKind: 'transaction', type: 'income', date: '2026-11-28', dueDate: '', amount: 250,
    counterparty: 'Ade Stores', category: 'Sales', description: 'Goods sold',
    paymentMethod: 'Cash', account: 'Cash', reference: '', notes: '', linkedInvoiceId: '',
    isAmbiguous: false, missingFields: [], clarificationQuestion: '', classificationReason: 'Completed receipt.',
  };
  assert.deepEqual(
    parseValidatedGeminiJson(JSON.stringify(validEntry), isRawExtractedEntryPayload),
    validEntry
  );
  assert.throws(
    () => parseValidatedGeminiJson(JSON.stringify({ ...validEntry, amount: '250' }), isRawExtractedEntryPayload),
    GeminiStructuredResponseError
  );
  const { classificationReason: _omitted, ...missingField } = validEntry;
  assert.throws(
    () => parseValidatedGeminiJson(JSON.stringify(missingField), isRawExtractedEntryPayload),
    GeminiStructuredResponseError
  );
});

test('malformed primary response falls back to a valid response using the same schema validator', async () => {
  const models: string[] = [];
  const execution = await executeGeminiWithFallback(
    async (model) => {
      models.push(model);
      const text = model === DEFAULT_GEMINI_MODEL ? 'This is a plain text response.' : JSON.stringify(validAnalystAnswer);
      return parseAnalystStructuredResponse({ text }).answer;
    },
    { ...getGeminiConfig({}), maxRetries: 0 },
    { operation: 'analyst', logger: { info: () => {}, warn: () => {}, error: () => {} } }
  );
  assert.deepEqual(models, [DEFAULT_GEMINI_MODEL, DEFAULT_FALLBACK_MODEL]);
  assert.equal(execution.usedFallback, true);
  assert.deepEqual(execution.result, {
    ...validAnalystAnswer,
    illustrativeAssumptions: '',
  });
});

test('malformed primary and fallback responses return controlled failure and never fabricate an answer', async () => {
  const models: string[] = [];
  await assert.rejects(
    () => executeGeminiWithFallback(
      async (model) => {
        models.push(model);
        return parseValidatedGeminiJson('This is a response without valid JSON.', isAnalystStructuredAnswer);
      },
      { ...getGeminiConfig({}), maxRetries: 0 },
      { operation: 'analyst', logger: { info: () => {}, warn: () => {}, error: () => {} } }
    ),
    (error: unknown) => error instanceof GeminiExecutionError &&
      error.effectiveClassified.code === 'GEMINI_INVALID_STRUCTURED_RESPONSE' &&
      error.effectiveClassified.status === 502
  );
  assert.deepEqual(models, [DEFAULT_GEMINI_MODEL, DEFAULT_FALLBACK_MODEL]);
});

test('getGeminiConfig defaults to gemini-4-hydrogen with gemini-3.1-flash-lite fallback and respects overrides', () => {
  const defaults = getGeminiConfig({});
  assert.equal(defaults.defaultModel, DEFAULT_GEMINI_MODEL);
  assert.equal(defaults.defaultModel, 'gemini-4-hydrogen');
  assert.equal(defaults.fallbackModel, DEFAULT_FALLBACK_MODEL);
  assert.equal(defaults.fallbackModel, 'gemini-3.1-flash-lite');

  const overridden = getGeminiConfig({
    GEMINI_MODEL: 'gemini-4-hydrogen',
    GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
    GEMINI_MAX_RETRIES: '3',
  });
  assert.equal(overridden.defaultModel, 'gemini-4-hydrogen');
  assert.equal(overridden.fallbackModel, 'gemini-3.1-flash-lite');
  assert.equal(overridden.maxRetries, 3);

  const sanitized = getGeminiConfig({
    GEMINI_MODEL: 'AIzaSyFakeSecretValue123456',
    GEMINI_FALLBACK_MODEL: 'AQ.Ab8RN6FakeTokenValue',
  });
  assert.equal(sanitized.defaultModel, DEFAULT_GEMINI_MODEL);
  assert.equal(sanitized.fallbackModel, DEFAULT_FALLBACK_MODEL);

  const legacyEnvOverridden = getGeminiConfig({
    GEMINI_MODEL: 'gemini-2.5-flash-lite',
    GEMINI_FALLBACK_MODEL: 'gemini-3.5-flash-lite',
  });
  assert.equal(legacyEnvOverridden.defaultModel, 'gemini-4-hydrogen');
  assert.equal(legacyEnvOverridden.fallbackModel, 'gemini-3.1-flash-lite');

  const explicitEnvOverride = getGeminiConfig({
    CASHLENS_GEMINI_MODEL: 'gemini-3.1-flash-lite',
    GEMINI_MODEL: 'gemini-2.5-flash-lite',
  });
  assert.equal(explicitEnvOverride.defaultModel, 'gemini-3.1-flash-lite');

  assert.equal(isGeminiApiKeyConfigured({}), false);
  assert.equal(isGeminiApiKeyConfigured({ GEMINI_API_KEY: 'MY_GEMINI_API_KEY' }), false);
  assert.equal(isGeminiApiKeyConfigured({ GEMINI_API_KEY: 'test-key-value' }), true);
});

test('classifyGeminiError distinguishes auth, billing, daily quota, transient 429, 503, and 404', () => {
  const invalidStructured = classifyGeminiError(new GeminiStructuredResponseError('malformed_json'));
  assert.equal(invalidStructured.status, 502);
  assert.equal(invalidStructured.code, 'GEMINI_INVALID_STRUCTURED_RESPONSE');
  assert.equal(invalidStructured.category, 'invalid_model_response');
  assert.equal(invalidStructured.shouldTryFallback, true);
  assert.match(invalidStructured.message, /could not be validated/i);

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
  assert.equal(dailyQuotaErr.shouldTryFallback, true);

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

test('executeGeminiWithFallback falls back from gemini-4-hydrogen to gemini-3.1-flash-lite, logs activation, and blocks auth fallback', async () => {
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
      if (model === 'gemini-4-hydrogen') {
        throw new Error('503 UNAVAILABLE: Model temporarily busy');
      }
      return `ok-from-${model}`;
    },
    { ...cfg, maxRetries: 1, baseRetryDelayMs: 1, maxJitterMs: 0 },
    { sleepFn: async () => {}, operation: 'analyst', logger }
  );

  assert.deepEqual(calledModels, [
    'gemini-4-hydrogen',
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
  ]);
  assert.equal(fallbackRes.modelUsed, 'gemini-3.1-flash-lite');
  assert.equal(fallbackRes.usedFallback, true);
  assert.equal(fallbackRes.result, 'ok-from-gemini-3.1-flash-lite');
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
  assert.deepEqual(authModels, ['gemini-4-hydrogen']);

  // If primary fails with 503 and fallback returns 404 NOT_FOUND, preserve primary 503 error
  await assert.rejects(
    () =>
      executeGeminiWithFallback(
        async (model) => {
          if (model === 'gemini-4-hydrogen') {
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

test('primary timeout skips retry and preserves the protected fallback execution window', async () => {
  const calls: string[] = [];
  const cfg = {
    ...getGeminiConfig({}),
    maxRetries: 2,
    attemptTimeoutMs: 25,
    totalDeadlineMs: 500,
  };
  const result = await executeGeminiWithFallback(
    async (model) => {
      calls.push(model);
      if (model === cfg.defaultModel) return new Promise<string>(() => {});
      return 'fallback-result';
    },
    cfg,
    {
      deadlineAtMs: Date.now() + 500,
      fallbackReserveMs: 100,
      retryTimeouts: false,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    }
  );
  assert.equal(result.result, 'fallback-result');
  assert.deepEqual(calls, [cfg.defaultModel, cfg.fallbackModel]);
});

test('primary retries only when time remains outside the reserved fallback window', async () => {
  let now = 1000;
  const calls: string[] = [];
  await assert.rejects(() => executeWithRetry(
    async () => {
      calls.push('primary');
      now += 100;
      throw new Error('503 UNAVAILABLE');
    },
    {
      maxRetries: 2,
      attemptTimeoutMs: 500,
      deadlineAtMs: 1500,
      fallbackReserveMs: 250,
      nowFn: () => now,
      baseRetryDelayMs: 100,
      maxJitterMs: 0,
      sleepFn: async () => { now += 100; },
    }
  ));
  assert.equal(calls.length, 1);
});

test('fallback timeout is bounded and insufficient remaining time prevents another model call', async () => {
  const cfg = { ...getGeminiConfig({}), maxRetries: 0, attemptTimeoutMs: 20, totalDeadlineMs: 500 };
  const models: string[] = [];
  await assert.rejects(() => executeGeminiWithFallback(
    async (model) => {
      models.push(model);
      if (model === cfg.defaultModel) throw new Error('429 Too Many Requests per minute');
      return new Promise<string>(() => {});
    },
    cfg,
    { deadlineAtMs: Date.now() + 250, logger: { info: () => {}, warn: () => {}, error: () => {} } }
  ), (error: unknown) => error instanceof GeminiExecutionError && error.fallbackFailure?.classified.category === 'timeout');
  assert.deepEqual(models, [cfg.defaultModel, cfg.fallbackModel]);

  const noBudgetModels: string[] = [];
  await assert.rejects(() => executeGeminiWithFallback(
    async (model) => { noBudgetModels.push(model); return 'unexpected'; },
    cfg,
    { deadlineAtMs: Date.now() + 30, logger: { info: () => {}, warn: () => {}, error: () => {} } }
  ));
  assert.deepEqual(noBudgetModels, []);
});

test('real Google 429 free_tier_requests error containing billing boilerplate triggers single fallback attempt without infinite retries', async () => {
  const realGoogle429 = {
    status: 429,
    message:
      'You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-4-hydrogen',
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
      if (model === 'gemini-4-hydrogen') throw realGoogle429;
      return 'OK-fallback';
    },
    getGeminiConfig({}),
    { sleepFn: async () => {}, logger: { info: () => {}, warn: () => {}, error: () => {} } }
  );
  assert.deepEqual(called, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  assert.equal(res.usedFallback, true);
  assert.equal(res.modelUsed, 'gemini-3.1-flash-lite');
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
  assert.deepEqual(bothQuotaCalls, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
});

const analystEvidenceIds = [
  'cash_collections.current', 'invoice_sales.current', 'expenses_paid.current',
  'receivables.total', 'payables.total', 'closing_cash.current',
];

test('Analyst tier classifier assigns routine, intermediate and advanced tiers with reasons', () => {
  const routine = classifyAnalystTier({ question: 'How much did I collect?', intent: 'sales_and_collections', availableMetricIds: analystEvidenceIds });
  assert.deepEqual([routine.tier, routine.reason], ['routine', 'routine_lookup']);
  const intermediate = classifyAnalystTier({ question: 'Why is my cash position reducing?', intent: 'cash_flow', availableMetricIds: analystEvidenceIds });
  assert.deepEqual([intermediate.tier, intermediate.reason], ['intermediate', 'reasoning_intent']);
  const advanced = classifyAnalystTier({
    question: 'Investigate how cash flow, receivables and supplier obligations changed across the last two periods.',
    intent: 'cash_flow', availableMetricIds: analystEvidenceIds,
  });
  assert.deepEqual([advanced.tier, advanced.reason], ['advanced', 'multi_period']);
});

test('short recommendations inherit previous topic and classify to intermediate tier', () => {
  const route = classifyAnalystTier({
    question: 'How can I improve this?', resolvedQuestion: 'Give practical ways to improve cash flow.',
    intent: 'recommendations', history: [{ role: 'user', text: 'Why is my cash position reducing?' }],
    availableMetricIds: analystEvidenceIds,
  });
  assert.equal(route.tier, 'intermediate');
  assert.equal(route.reason, 'reasoning_intent');
});

test('Analyst uses gemini-3.1-flash-lite as its only model', () => {
  assert.equal(ANALYST_MODEL, 'gemini-3.1-flash-lite');
});

test('single-attempt execution makes exactly one provider attempt and surfaces the original failure', async () => {
  const attempts: string[] = [];
  const result = await executeGeminiOnce(async (model) => {
    attempts.push(model);
    return 'grounded answer';
  }, ANALYST_MODEL, 
{ operation: 'analyst', logger: { info: () => {}, warn: () => {}, error: () => {} } }
);
  assert.deepEqual(attempts, [ANALYST_MODEL]);
  assert.equal(result.modelUsed, ANALYST_MODEL);
  assert.equal(result.configuredModel, ANALYST_MODEL);
  assert.equal(result.result, 'grounded answer');
  for (const reason of ['malformed_json', 'grounding_validation_failed', 'provider_blocked_response'] as const) {
    const calls: string[] = [];
    await assert.rejects(
      () => executeGeminiOnce(async (model) => {
        calls.push(model);
        throw new GeminiStructuredResponseError(reason);
      }, ANALYST_MODEL, 
{ operation: 'analyst', logger: { info: () => {}, warn: () => {}, error: () => {} } }
),
      (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === reason
    );
    assert.deepEqual(calls, [ANALYST_MODEL]);
  }
});

test('single-attempt execution never retries or falls back on 429, 503 or timeout failures', async () => {
  const failures = [
    new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for free_tier_requests'),
    new Error('503 UNAVAILABLE: model overloaded'),
    new GeminiRequestTimeoutError('attempt timed out'),
    new GeminiStructuredResponseError('incomplete_response'),
    new Error('401 UNAUTHENTICATED: API key not valid'),
  ];
  for (const failure of failures) {
    const calls: string[] = [];
    const events: Array<{ outcome: string; model: string }> = [];
    await assert.rejects(
      () => executeGeminiOnce(async (model) => {
        calls.push(model);
        throw failure;
      }, ANALYST_MODEL, {
        operation: 'analyst',
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        onAttemptDiagnostic: (event) => { events.push(event); },
      }),
      (error: unknown) => error === failure
    );
    assert.deepEqual(calls, [ANALYST_MODEL]);
    assert.equal(events.length, 1);
    assert.equal(events[0].outcome, 'failure');
    assert.equal(events[0].model, ANALYST_MODEL);
  }
});

test('model-scoped quota skips retries and proceeds directly to the configured fallback', async () => {
  const calls: string[] = [];
  const result = await executeGeminiWithFallback(async (model) => {
    calls.push(model);
    if (calls.length === 1) throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for free_tier_requests, model: gemini-3.5-flash');
    return 'fallback completed';
  }, {
    ...getGeminiConfig({}), defaultModel: 'gemini-3.5-flash',
    fallbackModel: 'gemini-3.8-flash', maxRetries: 3,
  }, { maxRetries: 0, operation: 'weekly-insight' });
  assert.deepEqual(calls, ['gemini-3.5-flash', 'gemini-3.8-flash']);
  assert.equal(result.result, 'fallback completed');
});
test('thinking tokens are extracted independently from candidate output tokens', () => {
  const withThinking = getGeminiSafeResponseMetadata({
    candidates: [{ finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10500, candidatesTokenCount: 985, thoughtsTokenCount: 215 },
  });
  assert.deepEqual(withThinking, {
    finishReason: 'STOP', candidateCount: 1, promptTokenCount: 10500,
    responseTokenCount: 985, thinkingTokenCount: 215, totalOutputTokenCount: 1200,
  });
  const withoutThinking = getGeminiSafeResponseMetadata({
    candidates: [{ finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 40 },
  });
  assert.equal(withoutThinking.thinkingTokenCount, undefined);
  assert.equal(withoutThinking.totalOutputTokenCount, 40);
});

test('MAX_TOKENS with thinking consumption is classified as an incomplete response', () => {
  let captured: GeminiStructuredResponseError | undefined;
  assert.throws(
    () => parseAnalystStructuredResponse({
      text: '{"directAnswer":"partial answer',
      candidates: [{ finishReason: 'MAX_TOKENS' }],
      usageMetadata: { promptTokenCount: 10500, candidatesTokenCount: 985, thoughtsTokenCount: 215 },
    }),
    (error: unknown) => {
      if (error instanceof GeminiStructuredResponseError) captured = error;
      return error instanceof GeminiStructuredResponseError && error.reason === 'incomplete_response';
    }
  );
  const metadata = captured?.providerMetadata;
  assert.equal(metadata?.thinkingTokenCount, 215);
  assert.equal(metadata?.responseTokenCount, 985);
  assert.equal(metadata?.totalOutputTokenCount, 1200);
});

test('analyst output token budgets are tier-specific and safely clamped', () => {
  assert.deepEqual(getAnalystOutputTokenConfig({}), { routine: 1600, intermediate: 2000, advanced: 2500 });
  assert.deepEqual(getAnalystOutputTokenConfig({
    GEMINI_ANALYST_ROUTINE_MAX_OUTPUT_TOKENS: '1800',
    GEMINI_ANALYST_INTERMEDIATE_MAX_OUTPUT_TOKENS: 'not-a-number',
    GEMINI_ANALYST_ADVANCED_MAX_OUTPUT_TOKENS: '50',
  }), { routine: 1800, intermediate: 2000, advanced: 256 });
  assert.equal(getAnalystOutputTokenConfig({ GEMINI_ANALYST_ADVANCED_MAX_OUTPUT_TOKENS: '99999' }).advanced, 8192);
});

test('thinking level applies to Gemini 3/4 families and honors the disabled-models list', () => {
  assert.equal(isThinkingEnabledForModel('gemini-3.1-flash-lite'), true);
  assert.equal(isThinkingEnabledForModel('gemini-3.5-flash'), true);
  assert.equal(isThinkingEnabledForModel('gemini-3.8-flash'), true);
  assert.equal(isThinkingEnabledForModel('gemini-4-hydrogen'), true);
  assert.equal(isThinkingEnabledForModel('gemini-2.0-flash'), false);
  assert.equal(isThinkingEnabledForModel('unknown-model'), false);
  assert.equal(isThinkingEnabledForModel('gemini-3.5-flash', { GEMINI_THINKING_DISABLED_MODELS: 'gemini-3.5-flash' }), false);
  assert.equal(isThinkingEnabledForModel('gemini-3.1-flash-lite', { GEMINI_THINKING_DISABLED_MODELS: 'GEMINI-3.5-FLASH, other-model' }), true);
});

test('attempt metadata holder isolates provider metadata between attempts', () => {
  const first = createAttemptMetadataHolder();
  const second = createAttemptMetadataHolder();
  assert.equal(first.get(), undefined);
  first.set({ modelVersion: 'gemini-3.1-flash-lite', candidateCount: 1 });
  assert.equal(second.get(), undefined);
  assert.deepEqual(resolveAttemptDiagnosticMetadata(undefined, first), { modelVersion: 'gemini-3.1-flash-lite', candidateCount: 1 });
  assert.deepEqual(
    resolveAttemptDiagnosticMetadata({ modelVersion: 'gemini-3.5-flash', candidateCount: 1 }, first),
    { modelVersion: 'gemini-3.5-flash', candidateCount: 1 }
  );
  first.reset();
  assert.equal(first.get(), undefined);
  assert.equal(resolveAttemptDiagnosticMetadata(undefined, first), undefined);
});

test('a fallback timeout never inherits the previous attempt provider metadata', async () => {
  const holder = createAttemptMetadataHolder();
  const events: Array<{ model: string; outcome: string; failureCategory?: string; providerMetadata?: { modelVersion?: string } }> = [];
  await assert.rejects(
    () => executeGeminiWithFallback(
      async (model) => {
        holder.reset();
        if (model === 'gemini-3.1-flash-lite') {
          holder.set({ modelVersion: 'gemini-3.1-flash-lite', candidateCount: 1, responseTokenCount: 120 });
          throw new GeminiStructuredResponseError('grounding_validation_failed', {
            modelVersion: 'gemini-3.1-flash-lite', candidateCount: 1, responseTokenCount: 120,
          });
        }
        throw new Error('503 UNAVAILABLE: model overloaded');
      },
      { ...getGeminiConfig({}), defaultModel: 'gemini-3.1-flash-lite', fallbackModel: 'gemini-3.5-flash', maxRetries: 0 },
      {
        maxRetries: 0, operation: 'analyst', retryTimeouts: false,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        onAttemptDiagnostic: (event) => {
          events.push({ ...event, providerMetadata: resolveAttemptDiagnosticMetadata(event.providerMetadata, holder) });
        },
      }
    ),
    (error) => error instanceof GeminiExecutionError
  );
  assert.equal(events.length, 2);
  assert.equal(events[0].model, 'gemini-3.1-flash-lite');
  assert.equal(events[0].providerMetadata?.modelVersion, 'gemini-3.1-flash-lite');
  assert.equal(events[1].model, 'gemini-3.5-flash');
  assert.equal(events[1].outcome, 'failure');
  assert.equal(events[1].failureCategory, 'transient_unavailable');
  assert.equal(events[1].providerMetadata, undefined);
});
test('comparison questions classify to at least the intermediate tier while lookups stay routine', () => {
  const routine = classifyAnalystTier({ question: 'Show my receivables.', intent: 'receivables', availableMetricIds: analystEvidenceIds });
  assert.equal(routine.tier, 'routine');
  const comparison = classifyAnalystTier({ question: 'Compare income and expenses.', intent: 'comparison', availableMetricIds: analystEvidenceIds });
  assert.equal(comparison.tier, 'intermediate');
  assert.equal(comparison.reason, 'reasoning_intent');
  const monthCompare = classifyAnalystTier({ question: 'Compare this month with last month.', intent: 'comparison', availableMetricIds: analystEvidenceIds });
  assert.equal(monthCompare.tier, 'advanced');
  assert.equal(monthCompare.reason, 'multi_period');
  const advancedCompare = classifyAnalystTier({
    question: 'Investigate how cash flow, receivables and supplier obligations changed across the last two periods.',
    intent: 'comparison', availableMetricIds: analystEvidenceIds,
  });
  assert.equal(advancedCompare.tier, 'advanced');
});

test('single-attempt grounding rejections carry the exact reason code on the only diagnostic event', async () => {
  const events: Array<{ model: string; outcome: string; failureReasonCode?: string; groundingReasonCode?: string }> = [];
  await assert.rejects(
    () => executeGeminiOnce(
      async (_model) => {
        throw new GeminiStructuredResponseError('grounding_validation_failed', {
          modelVersion: 'gemini-3.1-flash-lite', candidateCount: 1, responseTokenCount: 120,
        }, 'ungrounded_percentage');
      },
      ANALYST_MODEL,
      {
        operation: 'analyst',
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        onAttemptDiagnostic: (event) => {
          events.push(event);
        },
      }
    ),
    (error: unknown) => error instanceof GeminiStructuredResponseError && error.reason === 'grounding_validation_failed'
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].model, ANALYST_MODEL);
  assert.equal(events[0].failureReasonCode, 'grounding_validation_failed');
  assert.equal(events[0].groundingReasonCode, 'ungrounded_percentage');
});

test('Analyst parser keeps the full figure list for validation and truncates prose at sentence boundaries', () => {
  const figures = Array.from({ length: 12 }, (_, index) => ({
    metricId: 'cash_collections.current', label: `figure ${index}`, value: 'NGN 600',
    basis: 'test', periodStartDate: '2026-11-01', periodEndDate: '2026-11-24',
  }));
  const head = 'First part ends. ';
  const padLength = 900 - head.length - 1 - 'Cash collected was NGN 60'.length;
  const directAnswer = head + 'p'.repeat(padLength) + ' Cash collected was NGN 600. Trailing sentence here.';
  const parsed = parseAnalystStructuredResponse({
    text: JSON.stringify({ directAnswer, relevantFigures: figures }),
    candidates: [{ finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 8 },
    modelVersion: 'test-model-1',
  });
  assert.equal(parsed.answer.relevantFigures.length, 12);
  assert.equal(parsed.answer.directAnswer, 'First part ends.');
});

test('advanced Analyst attempts receive a 15s timeout capped by the execution budget', () => {
  assert.equal(ANALYST_ADVANCED_ATTEMPT_TIMEOUT_MS, 15000);
  assert.equal(resolveAnalystAttemptTimeoutMs('advanced', 9500, 23000), 15000);
  assert.equal(resolveAnalystAttemptTimeoutMs('advanced', 9500, 8000), 7500);
  assert.equal(resolveAnalystAttemptTimeoutMs('routine', 9500, 23000), 9500);
  assert.equal(resolveAnalystAttemptTimeoutMs('intermediate', 9500, 23000), 9500);
  assert.equal(resolveAnalystAttemptTimeoutMs('routine', 9500, 8000), 7500);
  for (const tier of ['routine', 'intermediate', 'advanced'] as const) {
    for (const remaining of [23000, 12000, 8000, 1000]) {
      const capped = resolveAnalystAttemptTimeoutMs(tier, 9500, remaining);
      assert.ok(capped <= Math.max(1, remaining - 500));
    }
  }
});

test('Analyst thinking uses the supported MINIMAL level unless disabled', () => {
  assert.equal(getAnalystThinkingLevel('gemini-3.1-flash-lite', {}), 'MINIMAL');
  assert.equal(getAnalystThinkingLevel('gemini-3.1-flash-lite', { GEMINI_THINKING_DISABLED_MODELS: 'gemini-3.1-flash-lite' }), null);
  assert.equal(getAnalystThinkingLevel('gemini-2.0-flash', {}), null);
});

test('attempt diagnostics honor an explicit thinking-level label', async () => {
  const events: Array<{ thinkingLevel: string; outcome: string }> = [];
  await executeWithRetry(async () => 'ok', {
    maxRetries: 0, modelName: 'gemini-3.1-flash-lite', thinkingLevelLabel: 'MINIMAL',
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    onAttemptDiagnostic: (event) => { events.push(event); },
  });
  await assert.rejects(
    () => executeWithRetry(async () => { throw new Error('503 UNAVAILABLE: x'); }, {
      maxRetries: 0, modelName: 'gemini-3.1-flash-lite', thinkingLevelLabel: 'MINIMAL',
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      onAttemptDiagnostic: (event) => { events.push(event); },
    }),
    () => true
  );
  assert.deepEqual(events.map((entry) => [entry.outcome, entry.thinkingLevel]), [['success', 'MINIMAL'], ['failure', 'MINIMAL']]);
});

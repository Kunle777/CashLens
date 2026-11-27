import { GoogleGenAI } from '@google/genai';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

export interface GeminiRuntimeConfig {
  defaultModel: string;
  fallbackModel: string;
  maxRetries: number;
  baseRetryDelayMs: number;
  maxJitterMs: number;
}

const VALID_GEMINI_MODEL_PATTERN = /^gemini-[a-z0-9.-]{2,60}$/i;
const LEGACY_OVERRIDDEN_MODELS = new Set([
  'gemini-4-argon',
  'gemini-2.5-flash-lite',
  'gemini-3.5-flash-lite',
]);

function sanitizeGeminiModelId(
  raw: string | undefined,
  fallback: string,
  ignoreLegacyOverrides = false
): string {
  const trimmed = (raw || '').trim();
  if (trimmed && VALID_GEMINI_MODEL_PATTERN.test(trimmed)) {
    if (ignoreLegacyOverrides && LEGACY_OVERRIDDEN_MODELS.has(trimmed.toLowerCase())) {
      return fallback;
    }
    return trimmed;
  }
  return fallback;
}

export function getGeminiConfig(env: NodeJS.ProcessEnv = process.env): GeminiRuntimeConfig {
  const explicitOverride = sanitizeGeminiModelId(env.CASHLENS_GEMINI_MODEL, '');
  const configuredPrimary =
    explicitOverride ||
    sanitizeGeminiModelId(env.GEMINI_MODEL, DEFAULT_GEMINI_MODEL, true);
  const configuredFallback = sanitizeGeminiModelId(
    env.GEMINI_FALLBACK_MODEL,
    DEFAULT_FALLBACK_MODEL,
    true
  );
  const rawMaxRetries = Number(env.GEMINI_MAX_RETRIES);
  const maxRetries =
    Number.isFinite(rawMaxRetries) && rawMaxRetries >= 0 && rawMaxRetries <= 5
      ? Math.trunc(rawMaxRetries)
      : 2;

  return {
    defaultModel: configuredPrimary,
    fallbackModel: configuredFallback,
    maxRetries,
    baseRetryDelayMs: 450,
    maxJitterMs: 350,
  };
}

export function isGeminiApiKeyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export function getGeminiClient(env: NodeJS.ProcessEnv = process.env): GoogleGenAI {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export type GeminiErrorCategory =
  | 'missing_key'
  | 'auth'
  | 'billing'
  | 'daily_quota'
  | 'rate_limit'
  | 'transient_unavailable'
  | 'model_not_found'
  | 'bad_request'
  | 'upstream_error';

export interface ClassifiedGeminiError {
  status: number;
  code: string;
  category: GeminiErrorCategory;
  message: string;
  retryable: boolean;
  shouldTryFallback: boolean;
}

function extractErrorText(err: unknown): { status: number | null; text: string } {
  if (!err || typeof err !== 'object') {
    return { status: null, text: String(err ?? '') };
  }
  const anyErr = err as Record<string, unknown>;
  const statusCandidate =
    typeof anyErr.status === 'number'
      ? anyErr.status
      : typeof anyErr.statusCode === 'number'
        ? anyErr.statusCode
        : null;

  const parts: string[] = [];
  if (err instanceof Error && err.message) parts.push(err.message);
  if (typeof anyErr.code === 'string' || typeof anyErr.code === 'number') {
    parts.push(String(anyErr.code));
  }
  if (anyErr.errorDetails) {
    try {
      parts.push(JSON.stringify(anyErr.errorDetails));
    } catch {
      // ignore serialization failure
    }
  }
  if (parts.length === 0) {
    try {
      parts.push(JSON.stringify(err));
    } catch {
      parts.push(String(err));
    }
  }
  return { status: statusCandidate, text: parts.join(' | ') };
}

/**
 * Classifies Gemini API errors cleanly so:
 * - Auth & billing errors are distinguished from rate limits.
 * - Daily quota exhaustion is NOT retried automatically.
 * - Transient 429 RPM/TPM rate limits and 503 unavailability use bounded backoff + jitter.
 */
export function classifyGeminiError(err: unknown): ClassifiedGeminiError {
  const { status, text } = extractErrorText(err);
  const lower = text.toLowerCase();

  if (text.includes('GEMINI_API_KEY_MISSING')) {
    return {
      status: 503,
      code: 'GEMINI_API_KEY_MISSING',
      category: 'missing_key',
      message:
        'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      retryable: false,
      shouldTryFallback: false,
    };
  }

  // Authentication errors (invalid/missing/unauthorized API key)
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated') ||
    (status === 400 && lower.includes('api key'))
  ) {
    return {
      status: 403,
      code: 'GEMINI_AUTH_ERROR',
      category: 'auth',
      message:
        'Gemini API authentication failed. Please verify GEMINI_API_KEY in Settings > Secrets.',
      retryable: false,
      shouldTryFallback: false,
    };
  }

  // Quota / Rate Limit (429 / RESOURCE_EXHAUSTED) — evaluate BEFORE generic "billing" text matching
  // because Google 429 quota messages include "please check your plan and billing details".
  const isQuotaOrRateLimit =
    status === 429 ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit') ||
    lower.includes('quota');

  if (isQuotaOrRateLimit) {
    const isZeroLimit =
      lower.includes('limit: 0') ||
      lower.includes('quota_limit_value":"0"') ||
      lower.includes('"limit":0');
    const isModelFreeTierQuota =
      lower.includes('free_tier_requests') ||
      (lower.includes('quota exceeded for metric') && lower.includes('model:'));
    const isDailyExhausted =
      lower.includes('perday') ||
      lower.includes('per_day') ||
      lower.includes('requestsperday') ||
      lower.includes('generaterequestsperday') ||
      lower.includes('tokensperday') ||
      lower.includes('daily quota') ||
      lower.includes('quota exceeded for metric') ||
      isZeroLimit ||
      isModelFreeTierQuota;

    if (isDailyExhausted) {
      const canFallback = isZeroLimit || isModelFreeTierQuota;
      return {
        status: 429,
        code: 'GEMINI_DAILY_QUOTA_EXHAUSTED',
        category: 'daily_quota',
        message: isZeroLimit
          ? 'This model is not enabled on the current free-tier quota (limit: 0). Switching to fallback or updating plan is required.'
          : isModelFreeTierQuota
            ? 'The primary Gemini model reached its free-tier request limit. Fallback model handling was triggered.'
            : 'Gemini API daily quota has been exhausted. Requests are paused until the daily quota resets.',
        retryable: false,
        shouldTryFallback: canFallback,
      };
    }

    return {
      status: 429,
      code: 'GEMINI_RATE_LIMIT',
      category: 'rate_limit',
      message: 'Gemini API rate limit reached temporarily. Please wait a moment and try again.',
      retryable: true,
      shouldTryFallback: true,
    };
  }

  // Billing / payment / account-level suspension errors
  if (
    status === 402 ||
    lower.includes('billing') ||
    lower.includes('payment required') ||
    lower.includes('delinquent') ||
    lower.includes('spend cap') ||
    lower.includes('account is not active')
  ) {
    return {
      status: 402,
      code: 'GEMINI_BILLING_ERROR',
      category: 'billing',
      message:
        'Gemini API billing or plan issue detected. Check billing and quota status for your API key in Settings > Secrets.',
      retryable: false,
      shouldTryFallback: false,
    };
  }

  // Model not found / unsupported (404) -> safe to try fallback model
  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('is not found for api version') ||
    lower.includes('model not found')
  ) {
    return {
      status: 404,
      code: 'GEMINI_MODEL_NOT_FOUND',
      category: 'model_not_found',
      message: 'The configured Gemini model was not found or is unavailable for this API key.',
      retryable: false,
      shouldTryFallback: true,
    };
  }

  // Transient 5xx / UNAVAILABLE / DEADLINE_EXCEEDED
  if (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    status === 504 ||
    lower.includes('503') ||
    lower.includes('502') ||
    lower.includes('unavailable') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('overloaded') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout')
  ) {
    return {
      status: 503,
      code: 'GEMINI_TEMPORARILY_UNAVAILABLE',
      category: 'transient_unavailable',
      message:
        'The AI model is temporarily busy due to high demand. Please try again in a moment.',
      retryable: true,
      shouldTryFallback: true,
    };
  }

  // Validation / Bad Request (400)
  if (status === 400 || lower.includes('invalid_argument')) {
    return {
      status: 400,
      code: 'GEMINI_BAD_REQUEST',
      category: 'bad_request',
      message: 'The AI request could not be processed due to invalid input parameters.',
      retryable: false,
      shouldTryFallback: false,
    };
  }

  return {
    status: 500,
    code: 'GEMINI_UPSTREAM_ERROR',
    category: 'upstream_error',
    message: 'Failed to generate AI financial analysis. Please try again.',
    retryable: false,
    shouldTryFallback: false,
  };
}

export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs = 450,
  maxJitterMs = 350,
  randomFn: () => number = Math.random
): number {
  const exponential = baseDelayMs * Math.pow(2, attempt);
  const jitter = Math.floor(Math.max(0, Math.min(1, randomFn())) * maxJitterMs);
  return exponential + jitter;
}

export interface GeminiLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

export interface RetryExecutionOptions {
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxJitterMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  operation?: string;
  logger?: GeminiLogger;
}

/**
 * Executes a single-model Gemini operation with bounded exponential backoff + jitter
 * strictly for transient 429 rate-limit and 503 unavailability errors.
 * Daily quota exhaustion, auth, and billing errors fail fast without retrying.
 */
export async function executeWithRetry<T>(
  fn: () => Promise<T>,
  options: RetryExecutionOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseRetryDelayMs ?? 450;
  const maxJitterMs = options.maxJitterMs ?? 350;
  const sleepFn = options.sleepFn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const randomFn = options.randomFn ?? Math.random;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const classified = classifyGeminiError(err);
      if (!classified.retryable || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxJitterMs, randomFn);
      await sleepFn(delayMs);
    }
  }
  throw lastErr;
}

export interface GeminiExecutionResult<T> {
  result: T;
  modelUsed: string;
  usedFallback: boolean;
  configuredModel: string;
  fallbackModel: string;
}

export interface GeminiFailureInfo {
  model: string;
  classified: ClassifiedGeminiError;
  upstreamDetail: string;
}

export class GeminiExecutionError extends Error {
  primaryFailure: GeminiFailureInfo;
  fallbackFailure?: GeminiFailureInfo;
  effectiveClassified: ClassifiedGeminiError;

  constructor(
    primaryFailure: GeminiFailureInfo,
    fallbackFailure?: GeminiFailureInfo
  ) {
    const effective =
      fallbackFailure && fallbackFailure.classified.category !== 'model_not_found'
        ? fallbackFailure.classified
        : primaryFailure.classified;
    super(effective.message);
    this.name = 'GeminiExecutionError';
    this.primaryFailure = primaryFailure;
    this.fallbackFailure = fallbackFailure;
    this.effectiveClassified = effective;
  }
}

function sanitizeUpstreamDetail(err: unknown): string {
  const { text } = extractErrorText(err);
  return text.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]').slice(0, 400);
}

/**
 * Runs a Gemini API call using the configured primary model (`gemini-4-hydrogen` by default),
 * retrying transient 429/503 errors with bounded exponential backoff + jitter, and falling back
 * to `gemini-3.1-flash-lite` if the primary remains rate-limited/unavailable/not-found/zero-limit.
 */
export async function executeGeminiWithFallback<T>(
  runForModel: (modelName: string) => Promise<T>,
  config: GeminiRuntimeConfig = getGeminiConfig(),
  retryOptions: RetryExecutionOptions = {}
): Promise<GeminiExecutionResult<T>> {
  const effectiveMaxRetries = retryOptions.maxRetries ?? config.maxRetries;
  const operation = retryOptions.operation ?? 'gemini-request';
  const logger: GeminiLogger = retryOptions.logger ?? console;

  try {
    const result = await executeWithRetry(() => runForModel(config.defaultModel), {
      ...retryOptions,
      maxRetries: effectiveMaxRetries,
      baseRetryDelayMs: retryOptions.baseRetryDelayMs ?? config.baseRetryDelayMs,
      maxJitterMs: retryOptions.maxJitterMs ?? config.maxJitterMs,
    });
    return {
      result,
      modelUsed: config.defaultModel,
      usedFallback: false,
      configuredModel: config.defaultModel,
      fallbackModel: config.fallbackModel,
    };
  } catch (primaryErr) {
    const classified = classifyGeminiError(primaryErr);
    const primaryFailure: GeminiFailureInfo = {
      model: config.defaultModel,
      classified,
      upstreamDetail: sanitizeUpstreamDetail(primaryErr),
    };
    const hasDistinctFallback =
      Boolean(config.fallbackModel) && config.fallbackModel !== config.defaultModel;

    if (!classified.shouldTryFallback || !hasDistinctFallback) {
      logger.warn(
        `[Gemini] Primary model failed without fallback (${operation}): model="${config.defaultModel}", code=${classified.code}, category=${classified.category}, status=${classified.status}.`
      );
      throw new GeminiExecutionError(primaryFailure);
    }

    logger.warn(
      `[Gemini] Fallback activated (${operation}): primary="${config.defaultModel}" failed (code=${classified.code}, category=${classified.category}, status=${classified.status}); attempting fallback="${config.fallbackModel}".`
    );

    try {
      // Try fallback model with at most 1 transient retry so we never retry indefinitely
      const result = await executeWithRetry(() => runForModel(config.fallbackModel), {
        ...retryOptions,
        maxRetries: Math.min(1, effectiveMaxRetries),
        baseRetryDelayMs: retryOptions.baseRetryDelayMs ?? config.baseRetryDelayMs,
        maxJitterMs: retryOptions.maxJitterMs ?? config.maxJitterMs,
      });

      logger.info(
        `[Gemini] Fallback succeeded (${operation}): activeModel="${config.fallbackModel}", primary="${config.defaultModel}".`
      );

      return {
        result,
        modelUsed: config.fallbackModel,
        usedFallback: true,
        configuredModel: config.defaultModel,
        fallbackModel: config.fallbackModel,
      };
    } catch (fallbackErr) {
      const fallbackFailure: GeminiFailureInfo = {
        model: config.fallbackModel,
        classified: classifyGeminiError(fallbackErr),
        upstreamDetail: sanitizeUpstreamDetail(fallbackErr),
      };
      logger.error(
        `[Gemini] Fallback model failed (${operation}): primary="${config.defaultModel}" (${primaryFailure.classified.code}, status=${primaryFailure.classified.status}), fallback="${config.fallbackModel}" (${fallbackFailure.classified.code}, status=${fallbackFailure.classified.status}).`
      );
      throw new GeminiExecutionError(primaryFailure, fallbackFailure);
    }
  }
}

import { GoogleGenAI, ThinkingLevel, type GenerateContentConfig } from '@google/genai';
import type { AnalystGroundingReasonCode } from '../types/finance.ts';
import { truncateAnalystProseToSentence } from './analystGrounding.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
/** The only model the Analyst may use. Every request category shares this model; the Analyst has no fallback model. */
export const ANALYST_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 9500;
export const DEFAULT_TOTAL_DEADLINE_MS = 22000;

/**
 * The GenAI chat SDK replaces its chat-level config with this per-message config.
 * Preserve the prompt/schema while adding the per-attempt abort signal.
 */
export function createChatMessageConfig(
  chatConfig: GenerateContentConfig,
  signal: AbortSignal
): GenerateContentConfig {
  const config: GenerateContentConfig = { ...chatConfig, abortSignal: signal };
  if (chatConfig.responseSchema) {
    const normalizeSchema = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(normalizeSchema);
      if (!isObject(value)) return value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [
        key,
        key === 'type' && typeof item === 'string' ? item.toLowerCase() : normalizeSchema(item),
      ]));
    };
    config.responseJsonSchema = normalizeSchema(chatConfig.responseSchema);
    config.responseMimeType = 'application/json';
    delete config.responseSchema;
  }
  return config;
}

export class GeminiStructuredResponseError extends Error {
  readonly code = 'GEMINI_INVALID_STRUCTURED_RESPONSE';
  readonly status = 502;

  constructor(
    readonly reason:
      | 'malformed_json'
      | 'empty_response'
      | 'missing_required_field'
      | 'invalid_field_type'
      | 'unsupported_response_shape'
      | 'incomplete_response'
      | 'schema_validation_failed'
      | 'grounding_validation_failed'
      | 'provider_blocked_response',
    readonly providerMetadata?: GeminiSafeResponseMetadata,
    /** Privacy-safe grounding rule code; set only when reason is grounding_validation_failed. */
    readonly groundingReasonCode?: AnalystGroundingReasonCode
  ) {
    super(`Gemini structured response rejected: ${reason}`);
    this.name = 'GeminiStructuredResponseError';
  }
}

export interface GeminiSafeResponseMetadata {
  finishReason?: string;
  blockReason?: string;
  modelVersion?: string;
  candidateCount?: number;
  promptTokenCount?: number;
  responseTokenCount?: number;
  thinkingTokenCount?: number;
  totalOutputTokenCount?: number;
}

const SAFE_PROVIDER_REASONS = new Set([
  'STOP', 'MAX_TOKENS', 'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT',
  'SPII', 'OTHER', 'FINISH_REASON_UNSPECIFIED', 'BLOCKED_REASON_UNSPECIFIED',
]);

function totalOutputTokens(usage: Record<string, unknown>): number | undefined {
  const candidates = typeof usage.candidatesTokenCount === 'number' && Number.isFinite(usage.candidatesTokenCount)
    ? usage.candidatesTokenCount : undefined;
  const thinking = typeof usage.thoughtsTokenCount === 'number' && Number.isFinite(usage.thoughtsTokenCount)
    ? usage.thoughtsTokenCount : undefined;
  if (candidates === undefined && thinking === undefined) return undefined;
  return (candidates ?? 0) + (thinking ?? 0);
}

export function getGeminiSafeResponseMetadata(response: unknown): GeminiSafeResponseMetadata {
  const root = isObject(response) ? response : {};
  const candidates = Array.isArray(root.candidates) ? root.candidates : [];
  const first = isObject(candidates[0]) ? candidates[0] : {};
  const promptFeedback = isObject(root.promptFeedback) ? root.promptFeedback : {};
  const usage = isObject(root.usageMetadata) ? root.usageMetadata : {};
  const safeReason = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const normalized = value.toUpperCase().slice(0, 40);
    return SAFE_PROVIDER_REASONS.has(normalized) ? normalized : 'OTHER';
  };
  const numeric = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  return {
    ...(safeReason(first.finishReason) ? { finishReason: safeReason(first.finishReason) } : {}),
    ...(safeReason(promptFeedback.blockReason) ? { blockReason: safeReason(promptFeedback.blockReason) } : {}),
    ...(typeof root.modelVersion === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(root.modelVersion)
      ? { modelVersion: root.modelVersion }
      : {}),
    candidateCount: candidates.length,
    ...(numeric(usage.promptTokenCount) !== undefined ? { promptTokenCount: numeric(usage.promptTokenCount) } : {}),
    ...(numeric(usage.candidatesTokenCount) !== undefined ? { responseTokenCount: numeric(usage.candidatesTokenCount) } : {}),
    ...(numeric(usage.thoughtsTokenCount) !== undefined ? { thinkingTokenCount: numeric(usage.thoughtsTokenCount) } : {}),
    ...(totalOutputTokens(usage) !== undefined ? { totalOutputTokenCount: totalOutputTokens(usage) } : {}),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasStringFields(value: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((field) => typeof value[field] === 'string');
}

export function isAnalystStructuredAnswer(value: unknown): value is {
  directAnswer: string;
  relevantFigures: Array<{ label: string; value: string; basis: string }>;
  explanation: string;
  evidenceTransactions: Array<{ date: string; counterparty: string; amount: string; referenceOrNote: string }>;
  missingInfoOrAssumptions: string;
  practicalNextConsideration: string;
} {
  if (!isObject(value) || !hasStringFields(value, [
    'directAnswer', 'explanation', 'missingInfoOrAssumptions', 'practicalNextConsideration',
  ])) return false;
  if (!(value.directAnswer as string).trim()) return false;
  if (!Array.isArray(value.relevantFigures) || !value.relevantFigures.every((item) =>
    isObject(item) && hasStringFields(item, ['label', 'value', 'basis'])
  )) return false;
  return Array.isArray(value.evidenceTransactions) && value.evidenceTransactions.every((item) =>
    isObject(item) && hasStringFields(item, ['date', 'counterparty', 'amount', 'referenceOrNote'])
  );
}

export function isRawExtractedEntryPayload(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  if (!['transaction', 'receivable', 'payable', 'estimate'].includes(String(value.recordKind))) return false;
  if (value.type !== 'income' && value.type !== 'expense') return false;
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount)) return false;
  if (typeof value.isAmbiguous !== 'boolean' || !Array.isArray(value.missingFields) ||
    !value.missingFields.every((item) => typeof item === 'string')) return false;
  return hasStringFields(value, [
    'date', 'dueDate', 'counterparty', 'category', 'description', 'paymentMethod', 'account',
    'reference', 'notes', 'clarificationQuestion', 'classificationReason',
  ]) && typeof value.linkedInvoiceId === 'string';
}

export function parseValidatedGeminiJson<T>(
  rawText: string | undefined,
  validate: (value: unknown) => value is T
): T {
  const text = rawText?.trim() ?? '';
  if (!text) throw new GeminiStructuredResponseError('empty_response');

  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonText = fenced ? fenced[1].trim() : text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new GeminiStructuredResponseError('malformed_json');
  }
  if (!validate(parsed)) throw new GeminiStructuredResponseError('schema_validation_failed');
  return parsed;
}

export function parseAnalystStructuredResponse(response: unknown): {
  answer: {
    directAnswer: string;
    relevantFigures: Array<{ label: string; value: string; basis: string }>;
    explanation: string;
    evidenceTransactions: Array<{ date: string; counterparty: string; amount: string; referenceOrNote: string }>;
    missingInfoOrAssumptions: string;
    practicalNextConsideration: string;
    illustrativeAssumptions: string;
  };
  providerMetadata: GeminiSafeResponseMetadata;
} {
  const metadata = getGeminiSafeResponseMetadata(response);
  const finish = metadata.finishReason;
  if (metadata.blockReason || ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(finish || '')) {
    throw new GeminiStructuredResponseError('provider_blocked_response', metadata);
  }
  let rawText = '';
  try {
    const candidate = response as { text?: string } | null;
    rawText = typeof candidate?.text === 'string' ? candidate.text.trim() : '';
  } catch {
    throw new GeminiStructuredResponseError('unsupported_response_shape', metadata);
  }
  if (!rawText) {
    throw new GeminiStructuredResponseError(finish === 'MAX_TOKENS' ? 'incomplete_response' : 'empty_response', metadata);
  }
  if (finish === 'MAX_TOKENS') throw new GeminiStructuredResponseError('incomplete_response', metadata);

  const fenced = rawText.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonText = fenced ? fenced[1].trim() : rawText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new GeminiStructuredResponseError('malformed_json', metadata);
  }
  if (!isObject(parsed)) throw new GeminiStructuredResponseError('unsupported_response_shape', metadata);
  if (!Object.hasOwn(parsed, 'directAnswer')) throw new GeminiStructuredResponseError('missing_required_field', metadata);
  if (typeof parsed.directAnswer !== 'string' || !parsed.directAnswer.trim()) {
    throw new GeminiStructuredResponseError('invalid_field_type', metadata);
  }
  const optionalStrings = ['explanation', 'missingInfoOrAssumptions', 'practicalNextConsideration', 'illustrativeAssumptions'] as const;
  for (const field of optionalStrings) {
    if (parsed[field] !== undefined && typeof parsed[field] !== 'string') {
      throw new GeminiStructuredResponseError('invalid_field_type', metadata);
    }
  }
  const arrayFields = ['relevantFigures', 'evidenceTransactions'] as const;
  for (const field of arrayFields) {
    if (parsed[field] !== undefined && !Array.isArray(parsed[field])) {
      throw new GeminiStructuredResponseError('invalid_field_type', metadata);
    }
  }
  const figures = (parsed.relevantFigures || []) as unknown[];
  for (const item of figures) {
    if (!isObject(item) || !hasStringFields(item, ['metricId', 'label', 'value', 'basis', 'periodStartDate', 'periodEndDate'])) {
      throw new GeminiStructuredResponseError('invalid_field_type', metadata);
    }
  }
  const evidence = (parsed.evidenceTransactions || []) as unknown[];
  for (const item of evidence) {
    if (!isObject(item) || !hasStringFields(item, ['date', 'counterparty', 'amount', 'referenceOrNote'])) {
      throw new GeminiStructuredResponseError('invalid_field_type', metadata);
    }
  }

  return {
    answer: {
      directAnswer: truncateAnalystProseToSentence(parsed.directAnswer, 900),
      // Full figure list: grounding validates every cited figure; the eight-item display cap applies in app.ts.
      relevantFigures: (figures as Array<{
        metricId: string; label: string; value: string; basis: string; periodStartDate: string; periodEndDate: string;
      }>),
      explanation: truncateAnalystProseToSentence(parsed.explanation as string | undefined, 1800),
      evidenceTransactions: (evidence as Array<{ date: string; counterparty: string; amount: string; referenceOrNote: string }>).slice(0, 10),
      missingInfoOrAssumptions: truncateAnalystProseToSentence(parsed.missingInfoOrAssumptions as string | undefined, 1000),
      practicalNextConsideration: truncateAnalystProseToSentence(parsed.practicalNextConsideration as string | undefined, 500),
      illustrativeAssumptions: truncateAnalystProseToSentence(parsed.illustrativeAssumptions as string | undefined, 1000),
    },
    providerMetadata: metadata,
  };
}

export interface GeminiRuntimeConfig {
  defaultModel: string;
  fallbackModel: string;
  maxRetries: number;
  baseRetryDelayMs: number;
  maxJitterMs: number;
  attemptTimeoutMs: number;
  totalDeadlineMs: number;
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

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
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
  const maxRetries = clampInt(env.GEMINI_MAX_RETRIES, 1, 0, 3);
  const attemptTimeoutMs = clampInt(
    env.GEMINI_ATTEMPT_TIMEOUT_MS,
    DEFAULT_ATTEMPT_TIMEOUT_MS,
    500,
    15000
  );
  const totalDeadlineMs = clampInt(
    env.GEMINI_TOTAL_DEADLINE_MS,
    DEFAULT_TOTAL_DEADLINE_MS,
    1000,
    25000
  );

  return {
    defaultModel: configuredPrimary,
    fallbackModel: configuredFallback,
    maxRetries,
    baseRetryDelayMs: 400,
    maxJitterMs: 250,
    attemptTimeoutMs,
    totalDeadlineMs,
  };
}

export const DEFAULT_ANALYST_ROUTINE_MAX_OUTPUT_TOKENS = 1600;
export const DEFAULT_ANALYST_INTERMEDIATE_MAX_OUTPUT_TOKENS = 2000;
export const DEFAULT_ANALYST_ADVANCED_MAX_OUTPUT_TOKENS = 2500;

export interface AnalystOutputTokenConfig {
  routine: number;
  intermediate: number;
  advanced: number;
}

export function getAnalystOutputTokenConfig(env: NodeJS.ProcessEnv = process.env): AnalystOutputTokenConfig {
  return {
    routine: clampInt(env.GEMINI_ANALYST_ROUTINE_MAX_OUTPUT_TOKENS, DEFAULT_ANALYST_ROUTINE_MAX_OUTPUT_TOKENS, 256, 8192),
    intermediate: clampInt(env.GEMINI_ANALYST_INTERMEDIATE_MAX_OUTPUT_TOKENS, DEFAULT_ANALYST_INTERMEDIATE_MAX_OUTPUT_TOKENS, 256, 8192),
    advanced: clampInt(env.GEMINI_ANALYST_ADVANCED_MAX_OUTPUT_TOKENS, DEFAULT_ANALYST_ADVANCED_MAX_OUTPUT_TOKENS, 256, 8192),
  };
}

/**
 * Thinking-level support cannot be probed without live calls, so the family
 * gate is explicit and staging can disable models without a code change.
 */
export function isThinkingEnabledForModel(modelName: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const normalized = (modelName || '').trim().toLowerCase();
  if (!normalized.startsWith('gemini-3') && !normalized.startsWith('gemini-4')) return false;
  const disabled = (env.GEMINI_THINKING_DISABLED_MODELS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return !disabled.includes(normalized);
}

export interface AttemptMetadataHolder {
  get: () => GeminiSafeResponseMetadata | undefined;
  set: (metadata: GeminiSafeResponseMetadata | undefined) => void;
  reset: () => void;
}

/** Per-request holder; reset at each attempt start so metadata never crosses attempts. */
export function createAttemptMetadataHolder(): AttemptMetadataHolder {
  let current: GeminiSafeResponseMetadata | undefined;
  return {
    get: () => current,
    set: (metadata) => { current = metadata; },
    reset: () => { current = undefined; },
  };
}

export function resolveAttemptDiagnosticMetadata(
  eventMetadata: GeminiSafeResponseMetadata | undefined,
  holder: AttemptMetadataHolder
): GeminiSafeResponseMetadata | undefined {
  return eventMetadata || holder.get();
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
  | 'timeout'
  | 'transient_unavailable'
  | 'model_not_found'
  | 'invalid_model_response'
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

export class GeminiRequestTimeoutError extends Error {
  code = 'GEMINI_REQUEST_TIMEOUT';
  status = 504;

  constructor(message = 'The AI request exceeded the allowed processing time.') {
    super(message);
    this.name = 'GeminiRequestTimeoutError';
  }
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
 * Classifies Gemini API errors cleanly for server logs while exposing only
 * safe, actionable, non-internal messages to frontend users.
 */
export function classifyGeminiError(err: unknown): ClassifiedGeminiError {
  if (err instanceof GeminiStructuredResponseError) {
    return {
      status: err.status,
      code: err.code,
      category: 'invalid_model_response',
      message: 'The AI response could not be validated. Please try again.',
      retryable: false,
      shouldTryFallback: true,
    };
  }
  if (err instanceof GeminiRequestTimeoutError) {
    return {
      status: 504,
      code: 'GEMINI_REQUEST_TIMEOUT',
      category: 'timeout',
      message: 'The AI request took too long to respond. Please try again in a moment.',
      retryable: true,
      shouldTryFallback: true,
    };
  }

  const { status, text } = extractErrorText(err);
  const lower = text.toLowerCase();

  if (text.includes('GEMINI_API_KEY_MISSING')) {
    return {
      status: 503,
      code: 'GEMINI_SERVICE_UNAVAILABLE',
      category: 'missing_key',
      message:
        'The AI service is currently unavailable. Please try again later or contact support.',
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
        'AI service authentication failed. Please try again later or contact support.',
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
    const isModelScopedQuota =
      lower.includes('permodel') || lower.includes('per_model') || lower.includes('per model') ||
      lower.includes('perprojectpermodel');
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
      const canFallback = isZeroLimit || isModelFreeTierQuota || isModelScopedQuota;
      return {
        status: 429,
        code: 'GEMINI_DAILY_QUOTA_EXHAUSTED',
        category: 'daily_quota',
        message:
          'The AI service has reached its capacity limit for now. Please try again shortly.',
        retryable: false,
        shouldTryFallback: canFallback,
      };
    }

    return {
      status: 429,
      code: 'GEMINI_RATE_LIMIT',
      category: 'rate_limit',
      message: 'The AI service is busy right now. Please wait a moment and try again.',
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
        'The AI service is temporarily unavailable due to a service limit. Please try again later.',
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
      message: 'The AI service is temporarily unavailable. Please try again shortly.',
      retryable: false,
      shouldTryFallback: true,
    };
  }

  // Timeouts / Deadline exceeded (504)
  if (
    status === 504 ||
    lower.includes('gemini_request_timeout') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('etimedout') ||
    lower.includes('timed out') ||
    lower.includes('aborterror')
  ) {
    return {
      status: 504,
      code: 'GEMINI_REQUEST_TIMEOUT',
      category: 'timeout',
      message: 'The AI request took too long to respond. Please try again in a moment.',
      retryable: true,
      shouldTryFallback: true,
    };
  }

  // Transient 5xx / UNAVAILABLE
  if (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    lower.includes('503') ||
    lower.includes('502') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('econnreset')
  ) {
    return {
      status: 503,
      code: 'GEMINI_TEMPORARILY_UNAVAILABLE',
      category: 'transient_unavailable',
      message: 'The AI service is temporarily busy. Please try again in a moment.',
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
      message: 'The AI request could not be processed with the provided input.',
      retryable: false,
      shouldTryFallback: false,
    };
  }

  return {
    status: 500,
    code: 'GEMINI_UPSTREAM_ERROR',
    category: 'upstream_error',
    message: 'Unable to complete AI analysis right now. Please try again.',
    retryable: false,
    shouldTryFallback: false,
  };
}

export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs = 400,
  maxJitterMs = 250,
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
  attemptTimeoutMs?: number;
  totalDeadlineMs?: number;
  deadlineAtMs?: number;
  fallbackReserveMs?: number;
  retryTimeouts?: boolean;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  operation?: string;
  logger?: GeminiLogger;
  modelName?: string;
  /** Overrides the reported thinking-level label; defaults to the LOW/off heuristic below. */
  thinkingLevelLabel?: string;
  onAttemptDiagnostic?: (event: {
    operation: string;
    model: string;
    attempt: number;
    durationMs: number;
    outcome: 'success' | 'failure';
    statusCode: number;
    failureCategory?: string;
    failureReasonCode?: string;
    groundingReasonCode?: AnalystGroundingReasonCode;
    providerMetadata?: GeminiSafeResponseMetadata;
    thinkingLevel: string;
    timeoutMs: number;
  }) => void;
}

async function runWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new GeminiRequestTimeoutError('AI request deadline exceeded before execution.');
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new GeminiRequestTimeoutError(`AI attempt timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Executes a single-model Gemini operation with bounded exponential backoff + jitter
 * and strict per-attempt / total-deadline enforcement so serverless timeouts never occur.
 */
export async function executeWithRetry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options: RetryExecutionOptions = {}
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 1));
  const baseDelayMs = options.baseRetryDelayMs ?? 400;
  const maxJitterMs = options.maxJitterMs ?? 250;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const nowFn = options.nowFn ?? (() => Date.now());
  const deadlineAtMs =
    options.deadlineAtMs ??
    (options.totalDeadlineMs !== undefined ? nowFn() + options.totalDeadlineMs : undefined);
  const sleepFn = options.sleepFn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const randomFn = options.randomFn ?? Math.random;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const remainingBudgetMs =
      deadlineAtMs !== undefined ? deadlineAtMs - nowFn() : attemptTimeoutMs;
    if (deadlineAtMs !== undefined && remainingBudgetMs <= 0) {
      throw lastErr ?? new GeminiRequestTimeoutError('Total AI request deadline exceeded.');
    }

    const reserveMs = options.fallbackReserveMs ?? 0;
    const usableBudgetMs = Math.max(0, remainingBudgetMs - reserveMs);
    if (deadlineAtMs !== undefined && usableBudgetMs <= 50) {
      throw lastErr ?? new GeminiRequestTimeoutError('Insufficient time remains for an AI attempt.');
    }
    const callTimeoutMs =
      deadlineAtMs !== undefined
        ? Math.max(1, Math.min(attemptTimeoutMs, usableBudgetMs))
        : attemptTimeoutMs;

    const attemptStartedAt = nowFn();
    try {
      const result = await runWithTimeout(fn, callTimeoutMs);
      try {
        options.onAttemptDiagnostic?.({
          operation: options.operation ?? 'gemini-request',
          model: options.modelName ?? 'unknown',
          attempt: attempt + 1,
          durationMs: Math.max(0, nowFn() - attemptStartedAt),
          outcome: 'success',
          statusCode: 200,
          thinkingLevel: options.thinkingLevelLabel ?? (isThinkingEnabledForModel(options.modelName ?? '') ? 'LOW' : 'off'),
          timeoutMs: callTimeoutMs,
        });
      } catch { /* Diagnostics must never interrupt an AI request. */ }
      return result;
    } catch (err) {
      lastErr = err;
      const classified = classifyGeminiError(err);
      try {
        options.onAttemptDiagnostic?.({
          operation: options.operation ?? 'gemini-request',
          model: options.modelName ?? 'unknown',
          attempt: attempt + 1,
          durationMs: Math.max(0, nowFn() - attemptStartedAt),
          outcome: 'failure',
          statusCode: classified.status,
          failureCategory: classified.category,
          thinkingLevel: options.thinkingLevelLabel ?? (isThinkingEnabledForModel(options.modelName ?? '') ? 'LOW' : 'off'),
          ...(err instanceof GeminiStructuredResponseError
            ? {
              failureReasonCode: err.reason,
              providerMetadata: err.providerMetadata,
              ...(err.groundingReasonCode ? { groundingReasonCode: err.groundingReasonCode } : {}),
            }
            : {}),
          timeoutMs: callTimeoutMs,
        });
      } catch { /* Diagnostics must never interrupt an AI request. */ }
      // A timed out primary attempt yields its remaining execution window to fallback.
      if (classified.category === 'timeout' && options.retryTimeouts === false) throw err;
      if (!classified.retryable || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxJitterMs, randomFn);
      if (deadlineAtMs !== undefined) {
        const remainingAfterFailure = deadlineAtMs - nowFn();
        // Reserve at least 50ms of execution headroom after sleeping
        if (remainingAfterFailure - delayMs <= reserveMs + 50) {
          throw err;
        }
      }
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
  // Upstream messages can echo request material; retain only the typed classification logs.
  void err;
  return 'provider details suppressed';
}

/**
 * Runs a Gemini API call using the configured primary model, enforcing bounded retries
 * and a shared total deadline before trying the configured fallback model.
 */
export async function executeGeminiWithFallback<T>(
  runForModel: (modelName: string, signal: AbortSignal) => Promise<T>,
  config: GeminiRuntimeConfig = getGeminiConfig(),
  retryOptions: RetryExecutionOptions = {}
): Promise<GeminiExecutionResult<T>> {
  const effectiveMaxRetries = Math.max(
    0,
    Math.min(2, retryOptions.maxRetries ?? config.maxRetries)
  );
  const operation = retryOptions.operation ?? 'gemini-request';
  const logger: GeminiLogger = retryOptions.logger ?? console;
  const nowFn = retryOptions.nowFn ?? (() => Date.now());
  const totalDeadlineMs = retryOptions.totalDeadlineMs ?? config.totalDeadlineMs;
  const attemptTimeoutMs = retryOptions.attemptTimeoutMs ?? config.attemptTimeoutMs;
  const deadlineAtMs = retryOptions.deadlineAtMs ?? nowFn() + totalDeadlineMs;
  const fallbackReserveMs = Math.max(0, retryOptions.fallbackReserveMs ?? 0);

  try {
    const result = await executeWithRetry((signal) => runForModel(config.defaultModel, signal), {
      ...retryOptions,
      maxRetries: effectiveMaxRetries,
      fallbackReserveMs,
      attemptTimeoutMs,
      deadlineAtMs,
      nowFn,
      modelName: config.defaultModel,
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
    const remainingBudgetMs = deadlineAtMs - nowFn();

    if (!classified.shouldTryFallback || !hasDistinctFallback || remainingBudgetMs <= 100) {
      logger.warn(
        `[Gemini] Primary model failed without fallback (${operation}): model="${config.defaultModel}", code=${classified.code}, category=${classified.category}, status=${classified.status}, remainingMs=${remainingBudgetMs}, detail="${primaryFailure.upstreamDetail}".`
      );
      throw new GeminiExecutionError(primaryFailure);
    }

    logger.warn(
      `[Gemini] Fallback activated (${operation}): primary="${config.defaultModel}" failed (code=${classified.code}, category=${classified.category}, status=${classified.status}); attempting fallback="${config.fallbackModel}" (remainingMs=${remainingBudgetMs}).`
    );

    try {
      // Fallback model runs with at most 1 transient retry within the remaining shared deadline
      const result = await executeWithRetry((signal) => runForModel(config.fallbackModel, signal), {
        ...retryOptions,
        fallbackReserveMs: 0,
        retryTimeouts: true,
        maxRetries: Math.min(1, effectiveMaxRetries),
        attemptTimeoutMs: Math.min(attemptTimeoutMs, remainingBudgetMs),
        deadlineAtMs,
        nowFn,
        modelName: config.fallbackModel,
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
        `[Gemini] Fallback model failed (${operation}): primary="${config.defaultModel}" (${primaryFailure.classified.code}, status=${primaryFailure.classified.status}, detail="${primaryFailure.upstreamDetail}"), fallback="${config.fallbackModel}" (${fallbackFailure.classified.code}, status=${fallbackFailure.classified.status}, detail="${fallbackFailure.upstreamDetail}").`
      );
      throw new GeminiExecutionError(primaryFailure, fallbackFailure);
    }
  }
}

/**
 * Thinking allocation for Analyst requests. MINIMAL is officially supported by
 * gemini-3.1-flash-lite and verified live: it holds thinking near zero tokens
 * where LOW spiked past 1,100 and truncated answers with MAX_TOKENS. Returns
 * null when thinking is disabled for the model, in which case the caller omits
 * thinkingConfig. Other AI endpoints keep their own configuration.
 */
export function getAnalystThinkingLevel(modelName: string, env: NodeJS.ProcessEnv = process.env): ThinkingLevel | null {
  if (!isThinkingEnabledForModel(modelName, env)) return null;
  return ThinkingLevel.MINIMAL;
}

export interface GeminiSingleAttemptResult<T> {
  result: T;
  modelUsed: string;
  configuredModel: string;
}

/**
 * Runs exactly one Gemini provider attempt with no retries and no fallback
 * model. Used by the single-model Analyst path: any failure surfaces to the
 * caller, which serves the deterministic financial response instead.
 */
export async function executeGeminiOnce<T>(
  runForModel: (modelName: string, signal: AbortSignal) => Promise<T>,
  model: string,
  retryOptions: RetryExecutionOptions = {}
): Promise<GeminiSingleAttemptResult<T>> {
  const operation = retryOptions.operation ?? 'gemini-request';
  const logger: GeminiLogger = retryOptions.logger ?? console;
  try {
    const result = await executeWithRetry((signal) => runForModel(model, signal), {
      ...retryOptions,
      maxRetries: 0,
      retryTimeouts: false,
      fallbackReserveMs: 0,
      modelName: model,
    });
    return { result, modelUsed: model, configuredModel: model };
  } catch (err) {
    const classified = classifyGeminiError(err);
    logger.warn(
      '[Gemini] Single attempt failed without retry (' + operation + '): model=' + model + ', code=' + classified.code + ', category=' + classified.category + ', status=' + classified.status + '.',
    );
    throw err;
  }
}

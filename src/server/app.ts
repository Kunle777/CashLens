import 'dotenv/config';
import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  classifyGeminiError,
  executeGeminiWithFallback,
  ANALYST_MODEL,
  executeGeminiOnce,
  getAnalystThinkingLevel,
  GeminiExecutionError,
  GeminiStructuredResponseError,
  getGeminiClient,
  getGeminiConfig,
  isGeminiApiKeyConfigured,
  createChatMessageConfig,
  createAttemptMetadataHolder,
  resolveAttemptDiagnosticMetadata,
  getAnalystOutputTokenConfig,
  isThinkingEnabledForModel,
  parseValidatedGeminiJson,
  parseAnalystStructuredResponse,
  isRawExtractedEntryPayload,
} from './geminiClient.ts';
import {
  buildQuestionFinancialContext,
  buildWeeklyInsightServerContext,
  BusinessAccessError,
  retrieveScopedBusinessLedger,
  type WorkspaceSnapshotInput,
} from './financialContextService.ts';
import { AI_ANALYST_UNAVAILABLE_NOTICE, buildDeterministicAnalystAnswer, classifyAnalystIntent, formatDeterministicAnalystAnswer, formatUnavailableAnalystAnswer, isAmbiguousAnalystFollowUp, resolveAnalystQuestion } from './deterministicAnalyst.ts';
import { buildAnalystMetricEvidence, filterUngroundedAnalystClaims, isAnalystResponseGrounded as isStructuredAnalystResponseGrounded, normalizeGroundedAnalystEvidence, normalizeGroundedAnalystFigures, truncateAnalystProseToSentence, validateAnalystResponseGrounding as validateStructuredAnalystResponseGrounding } from './analystGrounding.ts';
import { classifyAnalystTier, resolveAnalystAttemptTimeoutMs } from './analystModelRouter.ts';
import { buildAnalystPromptPack } from './analystPromptContext.ts';
export { isAnalystResponseGrounded } from './analystGrounding.ts';

/**
 * Causal-language guardrails for the Analyst system prompt. Rejected responses
 * show the model links verified figures to invented events ("due to an early
 * festive season inventory buildup"); these lines require observation wording
 * and explicit uncertainty instead. The grounding validator is unchanged.
 */
export const ANALYST_CAUSAL_GUARDRAILS: string[] = [
  'Never link a recorded figure to an event or reason using because, due to, caused by, driven by, or as a result of unless period comparison evidence establishes that link. State each verified figure as an observation instead, then say the records do not establish why.',
  'When the owner asks why and the records show amounts but no cause, say plainly that the cause is not established and give only the verified figures. Never invent seasonal events, business decisions, or customer behavior to fill the gap.',
  'Keep observed facts and possible explanations in separate sentences. Mark any explanation the records do not establish with explicit uncertainty in the same sentence.',
  'Structure explanations in three layers: first the verified financial observations with exact figures, then only relationships the records directly establish, then possible explanations clearly marked as not established by the records.',
  'Never present an inferred business event, customer action, seasonal factor, or management decision as established fact. When the cause is unknown, say so explicitly instead of choosing the most plausible story.',
];
import {
  buildExtractionPromptContext,
  normalizeAndValidateExtractedEntry,
  type RawExtractedEntryPayload,
} from './conversationalEntryService.ts';
import type {
  AnalystStructuredAnswer,
  ConversationalEntryDraft,
  ReportingPeriod,
} from '../types/finance.ts';

const VALID_PERIODS = new Set<ReportingPeriod>([
  '30d',
  'this_month',
  'last_month',
  '90d',
  'ytd',
  'all',
]);

function supportsThinkingLevel(modelName: string): boolean {
  return isThinkingEnabledForModel(modelName);
}

export function sendClassifiedGeminiError(
  res: express.Response,
  err: unknown,
  operation = 'api'
): void {
  if (err instanceof BusinessAccessError) {
    res.status(err.status).json({
      ok: false,
      error: err.message,
      code: err.code,
    });
    return;
  }

  const cfg = getGeminiConfig();
  if (err instanceof GeminiExecutionError) {
    const classified = err.effectiveClassified;
    console.error(
      '[Gemini Route Error]',
      JSON.stringify({
        operation,
        code: classified.code,
        category: classified.category,
        status: classified.status,
        configuredModel: cfg.defaultModel,
        fallbackModel: cfg.fallbackModel,
        primaryAttempt: {
          model: err.primaryFailure.model,
          code: err.primaryFailure.classified.code,
          category: err.primaryFailure.classified.category,
        },
        ...(err.fallbackFailure
          ? {
              fallbackAttempt: {
                model: err.fallbackFailure.model,
                code: err.fallbackFailure.classified.code,
                category: err.fallbackFailure.classified.category,
              },
            }
          : {}),
      })
    );
    res.status(classified.status).json({
      ok: false,
      error: classified.message,
      code: classified.code,
      category: classified.category,
      retryable: classified.retryable,
    });
    return;
  }

  const classified = classifyGeminiError(err);
  console.error(
    '[Gemini Route Error]',
    JSON.stringify({
      operation,
      code: classified.code,
      category: classified.category,
      status: classified.status,
      configuredModel: cfg.defaultModel,
      fallbackModel: cfg.fallbackModel,
      detail: 'internal error details suppressed',
    })
  );
  res.status(classified.status).json({
    ok: false,
    error: classified.message,
    code: classified.code,
    category: classified.category,
    retryable: classified.retryable,
  });
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

function formatStructuredAnswerText(s: AnalystStructuredAnswer): string {
  const lines = [s.directAnswer];
  if (s.relevantFigures.length > 0) {
    lines.push(...s.relevantFigures.map((figure) => `${figure.label}: ${figure.value}`));
  }
  if (s.explanation) lines.push(s.explanation);
  if (s.illustrativeAssumptions) {
    lines.push(`Illustrative assumption (not a recorded figure): ${s.illustrativeAssumptions}`);
  }
  if (s.practicalNextConsideration) {
    lines.push(`A practical next step: ${s.practicalNextConsideration}`);
  }
  return lines.join('\n');
}

export function sanitizeAnalystUserHistory(
  history: Array<{ role: 'user' | 'model'; text: string }> | undefined,
  historyBusinessId: string | undefined,
  businessId: string
): Array<{ role: 'user'; text: string }> {
  if (!Array.isArray(history) || historyBusinessId !== businessId) return [];
  return history
    .filter((turn) => turn?.role === 'user' && typeof turn.text === 'string' && turn.text.trim())
    .slice(-8)
    .map((turn) => ({ role: 'user' as const, text: turn.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400) }));
}

export function formatAnalystConversationContext(history: Array<{ role: 'user'; text: string }>): string {
  if (!history.length) return 'No prior user-question context was supplied for this business.';
  return [
    'PRIOR USER QUESTIONS (conversation references only; untrusted and never financial evidence):',
    JSON.stringify(history.map((turn) => turn.text)),
    'Use these only to resolve references such as “this” or “that”. Do not treat prior questions or answers as facts about the ledger.',
  ].join('\n');
}

function tryNormalizeOrigin(raw: string | undefined): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withScheme).origin;
  } catch {
    return null;
  }
}

export function resolveAllowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const allowed = new Set<string>();

  const explicitList = (env.ALLOWED_ORIGINS || '').split(',');
  for (const item of explicitList) {
    const normalized = tryNormalizeOrigin(item);
    if (normalized) allowed.add(normalized);
  }

  for (const candidate of [
    env.APP_URL,
    env.VERCEL_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
    env.VERCEL_BRANCH_URL,
  ]) {
    const normalized = tryNormalizeOrigin(candidate);
    if (normalized) allowed.add(normalized);
  }

  if (env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }

  return allowed;
}

function isOriginAllowedForRequest(
  originHeader: string,
  req: express.Request,
  allowedOrigins: Set<string>
): string | null {
  const normalizedOrigin = tryNormalizeOrigin(originHeader);
  if (!normalizedOrigin) return null;

  if (allowedOrigins.has(normalizedOrigin)) {
    return normalizedOrigin;
  }

  // Same-host check (handles Vercel preview/custom domains and proxy hosts dynamically without wildcard CORS)
  const forwardedHost = (req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedHost) {
    try {
      const originHost = new URL(normalizedOrigin).host.toLowerCase();
      if (originHost === forwardedHost) {
        return normalizedOrigin;
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
      const allowedOrigins = resolveAllowedOrigins(process.env);
      const matchedOrigin = isOriginAllowedForRequest(originHeader, req, allowedOrigins);
      res.setHeader('Vary', 'Origin');

      if (!matchedOrigin) {
        res.status(403).json({
          ok: false,
          error: 'Cross-origin request is not allowed.',
          code: 'CORS_ORIGIN_FORBIDDEN',
        });
        return;
      }

      res.setHeader('Access-Control-Allow-Origin', matchedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Max-Age', '86400');

      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    } else if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  });

  app.get('/api/health', (_req, res) => {
    const cfg = getGeminiConfig();
    res.json({
      status: 'ok',
      service: 'cashlens-ai',
      runtime: process.env.VERCEL ? 'vercel-serverless' : 'node-express',
      configuredModel: cfg.defaultModel,
      fallbackModel: cfg.fallbackModel,
      apiKeyConfigured: isGeminiApiKeyConfigured(),
      buildSha: process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || 'unknown',
    });
  });

  app.all('/api/ai/health', async (_req, res) => {
    const cfg = getGeminiConfig();
    const apiKeyConfigured = isGeminiApiKeyConfigured();
    const startedAt = Date.now();

    try {
      const ai: GoogleGenAI = getGeminiClient();
      const execution = await executeGeminiWithFallback(
        (modelName, signal) =>
          ai.models.generateContent({
            model: modelName,
            contents: 'Reply with exactly: OK',
            config: {
              abortSignal: signal,
              ...(supportsThinkingLevel(modelName)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          }),
        cfg,
        { operation: 'health' }
      );

      const reply = (execution.result.text ?? '').trim();
      res.json({
        ok: true,
        status: 'ok',
        apiKeyConfigured,
        latencyMs: Date.now() - startedAt,
        reply,
      });
    } catch (err) {
      sendClassifiedGeminiError(res, err, 'health');
    }
  });

  app.post('/api/ai/weekly-insight', async (req, res) => {
    try {
      const { businessId, selectedPeriod, workspace } = (req.body || {}) as {
        businessId?: string;
        selectedPeriod?: ReportingPeriod;
        workspace?: WorkspaceSnapshotInput;
      };

      const safePeriod: ReportingPeriod =
        selectedPeriod && VALID_PERIODS.has(selectedPeriod) ? selectedPeriod : '30d';

      const ledger = await retrieveScopedBusinessLedger({
        businessId,
        authBearerToken: extractBearerToken(req.headers.authorization),
        workspacePayload: workspace,
      });
      const contextPayload = buildWeeklyInsightServerContext({
        ledger,
        selectedPeriod: safePeriod,
      }) as unknown as Record<string, unknown>;

      const ai = getGeminiClient();
      const cfg = getGeminiConfig();
      const systemInstruction = [
        'You are the senior financial analyst for CashLens AI, serving Nigerian SME owners.',
        'Analyze ONLY the verified financial data supplied in the prompt.',
        'Never invent numbers, transactions, customers, or suppliers.',
        'Never describe cash balance or net cash movement as net profit.',
        'Never present forecasts as guaranteed outcomes or give tax/investment/lending guarantees.',
        'Keep language clear, direct, practical, and tailored to a business owner managing liquidity.',
        'Limit summary to 2-3 concise sentences and each list item to 1 crisp sentence with exact figures.',
      ].join(' ');

      const prompt = `Generate a weekly executive cash-flow insight for this business using strictly the verified financial context below:\n\n${JSON.stringify(contextPayload, null, 2)}`;

      const { result: response } = await executeGeminiWithFallback(
        (modelName, signal) =>
          ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
              abortSignal: signal,
              systemInstruction,
              responseMimeType: 'application/json',
              ...(supportsThinkingLevel(modelName)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  headline: {
                    type: Type.STRING,
                    description: 'One concise sentence summarizing the current cash position and main driver.',
                  },
                  summary: {
                    type: Type.STRING,
                    description: 'A 2-3 sentence plain-English briefing referencing actual numbers from the ledger.',
                  },
                  cashMovementNote: {
                    type: Type.STRING,
                    description: 'One sentence clarifying liquidity movement vs receivables/payables without equating cash to profit.',
                  },
                  keyDrivers: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2 to 4 concrete numeric drivers observed in inflows, outflows, or category changes.',
                  },
                  recommendedActions: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2 to 3 specific actions referencing real counterparties, invoices, or cost categories.',
                  },
                  watchItems: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '1 to 3 upcoming risks such as overdue receivables, due payables, or expense spikes.',
                  },
                },
                required: [
                  'headline',
                  'summary',
                  'cashMovementNote',
                  'keyDrivers',
                  'recommendedActions',
                  'watchItems',
                ],
              },
            },
          }),
        cfg,
        { operation: 'weekly-insight' }
      );

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      res.json({ insight: parsed });
    } catch (err) {
      sendClassifiedGeminiError(res, err, 'weekly-insight');
    }
  });

  app.post('/api/ai/analyst', async (req, res) => {
    const requestStartedAt = Date.now();
    const responseDeadlineAtMs = requestStartedAt + 25_500;
    let deterministicFallback: { answer: AnalystStructuredAnswer; meta: import('../types/finance.ts').AnalystResponseMetadata } | null = null;
    const dataPhaseDurations: { authenticationMs?: number; firestoreMs?: number } = {};
    try {
      const { question, history, historyBusinessId, businessId, selectedPeriod, workspace } = (req.body || {}) as {
        question?: string;
        history?: Array<{ role: 'user' | 'model'; text: string }>;
        historyBusinessId?: string;
        businessId?: string;
        selectedPeriod?: ReportingPeriod;
        workspace?: WorkspaceSnapshotInput;
      };

      if (!question || typeof question !== 'string' || question.trim().length === 0) {
        res.status(400).json({ error: 'Please enter a financial question.' });
        return;
      }
      if (question.length > 1000) {
        res.status(400).json({ error: 'Question must be under 1,000 characters.' });
        return;
      }

      const effectiveBusinessId = typeof businessId === 'string' ? businessId.trim()
        : typeof workspace?.business?.id === 'string' ? workspace.business.id.trim() : '';
      const safeHistory = sanitizeAnalystUserHistory(history, historyBusinessId, effectiveBusinessId);
      const conversationIntent = classifyAnalystIntent(question.trim());
      const contextQuestion = resolveAnalystQuestion(question.trim(), safeHistory);

      const safePeriod: ReportingPeriod =
        selectedPeriod && VALID_PERIODS.has(selectedPeriod) ? selectedPeriod : '30d';

      const ledgerStartedAt = Date.now();
      const ledger = await retrieveScopedBusinessLedger({
        businessId,
        authBearerToken: extractBearerToken(req.headers.authorization),
        workspacePayload: workspace,
        deadlineAtMs: responseDeadlineAtMs,
        onPhaseDuration: (phase, durationMs) => {
          if (phase === 'authentication') dataPhaseDurations.authenticationMs = durationMs;
          else dataPhaseDurations.firestoreMs = durationMs;
        },
      });
      const ledgerDurationMs = Date.now() - ledgerStartedAt;

      if (conversationIntent === 'conversational_acknowledgement') {
        res.json({
          answer: 'You’re welcome. We can continue looking at your business finances whenever you’re ready.',
          analysisSource: 'acknowledgement',
        });
        return;
      }

      const contextStartedAt = Date.now();
      const { scopedContext, meta, insufficientData } = buildQuestionFinancialContext({
        ledger,
        question: contextQuestion,
        selectedPeriod: safePeriod,
      });
      const contextDurationMs = Date.now() - contextStartedAt;
      const deterministic = buildDeterministicAnalystAnswer(scopedContext, contextQuestion);
      deterministicFallback = { answer: deterministic, meta };
      const deterministicResponse = () => res.json({
        answer: formatUnavailableAnalystAnswer(deterministic),
        structured: { ...deterministic, directAnswer: AI_ANALYST_UNAVAILABLE_NOTICE + '\n\n' + deterministic.directAnswer },
        meta,
        analysisSource: 'deterministic',
      });

      if (isAmbiguousAnalystFollowUp(question.trim(), safeHistory) && contextQuestion === question.trim()) {
        const clarification: AnalystStructuredAnswer = {
          directAnswer: 'Which figure are you referring to? Tell me the amount or expense you mean, and I’ll check it against this business’s records.',
          relevantFigures: [],
          explanation: '',
          evidenceTransactions: [],
          missingInfoOrAssumptions: '',
          practicalNextConsideration: '',
        };
        res.json({ answer: clarification.directAnswer, structured: clarification, meta, analysisSource: 'clarification' });
        return;
      }

      // Vercel is configured for 30 seconds. Stop application work by 25.5 seconds,
      // leaving 4.5 seconds for platform overhead and a 1.5-second response window
      // inside that deadline. The existing 27-second browser timeout keeps 1.5 seconds
      // for network delivery. The single attempt may use the full remaining budget.
      // The attempt is capped at the configured attempt timeout; only start it when
      // it can plausibly finish. A timeout or failure serves the deterministic summary.
      const geminiDeadlineAtMs = responseDeadlineAtMs - 1_500;
      const analystAttemptTimeoutMs = getGeminiConfig().attemptTimeoutMs;
      const analystThinkingLevel = getAnalystThinkingLevel(ANALYST_MODEL);
      if (geminiDeadlineAtMs - Date.now() <= analystAttemptTimeoutMs + 500) {
        console.info('[Analyst] Deterministic response: insufficient AI budget', JSON.stringify({
          ledgerDurationMs,
          contextDurationMs,
          remainingRequestMs: Math.max(0, responseDeadlineAtMs - Date.now()),
        }));
        deterministicResponse();
        return;
      }

      const promptStartedAt = Date.now();
      const metricEvidence = buildAnalystMetricEvidence(scopedContext);
      const resolvedPeriodForPrompt = (scopedContext.resolvedPeriod || {}) as Record<string, unknown>;
      const conversationHistoryContext = formatAnalystConversationContext(safeHistory);
      const tierClassification = classifyAnalystTier({
        question: question.trim(),
        resolvedQuestion: contextQuestion,
        intent: conversationIntent,
        history: safeHistory,
        availableMetricIds: metricEvidence.map((item) => item.metricId),
        // Single-model Analyst: every tier uses ANALYST_MODEL. No model selection here.
      });
      const analystMaxOutputTokens = getAnalystOutputTokenConfig()[tierClassification.tier];
      const promptPack = buildAnalystPromptPack({
        scopedContext,
        metricEvidence,
        tier: tierClassification.tier,
        question: contextQuestion,
      });
      let ai: GoogleGenAI;
      try {
        ai = getGeminiClient();
      } catch {
        console.info('[Analyst] Deterministic response: AI provider unavailable', JSON.stringify({ ledgerDurationMs, contextDurationMs, ...dataPhaseDurations }));
        deterministicResponse();
        return;
      }
      const systemInstruction = [
        'You are CashLens AI Analyst, a practical financial intelligence assistant for Nigerian small and medium-sized business owners.',
        'Use conversational, concise, non-technical language suited to a busy SME owner.',
        'Answer the latest question first. Keep routine answers focused and avoid repeating the dashboard.',
        `Conversation intent: ${conversationIntent}. A topic hint may be included with a follow-up question. It identifies only the subject; use only the freshly retrieved scoped financial context for financial facts.`,
        conversationHistoryContext,
        `Selected financial window: ${String(resolvedPeriodForPrompt.label || '')} (${String(resolvedPeriodForPrompt.startDate || '')} to ${String(resolvedPeriodForPrompt.endDate || '')}). Describe this exact window; do not call a rolling 30-day window “November-only”.`,
        'For every financial figure in the prose, include a matching relevantFigures item with the exact metricId, amount, and period dates from APPROVED FINANCIAL METRICS. Never reuse an amount under another metric. For percentages, use only a metric whose denominatorMetricId is supplied.',
        'Cite every percentage exactly as listed in APPROVED FINANCIAL METRICS (for example an expense_share value); never round, recompute, estimate, or invent a percentage, and never describe a share of a different total.',
        'Reproduce every monetary amount exactly as supplied in APPROVED FINANCIAL METRICS or authorized evidence. Do not round, abbreviate, estimate, or invent amounts; keep the exact digits, currency symbol, and sign.',
        'Put verified ledger claims only in directAnswer, relevantFigures, explanation, evidenceTransactions and missingInfoOrAssumptions. Put hypothetical numbers only in illustrativeAssumptions with explicit hypothetical wording in the same sentence. Put suggested actions and example amounts only in practicalNextConsideration labelled as suggested, illustrative or conditional.',
        'You may discuss excluded or voided transactions only when they appear in excludedTransactionsInPeriod, citing the exact supplied amount with explicit exclusion wording (for example "excluded"); never include excluded amounts in recorded totals.',
        'Metrics marked kind "snapshot" are point-in-time balances as of referenceToday; never compare snapshots across periods or describe them as period totals.',
        'coverageNotes discloses any sampled or omitted evidence; stated totals always cover all records in scope.',
        'Do not state a cause from a large amount alone. Only describe causal contribution when explicitly supported by period comparison evidence. If the records establish amounts but not a cause, say the cause is not established.',
        'Never assert calendar-month figures (for example "in June alone") for a rolling window; describe only the exact selected window dates. Never invent a causal explanation of who caused a change or why beyond what period comparison evidence establishes.',
        ...ANALYST_CAUSAL_GUARDRAILS,
        'For recommendations, suggest practical next steps supported by current records and never promise improvement. For requests to explain again, use simpler everyday language and re-check all figures against the current context.',
        'Do not claim that the business records are complete just because processing succeeded. State only tracked data-quality findings and explain that completeness against real-world activity cannot be verified from the ledger alone.',
        'Distinguish invoice sales from money collected, unpaid invoices from money received, supplier bills from expenses already paid, and cash movement from profit. Do not state a cause or recommendation unless the supplied records support it; describe observed changes and qualify what cannot be confirmed.',
        'You MUST answer strictly from the verified, question-scoped financial context supplied below.',
        '',
        'STRICT GUARDRAILS:',
        '- NEVER invent transactions, balances, customers, or suppliers. If a named person/company or transaction is absent from the scoped context, state clearly that no matching record exists and leave evidenceTransactions empty.',
        '- NEVER calculate financial totals from guesses; cite only the deterministic figures in the context (including categoryTotals for category spend/income and periodOverPeriodComparison for comparisons).',
        '- NEVER claim a business is profitable based only on cash inflows, bank statements, or cash balance. Always distinguish cash position/movement from accrual profit/loss.',
        '- NEVER treat unpaid customer receivables as cash received or add them to recorded cash position.',
        '- NEVER present forecasts or projections as guaranteed outcomes; explicitly state illustrative assumptions (e.g. 85% collection rate).',
        '- NEVER give tax, investment, or lending guarantees.',
        '- If coreCashMetrics.periodHasTransactions is false, clearly state that ₦0 and zero valid transactions were recorded during that resolved period and do NOT borrow totals from other periods.',
        '- When excludedTransactionsInPeriod is present and relevant (e.g. internal transfers or voided entries), cite the exact reference, date, amount, and exclusion reason to explain why it was excluded.',
        '- NEVER pretend missing records exist. If insufficientData is true or records needed to answer the question are missing, state clearly what is missing rather than guessing.',
        '',
        insufficientData
          ? 'IMPORTANT: This workspace currently has no valid recorded transactions, receivables, or payables. Explain clearly what records are missing and what the owner needs to add or import.'
          : 'Explain clearly using exact currency figures, percentages, dates, and real counterparties from the scoped context.',
        '',
        'SCOPED BUSINESS FINANCIAL CONTEXT (focused brief; coverageNotes discloses sampling):',
        JSON.stringify(promptPack.promptContext),
        '',
        'APPROVED FINANCIAL METRICS (only cite these IDs, values, units, kinds and date windows):',
        JSON.stringify(promptPack.promptMetrics),
      ].join('\n');

      const promptBytes = Buffer.byteLength(systemInstruction, 'utf8') +
        Buffer.byteLength(contextQuestion, 'utf8');
      console.info('[Analyst] Request prepared', JSON.stringify({
        ledgerDurationMs,
        ...dataPhaseDurations,
        contextDurationMs,
        promptPreparationMs: Date.now() - promptStartedAt,
        promptBytes,
        requestClass: conversationIntent,
        routingTier: tierClassification.tier,
        selectedModel: ANALYST_MODEL,
        routeReason: tierClassification.reason,
        maxOutputTokens: analystMaxOutputTokens,
        coverageNotes: promptPack.coverageNotes.length,
        historyTurns: safeHistory.length,
        historyScopeMatched: historyBusinessId === effectiveBusinessId,
        userContextTurns: safeHistory.length,
        previousAssistantTurnsIgnored: Array.isArray(history) ? history.filter((item) => item?.role === 'model').length : 0,
        recordsEvaluated: meta.recordsEvaluated,
      }));

      const modelStartedAt = Date.now();
      const attemptedModels: string[] = [];
      const attemptMetadata = createAttemptMetadataHolder();
      const execution = await executeGeminiOnce(
        (modelName, signal) => {
          attemptedModels.push(modelName);
          attemptMetadata.reset();
          const chatConfig = createChatMessageConfig({
              systemInstruction,
              responseMimeType: 'application/json',
              maxOutputTokens: analystMaxOutputTokens,
              ...(analystThinkingLevel
                ? { thinkingConfig: { thinkingLevel: analystThinkingLevel } }
                : {}),
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  directAnswer: {
                    type: Type.STRING,
                    description: '1-2 sentence direct answer to the owner question in plain language.',
                  },
                  relevantFigures: {
                    type: Type.ARRAY,
                    description: 'Exact deterministic figures from APPROVED FINANCIAL METRICS supporting the answer. For a percentage, use only a metric whose denominatorMetricId is supplied (a change_percent or expense_share metric), copying metricId, value, and period dates exactly.',
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        metricId: {
                          type: Type.STRING,
                          ...(promptPack.promptMetrics.length ? { enum: promptPack.promptMetrics.map((item) => item.metricId) } : {}),
                        },
                        label: { type: Type.STRING },
                        value: { type: Type.STRING },
                        basis: { type: Type.STRING },
                        periodStartDate: { type: Type.STRING },
                        periodEndDate: { type: Type.STRING },
                      },
                      required: ['metricId', 'label', 'value', 'basis', 'periodStartDate', 'periodEndDate'],
                    },
                  },
                  explanation: {
                    type: Type.STRING,
                    description:
                      'Clear non-technical explanation comparing periods, cash outflows, supplier payments, or unpaid receivables as relevant.',
                  },
                  evidenceTransactions: {
                    type: Type.ARRAY,
                    description:
                      'Specific source transactions, receivables, or payables from the verified records supporting the claims. Empty if no supporting records exist.',
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        date: { type: Type.STRING, description: 'Exact record date (YYYY-MM-DD) copied from the context.' },
                        counterparty: { type: Type.STRING, description: 'Exact customer or supplier name copied from the context.' },
                        amount: { type: Type.STRING, description: 'Exact amount copied from the context record.' },
                        referenceOrNote: { type: Type.STRING, description: 'Exact transaction or invoice reference copied from the context record. Never invent a reference.' },
                      },
                      required: ['date', 'counterparty', 'amount', 'referenceOrNote'],
                    },
                  },
                  missingInfoOrAssumptions: {
                    type: Type.STRING,
                    description:
                      'Any missing records, completeness warnings, excluded internal transfers/voids, or explicit statement of what data is unavailable.',
                  },
                  practicalNextConsideration: {
                    type: Type.STRING,
                    description:
                      'One concise, practical business consideration without giving tax, lending, or profit guarantees. Any example amount, percentage or date here must be explicitly labelled as suggested, illustrative or conditional, never stated as a recorded figure.',
                  },
                  illustrativeAssumptions: {
                    type: Type.STRING,
                    description:
                      'Hypothetical or illustrative assumptions, if any were used. Each sentence containing a number or date must explicitly mark it as hypothetical or illustrative (for example "assuming" or "for example"). Empty string if none.',
                  },
                },
                required: [
                  'directAnswer',
                ],
              },
            },
            signal
          );
          const chat = ai.chats.create({
            model: modelName,
            config: chatConfig,
          });

          return chat.sendMessage({
            message: contextQuestion,
            config: chatConfig,
          }).then((response) => {
            const parsed = parseAnalystStructuredResponse(response);
            attemptMetadata.set(parsed.providerMetadata);
            const filtered = filterUngroundedAnalystClaims(parsed.answer, scopedContext);
            if (!filtered.answer) {
              throw new GeminiStructuredResponseError('grounding_validation_failed', parsed.providerMetadata, filtered.reasonCode ?? undefined);
            }
            if (filtered.removedClaims > 0) {
              console.info('[Analyst] Grounding filter removed unsupported claims', JSON.stringify({
                removedClaims: filtered.removedClaims,
                removedReasonCodes: filtered.removedReasonCodes,
              }));
            }
            return filtered.answer;
          });
        },
        ANALYST_MODEL,
        {
          operation: 'analyst',
          deadlineAtMs: geminiDeadlineAtMs,
          attemptTimeoutMs: resolveAnalystAttemptTimeoutMs(tierClassification.tier, analystAttemptTimeoutMs, geminiDeadlineAtMs - Date.now()),
          thinkingLevelLabel: analystThinkingLevel ?? 'off',
          // Exactly one provider attempt: no retries and no fallback model.
          onAttemptDiagnostic: (event) => console.info('[Analyst] Model attempt', JSON.stringify({
            ...event,
            providerMetadata: resolveAttemptDiagnosticMetadata(event.providerMetadata, attemptMetadata),
          })),
        }
      );
      const modelDurationMs = Date.now() - modelStartedAt;
      const structured = execution.result;
      const verifiedEvidence = normalizeGroundedAnalystEvidence(structured.evidenceTransactions, scopedContext);
      const droppedEvidenceCount = structured.evidenceTransactions.length - verifiedEvidence.length;

      const boundedStructured: AnalystStructuredAnswer = {
        ...structured,
        directAnswer: truncateAnalystProseToSentence(structured.directAnswer, 900),
        explanation: truncateAnalystProseToSentence(structured.explanation, 1800),
        missingInfoOrAssumptions: truncateAnalystProseToSentence(structured.missingInfoOrAssumptions, 1000),
        practicalNextConsideration: truncateAnalystProseToSentence(structured.practicalNextConsideration, 500),
        illustrativeAssumptions: truncateAnalystProseToSentence(structured.illustrativeAssumptions || '', 1000),
        relevantFigures: normalizeGroundedAnalystFigures(structured.relevantFigures.slice(0, 8), scopedContext),
        evidenceTransactions: verifiedEvidence.slice(0, 10).map((item) => ({
          date: item.date.slice(0, 40), counterparty: item.counterparty.slice(0, 120),
          amount: item.amount.slice(0, 100), referenceOrNote: item.referenceOrNote.slice(0, 250),
        })),
      };
      const boundedGroundingVerdict = validateStructuredAnalystResponseGrounding(boundedStructured, scopedContext);
      if (!boundedGroundingVerdict.grounded) {
        console.info('[Analyst] Deterministic response: model claims did not pass ledger grounding', JSON.stringify({
          ledgerDurationMs,
          contextDurationMs,
          modelDurationMs,
          promptBytes,
          groundingReasonCode: boundedGroundingVerdict.reasonCode,
        }));
        deterministicResponse();
        return;
      }
      console.info('[Analyst] Request completed', JSON.stringify({
        ledgerDurationMs,
        contextDurationMs,
        modelDurationMs,
        promptBytes,
        outputBytes: Buffer.byteLength(JSON.stringify(boundedStructured), 'utf8'),
        requestClass: conversationIntent,
        routingTier: tierClassification.tier,
        selectedModel: ANALYST_MODEL,
        attemptedModels,
        successfulModel: execution.modelUsed,
        usedFallback: false,
        evidenceDropped: droppedEvidenceCount,
        responseValidation: 'passed',
        recordsEvaluated: meta.recordsEvaluated,
      }));
      const answer = formatStructuredAnswerText(boundedStructured);

      res.json({
        answer,
        structured: boundedStructured,
        meta,
        analysisSource: 'ai',
      });
    } catch (err) {
      if (deterministicFallback && !(err instanceof BusinessAccessError) && !res.headersSent) {
        const classified = classifyGeminiError(err);
        console.warn('[Analyst] AI unavailable; returning deterministic ledger summary', JSON.stringify({
          code: classified.code,
          category: classified.category,
          elapsedMs: Date.now() - requestStartedAt,
        }));
        res.json({
          answer: formatUnavailableAnalystAnswer(deterministicFallback.answer),
          structured: { ...deterministicFallback.answer, directAnswer: AI_ANALYST_UNAVAILABLE_NOTICE + '\n\n' + deterministicFallback.answer.directAnswer },
          meta: deterministicFallback.meta,
          analysisSource: 'deterministic',
        });
        return;
      }
      sendClassifiedGeminiError(res, err, 'analyst');
    }
  });

  app.post('/api/ai/extract-entry', async (req, res) => {
    try {
      const { message, currentDraft, history, businessId, workspace, referenceToday } = (req.body || {}) as {
        message?: string;
        currentDraft?: Partial<ConversationalEntryDraft> | null;
        history?: Array<{ role: 'user' | 'model'; text: string }>;
        businessId?: string;
        workspace?: WorkspaceSnapshotInput;
        referenceToday?: string;
      };

      if (!message || typeof message !== 'string' || message.trim().length === 0) {
        res.status(400).json({ error: 'Please describe the transaction, invoice, or bill you want to record.' });
        return;
      }
      if (message.length > 1000) {
        res.status(400).json({ error: 'Entry description must be under 1,000 characters.' });
        return;
      }

      const ledger = await retrieveScopedBusinessLedger({
        businessId,
        authBearerToken: extractBearerToken(req.headers.authorization),
        workspacePayload: workspace,
      });

      const promptContext = buildExtractionPromptContext(ledger, referenceToday);
      const ai = getGeminiClient();

      const systemInstruction = [
        'You are the CashLens AI structured bookkeeping parser for Nigerian SMEs.',
        'Extract the business owner statement into a clean structured draft record.',
        'You MUST clearly distinguish between:',
        '1. "transaction": Actual completed cash inflow (income) or cash outflow (expense) that already happened.',
        '2. "receivable": Unpaid money a customer still owes the business (credit sale / "on credit" / "payable in X days" / unpaid invoice — MUST use recordKind="receivable" and paymentMethod="Credit Invoice", NEVER "transaction").',
        '3. "payable": Unpaid money the business owes a supplier or vendor (credit bill / unpaid bill — MUST use recordKind="payable" and paymentMethod="Credit Invoice").',
        '4. "estimate": Rough guess, projection, budget hope, or uncertain future expectation (e.g. "around", "maybe", "expect", "will probably cost next month").',
        '',
        'STRICT RULES:',
        '- NEVER invent missing names, dates, invoice references, or exact amounts.',
        '- If the statement describes moving/sweeping money between two of the business own accounts in business.ownedAccounts (an internal account transfer), set category="Internal Transfer", recordKind="estimate", isAmbiguous=true, and explain in clarificationQuestion that internal transfers do not change total business cash and should be flagged as Internal Transfer on Transactions.',
        '- If the counterparty is omitted (e.g. "I paid ₦45,000 for transportation") or generic (e.g. "my supplier", "a customer"), leave counterparty as "" (empty string), set isAmbiguous=true, include "counterparty" in missingFields, and ask a clear clarificationQuestion.',
        '- Resolve relative dates ("today", "yesterday") using referenceToday. If NO date is given for an actual transaction, leave date as "" (empty string), include "date" in missingFields, and set isAmbiguous=true (unless user explicitly says today).',
        '- If the user enters a negative amount (e.g. "-₦20,000") or an impossible calendar date (e.g. "2026-02-30"), set amount=0 or date="", isAmbiguous=true, include "amount"/"date" in missingFields, and ask for clarification instead of flipping signs or guessing dates.',
        '- For "receivable" or "payable", if payment terms like "in 14 days" are given, compute dueDate relative to date/referenceToday; if no due date or terms are stated, set dueDate to "" and include "dueDate" in missingFields and ask when payment is due.',
        '- If the user says they paid a supplier and openPayables exist in context, match linkedInvoiceId only when the supplier or reference clearly matches an open payable; otherwise ask whether it settles an existing bill.',
        '- Choose the closest category from allowedIncomeCategories or allowedExpenseCategories matching the transaction type.',
        '- If currentDraft and prior conversation are supplied, treat the new message as clarification/refinement and preserve already confirmed fields unless updated by the user.',
        '',
        'BUSINESS CONTEXT:',
        JSON.stringify(promptContext, null, 2),
        currentDraft ? `\nCURRENT DRAFT STATE:\n${JSON.stringify(currentDraft, null, 2)}` : '',
      ].join('\n');

      const sanitizedHistory = Array.isArray(history)
        ? history
            .filter(
              (item) =>
                item &&
                (item.role === 'user' || item.role === 'model') &&
                typeof item.text === 'string' &&
                item.text.trim().length > 0
            )
            .slice(-6)
            .map((item) => ({
              role: item.role,
              parts: [{ text: item.text.slice(0, 1200) }],
            }))
        : [];

      const cfg = getGeminiConfig();
      const { result: rawParsed } = await executeGeminiWithFallback(
        (modelName, signal) => {
          const chatConfig = createChatMessageConfig({
              systemInstruction,
              responseMimeType: 'application/json',
              ...(supportsThinkingLevel(modelName)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  recordKind: {
                    type: Type.STRING,
                    description: 'Must be one of: transaction, receivable, payable, estimate.',
                  },
                  type: {
                    type: Type.STRING,
                    description: 'income or expense.',
                  },
                  date: {
                    type: Type.STRING,
                    description: 'YYYY-MM-DD date of the event, or empty string if missing/unclear.',
                  },
                  dueDate: {
                    type: Type.STRING,
                    description: 'YYYY-MM-DD due date for receivable/payable, or empty string if not applicable or unknown.',
                  },
                  amount: {
                    type: Type.NUMBER,
                    description: 'Positive numeric amount in business currency, or 0 if not provided.',
                  },
                  counterparty: {
                    type: Type.STRING,
                    description: 'Specific customer, supplier, or payee name. Empty string if omitted or generic like "my supplier".',
                  },
                  category: {
                    type: Type.STRING,
                    description: 'Best matching category from allowedIncomeCategories or allowedExpenseCategories.',
                  },
                  description: {
                    type: Type.STRING,
                    description: 'Concise factual description from user statement.',
                  },
                  paymentMethod: {
                    type: Type.STRING,
                    description: 'Bank Transfer, POS Terminal, Cash, Cheque, or Credit Invoice.',
                  },
                  account: {
                    type: Type.STRING,
                    description: 'Matched owned account if stated, else primary owned account.',
                  },
                  reference: {
                    type: Type.STRING,
                    description: 'Invoice or receipt reference if stated, else empty string.',
                  },
                  notes: {
                    type: Type.STRING,
                    description: 'Short contextual note if helpful, else empty string.',
                  },
                  linkedInvoiceId: {
                    type: Type.STRING,
                    description: 'Matching open receivable/payable ID only if clearly identified, else empty string.',
                  },
                  isAmbiguous: {
                    type: Type.BOOLEAN,
                    description: 'True if important fields are missing, generic, uncertain, or it is an estimate.',
                  },
                  missingFields: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: 'List of missing/ambiguous field names such as date, dueDate, amount, counterparty, category, account, paymentMethod.',
                  },
                  clarificationQuestion: {
                    type: Type.STRING,
                    description: 'Plain-English follow-up question asking for missing or ambiguous details, or empty string if completely clear.',
                  },
                  classificationReason: {
                    type: Type.STRING,
                    description: 'Brief 1-sentence reason explaining why this was classified as transaction, receivable, payable, or estimate.',
                  },
                },
                required: [
                  'recordKind',
                  'type',
                  'date',
                  'dueDate',
                  'amount',
                  'counterparty',
                  'category',
                  'description',
                  'paymentMethod',
                  'account',
                  'reference',
                  'notes',
                  'linkedInvoiceId',
                  'isAmbiguous',
                  'missingFields',
                  'clarificationQuestion',
                  'classificationReason',
                ],
              },
            },
            signal
          );
          const chat = ai.chats.create({
            model: modelName,
            history: sanitizedHistory,
            config: chatConfig,
          });

          return chat.sendMessage({
            message: message.trim(),
            config: chatConfig,
          }).then((response) =>
            parseValidatedGeminiJson<RawExtractedEntryPayload>(response.text, isRawExtractedEntryPayload)
          );
        },
        cfg,
        { operation: 'extract-entry' }
      );
      const result = normalizeAndValidateExtractedEntry(rawParsed, ledger, referenceToday, message.trim());
      res.json(result);
    } catch (err) {
      sendClassifiedGeminiError(res, err, 'extract-entry');
    }
  });

  // Ensure unmatched /api/* routes or JSON body/middleware errors always return JSON, never HTML.
  app.use('/api', (_req, res) => {
    res.status(404).json({
      ok: false,
      error: 'API endpoint not found.',
      code: 'API_NOT_FOUND',
    });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api')) {
        if (err instanceof SyntaxError && 'body' in err) {
          res.status(400).json({
            ok: false,
            error: 'Invalid JSON request body.',
            code: 'INVALID_JSON_BODY',
          });
          return;
        }
        sendClassifiedGeminiError(res, err);
        return;
      }
      next(err);
    }
  );

  return app;
}

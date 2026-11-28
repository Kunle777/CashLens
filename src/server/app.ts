import 'dotenv/config';
import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  classifyGeminiError,
  executeGeminiWithFallback,
  GeminiExecutionError,
  GeminiStructuredResponseError,
  getGeminiClient,
  getGeminiConfig,
  isGeminiApiKeyConfigured,
  createChatMessageConfig,
  parseValidatedGeminiJson,
  isAnalystStructuredAnswer,
  isRawExtractedEntryPayload,
} from './geminiClient.ts';
import {
  buildQuestionFinancialContext,
  buildWeeklyInsightServerContext,
  BusinessAccessError,
  retrieveScopedBusinessLedger,
  type WorkspaceSnapshotInput,
} from './financialContextService.ts';
import { buildDeterministicAnalystAnswer, formatDeterministicAnalystAnswer, isAmbiguousAnalystFollowUp, resolveAnalystQuestion } from './deterministicAnalyst.ts';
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
  return modelName.startsWith('gemini-3') || modelName.startsWith('gemini-4');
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
    lines.push(
      'Figures: ' + s.relevantFigures.map((f) => `${f.label}: ${f.value}`).join('; ')
    );
  }
  if (s.explanation) lines.push(s.explanation);
  if (s.practicalNextConsideration) {
    lines.push(`Next consideration: ${s.practicalNextConsideration}`);
  }
  return lines.join('\n');
}

function normalizedMoneyClaims(value: string): number[] {
  const claims: number[] = [];
  const pattern = /(?:\bNGN\b|[\u20a6$€£¥])\s*(-?\d[\d,]*(?:\.\d+)?)\s*([kmb])?/gi;
  for (const match of value.matchAll(pattern)) {
    const amount = Number(match[1].replace(/,/g, ''));
    const multiplier = match[2]?.toLowerCase() === 'k' ? 1_000 : match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2]?.toLowerCase() === 'b' ? 1_000_000_000 : 1;
    if (Number.isFinite(amount)) claims.push(Math.round(amount * multiplier * 100) / 100);
  }
  return claims;
}

export function isAnalystResponseGrounded(
  answer: AnalystStructuredAnswer,
  verifiedContext: Record<string, unknown>
): boolean {
  const contextText = JSON.stringify(verifiedContext);
  const responseText = [answer.directAnswer, answer.explanation, answer.missingInfoOrAssumptions].join(' ');
  const supportedMoney = new Set<number>();
  const supportedPercentages = new Set<number>();
  const visit = (value: unknown, key = ''): void => {
    if (typeof value === 'string') {
      normalizedMoneyClaims(value).forEach((amount) => supportedMoney.add(amount));
      if (/percent|percentage|pct|share/i.test(key)) {
        const numeric = Number(value.replace(/[^\d.+-]/g, ''));
        if (Number.isFinite(numeric)) supportedPercentages.add(numeric);
      }
      return;
    }
    if (typeof value === 'number' && /percent|percentage|pct|share/i.test(key) && Number.isFinite(value)) {
      supportedPercentages.add(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, key));
      return;
    }
    if (value && typeof value === 'object') {
      Object.entries(value as Record<string, unknown>).forEach(([childKey, child]) => visit(child, childKey));
    }
  };
  visit(verifiedContext);

  if (normalizedMoneyClaims(responseText).some((amount) => !supportedMoney.has(amount))) return false;
  const claimedPercentages = [...responseText.matchAll(/\b(\d+(?:\.\d+)?)%/g)].map((match) => Number(match[1]));
  if (claimedPercentages.some((percentage) => !supportedPercentages.has(percentage))) return false;
  const claimedDates = responseText.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  if (claimedDates.some((date) => !contextText.includes(date))) return false;
  if (answer.relevantFigures.some((item) => !contextText.includes(item.value))) return false;
  if (answer.evidenceTransactions.some((item) =>
    !contextText.includes(item.date) || !contextText.includes(item.counterparty) ||
    !contextText.includes(item.amount) || !contextText.includes(item.referenceOrNote)
  )) return false;
  if (/customers? (?:delayed|stopped|increased|reduced)|suppliers? (?:raised|increased|reduced) prices|prices? (?:rose|increased|fell) because/i.test(responseText)) return false;
  return true;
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
      const { question, history, businessId, selectedPeriod, workspace } = (req.body || {}) as {
        question?: string;
        history?: Array<{ role: 'user' | 'model'; text: string }>;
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

      const safeHistory = Array.isArray(history)
        ? history.filter((item) => item && (item.role === 'user' || item.role === 'model') && typeof item.text === 'string' && item.text.trim())
          .slice(-4).map((item) => ({ role: item.role, text: item.text.slice(0, 600) }))
        : [];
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
        answer: formatDeterministicAnalystAnswer(deterministic),
        structured: deterministic,
        meta,
        analysisSource: 'deterministic',
      });

      if (isAmbiguousAnalystFollowUp(question.trim()) && contextQuestion === question.trim()) {
        const clarification: AnalystStructuredAnswer = {
          directAnswer: 'Which figure are you referring to? Tell me the amount or expense you mean, and I’ll check it against this business’s records.',
          relevantFigures: [],
          explanation: '',
          evidenceTransactions: [],
          missingInfoOrAssumptions: '',
          practicalNextConsideration: '',
        };
        res.json({ answer: clarification.directAnswer, structured: clarification, meta, analysisSource: 'deterministic' });
        return;
      }

      // Vercel is configured for 30 seconds. Stop application work by 25.5 seconds,
      // leaving 4.5 seconds for platform overhead and a 1.5-second response window
      // inside that deadline. The existing 27-second browser timeout keeps 1.5 seconds
      // for network delivery. Reserve 7 seconds within the model deadline for fallback.
      // Each primary attempt is capped at 9.5 seconds; transient retries may use only
      // time above the fallback reserve, while a timeout immediately yields to fallback.
      const geminiDeadlineAtMs = responseDeadlineAtMs - 1_500;
      const fallbackReserveMs = 7_000;
      if (geminiDeadlineAtMs - Date.now() <= fallbackReserveMs + 500) {
        console.info('[Analyst] Deterministic response: insufficient AI budget', JSON.stringify({
          ledgerDurationMs,
          contextDurationMs,
          remainingRequestMs: Math.max(0, responseDeadlineAtMs - Date.now()),
        }));
        deterministicResponse();
        return;
      }

      const promptStartedAt = Date.now();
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
        'A short topic hint may be included with a follow-up question. It identifies the subject only; use only the freshly retrieved scoped financial context for financial facts.',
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
        'SCOPED BUSINESS FINANCIAL CONTEXT:',
        JSON.stringify(scopedContext, null, 2),
      ].join('\n');

      // Previous assistant messages may contain amounts from an earlier workspace. Keep only a
      // safe topic hint in the current question; never send prior financial answers to Gemini.
      const sanitizedHistory: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

      const promptBytes = Buffer.byteLength(systemInstruction, 'utf8') +
        Buffer.byteLength(JSON.stringify(sanitizedHistory), 'utf8') +
        Buffer.byteLength(question.trim(), 'utf8');
      const requestClass = /\b(receivable|owe me|overdue|customer)\b/i.test(question) ? 'receivables'
        : /\b(payable|bill|supplier|owe to)\b/i.test(question) ? 'payables'
        : /\b(expense|spend|cost)\b/i.test(question) ? 'expenses'
        : /\b(sales|collect|received)\b/i.test(question) ? 'sales_and_collections'
        : /\b(cash|balance|afford|runway)\b/i.test(question) ? 'cash_position'
        : 'general';
      console.info('[Analyst] Request prepared', JSON.stringify({
        ledgerDurationMs,
        ...dataPhaseDurations,
        contextDurationMs,
        promptPreparationMs: Date.now() - promptStartedAt,
        promptBytes,
        requestClass,
        historyTurns: sanitizedHistory.length,
        recordsEvaluated: meta.recordsEvaluated,
      }));

      const cfg = getGeminiConfig();
      const modelStartedAt = Date.now();
      const execution = await executeGeminiWithFallback(
        (modelName, signal) => {
          const chatConfig = createChatMessageConfig({
              systemInstruction,
              responseMimeType: 'application/json',
              maxOutputTokens: 1200,
              ...(supportsThinkingLevel(modelName)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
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
                    description: 'Exact deterministic figures from the context supporting the answer.',
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        label: { type: Type.STRING },
                        value: { type: Type.STRING },
                        basis: { type: Type.STRING },
                      },
                      required: ['label', 'value', 'basis'],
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
                        date: { type: Type.STRING },
                        counterparty: { type: Type.STRING },
                        amount: { type: Type.STRING },
                        referenceOrNote: { type: Type.STRING },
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
                      'One concise, practical business consideration without giving tax, lending, or profit guarantees.',
                  },
                },
                required: [
                  'directAnswer',
                  'relevantFigures',
                  'explanation',
                  'evidenceTransactions',
                  'missingInfoOrAssumptions',
                  'practicalNextConsideration',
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
            message: contextQuestion,
            config: chatConfig,
          }).then((response) => {
            const parsed = parseValidatedGeminiJson<AnalystStructuredAnswer>(response.text, isAnalystStructuredAnswer);
            if (!isAnalystResponseGrounded(parsed, scopedContext)) {
              throw new GeminiStructuredResponseError('invalid_schema');
            }
            return parsed;
          });
        },
        cfg,
        {
          operation: 'analyst',
          deadlineAtMs: geminiDeadlineAtMs,
          fallbackReserveMs,
          maxRetries: 1,
          retryTimeouts: false,
          onAttemptDiagnostic: (event) => console.info('[Analyst] Model attempt', JSON.stringify(event)),
        }
      );
      const modelDurationMs = Date.now() - modelStartedAt;
      const structured = execution.result;

      const boundedStructured: AnalystStructuredAnswer = {
        ...structured,
        directAnswer: structured.directAnswer.slice(0, 900),
        explanation: structured.explanation.slice(0, 1800),
        missingInfoOrAssumptions: structured.missingInfoOrAssumptions.slice(0, 1000),
        practicalNextConsideration: structured.practicalNextConsideration.slice(0, 500),
        relevantFigures: structured.relevantFigures.slice(0, 8).map((item) => ({
          label: item.label.slice(0, 100), value: item.value.slice(0, 100), basis: item.basis.slice(0, 300),
        })),
        evidenceTransactions: structured.evidenceTransactions.slice(0, 10).map((item) => ({
          date: item.date.slice(0, 40), counterparty: item.counterparty.slice(0, 120),
          amount: item.amount.slice(0, 100), referenceOrNote: item.referenceOrNote.slice(0, 250),
        })),
      };
      if (!isAnalystResponseGrounded(boundedStructured, scopedContext)) {
        console.info('[Analyst] Deterministic response: model claims did not pass ledger grounding', JSON.stringify({
          ledgerDurationMs,
          contextDurationMs,
          modelDurationMs,
          promptBytes,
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
        requestClass,
        responseValidation: 'passed',
        usedFallback: execution.usedFallback,
        recordsEvaluated: meta.recordsEvaluated,
      }));
      boundedStructured.practicalNextConsideration = deterministic.practicalNextConsideration;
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
          answer: formatDeterministicAnalystAnswer(deterministicFallback.answer),
          structured: deterministicFallback.answer,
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

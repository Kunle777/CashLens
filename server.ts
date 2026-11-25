import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  classifyGeminiError,
  executeGeminiWithFallback,
  GeminiExecutionError,
  getGeminiClient,
  getGeminiConfig,
  isGeminiApiKeyConfigured,
} from './src/server/geminiClient.ts';
import {
  buildQuestionFinancialContext,
  buildWeeklyInsightServerContext,
  BusinessAccessError,
  retrieveScopedBusinessLedger,
  type WorkspaceSnapshotInput,
} from './src/server/financialContextService.ts';
import {
  buildExtractionPromptContext,
  normalizeAndValidateExtractedEntry,
  type RawExtractedEntryPayload,
} from './src/server/conversationalEntryService.ts';
import type {
  AnalystStructuredAnswer,
  ConversationalEntryDraft,
  ReportingPeriod,
} from './src/types/finance.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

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

function sendClassifiedGeminiError(res: express.Response, err: unknown): void {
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
    res.status(classified.status).json({
      ok: false,
      error: classified.message,
      code: classified.code,
      category: classified.category,
      retryable: classified.retryable,
      configuredModel: cfg.defaultModel,
      fallbackModel: cfg.fallbackModel,
      primaryAttempt: {
        model: err.primaryFailure.model,
        code: err.primaryFailure.classified.code,
        category: err.primaryFailure.classified.category,
        detail: err.primaryFailure.upstreamDetail,
      },
      ...(err.fallbackFailure
        ? {
            fallbackAttempt: {
              model: err.fallbackFailure.model,
              code: err.fallbackFailure.classified.code,
              category: err.fallbackFailure.classified.category,
              detail: err.fallbackFailure.upstreamDetail,
            },
          }
        : {}),
    });
    return;
  }

  const classified = classifyGeminiError(err);
  res.status(classified.status).json({
    ok: false,
    error: classified.message,
    code: classified.code,
    category: classified.category,
    retryable: classified.retryable,
    configuredModel: cfg.defaultModel,
    fallbackModel: cfg.fallbackModel,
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    const cfg = getGeminiConfig();
    res.json({
      status: 'ok',
      service: 'cashlens-ai',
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
        (modelName) =>
          ai.models.generateContent({
            model: modelName,
            contents: 'Reply with exactly: OK',
            config: supportsThinkingLevel(modelName)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : undefined,
          }),
        cfg,
        { operation: 'health' }
      );

      const reply = (execution.result.text ?? '').trim();
      res.json({
        ok: true,
        status: 'ok',
        apiKeyConfigured,
        configuredModel: execution.configuredModel,
        fallbackModel: execution.fallbackModel,
        activeModel: execution.modelUsed,
        usedFallback: execution.usedFallback,
        latencyMs: Date.now() - startedAt,
        reply,
      });
    } catch (err) {
      sendClassifiedGeminiError(res, err);
    }
  });

  app.post('/api/ai/weekly-insight', async (req, res) => {
    try {
      const { businessId, selectedPeriod, workspace } = req.body as {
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

      const { result: response, modelUsed, usedFallback } = await executeGeminiWithFallback(
        (modelName) =>
          ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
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
      res.json({ insight: parsed, modelUsed, usedFallback });
    } catch (err) {
      sendClassifiedGeminiError(res, err);
    }
  });

  app.post('/api/ai/analyst', async (req, res) => {
    try {
      const { question, history, businessId, selectedPeriod, workspace } = req.body as {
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

      const safePeriod: ReportingPeriod =
        selectedPeriod && VALID_PERIODS.has(selectedPeriod) ? selectedPeriod : '30d';

      const ledger = await retrieveScopedBusinessLedger({
        businessId,
        authBearerToken: extractBearerToken(req.headers.authorization),
        workspacePayload: workspace,
      });

      const { scopedContext, meta, insufficientData } = buildQuestionFinancialContext({
        ledger,
        question: question.trim(),
        selectedPeriod: safePeriod,
      });

      const ai = getGeminiClient();
      const systemInstruction = [
        'You are CashLens AI Analyst, a practical financial intelligence assistant for Nigerian small and medium-sized business owners.',
        'Use conversational, concise, non-technical language suited to a busy SME owner.',
        'You MUST answer strictly from the verified, question-scoped financial context supplied below.',
        '',
        'STRICT GUARDRAILS:',
        '- NEVER invent transactions, balances, customers, or suppliers.',
        '- NEVER calculate financial totals from guesses; cite only the deterministic figures in the context.',
        '- NEVER claim a business is profitable based only on cash inflows, bank statements, or cash balance. Always distinguish cash position/movement from profit.',
        '- NEVER present forecasts or projections as guaranteed outcomes.',
        '- NEVER give tax, investment, or lending guarantees.',
        '- NEVER pretend missing records exist. If insufficientData is true or records needed to answer the question are missing, state clearly what is missing rather than guessing.',
        '',
        insufficientData
          ? 'IMPORTANT: This workspace currently has no recorded transactions, receivables, or payables. Explain clearly what records are missing and what the owner needs to add or import.'
          : 'Explain clearly using exact currency figures, percentages, dates, and real counterparties from the scoped context.',
        '',
        'SCOPED BUSINESS FINANCIAL CONTEXT:',
        JSON.stringify(scopedContext, null, 2),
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
            .slice(-8)
            .map((item) => ({
              role: item.role,
              parts: [{ text: item.text.slice(0, 2000) }],
            }))
        : [];

      const cfg = getGeminiConfig();
      const { result: response, modelUsed, usedFallback } = await executeGeminiWithFallback(
        (modelName) => {
          const chat = ai.chats.create({
            model: modelName,
            history: sanitizedHistory,
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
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
          });

          return chat.sendMessage({
            message: question.trim(),
          });
        },
        cfg,
        { operation: 'analyst' }
      );

      const rawJson = (response.text ?? '').trim();
      if (!rawJson) {
        res.status(502).json({ error: 'Empty response received from AI Analyst.' });
        return;
      }

      const structured = JSON.parse(rawJson) as AnalystStructuredAnswer;
      const answer = formatStructuredAnswerText(structured);

      res.json({
        answer,
        structured,
        meta,
        modelUsed,
        usedFallback,
      });
    } catch (err) {
      sendClassifiedGeminiError(res, err);
    }
  });

  app.post('/api/ai/extract-entry', async (req, res) => {
    try {
      const { message, currentDraft, history, businessId, workspace, referenceToday } = req.body as {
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
        '2. "receivable": Unpaid money a customer still owes the business (credit sale / unpaid invoice — NOT received cash).',
        '3. "payable": Unpaid money the business owes a supplier or vendor (unpaid bill — NOT yet paid).',
        '4. "estimate": Rough guess, projection, budget hope, or uncertain future expectation (e.g. "around", "maybe", "will probably cost next month").',
        '',
        'STRICT RULES:',
        '- NEVER invent missing names, dates, invoice references, or exact amounts.',
        '- If the counterparty is omitted (e.g. "I paid ₦45,000 for transportation") or generic (e.g. "my supplier", "a customer"), leave counterparty as "" (empty string), set isAmbiguous=true, include "counterparty" in missingFields, and ask a clear clarificationQuestion.',
        '- Resolve relative dates ("today", "yesterday") using referenceToday. If NO date is given for an actual transaction, leave date as "" (empty string), include "date" in missingFields, and set isAmbiguous=true (unless user explicitly says today).',
        '- For "receivable" or "payable", if no due date is stated, set dueDate to "" and include "dueDate" in missingFields and ask when payment is due.',
        '- If the user says they paid a supplier and openPayables exist in context, mention matching suppliers in clarificationQuestion or ask whether it settles an existing bill.',
        '- Choose the closest category from allowedIncomeCategories or allowedExpenseCategories.',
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
      const { result: response, modelUsed, usedFallback } = await executeGeminiWithFallback(
        (modelName) => {
          const chat = ai.chats.create({
            model: modelName,
            history: sanitizedHistory,
            config: {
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
          });

          return chat.sendMessage({
            message: message.trim(),
          });
        },
        cfg,
        { operation: 'extract-entry' }
      );

      const rawJson = (response.text ?? '').trim();
      if (!rawJson) {
        res.status(502).json({ error: 'Empty extraction response received from AI.' });
        return;
      }

      const rawParsed = JSON.parse(rawJson) as RawExtractedEntryPayload;
      const result = normalizeAndValidateExtractedEntry(rawParsed, ledger, referenceToday);
      res.json({ ...result, modelUsed, usedFallback });
    } catch (err) {
      sendClassifiedGeminiError(res, err);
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

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CashLens AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error(
    'Failed to start CashLens AI server:',
    err instanceof Error ? err.message : 'Unexpected startup error'
  );
  process.exit(1);
});

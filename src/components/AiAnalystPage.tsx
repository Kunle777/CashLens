import { useState, useRef, useEffect } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bot,
  FileText,
  MessageSquarePlus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { isLocalPreviewBusinessId, isRegisteredBusinessId } from '../data/demoBusiness';
import { AiRequestStatus } from './LoadingStates';
import {
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  isAbortError,
  parseApiJsonResponse,
  resolveApiUrl,
} from '../lib/apiClient';
import { calculateFinancialMetrics, formatCurrency } from '../lib/finance';
import { auth, getCurrentUserIdToken, subscribeToAuth } from '../lib/firebase';
import type {
  AnalystMessage,
  AnalystResponseMetadata,
  AnalystStructuredAnswer,
  Business,
  Payable,
  Receivable,
  ReportingPeriod,
  Transaction,
} from '../types/finance';

interface AiAnalystPageProps {
  settings: Business;
  transactions: Transaction[];
  receivables: Receivable[];
  payables: Payable[];
  period: ReportingPeriod;
  onOpenConversationalEntry?: (initialStatement?: string) => void;
}

function looksLikeFinancialEntryStatement(text: string): boolean {
  const t = text.trim();
  if (!t || t.endsWith('?')) return false;
  return /\b(i|we)\s+(received|paid|spent|bought|sold|transferred|collected|owe)\b|\bstill\s+owes?\s+(me|us)\b|\bowes?\s+(me|us)\b/i.test(
    t
  );
}

const SUGGESTED_QUESTIONS = [
  'Why is my cash position reducing even though sales increased?',
  'Which expenses increased this month?',
  'Who owes my business money?',
  'What are my largest expenses?',
  'Can I afford a ₦2 million stock purchase?',
  'What should I pay attention to this week?',
];

function formatDataSourceLabel(
  source: 'server_demo_repository' | 'firestore_scoped' | 'validated_workspace_snapshot'
): string {
  switch (source) {
    case 'server_demo_repository':
      return 'Server Demo Ledger';
    case 'firestore_scoped':
      return 'Cloud Ledger (Scoped)';
    case 'validated_workspace_snapshot':
      return 'Validated Workspace Ledger';
  }
}

function renderFormattedLine(line: string, idx: number) {
  const trimmed = line.trim();
  if (!trimmed) return <div key={idx} className="h-2" />;

  const formatInline = (text: string) => {
    const segments = text.split(/(\*\*[^*]+\*\*)/g);
    return segments.map((seg, i) => {
      if (seg.startsWith('**') && seg.endsWith('**')) {
        return (
          <strong key={i} className="font-semibold text-[#0F1E36]">
            {seg.slice(2, -2)}
          </strong>
        );
      }
      return <span key={i}>{seg}</span>;
    });
  };

  if (trimmed.startsWith('### ') || trimmed.startsWith('## ')) {
    const title = trimmed.replace(/^#{2,3}\s+/, '');
    return (
      <h4 key={idx} className="text-xs font-bold text-[#0F1E36] mt-3 mb-1">
        {formatInline(title)}
      </h4>
    );
  }

  if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
    return (
      <div key={idx} className="flex items-start gap-2 text-xs text-slate-700 leading-relaxed pl-1">
        <span className="text-emerald-700 font-bold mt-0.5">•</span>
        <span>{formatInline(trimmed.slice(2))}</span>
      </div>
    );
  }

  return (
    <p key={idx} className="text-xs text-slate-700 leading-relaxed">
      {formatInline(trimmed)}
    </p>
  );
}

function StructuredAnswerView({
  structured,
  meta,
}: {
  structured: AnalystStructuredAnswer;
  meta?: AnalystResponseMetadata;
}) {
  return (
    <div className="space-y-4 text-xs text-slate-800">
      {/* 1. Direct Answer */}
      <div>
        <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 mb-1">
          CashLens Analyst
        </div>
        <p className="text-[13px] font-semibold text-[#0F1E36] leading-relaxed">
          {structured.directAnswer}
        </p>
      </div>

      {/* 2. Supporting Ledger Figures */}
      {structured.relevantFigures.length > 0 && (
        <div className="pt-3.5 border-t border-slate-100">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Figures from your records
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
            {structured.relevantFigures.map((fig, idx) => (
              <div key={`${fig.label}-${idx}`} className="pb-2 border-b border-slate-100 last:border-b-0">
                <div className="text-[11px] text-slate-500">{fig.label}</div>
                <div className="text-sm font-bold text-[#0F1E36] font-mono tabular-nums mt-0.5">
                  {fig.value}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">{fig.basis}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. Explanation */}
      {structured.explanation && (
        <div className="pt-3.5 border-t border-slate-100">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
            More detail
          </div>
          <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
            {structured.explanation}
          </p>
        </div>
      )}

      {/* 4. Evidence / Source Transactions */}
      {structured.evidenceTransactions.length > 0 && (
        <div className="pt-3.5 border-t border-slate-100">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Supporting records
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200/80 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-1.5 pr-3">Counterparty & Note</th>
                  <th className="py-1.5 px-3">Date</th>
                  <th className="py-1.5 pl-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {structured.evidenceTransactions.map((ev, idx) => (
                  <tr key={`${ev.date}-${ev.counterparty}-${idx}`}>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-[#0F1E36]">{ev.counterparty}</div>
                      <div className="text-[11px] text-slate-500 truncate max-w-sm">
                        {ev.referenceOrNote}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-slate-500 whitespace-nowrap tabular-nums">
                      {ev.date || '—'}
                    </td>
                    <td className="py-2 pl-3 text-right font-semibold text-[#0F1E36] font-mono tabular-nums whitespace-nowrap">
                      {ev.amount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. Missing Info or Assumptions (Estimates vs Facts boundary) */}
      {structured.missingInfoOrAssumptions &&
        structured.missingInfoOrAssumptions.trim().toLowerCase() !== 'none' && (
          <div className="pt-3.5 border-t border-slate-100 flex items-start gap-2 text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-800 mb-0.5">
                Record notes
              </div>
              <p className="text-[11px] text-amber-900/90 leading-relaxed">
                {structured.missingInfoOrAssumptions}
              </p>
            </div>
          </div>
        )}

      {/* 6. Illustrative Assumptions (hypothetical, not ledger figures) */}
      {structured.illustrativeAssumptions && (
        <div className="pt-3.5 border-t border-slate-100 flex items-start gap-2 text-amber-900">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-800 mb-0.5">
              Illustrative assumptions (hypothetical)
            </div>
            <p className="text-[11px] text-amber-900/90 leading-relaxed whitespace-pre-line">
              {structured.illustrativeAssumptions}
            </p>
          </div>
        </div>
      )}

      {/* 7. Practical Next Consideration */}
      {structured.practicalNextConsideration && (
        <div className="pt-3.5 border-t border-slate-100">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#0F294A] mb-0.5">
            You could also
          </div>
          <p className="text-xs text-[#0F1E36] leading-relaxed">
            {structured.practicalNextConsideration}
          </p>
        </div>
      )}

      {meta && (
        <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>Period analysed: {meta.resolvedPeriodLabel}</span>
          <span>
            {formatDataSourceLabel(meta.dataSource)} · {meta.recordsEvaluated} records
          </span>
        </div>
      )}
    </div>
  );
}

export function AiAnalystPage({
  settings,
  transactions,
  receivables,
  payables,
  period,
  onOpenConversationalEntry,
}: AiAnalystPageProps) {
  const [messages, setMessages] = useState<AnalystMessage[]>([]);
  const [authIdentity, setAuthIdentity] = useState(() => auth.currentUser?.uid ?? null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const requestAbortRef = useRef<AbortController | null>(null);
  const requestInFlightRef = useRef(false);

  useEffect(() => subscribeToAuth((user) => setAuthIdentity(user?.uid ?? null)), []);

  const metrics = calculateFinancialMetrics(transactions, receivables, payables, settings, period);
  const cur = settings.currency;
  const isEmptyLedger =
    transactions.length === 0 && receivables.length === 0 && payables.length === 0;

  useEffect(() => {
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    requestInFlightRef.current = false;
    setMessages([]);
    setInput('');
    setError(null);
    setLastFailedQuestion(null);
    setLoading(false);
    return () => {
      requestAbortRef.current?.abort();
    };
  }, [settings.id, authIdentity]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, error]);

  async function submitQuestion(questionText: string, isRetry = false) {
    const trimmed = questionText.trim();
    if (!trimmed || loading || requestInFlightRef.current) return;

    if (!isRetry && onOpenConversationalEntry && looksLikeFinancialEntryStatement(trimmed)) {
      setInput('');
      onOpenConversationalEntry(trimmed);
      return;
    }

    setError(null);
    setLastFailedQuestion(null);

    const historySource = isRetry ? messages.slice(0, -1) : messages;

    if (!isRetry) {
      const userMessage: AnalystMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: trimmed,
        timestamp: new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, userMessage]);
      setInput('');
    }

    setLoading(true);
    requestInFlightRef.current = true;
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;

    try {
      const isRegistered = isRegisteredBusinessId(settings.id);
      const idToken = await getCurrentUserIdToken();
      if (controller.signal.aborted) return;
      if (isRegistered && !idToken) {
        throw new Error('Please sign in with the business owner account to run AI analysis.');
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }

      const bodyPayload: Record<string, unknown> = {
        question: trimmed,
        history: historySource.map((m) => ({ role: m.role, text: m.text })),
        historyBusinessId: settings.id,
        businessId: settings.id,
        selectedPeriod: period,
      };
      if (!isRegistered && (settings.isDemo || isLocalPreviewBusinessId(settings.id))) {
        bodyPayload.workspace = {
          business: settings,
          transactions,
          receivables,
          payables,
        };
      }

      const res = await fetchWithTimeout(
        resolveApiUrl('/api/ai/analyst'),
        {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        },
        DEFAULT_AI_REQUEST_TIMEOUT_MS
      );

      const data = await parseApiJsonResponse<{
        answer: string;
        structured?: AnalystStructuredAnswer;
        meta?: AnalystResponseMetadata;
          analysisSource?: 'ai' | 'deterministic' | 'acknowledgement' | 'clarification';
      }>(res, 'AI Analyst request failed.');

      const modelMessage: AnalystMessage = {
        id: `m-${Date.now()}`,
        role: 'model',
        text: data.answer,
        structured: data.structured,
        meta: data.meta,
        analysisSource: data.analysisSource || 'ai',
        timestamp: new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' }),
      };
      if (!controller.signal.aborted) {
        setMessages((prev) => [...prev, modelMessage]);
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to reach AI Analyst.');
      setLastFailedQuestion(trimmed);
    } finally {
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
        requestInFlightRef.current = false;
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F1E36] tracking-tight">
            AI Financial Analyst
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Ask plain-language questions grounded in your deterministic ledger, receivables, and
            payables.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenConversationalEntry && (
            <button
              type="button"
              onClick={() => onOpenConversationalEntry()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50/90 border border-emerald-200 rounded-lg hover:bg-emerald-100/80 whitespace-nowrap"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>Record Entry (AI)</span>
            </button>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setError(null);
                setLastFailedQuestion(null);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Session</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Financial Intelligence Workspace */}
        <div className="lg:col-span-2 bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl flex flex-col min-h-[580px] max-h-[78vh] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200/80 flex items-center justify-between gap-3 bg-[#F7F8F6]/60">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="w-4 h-4 text-emerald-700 shrink-0" />
              <span className="text-xs font-semibold text-[#0F1E36] truncate">
                Ledger-Grounded Intelligence · {settings.name}
              </span>
            </div>
            <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
              {metrics.periodLabel}
            </span>
          </div>

          {/* Analysis Feed / Empty States */}
          <div className="flex-1 p-5 overflow-y-auto space-y-5">
            {messages.length === 0 && (
              <div className="space-y-6 py-2">
                {isEmptyLedger ? (
                  <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/75 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-950">
                      <FileText className="w-4 h-4 text-amber-700" />
                      <span>No Financial Records Loaded Yet</span>
                    </div>
                    <p className="text-xs text-amber-900/90 leading-relaxed">
                      This workspace currently has zero recorded transactions, customer receivables,
                      or supplier payables. Add manual entries or import a CSV/Excel statement on the
                      Transactions page so the AI Analyst can compute figures and cite real
                      evidence.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-800">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Server-Verified Deterministic Calculations</span>
                    </div>
                    <h2 className="text-base font-semibold text-[#0F1E36]">
                      Investigate cash flow, receivables, or spending drivers
                    </h2>
                    <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
                      Every response separates verified facts from assumptions and cites real records
                      from your {transactions.length} transactions,{' '}
                      {metrics.pendingReceivableCount} open receivables, and{' '}
                      {metrics.pendingPayableCount} supplier bills.
                    </p>
                  </div>
                )}

                <div className="space-y-2.5 pt-2 border-t border-slate-100">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Common SME Financial Questions
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        disabled={loading}
                        onClick={() => submitQuestion(q)}
                        className="group flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs font-medium text-[#0F1E36] bg-[#F7F8F6] hover:bg-emerald-50/60 border border-slate-200/90 hover:border-emerald-300 rounded-lg text-left transition-colors disabled:opacity-50"
                      >
                        <span className="leading-snug">{q}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-700 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.role === 'user' ? (
                  <div className="max-w-[85%] rounded-xl px-4 py-2.5 bg-[#0F294A] text-white">
                    <p className="text-xs leading-relaxed">{msg.text}</p>
                    <div className="text-[10px] mt-1.5 text-slate-300 tabular-nums text-right">
                      {msg.timestamp}
                    </div>
                  </div>
                ) : (
                  <div className="w-full rounded-xl p-4 sm:p-5 bg-[#F7F8F6]/70 border border-slate-200/90 text-slate-800">
                    {msg.analysisSource === 'deterministic' && (
                      <div className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-1 text-[10px] font-semibold text-blue-800 border border-blue-100">
                        <ShieldCheck className="h-3 w-3" />
                        System-generated summary
                      </div>
                    )}
                    {msg.structured ? (
                      <StructuredAnswerView structured={msg.structured} meta={msg.meta} />
                    ) : (
                      <div className="space-y-1">
                        {msg.text.split('\n').map((line, i) => renderFormattedLine(line, i))}
                      </div>
                    )}
                    <div className="text-[10px] mt-3 text-slate-400 tabular-nums">
                      Generated at {msg.timestamp}
                    </div>
                  </div>
                )}
              </div>
            ))}

            {loading && (
              <AiRequestStatus label="Preparing your AI Analyst response" requestPath="/api/ai/analyst" />
            )}

            {error && (
              <div className="p-3.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">AI Analysis Unavailable</div>
                    <p className="mt-0.5 text-red-700">{error}</p>
                  </div>
                </div>
                {lastFailedQuestion && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => submitQuestion(lastFailedQuestion, true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-800 bg-white border border-red-200 rounded-lg hover:bg-red-100 shrink-0 self-start sm:self-center whitespace-nowrap"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry Query</span>
                  </button>
                )}
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Query Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitQuestion(input);
            }}
            className="p-3.5 border-t border-slate-200/80 bg-white flex items-center gap-2.5"
          >
            <input
              type="text"
              aria-label="Ask a financial intelligence question"
              placeholder="Ask e.g. Why is my cash position reducing even though sales increased?"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={loading}
              className="flex-1 px-3.5 py-2.5 text-xs border border-slate-200 rounded-lg bg-[#F7F8F6]/60 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Ask Analyst</span>
            </button>
          </form>
        </div>

        {/* Verified Ledger Context Snapshot Rail */}
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-4">
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-[#0F1E36]">Verified Ledger Snapshot</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Deterministic figures for {metrics.periodLabel}
            </p>
          </div>

          <dl className="space-y-3 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Cash Position</dt>
              <dd className="font-bold text-[#0F1E36] font-mono tabular-nums">
                {formatCurrency(metrics.recordedCashPosition, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Money Received</dt>
              <dd className="font-semibold text-emerald-700 font-mono tabular-nums">
                {formatCurrency(metrics.totalMoneyReceived, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Expenses Paid</dt>
              <dd className="font-semibold text-[#0F1E36] font-mono tabular-nums">
                {formatCurrency(metrics.totalMoneySpent, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Net Cash Movement</dt>
              <dd
                className={`font-semibold font-mono tabular-nums ${
                  metrics.netCashMovement >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {metrics.netCashMovement >= 0 ? '+' : ''}
                {formatCurrency(metrics.netCashMovement, cur)}
              </dd>
            </div>
            <div className="pt-3 border-t border-slate-100 flex justify-between gap-2">
              <dt className="text-slate-500">Customer Receivables</dt>
              <dd className="font-semibold text-amber-700 font-mono tabular-nums">
                {formatCurrency(metrics.outstandingReceivables, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Supplier Payables</dt>
              <dd className="font-semibold text-[#0F1E36] font-mono tabular-nums">
                {formatCurrency(metrics.outstandingPayables, cur)}
              </dd>
            </div>
          </dl>

          {messages.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Follow-Up Prompts
              </div>
              <div className="space-y-1.5">
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={loading}
                    onClick={() => submitQuestion(q)}
                    className="w-full text-left px-3 py-2 text-xs text-slate-700 hover:text-[#0F1E36] hover:bg-[#F7F8F6] border border-slate-200/80 rounded-lg transition-colors disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

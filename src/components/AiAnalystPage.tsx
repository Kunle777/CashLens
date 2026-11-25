import { useState, useRef, useEffect } from 'react';
import {
  AlertCircle,
  Bot,
  FileText,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import { isLocalPreviewBusinessId, isRegisteredBusinessId } from '../data/demoBusiness';
import { parseApiJsonResponse } from '../lib/apiClient';
import { calculateFinancialMetrics, formatCurrency } from '../lib/finance';
import { getCurrentUserIdToken } from '../lib/firebase';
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
          <strong key={i} className="font-semibold text-slate-900">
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
      <h4 key={idx} className="text-xs font-bold text-slate-900 mt-3 mb-1">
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
  meta?: AnalystMessage['meta'];
}) {
  return (
    <div className="space-y-3.5 text-xs text-slate-800">
      {/* 1. Direct Answer */}
      <div className="bg-white border border-slate-200 rounded-lg p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 mb-1">
          Direct Answer
        </div>
        <p className="text-xs font-medium text-slate-900 leading-relaxed">
          {structured.directAnswer}
        </p>
      </div>

      {/* 2. Relevant Figures */}
      {structured.relevantFigures.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">
            Relevant Figures
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {structured.relevantFigures.map((fig, idx) => (
              <div
                key={`${fig.label}-${idx}`}
                className="bg-white border border-slate-200 rounded-lg px-3 py-2"
              >
                <div className="text-[11px] text-slate-500">{fig.label}</div>
                <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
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
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
            Explanation
          </div>
          <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
            {structured.explanation}
          </p>
        </div>
      )}

      {/* 4. Evidence / Source Transactions */}
      {structured.evidenceTransactions.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">
            Evidence &amp; Source Records
          </div>
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden">
            {structured.evidenceTransactions.map((ev, idx) => (
              <div
                key={`${ev.date}-${ev.counterparty}-${idx}`}
                className="px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 truncate">
                    {ev.counterparty}
                    {ev.date ? (
                      <span className="text-slate-400 font-normal ml-2 tabular-nums">
                        {ev.date}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">{ev.referenceOrNote}</div>
                </div>
                <div className="font-semibold text-slate-900 font-mono tabular-nums shrink-0">
                  {ev.amount}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. Missing Info or Assumptions */}
      {structured.missingInfoOrAssumptions &&
        structured.missingInfoOrAssumptions.trim().toLowerCase() !== 'none' && (
          <div className="bg-amber-50/70 border border-amber-200 rounded-lg px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800 mb-0.5">
              Notes, Gaps &amp; Assumptions
            </div>
            <p className="text-[11px] text-amber-900 leading-relaxed">
              {structured.missingInfoOrAssumptions}
            </p>
          </div>
        )}

      {/* 6. Practical Next Consideration */}
      {structured.practicalNextConsideration && (
        <div className="bg-slate-100/80 border border-slate-200 rounded-lg px-3 py-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0F294A] mb-0.5">
            Practical Next Consideration
          </div>
          <p className="text-xs text-slate-800 leading-relaxed">
            {structured.practicalNextConsideration}
          </p>
        </div>
      )}

      {meta && (
        <div className="pt-1 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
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
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const metrics = calculateFinancialMetrics(transactions, receivables, payables, settings, period);
  const cur = settings.currency;
  const isEmptyLedger =
    transactions.length === 0 && receivables.length === 0 && payables.length === 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, error]);

  async function submitQuestion(questionText: string, isRetry = false) {
    const trimmed = questionText.trim();
    if (!trimmed || loading) return;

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

    try {
      const isRegistered = isRegisteredBusinessId(settings.id);
      const idToken = await getCurrentUserIdToken();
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

      const res = await fetch('/api/ai/analyst', {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      });

      const data = await parseApiJsonResponse<{
        answer: string;
        structured?: AnalystStructuredAnswer;
        meta?: AnalystResponseMetadata;
      }>(res, 'AI Analyst request failed.');

      const modelMessage: AnalystMessage = {
        id: `m-${Date.now()}`,
        role: 'model',
        text: data.answer,
        structured: data.structured,
        meta: data.meta,
        timestamp: new Date().toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, modelMessage]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach AI Analyst.');
      setLastFailedQuestion(trimmed);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            AI Financial Analyst
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Ask plain-language questions about your cash flow, expenses, receivables, and supplier bills.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          {onOpenConversationalEntry && (
            <button
              type="button"
              onClick={() => onOpenConversationalEntry()}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 whitespace-nowrap"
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
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Conversation</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Conversation Area */}
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl flex flex-col min-h-[560px] max-h-[75vh]">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="w-4 h-4 text-emerald-700 shrink-0" />
              <span className="text-xs font-semibold text-slate-900 truncate">
                Ledger-Grounded Analysis · {settings.name}
              </span>
            </div>
            <span className="text-xs text-slate-500 shrink-0">{metrics.periodLabel}</span>
          </div>

          {/* Messages / Empty States */}
          <div className="flex-1 p-5 overflow-y-auto space-y-4">
            {messages.length === 0 && (
              <div className="space-y-5 py-3">
                {isEmptyLedger ? (
                  <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                      <FileText className="w-4 h-4 text-amber-700" />
                      <span>No Financial Records Loaded Yet</span>
                    </div>
                    <p className="text-xs text-amber-900/90 leading-relaxed">
                      This workspace currently has zero recorded transactions, customer receivables,
                      or supplier payables. Add manual entries or import a CSV/Excel statement on the
                      Transactions page so the AI Analyst can compute figures and cite real evidence.
                    </p>
                  </div>
                ) : (
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Ask a question about your recorded finances
                    </h2>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Answers are computed server-side from your {transactions.length} recorded
                      transactions, {metrics.pendingReceivableCount} open receivables, and{' '}
                      {metrics.pendingPayableCount} open payables. Only the records relevant to your
                      question and period are evaluated.
                    </p>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-500">Suggested Questions</div>
                  <div className="flex flex-wrap gap-2">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        disabled={loading}
                        onClick={() => submitQuestion(q)}
                        className="px-3 py-2 text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-left transition-colors disabled:opacity-50"
                      >
                        {q}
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
                <div
                  className={`max-w-[92%] rounded-xl px-4 py-3 ${
                    msg.role === 'user'
                      ? 'bg-[#0F294A] text-white'
                      : 'bg-slate-50 border border-slate-200 text-slate-800 w-full'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <p className="text-xs leading-relaxed">{msg.text}</p>
                  ) : msg.structured ? (
                    <StructuredAnswerView structured={msg.structured} meta={msg.meta} />
                  ) : (
                    <div className="space-y-1">
                      {msg.text.split('\n').map((line, i) => renderFormattedLine(line, i))}
                    </div>
                  )}
                  <div
                    className={`text-[10px] mt-2 tabular-nums ${
                      msg.role === 'user' ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {msg.timestamp}
                  </div>
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex justify-start">
                <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3.5 w-full space-y-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-700" />
                    <span>Retrieving relevant records and verifying deterministic calculations...</span>
                  </div>
                  <div className="h-3 bg-slate-200/70 rounded w-3/4 animate-pulse" />
                  <div className="h-3 bg-slate-200/70 rounded w-1/2 animate-pulse" />
                </div>
              </div>
            )}

            {error && (
              <div className="p-3.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
                {lastFailedQuestion && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => submitQuestion(lastFailedQuestion, true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-800 bg-white border border-red-200 rounded-md hover:bg-red-100 shrink-0 self-start sm:self-center"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitQuestion(input);
            }}
            className="p-3.5 border-t border-slate-200 bg-white flex items-center gap-2"
          >
            <input
              type="text"
              placeholder="Ask e.g. Why is my cash position reducing even though sales increased?"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={loading}
              className="flex-1 px-3.5 py-2.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Ask Analyst</span>
            </button>
          </form>
        </div>

        {/* Verified Ledger Context Snapshot */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-slate-900">Verified Ledger Snapshot</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Deterministic figures for {metrics.periodLabel} (server selects only question-relevant slices)
            </p>
          </div>

          <dl className="space-y-3 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Recorded Cash Position</dt>
              <dd className="font-semibold text-slate-900 font-mono tabular-nums">
                {formatCurrency(metrics.recordedCashPosition, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Money Received ({metrics.periodLabel})</dt>
              <dd className="font-semibold text-emerald-700 font-mono tabular-nums">
                {formatCurrency(metrics.totalMoneyReceived, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Money Spent ({metrics.periodLabel})</dt>
              <dd className="font-semibold text-slate-900 font-mono tabular-nums">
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
            <div className="pt-2 border-t border-slate-100 flex justify-between gap-2">
              <dt className="text-slate-500">Customer Receivables</dt>
              <dd className="font-semibold text-amber-700 font-mono tabular-nums">
                {formatCurrency(metrics.outstandingReceivables, cur)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Supplier Payables</dt>
              <dd className="font-semibold text-slate-900 font-mono tabular-nums">
                {formatCurrency(metrics.outstandingPayables, cur)}
              </dd>
            </div>
          </dl>

          {messages.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <div className="text-xs font-medium text-slate-500">Quick Prompts</div>
              <div className="space-y-1.5">
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={loading}
                    onClick={() => submitQuestion(q)}
                    className="w-full text-left px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 border border-slate-200 rounded-md transition-colors disabled:opacity-50"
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

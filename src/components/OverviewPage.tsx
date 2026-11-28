import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Info,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  assessDataCompleteness,
  buildCashTimeline,
  buildMonthlyIncomeExpense,
  calculateFinancialMetrics,
  calculatePeriodComparison,
  detectTransactionAnomalies,
  formatCompactCurrency,
  formatCurrency,
  formatDisplayDate,
  generateFinancialAlerts,
} from '../lib/finance';
import { isLocalPreviewBusinessId, isRegisteredBusinessId } from '../data/demoBusiness';
import { isAbortError } from '../lib/apiClient';
import { getCurrentUserIdToken } from '../lib/firebase';
import {
  buildWeeklyInsightFingerprint,
  fetchWeeklyInsightDeduped,
  getCachedWeeklyInsight,
} from '../lib/weeklyInsightClient';
import type {
  Business,
  MetricDerivation,
  NavSection,
  Payable,
  Receivable,
  ReportingPeriod,
  Transaction,
  WeeklyInsightPayload,
} from '../types/finance';

interface OverviewPageProps {
  settings: Business;
  transactions: Transaction[];
  receivables: Receivable[];
  payables: Payable[];
  period: ReportingPeriod;
  onNavigate: (section: NavSection) => void;
  onSelectTransaction: (tx: Transaction) => void;
  onOpenImportModal: () => void;
  onOpenConversationalEntry: () => void;
  onOpenAddModal: () => void;
  onOpenAddReceivable?: () => void;
  onOpenAddPayable?: () => void;
}

export function OverviewPage({
  settings,
  transactions,
  receivables,
  payables,
  period,
  onNavigate,
  onSelectTransaction,
  onOpenImportModal,
  onOpenConversationalEntry,
  onOpenAddModal,
  onOpenAddReceivable,
  onOpenAddPayable,
}: OverviewPageProps) {
  const cur = settings.currency;
  const metrics = calculateFinancialMetrics(transactions, receivables, payables, settings, period);
  const comparison = calculatePeriodComparison(
    transactions,
    receivables,
    payables,
    settings,
    period
  );
  const completeness = assessDataCompleteness(transactions, receivables, payables, settings);
  const anomalies = detectTransactionAnomalies(
    transactions,
    receivables,
    payables,
    settings,
    period
  );
  const timeline = buildCashTimeline(transactions, receivables, payables, settings, period);
  const monthlyData = buildMonthlyIncomeExpense(transactions, receivables, payables, settings);
  const alerts = generateFinancialAlerts(transactions, receivables, payables, settings, period);

  const recentTransactions = [...transactions]
    .filter((tx) => tx.status !== 'voided' && tx.status !== 'deleted')
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 7);

  const [expandedMetric, setExpandedMetric] = useState<MetricDerivation['key'] | null>(null);
  const [insight, setInsight] = useState<WeeklyInsightPayload | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [insightError, setInsightError] = useState<string | null>(null);
  const [insightStale, setInsightStale] = useState(false);
  const insightAbortRef = useRef<AbortController | null>(null);

  const insightFingerprint = useMemo(
    () =>
      buildWeeklyInsightFingerprint({
        businessId: settings.id,
        period,
        openingCashBalance: settings.openingCashBalance,
        transactions,
        receivables,
        payables,
      }),
    [settings.id, settings.openingCashBalance, period, transactions, receivables, payables]
  );

  async function loadWeeklyInsight(options: { forceRefresh?: boolean; signal?: AbortSignal } = {}) {
    if (transactions.length === 0) {
      setInsight(null);
      setInsightStale(false);
      setInsightError(null);
      return;
    }

    const controller = options.signal ? null : new AbortController();
    if (controller) {
      insightAbortRef.current?.abort();
      insightAbortRef.current = controller;
    }
    const signal = options.signal ?? controller?.signal;

    setInsightLoading(true);
    setInsightError(null);
    try {
      const isRegistered = isRegisteredBusinessId(settings.id);
      const idToken = await getCurrentUserIdToken();
      if (signal?.aborted) return;
      if (isRegistered && !idToken) {
        throw new Error('Please sign in to generate AI insights for your saved business.');
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
      const bodyPayload: Record<string, unknown> = {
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
      const result = await fetchWeeklyInsightDeduped({
        businessId: settings.id,
        period,
        fingerprint: insightFingerprint,
        headers,
        bodyPayload,
        forceRefresh: options.forceRefresh,
        signal,
      });
      if (!signal?.aborted) {
        setInsight(result.insight);
        setInsightStale(false);
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        return;
      }
      setInsightError(err instanceof Error ? err.message : 'Unable to reach AI insight service.');
    } finally {
      if (!signal?.aborted) {
        setInsightLoading(false);
      }
    }
  }

  useEffect(() => {
    insightAbortRef.current?.abort();

    if (transactions.length === 0) {
      setInsight(null);
      setInsightError(null);
      setInsightStale(false);
      setInsightLoading(false);
      return;
    }

    const cached = getCachedWeeklyInsight(settings.id, period, insightFingerprint);
    if (cached) {
      setInsight(cached.insight);
      setInsightError(null);
      setInsightStale(cached.isStale);
      setInsightLoading(false);
      return;
    }

    const controller = new AbortController();
    void loadWeeklyInsight({ forceRefresh: false, signal: controller.signal });
    return () => {
      controller.abort();
      insightAbortRef.current?.abort();
    };
    // Intentionally fetch at most once per business/period mount unless user clicks Refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.id, period]);

  useEffect(() => {
    if (transactions.length === 0) {
      setInsight(null);
      setInsightStale(false);
      return;
    }
    const cached = getCachedWeeklyInsight(settings.id, period, insightFingerprint);
    if (cached) {
      setInsightStale(cached.isStale);
    }
  }, [settings.id, period, insightFingerprint, transactions.length]);

  const kpiCards: Array<{
    key: MetricDerivation['key'];
    group: 'cash' | 'credit';
    label: string;
    value: string;
    basis: string;
    deltaText?: string;
    tone: string;
  }> = [
    {
      key: 'recordedCashPosition',
      group: 'cash',
      label: 'Cash Position',
      value: formatCurrency(metrics.recordedCashPosition, cur),
      basis: `Opening (${formatCompactCurrency(metrics.openingCashBalance, cur)}) + Net Cash Movement`,
      tone:
        metrics.recordedCashPosition < settings.lowCashThreshold
          ? 'text-red-700'
          : 'text-[#0F1E36]',
    },
    {
      key: 'totalIncome',
      group: 'cash',
      label: 'Money Received',
      value: formatCurrency(metrics.totalMoneyReceived, cur),
      basis: `${metrics.settledInflowCount} valid cash inflows · ${metrics.periodLabel}`,
      deltaText:
        comparison.incomeDeltaPct !== null
          ? `${comparison.incomeDeltaPct >= 0 ? '+' : ''}${comparison.incomeDeltaPct}% vs ${comparison.previousPeriod.label}`
          : undefined,
      tone: 'text-emerald-700',
    },
    {
      key: 'totalExpenses',
      group: 'cash',
      label: 'Expenses Paid',
      value: formatCurrency(metrics.totalMoneySpent, cur),
      basis: `${metrics.settledOutflowCount} valid cash outflows · ${metrics.periodLabel}`,
      deltaText:
        comparison.expenseDeltaPct !== null
          ? `${comparison.expenseDeltaPct >= 0 ? '+' : ''}${comparison.expenseDeltaPct}% vs ${comparison.previousPeriod.label}`
          : undefined,
      tone: 'text-[#0F1E36]',
    },
    {
      key: 'netCashMovement',
      group: 'cash',
      label: 'Net Cash Movement',
      value: `${metrics.netCashMovement >= 0 ? '+' : ''}${formatCurrency(metrics.netCashMovement, cur)}`,
      basis: 'Cash received minus cash paid (liquidity change, not profit)',
      tone: metrics.netCashMovement >= 0 ? 'text-emerald-700' : 'text-red-700',
    },
    {
      key: 'outstandingReceivables',
      group: 'credit',
      label: 'Outstanding Receivables',
      value: formatCurrency(metrics.outstandingReceivables, cur),
      basis:
        metrics.overdueReceivables > 0
          ? `${metrics.pendingReceivableCount} unpaid invoices · ${formatCurrency(metrics.overdueReceivables, cur)} overdue`
          : `${metrics.pendingReceivableCount} unpaid customer invoices · Not in cash`,
      tone: metrics.overdueReceivables > 0 ? 'text-amber-700' : 'text-[#0F1E36]',
    },
    {
      key: 'outstandingPayables',
      group: 'credit',
      label: 'Outstanding Payables',
      value: formatCurrency(metrics.outstandingPayables, cur),
      basis: `${metrics.pendingPayableCount} unpaid supplier & payroll bills · Not yet spent`,
      tone: 'text-[#0F1E36]',
    },
  ];

  const isLowCash = metrics.recordedCashPosition < settings.lowCashThreshold;

  return (
    <div className="space-y-6">
      {/* Page Title & Quick Actions */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
            <span>{settings.name}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {metrics.periodLabel} ({formatDisplayDate(metrics.startDate)} –{' '}
              {formatDisplayDate(metrics.endDate)})
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F1E36] tracking-tight mt-1">
            Financial Overview
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Cash-basis liquidity excludes unpaid invoices, internal transfers, and voided entries.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenConversationalEntry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50/90 border border-emerald-200/90 rounded-lg hover:bg-emerald-100/80 transition-colors whitespace-nowrap shrink-0"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>Quick Entry (AI)</span>
          </button>
          <button
            type="button"
            onClick={onOpenImportModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5 text-slate-500" />
            <span>Import CSV / Excel</span>
          </button>
          {onOpenAddReceivable && (
            <button
              type="button"
              onClick={onOpenAddReceivable}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F294A] bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-700" />
              <span>Receivable</span>
            </button>
          )}
          {onOpenAddPayable && (
            <button
              type="button"
              onClick={onOpenAddPayable}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F294A] bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5 text-amber-700" />
              <span>Payable</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAddModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Transaction</span>
          </button>
        </div>
      </div>

      {/* Data Completeness Warning if Incomplete */}
      {!completeness.isComplete && (
        <div className="p-3.5 bg-amber-50/75 border border-amber-200/90 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong className="font-semibold">Incomplete Record Notice:</strong>{' '}
              {completeness.summary} {completeness.issues[0]?.reason}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            Inspect Records
          </button>
        </div>
      )}

      {/* 6 Structured KPI Cards: Cash-Basis Position vs Unpaid Obligations */}
      <section aria-label="Key financial indicators" className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {kpiCards.map((card) => {
            const derivation = metrics.derivations[card.key];
            const isExpanded = expandedMetric === card.key;
            const isCashSpotlight = card.key === 'recordedCashPosition';

            return (
              <div
                key={card.key}
                className={`bg-white rounded-xl p-5 flex flex-col justify-between transition-colors ${
                  isCashSpotlight
                    ? isLowCash
                      ? 'border border-red-200 shadow-[0_1px_2px_rgba(185,28,28,0.04)]'
                      : 'border border-emerald-200/90 shadow-[0_1px_2px_rgba(4,120,87,0.05)]'
                    : 'border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-500">
                      {card.label}
                      {card.group === 'credit' && (
                        <span className="text-slate-400 font-normal"> · Credit</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setExpandedMetric(isExpanded ? null : card.key)}
                      aria-expanded={isExpanded}
                      aria-label={`Explain ${card.label}`}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-[#0F1E36] whitespace-nowrap"
                    >
                      <Info className="w-3.5 h-3.5" />
                      <span>{isExpanded ? 'Hide math' : 'How calculated'}</span>
                      {isExpanded ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                  </div>

                  <div
                    className={`text-2xl font-bold tracking-tight mt-2.5 tabular-nums font-mono ${card.tone}`}
                  >
                    {card.value}
                  </div>

                  <div className="text-xs text-slate-500 mt-2 leading-relaxed">
                    {card.basis}
                    {card.deltaText && (
                      <span className="block text-[11px] font-medium text-slate-600 mt-1 tabular-nums">
                        {card.deltaText}
                      </span>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-3.5 pt-3 border-t border-slate-100 text-[11px] text-slate-600 space-y-1.5 leading-relaxed">
                    <div className="font-semibold text-[#0F1E36] font-mono">{derivation.formula}</div>
                    <p>{derivation.explanation}</p>
                    <div className="text-slate-500">{derivation.accountingNote}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Cash Position Trend & Income vs Expense Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[#0F1E36]">Recorded Cash Position Trend</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Cumulative recorded cash trajectory across {metrics.periodLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('cashflow')}
              className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap shrink-0"
            >
              View Forecast
            </button>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={timeline} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="cashAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0F294A" stopOpacity={0.14} />
                    <stop offset="100%" stopColor="#0F294A" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={{ stroke: '#E5E7EB' }}
                />
                <YAxis
                  tickFormatter={(v) => formatCompactCurrency(Number(v), cur)}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={false}
                  width={68}
                />
                <Tooltip
                  formatter={(value) => [formatCurrency(Number(value), cur), 'Cash Balance']}
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                    boxShadow: '0 4px 12px rgba(15, 23, 42, 0.06)',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cashBalance"
                  stroke="#0F294A"
                  strokeWidth={2}
                  fill="url(#cashAreaFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[#0F1E36]">Income vs Expenses</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Monthly cash received compared against cash expenses paid
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden sm:flex items-center gap-3 text-[11px] text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#059669]" aria-hidden="true" />
                  <span>Income</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#0F294A]" aria-hidden="true" />
                  <span>Expenses</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap"
              >
                Summary Report
              </button>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlyData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
                <XAxis
                  dataKey="monthLabel"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={{ stroke: '#E5E7EB' }}
                />
                <YAxis
                  tickFormatter={(v) => formatCompactCurrency(Number(v), cur)}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={false}
                  width={68}
                />
                <Tooltip
                  formatter={(value, name) => [
                    formatCurrency(Number(value), cur),
                    name === 'received' ? 'Income Received' : 'Expenses Paid',
                  ]}
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                    boxShadow: '0 4px 12px rgba(15, 23, 42, 0.06)',
                  }}
                />
                <Bar dataKey="received" name="received" fill="#059669" radius={[4, 4, 0, 0]} />
                <Bar dataKey="spent" name="spent" fill="#0F294A" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Executive AI Weekly Briefing + Financial Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-4 h-4 text-emerald-700 shrink-0" />
                <h2 className="text-sm font-semibold text-[#0F1E36] truncate">
                  AI-Generated Weekly Insight
                </h2>
                <span className="hidden sm:inline text-xs text-slate-400 whitespace-nowrap">
                  · Grounded in {metrics.periodLabel}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void loadWeeklyInsight({ forceRefresh: true })}
                disabled={insightLoading || transactions.length === 0}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-[#0F1E36] bg-[#F7F8F6] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${insightLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {insightLoading && (
              <div className="py-6 space-y-3" aria-busy="true">
                <div className="h-4 bg-slate-100 rounded w-3/4 animate-pulse" />
                <div className="h-3 bg-slate-100 rounded w-full animate-pulse" />
                <div className="h-3 bg-slate-100 rounded w-5/6 animate-pulse" />
              </div>
            )}

            {!insightLoading && insightError && (
              <div className="py-5 space-y-2">
                <div className="flex items-start gap-2 text-xs font-medium text-red-700">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{insightError}</span>
                </div>
                <p className="text-xs text-slate-500 pl-6 leading-relaxed">
                  Your verified ledger metrics, cash balances, and charts above remain active from
                  deterministic records.
                </p>
              </div>
            )}

            {!insightLoading && !insightError && insight && (
              <div className="mt-4 space-y-4">
                {insightStale && (
                  <div className="px-3 py-2 rounded-lg bg-amber-50/80 border border-amber-200/80 text-[11px] text-amber-900 flex items-center justify-between gap-2">
                    <span>Ledger records changed after this briefing was generated.</span>
                    <button
                      type="button"
                      onClick={() => void loadWeeklyInsight({ forceRefresh: true })}
                      className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap shrink-0"
                    >
                      Refresh briefing
                    </button>
                  </div>
                )}
                <div>
                  <h3 className="text-sm font-semibold text-[#0F1E36] leading-snug">
                    {insight.headline}
                  </h3>
                  <p className="text-xs sm:text-[13px] text-slate-600 mt-1.5 leading-relaxed">
                    {insight.summary}
                  </p>
                  <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                    {insight.cashMovementNote}
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-100">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      Observed Cash Drivers
                    </div>
                    <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-4 leading-relaxed">
                      {insight.keyDrivers.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800 mb-2">
                      Recommended Actions
                    </div>
                    <ul className="space-y-1.5 text-xs text-slate-700 list-disc pl-4 leading-relaxed">
                      {insight.recommendedActions.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {!insightLoading && !insightError && !insight && (
              <p className="py-6 text-xs sm:text-sm text-slate-500">
                Add manual transactions or import a bank/POS statement to generate a tailored weekly
                cash-flow briefing.
              </p>
            )}
          </div>

          <div className="pt-4 mt-5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>Numbers verified by the CashLens ledger engine before briefing.</span>
            </span>
            <button
              type="button"
              onClick={() => onNavigate('analyst')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
            >
              <span>Investigate in AI Analyst</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Financial Alerts & Review Flags */}
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between pb-3.5 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-[#0F1E36]">Financial Alerts</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {alerts.length} active{anomalies.length > 0 ? ` · ${anomalies.length} review` : ''}
            </span>
          </div>

          <div className="divide-y divide-slate-100 flex-1 mt-1">
            {alerts.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Cash buffer, receivables, and patterns look steady for this period.
              </p>
            ) : (
              alerts.map((alert) => (
                <div key={alert.id} className="py-3.5 first:pt-3 last:pb-1 space-y-1">
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        alert.severity === 'critical'
                          ? 'text-red-600'
                          : alert.severity === 'warning'
                            ? 'text-amber-600'
                            : 'text-slate-500'
                      }`}
                    />
                    <div className="text-xs font-semibold text-[#0F1E36] leading-snug">
                      {alert.title}
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed pl-6">{alert.detail}</p>
                  <div className="pl-6 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onNavigate(alert.targetSection)}
                      className="text-xs font-semibold text-emerald-700 hover:underline"
                    >
                      {alert.actionLabel}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Recent Transactions */}
      <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#0F1E36]">Recent Transactions</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Latest recorded ledger inflows, outflows, and internal account transfers
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0"
          >
            View All ({transactions.length})
          </button>
        </div>

        {/* Mobile Cards for Recent Transactions */}
        <div className="sm:hidden divide-y divide-slate-100">
          {recentTransactions.length === 0 ? (
            <div className="py-8 px-4 text-center text-xs text-slate-500">
              No transactions recorded yet. Add an entry or import a CSV/Excel statement.
            </div>
          ) : (
            recentTransactions.map((tx) => (
              <button
                key={tx.id}
                type="button"
                onClick={() => {
                  onSelectTransaction(tx);
                  onNavigate('transactions');
                }}
                className="w-full text-left px-4 py-3.5 hover:bg-slate-50/90 transition-colors space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#0F1E36] truncate">
                      {tx.counterparty}
                      {tx.isInternalTransfer && (
                        <span className="text-slate-500 font-normal ml-1">(Transfer)</span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">{tx.description}</div>
                  </div>
                  <div
                    className={`text-xs font-semibold font-mono tabular-nums whitespace-nowrap shrink-0 ${
                      tx.isInternalTransfer
                        ? 'text-slate-500'
                        : tx.type === 'income'
                          ? 'text-emerald-700'
                          : 'text-[#0F1E36]'
                    }`}
                  >
                    {tx.isInternalTransfer ? '' : tx.type === 'income' ? '+' : '-'}
                    {formatCurrency(tx.amount, cur)}
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span className="tabular-nums">{formatDisplayDate(tx.date)}</span>
                  <span className="truncate max-w-[60%]">
                    {tx.category} · {tx.account}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Desktop Table for Recent Transactions */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/80 bg-[#F7F8F6] text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-2.5 px-5">Date</th>
                <th className="py-2.5 px-4">Counterparty & Note</th>
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4">Account</th>
                <th className="py-2.5 px-5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {recentTransactions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-slate-500">
                    No transactions recorded yet. Add an entry or import a CSV/Excel statement.
                  </td>
                </tr>
              ) : (
                recentTransactions.map((tx) => (
                  <tr
                    key={tx.id}
                    onClick={() => {
                      onSelectTransaction(tx);
                      onNavigate('transactions');
                    }}
                    className="hover:bg-slate-50/90 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-5 text-slate-600 whitespace-nowrap tabular-nums">
                      {formatDisplayDate(tx.date)}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-[#0F1E36]">
                        {tx.counterparty}
                        {tx.isInternalTransfer && (
                          <span className="text-slate-500 font-normal ml-1.5">
                            (Internal Transfer)
                          </span>
                        )}
                      </div>
                      <div className="text-slate-500 truncate max-w-xs">{tx.description}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{tx.category}</td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{tx.account}</td>
                    <td
                      className={`py-3 px-5 font-semibold text-right whitespace-nowrap tabular-nums font-mono ${
                        tx.isInternalTransfer
                          ? 'text-slate-500'
                          : tx.type === 'income'
                            ? 'text-emerald-700'
                            : 'text-[#0F1E36]'
                      }`}
                    >
                      {tx.isInternalTransfer ? '' : tx.type === 'income' ? '+' : '-'}
                      {formatCurrency(tx.amount, cur)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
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
  AlertTriangle,
  ArrowRight,
  Info,
  MessageSquarePlus,
  RefreshCw,
  Sparkles,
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
import { parseApiJsonResponse } from '../lib/apiClient';
import { getCurrentUserIdToken } from '../lib/firebase';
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

  async function fetchWeeklyInsight() {
    if (transactions.length === 0) {
      setInsight(null);
      return;
    }
    setInsightLoading(true);
    setInsightError(null);
    try {
      const isRegistered = isRegisteredBusinessId(settings.id);
      const idToken = await getCurrentUserIdToken();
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
      const res = await fetch('/api/ai/weekly-insight', {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      });
      const data = await parseApiJsonResponse<{ insight: WeeklyInsightPayload }>(
        res,
        'Could not generate weekly insight.'
      );
      setInsight(data.insight);
    } catch (err) {
      setInsightError(err instanceof Error ? err.message : 'Unable to reach AI insight service.');
    } finally {
      setInsightLoading(false);
    }
  }

  useEffect(() => {
    fetchWeeklyInsight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.id, period, transactions.length, receivables.length, payables.length]);

  const kpiCards: Array<{
    key: MetricDerivation['key'];
    label: string;
    value: string;
    basis: string;
    deltaText?: string;
    tone: string;
  }> = [
    {
      key: 'recordedCashPosition',
      label: 'Recorded Cash Position',
      value: formatCurrency(metrics.recordedCashPosition, cur),
      basis: `Opening (${formatCompactCurrency(metrics.openingCashBalance, cur)}) + Net Cash Movement`,
      tone:
        metrics.recordedCashPosition < settings.lowCashThreshold
          ? 'text-red-700'
          : 'text-slate-900',
    },
    {
      key: 'totalIncome',
      label: 'Total Income (Cash Received)',
      value: formatCurrency(metrics.totalMoneyReceived, cur),
      basis: `${metrics.settledInflowCount} valid inflows · ${metrics.periodLabel}`,
      deltaText:
        comparison.incomeDeltaPct !== null
          ? `${comparison.incomeDeltaPct >= 0 ? '+' : ''}${comparison.incomeDeltaPct}% vs ${comparison.previousPeriod.label}`
          : undefined,
      tone: 'text-emerald-700',
    },
    {
      key: 'totalExpenses',
      label: 'Total Expenses (Cash Spent)',
      value: formatCurrency(metrics.totalMoneySpent, cur),
      basis: `${metrics.settledOutflowCount} valid outflows · ${metrics.periodLabel}`,
      deltaText:
        comparison.expenseDeltaPct !== null
          ? `${comparison.expenseDeltaPct >= 0 ? '+' : ''}${comparison.expenseDeltaPct}% vs ${comparison.previousPeriod.label}`
          : undefined,
      tone: 'text-slate-900',
    },
    {
      key: 'netCashMovement',
      label: 'Net Cash Movement',
      value: `${metrics.netCashMovement >= 0 ? '+' : ''}${formatCurrency(metrics.netCashMovement, cur)}`,
      basis: 'Total income minus total expenses (cash flow, not profit)',
      tone: metrics.netCashMovement >= 0 ? 'text-emerald-700' : 'text-red-700',
    },
    {
      key: 'outstandingReceivables',
      label: 'Outstanding Customer Receivables',
      value: formatCurrency(metrics.outstandingReceivables, cur),
      basis:
        metrics.overdueReceivables > 0
          ? `${metrics.pendingReceivableCount} open invoices · ${formatCurrency(metrics.overdueReceivables, cur)} overdue`
          : `${metrics.pendingReceivableCount} open customer invoices`,
      tone: metrics.overdueReceivables > 0 ? 'text-amber-700' : 'text-slate-900',
    },
    {
      key: 'outstandingPayables',
      label: 'Outstanding Supplier Payables',
      value: formatCurrency(metrics.outstandingPayables, cur),
      basis: `${metrics.pendingPayableCount} unpaid supplier & payroll bills`,
      tone: 'text-slate-900',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Page Title & Quick Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Financial Overview
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {metrics.periodLabel} ({formatDisplayDate(metrics.startDate)} –{' '}
            {formatDisplayDate(metrics.endDate)}) · Cash-basis liquidity excludes unpaid invoices,
            internal transfers, and voided entries.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenConversationalEntry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors whitespace-nowrap"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>Quick Entry (AI)</span>
          </button>
          <button
            type="button"
            onClick={onOpenImportModal}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            Import CSV / Excel
          </button>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="px-4 py-2 text-xs font-medium text-white bg-[#0F294A] rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Add Transaction
          </button>
        </div>
      </div>

      {/* Data Completeness Warning if Incomplete */}
      {!completeness.isComplete && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
          <div>
            <strong>Incomplete Data Detected:</strong> {completeness.summary}{' '}
            {completeness.issues[0]?.reason}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap shrink-0"
          >
            Inspect Records
          </button>
        </div>
      )}

      {/* 6 Core Financial Metrics with Calculation Explanations */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {kpiCards.map((card) => {
          const derivation = metrics.derivations[card.key];
          const isExpanded = expandedMetric === card.key;
          return (
            <div
              key={card.key}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-500">{card.label}</span>
                  <button
                    type="button"
                    onClick={() => setExpandedMetric(isExpanded ? null : card.key)}
                    aria-label={`Explain ${card.label}`}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900"
                  >
                    <Info className="w-3.5 h-3.5" />
                    <span>{isExpanded ? 'Hide math' : 'How calculated'}</span>
                  </button>
                </div>

                <div
                  className={`text-2xl font-bold tracking-tight mt-2 tabular-nums font-mono ${card.tone}`}
                >
                  {card.value}
                </div>

                <div className="text-xs text-slate-500 mt-2 leading-relaxed">
                  {card.basis}
                  {card.deltaText && (
                    <span className="block text-[11px] text-slate-600 mt-0.5 tabular-nums">
                      {card.deltaText}
                    </span>
                  )}
                </div>
              </div>

              {isExpanded && (
                <div className="mt-3 pt-3 border-t border-slate-100 text-[11px] text-slate-600 space-y-1.5 leading-relaxed">
                  <div className="font-semibold text-slate-800">{derivation.formula}</div>
                  <p>{derivation.explanation}</p>
                  <div className="text-slate-500">{derivation.accountingNote}</div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recorded Cash Position Trend</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Cumulative cash trajectory across {metrics.periodLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('cashflow')}
              className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap"
            >
              View Forecast
            </button>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={timeline} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={{ stroke: '#E2E8F0' }}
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
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cashBalance"
                  stroke="#0F294A"
                  strokeWidth={2}
                  fill="#E2E8F0"
                  fillOpacity={0.45}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Income vs Expenses</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Monthly recorded cash inflows compared against recorded cash outflows
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap"
            >
              Summary Report
            </button>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlyData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="monthLabel"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={{ stroke: '#E2E8F0' }}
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
                    name === 'received' ? 'Income Received' : 'Expenses Spent',
                  ]}
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="received" name="received" fill="#059669" radius={[4, 4, 0, 0]} />
                <Bar dataKey="spent" name="spent" fill="#0F294A" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* AI Weekly Insight + Financial Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-700" />
                <h2 className="text-sm font-semibold text-slate-900">AI-Generated Weekly Insight</h2>
                <span className="text-xs text-slate-400">· Grounded in {metrics.periodLabel}</span>
              </div>
              <button
                type="button"
                onClick={fetchWeeklyInsight}
                disabled={insightLoading}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${insightLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {insightLoading && (
              <div className="py-6 space-y-3">
                <div className="h-4 bg-slate-100 rounded w-3/4 animate-pulse" />
                <div className="h-3 bg-slate-100 rounded w-full animate-pulse" />
                <div className="h-3 bg-slate-100 rounded w-5/6 animate-pulse" />
              </div>
            )}

            {!insightLoading && insightError && (
              <div className="py-5 space-y-2">
                <p className="text-sm font-medium text-red-700">{insightError}</p>
                <p className="text-xs text-slate-500">
                  Your financial calculations and charts above remain active from verified ledger records.
                </p>
              </div>
            )}

            {!insightLoading && !insightError && insight && (
              <div className="mt-4 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">{insight.headline}</h3>
                  <p className="text-sm text-slate-600 mt-1 leading-relaxed">{insight.summary}</p>
                  <p className="text-xs text-slate-500 mt-1.5">{insight.cashMovementNote}</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                  <div>
                    <div className="text-xs font-semibold text-slate-700 mb-1.5">Key Cash Drivers</div>
                    <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                      {insight.keyDrivers.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-700 mb-1.5">Recommended Actions</div>
                    <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                      {insight.recommendedActions.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {!insightLoading && !insightError && !insight && (
              <p className="py-6 text-sm text-slate-500">
                Add or import transactions to generate a tailored weekly cash-flow briefing.
              </p>
            )}
          </div>

          <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-between">
            <span className="text-xs text-slate-500">
              Want to explore specific invoices or cost increases?
            </span>
            <button
              type="button"
              onClick={() => onNavigate('analyst')}
              className="flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
            >
              <span>Open AI Analyst</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Financial Alerts & Review Flags */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-slate-900">Financial Alerts</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {alerts.length} active{anomalies.length > 0 ? ` · ${anomalies.length} review` : ''}
            </span>
          </div>

          <div className="mt-3 space-y-3 flex-1">
            {alerts.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">
                Cash buffer, receivables, and patterns look steady for this period.
              </p>
            ) : (
              alerts.map((alert) => (
                <div
                  key={alert.id}
                  className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1.5"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        alert.severity === 'critical'
                          ? 'text-red-600'
                          : alert.severity === 'warning'
                            ? 'text-amber-600'
                            : 'text-slate-600'
                      }`}
                    />
                    <div className="text-xs font-semibold text-slate-900">{alert.title}</div>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed pl-6">{alert.detail}</p>
                  <div className="pl-6">
                    <button
                      type="button"
                      onClick={() => onNavigate(alert.targetSection)}
                      className="text-xs font-medium text-emerald-700 hover:underline"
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
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Recent Transactions</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Latest recorded ledger inflows, outflows, and account transfers
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap"
          >
            View All ({transactions.length})
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Date</th>
                <th className="py-2.5 px-4">Counterparty</th>
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4">Account</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {recentTransactions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                    No transactions recorded yet. Add an entry or import a CSV/Excel ledger.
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
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-4 text-xs text-slate-600 whitespace-nowrap tabular-nums">
                      {formatDisplayDate(tx.date)}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="text-xs font-medium text-slate-900">{tx.counterparty}</div>
                      <div className="text-xs text-slate-500 truncate max-w-xs">{tx.description}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">{tx.category}</td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">{tx.account}</td>
                    <td
                      className={`py-2.5 px-4 text-xs font-semibold text-right whitespace-nowrap tabular-nums font-mono ${
                        tx.isInternalTransfer
                          ? 'text-slate-500'
                          : tx.type === 'income'
                            ? 'text-emerald-700'
                            : 'text-slate-900'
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

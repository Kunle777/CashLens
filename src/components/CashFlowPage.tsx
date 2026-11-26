import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import {
  addMinor,
  buildCashFlowProjection,
  buildMonthlyIncomeExpense,
  calculateFinancialMetrics,
  diffDaysISO,
  formatCompactCurrency,
  formatCurrency,
  formatDisplayDate,
  getReferenceDate,
  isValidIsoDate,
  minorToMajor,
  parseToMinorUnits,
  subMinor,
} from '../lib/finance';
import type {
  BusinessSettings,
  ForecastAssumptions,
  Payable,
  Receivable,
  ReportingPeriod,
  TransactionRecord,
} from '../types/finance';

interface CashFlowPageProps {
  settings: BusinessSettings;
  transactions: TransactionRecord[];
  receivables: Receivable[];
  payables: Payable[];
  period: ReportingPeriod;
  assumptions: ForecastAssumptions;
  onChangeAssumptions: (next: ForecastAssumptions) => void;
  onRecordReceivablePayment?: (rec: Receivable, paymentAmount: number) => Promise<void> | void;
  onRecordPayablePayment?: (pay: Payable, paymentAmount: number) => Promise<void> | void;
}

interface AgeingBreakdown {
  currentMinor: number;
  overdueMinor: number;
  d1_30Minor: number;
  d31_60Minor: number;
  d60PlusMinor: number;
  overdueCount: number;
}

function computeAgeingBreakdown(
  items: Array<{ dueDate: string; remMinor: number }>,
  refDate: string
): AgeingBreakdown {
  let currentMinor = 0;
  let overdueMinor = 0;
  let d1_30Minor = 0;
  let d31_60Minor = 0;
  let d60PlusMinor = 0;
  let overdueCount = 0;

  for (const item of items) {
    const daysPastDue = isValidIsoDate(item.dueDate) ? diffDaysISO(item.dueDate, refDate) : 0;
    if (daysPastDue <= 0) {
      currentMinor = addMinor(currentMinor, item.remMinor);
    } else {
      overdueCount++;
      overdueMinor = addMinor(overdueMinor, item.remMinor);
      if (daysPastDue <= 30) {
        d1_30Minor = addMinor(d1_30Minor, item.remMinor);
      } else if (daysPastDue <= 60) {
        d31_60Minor = addMinor(d31_60Minor, item.remMinor);
      } else {
        d60PlusMinor = addMinor(d60PlusMinor, item.remMinor);
      }
    }
  }

  return {
    currentMinor,
    overdueMinor,
    d1_30Minor,
    d31_60Minor,
    d60PlusMinor,
    overdueCount,
  };
}

export function CashFlowPage({
  settings,
  transactions,
  receivables,
  payables,
  period,
  assumptions,
  onChangeAssumptions,
  onRecordReceivablePayment,
  onRecordPayablePayment,
}: CashFlowPageProps) {
  const [viewMode, setViewMode] = useState<'projected' | 'historical'>('projected');
  const [creditTab, setCreditTab] = useState<'all' | 'overdue'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [partialEditingId, setPartialEditingId] = useState<string | null>(null);
  const [partialAmountText, setPartialAmountText] = useState<string>('');

  const cur = settings.currency;
  const metrics = calculateFinancialMetrics(transactions, receivables, payables, settings, period);
  const monthlyHistory = buildMonthlyIncomeExpense(transactions, receivables, payables, settings);
  const projection = buildCashFlowProjection(
    transactions,
    receivables,
    payables,
    settings,
    assumptions
  );
  const refDate = getReferenceDate(transactions);

  const pendingReceivables = useMemo(
    () =>
      receivables
        .map((r) => {
          const remMinor = subMinor(
            parseToMinorUnits(r.amount) ?? 0,
            parseToMinorUnits(r.amountPaid) ?? 0
          );
          const daysPastDue = isValidIsoDate(r.dueDate) ? diffDaysISO(r.dueDate, refDate) : 0;
          return { rec: r, remMinor, daysPastDue };
        })
        .filter(({ rec, remMinor }) => rec.status !== 'voided' && rec.status !== 'paid' && remMinor > 0)
        .sort((a, b) => a.rec.dueDate.localeCompare(b.rec.dueDate)),
    [receivables, refDate]
  );

  const pendingPayables = useMemo(
    () =>
      payables
        .map((p) => {
          const remMinor = subMinor(
            parseToMinorUnits(p.amount) ?? 0,
            parseToMinorUnits(p.amountPaid) ?? 0
          );
          const daysPastDue = isValidIsoDate(p.dueDate) ? diffDaysISO(p.dueDate, refDate) : 0;
          return { pay: p, remMinor, daysPastDue };
        })
        .filter(({ pay, remMinor }) => pay.status !== 'voided' && pay.status !== 'paid' && remMinor > 0)
        .sort((a, b) => a.pay.dueDate.localeCompare(b.pay.dueDate)),
    [payables, refDate]
  );

  const receivableAgeing = useMemo(
    () =>
      computeAgeingBreakdown(
        pendingReceivables.map((r) => ({ dueDate: r.rec.dueDate, remMinor: r.remMinor })),
        refDate
      ),
    [pendingReceivables, refDate]
  );

  const payableAgeing = useMemo(
    () =>
      computeAgeingBreakdown(
        pendingPayables.map((p) => ({ dueDate: p.pay.dueDate, remMinor: p.remMinor })),
        refDate
      ),
    [pendingPayables, refDate]
  );

  const displayedReceivables =
    creditTab === 'overdue'
      ? pendingReceivables.filter((r) => r.daysPastDue > 0)
      : pendingReceivables;
  const displayedPayables =
    creditTab === 'overdue' ? pendingPayables.filter((p) => p.daysPastDue > 0) : pendingPayables;

  const weightedExpectedReceivables = minorToMajor(
    Math.round(metrics.outstandingReceivablesMinor * (assumptions.receivableCollectionRate / 100))
  );
  const projectedEndingCash =
    projection[projection.length - 1]?.projectedBalance ?? metrics.recordedCashPosition;

  const projectedMinPoint = projection.reduce(
    (min, pt) => (pt.projectedBalance < min ? pt.projectedBalance : min),
    metrics.recordedCashPosition
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F1E36] tracking-tight">
            Cash Flow, Forecast &amp; Ageing
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Track recorded cash movement, forward liquidity projections, and receivables/payables
            ageing as of {formatDisplayDate(refDate)}.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/75 rounded-lg self-start text-xs">
          <button
            type="button"
            onClick={() => setViewMode('projected')}
            className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
              viewMode === 'projected'
                ? 'bg-white text-[#0F1E36] shadow-sm'
                : 'text-slate-600 hover:text-[#0F1E36]'
            }`}
          >
            Projected Estimate
          </button>
          <button
            type="button"
            onClick={() => setViewMode('historical')}
            className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
              viewMode === 'historical'
                ? 'bg-white text-[#0F1E36] shadow-sm'
                : 'text-slate-600 hover:text-[#0F1E36]'
            }`}
          >
            Historical Actuals
          </button>
        </div>
      </div>

      {/* Cash Reconciliation & Expected Obligations Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Opening Balance</div>
          <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
            {formatCurrency(metrics.openingCashBalance, cur)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Start of {metrics.periodLabel}</div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Money Received</div>
          <div className="text-base font-bold font-mono tabular-nums text-emerald-700 mt-1">
            +{formatCurrency(metrics.totalMoneyReceived, cur)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Verified cash inflows</div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Expenses Paid</div>
          <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
            -{formatCurrency(metrics.totalMoneySpent, cur)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Verified cash outflows</div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Closing Cash Position</div>
          <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
            {formatCurrency(metrics.recordedCashPosition, cur)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Verified liquidity on hand</div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Expected Collections</div>
          <div className="text-base font-bold font-mono tabular-nums text-amber-700 mt-1">
            {formatCurrency(weightedExpectedReceivables, cur)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Est. {assumptions.receivableCollectionRate}% of{' '}
            {formatCompactCurrency(metrics.outstandingReceivables, cur)}
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Scheduled Payables</div>
          <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
            {formatCurrency(metrics.outstandingPayables, cur)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Open supplier &amp; payroll bills</div>
        </div>
      </div>

      {/* Main Chart + Editable Forecast Assumptions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <div className="lg:col-span-2 bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[#0F1E36]">
                  {viewMode === 'projected'
                    ? `${assumptions.horizonDays}-Day Projected Cash Position`
                    : 'Historical Monthly Cash Movement'}
                </h2>
                <span className="text-[11px] font-medium text-slate-500">
                  · {viewMode === 'projected' ? 'Estimate from Assumptions' : 'Verified Ledger'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                {viewMode === 'projected'
                  ? `Projected ending: ${formatCurrency(projectedEndingCash, cur)} · Lowest point: ${formatCurrency(projectedMinPoint, cur)} · Safety buffer: ${formatCurrency(settings.lowCashThreshold, cur)}`
                  : 'Verified monthly inflows vs outflows across recorded dates'}
              </p>
            </div>
          </div>

          <div className="h-72 w-full">
            {viewMode === 'projected' ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={projection} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="projectedCashFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#059669" stopOpacity={0.18} />
                      <stop offset="100%" stopColor="#059669" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
                  <XAxis
                    dataKey="weekLabel"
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
                      name === 'projectedBalance' ? 'Projected Cash (Estimate)' : String(name),
                    ]}
                    contentStyle={{
                      borderRadius: '8px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <ReferenceLine
                    y={settings.lowCashThreshold}
                    stroke="#D97706"
                    strokeDasharray="4 4"
                    label={{
                      value: 'Safety Buffer',
                      position: 'insideTopRight',
                      fontSize: 10,
                      fill: '#B45309',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="projectedBalance"
                    stroke="#047857"
                    strokeWidth={2}
                    strokeDasharray="5 3"
                    fill="url(#projectedCashFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={monthlyHistory} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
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
                      name === 'received'
                        ? 'Money Received'
                        : name === 'spent'
                          ? 'Money Paid'
                          : 'Closing Cash',
                    ]}
                    contentStyle={{
                      borderRadius: '8px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="received" fill="#059669" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="spent" fill="#0F294A" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Forecast Assumptions */}
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-4">
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-[#0F1E36]">Forecast Assumptions</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Adjust parameters to model projected liquidity without altering ledger records.
            </p>
          </div>

          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700 mb-1.5">Projection Horizon</label>
              <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                {([30, 60, 90] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => onChangeAssumptions({ ...assumptions, horizonDays: days })}
                    className={`py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                      assumptions.horizonDays === days
                        ? 'bg-white text-[#0F1E36] shadow-sm'
                        : 'text-slate-600 hover:text-[#0F1E36]'
                    }`}
                  >
                    {days} Days
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="assump-coll" className="font-medium text-slate-700">
                  Receivable Collection Rate
                </label>
                <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                  {assumptions.receivableCollectionRate}%
                </span>
              </div>
              <input
                id="assump-coll"
                type="range"
                min={20}
                max={100}
                step={5}
                value={assumptions.receivableCollectionRate}
                onChange={(e) =>
                  onChangeAssumptions({
                    ...assumptions,
                    receivableCollectionRate: Number(e.target.value),
                  })
                }
                className="w-full accent-emerald-600"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="assump-rev" className="font-medium text-slate-700">
                  Monthly Sales Growth
                </label>
                <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                  {assumptions.monthlyRevenueGrowthPct >= 0 ? '+' : ''}
                  {assumptions.monthlyRevenueGrowthPct}%
                </span>
              </div>
              <input
                id="assump-rev"
                type="range"
                min={-30}
                max={50}
                step={5}
                value={assumptions.monthlyRevenueGrowthPct}
                onChange={(e) =>
                  onChangeAssumptions({
                    ...assumptions,
                    monthlyRevenueGrowthPct: Number(e.target.value),
                  })
                }
                className="w-full accent-emerald-600"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="assump-exp" className="font-medium text-slate-700">
                  Monthly Expense Variance
                </label>
                <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                  {assumptions.monthlyExpenseVariancePct >= 0 ? '+' : ''}
                  {assumptions.monthlyExpenseVariancePct}%
                </span>
              </div>
              <input
                id="assump-exp"
                type="range"
                min={-30}
                max={50}
                step={5}
                value={assumptions.monthlyExpenseVariancePct}
                onChange={(e) =>
                  onChangeAssumptions({
                    ...assumptions,
                    monthlyExpenseVariancePct: Number(e.target.value),
                  })
                }
                className="w-full accent-[#0F294A]"
              />
            </div>

            <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-500 leading-relaxed">
              Projection blends trailing 60-day cash velocity with scheduled open invoices and
              supplier payables due within the selected horizon.
            </div>
          </div>
        </div>
      </div>

      {/* Receivables & Payables Ageing Overview & Detailed Ledgers */}
      <section aria-label="Receivables and payables ageing" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F1E36]">
              Receivables &amp; Payables Ageing
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Unpaid customer invoices and supplier obligations tracked separately from cash on hand.
            </p>
          </div>
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/75 rounded-lg self-start text-xs">
            <button
              type="button"
              onClick={() => setCreditTab('all')}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                creditTab === 'all'
                  ? 'bg-white text-[#0F1E36] shadow-sm'
                  : 'text-slate-600 hover:text-[#0F1E36]'
              }`}
            >
              All Open ({pendingReceivables.length + pendingPayables.length})
            </button>
            <button
              type="button"
              onClick={() => setCreditTab('overdue')}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                creditTab === 'overdue'
                  ? 'bg-white text-red-700 shadow-sm'
                  : 'text-slate-600 hover:text-[#0F1E36]'
              }`}
            >
              Overdue Only ({receivableAgeing.overdueCount + payableAgeing.overdueCount})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Customer Receivables Panel + Ageing Breakdown */}
          <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0F1E36]">
                  Customer Receivables ({displayedReceivables.length})
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                  Current: {formatCurrency(minorToMajor(receivableAgeing.currentMinor), cur)} ·
                  Overdue:{' '}
                  <span
                    className={
                      receivableAgeing.overdueMinor > 0 ? 'text-red-700 font-semibold' : ''
                    }
                  >
                    {formatCurrency(minorToMajor(receivableAgeing.overdueMinor), cur)}
                  </span>
                </p>
              </div>
              <span className="text-sm font-bold font-mono tabular-nums text-amber-700">
                {formatCurrency(metrics.outstandingReceivables, cur)}
              </span>
            </div>

            {/* Ageing Buckets Strip */}
            <div className="grid grid-cols-4 divide-x divide-slate-100 border-b border-slate-200/80 bg-[#F7F8F6]/70 text-[11px]">
              <div className="px-3 py-2.5">
                <div className="text-slate-500">Current</div>
                <div className="font-mono font-semibold text-[#0F1E36] tabular-nums mt-0.5">
                  {formatCompactCurrency(minorToMajor(receivableAgeing.currentMinor), cur)}
                </div>
              </div>
              <div className="px-3 py-2.5">
                <div className="text-slate-500">1–30d Late</div>
                <div
                  className={`font-mono font-semibold tabular-nums mt-0.5 ${
                    receivableAgeing.d1_30Minor > 0 ? 'text-amber-700' : 'text-slate-400'
                  }`}
                >
                  {formatCompactCurrency(minorToMajor(receivableAgeing.d1_30Minor), cur)}
                </div>
              </div>
              <div className="px-3 py-2.5">
                <div className="text-slate-500">31–60d Late</div>
                <div
                  className={`font-mono font-semibold tabular-nums mt-0.5 ${
                    receivableAgeing.d31_60Minor > 0 ? 'text-red-700' : 'text-slate-400'
                  }`}
                >
                  {formatCompactCurrency(minorToMajor(receivableAgeing.d31_60Minor), cur)}
                </div>
              </div>
              <div className="px-3 py-2.5">
                <div className="text-slate-500">60d+ Late</div>
                <div
                  className={`font-mono font-semibold tabular-nums mt-0.5 ${
                    receivableAgeing.d60PlusMinor > 0 ? 'text-red-700' : 'text-slate-400'
                  }`}
                >
                  {formatCompactCurrency(minorToMajor(receivableAgeing.d60PlusMinor), cur)}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#F7F8F6] border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4">Customer &amp; Payment History</th>
                    <th className="py-2.5 px-4">Due &amp; Status</th>
                    <th className="py-2.5 px-4 text-right">Remaining</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedReceivables.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-8 text-center text-slate-500">
                        {creditTab === 'overdue'
                          ? 'No overdue customer invoices.'
                          : 'No unpaid customer invoices.'}
                      </td>
                    </tr>
                  ) : (
                    displayedReceivables.map(({ rec, remMinor, daysPastDue }) => {
                      const remaining = minorToMajor(remMinor);
                      const overdue = daysPastDue > 0;
                      const isEditingPartial = partialEditingId === rec.id;

                      return (
                        <tr key={rec.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-[#0F1E36]">{rec.customerName}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              <span className="font-mono">{rec.invoiceReference}</span>
                              {rec.issueDate ? ` · Issued ${formatDisplayDate(rec.issueDate)}` : ''}
                            </div>
                            <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                              {rec.amountPaid > 0
                                ? `Paid ${formatCurrency(rec.amountPaid, cur)} of ${formatCurrency(rec.amount, cur)}`
                                : `Unpaid · Total ${formatCurrency(rec.amount, cur)}`}
                            </div>
                          </td>
                          <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                            <div className="font-medium text-[#0F1E36]">
                              {formatDisplayDate(rec.dueDate)}
                            </div>
                            <div className="inline-flex items-center gap-1 text-[11px] mt-0.5">
                              {overdue ? (
                                <>
                                  <AlertTriangle className="w-3 h-3 text-red-600 shrink-0" />
                                  <span className="font-semibold text-red-700">
                                    {daysPastDue}d overdue
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                  <span className="text-slate-500">
                                    {daysPastDue === 0
                                      ? 'Due today'
                                      : `Due in ${Math.abs(daysPastDue)}d`}
                                  </span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="font-bold font-mono tabular-nums text-[#0F1E36]">
                              {formatCurrency(remaining, cur)}
                            </div>
                            {onRecordReceivablePayment && !isEditingPartial && (
                              <div className="inline-flex items-center gap-2 mt-1">
                                <button
                                  type="button"
                                  disabled={busyId === rec.id}
                                  onClick={async () => {
                                    setBusyId(rec.id);
                                    try {
                                      await onRecordReceivablePayment(rec, remaining);
                                    } finally {
                                      setBusyId(null);
                                    }
                                  }}
                                  className="text-[11px] font-semibold text-emerald-700 hover:underline disabled:opacity-50 whitespace-nowrap"
                                >
                                  {busyId === rec.id ? 'Recording...' : 'Record Full'}
                                </button>
                                <span className="text-slate-300" aria-hidden="true">
                                  ·
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPartialEditingId(rec.id);
                                    setPartialAmountText(String(remaining));
                                  }}
                                  className="text-[11px] font-medium text-slate-600 hover:text-[#0F1E36] hover:underline whitespace-nowrap"
                                >
                                  Partial
                                </button>
                              </div>
                            )}
                            {onRecordReceivablePayment && isEditingPartial && (
                              <div className="flex items-center justify-end gap-1.5 mt-1.5">
                                <input
                                  type="number"
                                  min={1}
                                  max={remaining}
                                  step="0.01"
                                  aria-label={`Payment amount for ${rec.customerName}`}
                                  value={partialAmountText}
                                  onChange={(e) => setPartialAmountText(e.target.value)}
                                  className="w-24 px-2 py-1 text-[11px] font-mono border border-slate-300 rounded text-right bg-white"
                                />
                                <button
                                  type="button"
                                  disabled={busyId === rec.id}
                                  onClick={async () => {
                                    const amt = Number(partialAmountText);
                                    if (!Number.isFinite(amt) || amt <= 0) return;
                                    setBusyId(rec.id);
                                    try {
                                      await onRecordReceivablePayment(rec, amt);
                                      setPartialEditingId(null);
                                    } finally {
                                      setBusyId(null);
                                    }
                                  }}
                                  className="px-2 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPartialEditingId(null)}
                                  className="text-[11px] text-slate-500 hover:text-slate-800"
                                >
                                  Cancel
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Supplier Payables Panel + Ageing Breakdown */}
          <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0F1E36]">
                  Supplier &amp; Payroll Payables ({displayedPayables.length})
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                  Current: {formatCurrency(minorToMajor(payableAgeing.currentMinor), cur)} ·
                  Overdue:{' '}
                  <span
                    className={payableAgeing.overdueMinor > 0 ? 'text-red-700 font-semibold' : ''}
                  >
                    {formatCurrency(minorToMajor(payableAgeing.overdueMinor), cur)}
                  </span>
                </p>
              </div>
              <span className="text-sm font-bold font-mono tabular-nums text-[#0F1E36]">
                {formatCurrency(metrics.outstandingPayables, cur)}
              </span>
            </div>

            {/* Ageing Buckets Strip */}
            <div className="grid grid-cols-4 divide-x divide-slate-100 border-b border-slate-200/80 bg-[#F7F8F6]/70 text-[11px]">
              <div className="px-3 py-2.5">
                <div className="text-slate-500">Current</div>
                <div className="font-mono font-semibold text-[#0F1E36] tabular-nums mt-0.5">
                  {formatCompactCurrency(minorToMajor(payableAgeing.currentMinor), cur)}
                </div>
              </div>
              <div className="px-3 py-2.5">
                <div className="text-slate-500">1–30d Late</div>
                <div
                  className={`font-mono font-semibold tabular-nums mt-0.5 ${
                    payableAgeing.d1_30Minor > 0 ? 'text-amber-700' : 'text-slate-400'
                  }`}
                >
                  {formatCompactCurrency(minorToMajor(payableAgeing.d1_30Minor), cur)}
                </div>
              </div>
              <div className="px-3 py-2.5">
                <div className="text-slate-500">31–60d Late</div>
                <div
                  className={`font-mono font-semibold tabular-nums mt-0.5 ${
                    payableAgeing.d31_60Minor > 0 ? 'text-red-700' : 'text-slate-400'
                  }`}
                >
                  {formatCompactCurrency(minorToMajor(payableAgeing.d31_60Minor), cur)}
                </div>
              </div>
              <div className="px-3 py-2.5">
                <div className="text-slate-500">60d+ Late</div>
                <div
                  className={`font-mono font-semibold tabular-nums mt-0.5 ${
                    payableAgeing.d60PlusMinor > 0 ? 'text-red-700' : 'text-slate-400'
                  }`}
                >
                  {formatCompactCurrency(minorToMajor(payableAgeing.d60PlusMinor), cur)}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#F7F8F6] border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4">Supplier &amp; Payment History</th>
                    <th className="py-2.5 px-4">Due &amp; Status</th>
                    <th className="py-2.5 px-4 text-right">Remaining</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedPayables.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-8 text-center text-slate-500">
                        {creditTab === 'overdue'
                          ? 'No overdue supplier bills.'
                          : 'No unpaid supplier bills.'}
                      </td>
                    </tr>
                  ) : (
                    displayedPayables.map(({ pay, remMinor, daysPastDue }) => {
                      const remaining = minorToMajor(remMinor);
                      const overdue = daysPastDue > 0;
                      const isEditingPartial = partialEditingId === pay.id;

                      return (
                        <tr key={pay.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-[#0F1E36]">{pay.supplierName}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              <span className="font-mono">{pay.invoiceReference}</span>
                              {pay.category ? ` · ${pay.category}` : ''}
                            </div>
                            <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                              {pay.amountPaid > 0
                                ? `Paid ${formatCurrency(pay.amountPaid, cur)} of ${formatCurrency(pay.amount, cur)}`
                                : `Unpaid · Total ${formatCurrency(pay.amount, cur)}`}
                            </div>
                          </td>
                          <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                            <div className="font-medium text-[#0F1E36]">
                              {formatDisplayDate(pay.dueDate)}
                            </div>
                            <div className="inline-flex items-center gap-1 text-[11px] mt-0.5">
                              {overdue ? (
                                <>
                                  <AlertTriangle className="w-3 h-3 text-red-600 shrink-0" />
                                  <span className="font-semibold text-red-700">
                                    {daysPastDue}d overdue
                                  </span>
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="w-3 h-3 text-slate-400 shrink-0" />
                                  <span className="text-slate-500">
                                    {daysPastDue === 0
                                      ? 'Due today'
                                      : `Due in ${Math.abs(daysPastDue)}d`}
                                  </span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="font-bold font-mono tabular-nums text-[#0F1E36]">
                              {formatCurrency(remaining, cur)}
                            </div>
                            {onRecordPayablePayment && !isEditingPartial && (
                              <div className="inline-flex items-center gap-2 mt-1">
                                <button
                                  type="button"
                                  disabled={busyId === pay.id}
                                  onClick={async () => {
                                    setBusyId(pay.id);
                                    try {
                                      await onRecordPayablePayment(pay, remaining);
                                    } finally {
                                      setBusyId(null);
                                    }
                                  }}
                                  className="text-[11px] font-semibold text-emerald-700 hover:underline disabled:opacity-50 whitespace-nowrap"
                                >
                                  {busyId === pay.id ? 'Recording...' : 'Record Full'}
                                </button>
                                <span className="text-slate-300" aria-hidden="true">
                                  ·
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPartialEditingId(pay.id);
                                    setPartialAmountText(String(remaining));
                                  }}
                                  className="text-[11px] font-medium text-slate-600 hover:text-[#0F1E36] hover:underline whitespace-nowrap"
                                >
                                  Partial
                                </button>
                              </div>
                            )}
                            {onRecordPayablePayment && isEditingPartial && (
                              <div className="flex items-center justify-end gap-1.5 mt-1.5">
                                <input
                                  type="number"
                                  min={1}
                                  max={remaining}
                                  step="0.01"
                                  aria-label={`Payment amount for ${pay.supplierName}`}
                                  value={partialAmountText}
                                  onChange={(e) => setPartialAmountText(e.target.value)}
                                  className="w-24 px-2 py-1 text-[11px] font-mono border border-slate-300 rounded text-right bg-white"
                                />
                                <button
                                  type="button"
                                  disabled={busyId === pay.id}
                                  onClick={async () => {
                                    const amt = Number(partialAmountText);
                                    if (!Number.isFinite(amt) || amt <= 0) return;
                                    setBusyId(pay.id);
                                    try {
                                      await onRecordPayablePayment(pay, amt);
                                      setPartialEditingId(null);
                                    } finally {
                                      setBusyId(null);
                                    }
                                  }}
                                  className="px-2 py-1 text-[11px] font-semibold text-white bg-emerald-700 rounded hover:bg-emerald-800"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPartialEditingId(null)}
                                  className="text-[11px] text-slate-500 hover:text-slate-800"
                                >
                                  Cancel
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

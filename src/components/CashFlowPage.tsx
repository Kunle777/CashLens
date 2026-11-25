import { useState } from 'react';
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
import {
  buildCashFlowProjection,
  buildMonthlyIncomeExpense,
  calculateFinancialMetrics,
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
  const [busyId, setBusyId] = useState<string | null>(null);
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

  const pendingReceivables = receivables
    .map((r) => {
      const remMinor = subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0);
      return { rec: r, remMinor };
    })
    .filter(({ rec, remMinor }) => rec.status !== 'voided' && rec.status !== 'paid' && remMinor > 0)
    .sort((a, b) => a.rec.dueDate.localeCompare(b.rec.dueDate));

  const pendingPayables = payables
    .map((p) => {
      const remMinor = subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0);
      return { pay: p, remMinor };
    })
    .filter(({ pay, remMinor }) => pay.status !== 'voided' && pay.status !== 'paid' && remMinor > 0)
    .sort((a, b) => a.pay.dueDate.localeCompare(b.pay.dueDate));

  const weightedExpectedReceivables = minorToMajor(
    Math.round(metrics.outstandingReceivablesMinor * (assumptions.receivableCollectionRate / 100))
  );
  const projectedEndingCash =
    projection[projection.length - 1]?.projectedBalance ?? metrics.recordedCashPosition;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Cash Flow & Forecast
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Inspect cash movement reconciliation, expected receivables/payables, and forward liquidity.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setViewMode('projected')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              viewMode === 'projected'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Projected Cash Flow
          </button>
          <button
            type="button"
            onClick={() => setViewMode('historical')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              viewMode === 'historical'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Historical Movement
          </button>
        </div>
      </div>

      {/* Cash Reconciliation & Expected Obligations Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Opening Balance</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1">
            {formatCurrency(metrics.openingCashBalance, cur)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Start of {metrics.periodLabel}</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Money Received</div>
          <div className="text-base font-bold font-mono tabular-nums text-emerald-700 mt-1">
            +{formatCurrency(metrics.totalMoneyReceived, cur)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Valid cash inflows</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Money Paid</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1">
            -{formatCurrency(metrics.totalMoneySpent, cur)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Valid cash outflows</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Closing Recorded Balance</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1">
            {formatCurrency(metrics.recordedCashPosition, cur)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Current cash on hand</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Expected Receivables</div>
          <div className="text-base font-bold font-mono tabular-nums text-amber-700 mt-1">
            {formatCurrency(weightedExpectedReceivables, cur)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {assumptions.receivableCollectionRate}% of {formatCompactCurrency(metrics.outstandingReceivables, cur)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Expected Payables</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1">
            {formatCurrency(metrics.outstandingPayables, cur)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Open supplier & payroll bills</div>
        </div>
      </div>

      {/* Main Chart + Editable Forecast Assumptions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {viewMode === 'projected'
                  ? `${assumptions.horizonDays}-Day Projected Cash Position`
                  : 'Historical Monthly Cash Movement'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {viewMode === 'projected'
                  ? `Projected ending cash: ${formatCurrency(projectedEndingCash, cur)} · Safety threshold: ${formatCurrency(settings.lowCashThreshold, cur)}`
                  : 'Valid monthly inflows vs outflows and closing liquidity'}
              </p>
            </div>
          </div>

          <div className="h-72 w-full">
            {viewMode === 'projected' ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={projection} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="weekLabel"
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
                      name === 'projectedBalance' ? 'Projected Cash Balance' : String(name),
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
                    stroke="#059669"
                    strokeWidth={2}
                    fill="#10B981"
                    fillOpacity={0.14}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={monthlyHistory} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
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
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-slate-900">Forecast Assumptions</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Adjust parameters to update projected cash balance immediately.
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
                    className={`py-1.5 font-medium rounded-md transition-colors ${
                      assumptions.horizonDays === days
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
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
                <span className="font-mono tabular-nums font-semibold text-slate-900">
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
                <span className="font-mono tabular-nums font-semibold text-slate-900">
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
                <span className="font-mono tabular-nums font-semibold text-slate-900">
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

      {/* Receivables & Payables Schedules */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Expected Customer Receivables ({pendingReceivables.length})
            </h2>
            <span className="text-xs font-semibold font-mono tabular-nums text-amber-700">
              {formatCurrency(metrics.outstandingReceivables, cur)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4">Customer & Invoice</th>
                  <th className="py-2.5 px-4">Due Date</th>
                  <th className="py-2.5 px-4 text-right">Remaining</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pendingReceivables.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-6 text-center text-slate-500">
                      No unpaid customer invoices.
                    </td>
                  </tr>
                ) : (
                  pendingReceivables.map(({ rec, remMinor }) => {
                    const remaining = minorToMajor(remMinor);
                    const overdue = isValidIsoDate(rec.dueDate) && rec.dueDate < refDate;
                    return (
                      <tr key={rec.id}>
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900">{rec.customerName}</div>
                          <div className="text-slate-500">
                            {rec.invoiceReference}
                            {rec.amountPaid > 0
                              ? ` · Paid ${formatCurrency(rec.amountPaid, cur)} of ${formatCurrency(rec.amount, cur)}`
                              : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 tabular-nums">
                          <span className={overdue ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                            {formatDisplayDate(rec.dueDate)} {overdue ? '(Overdue)' : ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <div className="font-semibold font-mono tabular-nums text-slate-900">
                            {formatCurrency(remaining, cur)}
                          </div>
                          {onRecordReceivablePayment && (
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
                              className="text-[11px] font-medium text-emerald-700 hover:underline mt-0.5 disabled:opacity-50"
                            >
                              {busyId === rec.id ? 'Recording...' : 'Record Full Payment'}
                            </button>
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

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Expected Supplier & Payroll Payables ({pendingPayables.length})
            </h2>
            <span className="text-xs font-semibold font-mono tabular-nums text-slate-900">
              {formatCurrency(metrics.outstandingPayables, cur)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4">Supplier / Payee</th>
                  <th className="py-2.5 px-4">Due Date</th>
                  <th className="py-2.5 px-4 text-right">Remaining</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pendingPayables.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-6 text-center text-slate-500">
                      No unpaid supplier bills.
                    </td>
                  </tr>
                ) : (
                  pendingPayables.map(({ pay, remMinor }) => {
                    const remaining = minorToMajor(remMinor);
                    const overdue = isValidIsoDate(pay.dueDate) && pay.dueDate < refDate;
                    return (
                      <tr key={pay.id}>
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900">{pay.supplierName}</div>
                          <div className="text-slate-500">
                            {pay.invoiceReference}
                            {pay.amountPaid > 0
                              ? ` · Paid ${formatCurrency(pay.amountPaid, cur)} of ${formatCurrency(pay.amount, cur)}`
                              : pay.category
                                ? ` · ${pay.category}`
                                : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 tabular-nums">
                          <span className={overdue ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                            {formatDisplayDate(pay.dueDate)} {overdue ? '(Overdue)' : ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <div className="font-semibold font-mono tabular-nums text-slate-900">
                            {formatCurrency(remaining, cur)}
                          </div>
                          {onRecordPayablePayment && (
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
                              className="text-[11px] font-medium text-emerald-700 hover:underline mt-0.5 disabled:opacity-50"
                            >
                              {busyId === pay.id ? 'Recording...' : 'Record Full Payment'}
                            </button>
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
    </div>
  );
}

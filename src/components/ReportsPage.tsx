import { Download, FileText } from 'lucide-react';
import { BUSINESS_TYPE_TEMPLATES, REPORTING_PERIOD_OPTIONS } from '../data/businessTemplates';
import {
  assessDataCompleteness,
  buildCategoryBreakdown,
  calculateFinancialMetrics,
  calculatePeriodComparison,
  formatCurrency,
  formatDisplayDate,
  getReferenceDate,
  minorToMajor,
} from '../lib/finance';
import { exportFinancialSummaryToPdf, exportTransactionsToCsv } from '../lib/importExport';
import type {
  BusinessSettings,
  Payable,
  Receivable,
  ReportingPeriod,
  TransactionRecord,
} from '../types/finance';

interface ReportsPageProps {
  settings: BusinessSettings;
  transactions: TransactionRecord[];
  receivables: Receivable[];
  payables: Payable[];
  period: ReportingPeriod;
  onChangePeriod: (period: ReportingPeriod) => void;
}

export function ReportsPage({
  settings,
  transactions,
  receivables,
  payables,
  period,
  onChangePeriod,
}: ReportsPageProps) {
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
  const { incomeCategories, expenseCategories } = buildCategoryBreakdown(
    transactions,
    receivables,
    payables,
    settings,
    period
  );
  const refDate = getReferenceDate(transactions);
  const businessTypeLabel = BUSINESS_TYPE_TEMPLATES[settings.businessType]?.label || settings.businessType;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Financial Reports
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Structured cash-basis financial summary and category ledger for {metrics.periodLabel}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <select
            aria-label="Report period"
            value={period}
            onChange={(e) => onChangePeriod(e.target.value as ReportingPeriod)}
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-800"
          >
            {REPORTING_PERIOD_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => exportTransactionsToCsv(transactions, receivables, payables, settings, period)}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() =>
              exportFinancialSummaryToPdf(transactions, receivables, payables, settings, period)
            }
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F294A] rounded-lg hover:bg-slate-800 whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Export PDF</span>
          </button>
        </div>
      </div>

      {!completeness.isComplete && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
          <strong>Incomplete Record Notice:</strong> {completeness.summary}{' '}
          {completeness.issues[0]?.reason}
        </div>
      )}

      {/* Report Document Sheet */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-5 bg-[#0F294A] text-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-bold">{settings.name}</h2>
            <p className="text-xs text-slate-300 mt-0.5">
              {businessTypeLabel} · Currency: {cur}
              {settings.isDemo ? ' · Fictional Demonstration Dataset' : ''}
            </p>
          </div>
          <div className="text-xs text-slate-200 sm:text-right tabular-nums">
            <div className="font-semibold">{metrics.periodLabel}</div>
            <div>
              {formatDisplayDate(metrics.startDate)} – {formatDisplayDate(metrics.endDate)}
            </div>
          </div>
        </div>

        <div className="p-6 space-y-8">
          {/* 1. Cash Reconciliation Statement */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              1. Cash Position & Liquidity Reconciliation
            </h3>
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4">Line Item</th>
                    <th className="py-2.5 px-4">Calculation Basis</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2.5 px-4 font-medium text-slate-900">Opening Cash Balance</td>
                    <td className="py-2.5 px-4 text-slate-500">
                      Starting cash + prior valid inflows minus prior valid outflows
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                      {formatCurrency(metrics.openingCashBalance, cur)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-medium text-emerald-700">
                      Total Income (Cash Received)
                    </td>
                    <td className="py-2.5 px-4 text-slate-500">
                      {metrics.settledInflowCount} valid cash inflows within period
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      +{formatCurrency(metrics.totalMoneyReceived, cur)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      Total Expenses (Cash Spent)
                    </td>
                    <td className="py-2.5 px-4 text-slate-500">
                      {metrics.settledOutflowCount} valid cash outflows within period
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                      -{formatCurrency(metrics.totalMoneySpent, cur)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50/70">
                    <td className="py-2.5 px-4 font-semibold text-slate-900">Net Cash Movement</td>
                    <td className="py-2.5 px-4 text-slate-500">
                      Total income minus total expenses (liquidity change, not profit)
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-bold ${
                        metrics.netCashMovement >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {metrics.netCashMovement >= 0 ? '+' : ''}
                      {formatCurrency(metrics.netCashMovement, cur)}
                    </td>
                  </tr>
                  <tr className="bg-slate-100/70">
                    <td className="py-3 px-4 font-bold text-slate-900">
                      Recorded Cash Position
                    </td>
                    <td className="py-3 px-4 text-slate-600">Opening cash + net cash movement</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                      {formatCurrency(metrics.recordedCashPosition, cur)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 2. Period Comparison */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              2. Period-over-Period Comparison ({comparison.currentPeriod.label} vs{' '}
              {comparison.previousPeriod.label})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div className="p-4 border border-slate-200 rounded-lg space-y-1">
                <div className="text-slate-500">Income Change</div>
                <div
                  className={`text-sm font-bold font-mono tabular-nums ${
                    comparison.incomeDeltaMinor >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {comparison.incomeDeltaMinor >= 0 ? '+' : ''}
                  {formatCurrency(minorToMajor(comparison.incomeDeltaMinor), cur)}
                  {comparison.incomeDeltaPct !== null
                    ? ` (${comparison.incomeDeltaPct >= 0 ? '+' : ''}${comparison.incomeDeltaPct}%)`
                    : ''}
                </div>
                <div className="text-slate-500">
                  Prior: {formatCurrency(minorToMajor(comparison.previousIncomeMinor), cur)}
                </div>
              </div>
              <div className="p-4 border border-slate-200 rounded-lg space-y-1">
                <div className="text-slate-500">Expense Change</div>
                <div className="text-sm font-bold font-mono tabular-nums text-slate-900">
                  {comparison.expenseDeltaMinor >= 0 ? '+' : ''}
                  {formatCurrency(minorToMajor(comparison.expenseDeltaMinor), cur)}
                  {comparison.expenseDeltaPct !== null
                    ? ` (${comparison.expenseDeltaPct >= 0 ? '+' : ''}${comparison.expenseDeltaPct}%)`
                    : ''}
                </div>
                <div className="text-slate-500">
                  Prior: {formatCurrency(minorToMajor(comparison.previousExpenseMinor), cur)}
                </div>
              </div>
              <div className="p-4 border border-slate-200 rounded-lg space-y-1">
                <div className="text-slate-500">Net Movement Shift</div>
                <div
                  className={`text-sm font-bold font-mono tabular-nums ${
                    comparison.netMovementDeltaMinor >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {comparison.netMovementDeltaMinor >= 0 ? '+' : ''}
                  {formatCurrency(minorToMajor(comparison.netMovementDeltaMinor), cur)}
                </div>
                <div className="text-slate-500">
                  Prior Net: {formatCurrency(minorToMajor(comparison.previousNetMovementMinor), cur)}
                </div>
              </div>
            </div>
          </section>

          {/* 3. Category Breakdown */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">3. Valid Inflows by Category</h3>
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4">Category</th>
                      <th className="py-2.5 px-4 text-right">Count</th>
                      <th className="py-2.5 px-4 text-right">Share</th>
                      <th className="py-2.5 px-4 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {incomeCategories.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-500">
                          No valid inflows recorded in this period.
                        </td>
                      </tr>
                    ) : (
                      incomeCategories.map((c) => (
                        <tr key={c.category}>
                          <td className="py-2.5 px-4 font-medium text-slate-900">{c.category}</td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                            {c.count}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                            {c.sharePercent}%
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                            {formatCurrency(c.total, cur)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">4. Valid Outflows by Category</h3>
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4">Category</th>
                      <th className="py-2.5 px-4 text-right">Count</th>
                      <th className="py-2.5 px-4 text-right">Share</th>
                      <th className="py-2.5 px-4 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {expenseCategories.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-500">
                          No valid expenses recorded in this period.
                        </td>
                      </tr>
                    ) : (
                      expenseCategories.map((c) => (
                        <tr key={c.category}>
                          <td className="py-2.5 px-4 font-medium text-slate-900">{c.category}</td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                            {c.count}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-slate-600">
                            {c.sharePercent}%
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {formatCurrency(c.total, cur)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* 5. Open Credit Balances */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              5. Open Receivables & Supplier Payables (Unpaid Balances)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="p-4 border border-slate-200 rounded-lg space-y-2">
                <div className="flex justify-between font-semibold text-slate-900">
                  <span>Outstanding Customer Receivables</span>
                  <span className="font-mono tabular-nums text-amber-700">
                    {formatCurrency(metrics.outstandingReceivables, cur)}
                  </span>
                </div>
                <div className="text-slate-600">
                  {metrics.pendingReceivableCount} open/partial invoices ·{' '}
                  {formatCurrency(metrics.overdueReceivables, cur)} past due as of{' '}
                  {formatDisplayDate(refDate)}.
                </div>
              </div>
              <div className="p-4 border border-slate-200 rounded-lg space-y-2">
                <div className="flex justify-between font-semibold text-slate-900">
                  <span>Outstanding Supplier Payables</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    {formatCurrency(metrics.outstandingPayables, cur)}
                  </span>
                </div>
                <div className="text-slate-600">
                  {metrics.pendingPayableCount} unpaid supplier or payroll bills scheduled.
                </div>
              </div>
            </div>
          </section>

          <p className="text-xs text-slate-500 pt-4 border-t border-slate-100 leading-relaxed">
            Accounting Basis Disclosure: CashLens AI reports cash-basis inflows, outflows, and
            separately tracks unpaid receivables and payables. Internal account transfers, voided
            entries, and duplicate invoice payment references are excluded. Cash position represents
            recorded liquidity and is never a substitute for accrual net profit.
          </p>
        </div>
      </div>
    </div>
  );
}

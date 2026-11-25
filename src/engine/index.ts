export * from './money.ts';
export * from './validation.ts';
export * from './periods.ts';
export * from './metrics.ts';
export * from './anomalies.ts';
export * from './forecast.ts';

import { detectTransactionAnomalies } from './anomalies.ts';
import { buildCategoryBreakdown, buildMonthlyIncomeExpense } from './forecast.ts';
import { calculateFinancialMetrics, calculatePeriodComparison } from './metrics.ts';
import { minorToMajor, parseToMinorUnits, subMinor } from './money.ts';
import { DEFAULT_REFERENCE_TODAY, getReferenceDate } from './periods.ts';
import { assessDataCompleteness, classifyTransactions, isValidIsoDate } from './validation.ts';
import type {
  Business,
  Payable,
  Receivable,
  ReportingPeriod,
  Transaction,
} from '../types/finance.ts';

export function buildAiFinancialContext(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
) {
  const refDate = getReferenceDate(transactions, referenceToday);
  const metrics = calculateFinancialMetrics(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  const comparison = calculatePeriodComparison(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  const { incomeCategories, expenseCategories } = buildCategoryBreakdown(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  const monthlySeries = buildMonthlyIncomeExpense(transactions, receivables, payables, business);
  const anomalies = detectTransactionAnomalies(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  const completeness = assessDataCompleteness(transactions, receivables, payables, business);
  const validTxs = classifyTransactions(transactions, business, receivables, payables)
    .filter((c) => c.included)
    .map((c) => c.tx)
    .sort((a, b) => b.date.localeCompare(a.date));

  const openReceivables = receivables
    .filter((r) => {
      if (r.status === 'voided' || r.status === 'paid') return false;
      return subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0) > 0;
    })
    .map((r) => {
      const remMinor = subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0);
      return {
        customerName: r.customerName,
        invoiceReference: r.invoiceReference,
        invoiceAmount: r.amount,
        amountPaid: r.amountPaid,
        outstandingBalance: minorToMajor(remMinor),
        dueDate: r.dueDate,
        isOverdue: isValidIsoDate(r.dueDate) && r.dueDate < refDate,
      };
    });

  const openPayables = payables
    .filter((p) => {
      if (p.status === 'voided' || p.status === 'paid') return false;
      return subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0) > 0;
    })
    .map((p) => {
      const remMinor = subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0);
      return {
        supplierName: p.supplierName,
        invoiceReference: p.invoiceReference,
        invoiceAmount: p.amount,
        amountPaid: p.amountPaid,
        outstandingBalance: minorToMajor(remMinor),
        dueDate: p.dueDate,
        category: p.category || 'Supplier Bill',
        isOverdue: isValidIsoDate(p.dueDate) && p.dueDate < refDate,
      };
    });

  return {
    referenceToday: refDate,
    isDemonstrationData: business.isDemo,
    business: {
      name: business.name,
      businessType: business.businessType,
      currency: business.currency,
      lowCashThreshold: business.lowCashThreshold,
      openingCashBalanceAtLedgerStart: business.openingCashBalance,
    },
    selectedPeriodMetrics: {
      periodLabel: metrics.periodLabel,
      startDate: metrics.startDate,
      endDate: metrics.endDate,
      openingCashBalance: metrics.openingCashBalance,
      totalIncomeReceived: metrics.totalMoneyReceived,
      totalExpensesSpent: metrics.totalMoneySpent,
      netCashMovement: metrics.netCashMovement,
      recordedCashPosition: metrics.recordedCashPosition,
      outstandingReceivables: metrics.outstandingReceivables,
      overdueReceivables: metrics.overdueReceivables,
      outstandingPayables: metrics.outstandingPayables,
      excludedTransactionCount: metrics.excludedTransactionCount,
    },
    periodOverPeriodComparison: {
      currentPeriodLabel: comparison.currentPeriod.label,
      previousPeriodLabel: comparison.previousPeriod.label,
      incomeDelta: minorToMajor(comparison.incomeDeltaMinor),
      incomeDeltaPct: comparison.incomeDeltaPct,
      expenseDelta: minorToMajor(comparison.expenseDeltaMinor),
      expenseDeltaPct: comparison.expenseDeltaPct,
      topCategoryChanges: comparison.categoryChanges.slice(0, 6).map((c) => ({
        category: c.category,
        type: c.type,
        currentAmount: minorToMajor(c.currentMinor),
        previousAmount: minorToMajor(c.previousMinor),
        deltaAmount: minorToMajor(c.deltaMinor),
        deltaPct: c.deltaPct,
      })),
    },
    expenseBreakdownForPeriod: expenseCategories,
    incomeBreakdownForPeriod: incomeCategories,
    monthlyCashSummary: monthlySeries,
    openCustomerReceivables: openReceivables,
    openSupplierPayables: openPayables,
    anomaliesForReview: anomalies.map((a) => ({
      kind: a.kind,
      title: a.title,
      detail: a.detail,
    })),
    dataCompleteness: completeness,
    recentValidTransactions: validTxs.slice(0, 20).map((t) => ({
      date: t.date,
      type: t.type,
      amount: t.amount,
      category: t.category,
      counterparty: t.counterparty,
      account: t.account,
      description: t.description,
    })),
  };
}

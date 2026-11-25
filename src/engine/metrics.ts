import {
  addMinor,
  formatMinorCurrency,
  minorToMajor,
  parseToMinorUnits,
  pctChange,
  subMinor,
  toMinorUnitsSafe,
} from './money.ts';
import {
  DEFAULT_REFERENCE_TODAY,
  formatDisplayDate,
  getPeriodBounds,
  getPreviousEquivalentBounds,
  getReferenceDate,
} from './periods.ts';
import { classifyTransactions, isValidIsoDate } from './validation.ts';
import type {
  Business,
  FinancialMetrics,
  MetricDerivation,
  Payable,
  PeriodComparison,
  Receivable,
  ReportingPeriod,
  Transaction,
  TransactionType,
} from '../types/finance.ts';

export interface OutstandingBalanceSummary {
  totalMinor: number;
  overdueMinor: number;
  openCount: number;
  excludedCount: number;
}

/**
 * Rule 5: Sum of invoice amounts minus payments received, excluding fully paid or voided invoices.
 */
export function calculateOutstandingReceivables(
  receivables: Receivable[],
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): OutstandingBalanceSummary {
  let totalMinor = 0;
  let overdueMinor = 0;
  let openCount = 0;
  let excludedCount = 0;

  for (const r of receivables) {
    if (r.status === 'voided' || r.status === 'paid') {
      excludedCount += 1;
      continue;
    }
    const amtMinor = parseToMinorUnits(r.amount);
    const paidMinor = parseToMinorUnits(r.amountPaid) ?? 0;
    if (amtMinor === null || amtMinor <= 0 || paidMinor < 0) {
      excludedCount += 1;
      continue;
    }
    const balanceMinor = subMinor(amtMinor, paidMinor);
    if (balanceMinor <= 0) {
      excludedCount += 1;
      continue;
    }

    totalMinor = addMinor(totalMinor, balanceMinor);
    openCount += 1;
    if (isValidIsoDate(r.dueDate) && r.dueDate < referenceToday) {
      overdueMinor = addMinor(overdueMinor, balanceMinor);
    }
  }

  return { totalMinor, overdueMinor, openCount, excludedCount };
}

/**
 * Rule 6: Sum of supplier invoice amounts minus payments made, excluding fully paid or voided bills.
 */
export function calculateOutstandingPayables(
  payables: Payable[],
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): OutstandingBalanceSummary {
  let totalMinor = 0;
  let overdueMinor = 0;
  let openCount = 0;
  let excludedCount = 0;

  for (const p of payables) {
    if (p.status === 'voided' || p.status === 'paid') {
      excludedCount += 1;
      continue;
    }
    const amtMinor = parseToMinorUnits(p.amount);
    const paidMinor = parseToMinorUnits(p.amountPaid) ?? 0;
    if (amtMinor === null || amtMinor <= 0 || paidMinor < 0) {
      excludedCount += 1;
      continue;
    }
    const balanceMinor = subMinor(amtMinor, paidMinor);
    if (balanceMinor <= 0) {
      excludedCount += 1;
      continue;
    }

    totalMinor = addMinor(totalMinor, balanceMinor);
    openCount += 1;
    if (isValidIsoDate(p.dueDate) && p.dueDate < referenceToday) {
      overdueMinor = addMinor(overdueMinor, balanceMinor);
    }
  }

  return { totalMinor, overdueMinor, openCount, excludedCount };
}

/**
 * Rules 1–6 with explicit per-metric calculation explanations and integer minor-unit precision.
 */
export function calculateFinancialMetrics(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): FinancialMetrics {
  const refDate = getReferenceDate(transactions, referenceToday);
  const bounds = getPeriodBounds(period, transactions, refDate);
  const classified = classifyTransactions(transactions, business, receivables, payables);

  const ledgerOpeningMinor = Math.max(0, toMinorUnitsSafe(business.openingCashBalance, 0));

  let priorIncomeMinor = 0;
  let priorExpenseMinor = 0;
  let periodIncomeMinor = 0;
  let periodExpenseMinor = 0;
  let periodInflowCount = 0;
  let periodOutflowCount = 0;
  let totalValidInflowCount = 0;
  let totalValidOutflowCount = 0;
  let excludedCount = 0;
  let voidedOrDeletedCount = 0;
  let transferCount = 0;
  let invalidCount = 0;
  let duplicatePaymentCount = 0;
  let unpaidTxCount = 0;

  for (const item of classified) {
    if (!item.included) {
      excludedCount += 1;
      if (item.exclusionReason === 'voided_or_deleted') voidedOrDeletedCount += 1;
      else if (item.exclusionReason === 'internal_transfer') transferCount += 1;
      else if (item.exclusionReason === 'invalid_date' || item.exclusionReason === 'invalid_amount') invalidCount += 1;
      else if (item.exclusionReason === 'duplicate_invoice_payment') duplicatePaymentCount += 1;
      else if (item.exclusionReason === 'unpaid_pending') unpaidTxCount += 1;
      continue;
    }

    const { tx, amountMinor } = item;
    if (tx.date <= bounds.endDate) {
      if (tx.type === 'income') totalValidInflowCount += 1;
      else totalValidOutflowCount += 1;
    }

    if (tx.date < bounds.startDate) {
      if (tx.type === 'income') priorIncomeMinor = addMinor(priorIncomeMinor, amountMinor);
      else priorExpenseMinor = addMinor(priorExpenseMinor, amountMinor);
    } else if (tx.date >= bounds.startDate && tx.date <= bounds.endDate) {
      if (tx.type === 'income') {
        periodIncomeMinor = addMinor(periodIncomeMinor, amountMinor);
        periodInflowCount += 1;
      } else {
        periodExpenseMinor = addMinor(periodExpenseMinor, amountMinor);
        periodOutflowCount += 1;
      }
    }
  }

  const periodOpeningMinor = subMinor(addMinor(ledgerOpeningMinor, priorIncomeMinor), priorExpenseMinor);
  const netMovementMinor = subMinor(periodIncomeMinor, periodExpenseMinor);
  const recordedCashPositionMinor = addMinor(periodOpeningMinor, netMovementMinor);

  const recSummary = calculateOutstandingReceivables(receivables, refDate);
  const paySummary = calculateOutstandingPayables(payables, refDate);
  const cur = business.currency;

  const exclusionNotes: string[] = [];
  if (voidedOrDeletedCount > 0) exclusionNotes.push(`${voidedOrDeletedCount} voided/deleted`);
  if (transferCount > 0) exclusionNotes.push(`${transferCount} internal transfer(s)`);
  if (unpaidTxCount > 0) exclusionNotes.push(`${unpaidTxCount} unpaid pending`);
  if (duplicatePaymentCount > 0) exclusionNotes.push(`${duplicatePaymentCount} duplicate invoice payment(s)`);
  if (invalidCount > 0) exclusionNotes.push(`${invalidCount} invalid date/amount`);
  const exclusionSummary =
    exclusionNotes.length > 0
      ? `Excluded ${exclusionNotes.join(', ')}.`
      : 'All recorded transactions in range were valid.';

  const derivations: Record<MetricDerivation['key'], MetricDerivation> = {
    recordedCashPosition: {
      key: 'recordedCashPosition',
      label: 'Recorded Cash Position',
      formattedValue: formatMinorCurrency(recordedCashPositionMinor, cur),
      amountMinor: recordedCashPositionMinor,
      formula: 'Opening Cash Balance + Cumulative Valid Income − Cumulative Valid Expenses',
      explanation: `Starts from configured opening cash (${formatMinorCurrency(ledgerOpeningMinor, cur)}), carries forward prior net movement to ${formatMinorCurrency(periodOpeningMinor, cur)} at period start, plus ${formatMinorCurrency(periodIncomeMinor, cur)} received minus ${formatMinorCurrency(periodExpenseMinor, cur)} spent through ${formatDisplayDate(bounds.endDate)}. ${exclusionSummary}`,
      includedCount: totalValidInflowCount + totalValidOutflowCount,
      excludedCount,
      accountingNote: 'Reflects recorded cash liquidity, not accounting profit.',
    },
    totalIncome: {
      key: 'totalIncome',
      label: 'Total Income (Cash Received)',
      formattedValue: formatMinorCurrency(periodIncomeMinor, cur),
      amountMinor: periodIncomeMinor,
      formula: 'Sum of valid settled income transactions within selected period',
      explanation: `Summed ${periodInflowCount} valid cash inflow transactions between ${formatDisplayDate(bounds.startDate)} and ${formatDisplayDate(bounds.endDate)}. Excludes unpaid customer invoices, internal account transfers, voided/deleted entries, and duplicate invoice payments.`,
      includedCount: periodInflowCount,
      excludedCount,
      accountingNote: 'Unpaid invoices remain in Outstanding Receivables until cash is received.',
    },
    totalExpenses: {
      key: 'totalExpenses',
      label: 'Total Expenses (Cash Spent)',
      formattedValue: formatMinorCurrency(periodExpenseMinor, cur),
      amountMinor: periodExpenseMinor,
      formula: 'Sum of valid settled expense transactions within selected period',
      explanation: `Summed ${periodOutflowCount} valid cash outflow transactions between ${formatDisplayDate(bounds.startDate)} and ${formatDisplayDate(bounds.endDate)}. Excludes unpaid supplier bills, internal account transfers, and voided/deleted entries.`,
      includedCount: periodOutflowCount,
      excludedCount,
      accountingNote: 'Unpaid supplier bills remain in Outstanding Payables until paid.',
    },
    netCashMovement: {
      key: 'netCashMovement',
      label: 'Net Cash Movement',
      formattedValue: `${netMovementMinor >= 0 ? '+' : ''}${formatMinorCurrency(netMovementMinor, cur)}`,
      amountMinor: netMovementMinor,
      formula: 'Total Income − Total Expenses (selected period)',
      explanation: `${formatMinorCurrency(periodIncomeMinor, cur)} received minus ${formatMinorCurrency(periodExpenseMinor, cur)} spent during ${bounds.label}.`,
      includedCount: periodInflowCount + periodOutflowCount,
      excludedCount,
      accountingNote: 'Net cash movement measures cash-flow change, not accrual profit or loss.',
    },
    outstandingReceivables: {
      key: 'outstandingReceivables',
      label: 'Outstanding Receivables',
      formattedValue: formatMinorCurrency(recSummary.totalMinor, cur),
      amountMinor: recSummary.totalMinor,
      formula: 'Sum of (Invoice Amount − Amount Paid) for unpaid customer invoices',
      explanation: `Calculated across ${recSummary.openCount} open or partially paid customer invoices (${formatMinorCurrency(recSummary.overdueMinor, cur)} past due as of ${formatDisplayDate(refDate)}). Excluded ${recSummary.excludedCount} fully paid or voided invoices.`,
      includedCount: recSummary.openCount,
      excludedCount: recSummary.excludedCount,
      accountingNote: 'Not included in Recorded Cash Position until customer payments settle.',
    },
    outstandingPayables: {
      key: 'outstandingPayables',
      label: 'Outstanding Payables',
      formattedValue: formatMinorCurrency(paySummary.totalMinor, cur),
      amountMinor: paySummary.totalMinor,
      formula: 'Sum of (Supplier Bill Amount − Amount Paid) for unpaid bills',
      explanation: `Calculated across ${paySummary.openCount} open or partially paid supplier/payroll bills (${formatMinorCurrency(paySummary.overdueMinor, cur)} past due). Excluded ${paySummary.excludedCount} fully paid or voided bills.`,
      includedCount: paySummary.openCount,
      excludedCount: paySummary.excludedCount,
      accountingNote: 'Represents upcoming cash commitments, not yet deducted from cash balance.',
    },
  };

  return {
    periodLabel: bounds.label,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    openingCashBalance: minorToMajor(periodOpeningMinor),
    openingCashBalanceMinor: periodOpeningMinor,
    periodOpeningCashBalance: minorToMajor(periodOpeningMinor),
    periodOpeningCashBalanceMinor: periodOpeningMinor,
    totalMoneyReceived: minorToMajor(periodIncomeMinor),
    totalMoneyReceivedMinor: periodIncomeMinor,
    totalMoneySpent: minorToMajor(periodExpenseMinor),
    totalMoneySpentMinor: periodExpenseMinor,
    netCashMovement: minorToMajor(netMovementMinor),
    netCashMovementMinor: netMovementMinor,
    recordedCashPosition: minorToMajor(recordedCashPositionMinor),
    recordedCashPositionMinor,
    outstandingReceivables: minorToMajor(recSummary.totalMinor),
    outstandingReceivablesMinor: recSummary.totalMinor,
    overdueReceivables: minorToMajor(recSummary.overdueMinor),
    overdueReceivablesMinor: recSummary.overdueMinor,
    outstandingPayables: minorToMajor(paySummary.totalMinor),
    outstandingPayablesMinor: paySummary.totalMinor,
    overduePayables: minorToMajor(paySummary.overdueMinor),
    overduePayablesMinor: paySummary.overdueMinor,
    settledInflowCount: periodInflowCount,
    settledOutflowCount: periodOutflowCount,
    pendingReceivableCount: recSummary.openCount,
    pendingPayableCount: paySummary.openCount,
    excludedTransactionCount: excludedCount,
    derivations,
  };
}

/**
 * Rule 7: Compares the selected period against the previous equivalent period using minor units.
 */
export function calculatePeriodComparison(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): PeriodComparison {
  const refDate = getReferenceDate(transactions, referenceToday);
  const currentPeriod = getPeriodBounds(period, transactions, refDate);
  const previousPeriod = getPreviousEquivalentBounds(currentPeriod);
  const classified = classifyTransactions(transactions, business, receivables, payables);

  let currentIncomeMinor = 0;
  let previousIncomeMinor = 0;
  let currentExpenseMinor = 0;
  let previousExpenseMinor = 0;

  const catMap = new Map<
    string,
    { category: string; type: TransactionType; currentMinor: number; previousMinor: number }
  >();

  for (const item of classified) {
    if (!item.included) continue;
    const { tx, amountMinor } = item;
    const inCurrent = tx.date >= currentPeriod.startDate && tx.date <= currentPeriod.endDate;
    const inPrev = tx.date >= previousPeriod.startDate && tx.date <= previousPeriod.endDate;
    if (!inCurrent && !inPrev) continue;

    const mapKey = `${tx.type}::${tx.category}`;
    const entry = catMap.get(mapKey) || {
      category: tx.category || 'Uncategorized',
      type: tx.type,
      currentMinor: 0,
      previousMinor: 0,
    };

    if (inCurrent) {
      if (tx.type === 'income') currentIncomeMinor = addMinor(currentIncomeMinor, amountMinor);
      else currentExpenseMinor = addMinor(currentExpenseMinor, amountMinor);
      entry.currentMinor = addMinor(entry.currentMinor, amountMinor);
    }
    if (inPrev) {
      if (tx.type === 'income') previousIncomeMinor = addMinor(previousIncomeMinor, amountMinor);
      else previousExpenseMinor = addMinor(previousExpenseMinor, amountMinor);
      entry.previousMinor = addMinor(entry.previousMinor, amountMinor);
    }

    catMap.set(mapKey, entry);
  }

  const currentNetMovementMinor = subMinor(currentIncomeMinor, currentExpenseMinor);
  const previousNetMovementMinor = subMinor(previousIncomeMinor, previousExpenseMinor);

  const categoryChanges = Array.from(catMap.values())
    .map((entry) => {
      const deltaMinor = subMinor(entry.currentMinor, entry.previousMinor);
      return {
        ...entry,
        deltaMinor,
        deltaPct: pctChange(entry.currentMinor, entry.previousMinor),
      };
    })
    .sort((a, b) => Math.abs(b.deltaMinor) - Math.abs(a.deltaMinor));

  return {
    currentPeriod,
    previousPeriod,
    currentIncomeMinor,
    previousIncomeMinor,
    incomeDeltaMinor: subMinor(currentIncomeMinor, previousIncomeMinor),
    incomeDeltaPct: pctChange(currentIncomeMinor, previousIncomeMinor),
    currentExpenseMinor,
    previousExpenseMinor,
    expenseDeltaMinor: subMinor(currentExpenseMinor, previousExpenseMinor),
    expenseDeltaPct: pctChange(currentExpenseMinor, previousExpenseMinor),
    currentNetMovementMinor,
    previousNetMovementMinor,
    netMovementDeltaMinor: subMinor(currentNetMovementMinor, previousNetMovementMinor),
    categoryChanges,
  };
}

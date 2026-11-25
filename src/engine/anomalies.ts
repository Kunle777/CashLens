import { calculatePeriodComparison } from './metrics.ts';
import { formatMinorCurrency } from './money.ts';
import { DEFAULT_REFERENCE_TODAY, diffDaysISO, formatDisplayDate } from './periods.ts';
import { classifyTransactions } from './validation.ts';
import type {
  Business,
  Payable,
  Receivable,
  ReportingPeriod,
  Transaction,
  TransactionAnomaly,
} from '../types/finance.ts';

const REVIEW_DISCLAIMER =
  'Alert for review — requires owner verification, not an automatic declaration of fraud.';

function median(sortedAsc: number[]): number {
  if (sortedAsc.length === 0) return 0;
  const mid = Math.floor(sortedAsc.length / 2);
  if (sortedAsc.length % 2 === 0) {
    return Math.round((sortedAsc[mid - 1] + sortedAsc[mid]) / 2);
  }
  return sortedAsc[mid];
}

/**
 * Rule 8: Flags possible duplicates, unusually large transactions, and unexplained period changes
 * for owner review without asserting fraud.
 */
export function detectTransactionAnomalies(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod = '30d',
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): TransactionAnomaly[] {
  const cur = business.currency;
  const classified = classifyTransactions(transactions, business, receivables, payables);
  const validItems = classified.filter((c) => c.included);
  const anomalies: TransactionAnomaly[] = [];

  // 1. Possible duplicate transactions (same type, amountMinor, counterparty within <= 1 day)
  const groupedBySignature = new Map<string, Array<{ tx: Transaction; amountMinor: number }>>();
  for (const item of validItems) {
    const key = `${item.tx.type}::${item.amountMinor}::${item.tx.counterparty.trim().toLowerCase()}`;
    const list = groupedBySignature.get(key) || [];
    list.push({ tx: item.tx, amountMinor: item.amountMinor });
    groupedBySignature.set(key, list);
  }

  for (const [, group] of groupedBySignature.entries()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.tx.date.localeCompare(b.tx.date));
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const dayGap = Math.abs(diffDaysISO(prev.tx.date, curr.tx.date));
      if (dayGap <= 1) {
        anomalies.push({
          id: `anom-dup-${prev.tx.id}-${curr.tx.id}`,
          kind: 'possible_duplicate',
          severity: 'attention',
          title: `Possible duplicate ${curr.tx.type}: ${formatMinorCurrency(curr.amountMinor, cur)} to/from ${curr.tx.counterparty}`,
          detail: `Two matching entries recorded ${dayGap === 0 ? 'on the same day' : '1 day apart'} (${formatDisplayDate(prev.tx.date)} & ${formatDisplayDate(curr.tx.date)}). Verify whether both actually occurred.`,
          transactionIds: [prev.tx.id, curr.tx.id],
          amountMinor: curr.amountMinor,
          disclaimer: REVIEW_DISCLAIMER,
        });
      }
    }
  }

  // 2. Unusually large transactions (statistical outlier vs median for same type)
  for (const txType of ['expense', 'income'] as const) {
    const typeItems = validItems.filter((c) => c.tx.type === txType);
    if (typeItems.length < 5) continue;

    const sortedAmounts = typeItems.map((c) => c.amountMinor).sort((a, b) => a - b);
    const med = median(sortedAmounts);
    const mean = sortedAmounts.reduce((s, v) => s + v, 0) / sortedAmounts.length;
    const variance =
      sortedAmounts.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / sortedAmounts.length;
    const stdDev = Math.sqrt(variance);
    const threshold = Math.max(med * 2.8, Math.round(mean + 2 * stdDev));

    for (const item of typeItems) {
      if (item.amountMinor > threshold && med > 0) {
        const multiple = Math.round((item.amountMinor / med) * 10) / 10;
        anomalies.push({
          id: `anom-large-${item.tx.id}`,
          kind: 'unusually_large',
          severity: 'review',
          title: `Unusually large ${txType}: ${formatMinorCurrency(item.amountMinor, cur)} (${multiple}x typical median)`,
          detail: `${item.tx.counterparty} on ${formatDisplayDate(item.tx.date)} (${item.tx.category}) is ${multiple}x your typical ${txType} median of ${formatMinorCurrency(med, cur)}.`,
          transactionIds: [item.tx.id],
          amountMinor: item.amountMinor,
          disclaimer: REVIEW_DISCLAIMER,
        });
      }
    }
  }

  // 3. Unexplained period-over-period expense changes (>= 35% increase and >= 100,000 major units)
  const comparison = calculatePeriodComparison(
    transactions,
    receivables,
    payables,
    business,
    period,
    referenceToday
  );

  for (const change of comparison.categoryChanges) {
    if (
      change.type === 'expense' &&
      change.previousMinor > 0 &&
      change.deltaMinor >= 10_000_000 && // >= 100,000 NGN in minor units
      change.deltaPct !== null &&
      change.deltaPct >= 35
    ) {
      anomalies.push({
        id: `anom-change-${change.category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        kind: 'unexplained_change',
        severity: 'review',
        title: `${change.category} spending increased by ${change.deltaPct}% vs prior period`,
        detail: `Rose from ${formatMinorCurrency(change.previousMinor, cur)} (${comparison.previousPeriod.label}) to ${formatMinorCurrency(change.currentMinor, cur)} (${comparison.currentPeriod.label}). Review receipts or supplier price changes.`,
        transactionIds: [],
        amountMinor: change.deltaMinor,
        disclaimer: REVIEW_DISCLAIMER,
      });
    }
  }

  return anomalies;
}

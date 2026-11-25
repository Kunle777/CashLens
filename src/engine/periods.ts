import { isValidIsoDate } from './validation.ts';
import type {
  PeriodBounds,
  PreviousPeriodBounds,
  ReportingPeriod,
  Transaction,
} from '../types/finance.ts';

export const DEFAULT_REFERENCE_TODAY = '2026-11-24';

export function addDaysISO(isoDate: string, days: number): string {
  if (!isValidIsoDate(isoDate)) return DEFAULT_REFERENCE_TODAY;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function diffDaysISO(fromDate: string, toDate: string): number {
  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate)) return 0;
  const [y1, m1, d1] = fromDate.split('-').map(Number);
  const [y2, m2, d2] = toDate.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / (1000 * 60 * 60 * 24));
}

export function formatDisplayDate(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return isoDate || 'Invalid date';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-NG', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function getReferenceDate(
  transactions: Transaction[],
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): string {
  let maxDate = referenceToday;
  for (const tx of transactions) {
    if (tx.status === 'voided' || tx.status === 'deleted') continue;
    if (isValidIsoDate(tx.date) && tx.date > maxDate) {
      maxDate = tx.date;
    }
  }
  return maxDate;
}

export function getPeriodBounds(
  period: ReportingPeriod,
  transactions: Transaction[],
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): PeriodBounds {
  const refDate = getReferenceDate(transactions, referenceToday);
  const [refYear, refMonth] = refDate.split('-').map(Number);

  switch (period) {
    case '30d':
      return {
        period,
        label: 'Last 30 Days',
        startDate: addDaysISO(refDate, -29),
        endDate: refDate,
      };
    case 'this_month': {
      const monthStr = String(refMonth).padStart(2, '0');
      return {
        period,
        label: 'This Month',
        startDate: `${refYear}-${monthStr}-01`,
        endDate: refDate,
      };
    }
    case 'last_month': {
      const prevMonth = refMonth === 1 ? 12 : refMonth - 1;
      const prevYear = refMonth === 1 ? refYear - 1 : refYear;
      const prevMonthStr = String(prevMonth).padStart(2, '0');
      const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
      return {
        period,
        label: 'Last Month',
        startDate: `${prevYear}-${prevMonthStr}-01`,
        endDate: `${prevYear}-${prevMonthStr}-${String(lastDay).padStart(2, '0')}`,
      };
    }
    case '90d':
      return {
        period,
        label: 'Last 90 Days',
        startDate: addDaysISO(refDate, -89),
        endDate: refDate,
      };
    case 'ytd':
      return {
        period,
        label: `Year to Date (${refYear})`,
        startDate: `${refYear}-01-01`,
        endDate: refDate,
      };
    case 'all':
    default: {
      const validDates = transactions
        .filter((tx) => tx.status !== 'voided' && tx.status !== 'deleted' && isValidIsoDate(tx.date))
        .map((tx) => tx.date);
      const minDate =
        validDates.length > 0
          ? validDates.reduce((min, d) => (d < min ? d : min), validDates[0])
          : `${refYear}-01-01`;
      return {
        period: 'all',
        label: 'All Recorded Dates',
        startDate: minDate,
        endDate: refDate,
      };
    }
  }
}

/**
 * Computes the immediately preceding equivalent period for Rule 7 (Monthly / Period Comparisons).
 */
export function getPreviousEquivalentBounds(bounds: PeriodBounds): PreviousPeriodBounds {
  const [y, m] = bounds.startDate.split('-').map(Number);

  if (bounds.period === 'this_month' || bounds.period === 'last_month') {
    const prevMonth = m === 1 ? 12 : m - 1;
    const prevYear = m === 1 ? y - 1 : y;
    const prevMonthStr = String(prevMonth).padStart(2, '0');
    const lastDayPrevMonth = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();

    // If comparing partial current month (e.g. Nov 1-24), compare equivalent day span (Oct 1-24)
    const spanDays = diffDaysISO(bounds.startDate, bounds.endDate) + 1;
    const endDay =
      bounds.period === 'this_month' ? Math.min(spanDays, lastDayPrevMonth) : lastDayPrevMonth;

    return {
      label: bounds.period === 'this_month' ? 'Prior Month (Same Span)' : 'Prior Full Month',
      startDate: `${prevYear}-${prevMonthStr}-01`,
      endDate: `${prevYear}-${prevMonthStr}-${String(endDay).padStart(2, '0')}`,
    };
  }

  const spanDays = Math.max(1, diffDaysISO(bounds.startDate, bounds.endDate) + 1);
  const prevEnd = addDaysISO(bounds.startDate, -1);
  const prevStart = addDaysISO(prevEnd, -(spanDays - 1));
  return {
    label: `Previous ${spanDays}-Day Period`,
    startDate: prevStart,
    endDate: prevEnd,
  };
}

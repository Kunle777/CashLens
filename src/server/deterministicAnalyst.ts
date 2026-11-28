import type { AnalystStructuredAnswer } from '../types/finance.ts';
import { parseToMinorUnits } from '../engine/index.ts';

type Context = Record<string, unknown>;

function object(value: unknown): Context {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Context : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function figure(label: string, value: unknown, basis: string): { label: string; value: string; basis: string } | null {
  const formatted = text(value);
  return formatted === null ? null : { label, value: formatted, basis };
}

/** Builds a safe facts-only answer from the same server-calculated context used by AI. */
export function buildDeterministicAnalystAnswer(
  contextValue: Context,
  question: string,
): AnalystStructuredAnswer {
  const context = object(contextValue);
  const metrics = object(context.coreCashMetrics);
  const business = object(context.business);
  const comparison = object(context.periodOverPeriodComparison);
  const period = object(context.resolvedPeriod);
  const completeness = object(context.dataCompleteness);
  const categoryTotals = object(context.categoryTotals);
  const expenseCategories = Array.isArray(categoryTotals.expenseCategories) ? categoryTotals.expenseCategories.slice(0, 3) : [];
  const figures = [
    figure('Recorded invoice sales', metrics.recordedInvoiceSalesInPeriod, 'Issued receivable invoices in the selected period; excludes voided invoices.'),
    figure('Cash collected', metrics.totalIncomeReceivedInPeriod, 'Valid income transactions recorded in the selected period.'),
    figure('Cash expenses paid', metrics.totalExpensesPaidInPeriod, 'Valid expense transactions recorded in the selected period.'),
    figure('Net cash movement', metrics.netCashMovementInPeriod, 'Cash collected less cash expenses paid.'),
    figure('Closing cash', metrics.closingCashAtPeriodEnd, 'Opening cash plus net cash movement for the selected period.'),
    figure('Outstanding receivables', metrics.outstandingReceivablesTotal, 'Unpaid balance on open customer invoices.'),
    figure('Overdue receivables', metrics.overdueReceivablesTotal, 'Outstanding invoices with a valid due date before the reference date.'),
    figure('Outstanding payables', metrics.outstandingPayablesTotal, 'Unpaid balance on open supplier bills.'),
    figure('Recorded low-cash threshold', business.lowCashThreshold, 'Threshold configured in this business workspace.'),
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  const currentIncome = text(comparison.currentIncome);
  const previousIncome = text(comparison.previousIncome);
  const currentExpenses = text(comparison.currentExpenses);
  const previousExpenses = text(comparison.previousExpenses);
  const incomeDelta = text(comparison.incomeDelta);
  const expenseDelta = text(comparison.expenseDelta);
  const salesDelta = text(comparison.recordedInvoiceSalesDelta);
  const previousSales = text(comparison.recordedInvoiceSalesPrevious);
  const movement = text(metrics.netCashMovementInPeriod);
  const closing = text(metrics.closingCashAtPeriodEnd);
  const receivables = text(metrics.outstandingReceivablesTotal);
  const payables = text(metrics.outstandingPayablesTotal);
  const upcomingPayables = text(metrics.upcomingPayablesWithin30Days);
  const unknownDueDates = Number(metrics.receivablesWithUnknownDueDateCount || 0);
  const q = question.toLowerCase();

  const parts: string[] = [];
  if (metrics.periodHasTransactions === false) {
    parts.push(`No valid cash transactions were recorded for ${text(period.label) || 'the selected period'}. Zero cash movement here describes recorded ledger activity only; it does not prove that no unrecorded sales or expenses occurred.`);
  }
  if (q.includes('sales') || q.includes('collect') || q.includes('cash position') || q.includes('cash flow') || q.includes('reducing')) {
    if (currentIncome && currentExpenses && movement) {
      parts.push(`For ${text(period.label) || 'the selected period'}, CashLens recorded invoice sales of ${text(metrics.recordedInvoiceSalesInPeriod) || 'unavailable'} and collected ${currentIncome} in cash. Cash expenses paid were ${currentExpenses}, producing net cash movement of ${movement}.`);
      if (incomeDelta && expenseDelta && previousIncome && previousExpenses) {
        parts.push(`Compared with ${text(period.comparisonPeriodLabel) || 'the prior period'}, cash collections changed by ${incomeDelta} (${previousIncome} before) and cash expenses changed by ${expenseDelta} (${previousExpenses} before).`);
      }
      if (salesDelta && previousSales && salesDelta !== 'Unavailable') {
        const salesDirection = salesDelta.startsWith('+') ? 'increased by' : 'decreased by';
        parts.push(`Recorded invoice sales ${salesDirection} ${salesDelta.replace(/^[+-]/, '')} compared with ${previousSales} in ${text(period.comparisonPeriodLabel) || 'the prior period'}.`);
      }
      if (receivables) {
        parts.push(`Current outstanding customer receivables are ${receivables}, including ${text(metrics.overdueReceivablesTotal) || 'unavailable'} overdue by recorded due dates. Historical receivable balances are not available here to confirm whether the outstanding total increased or decreased.`);
      }
      if (upcomingPayables) {
        parts.push(`${upcomingPayables} across ${Number(metrics.upcomingPayablesWithin30DaysCount || 0)} recorded supplier bill(s) are due within 30 days. ${Number(metrics.payablesWithUnknownDueDateCount || 0)} open bill(s) have missing or invalid due dates and are excluded from that due-date window.`);
      }
    }
  }
  if ((q.includes('receivable') || q.includes('owe') || q.includes('customer') || q.includes('overdue')) && receivables) {
    parts.push(`Outstanding customer receivables are ${receivables}; overdue receivables are ${text(metrics.overdueReceivablesTotal) || 'unavailable'}.`);
    if (unknownDueDates > 0) parts.push(`${unknownDueDates} open invoice${unknownDueDates === 1 ? ' has' : 's have'} a missing or invalid due date, so overdue status cannot be determined for ${unknownDueDates === 1 ? 'it' : 'them'}.`);
  }
  if ((q.includes('payable') || q.includes('supplier') || q.includes('obligation') || q.includes('bill')) && payables) {
    parts.push(`Outstanding supplier payables are ${payables}. Only bills with recorded due dates can be classified by when they are due.`);
    if (upcomingPayables) parts.push(`${upcomingPayables} across ${Number(metrics.upcomingPayablesWithin30DaysCount || 0)} recorded bill(s) are due within 30 days; bills without valid due dates are not included in that window.`);
  }
  if ((q.includes('expense') || q.includes('spend') || q.includes('outflow') || q.includes('cash position') || q.includes('reducing')) && expenseCategories.length > 0) {
    const supportedCategories = expenseCategories.map((value) => object(value)).filter((item) => text(item.category) && text(item.totalFormatted));
    if (supportedCategories.length) {
      parts.push(`Largest recorded expense categories include ${supportedCategories.map((item) => `${text(item.category)} (${text(item.totalFormatted)})`).join(', ')}. These figures describe recorded outflows and do not establish why they occurred.`);
    }
  }
  if (q.includes('closing') || q.includes('balance') || q.includes('cash position')) {
    if (closing) parts.push(`The calculated closing cash position for this period is ${closing}.`);
  }
  const cashPositionMinor = parseToMinorUnits(text(metrics.currentOverallRecordedCashPosition) || '');
  const lowCashThresholdMinor = parseToMinorUnits(text(business.lowCashThreshold) || '');
  if (cashPositionMinor !== null && lowCashThresholdMinor !== null && cashPositionMinor < lowCashThresholdMinor) {
    parts.push(`The current recorded cash position is below the workspace low-cash threshold of ${text(business.lowCashThreshold)}. This is a threshold alert, not a forecast.`);
  }
  if (parts.length === 0) {
    parts.push(`I can provide verified figures for ${text(period.label) || 'the selected period'}: cash collected ${currentIncome || 'unavailable'}, cash expenses paid ${currentExpenses || 'unavailable'}, net cash movement ${movement || 'unavailable'}, and closing cash ${closing || 'unavailable'}.`);
  }
  if (unknownDueDates > 0 && !parts.some((part) => part.includes('due date'))) {
    parts.push(`${unknownDueDates} open receivable due date(s) are missing or invalid; overdue status cannot be confirmed for those invoices.`);
  }
  if (completeness.isComplete === false) {
    parts.push(`Data limitation: ${text(completeness.summary) || 'the available records may be incomplete'}.`);
  }

  return {
    directAnswer: parts[0].slice(0, 900),
    relevantFigures: figures.slice(0, 8),
    explanation: parts.slice(1).join(' ').slice(0, 1800) || 'These are verified ledger figures; they do not establish a cause beyond the recorded amounts.',
    evidenceTransactions: [],
    missingInfoOrAssumptions: [
      'System-generated financial summary based on authorized ledger records; no AI provider was required.',
      'Recorded invoice sales include issued receivable invoices with valid issue dates. Cash income without an invoice is not classified as sales.',
      Number(metrics.invoicesMissingIssueDateCount || 0) > 0 ? `${metrics.invoicesMissingIssueDateCount} invoice(s) lack a valid issue date, so period invoice sales cannot be fully determined.` : '',
      unknownDueDates > 0 ? `${unknownDueDates} open receivable due date(s) are missing or invalid.` : '',
      completeness.isComplete === false ? text(completeness.summary) || 'The ledger may be incomplete.' : '',
    ].filter(Boolean).join(' '),
    practicalNextConsideration: 'Use the figures as a summary of recorded activity; confirm missing or incomplete records before drawing further conclusions.',
  };
}

export function formatDeterministicAnalystAnswer(answer: AnalystStructuredAnswer): string {
  return [answer.directAnswer, answer.explanation].filter(Boolean).join('\n\n');
}

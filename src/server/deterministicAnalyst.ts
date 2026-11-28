import type { AnalystStructuredAnswer } from '../types/finance.ts';

type Context = Record<string, unknown>;

function object(value: unknown): Context {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Context : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function makeFigure(label: string, value: unknown, basis: string) {
  const formatted = text(value);
  return formatted ? { label, value: formatted, basis } : null;
}

function isFollowUpForPreviousTopic(question: string): boolean {
  return /\b(it|they|them|that|those|these|so|more|less|same|that one)\b/i.test(question) &&
    !/\b(?:sales|expenses?|collections?|receivables?|payables?|cash|invoice|bills?|suppliers?|customers?)\b/i.test(question);
}

export function isAmbiguousAnalystFollowUp(question: string): boolean {
  return isFollowUpForPreviousTopic(question);
}

/** Resolves a short follow-up from the previous user question without trusting prior answers as financial evidence. */
export function resolveAnalystQuestion(question: string, history?: Array<{ role: 'user' | 'model'; text: string }>): string {
  if (!isFollowUpForPreviousTopic(question) || !Array.isArray(history)) return question;
  const previousQuestion = [...history].reverse().find((turn) => turn?.role === 'user' && typeof turn.text === 'string' && turn.text.trim());
  if (!previousQuestion) return question;
  const prior = previousQuestion.text.toLowerCase();
  const topic = /expense|spend|cost/.test(prior) ? 'the recorded expenses'
    : /receivable|owe me|customer/.test(prior) ? 'customers with unpaid invoices'
    : /payable|bill|owe to/.test(prior) ? 'unpaid supplier bills'
    : /supplier|vendor/.test(prior) ? 'supplier payments'
    : /sales|invoice|collect|received/.test(prior) ? 'sales and cash collected'
    : /cash|balance|money left/.test(prior) ? 'the cash position' : '';
  return topic ? `${question.trim()} (follow-up about ${topic})` : question;
}

/** Builds a concise, facts-only response from the same server-calculated context used by AI. */
export function buildDeterministicAnalystAnswer(
  contextValue: Context,
  question: string,
): AnalystStructuredAnswer {
  const context = object(contextValue);
  const metrics = object(context.coreCashMetrics);
  const comparison = object(context.periodOverPeriodComparison);
  const period = object(context.resolvedPeriod);
  const completeness = object(context.dataCompleteness);
  const categories = object(context.categoryTotals);
  const q = question.toLowerCase();
  const periodLabel = text(period.label) || 'the selected period';
  const figures: NonNullable<ReturnType<typeof makeFigure>>[] = [];
  const parts: string[] = [];
  const details: string[] = [];

  const sales = text(metrics.recordedInvoiceSalesInPeriod);
  const collected = text(metrics.totalIncomeReceivedInPeriod);
  const spent = text(metrics.totalExpensesPaidInPeriod);
  const movement = text(metrics.netCashMovementInPeriod);
  const closing = text(metrics.closingCashAtPeriodEnd);
  const receivables = text(metrics.outstandingReceivablesTotal);
  const overdue = text(metrics.overdueReceivablesTotal);
  const payables = text(metrics.outstandingPayablesTotal);
  const periodName = text(period.comparisonPeriodLabel) || 'the previous period';

  const asksLargestExpenses = /\b(biggest|largest|top|main|major)\b.*\b(expenses?|spend|costs?)\b|\b(expenses?|spend|costs?)\b.*\b(biggest|largest|top|main|major)\b/i.test(question);
  const asksExpenses = /\b(expenses?|spend|spent|costs?|outflow)\b/i.test(q);
  const asksCollections = /\b(collect|received|money in|cash in)\b/i.test(q);
  const asksSpendingVsIncome = /\b(spend|spending|expenses?)\b.*\b(making|income|bringing in|collecting)\b|\b(making|income|bringing in|collecting)\b.*\b(spend|spending|expenses?)\b/i.test(q);
  const asksReceivables = /\b(who owes|owe me|customers? owe|receivable|overdue invoice|customer payment)\b/i.test(q);
  const asksSupplierPayments = /\b(which|who|top|largest|most)\b.*\b(supplier|vendor)\b.*\b(paid|received|money)\b|\b(supplier|vendor)\b.*\b(received|paid)\b.*\b(most|largest)\b/i.test(q);
  const asksPayables = /\b(bills?|payables?|supplier|owe to|prioriti[sz]e)\b/i.test(q);
  const asksCashPosition = /\b(cash position|cash flow|closing cash|cash left|balance)\b/i.test(q);
  const asksAffordability = /\b(can i afford|can we afford|afford to|enough cash|enough money)\b/i.test(q);
  const asksSales = /\b(sales|invoice)\b/i.test(q);
  const asksWhy = /\bwhy\b|\bso high\b|\bso much\b/i.test(q);
  const asksCompleteness = /\b(records?|ledger|transactions?)\b.*\b(complete|missing|entered|recorded)\b|\b(complete|missing)\b.*\b(records?|ledger|transactions?)\b/i.test(q);

  if (metrics.periodHasTransactions === false) {
    parts.push(`I found no valid cash transactions recorded for ${periodLabel}. That describes the records available to CashLens; it can't confirm whether anything is missing.`);
  }

  if (asksLargestExpenses || asksExpenses) {
    const expenseCategories = Array.isArray(categories.expenseCategories) ? categories.expenseCategories : [];
    const ranked = expenseCategories.map((value) => object(value))
      .filter((item) => text(item.category) && text(item.totalFormatted))
      .slice(0, 5);
    if (ranked.length > 0) {
      const list = ranked.map((item, index) => `${index + 1}. ${text(item.category)} — ${text(item.totalFormatted)}`).join('\n');
      parts.push(`Your biggest recorded expenses for ${periodLabel} were:\n${list}`);
      if (asksWhy) details.push('These records show where the money went, but they do not establish why the costs were high. A comparison of supplier prices, quantities or receipts would help explain the change.');
      else if (asksLargestExpenses) details.push('These totals show where recorded spending went, but do not establish why the costs occurred. Would you like to see which suppliers received the most money?');
    } else {
      parts.push(`I don't have categorized expense figures for ${periodLabel}, so I can't reliably rank your biggest expenses.`);
    }
    if (spent) figures.push(makeFigure('Total spent', spent, `Recorded expenses paid in ${periodLabel}`)!);
  }

  if (asksWhy && (q.includes('cash') || q.includes('reducing')) && !asksExpenses) {
    const expenseCategories = Array.isArray(categories.expenseCategories) ? categories.expenseCategories : [];
    const leading = expenseCategories.slice(0, 3).map((value) => object(value))
      .filter((item) => text(item.category) && text(item.totalFormatted));
    if (leading.length) {
      details.push(`The largest recorded spending areas were ${leading.map((item) => `${text(item.category)} (${text(item.totalFormatted)})`).join(', ')}. These records show where the money went, but do not establish why those costs occurred.`);
    }
  }

  if (asksCollections || asksSales || asksCashPosition || asksAffordability || asksSpendingVsIncome || /\b(making|increased|reducing|afford)\b/i.test(q)) {
    if (asksSales && sales && !sales.startsWith('Unavailable')) {
      parts.push(`Sales recorded through invoices for ${periodLabel} were ${sales}.`);
      if (text(comparison.recordedInvoiceSalesDelta) && text(comparison.recordedInvoiceSalesPrevious)) {
        const delta = text(comparison.recordedInvoiceSalesDelta)!;
        details.push(`Invoice sales ${delta.startsWith('+') ? 'increased' : delta.startsWith('-') ? 'decreased' : 'changed by'} ${delta.replace(/^[+-]/, '')} compared with ${text(comparison.recordedInvoiceSalesPrevious)} in ${periodName}.`);
      }
      figures.push(makeFigure('Invoice sales recorded', sales, 'Issued invoices with valid dates; this is not the same as cash collected.')!);
    }
    if (collected && (asksCollections || asksCashPosition || asksSales || asksWhy)) {
      parts.push(`You collected ${collected} in cash during ${periodLabel}.`);
      figures.push(makeFigure('Money received', collected, `Recorded cash collections in ${periodLabel}`)!);
    }
    if (spent && (asksCashPosition || asksWhy || asksCollections)) {
      parts.push(`You paid ${spent} in expenses${collected ? `, compared with ${collected} collected` : ''}.`);
      if (movement) parts.push(`That left cash movement of ${movement} for the period.`);
    }
    if (closing && asksCashPosition) {
      parts.push(`Your calculated closing cash for the period was ${closing}.`);
      figures.push(makeFigure('Money left at period end', closing, 'Opening cash plus recorded cash movement')!);
    }
    if (asksSpendingVsIncome && movement) {
      if (movement.startsWith('-')) parts.push(`On a cash basis, recorded expenses exceeded cash collected by ${movement.slice(1)}. This compares money received with bills already paid; it isn't a profit calculation.`);
      else if (/\+?[^\d]*0(?:\.00)?\b/.test(movement)) parts.push('Recorded cash collections and paid expenses were equal for the period. This is a cash comparison, not a profit calculation.');
      else parts.push(`On a cash basis, recorded collections exceeded paid expenses by ${movement.replace(/^\+/, '')}. This is a cash comparison, not a profit calculation.`);
      figures.push(makeFigure('Cash movement', movement, 'Cash collected less expenses paid; not profit')!);
    }
    if (asksAffordability) {
      const currentPosition = text(metrics.currentOverallRecordedCashPosition);
      const upcoming = text(metrics.upcomingPayablesWithin30Days);
      if (currentPosition) {
        parts.push(`I can't confirm whether an extra stock purchase is affordable without its price and payment date. Your recorded cash position is ${currentPosition}${upcoming ? `, and ${upcoming} in recorded bills are due within 30 days` : ''}.`);
        figures.push(makeFigure('Recorded cash position', currentPosition, 'Current recorded balance; not a forecast')!);
        if (upcoming) figures.push(makeFigure('Bills due in 30 days', upcoming, 'Recorded unpaid bills with valid due dates in the next 30 days')!);
        if (Number(metrics.payablesWithUnknownDueDateCount || 0) > 0) details.push(`${Number(metrics.payablesWithUnknownDueDateCount)} unpaid bill(s) have no valid due date, so not all payment timing is known.`);
      }
    }
    if (comparison.incomeDelta && asksWhy) {
      details.push(`Cash collections changed by ${text(comparison.incomeDelta)} compared with ${periodName}.`);
      if (comparison.expenseDelta) details.push(`Paid expenses changed by ${text(comparison.expenseDelta)} compared with ${periodName}.`);
    }
  }

  if (asksReceivables) {
    const openInvoices = Array.isArray(context.openCustomerReceivables) ? context.openCustomerReceivables : [];
    const topInvoices = openInvoices.map((value) => object(value)).filter((item) => text(item.customerName) && text(item.outstandingBalance)).slice(0, 5);
    if (topInvoices.length) {
      parts.push(`Customers with the largest recorded unpaid balances are:\n${topInvoices.map((item, index) => `${index + 1}. ${text(item.customerName)} — ${text(item.outstandingBalance)}${item.dueDateStatus === 'overdue' ? ' (overdue)' : item.dueDateStatus === 'unknown' ? ' (due date unknown)' : ''}`).join('\n')}`);
      figures.push(...topInvoices.slice(0, 3).map((item) => ({ label: text(item.customerName) || 'Customer', value: text(item.outstandingBalance) || '', basis: 'Unpaid balance on recorded customer invoices' })));
    } else if (receivables) {
      parts.push(`Customers still owe ${receivables} in total.`);
      figures.push(makeFigure('Customers still owe', receivables, 'Outstanding recorded invoice balances')!);
    }
    if (overdue) details.push(`${overdue} is overdue based on invoices with a valid due date.`);
    const unknownCount = Number(metrics.receivablesWithUnknownDueDateCount || 0);
    if (unknownCount > 0) details.push(`${unknownCount} unpaid invoice${unknownCount === 1 ? ' has' : 's have'} no valid due date, so its overdue status is unknown.`);
  }

  if (asksPayables && payables) {
    parts.push(`You have ${payables} in recorded unpaid supplier bills.`);
    figures.push(makeFigure('Bills still to pay', payables, 'Outstanding recorded supplier bills')!);
    const unknown = Number(metrics.payablesWithUnknownDueDateCount || 0);
    if (unknown > 0) details.push(`${unknown} unpaid bill${unknown === 1 ? ' has' : 's have'} no valid due date, so timing cannot be confirmed.`);
  }

  if (asksSupplierPayments) {
    const breakdown = object(context.expenseBreakdownAndEvidence);
    const suppliers = Array.isArray(breakdown.largestSupplierPayments) ? breakdown.largestSupplierPayments : [];
    const rankedSuppliers = suppliers.map((value) => object(value)).filter((item) => text(item.supplierName) && text(item.amount)).slice(0, 5);
    if (rankedSuppliers.length) {
      parts.push(`The suppliers with the largest recorded payments for ${periodLabel} were:\n${rankedSuppliers.map((item, index) => `${index + 1}. ${text(item.supplierName)} — ${text(item.amount)}`).join('\n')}`);
      figures.push(...rankedSuppliers.slice(0, 3).map((item) => ({ label: text(item.supplierName) || 'Supplier', value: text(item.amount) || '', basis: `Recorded supplier and stock payments in ${periodLabel}` })));
    } else {
      parts.push(`I don't have enough categorized payment records to identify supplier payments for ${periodLabel}.`);
    }
  }

  if (!parts.length) {
    if (asksWhy) {
      parts.push('I can show the recorded amounts, but the records available do not explain the reason for that change.');
      if (spent) details.push(`Cash expenses paid were ${spent}${collected ? ` and cash collected was ${collected}` : ''}${movement ? `; net cash movement was ${movement}` : ''}.`);
    } else {
      parts.push(`For ${periodLabel}, you collected ${collected || 'an unavailable amount'}, spent ${spent || 'an unavailable amount'} and had cash movement of ${movement || 'an unavailable amount'}.`);
      [makeFigure('Money received', collected, 'Recorded cash collections'), makeFigure('Money spent', spent, 'Recorded expenses paid'), makeFigure('Cash movement', movement, 'Collections less paid expenses')].filter(Boolean).forEach((item) => figures.push(item!));
    }
  }

  if (sales?.startsWith('Unavailable') && asksSales) details.push(`${Number(metrics.invoicesMissingIssueDateCount || 0)} invoice(s) lack a valid issue date, so sales for this period can't be confirmed.`);
  const trackedIssues = Array.isArray(completeness.issues) ? completeness.issues.map((issue) => text(issue)).filter(Boolean) : [];
  const qualityNotes = trackedIssues.length > 0
    ? `CashLens processed the records available, but cannot confirm that every business transaction or obligation has been entered. ${Number(completeness.issueCount || trackedIssues.length)} tracked record issue(s) need attention: ${trackedIssues.slice(0, 4).join(' ')}${Number(completeness.issueCount || 0) > trackedIssues.length ? ' Additional tracked issues are omitted here.' : ''}`
    : asksCompleteness
      ? 'CashLens processed the records available, but cannot confirm that every real business transaction or obligation has been entered. Compare these records with bank statements, receipts and invoices to check for anything missing.'
      : '';

  const dataLimit = qualityNotes.slice(0, 1000);
  const explanation = details.filter((item) => !item.startsWith('CashLens processed')).join(' ').slice(0, 1600);
  const uniqueFigures = figures.filter((item, index, all) => item && all.findIndex((other) => other.label === item.label && other.value === item.value) === index).slice(0, 5);

  return {
    directAnswer: parts[0].slice(0, 900),
    relevantFigures: uniqueFigures,
    explanation: [parts.slice(1).join('\n'), explanation].filter(Boolean).join('\n\n').slice(0, 1800),
    evidenceTransactions: [],
    missingInfoOrAssumptions: dataLimit,
    practicalNextConsideration: asksLargestExpenses && !asksWhy ? 'Would you like to compare these with the previous period?' : '',
  };
}

export function formatDeterministicAnalystAnswer(answer: AnalystStructuredAnswer): string {
  return [answer.directAnswer, answer.explanation].filter(Boolean).join('\n\n');
}

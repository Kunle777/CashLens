import type { AnalystStructuredAnswer } from '../types/finance.ts';
import { parseToMinorUnits } from '../engine/index.ts';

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

export type AnalystConversationIntent =
  | 'cash_position' | 'cash_flow' | 'sales_and_collections' | 'expenses' | 'receivables'
  | 'payables' | 'data_completeness' | 'comparison' | 'recommendations' | 'explanation'
  | 'conversational_acknowledgement' | 'clarification' | 'general';

const ACTIVE_TOPIC_INTENTS = new Set<AnalystConversationIntent>([
  'cash_position', 'cash_flow', 'sales_and_collections', 'expenses', 'receivables', 'payables', 'data_completeness', 'comparison',
]);

export function classifyAnalystIntent(question: string): AnalystConversationIntent {
  const q = question.trim().toLowerCase();
  if (/^(?:okay|ok|thanks|thank you|thanks a lot|okay,? thank you|got it,? thanks)[.! ]*$/i.test(q)) return 'conversational_acknowledgement';
  if (/^(?:(?:so|and|please)\s+)?explain(?:\s+please)?[?.!]*$|^(?:can you|could you)\s+explain[?.!]*$/i.test(q)) return 'explanation';
  if (/\b(i don't understand|i do not understand|don't understand|explain (?:again|that|my|our|the|this|these|those)|simpler|in simple terms|what do you mean)\b/i.test(q)) return 'explanation';
  if (/\bwhat should i (?:do|check|prioritise|prioritize|try|improve|focus on|work on)(?: first)?\b|\b(how can i|how do i|what can i do|ways to|help me)\b.*\b(improve|fix|address|increase|reduce|manage|better)\b|\b(improve|fix|address)\b.*\b(this|that|it|cash|spending|collections?)\b/i.test(q)) return 'recommendations';
  if (/\bcompar\w+|\bvs\.?\b|\bversus\b|\bdifference between\b|\btrends?\b|\bover time\b/i.test(q)) return 'comparison';
  if (/\b(records?|ledger|transactions?)\b.*\b(complete|missing|entered|recorded)\b|\b(complete|missing)\b.*\b(records?|ledger|transactions?)\b/i.test(q)) return 'data_completeness';
  if (/\b(who owe[sd]?|owe me|owed to me|customers? (?:owe|owing)|receivables?|overdue invoice|customer payment)\b/i.test(q)) return 'receivables';
  if (/\b(bills?|payables?|suppliers?|owe|owed|owing|prioriti[sz]e)\b/i.test(q)) return 'payables';
  if (/\b(cash flow|cash is (?:going|running) down|cash (?:position|balance|flow)? ?(?:is )?(?:reducing|falling|declining|going down)|more cash (?:goes|is going) out|spending more than|money out.*money in)\b/i.test(q)) return 'cash_flow';
  if (/\b(cash position|closing cash|cash balance|cash left|recorded cash)\b/i.test(q)) return 'cash_position';
  if (/\b(sales|invoice|collect|collections?|received|money in|cash in)\b/i.test(q)) return 'sales_and_collections';
  if (/\b(expenses?|spend|spent|costs?|outflow|stock purchase)\b/i.test(q)) return 'expenses';
  if (/\b(check it|check that|look at it|what about it|that one|this one|it|that|this)\b/i.test(q)) return 'clarification';
  return 'general';
}

function topicLabel(intent: AnalystConversationIntent): string {
  switch (intent) {
    case 'cash_position': return 'the recorded cash position';
    case 'cash_flow': return 'cash flow and the change in recorded cash';
    case 'sales_and_collections': return 'invoice sales and cash collections';
    case 'expenses': return 'recorded expenses and spending';
    case 'receivables': return 'customers with unpaid invoices';
    case 'payables': return 'unpaid supplier bills and due dates';
    case 'data_completeness': return 'record completeness and data quality';
    case 'comparison': return 'period comparisons';
    default: return '';
  }
}

export function getActiveAnalystTopic(history?: Array<{ role: 'user' | 'model'; text: string }>): AnalystConversationIntent | null {
  if (!Array.isArray(history)) return null;
  for (const turn of [...history].reverse()) {
    if (turn?.role !== 'user' || typeof turn.text !== 'string') continue;
    const intent = classifyAnalystIntent(turn.text);
    if (ACTIVE_TOPIC_INTENTS.has(intent)) return intent;
  }
  return null;
}

/** Short follow-up fragments that only make sense against a prior topic. */
export function isFollowUpFragment(question: string): boolean {
  const q = question.trim();
  return /\blike what\b/i.test(q)
    || /^\s*why\??\s*$/i.test(q)
    || /\btell me more\b/i.test(q)
    || /\bgive (?:me )?(?:more|examples?|an example)\b/i.test(q)
    || /\belaborate\b/i.test(q);
}

export function isAmbiguousAnalystFollowUp(
  question: string,
  history?: Array<{ role: 'user' | 'model'; text: string }>
): boolean {
  const intent = classifyAnalystIntent(question);
  if (intent === 'clarification' || intent === 'explanation' ||
    (intent === 'recommendations' && /\b(this|that|it)\b/i.test(question))) return true;
  return isFollowUpFragment(question) && intent === 'general' && !getActiveAnalystTopic(history);
}

/** Carries only classified topic context forward; prior assistant financial claims are not treated as evidence. */
export function resolveAnalystQuestion(question: string, history?: Array<{ role: 'user' | 'model'; text: string }>): string {
  const intent = classifyAnalystIntent(question);
  const activeTopic = getActiveAnalystTopic(history);
  const label = activeTopic ? topicLabel(activeTopic) : '';
  if (intent === 'conversational_acknowledgement') return question.trim();
  if (!label) return question.trim();
  if (/\bwhy\b|\bhow come\b|\bso high\b|\bso much\b/i.test(question)) {
    return `${question.trim()} (follow-up about ${label})`;
  }
  if (intent === 'recommendations') return `Give practical, evidence-based ways to improve ${label}. User follow-up: ${question.trim()}`;
  if (intent === 'explanation') return `Explain ${label} again in simpler everyday language using the current authorized financial context. User follow-up: ${question.trim()}`;
  if (intent === 'clarification') return `Check ${label} using the current authorized business ledger and selected reporting period. User follow-up: ${question.trim()}`;
  if (isFollowUpFragment(question) && intent === 'general') return `The user asks a follow-up ("${question.trim()}") about ${label}. Explain the leading items or figures for ${label} using only the current authorized financial context, with exact figures and reporting periods.`;
  return question.trim();
}

/** Counts distinct financial domains named in a question for multi-factor fallback coverage. */
function countFinancialDomains(q: string): number {
  return [
    /cash|cash flow|cash position|collections?|money received/i,
    /receivables?|customers? owe/i,
    /payables?|suppliers?|vendors?|bills?|obligations/i,
    /expenses?|spending|stock purchases?/i,
    /sales|invoices?/i,
  ].filter((pattern) => pattern.test(q)).length;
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
  const referenceToday = text(context.referenceToday);
  const figures: NonNullable<ReturnType<typeof makeFigure>>[] = [];
  const parts: string[] = [];
  const details: string[] = [];
  let practicalNextConsideration = '';

  const sales = text(metrics.recordedInvoiceSalesInPeriod);
  const collected = text(metrics.totalIncomeReceivedInPeriod);
  const spent = text(metrics.totalExpensesPaidInPeriod);
  const movement = text(metrics.netCashMovementInPeriod);
  const closing = text(metrics.closingCashAtPeriodEnd);
  const receivables = text(metrics.outstandingReceivablesTotal);
  const overdue = text(metrics.overdueReceivablesTotal);
  const payables = text(metrics.outstandingPayablesTotal);
  const periodName = text(period.comparisonPeriodLabel) || 'the previous period';

  // Topic authority is the shared classifier for receivables/payables branch
  // routing (intent-first below). The sales, collections, and expenses
  // line-triggers stay local on purpose: they fire on cross-topic mentions for
  // enrichment and preserve sales-vs-collections emphasis, so unifying them to
  // one intent would invert answer leads.
  const questionIntent = classifyAnalystIntent(question);

  const asksLargestExpenses = /\b(biggest|largest|top|main|major|leading)\b.*\b(expenses?|spend|costs?)\b|\b(expenses?|spend|costs?)\b.*\b(biggest|largest|top|main|major|leading)\b/i.test(question);
  const asksComparison = questionIntent === 'comparison' ||
    /\bcompar\w+|\bvs\.?\b|\bversus\b|\btrend/i.test(q);
  const asksCashMovement = /\bcash movement\b|\bcash flow\b/i.test(q);
  const asksInteraction = countFinancialDomains(q) >= 3;
  const asksExpenses = /\b(expenses?|spend|spent|costs?|outflow)\b/i.test(q);
  const asksCollections = /\b(collect\w*|received|money in|cash in)\b/i.test(q);
  const asksSpendingVsIncome = /\b(spend|spending|expenses?)\b.*\b(making|income|bringing in|collecting)\b|\b(making|income|bringing in|collecting)\b.*\b(spend|spending|expenses?)\b/i.test(q);
  const asksReceivables = questionIntent === 'receivables' ||
    /\b(who owe[sd]?|owe me|owed to me|customers? (?:owe|owing)|receivables?|overdue invoice|customer payment)\b/i.test(q);
  const asksSupplierPayments = /\b(which|who|top|largest|most)\b.*\b(supplier|vendor)\b.*\b(paid|received|money)\b|\b(supplier|vendor)\b.*\b(received|paid)\b.*\b(most|largest)\b/i.test(q);
  const asksPayables = questionIntent === 'payables' ||
    /\b(bills?|payables?|suppliers?|prioriti[sz]e)\b/i.test(q) ||
    (/\b(owe|owed|owing)\b/i.test(q) && !/\b(owe me|owed to me|customers? (?:owe|owing)|who owe[sd]?)\b/i.test(q));
  const asksCashPosition = /\b(cash position|cash flow|closing cash|cash left|balance)\b/i.test(q);
  const asksAffordability = /\b(can i afford|can we afford|afford to|enough cash|enough money)\b/i.test(q);
  const asksSales = /\b(sales|invoice)\b/i.test(q);
  const asksWhy = /\bwhy\b|\bso high\b|\bso much\b/i.test(q);
  const asksSimpler = questionIntent === 'explanation';
  const asksRecommendations = questionIntent === 'recommendations';
  const asksCompleteness = /\b(records?|ledger|transactions?)\b.*\b(complete|missing|entered|recorded)\b|\b(complete|missing)\b.*\b(records?|ledger|transactions?)\b/i.test(q);

  if (metrics.periodHasTransactions === false) {
    parts.push(`I found no valid cash transactions recorded for ${periodLabel}. That describes the records available to CashLens; it can't confirm whether anything is missing.`);
  }

  if ((asksComparison || asksInteraction) && !asksRecommendations) {
    const prevIncome = text(comparison.previousIncome);
    const prevSpent = text(comparison.previousExpenses);
    const incomeDelta = text(comparison.incomeDelta);
    const expenseDelta = text(comparison.expenseDelta);
    const gauge: string[] = [];
    if (collected && prevIncome) gauge.push(`collected ${collected} vs ${prevIncome}`);
    if (spent && prevSpent) gauge.push(`spent ${spent} vs ${prevSpent}`);
    if (gauge.length > 0) {
      parts.push(`Comparing ${periodLabel} with ${periodName}: you ${gauge.join(' and ')}.`);
    } else if (collected || spent) {
      parts.push(`For ${periodLabel}, recorded collections were ${collected || 'unavailable'} and paid expenses were ${spent || 'unavailable'}; previous-period figures are unavailable for comparison.`);
    }
    const describeDelta = (delta: string | null, noun: string) => {
      if (!delta) return;
      details.push(`Cash ${noun} ${delta.startsWith('+') ? 'increased' : delta.startsWith('-') ? 'decreased' : 'changed'} by ${delta.replace(/^[+-]/, '')} compared with ${periodName}.`);
    };
    if (prevIncome) describeDelta(incomeDelta, 'collections');
    if (prevSpent) describeDelta(expenseDelta, 'paid expenses');
    const salesDelta = text(comparison.recordedInvoiceSalesDelta);
    if (sales && !sales.startsWith('Unavailable') && salesDelta) {
      details.push(`Invoice sales changed by ${salesDelta.replace(/^[+-]/, '')} compared with ${periodName}.`);
    }
    if (receivables || payables) {
      const overdueNote = overdue ? ` (${overdue} overdue)` : '';
      details.push(`Outstanding customer invoices total ${receivables || 'an unavailable amount'}${overdueNote}; unpaid supplier bills total ${payables || 'an unavailable amount'}. These are point-in-time balances, not period totals.`);
      details.push('We can see what customers currently owe and what the business currently owes suppliers, but there is no previous-period snapshot available to confirm whether either balance increased or decreased.');
    }
    if (collected && spent && movement && receivables && payables) {
      details.push(`With ${collected} collected and ${spent} paid, recorded cash moved by ${movement}; ${receivables} remains in unpaid customer invoices while ${payables} is owed to suppliers.`);
    }
    if (collected) figures.push(makeFigure('Money received', collected, `Recorded cash collections in ${periodLabel}`)!);
    if (spent) figures.push(makeFigure('Money spent', spent, `Recorded expenses paid in ${periodLabel}`)!);
    if (movement) figures.push(makeFigure('Cash movement', movement, 'Collections less paid expenses; not profit')!);
    const pointInTimeBasis = referenceToday ? `Point-in-time balance as of ${referenceToday}` : 'Point-in-time balance; not a period total';
    if (receivables) figures.push(makeFigure('Customers still owe', receivables, pointInTimeBasis)!);
    if (payables) figures.push(makeFigure('Bills still to pay', payables, pointInTimeBasis)!);
  }

  if (asksCashMovement && !asksComparison && !asksInteraction && !asksRecommendations) {
    if (collected && spent && movement) {
      parts.push(`You collected ${collected} and paid ${spent} in expenses during ${periodLabel}, leaving net cash movement of ${movement}.`);
    } else {
      const known: string[] = [];
      if (collected) known.push(`collected ${collected}`);
      if (spent) known.push(`paid ${spent} in expenses`);
      if (movement) known.push(`net cash movement of ${movement}`);
      parts.push(known.length > 0
        ? `For ${periodLabel}, the records show you ${known.join(', ')}. Some movement figures are unavailable, so the full picture cannot be confirmed.`
        : `Cash movement figures are unavailable for ${periodLabel}, so the change in recorded cash cannot be confirmed.`);
    }
    if (closing) parts.push(`Your calculated closing cash for the period was ${closing}.`);
    const movementCategories = (Array.isArray(categories.expenseCategories) ? categories.expenseCategories : [])
      .map((value) => object(value))
      .filter((item) => text(item.category) && text(item.totalFormatted))
      .slice(0, 3);
    if (movementCategories.length > 0) {
      details.push(`The largest recorded spending areas were ${movementCategories.map((item) => `${text(item.category)} (${text(item.totalFormatted)})`).join(', ')}. These records show where the money went; they do not establish why those costs occurred.`);
    }
    if (sales && !sales.startsWith('Unavailable') && collected) {
      details.push(`Sales recorded through invoices were ${sales}; this counts issued invoices, while ${collected} counts money actually received. The two are not the same.`);
    }
    details.push(`These figures establish how recorded cash changed during ${periodLabel}. They do not establish profit, since unpaid customer invoices and supplier bills sit outside cash movement.`);
    if (collected) figures.push(makeFigure('Money received', collected, `Recorded cash collections in ${periodLabel}`)!);
    if (spent) figures.push(makeFigure('Money spent', spent, `Recorded expenses paid in ${periodLabel}`)!);
    if (movement) figures.push(makeFigure('Cash movement', movement, 'Collections less paid expenses; not profit')!);
  }

  if ((asksLargestExpenses || asksExpenses) && !asksRecommendations) {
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

  if (!asksRecommendations && (asksCollections || asksSales || asksCashPosition || asksAffordability || asksSpendingVsIncome || /\b(making|increased|reducing|afford)\b/i.test(q))) {
    if (asksSales && sales && !sales.startsWith('Unavailable')) {
      parts.push(`Sales recorded through invoices for ${periodLabel} were ${sales}.`);
      if (text(comparison.recordedInvoiceSalesDelta) && text(comparison.recordedInvoiceSalesPrevious)) {
        const delta = text(comparison.recordedInvoiceSalesDelta)!;
        const priorSales = text(comparison.recordedInvoiceSalesPrevious)!;
        const priorSalesMinor = parseToMinorUnits(priorSales);
        details.push(priorSalesMinor === 0
          ? `No invoice sales were recorded for ${periodName}; that does not prove no sales occurred outside the records.`
          : `Invoice sales ${delta.startsWith('+') ? 'increased' : delta.startsWith('-') ? 'decreased' : 'changed by'} ${delta.replace(/^[+-]/, '')} compared with ${priorSales} in ${periodName}.`);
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

  if (asksRecommendations) {
    const recommendations: string[] = [];
    const overdueInvoices = Array.isArray(context.openCustomerReceivables)
      ? context.openCustomerReceivables.map((value) => object(value)).filter((item) => item.dueDateStatus === 'overdue')
      : [];
    const topOverdue = overdueInvoices.find((item) => text(item.customerName) && text(item.outstandingBalance));
    const topOverdueName = topOverdue ? text(topOverdue.customerName) : null;
    const topOverdueBalance = topOverdue ? text(topOverdue.outstandingBalance) : null;
    const topOverdueDueDate = topOverdue ? text(topOverdue.dueDate) : null;
    if (topOverdueName && topOverdueBalance) {
      const dueNote = topOverdueDueDate && /^\d{4}-\d{2}-\d{2}$/.test(topOverdueDueDate)
        ? ` (due ${topOverdueDueDate})`
        : ' (due date not recorded)';
      recommendations.push(`Consider following up ${topOverdueName} on the recorded overdue balance of ${topOverdueBalance}${dueNote}; this is the largest recorded overdue invoice.`);
    } else if (overdueInvoices.length && overdue) {
      recommendations.push(`Consider following up the recorded overdue invoices totalling ${overdue}.`);
    }
    const leadingExpense = Array.isArray(categories.expenseCategories) ? object(categories.expenseCategories[0]) : {};
    if (text(leadingExpense.category) && text(leadingExpense.totalFormatted)) {
      recommendations.push(`Consider reviewing the timing and stock coverage for ${text(leadingExpense.category)} (${text(leadingExpense.totalFormatted)}); this is the largest recorded spending category, not proof that the cost is excessive.`);
    }
    const dueSoon = text(metrics.upcomingPayablesWithin30Days);
    if (dueSoon) recommendations.push(`Consider comparing ${dueSoon} in recorded bills due within 30 days against the customer payments you expect; the ledger does not forecast whether those payments will arrive.`);
    if (!recommendations.length) {
      recommendations.push('I do not have enough current records to suggest a specific action. Share the expected payment dates or purchase amount and I can compare them with recorded cash and bills.');
    }
    practicalNextConsideration = recommendations[0];
    const recommendationTopic = /cash|money|position/i.test(question) ? topicLabel('cash_flow')
      : /expense|spend|stock/i.test(question) ? topicLabel('expenses')
        : /receivable|owe me|customer/i.test(question) ? topicLabel('receivables')
          : /payable|bill|supplier/i.test(question) ? topicLabel('payables') : '';
    parts.push(`Here are suggested checks${recommendationTopic ? ` for ${recommendationTopic}` : ''}:\n${recommendations.map((item, index) => `${index + 1}. ${item}`).join('\n')}`);
  }

  if (asksSimpler && !asksCashPosition && !q.includes('cash flow')) {
    const simpleCollected = collected;
    const simpleSpent = spent;
    if (simpleCollected && simpleSpent && movement) {
      parts.push(`In simple terms, ${simpleCollected} came in as cash and ${simpleSpent} went out to pay expenses. So the recorded cash balance changed by ${movement}. Invoice sales and unpaid invoices are not the same as cash already received.`);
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

  const anomalyItems = Array.isArray(context.anomaliesRequiringReview) ? context.anomaliesRequiringReview : [];
  const anomalyOmitted = Number(context.anomaliesOmittedCount || 0);
  const anomalyTotal = anomalyItems.length + anomalyOmitted;
  const anomalyNote = anomalyTotal > 0
    ? `CashLens flagged ${anomalyTotal} item${anomalyTotal === 1 ? '' : 's'} for review${text(object(anomalyItems[0]).title) ? ` (for example: ${text(object(anomalyItems[0]).title)})` : ''}. Flags highlight unusual records to check; they are not findings of fraud or error.`
    : '';

  const dataLimit = [qualityNotes, anomalyNote].filter(Boolean).join(' ').slice(0, 1000);
  const explanation = details.filter((item) => !item.startsWith('CashLens processed')).join(' ').slice(0, 1600);
  const uniqueFigures = figures.filter((item, index, all) => item && all.findIndex((other) => other.label === item.label && other.value === item.value) === index).slice(0, 5);

  return {
    directAnswer: parts[0].slice(0, 900),
    relevantFigures: uniqueFigures,
    explanation: [parts.slice(1).join('\n'), explanation].filter(Boolean).join('\n\n').slice(0, 1800),
    evidenceTransactions: [],
    missingInfoOrAssumptions: dataLimit,
    practicalNextConsideration: practicalNextConsideration || (asksLargestExpenses && !asksWhy ? 'Would you like to compare these with the previous period?' : ''),
  };
}

/**
 * Notice prefixed to every system-generated summary served in place of an AI
 * answer, so a deterministic response can never read as Gemini-generated.
 */
export const AI_ANALYST_UNAVAILABLE_NOTICE =
  'AI analysis is temporarily unavailable right now, so here is a system-generated summary from your recorded figures:';

/** Renders the deterministic ledger summary with the AI-unavailable notice. */
export function formatUnavailableAnalystAnswer(answer: AnalystStructuredAnswer): string {
  return [AI_ANALYST_UNAVAILABLE_NOTICE, formatDeterministicAnalystAnswer(answer)].filter(Boolean).join('\n\n');
}

export function formatDeterministicAnalystAnswer(answer: AnalystStructuredAnswer): string {
  return [answer.directAnswer, answer.explanation].filter(Boolean).join('\n\n');
}

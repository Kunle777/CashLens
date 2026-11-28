import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_BUSINESS_ID, DEMO_TRANSACTIONS, REFERENCE_TODAY } from '../../data/demoBusiness';
import {
  buildQuestionFinancialContext,
  resolveQuestionIntentAndPeriod,
  retrieveScopedBusinessLedger,
} from '../financialContextService';
import { buildDeterministicAnalystAnswer, classifyAnalystIntent, getActiveAnalystTopic, isAmbiguousAnalystFollowUp, resolveAnalystQuestion } from '../deterministicAnalyst';

test('resolveQuestionIntentAndPeriod detects explicit month, last month, this week, 90d, ytd, and fallback', () => {
  const oct = resolveQuestionIntentAndPeriod(
    'Which expenses increased in October?',
    '30d',
    DEMO_TRANSACTIONS,
    '2026-11-24'
  );
  assert.equal(oct.periodWindow.startDate, '2026-10-01');
  assert.equal(oct.periodWindow.endDate, '2026-10-31');
  assert.equal(oct.periodWindow.previousStartDate, '2026-09-01');
  assert.equal(oct.periodWindow.inferredFromQuestion, true);
  assert.equal(oct.focus.expenses, true);

  const lastMonth = resolveQuestionIntentAndPeriod(
    'Compare income from last month',
    '30d',
    DEMO_TRANSACTIONS,
    '2026-11-24'
  );
  assert.equal(lastMonth.periodWindow.standardPeriod, 'last_month');
  assert.equal(lastMonth.periodWindow.startDate, '2026-10-01');
  assert.equal(lastMonth.periodWindow.endDate, '2026-10-31');

  const thisWeek = resolveQuestionIntentAndPeriod(
    'What should I pay attention to this week?',
    '30d',
    DEMO_TRANSACTIONS,
    '2026-11-24'
  );
  assert.equal(thisWeek.periodWindow.startDate, '2026-11-18');
  assert.equal(thisWeek.periodWindow.endDate, '2026-11-24');
  assert.equal(thisWeek.focus.anomaliesAndAttention, true);

  const quarter = resolveQuestionIntentAndPeriod(
    'How did cash flow perform over the last 90 days?',
    'this_month',
    DEMO_TRANSACTIONS,
    '2026-11-24'
  );
  assert.equal(quarter.periodWindow.standardPeriod, '90d');

  const ytd = resolveQuestionIntentAndPeriod(
    'What is our year to date cash movement?',
    '30d',
    DEMO_TRANSACTIONS,
    '2026-11-24'
  );
  assert.equal(ytd.periodWindow.standardPeriod, 'ytd');

  const fallback = resolveQuestionIntentAndPeriod(
    'Who owes my business money?',
    'this_month',
    DEMO_TRANSACTIONS,
    '2026-11-24'
  );
  assert.equal(fallback.periodWindow.standardPeriod, 'this_month');
  assert.equal(fallback.periodWindow.inferredFromQuestion, false);
});

test('buildQuestionFinancialContext restricts context strictly to relevant slices', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  assert.equal(ledger.dataSource, 'server_demo_repository');

  // Receivables-only question should not attach unrelated expense transaction lists or forecasts
  const receivablesCtx = buildQuestionFinancialContext({
    ledger,
    question: 'Who owes my business money?',
    selectedPeriod: '30d',
    referenceToday: '2026-11-24',
  });
  assert.equal(receivablesCtx.insufficientData, false);
  assert.ok('openCustomerReceivables' in receivablesCtx.scopedContext);
  assert.ok(!('expenseBreakdownAndEvidence' in receivablesCtx.scopedContext));
  assert.ok(!('illustrativeCashProjection' in receivablesCtx.scopedContext));

  // Cash reduction vs sales question must include period comparison, expenses/supplier outflows, receivables, and payables
  const cashDriverCtx = buildQuestionFinancialContext({
    ledger,
    question: 'Why is my cash position reducing even though sales increased?',
    selectedPeriod: 'this_month',
    referenceToday: '2026-11-24',
  });
  assert.ok('periodOverPeriodComparison' in cashDriverCtx.scopedContext);
  assert.ok('expenseBreakdownAndEvidence' in cashDriverCtx.scopedContext);
  assert.ok('openCustomerReceivables' in cashDriverCtx.scopedContext);
  assert.ok('openSupplierPayables' in cashDriverCtx.scopedContext);
});

test('Analyst context separates issued invoice sales from collections and marks unknown receivable due dates', async () => {
  const businessId = 'local-preview-analyst-quality';
  const ledger = await retrieveScopedBusinessLedger({
    businessId,
    workspacePayload: {
      business: { id: businessId, name: 'Example', currency: 'NGN', openingCashBalance: 1000, isDemo: false },
      transactions: [
        { id: 'cash-sale', businessId, date: '2026-11-10', amount: 250, type: 'income', category: 'Sales', status: 'valid', source: 'manual', paymentMethod: 'Cash' },
        { id: 'invoice-settlement', businessId, date: '2026-11-15', amount: 200, type: 'income', category: 'Sales', status: 'valid', source: 'manual', paymentMethod: 'Bank Transfer', linkedInvoiceId: 'invoice-current' },
        { id: 'transfer', businessId, date: '2026-11-11', amount: 500, type: 'income', category: 'Internal Transfer', status: 'valid', source: 'manual', paymentMethod: 'Bank Transfer', isInternalTransfer: true },
        { id: 'voided', businessId, date: '2026-11-12', amount: 900, type: 'income', category: 'Sales', status: 'voided', source: 'manual', paymentMethod: 'Cash' },
      ],
      receivables: [
        { id: 'invoice-current', businessId, customerName: 'Buyer', invoiceReference: 'INV-1', amount: 1200, amountPaid: 200, issueDate: '2026-11-09', dueDate: '2026-11-20', status: 'partial' },
        { id: 'invoice-unknown', businessId, customerName: 'Buyer 2', invoiceReference: 'INV-2', amount: 800, amountPaid: 0, issueDate: '2026-11-10', dueDate: 'invalid', status: 'open' },
        { id: 'invoice-today', businessId, customerName: 'Buyer 3', invoiceReference: 'INV-3', amount: 100, amountPaid: 0, issueDate: '2026-11-13', dueDate: '2026-11-28', status: 'open' },
        { id: 'invoice-future', businessId, customerName: 'Buyer 4', invoiceReference: 'INV-4', amount: 50, amountPaid: 0, issueDate: '2026-11-14', dueDate: '2026-12-01', status: 'open' },
      ],
    },
  });
  const result = buildQuestionFinancialContext({
    ledger,
    question: 'Compare sales and cash collected, and show overdue receivables',
    selectedPeriod: 'this_month',
    referenceToday: '2026-11-28',
  });
  const metrics = result.scopedContext.coreCashMetrics as Record<string, unknown>;
  assert.equal(metrics.recordedInvoiceSalesInPeriod, '₦2,150');
  assert.equal(metrics.totalIncomeReceivedInPeriod, '₦450');
  assert.equal(metrics.receivablesWithUnknownDueDateCount, 1);
  const receivables = result.scopedContext.openCustomerReceivables as Array<Record<string, unknown>>;
  assert.equal(receivables.find((item) => item.invoiceReference === 'INV-1')?.dueDateStatus, 'overdue');
  assert.equal(receivables.find((item) => item.invoiceReference === 'INV-2')?.dueDateStatus, 'unknown');
  assert.equal(receivables.find((item) => item.invoiceReference === 'INV-3')?.dueDateStatus, 'due_today');
  assert.equal(receivables.find((item) => item.invoiceReference === 'INV-4')?.dueDateStatus, 'not_yet_due');
});

test('deterministic Analyst explains cash movement in plain language using verified metrics', () => {
  const answer = buildDeterministicAnalystAnswer({
    resolvedPeriod: { label: 'November', comparisonPeriodLabel: 'October' },
    coreCashMetrics: {
      recordedInvoiceSalesInPeriod: '\u20a61,000', totalIncomeReceivedInPeriod: '\u20a6600',
      totalExpensesPaidInPeriod: '\u20a6900', netCashMovementInPeriod: '-\u20a6300',
      closingCashAtPeriodEnd: '\u20a6700', outstandingReceivablesTotal: '\u20a6800',
      overdueReceivablesTotal: '\u20a6400', outstandingPayablesTotal: '\u20a6200',
      upcomingPayablesWithin30Days: '\u20a6100', upcomingPayablesWithin30DaysCount: 1,
      receivablesWithUnknownDueDateCount: 1,
      payablesWithUnknownDueDateCount: 1,
    },
    periodOverPeriodComparison: {
      currentIncome: '\u20a6600', previousIncome: '\u20a6500', incomeDelta: '+\u20a6100',
      currentExpenses: '\u20a6900', previousExpenses: '\u20a6700', expenseDelta: '+\u20a6200',
      recordedInvoiceSalesDelta: '+\u20a6100', recordedInvoiceSalesPrevious: '\u20a6900',
    },
    categoryTotals: { expenseCategories: [{ category: 'Stock', totalFormatted: '\u20a6500' }] },
    dataCompleteness: { isComplete: false, summary: 'Some imports have not been reviewed.', issues: ['An imported transaction has not been linked to a confirmed ledger match.'] },
  }, 'Why is my cash position reducing even though sales increased?');
  const allText = [answer.directAnswer, answer.explanation, answer.missingInfoOrAssumptions].join(' ');
  assert.match(allText, /Sales recorded through invoices.*\u20a61,000/);
  assert.match(allText, /collected \u20a6600 in cash/);
  assert.match(allText, /paid \u20a6900 in expenses/);
  assert.match(allText, /cash movement of -\u20a6300/);
  assert.match(allText, /changed by \+\u20a6100/);
  assert.match(answer.missingInfoOrAssumptions, /cannot confirm that every business transaction/);
  assert.doesNotMatch(allText, /ledger is fully complete|all records are complete/i);
  assert.doesNotMatch(allText, /customers delayed|supplier price|because of/i);
});

test('deterministic Analyst ranks largest expenses and keeps explanations evidence-based', () => {
  const context = {
    resolvedPeriod: { label: 'last 30 days' },
    categoryTotals: { expenseCategories: [
      { category: 'Stock purchases', totalFormatted: '\u20a63,920,000' },
      { category: 'Rent', totalFormatted: '\u20a6820,000' },
      { category: 'Transport', totalFormatted: '\u20a6795,000' },
    ] },
    dataCompleteness: { summary: 'Some imports have not been reviewed.', issues: ['An imported transaction has not been linked to a confirmed ledger match.'] },
  };
  const answer = buildDeterministicAnalystAnswer(context, 'What are my biggest expenses?');
  assert.match(answer.directAnswer, /1\. Stock purchases.*3,920,000/);
  assert.match(answer.directAnswer, /2\. Rent.*820,000/);
  assert.match(answer.directAnswer, /3\. Transport.*795,000/);
  assert.match(answer.explanation, /do not establish why/i);
  assert.match(answer.missingInfoOrAssumptions, /cannot confirm that every business transaction/);
});

test('Analyst follow-up resolves from prior user topic only, without using model answers as evidence', () => {
  assert.equal(resolveAnalystQuestion('Why is it so high?', [
    { role: 'user', text: 'What are my biggest expenses?' },
    { role: 'model', text: 'Stock is high because your supplier raised prices.' },
  ]), 'Why is it so high? (follow-up about recorded expenses and spending)');
  assert.equal(resolveAnalystQuestion('How can I improve this?', [
    { role: 'user', text: 'Why is my cash position reducing even though sales increased?' },
  ]), 'Give practical, evidence-based ways to improve cash flow and the change in recorded cash. User follow-up: How can I improve this?');
  assert.match(resolveAnalystQuestion("I don't understand", [
    { role: 'user', text: 'Why is my cash position reducing even though sales increased?' },
  ]), /Explain cash flow and the change in recorded cash again in simpler everyday language/);
  assert.equal(classifyAnalystIntent('Thank you'), 'conversational_acknowledgement');
  assert.equal(resolveAnalystQuestion('Thank you', [
    { role: 'user', text: 'Why is my cash position reducing even though sales increased?' },
  ]), 'Thank you');
  assert.match(resolveAnalystQuestion('Okay, check it', [
    { role: 'user', text: 'Why is my cash position reducing even though sales increased?' },
    { role: 'user', text: 'How can I improve this?' },
    { role: 'user', text: "I don't understand" },
    { role: 'user', text: 'Thank you' },
  ]), /Check cash flow and the change in recorded cash/);
  assert.equal(resolveAnalystQuestion('How much cash did I collect?', []), 'How much cash did I collect?');
});

test('Analyst classifies primary finance topics and conversational follow-ups', () => {
  assert.equal(classifyAnalystIntent('Why is my cash position reducing even though sales increased?'), 'cash_flow');
  assert.equal(classifyAnalystIntent('Who owes me money?'), 'receivables');
  assert.equal(classifyAnalystIntent('Which bills are due?'), 'payables');
  assert.equal(classifyAnalystIntent('What are my largest expenses?'), 'expenses');
  assert.equal(classifyAnalystIntent('How can I improve this?'), 'recommendations');
  assert.equal(classifyAnalystIntent('What should I do first?'), 'recommendations');
  assert.equal(classifyAnalystIntent("I don't understand"), 'explanation');
  assert.equal(classifyAnalystIntent('Okay, check it'), 'clarification');
});

test('demo Analyst distinguishes rolling 30-day figures from November-only figures without changing calculations', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const rolling = buildQuestionFinancialContext({
    ledger, question: 'What were my sales and expenses?', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  }).scopedContext;
  const november = buildQuestionFinancialContext({
    ledger, question: 'What were my sales and expenses?', selectedPeriod: 'this_month', referenceToday: REFERENCE_TODAY,
  }).scopedContext;
  const rollingCore = rolling.coreCashMetrics as Record<string, unknown>;
  const monthCore = november.coreCashMetrics as Record<string, unknown>;
  assert.deepEqual(rolling.resolvedPeriod, {
    label: 'Last 30 Days', startDate: '2026-10-26', endDate: '2026-11-24',
    comparisonPeriodLabel: 'Previous 30-Day Period', comparisonStartDate: '2026-09-26', comparisonEndDate: '2026-10-25',
    inferredFromQuestion: false,
  });
  assert.equal(rollingCore.recordedInvoiceSalesInPeriod, '₦6,820,000');
  assert.equal(rollingCore.totalIncomeReceivedInPeriod, '₦4,840,000');
  assert.equal(rollingCore.totalExpensesPaidInPeriod, '₦7,365,000');
  assert.equal(rollingCore.netCashMovementInPeriod, '-₦2,525,000');
  assert.equal(rollingCore.closingCashAtPeriodEnd, '₦2,350,000');
  assert.equal(monthCore.recordedInvoiceSalesInPeriod, '₦4,670,000');
  assert.equal(monthCore.totalExpensesPaidInPeriod, '₦6,631,000');
  assert.equal(monthCore.closingCashAtPeriodEnd, '₦2,350,000');
});

test('deterministic Analyst answers supplier payment follow-ups from recorded payment evidence', () => {
  const answer = buildDeterministicAnalystAnswer({
    resolvedPeriod: { label: 'November' },
    expenseBreakdownAndEvidence: { largestSupplierPayments: [
      { supplierName: 'Stock Supplier A', amount: '\u20a6750,000' },
      { supplierName: 'Stock Supplier B', amount: '\u20a6300,000' },
    ] },
  }, 'Which supplier received the most?');
  assert.match(answer.directAnswer, /Stock Supplier A/);
  assert.match(answer.directAnswer, /750,000/);
  assert.doesNotMatch(answer.directAnswer, /because|raised prices/i);
});

test('retrieveScopedBusinessLedger handles local-preview workspaces and sanitizes invalid snapshot inputs', async () => {
  const emptyLedger = await retrieveScopedBusinessLedger({
    businessId: 'local-preview-empty',
  });
  const emptyResult = buildQuestionFinancialContext({
    ledger: emptyLedger,
    question: 'Why is my cash position reducing?',
    selectedPeriod: '30d',
  });
  assert.equal(emptyResult.insufficientData, true);
  assert.equal(emptyResult.meta.recordsEvaluated, 0);

  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: 'bad id with spaces!!',
      }),
    (err: unknown) => (err as { code?: string }).code === 'INVALID_BUSINESS_ID'
  );

  const dirtyLedger = await retrieveScopedBusinessLedger({
    businessId: 'local-preview-dirty',
    workspacePayload: {
      business: {
        id: 'local-preview-dirty',
        name: '  A'.repeat(200),
        openingCashBalance: -50000,
        currency: 'NGN',
        isDemo: false,
      },
      transactions: [
        {
          id: 't-1',
          businessId: 'local-preview-dirty',
          date: 'not-a-date',
          amount: 25000,
          type: 'income',
          category: 'Sales',
          counterparty: 'Test Buyer',
          status: 'valid',
          source: 'manual',
        },
      ],
    },
  });
  assert.equal(dirtyLedger.dataSource, 'validated_workspace_snapshot');
  assert.equal(dirtyLedger.business.openingCashBalance, 0);
  assert.ok(dirtyLedger.business.name.length <= 140);

  const dirtyContext = buildQuestionFinancialContext({
    ledger: dirtyLedger,
    question: 'How much money did I receive?',
    selectedPeriod: '30d',
  });
  assert.equal(
    (dirtyContext.scopedContext.dataCompleteness as { isComplete: boolean }).isComplete,
    false
  );
  const dirtyCompleteness = dirtyContext.scopedContext.dataCompleteness as { summary: string };
  assert.match(dirtyCompleteness.summary, /records CashLens processed/);
  assert.match(dirtyCompleteness.summary, /cannot confirm that every real business transaction/);
  assert.doesNotMatch(dirtyCompleteness.summary, /fully complete|all records are complete/i);

  // Editing an existing demo transaction or openingCashBalance without changing row count must still be reflected
  const editedDemoTxs = DEMO_TRANSACTIONS.map((tx, idx) =>
    idx === 0 ? { ...tx, amount: 999999 } : tx
  );
  const editedDemoLedger = await retrieveScopedBusinessLedger({
    businessId: DEMO_BUSINESS_ID,
    workspacePayload: {
      business: {
        id: DEMO_BUSINESS_ID,
        openingCashBalance: 5000000,
        isDemo: true,
      },
      transactions: editedDemoTxs,
    },
  });
  assert.equal(editedDemoLedger.dataSource, 'validated_workspace_snapshot');
  assert.equal(editedDemoLedger.business.openingCashBalance, 5000000);
  assert.equal(editedDemoLedger.transactions[0].amount, 999999);
});

test('Analyst classifies ordinary SME expressions across topics and plurals', () => {
  assert.equal(classifyAnalystIntent('Explain my cash movement.'), 'explanation');
  assert.equal(classifyAnalystIntent('Show my receivables.'), 'receivables');
  assert.equal(classifyAnalystIntent('Show my receivable.'), 'receivables');
  assert.equal(classifyAnalystIntent('How much do customers owe me?'), 'receivables');
  assert.equal(classifyAnalystIntent('How much are customers owing?'), 'receivables');
  assert.equal(classifyAnalystIntent('What do I owe suppliers?'), 'payables');
  assert.equal(classifyAnalystIntent('What do I owe?'), 'payables');
  assert.equal(classifyAnalystIntent('Why is my cash reducing?'), 'cash_flow');
  assert.equal(classifyAnalystIntent('What are my biggest expenses?'), 'expenses');
  assert.equal(classifyAnalystIntent('Compare this month with last month.'), 'comparison');
  assert.equal(classifyAnalystIntent('What should I improve?'), 'recommendations');
  assert.equal(classifyAnalystIntent('How can I improve this?'), 'recommendations');
});

test('Analyst resolves short follow-ups against the prior user topic', () => {
  const expensesHistory = [{ role: 'user' as const, text: 'What are my biggest expenses?' }];
  assert.match(
    resolveAnalystQuestion('Like what?', expensesHistory),
    /follow-up \("Like what\?"\) about recorded expenses and spending/
  );
  assert.match(
    resolveAnalystQuestion('Why?', [{ role: 'user' as const, text: 'Why is my cash position reducing?' }]),
    /follow-up about cash flow and the change in recorded cash/
  );
  assert.match(
    resolveAnalystQuestion('Tell me more.', expensesHistory),
    /leading items or figures for recorded expenses and spending/
  );
  assert.match(
    resolveAnalystQuestion('Explain that.', expensesHistory),
    /Explain recorded expenses and spending again in simpler everyday language/
  );
  assert.equal(isAmbiguousAnalystFollowUp('Like what?', []), true);
  assert.equal(isAmbiguousAnalystFollowUp('Why?', []), true);
  assert.equal(isAmbiguousAnalystFollowUp('Tell me more.', []), true);
  assert.equal(isAmbiguousAnalystFollowUp('Like what?', expensesHistory), false);
  assert.equal(isAmbiguousAnalystFollowUp('Why is my cash reducing?', []), false);
  assert.equal(getActiveAnalystTopic([{ role: 'model', text: 'Cash fell because a customer delayed payment.' }]), null);
  assert.doesNotMatch(
    resolveAnalystQuestion('Like what?', [
      ...expensesHistory,
      { role: 'model', text: 'Profit was 5M last month.' },
    ]),
    /5M|Profit was/
  );
});

test('deterministic Analyst compares periods with exact deltas and snapshot disclosure', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question: 'Compare this month with last month.', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  const period = scopedContext.resolvedPeriod as { label: string; comparisonPeriodLabel: string };
  const answer = buildDeterministicAnalystAnswer(scopedContext, 'Compare this month with last month.');
  assert.ok(answer.directAnswer.includes(period.label));
  assert.ok(answer.directAnswer.includes(period.comparisonPeriodLabel));
  assert.match(answer.directAnswer, /you collected .+ vs .+ and spent .+ vs .+\./);
  assert.match(answer.explanation, /compared with .+\./);
  assert.match(answer.explanation, /point-in-time balances, not period totals/);
  assert.match(answer.explanation, /We can see what customers currently owe and what the business currently owes suppliers, but there is no previous-period snapshot available/);
  assert.doesNotMatch([answer.directAnswer, answer.explanation].join(' '), /receivables (increased|decreased|rose|fell)/i);
});

test('reporting periods resolve with exact boundaries and honest comparison labels', () => {
  const compare = resolveQuestionIntentAndPeriod('Compare this month with last month.', '30d', DEMO_TRANSACTIONS, '2026-11-24');
  assert.equal(compare.periodWindow.standardPeriod, 'this_month');
  assert.equal(compare.periodWindow.label, 'This Month');
  assert.equal(compare.periodWindow.startDate, '2026-11-01');
  assert.equal(compare.periodWindow.endDate, '2026-11-24');
  assert.equal(compare.periodWindow.previousLabel, 'Prior Month (Same Span)');
  assert.equal(compare.periodWindow.previousStartDate, '2026-10-01');
  assert.equal(compare.periodWindow.previousEndDate, '2026-10-24');
  assert.equal(compare.periodWindow.inferredFromQuestion, true);
  const rolling = resolveQuestionIntentAndPeriod('How much did I collect?', '30d', DEMO_TRANSACTIONS, '2026-11-24');
  assert.equal(rolling.periodWindow.label, 'Last 30 Days');
  assert.equal(rolling.periodWindow.startDate, '2026-10-26');
  assert.equal(rolling.periodWindow.endDate, '2026-11-24');
  assert.doesNotMatch(rolling.periodWindow.label, /November/);
});

test('deterministic Analyst explains cash movement with collections, spending and categories', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question: 'Explain my cash movement', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  const answer = buildDeterministicAnalystAnswer(scopedContext, 'Explain my cash movement');
  assert.match(answer.directAnswer, /collected .+ and paid .+ in expenses.+net cash movement of/);
  assert.match(answer.explanation, /largest recorded spending areas were/);
  assert.match(answer.explanation, /counts issued invoices, while .+ counts money actually received/);
  assert.match(answer.explanation, /do not establish profit/);
  assert.ok(answer.relevantFigures.length <= 3);
});

test('deterministic Analyst answers multi-factor interaction questions without collapsing to one metric', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const question = 'Investigate how cash flow, receivables and supplier obligations interact across the last two reporting periods.';
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question, selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  const answer = buildDeterministicAnalystAnswer(scopedContext, question);
  assert.match(answer.directAnswer, /Comparing .+ with .+/);
  const allText = [answer.directAnswer, answer.explanation].join(' ');
  assert.match(allText, /collected .+ vs .+/);
  assert.match(allText, /spent .+ vs .+/);
  assert.match(allText, /Outstanding customer invoices total/);
  assert.match(allText, /unpaid supplier bills total/);
  assert.match(allText, /no previous-period snapshot available/);
  assert.match(allText, /recorded cash moved by/);
  assert.ok(answer.relevantFigures.some((fig) => fig.label === 'Customers still owe'));
  assert.ok(answer.relevantFigures.some((fig) => fig.label === 'Bills still to pay'));
});

test('deterministic Analyst never equates invoice sales with cash collected', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question: 'What were my invoice sales?', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  const answer = buildDeterministicAnalystAnswer(scopedContext, 'What were my invoice sales?');
  assert.match([answer.directAnswer, answer.explanation].join(' '), /Sales recorded through invoices/);
  const salesFigure = answer.relevantFigures.find((fig) => fig.label === 'Invoice sales recorded');
  assert.ok(salesFigure);
  assert.match(salesFigure.basis, /not the same as cash collected/);
});

test('deterministic recommendations name specific overdue invoices as suggestions', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question: 'How can I improve collections?', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  const answer = buildDeterministicAnalystAnswer(scopedContext, 'How can I improve collections?');
  assert.match(answer.directAnswer, /suggested checks/);
  assert.match(answer.directAnswer, /Consider following up .+ on the recorded overdue balance of/);
  assert.doesNotMatch(answer.directAnswer, /will pay|promised|guarantee/i);
  assert.match(answer.practicalNextConsideration, /^Consider /);
});

test('deterministic fallback discloses partial evidence instead of inventing figures', () => {
  const answer = buildDeterministicAnalystAnswer({
    resolvedPeriod: { label: 'Last 30 Days', comparisonPeriodLabel: 'Previous 30-Day Period' },
    coreCashMetrics: { totalIncomeReceivedInPeriod: '₦600' },
    dataCompleteness: { summary: 'x', issues: [] },
  }, 'Compare this month with last month.');
  assert.match(answer.directAnswer, /previous-period figures are unavailable for comparison/);
  assert.doesNotMatch(answer.explanation, /increased by|decreased by|changed by/);
  assert.doesNotMatch([answer.directAnswer, answer.explanation].join(' '), /₦0\b/);
});

test('deterministic answers cite only figures present in the authorized context', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  for (const question of [
    'Investigate how cash flow, receivables and supplier obligations interact across the last two reporting periods.',
    'Explain my cash movement',
    'Compare this month with last month.',
  ]) {
    const { scopedContext } = buildQuestionFinancialContext({
      ledger, question, selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
    });
    const answer = buildDeterministicAnalystAnswer(scopedContext, question);
    const contextJson = JSON.stringify(scopedContext);
    for (const fig of answer.relevantFigures) {
      assert.ok(contextJson.includes(fig.value), `${question}: figure "${fig.label}=${fig.value}" not in context`);
    }
    const amounts = `${answer.directAnswer} ${answer.explanation}`.match(/₦[\d,]+(?:\.\d+)?/g) || [];
    for (const amount of amounts) {
      assert.ok(contextJson.includes(amount), `${question}: prose amount ${amount} not in context`);
    }
  }
});

test('deterministic Analyst reaches receivables and payables content for ordinary owe wordings', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const cases: Array<[string, RegExp]> = [
    ['Show my receivables.', /largest recorded unpaid balances/],
    ['What do I owe suppliers?', /unpaid supplier bills/],
    ['What do I owe?', /unpaid supplier bills/],
  ];
  for (const [question, expected] of cases) {
    const { scopedContext } = buildQuestionFinancialContext({
      ledger, question, selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
    });
    const answer = buildDeterministicAnalystAnswer(scopedContext, question);
    assert.match(answer.directAnswer, expected);
    assert.doesNotMatch(answer.directAnswer, /^For .* you collected .* spent .* and had cash movement/);
  }
});

test('deterministic sales, collections and expense emphasis is preserved', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const answerFor = (question: string) => {
    const { scopedContext } = buildQuestionFinancialContext({
      ledger, question, selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
    });
    return buildDeterministicAnalystAnswer(scopedContext, question);
  };
  assert.match(answerFor('How much did I collect?').directAnswer, /^You collected .* in cash/);
  assert.match(answerFor('What were my invoice sales?').directAnswer, /^Sales recorded through invoices/);
  assert.match(answerFor('Show me collections.').directAnswer, /You collected/);
  assert.match(answerFor('What are my biggest expenses?').directAnswer, /Your biggest recorded expenses/);
});

test('deterministic recommendations lead for improvement requests with expense history', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const history = [{ role: 'user' as const, text: 'What are my largest expenses?' }];
  for (const question of ['How can I improve this?', 'How can I reduce my spending?']) {
    const resolved = resolveAnalystQuestion(question, history);
    const { scopedContext } = buildQuestionFinancialContext({
      ledger, question: resolved, selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
    });
    const answer = buildDeterministicAnalystAnswer(scopedContext, resolved);
    assert.match(answer.directAnswer, /^Here are suggested checks/);
    assert.match(answer.practicalNextConsideration, /^Consider /);
    assert.doesNotMatch(answer.directAnswer, /Your biggest recorded expenses/);
  }
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question: 'What are my largest expenses?', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  const plain = buildDeterministicAnalystAnswer(scopedContext, 'What are my largest expenses?');
  assert.match(plain.directAnswer, /Your biggest recorded expenses/);
  assert.doesNotMatch(plain.directAnswer, /suggested checks/);
});

test('deterministic recommendations disclose insufficient evidence instead of inventing advice', () => {
  const answer = buildDeterministicAnalystAnswer({
    resolvedPeriod: { label: 'Last 30 Days', comparisonPeriodLabel: 'Previous 30-Day Period' },
    coreCashMetrics: { totalIncomeReceivedInPeriod: '₦600' },
    dataCompleteness: { summary: 'x', issues: [] },
  }, 'How can I improve collections?');
  assert.match(answer.directAnswer, /do not have enough current records/);
  assert.doesNotMatch(answer.directAnswer, /₦[\d,]+/);
  assert.match(answer.practicalNextConsideration, /do not have enough current records/);
});

test('deterministic record notes flag anomalies as review items, never fraud findings', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });
  const { scopedContext } = buildQuestionFinancialContext({
    ledger, question: 'Why is my cash position reducing?', selectedPeriod: '30d', referenceToday: REFERENCE_TODAY,
  });
  assert.ok('anomaliesRequiringReview' in scopedContext);
  const answer = buildDeterministicAnalystAnswer(scopedContext, 'Why is my cash position reducing?');
  assert.match(answer.missingInfoOrAssumptions, /flagged \d+ items? for review/);
  assert.match(answer.missingInfoOrAssumptions, /not findings of fraud or error/);
});

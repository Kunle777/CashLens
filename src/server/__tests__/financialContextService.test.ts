import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_BUSINESS_ID, DEMO_TRANSACTIONS } from '../../data/demoBusiness';
import {
  buildQuestionFinancialContext,
  resolveQuestionIntentAndPeriod,
  retrieveScopedBusinessLedger,
} from '../financialContextService';
import { buildDeterministicAnalystAnswer } from '../deterministicAnalyst';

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

test('deterministic Analyst explains cash movement using verified metrics and qualifies missing data', () => {
  const answer = buildDeterministicAnalystAnswer({
    resolvedPeriod: { label: 'November', comparisonPeriodLabel: 'October' },
    coreCashMetrics: {
      recordedInvoiceSalesInPeriod: '₦1,000', totalIncomeReceivedInPeriod: '₦600',
      totalExpensesPaidInPeriod: '₦900', netCashMovementInPeriod: '-₦300',
      closingCashAtPeriodEnd: '₦700', outstandingReceivablesTotal: '₦800',
      overdueReceivablesTotal: '₦400', outstandingPayablesTotal: '₦200',
      upcomingPayablesWithin30Days: '₦100', upcomingPayablesWithin30DaysCount: 1,
      receivablesWithUnknownDueDateCount: 1,
      payablesWithUnknownDueDateCount: 1,
    },
    periodOverPeriodComparison: {
      currentIncome: '₦600', previousIncome: '₦500', incomeDelta: '+₦100',
      currentExpenses: '₦900', previousExpenses: '₦700', expenseDelta: '+₦200',
      recordedInvoiceSalesDelta: '+₦100', recordedInvoiceSalesPrevious: '₦900',
    },
    categoryTotals: { expenseCategories: [{ category: 'Stock', totalFormatted: '₦500' }] },
    dataCompleteness: { isComplete: false, summary: 'Some imports have not been reviewed.' },
  }, 'Why is my cash position reducing even though sales increased?');
  assert.match(answer.directAnswer, /invoice sales of ₦1,000/);
  assert.match(answer.directAnswer, /collected ₦600/);
  assert.match(answer.directAnswer, /expenses paid were ₦900/);
  assert.match(answer.explanation, /do not establish why they occurred/);
  assert.match(answer.explanation, /due date/);
  assert.match(answer.explanation, /increased by ₦100/);
  assert.match(answer.explanation, /Historical receivable balances are not available/);
  assert.match(answer.explanation, /due within 30 days/);
  assert.match(answer.missingInfoOrAssumptions, /System-generated/);
  assert.doesNotMatch(answer.directAnswer + answer.explanation, /customers delayed|supplier price|because of/i);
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

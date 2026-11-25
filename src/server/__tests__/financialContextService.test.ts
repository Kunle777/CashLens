import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_BUSINESS_ID, DEMO_TRANSACTIONS } from '../../data/demoBusiness';
import {
  buildQuestionFinancialContext,
  resolveQuestionIntentAndPeriod,
  retrieveScopedBusinessLedger,
} from '../financialContextService';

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

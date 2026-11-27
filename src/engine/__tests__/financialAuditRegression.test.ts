import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildCashTimeline,
  buildCategoryBreakdown,
  buildMonthlyIncomeExpense,
  calculateFinancialMetrics,
  calculateOutstandingPayables,
  calculateOutstandingReceivables,
  calculatePeriodComparison,
  classifyTransactions,
  detectTransactionAnomalies,
  getPeriodBounds,
  normalizeDateInput,
  parseToMinorUnits,
  simulateScenario,
} from '../index.ts';
import {
  autoDetectColumnMapping,
  detectCandidateDuplicates,
  findReconciliationSuggestions,
  mapRowsToCandidates,
  parseSpreadsheetContent,
} from '../../lib/importExport.ts';
import {
  preparePayableSettlement,
  prepareReceivableSettlement,
  reconcileLinkedInvoiceOnTransactionChange,
} from '../../lib/settlement.ts';
import {
  buildQuestionFinancialContext,
  buildWeeklyInsightServerContext,
  type ScopedBusinessLedger,
} from '../../server/financialContextService.ts';
import { normalizeAndValidateExtractedEntry } from '../../server/conversationalEntryService.ts';
import type {
  Business,
  Payable,
  Receivable,
  Transaction,
} from '../../types/finance.ts';

const AUDIT_BUSINESS: Business = {
  id: 'biz-audit-1',
  name: 'Kano Agro & Wholesale Ltd.',
  businessType: 'wholesale_distribution',
  currency: 'NGN',
  openingCashBalance: 500000,
  reportingPeriod: 'this_month',
  ownedAccounts: ['Zenith Commercial Main', 'GTBank Operations', 'Petty Cash Vault'],
  lowCashThreshold: 200000,
  paymentTermsDays: 14,
  fiscalYearStartMonth: 1,
  isDemo: false,
};

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx-default',
    businessId: AUDIT_BUSINESS.id,
    date: '2026-11-10',
    description: 'Audit test entry',
    amount: 100000,
    type: 'income',
    category: 'Wholesale Goods Sales',
    paymentMethod: 'Bank Transfer',
    account: 'Zenith Commercial Main',
    reference: 'REF-100',
    counterparty: 'Test Customer',
    status: 'valid',
    source: 'manual',
    notes: '',
    ...overrides,
  };
}

test('Regression: Order-independent linked invoice duplicate guard excludes unlinked duplicate even when prepended first', () => {
  const receivables: Receivable[] = [
    {
      id: 'rec-inv-1',
      businessId: AUDIT_BUSINESS.id,
      customerName: 'Eko Fresh Mart',
      invoiceReference: 'INV-2026-888',
      amount: 500000,
      amountPaid: 200000,
      dueDate: '2026-11-30',
      status: 'partial',
    },
  ];
  const payables: Payable[] = [
    {
      id: 'pay-bill-1',
      businessId: AUDIT_BUSINESS.id,
      supplierName: 'Premier Breweries',
      invoiceReference: 'BILL-2026-777',
      amount: 400000,
      amountPaid: 150000,
      dueDate: '2026-11-30',
      status: 'partial',
    },
  ];

  // Unlinked bank-imported duplicates appear BEFORE linked settlement entries (descending sort / prepended)
  const transactions: Transaction[] = [
    makeTx({
      id: 'tx-unlinked-rec-dup',
      date: '2026-11-14',
      type: 'income',
      amount: 200000,
      reference: 'inv-2026-888',
      linkedInvoiceId: null,
      source: 'csv_import',
    }),
    makeTx({
      id: 'tx-linked-rec',
      date: '2026-11-14',
      type: 'income',
      amount: 200000,
      reference: 'INV-2026-888',
      linkedInvoiceId: 'rec-inv-1',
    }),
    makeTx({
      id: 'tx-unlinked-pay-dup',
      date: '2026-11-15',
      type: 'expense',
      amount: 150000,
      category: 'Inventory & Stock Purchase',
      reference: 'BILL-2026-777',
      linkedInvoiceId: null,
      source: 'csv_import',
    }),
    makeTx({
      id: 'tx-linked-pay',
      date: '2026-11-15',
      type: 'expense',
      amount: 150000,
      category: 'Inventory & Stock Purchase',
      reference: 'BILL-2026-777',
      linkedInvoiceId: 'pay-bill-1',
    }),
  ];

  const classified = classifyTransactions(transactions, AUDIT_BUSINESS, receivables, payables);
  const byId = new Map(classified.map((c) => [c.tx.id, c]));

  assert.equal(byId.get('tx-unlinked-rec-dup')?.included, false);
  assert.equal(byId.get('tx-unlinked-rec-dup')?.exclusionReason, 'duplicate_invoice_payment');
  assert.equal(byId.get('tx-linked-rec')?.included, true);

  assert.equal(byId.get('tx-unlinked-pay-dup')?.included, false);
  assert.equal(byId.get('tx-unlinked-pay-dup')?.exclusionReason, 'duplicate_invoice_payment');
  assert.equal(byId.get('tx-linked-pay')?.included, true);

  const metrics = calculateFinancialMetrics(transactions, receivables, payables, AUDIT_BUSINESS, 'this_month', '2026-11-24');
  assert.equal(metrics.totalMoneyReceived, 200000);
  assert.equal(metrics.totalMoneySpent, 150000);
  assert.equal(metrics.recordedCashPosition, 550000); // 500,000 + 200,000 - 150,000
});

test('Regression: Voiding, restoring, editing amount, or deleting linked settlement tx reconciles receivable & payable balances', () => {
  const rec: Receivable = {
    id: 'rec-10',
    businessId: AUDIT_BUSINESS.id,
    customerName: 'Lekki Provisions',
    invoiceReference: 'INV-10',
    amount: 300000,
    amountPaid: 0,
    dueDate: '2026-11-19',
    status: 'overdue',
  };
  const pay: Payable = {
    id: 'pay-10',
    businessId: AUDIT_BUSINESS.id,
    supplierName: 'Bua Distribution',
    invoiceReference: 'BILL-10',
    amount: 200000,
    amountPaid: 0,
    dueDate: '2026-11-28',
    status: 'open',
  };

  // 1. Partial settlement of receivable (100,000) & full settlement of payable (200,000)
  const recSettle = prepareReceivableSettlement({
    receivable: rec,
    input: { amount: 100000, account: 'Zenith Commercial Main', date: '2026-11-20', paymentMethod: 'Bank Transfer' },
    businessId: AUDIT_BUSINESS.id,
    ownedAccounts: AUDIT_BUSINESS.ownedAccounts,
    existingTransactions: [],
    transactionId: 'tx-s-rec',
  });
  const paySettle = preparePayableSettlement({
    payable: pay,
    input: { amount: 200000, account: 'GTBank Operations', date: '2026-11-21', paymentMethod: 'Bank Transfer' },
    businessId: AUDIT_BUSINESS.id,
    ownedAccounts: AUDIT_BUSINESS.ownedAccounts,
    existingTransactions: [],
    transactionId: 'tx-s-pay',
  });
  assert.equal(recSettle.updatedReceivable.status, 'partial');
  assert.equal(recSettle.updatedReceivable.amountPaid, 100000);
  assert.equal(paySettle.updatedPayable.status, 'paid');
  assert.equal(paySettle.updatedPayable.amountPaid, 200000);

  // 2. Edit linked receivable payment amount from 100,000 -> 250,000
  const editedTx: Transaction = { ...recSettle.paymentTransaction, amount: 250000 };
  const afterEdit = reconcileLinkedInvoiceOnTransactionChange({
    prevTx: recSettle.paymentTransaction,
    nextTx: editedTx,
    receivables: [recSettle.updatedReceivable],
    payables: [paySettle.updatedPayable],
    referenceToday: '2026-11-24',
  });
  assert.equal(afterEdit.updatedReceivables.length, 1);
  assert.equal(afterEdit.updatedReceivables[0].amountPaid, 250000);
  assert.equal(afterEdit.updatedReceivables[0].status, 'partial');

  // 3. Void the edited receivable payment -> reverts amountPaid to 0 and status back to overdue
  const voidedTx: Transaction = { ...editedTx, status: 'voided' };
  const afterVoid = reconcileLinkedInvoiceOnTransactionChange({
    prevTx: editedTx,
    nextTx: voidedTx,
    receivables: afterEdit.updatedReceivables,
    payables: [paySettle.updatedPayable],
    referenceToday: '2026-11-24',
  });
  assert.equal(afterVoid.updatedReceivables[0].amountPaid, 0);
  assert.equal(afterVoid.updatedReceivables[0].status, 'overdue');

  // 4. Restore the voided receivable payment -> restores amountPaid to 250,000 and status to partial
  const afterRestore = reconcileLinkedInvoiceOnTransactionChange({
    prevTx: voidedTx,
    nextTx: editedTx,
    receivables: afterVoid.updatedReceivables,
    payables: [paySettle.updatedPayable],
    referenceToday: '2026-11-24',
  });
  assert.equal(afterRestore.updatedReceivables[0].amountPaid, 250000);
  assert.equal(afterRestore.updatedReceivables[0].status, 'partial');

  // 5. Delete the linked payable full settlement -> payable reopens with 0 paid
  const afterDeletePay = reconcileLinkedInvoiceOnTransactionChange({
    prevTx: paySettle.paymentTransaction,
    nextTx: null,
    receivables: afterRestore.updatedReceivables,
    payables: [paySettle.updatedPayable],
    referenceToday: '2026-11-24',
  });
  assert.equal(afterDeletePay.updatedPayables.length, 1);
  assert.equal(afterDeletePay.updatedPayables[0].amountPaid, 0);
  assert.equal(afterDeletePay.updatedPayables[0].status, 'open');
});

test('Regression: Natural date parsing and Excel Date cells remain calendar-accurate without UTC off-by-one shift', async () => {
  assert.equal(normalizeDateInput('20 Nov 2026'), '2026-11-20');
  assert.equal(normalizeDateInput('Nov 20, 2026'), '2026-11-20');
  assert.equal(normalizeDateInput('2026/11/5'), '2026-11-05');
  assert.equal(normalizeDateInput('2026-11-20T00:00:00Z'), '2026-11-20');
  assert.equal(normalizeDateInput('20/11/2026'), '2026-11-20');
  assert.equal(normalizeDateInput('2026-02-30'), null);
  assert.equal(normalizeDateInput(''), null);

  // Build workbook containing a formatted Excel serial date (46346 = 2026-11-20)
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Date', 'Narration', 'Debit', 'Credit', 'Reference'],
    ['placeholder', 'Formatted Excel serial date', 'NGN 12,500.50', '', 'REF-XLS-1'],
    ['2026-11-21', 'Customer refund outflow via debit', '-8000', '', 'REF-XLS-2'],
    ['2026-11-21', 'ISO credit with USD code', '', 'USD 250.75', 'REF-XLS-3'],
  ]);
  ws['A2'] = { t: 'n', v: 46346, z: 'yyyy-mm-dd' };
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  const sheet = await parseSpreadsheetContent({
    fileName: 'lagos-export.xlsx',
    buffer: new Uint8Array(buffer),
  });
  const mapping = autoDetectColumnMapping(sheet.headers);
  const candidates = mapRowsToCandidates(
    sheet,
    mapping,
    'wholesale_distribution',
    'Zenith Commercial Main',
    []
  );

  assert.equal(candidates[0].date, '2026-11-20');
  assert.equal(candidates[0].amount, 12500.5);
  assert.equal(candidates[0].type, 'expense');
  assert.equal(candidates[0].validationError, null);
  assert.equal(candidates[0].included, true);

  // Negative Debit preserves expense mapping and attaches review ambiguity note
  assert.equal(candidates[1].type, 'expense');
  assert.equal(candidates[1].amount, 8000);
  assert.equal(candidates[1].included, true);
  assert.ok(candidates[1].ambiguityReason?.toLowerCase().includes('negative'));

  // Currency code prefix USD parsed cleanly
  assert.equal(candidates[2].type, 'income');
  assert.equal(candidates[2].amount, 250.75);
  assert.equal(candidates[2].included, true);
});

test('Regression: parseToMinorUnits supports ISO currency prefixes and guards against float drift & non-numeric strings', () => {
  assert.equal(parseToMinorUnits('NGN 50,000.25'), 5000025);
  assert.equal(parseToMinorUnits('₦1,250,000.05'), 125000005);
  assert.equal(parseToMinorUnits('USD 19.99'), 1999);
  assert.equal(parseToMinorUnits(1.005), 101);
  assert.equal(parseToMinorUnits('NGN'), null);
  assert.equal(parseToMinorUnits('12abc'), null);
  assert.equal(parseToMinorUnits(-5000), -500000);
});

test('Audit edge cases: Negative values, refunds, voided entries, internal transfers, missing categories, and period boundaries', () => {
  const transactions: Transaction[] = [
    // Prior period valid inflow & outflow (October) -> carries forward into November opening balance
    makeTx({ id: 'oct-in', date: '2026-10-15', type: 'income', amount: 300000, reference: 'OCT-1' }),
    makeTx({ id: 'oct-out', date: '2026-10-20', type: 'expense', amount: 100000, category: 'Haulage & Transport', reference: 'OCT-2' }),
    // Boundary exact startDate & endDate for this_month (2026-11-01 to 2026-11-24)
    makeTx({ id: 'nov-start', date: '2026-11-01', type: 'income', amount: 150000, reference: 'NOV-1' }),
    makeTx({ id: 'nov-end', date: '2026-11-24', type: 'expense', amount: 50000, category: '', counterparty: 'Refund to Customer', description: 'Customer refund', reference: 'REFUND-1' }),
    // Negative transaction amount -> excluded as invalid_amount
    makeTx({ id: 'tx-neg', date: '2026-11-10', type: 'income', amount: -90000, reference: 'NEG-1' }),
    // Voided identical transaction -> excluded from totals and duplicate anomaly detection
    makeTx({ id: 'tx-void-dup', date: '2026-11-01', type: 'income', amount: 150000, status: 'voided', reference: 'NOV-1-VOID' }),
    // Owned-to-owned internal transfer with mixed case/spaces (not flagged explicitly) -> excluded
    makeTx({
      id: 'tx-xfer-case',
      date: '2026-11-12',
      type: 'expense',
      amount: 250000,
      account: ' zenith commercial main ',
      counterparty: 'GTBANK OPERATIONS',
      category: 'Account Transfer',
      reference: 'XFER-1',
    }),
    // Unpaid pending entry -> excluded from cash totals
    makeTx({ id: 'tx-pend', date: '2026-11-18', type: 'income', amount: 400000, status: 'pending', reference: 'PEND-1' }),
  ];

  // Negative openingCashBalance clamped to 0
  const bizNegOpening: Business = { ...AUDIT_BUSINESS, openingCashBalance: -25000 };
  const metrics = calculateFinancialMetrics(transactions, [], [], bizNegOpening, 'this_month', '2026-11-24');

  // Prior net = +300,000 - 100,000 = +200,000 -> period opening = 200,000
  assert.equal(metrics.periodOpeningCashBalance, 200000);
  assert.equal(metrics.totalMoneyReceived, 150000);
  assert.equal(metrics.totalMoneySpent, 50000);
  assert.equal(metrics.netCashMovement, 100000);
  assert.equal(metrics.recordedCashPosition, 300000);
  assert.equal(metrics.excludedTransactionCount, 4);

  // Missing category maps cleanly to 'Uncategorized'
  const breakdown = buildCategoryBreakdown(transactions, [], [], bizNegOpening, 'this_month', '2026-11-24');
  assert.equal(breakdown.expenseCategories[0].category, 'Uncategorized');
  assert.equal(breakdown.expenseCategories[0].total, 50000);

  // Timeline closing cash matches recordedCashPosition
  const timeline = buildCashTimeline(transactions, [], [], bizNegOpening, 'this_month', '2026-11-24');
  assert.equal(timeline[timeline.length - 1].cashBalance, metrics.recordedCashPosition);

  // Monthly cumulative closing cash also reaches 300,000
  const monthly = buildMonthlyIncomeExpense(transactions, [], [], bizNegOpening);
  assert.equal(monthly[monthly.length - 1].closingCash, 300000);

  // Anomalies must NOT treat voided tx-void-dup as duplicate of nov-start
  const anomalies = detectTransactionAnomalies(transactions, [], [], bizNegOpening, 'this_month', '2026-11-24');
  assert.equal(anomalies.some((a) => a.kind === 'possible_duplicate'), false);

  // Period bounds rollover for last_month in January -> December of prior year
  const janLastMonth = getPeriodBounds('last_month', [], '2026-01-15');
  assert.equal(janLastMonth.startDate, '2025-12-01');
  assert.equal(janLastMonth.endDate, '2025-12-31');

  // Duplicate candidate detection ignores voided existing transactions
  const dupCheck = detectCandidateDuplicates(
    [
      {
        tempId: 'c1',
        rowNumber: 1,
        included: true,
        date: '2026-11-01',
        rawDate: '2026-11-01',
        type: 'income',
        status: 'valid',
        amount: 150000,
        rawDebit: '',
        rawCredit: '150000',
        rawAmount: '',
        category: 'Wholesale Goods Sales',
        suggestedCategory: 'Wholesale Goods Sales',
        categoryWasSuggested: false,
        counterparty: 'Test Customer',
        paymentMethod: 'Bank Transfer',
        account: 'Zenith Commercial Main',
        reference: 'NOV-1-VOID',
        originalReference: 'NOV-1-VOID',
        description: 'Re-imported corrected entry',
        source: 'csv_import',
        validationError: null,
        ambiguityReason: null,
        isPossibleDuplicate: false,
        duplicateReason: null,
        duplicateMatchId: null,
      },
    ],
    [transactions[5]] // only the voided tx
  );
  assert.equal(dupCheck[0].isPossibleDuplicate, false);
  assert.equal(dupCheck[0].included, true);

  // Reconciliation suggestions ignore voided transactions
  const recs = findReconciliationSuggestions([
    { ...transactions[5], source: 'csv_import' },
    transactions[2],
  ]);
  assert.equal(recs.length, 0);
});

test('Regression: Scenario simulations handle 30d stock_purchase recovery, zero-OPEX opex_change, and zero-day delayed_receivable deterministically', () => {
  const txs: Transaction[] = [
    makeTx({ id: 'inc-only', date: '2026-11-05', type: 'income', amount: 500000 }),
    makeTx({
      id: 'stock-only',
      date: '2026-11-06',
      type: 'expense',
      amount: 200000,
      category: 'Inventory & Stock Purchase',
    }),
  ];

  // 1. opex_change with zero non-stock OPEX must NOT invent synthetic 1,500,000/month
  const zeroOpexRes = simulateScenario(
    txs,
    [],
    [],
    AUDIT_BUSINESS,
    {
      horizonDays: 30,
      receivableCollectionRate: 85,
      monthlyRevenueGrowthPct: 0,
      monthlyExpenseVariancePct: 0,
    },
    {
      scenarioType: 'opex_change',
      amount: 0,
      delayDays: 0,
      percentChange: 25,
    },
    '2026-11-24'
  );
  assert.equal(zeroOpexRes.netCashImpact, 0);
  assert.equal(zeroOpexRes.scenarioEndingCash, zeroOpexRes.baselineEndingCash);

  // 2. stock_purchase over 30-day (4-week) horizon uses requested 6-week sellThrough rate (3 of 6 weeks inside horizon)
  const stockRes = simulateScenario(
    txs,
    [],
    [],
    AUDIT_BUSINESS,
    {
      horizonDays: 30,
      receivableCollectionRate: 85,
      monthlyRevenueGrowthPct: 0,
      monthlyExpenseVariancePct: 0,
    },
    {
      scenarioType: 'stock_purchase',
      amount: 600000,
      delayDays: 0,
      percentChange: 0,
      resaleUpliftPct: 20, // 720,000 total recovery over 6 weeks = 120,000/week
      sellThroughWeeks: 6,
    },
    '2026-11-24'
  );
  // Week 1: -600,000; Weeks 2, 3, 4: +120,000 * 3 = +360,000 -> net 4-week effect = -240,000
  assert.equal(stockRes.netCashImpact, -240000);
  assert.ok(stockRes.explanation.includes('3 of 6 recovery weeks'));

  // 3. delayed_receivable with delayDays = 0 produces 0 gap
  const zeroDelayRes = simulateScenario(
    txs,
    [],
    [],
    AUDIT_BUSINESS,
    {
      horizonDays: 30,
      receivableCollectionRate: 85,
      monthlyRevenueGrowthPct: 0,
      monthlyExpenseVariancePct: 0,
    },
    {
      scenarioType: 'delayed_receivable',
      amount: 300000,
      delayDays: 0,
      percentChange: 0,
    },
    '2026-11-24'
  );
  assert.equal(zeroDelayRes.scenarioMinCash, zeroDelayRes.baselineMinCash);
  assert.equal(zeroDelayRes.netCashImpact, 0);
});

test('Regression: Weekly Insight server context matches engine totals and excludes zero-remaining invoices', () => {
  const ledger: ScopedBusinessLedger = {
    business: AUDIT_BUSINESS,
    transactions: [
      makeTx({ id: 't1', date: '2026-11-10', type: 'income', amount: 300000 }),
      makeTx({ id: 't2', date: '2026-11-12', type: 'expense', amount: 120000, category: 'Haulage & Transport' }),
    ],
    receivables: [
      {
        id: 'r-zero-rem',
        businessId: AUDIT_BUSINESS.id,
        customerName: 'Fully Settled Status Lag',
        invoiceReference: 'INV-LAG',
        amount: 100000,
        amountPaid: 100000, // 0 remaining despite open status
        dueDate: '2026-11-15',
        status: 'open',
      },
      {
        id: 'r-open',
        businessId: AUDIT_BUSINESS.id,
        customerName: 'Open Customer',
        invoiceReference: 'INV-OPEN',
        amount: 250000,
        amountPaid: 50000,
        dueDate: '2026-11-30',
        status: 'partial',
      },
    ],
    payables: [],
    dataSource: 'firestore_scoped',
  };

  const weekly = buildWeeklyInsightServerContext({
    ledger,
    selectedPeriod: 'this_month',
    referenceToday: '2026-11-24',
  });
  const engineMetrics = calculateFinancialMetrics(
    ledger.transactions,
    ledger.receivables,
    ledger.payables,
    ledger.business,
    'this_month',
    '2026-11-24'
  );

  assert.equal(weekly.metrics.totalIncomeReceived, engineMetrics.totalMoneyReceived);
  assert.equal(weekly.metrics.totalExpensesSpent, engineMetrics.totalMoneySpent);
  assert.equal(weekly.metrics.recordedCashPosition, engineMetrics.recordedCashPosition);
  assert.equal(weekly.metrics.outstandingReceivables, engineMetrics.outstandingReceivables);
  assert.equal(weekly.openReceivables.length, 1);
  assert.equal(weekly.openReceivables[0].invoiceReference, 'INV-OPEN');

  const qa = buildQuestionFinancialContext({
    ledger,
    question: 'What is my cash balance and unpaid invoices this month?',
    selectedPeriod: 'this_month',
    referenceToday: '2026-11-24',
  });
  assert.equal(qa.insufficientData, false);

  // Verify conversational entry routes credit sale strictly to receivable, not cash income
  const creditCheck = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'receivable',
      amount: 180000,
      counterparty: 'Abuja Central Grocers',
      dueDate: '2026-12-05',
      description: 'Credit invoice for 20 cartons oil',
    },
    ledger,
    '2026-11-24'
  );
  assert.equal(creditCheck.draft.recordKind, 'receivable');
  assert.equal(creditCheck.validation.canSave, true);

  // Direct engine outstanding summary matches
  assert.equal(calculateOutstandingReceivables(ledger.receivables, '2026-11-24').totalMinor, 20000000);
  assert.equal(calculateOutstandingPayables(ledger.payables, '2026-11-24').totalMinor, 0);
  assert.equal(calculatePeriodComparison(ledger.transactions, [], [], ledger.business, 'this_month', '2026-11-24').currentIncomeMinor, 30000000);
});

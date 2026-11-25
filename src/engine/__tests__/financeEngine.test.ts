import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessDataCompleteness,
  calculateFinancialMetrics,
  calculateOutstandingPayables,
  calculateOutstandingReceivables,
  calculatePeriodComparison,
  detectTransactionAnomalies,
  formatMinorCurrency,
  isValidIsoDate,
  minorToMajor,
  parseToMinorUnits,
  subMinor,
  addMinor,
} from '../index';
import type { Business, Payable, Receivable, Transaction } from '../../types/finance';

const baseBusiness: Business = {
  id: 'biz-test-1',
  name: 'Kano Trade & Distribution Ltd.',
  businessType: 'wholesale_distribution',
  currency: 'NGN',
  openingCashBalance: 1000000, // ₦1,000,000.00
  reportingPeriod: 'this_month',
  ownedAccounts: ['Zenith Commercial Main', 'GTBank Operations', 'Petty Cash Vault'],
  lowCashThreshold: 500000,
  paymentTermsDays: 14,
  fiscalYearStartMonth: 1,
  isDemo: false,
};

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx-1',
    businessId: baseBusiness.id,
    date: '2026-11-10',
    description: 'Sample entry',
    amount: 100000,
    type: 'income',
    category: 'Wholesale Goods Sales',
    paymentMethod: 'Bank Transfer',
    account: 'Zenith Commercial Main',
    reference: 'REF-001',
    counterparty: 'Test Customer',
    status: 'valid',
    source: 'manual',
    notes: '',
    ...overrides,
  };
}

test('Minor-unit integer arithmetic avoids IEEE-754 floating-point drift', () => {
  const a = parseToMinorUnits(0.1);
  const b = parseToMinorUnits(0.2);
  assert.equal(a, 10);
  assert.equal(b, 20);
  assert.equal(addMinor(a!, b!), 30);
  assert.equal(minorToMajor(addMinor(a!, b!)), 0.3);

  const largeA = parseToMinorUnits('1234567.89');
  const largeB = parseToMinorUnits('987654.11');
  assert.equal(addMinor(largeA!, largeB!), 222222200);
  assert.equal(formatMinorCurrency(addMinor(largeA!, largeB!), 'NGN', true), '₦2,222,222.00');

  const diff = subMinor(parseToMinorUnits(100.05)!, parseToMinorUnits(99.96)!);
  assert.equal(diff, 9);
});

test('Rules 1-4: Recorded cash position, income, expenses, and net cash movement', () => {
  const txs: Transaction[] = [
    // Prior month (October)
    makeTx({ id: 't1', date: '2026-10-15', type: 'income', amount: 500000 }),
    makeTx({ id: 't2', date: '2026-10-20', type: 'expense', amount: 200000, category: 'Rent' }),
    // Current month (November)
    makeTx({ id: 't3', date: '2026-11-05', type: 'income', amount: 750000 }),
    makeTx({ id: 't4', date: '2026-11-12', type: 'expense', amount: 300000, category: 'Haulage' }),
  ];

  const metrics = calculateFinancialMetrics(txs, [], [], baseBusiness, 'this_month', '2026-11-24');

  // Prior period ending cash = 1,000,000 + 500,000 - 200,000 = 1,300,000
  assert.equal(metrics.periodOpeningCashBalance, 1300000);
  assert.equal(metrics.totalMoneyReceived, 750000);
  assert.equal(metrics.totalMoneySpent, 300000);
  assert.equal(metrics.netCashMovement, 450000);
  // Recorded cash position = 1,300,000 + 450,000 = 1,750,000
  assert.equal(metrics.recordedCashPosition, 1750000);
  assert.ok(metrics.derivations.recordedCashPosition.accountingNote.includes('not accounting profit'));
  assert.ok(metrics.derivations.netCashMovement.accountingNote.includes('not accrual profit'));
});

test('Rules 5-6: Outstanding receivables & payables handle partial payments and exclude paid/voided', () => {
  const receivables: Receivable[] = [
    {
      id: 'rec-1',
      businessId: baseBusiness.id,
      customerName: 'Eko Fresh Mart',
      invoiceReference: 'INV-101',
      amount: 500000,
      amountPaid: 150000, // 350,000 remaining, overdue
      dueDate: '2026-11-10',
      status: 'partial',
    },
    {
      id: 'rec-2',
      businessId: baseBusiness.id,
      customerName: 'Lekki Provisions',
      invoiceReference: 'INV-102',
      amount: 400000,
      amountPaid: 400000, // fully paid -> excluded
      dueDate: '2026-11-15',
      status: 'paid',
    },
    {
      id: 'rec-3',
      businessId: baseBusiness.id,
      customerName: 'Voided Order',
      invoiceReference: 'INV-103',
      amount: 900000,
      amountPaid: 0,
      dueDate: '2026-11-12',
      status: 'voided',
    },
    {
      id: 'rec-4',
      businessId: baseBusiness.id,
      customerName: 'Balogun Co-op',
      invoiceReference: 'INV-104',
      amount: 250000.55,
      amountPaid: 50000.05, // 200,000.50 remaining, not overdue
      dueDate: '2026-12-05',
      status: 'open',
    },
  ];

  const recSummary = calculateOutstandingReceivables(receivables, '2026-11-24');
  assert.equal(recSummary.openCount, 2);
  assert.equal(recSummary.excludedCount, 2);
  assert.equal(recSummary.totalMinor, 55000050);
  assert.equal(recSummary.overdueMinor, 35000000);

  const payables: Payable[] = [
    {
      id: 'pay-1',
      businessId: baseBusiness.id,
      supplierName: 'Premier Breweries',
      invoiceReference: 'BILL-201',
      amount: 800000,
      amountPaid: 300000, // 500,000 remaining
      dueDate: '2026-11-28',
      status: 'partial',
    },
    {
      id: 'pay-2',
      businessId: baseBusiness.id,
      supplierName: 'Paid Supplier',
      invoiceReference: 'BILL-202',
      amount: 200000,
      amountPaid: 200000,
      dueDate: '2026-11-05',
      status: 'paid',
    },
  ];

  const paySummary = calculateOutstandingPayables(payables, '2026-11-24');
  assert.equal(paySummary.openCount, 1);
  assert.equal(paySummary.totalMinor, 50000000);
});

test('Accounting Rules: Excludes internal transfers, voided/deleted, unpaid invoices, and duplicate invoice payments', () => {
  const receivables: Receivable[] = [
    {
      id: 'rec-open',
      businessId: baseBusiness.id,
      customerName: 'Unpaid Customer',
      invoiceReference: 'INV-900',
      amount: 600000,
      amountPaid: 200000,
      dueDate: '2026-11-30',
      status: 'partial',
    },
  ];

  const txs: Transaction[] = [
    // Valid sale
    makeTx({ id: 'tx-valid', date: '2026-11-02', type: 'income', amount: 300000, reference: 'SALE-1' }),
    // Linked invoice payment (counted once)
    makeTx({
      id: 'tx-inv-pay-1',
      date: '2026-11-08',
      type: 'income',
      amount: 200000,
      reference: 'INV-900',
      linkedInvoiceId: 'rec-open',
    }),
    // Duplicate invoice payment entry for same invoice/amount/date (must NOT be double-counted)
    makeTx({
      id: 'tx-inv-pay-dup',
      date: '2026-11-08',
      type: 'income',
      amount: 200000,
      reference: 'INV-900',
      linkedInvoiceId: null,
    }),
    // Transfer between two business-owned accounts (must NOT be income or expense)
    makeTx({
      id: 'tx-transfer',
      date: '2026-11-09',
      type: 'expense',
      amount: 400000,
      account: 'Zenith Commercial Main',
      counterparty: 'GTBank Operations',
      category: 'Internal Transfer',
    }),
    // Voided and deleted transactions (excluded)
    makeTx({ id: 'tx-voided', date: '2026-11-10', type: 'income', amount: 999999, status: 'voided' }),
    makeTx({ id: 'tx-deleted', date: '2026-11-11', type: 'expense', amount: 888888, status: 'deleted' }),
    // Unpaid pending transaction (excluded from cash received)
    makeTx({ id: 'tx-pending', date: '2026-11-12', type: 'income', amount: 500000, status: 'pending' }),
  ];

  const metrics = calculateFinancialMetrics(txs, receivables, [], baseBusiness, 'this_month', '2026-11-24');

  // Only tx-valid (300,000) + tx-inv-pay-1 (200,000) = 500,000 cash received
  assert.equal(metrics.totalMoneyReceived, 500000);
  // Transfer + deleted excluded -> 0 expenses
  assert.equal(metrics.totalMoneySpent, 0);
  // Unpaid invoice remaining = 600,000 - 200,000 = 400,000 (not counted in cash position)
  assert.equal(metrics.outstandingReceivables, 400000);
  assert.equal(metrics.recordedCashPosition, 1500000);
  assert.equal(metrics.excludedTransactionCount, 5);
});

test('Rule 7: Period comparisons match selected period against previous equivalent period', () => {
  const txs: Transaction[] = [
    // Oct 1 - Oct 24 (Previous equivalent span for Nov 1 - Nov 24)
    makeTx({ id: 'oct-1', date: '2026-10-05', type: 'income', amount: 1000000 }),
    makeTx({ id: 'oct-2', date: '2026-10-12', type: 'expense', amount: 400000, category: 'Diesel' }),
    // Oct 29 (outside Oct 1-24 equivalent span)
    makeTx({ id: 'oct-late', date: '2026-10-29', type: 'expense', amount: 900000, category: 'Rent' }),
    // Nov 1 - Nov 24
    makeTx({ id: 'nov-1', date: '2026-11-04', type: 'income', amount: 1200000 }),
    makeTx({ id: 'nov-2', date: '2026-11-14', type: 'expense', amount: 600000, category: 'Diesel' }),
  ];

  const comp = calculatePeriodComparison(txs, [], [], baseBusiness, 'this_month', '2026-11-24');
  assert.equal(comp.previousPeriod.startDate, '2026-10-01');
  assert.equal(comp.previousPeriod.endDate, '2026-10-24');
  assert.equal(comp.currentIncomeMinor, 120000000);
  assert.equal(comp.previousIncomeMinor, 100000000);
  assert.equal(comp.incomeDeltaPct, 20);
  assert.equal(comp.currentExpenseMinor, 60000000);
  assert.equal(comp.previousExpenseMinor, 40000000);
  assert.equal(comp.expenseDeltaPct, 50);
});

test('Rule 8: Detects duplicate transactions, large outliers, and period expense spikes without fraud claims', () => {
  const txs: Transaction[] = [
    // Normal baseline expenses
    makeTx({ id: 'e1', date: '2026-10-05', type: 'expense', amount: 100000, category: 'Haulage', counterparty: 'Haulage A' }),
    makeTx({ id: 'e2', date: '2026-10-10', type: 'expense', amount: 110000, category: 'Diesel', counterparty: 'Depot B' }),
    makeTx({ id: 'e3', date: '2026-10-15', type: 'expense', amount: 105000, category: 'Utilities', counterparty: 'Electric Co' }),
    makeTx({ id: 'e4', date: '2026-11-03', type: 'expense', amount: 108000, category: 'Utilities', counterparty: 'Electric Co' }),
    // Possible duplicate pair
    makeTx({ id: 'dup1', date: '2026-11-12', type: 'expense', amount: 120000, category: 'Diesel', counterparty: 'Apapa Fuel' }),
    makeTx({ id: 'dup2', date: '2026-11-12', type: 'expense', amount: 120000, category: 'Diesel', counterparty: 'Apapa Fuel' }),
    // Unusually large outlier & category spike
    makeTx({ id: 'big1', date: '2026-11-18', type: 'expense', amount: 950000, category: 'Haulage', counterparty: 'Special Freight' }),
  ];

  const anomalies = detectTransactionAnomalies(txs, [], [], baseBusiness, 'this_month', '2026-11-24');
  const kinds = new Set(anomalies.map((a) => a.kind));

  assert.ok(kinds.has('possible_duplicate'));
  assert.ok(kinds.has('unusually_large'));
  assert.ok(kinds.has('unexplained_change'));
  for (const a of anomalies) {
    assert.ok(a.disclaimer.toLowerCase().includes('review'));
  }
});

test('Edge cases: Invalid calendar dates and missing/NaN amounts are safely excluded without mutating source objects', () => {
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('2026-11-24'), true);

  const badDateTx = makeTx({ id: 'bad-date', date: '2026-02-30', amount: 500000 });
  const badAmtTx = makeTx({ id: 'bad-amt', date: '2026-11-15', amount: Number.NaN, category: '' });
  const goodTx = makeTx({ id: 'good', date: '2026-11-16', amount: 250000 });

  const metrics = calculateFinancialMetrics(
    [badDateTx, badAmtTx, goodTx],
    [],
    [],
    baseBusiness,
    'this_month',
    '2026-11-24'
  );

  // Source records must NOT be mutated
  assert.equal(badDateTx.date, '2026-02-30');
  assert.ok(Number.isNaN(badAmtTx.amount));

  // Only goodTx is included
  assert.equal(metrics.totalMoneyReceived, 250000);
  assert.equal(metrics.excludedTransactionCount, 2);

  const completeness = assessDataCompleteness([badDateTx, badAmtTx, goodTx], [], [], baseBusiness);
  assert.equal(completeness.isComplete, false);
  assert.ok(completeness.issueCount >= 3);
});

test('Scenario simulations never mutate ledger records and scale opex_change by active months', async () => {
  const { simulateScenario } = await import('../forecast');
  const oneMonthTxs: Transaction[] = [
    makeTx({ id: 'inc-1', date: '2026-11-05', type: 'income', amount: 600000 }),
    makeTx({
      id: 'exp-opex',
      date: '2026-11-10',
      type: 'expense',
      amount: 100000,
      category: 'Rent & Shop Lease',
    }),
  ];
  const beforeSnapshot = JSON.stringify(oneMonthTxs);
  const res = simulateScenario(
    oneMonthTxs,
    [],
    [],
    baseBusiness,
    {
      horizonDays: 60,
      receivableCollectionRate: 85,
      monthlyRevenueGrowthPct: 0,
      monthlyExpenseVariancePct: 0,
    },
    {
      scenarioType: 'opex_change',
      amount: 0,
      delayDays: 0,
      percentChange: 20,
    },
    '2026-11-24'
  );
  assert.equal(JSON.stringify(oneMonthTxs), beforeSnapshot);
  // 20% of ₦100,000 single-month opex = ₦20,000/month
  assert.ok(res.explanation.includes('20,000'));
  assert.ok(res.netCashImpact < 0);
});

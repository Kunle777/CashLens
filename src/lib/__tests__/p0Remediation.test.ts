import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { calculateFinancialMetrics } from '../../engine';
import { DEMO_BUSINESS_SETTINGS, DEMO_TRANSACTIONS } from '../../data/demoBusiness';
import {
  clearLocalBlankWorkspace,
  loadLocalBlankWorkspace,
  saveLocalBlankWorkspace,
  setLocalWorkspaceActiveMode,
  type StorageLike,
} from '../localWorkspaceStorage';
import {
  preparePayableSettlement,
  prepareReceivableSettlement,
  SETTLEMENT_PAYMENT_METHODS,
} from '../settlement';
import { decodeInvoiceIssueDateNotes, encodeInvoiceIssueDateNotes } from '../traceability';
import { TransactionFormModal } from '../../components/TransactionFormModal';
import { TransactionsPage } from '../../components/TransactionsPage';
import { CashFlowPage } from '../../components/CashFlowPage';
import { CreditRecordModal } from '../../components/CreditRecordModal';
import { SettlementModal } from '../../components/SettlementModal';
import { SettingsPage } from '../../components/SettingsPage';
import type { BusinessSettings, Payable, Receivable, Transaction } from '../../types/finance';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const TEST_BUSINESS: BusinessSettings = {
  id: 'local-preview-1732700000000',
  name: 'Kano Star Distributors',
  businessType: 'wholesale_distribution',
  currency: 'NGN',
  openingCashBalance: 500_000,
  reportingPeriod: 'all',
  ownedAccounts: ['Zenith Bank Main', 'Cash Register'],
  lowCashThreshold: 250_000,
  paymentTermsDays: 14,
  fiscalYearStartMonth: 1,
  isDemo: false,
};

test('1. Credit sales (unpaid receivables) never inflate cash received or cash position', () => {
  const unpaidReceivable: Receivable = {
    id: 'rec-credit-1',
    businessId: TEST_BUSINESS.id,
    customerName: 'Kaduna Mart Ltd',
    invoiceReference: 'INV-301',
    amount: 750_000,
    amountPaid: 0,
    issueDate: '2026-11-10',
    dueDate: '2026-11-24',
    status: 'open',
    notes: 'Credit wholesale dispatch',
  };

  const metricsBefore = calculateFinancialMetrics([], [], [], TEST_BUSINESS, 'all');
  const metricsWithCreditSale = calculateFinancialMetrics(
    [],
    [unpaidReceivable],
    [],
    TEST_BUSINESS,
    'all'
  );

  assert.equal(metricsWithCreditSale.totalMoneyReceived, 0);
  assert.equal(metricsWithCreditSale.recordedCashPosition, metricsBefore.recordedCashPosition);
  assert.equal(metricsWithCreditSale.recordedCashPosition, 500_000);
  assert.equal(metricsWithCreditSale.outstandingReceivables, 750_000);

  // Payment methods selectable for cash transactions exclude Credit Invoice
  assert.ok(!SETTLEMENT_PAYMENT_METHODS.includes('Credit Invoice' as never));
});

test('2. Partial and full receivable settlement updates receivable, creates linked income tx, and increases cash position', () => {
  const receivable: Receivable = {
    id: 'rec-100',
    businessId: TEST_BUSINESS.id,
    customerName: 'Bello Provisions',
    invoiceReference: 'INV-100',
    amount: 400_000,
    amountPaid: 0,
    issueDate: '2026-11-01',
    dueDate: '2026-11-15',
    status: 'open',
    notes: '',
  };

  const partial = prepareReceivableSettlement({
    receivable,
    input: {
      amount: 150_000,
      account: 'Cash Register',
      date: '2026-11-18',
      paymentMethod: 'Cash',
      notes: 'First part payment',
    },
    businessId: TEST_BUSINESS.id,
    ownedAccounts: TEST_BUSINESS.ownedAccounts,
    existingTransactions: [],
    transactionId: 'tx-rec-part-1',
  });

  assert.equal(partial.updatedReceivable.amountPaid, 150_000);
  assert.equal(partial.updatedReceivable.status, 'partial');
  assert.equal(partial.remainingAfter, 250_000);
  assert.equal(partial.paymentTransaction.type, 'income');
  assert.equal(partial.paymentTransaction.account, 'Cash Register');
  assert.equal(partial.paymentTransaction.paymentMethod, 'Cash');
  assert.equal(partial.paymentTransaction.linkedInvoiceId, receivable.id);

  const full = prepareReceivableSettlement({
    receivable: partial.updatedReceivable,
    input: {
      amount: 250_000,
      account: 'Zenith Bank Main',
      date: '2026-11-22',
      paymentMethod: 'Bank Transfer',
    },
    businessId: TEST_BUSINESS.id,
    ownedAccounts: TEST_BUSINESS.ownedAccounts,
    existingTransactions: [partial.paymentTransaction],
    transactionId: 'tx-rec-full-2',
  });

  assert.equal(full.updatedReceivable.amountPaid, 400_000);
  assert.equal(full.updatedReceivable.status, 'paid');
  assert.equal(full.remainingAfter, 0);

  const metrics = calculateFinancialMetrics(
    [partial.paymentTransaction, full.paymentTransaction],
    [full.updatedReceivable],
    [],
    TEST_BUSINESS,
    'all'
  );
  assert.equal(metrics.totalMoneyReceived, 400_000);
  assert.equal(metrics.recordedCashPosition, 900_000);
  assert.equal(metrics.outstandingReceivables, 0);
});

test('3. Partial and full payable settlement updates payable, creates linked expense tx, and reduces cash position', () => {
  const payable: Payable = {
    id: 'pay-200',
    businessId: TEST_BUSINESS.id,
    supplierName: 'Dangote Flour Depot',
    invoiceReference: 'BILL-200',
    amount: 300_000,
    amountPaid: 0,
    issueDate: '2026-11-05',
    dueDate: '2026-11-19',
    status: 'open',
    category: 'Inventory & Stock Purchase',
    notes: '',
  };

  const partial = preparePayableSettlement({
    payable,
    input: {
      amount: 120_000,
      account: 'Zenith Bank Main',
      date: '2026-11-12',
      paymentMethod: 'Bank Transfer',
    },
    businessId: TEST_BUSINESS.id,
    ownedAccounts: TEST_BUSINESS.ownedAccounts,
    existingTransactions: [],
    transactionId: 'tx-pay-part-1',
  });

  assert.equal(partial.updatedPayable.amountPaid, 120_000);
  assert.equal(partial.updatedPayable.status, 'partial');
  assert.equal(partial.paymentTransaction.type, 'expense');
  assert.equal(partial.paymentTransaction.category, 'Inventory & Stock Purchase');
  assert.equal(partial.paymentTransaction.account, 'Zenith Bank Main');
  assert.equal(partial.paymentTransaction.linkedInvoiceId, payable.id);

  const full = preparePayableSettlement({
    payable: partial.updatedPayable,
    input: {
      amount: 180_000,
      account: 'Cash Register',
      date: '2026-11-19',
      paymentMethod: 'Cash',
    },
    businessId: TEST_BUSINESS.id,
    ownedAccounts: TEST_BUSINESS.ownedAccounts,
    existingTransactions: [partial.paymentTransaction],
    transactionId: 'tx-pay-full-2',
  });

  assert.equal(full.updatedPayable.amountPaid, 300_000);
  assert.equal(full.updatedPayable.status, 'paid');

  const metrics = calculateFinancialMetrics(
    [partial.paymentTransaction, full.paymentTransaction],
    [],
    [full.updatedPayable],
    TEST_BUSINESS,
    'all'
  );
  assert.equal(metrics.totalMoneySpent, 300_000);
  assert.equal(metrics.recordedCashPosition, 200_000);
  assert.equal(metrics.outstandingPayables, 0);
});

test('4. Invalid settlement amounts (zero, negative, non-numeric, overpayment) are rejected safely', () => {
  const rec: Receivable = {
    id: 'rec-invalid-check',
    businessId: TEST_BUSINESS.id,
    customerName: 'Amina Stores',
    invoiceReference: 'INV-404',
    amount: 100_000,
    amountPaid: 40_000,
    dueDate: '2026-11-30',
    status: 'partial',
    notes: '',
  };

  const invalidCases: Array<[number | string, RegExp]> = [
    [0, /greater than zero/i],
    [-500, /greater than zero/i],
    ['abc', /greater than zero/i],
    [60_000.01, /cannot exceed the remaining balance/i],
  ];

  for (const [badAmount, pattern] of invalidCases) {
    assert.throws(
      () =>
        prepareReceivableSettlement({
          receivable: rec,
          input: {
            amount: badAmount,
            account: 'Zenith Bank Main',
            date: '2026-11-20',
            paymentMethod: 'Bank Transfer',
          },
          businessId: TEST_BUSINESS.id,
          ownedAccounts: TEST_BUSINESS.ownedAccounts,
          existingTransactions: [],
        }),
      pattern
    );
  }
});

test('5 & 6. Duplicate settlement attempts are blocked and chosen account is preserved', () => {
  const payable: Payable = {
    id: 'pay-dup-1',
    businessId: TEST_BUSINESS.id,
    supplierName: 'Ikeja Logistics',
    invoiceReference: 'BILL-88',
    amount: 200_000,
    amountPaid: 0,
    dueDate: '2026-11-28',
    status: 'open',
    category: 'Logistics & Delivery',
    notes: '',
  };

  // In-flight double-click lock blocks concurrent settlement
  assert.throws(
    () =>
      preparePayableSettlement({
        payable,
        input: {
          amount: 100_000,
          account: 'Cash Register',
          date: '2026-11-20',
          paymentMethod: 'Cash',
        },
        businessId: TEST_BUSINESS.id,
        ownedAccounts: TEST_BUSINESS.ownedAccounts,
        existingTransactions: [],
        inFlightIds: new Set([payable.id]),
      }),
    /already being recorded/i
  );

  // First settlement succeeds with chosen account "Cash Register"
  const first = preparePayableSettlement({
    payable,
    input: {
      amount: 100_000,
      account: 'Cash Register',
      date: '2026-11-20',
      paymentMethod: 'Cash',
    },
    businessId: TEST_BUSINESS.id,
    ownedAccounts: TEST_BUSINESS.ownedAccounts,
    existingTransactions: [],
    transactionId: 'tx-dup-1',
  });
  assert.equal(first.paymentTransaction.account, 'Cash Register');

  // Re-submitting identical active settlement signature (same invoice, date, amount, account) is blocked
  assert.throws(
    () =>
      preparePayableSettlement({
        payable: first.updatedPayable,
        input: {
          amount: 100_000,
          account: 'Cash Register',
          date: '2026-11-20',
          paymentMethod: 'Cash',
        },
        businessId: TEST_BUSINESS.id,
        ownedAccounts: TEST_BUSINESS.ownedAccounts,
        existingTransactions: [first.paymentTransaction],
      }),
    /already recorded/i
  );

  // Already-paid or voided bills cannot be settled again
  assert.throws(
    () =>
      preparePayableSettlement({
        payable: { ...payable, amountPaid: 200_000, status: 'paid' },
        input: {
          amount: 10_000,
          account: 'Zenith Bank Main',
          date: '2026-11-21',
          paymentMethod: 'Bank Transfer',
        },
        businessId: TEST_BUSINESS.id,
        ownedAccounts: TEST_BUSINESS.ownedAccounts,
        existingTransactions: [],
      }),
    /already fully settled/i
  );
});

test('7 & 8. Local blank workspace persists across refresh and strictly separates demo vs registered workspaces', () => {
  const storage = createMemoryStorage();

  const localTx: Transaction = {
    id: 'tx-local-1',
    businessId: TEST_BUSINESS.id,
    date: '2026-11-25',
    description: 'Walk-in cash sales',
    amount: 95_000,
    type: 'income',
    category: 'Wholesale Goods Sales',
    paymentMethod: 'Cash',
    account: 'Cash Register',
    reference: 'POS-99',
    counterparty: 'Walk-in Customer',
    status: 'valid',
    source: 'manual',
    notes: '',
  };

  // Demo and registered cloud business IDs are rejected from local blank persistence
  const demoSave = saveLocalBlankWorkspace(
    {
      activeWorkspaceMode: 'demo',
      business: DEMO_BUSINESS_SETTINGS,
      period: '30d',
      transactions: DEMO_TRANSACTIONS,
      receivables: [],
      payables: [],
      scenarios: [],
    },
    storage
  );
  assert.equal(demoSave.saved, false);

  const cloudSave = saveLocalBlankWorkspace(
    {
      activeWorkspaceMode: 'local_blank',
      business: { ...TEST_BUSINESS, id: 'biz-registered-123' },
      period: '30d',
      transactions: [],
      receivables: [],
      payables: [],
      scenarios: [],
    },
    storage
  );
  assert.equal(cloudSave.saved, false);

  // Valid local_blank workspace saves cleanly and filters foreign/demo records
  const saveOk = saveLocalBlankWorkspace(
    {
      activeWorkspaceMode: 'local_blank',
      business: TEST_BUSINESS,
      period: '90d',
      transactions: [
        localTx,
        { ...DEMO_TRANSACTIONS[0], businessId: DEMO_BUSINESS_SETTINGS.id },
      ],
      receivables: [
        {
          id: 'rec-local-1',
          businessId: TEST_BUSINESS.id,
          customerName: 'Local Buyer',
          invoiceReference: 'LOC-1',
          amount: 50_000,
          amountPaid: 0,
          issueDate: '2026-11-20',
          dueDate: '2026-12-04',
          status: 'open',
          notes: '',
        },
        {
          id: 'rec-foreign',
          businessId: 'biz-other',
          customerName: 'Foreign Buyer',
          invoiceReference: 'FOR-1',
          amount: 999_000,
          amountPaid: 0,
          dueDate: '2026-12-04',
          status: 'open',
          notes: '',
        },
      ],
      payables: [],
      scenarios: [],
    },
    storage
  );
  assert.equal(saveOk.saved, true);

  // Simulated browser reload loads only TEST_BUSINESS records
  const reloaded = loadLocalBlankWorkspace(storage);
  assert.ok(reloaded);
  assert.equal(reloaded.business.id, TEST_BUSINESS.id);
  assert.equal(reloaded.activeWorkspaceMode, 'local_blank');
  assert.equal(reloaded.period, '90d');
  assert.equal(reloaded.transactions.length, 1);
  assert.equal(reloaded.transactions[0].id, localTx.id);
  assert.equal(reloaded.receivables.length, 1);
  assert.equal(reloaded.receivables[0].id, 'rec-local-1');

  // Switching to Explore Demo flips activeWorkspaceMode without discarding local records
  setLocalWorkspaceActiveMode('demo', storage);
  const afterSwitchToDemo = loadLocalBlankWorkspace(storage);
  assert.ok(afterSwitchToDemo);
  assert.equal(afterSwitchToDemo.activeWorkspaceMode, 'demo');
  assert.equal(afterSwitchToDemo.transactions.length, 1);

  clearLocalBlankWorkspace(storage);
  assert.equal(loadLocalBlankWorkspace(storage), null);
});

test('9. Issue date traceability encoding stays within Firestore notes limit & mobile/P0 UI components render cleanly', () => {
  const encoded = encodeInvoiceIssueDateNotes('Payment due on delivery', '2026-11-03');
  const decoded = decodeInvoiceIssueDateNotes(encoded);
  assert.equal(decoded.issueDate, '2026-11-03');
  assert.equal(decoded.cleanNotes, 'Payment due on delivery');
  assert.ok(encoded.length <= 300);

  // TransactionFormModal hides Credit Invoice and shows Receivable redirect button
  const txModalHtml = renderToStaticMarkup(
    React.createElement(TransactionFormModal, {
      settings: TEST_BUSINESS,
      onClose: () => {},
      onSave: async () => {},
      onSwitchToReceivable: () => {},
    })
  );
  assert.ok(!txModalHtml.includes('>Credit Invoice<'));
  assert.ok(txModalHtml.includes('Record Credit Sale (Receivable)'));

  // CreditRecordModal renders manual Receivable & Payable form fields
  const creditModalHtml = renderToStaticMarkup(
    React.createElement(CreditRecordModal, {
      settings: TEST_BUSINESS,
      kind: 'receivable',
      referenceToday: '2026-11-26',
      onClose: () => {},
      onSaveReceivable: async () => {},
      onSavePayable: async () => {},
    })
  );
  assert.ok(creditModalHtml.includes('Add Customer Receivable (Unpaid Invoice)'));
  assert.ok(creditModalHtml.includes('Issue Date'));
  assert.ok(creditModalHtml.includes('Due Date'));

  // SettlementModal renders account, date, and payment method confirmation fields
  const settlementModalHtml = renderToStaticMarkup(
    React.createElement(SettlementModal, {
      settings: TEST_BUSINESS,
      kind: 'receivable',
      receivable: {
        id: 'rec-modal-1',
        businessId: TEST_BUSINESS.id,
        customerName: 'Bello Provisions',
        invoiceReference: 'INV-100',
        amount: 400_000,
        amountPaid: 100_000,
        dueDate: '2026-12-05',
        status: 'partial',
        notes: '',
      },
      defaultDate: '2026-11-26',
      onClose: () => {},
      onConfirm: async () => {},
    })
  );
  assert.ok(settlementModalHtml.includes('Record Customer Payment'));
  assert.ok(settlementModalHtml.includes('Zenith Bank Main'));
  assert.ok(settlementModalHtml.includes('Confirm &amp; Record Payment'));

  // TransactionsPage renders mobile cards and mobile bottom-sheet detail panel for selected transaction
  const sampleTx: Transaction = {
    id: 'tx-mob-1',
    businessId: TEST_BUSINESS.id,
    date: '2026-11-25',
    description: 'POS daily settlement',
    amount: 85_000,
    type: 'income',
    category: 'Wholesale Goods Sales',
    paymentMethod: 'POS Terminal',
    account: 'Zenith Bank Main',
    reference: 'POS-1',
    counterparty: 'Store Walk-In',
    status: 'valid',
    source: 'manual',
    notes: 'Verified slip',
  };
  const txPageHtml = renderToStaticMarkup(
    React.createElement(TransactionsPage, {
      settings: TEST_BUSINESS,
      transactions: [sampleTx],
      receivables: [],
      payables: [],
      period: 'all',
      activeTab: 'ledger',
      onChangeTab: () => {},
      reconciliationRecords: [],
      onConfirmReconcileMatch: async () => {},
      onDismissReconcileSuggestion: async () => {},
      onUndoReconciliation: async () => {},
      selectedTransaction: sampleTx,
      onSelectTransaction: () => {},
      onOpenAddModal: () => {},
      onOpenEditModal: () => {},
      onOpenImportModal: () => {},
      onOpenConversationalEntry: () => {},
      onDeleteTransaction: async () => {},
      onToggleVoidTransaction: async () => {},
    })
  );
  assert.ok(txPageHtml.includes('Transaction details for Store Walk-In'));
  assert.ok(txPageHtml.includes('Store Walk-In'));
  assert.ok(txPageHtml.includes('Verified slip'));

  // CashFlowPage includes manual Add Receivable / Add Payable controls and Record Payment buttons
  const cashFlowHtml = renderToStaticMarkup(
    React.createElement(CashFlowPage, {
      settings: TEST_BUSINESS,
      transactions: [sampleTx],
      receivables: [
        {
          id: 'r1',
          businessId: TEST_BUSINESS.id,
          customerName: 'Zainab Goods',
          invoiceReference: 'INV-Z1',
          amount: 120_000,
          amountPaid: 0,
          dueDate: '2026-12-05',
          status: 'open',
          notes: '',
        },
      ],
      payables: [],
      period: 'all',
      assumptions: {
        horizonDays: 60,
        receivableCollectionRate: 85,
        monthlyRevenueGrowthPct: 5,
        monthlyExpenseVariancePct: 0,
      },
      onChangeAssumptions: () => {},
      onRecordReceivablePayment: async () => {},
      onRecordPayablePayment: async () => {},
      onOpenAddReceivable: () => {},
      onOpenEditReceivable: () => {},
      onOpenAddPayable: () => {},
      onOpenEditPayable: () => {},
    })
  );
  assert.ok(cashFlowHtml.includes('Add Receivable'));
  assert.ok(cashFlowHtml.includes('Add Payable'));
  assert.ok(cashFlowHtml.includes('Record Payment'));
});

test('10. Opening balance represents cash BEFORE first recorded transaction and prevents historical import confusion', () => {
  const historicalTxs: Transaction[] = [
    {
      id: 'hist-1',
      businessId: TEST_BUSINESS.id,
      date: '2026-10-01',
      description: 'October customer inflow',
      amount: 300_000,
      type: 'income',
      category: 'Wholesale Goods Sales',
      paymentMethod: 'Bank Transfer',
      account: 'Zenith Bank Main',
      reference: 'BNK-1',
      counterparty: 'Client A',
      status: 'valid',
      source: 'csv_import',
      notes: '',
    },
    {
      id: 'hist-2',
      businessId: TEST_BUSINESS.id,
      date: '2026-10-15',
      description: 'October stock restock',
      amount: 100_000,
      type: 'expense',
      category: 'Inventory & Stock Purchase',
      paymentMethod: 'Bank Transfer',
      account: 'Zenith Bank Main',
      reference: 'BNK-2',
      counterparty: 'Supplier B',
      status: 'valid',
      source: 'csv_import',
      notes: '',
    },
  ];

  // If balance BEFORE Oct 1 was 500,000, net cash (+200,000) gives exact ending cash 700,000
  const metrics = calculateFinancialMetrics(historicalTxs, [], [], TEST_BUSINESS, 'all');
  assert.equal(metrics.netCashMovement, 200_000);
  assert.equal(metrics.recordedCashPosition, 700_000);

  // SettingsPage clearly labels Opening Cash Balance before first recorded transaction & historical import warning
  const settingsHtml = renderToStaticMarkup(
    React.createElement(SettingsPage, {
      settings: TEST_BUSINESS,
      isAuthenticated: false,
      onSaveSettings: async () => {},
      onResetDemo: () => {},
      onStartBlankWorkspace: async () => {},
    })
  );
  assert.ok(settingsHtml.includes('Before First Recorded Transaction'));
  assert.ok(settingsHtml.includes('Importing historical bank statements?'));
});

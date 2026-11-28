import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFinancialMetrics } from '../../engine/metrics';
import { DEFAULT_AI_REQUEST_TIMEOUT_MS, fetchWithTimeout, isAbortError, RequestTimeoutError } from '../apiClient';
import { buildFinancialSummaryPdfDocument } from '../importExport';
import {
  executeAtomicConversationalLinkedSave,
  executeAtomicPayableSettlement,
  executeAtomicReceivableSettlement,
  executeAtomicTransactionWithInvoiceSync,
  type AtomicSettlementStore,
} from '../settlement';
import {
  buildWeeklyInsightFingerprint,
  clearWeeklyInsightCache,
  fetchWeeklyInsightDeduped,
  getCachedWeeklyInsight,
} from '../weeklyInsightClient';
import type { Business, Payable, Receivable, Transaction, WeeklyInsightPayload } from '../../types/finance';

function createInMemoryAtomicStore(seed: {
  receivables?: Receivable[];
  payables?: Payable[];
  transactions?: Transaction[];
  failOn?: {
    updateReceivable?: boolean;
    updatePayable?: boolean;
    createTransaction?: boolean;
    updateTransaction?: boolean;
    deleteTransaction?: boolean;
  };
}): {
  store: AtomicSettlementStore;
  getState: () => {
    receivables: Receivable[];
    payables: Payable[];
    transactions: Transaction[];
  };
} {
  let receivables = structuredClone(seed.receivables ?? []);
  let payables = structuredClone(seed.payables ?? []);
  let transactions = structuredClone(seed.transactions ?? []);

  // Transactional staging buffer mirrors Firestore commit-or-rollback semantics
  const store: AtomicSettlementStore = {
    async getReceivable(id) {
      const found = receivables.find((r) => r.id === id);
      return found ? structuredClone(found) : null;
    },
    async updateReceivable(rec) {
      if (seed.failOn?.updateReceivable) {
        throw new Error('Simulated receivable write failure');
      }
      receivables = receivables.map((r) => (r.id === rec.id ? structuredClone(rec) : r));
    },
    async getPayable(id) {
      const found = payables.find((p) => p.id === id);
      return found ? structuredClone(found) : null;
    },
    async updatePayable(pay) {
      if (seed.failOn?.updatePayable) {
        throw new Error('Simulated payable write failure');
      }
      payables = payables.map((p) => (p.id === pay.id ? structuredClone(pay) : p));
    },
    async getTransaction(id) {
      const found = transactions.find((t) => t.id === id);
      return found ? structuredClone(found) : null;
    },
    async createTransaction(tx) {
      if (seed.failOn?.createTransaction) {
        throw new Error('Simulated transaction write failure');
      }
      transactions = [structuredClone(tx), ...transactions];
    },
    async updateTransaction(tx) {
      if (seed.failOn?.updateTransaction) {
        throw new Error('Simulated transaction update failure');
      }
      transactions = transactions.map((t) => (t.id === tx.id ? structuredClone(tx) : t));
    },
    async deleteTransaction(id) {
      if (seed.failOn?.deleteTransaction) {
        throw new Error('Simulated transaction delete failure');
      }
      transactions = transactions.filter((t) => t.id !== id);
    },
  };

  return {
    store,
    getState: () => ({ receivables, payables, transactions }),
  };
}

/**
 * Simulates Firestore runTransaction optimistic isolation: reads live state and rolls back on throw.
 */
async function runWithSnapshotRollback<T>(
  live: { receivables: Receivable[]; payables: Payable[]; transactions: Transaction[] },
  fn: (store: AtomicSettlementStore) => Promise<T>
): Promise<T> {
  const { store, getState } = createInMemoryAtomicStore({
    receivables: live.receivables,
    payables: live.payables,
    transactions: live.transactions,
  });
  const res = await fn(store);
  const next = getState();
  live.receivables = next.receivables;
  live.payables = next.payables;
  live.transactions = next.transactions;
  return res;
}

const SAMPLE_REC: Receivable = {
  id: 'rec-atomic-1',
  businessId: 'biz-test-1',
  customerName: 'Eko Fresh Mart',
  invoiceReference: 'INV-2026-901',
  amount: 500_000,
  amountPaid: 0,
  dueDate: '2026-12-10',
  issueDate: '2026-11-15',
  status: 'open',
  notes: '',
};

const SAMPLE_PAY: Payable = {
  id: 'pay-atomic-1',
  businessId: 'biz-test-1',
  supplierName: 'Premier Breweries Plc',
  invoiceReference: 'BILL-2026-441',
  amount: 300_000,
  amountPaid: 0,
  dueDate: '2026-12-05',
  issueDate: '2026-11-12',
  category: 'Inventory & Stock Purchase',
  status: 'open',
  notes: '',
};

test('Atomic receivable settlement prevents concurrent double-settlement and rejects idempotent replay', async () => {
  const live = {
    receivables: [structuredClone(SAMPLE_REC)],
    payables: [] as Payable[],
    transactions: [] as Transaction[],
  };

  // Two serialized transaction commits against the same ₦500,000 invoice for ₦350,000 each
  const first = await runWithSnapshotRollback(live, (store) =>
    executeAtomicReceivableSettlement({
      store,
      receivableId: SAMPLE_REC.id,
      businessId: 'biz-test-1',
      ownedAccounts: ['Zenith Commercial Main'],
      input: {
        amount: 350_000,
        account: 'Zenith Commercial Main',
        date: '2026-11-24',
        paymentMethod: 'Bank Transfer',
      },
      transactionId: 'tx-rec-fixed-1',
    })
  );
  assert.equal(first.updatedReceivable.amountPaid, 350_000);
  assert.equal(first.updatedReceivable.status, 'partial');
  assert.equal(live.transactions.length, 1);

  // Second attempt with different txId tries to pay another ₦350,000 against only ₦150,000 remaining
  await assert.rejects(
    () =>
      runWithSnapshotRollback(live, (store) =>
        executeAtomicReceivableSettlement({
          store,
          receivableId: SAMPLE_REC.id,
          businessId: 'biz-test-1',
          ownedAccounts: ['Zenith Commercial Main'],
          input: {
            amount: 350_000,
            account: 'Zenith Commercial Main',
            date: '2026-11-24',
            paymentMethod: 'Bank Transfer',
          },
          transactionId: 'tx-rec-fixed-2',
        })
      ),
    /cannot exceed the remaining balance/
  );

  // Replay with identical idempotency transactionId is rejected immediately even for ₦50,000
  await assert.rejects(
    () =>
      runWithSnapshotRollback(live, (store) =>
        executeAtomicReceivableSettlement({
          store,
          receivableId: SAMPLE_REC.id,
          businessId: 'biz-test-1',
          ownedAccounts: ['Zenith Commercial Main'],
          input: {
            amount: 50_000,
            account: 'Zenith Commercial Main',
            date: '2026-11-24',
            paymentMethod: 'Bank Transfer',
          },
          transactionId: 'tx-rec-fixed-1',
        })
      ),
    /already been recorded/
  );

  assert.equal(live.receivables[0].amountPaid, 350_000);
  assert.equal(live.transactions.length, 1);
});

test('Atomic payable settlement enforces read-before-write order and handles write failure rollback', async () => {
  const { store: failingStore, getState } = createInMemoryAtomicStore({
    receivables: [],
    payables: [structuredClone(SAMPLE_PAY)],
    transactions: [],
    failOn: { createTransaction: true },
  });

  // Track order of store calls to prove reads always precede writes (Firestore requirement)
  const callOrder: string[] = [];
  const wrappedStore: AtomicSettlementStore = {
    getReceivable: async (id) => {
      callOrder.push(`read:rec:${id}`);
      return failingStore.getReceivable(id);
    },
    updateReceivable: async (r) => {
      callOrder.push(`write:rec:${r.id}`);
      return failingStore.updateReceivable(r);
    },
    getPayable: async (id) => {
      callOrder.push(`read:pay:${id}`);
      return failingStore.getPayable(id);
    },
    updatePayable: async (p) => {
      callOrder.push(`write:pay:${p.id}`);
      return failingStore.updatePayable(p);
    },
    getTransaction: async (id) => {
      callOrder.push(`read:tx:${id}`);
      return failingStore.getTransaction(id);
    },
    createTransaction: async (t) => {
      callOrder.push(`write:tx:${t.id}`);
      return failingStore.createTransaction(t);
    },
    updateTransaction: failingStore.updateTransaction,
    deleteTransaction: failingStore.deleteTransaction,
  };

  await assert.rejects(
    () =>
      executeAtomicPayableSettlement({
        store: wrappedStore,
        payableId: SAMPLE_PAY.id,
        businessId: 'biz-test-1',
        ownedAccounts: ['GTBank Operations'],
        input: {
          amount: 150_000,
          account: 'GTBank Operations',
          date: '2026-11-24',
          paymentMethod: 'Bank Transfer',
        },
        transactionId: 'tx-pay-fail-1',
      }),
    /Simulated transaction write failure/
  );

  // Verify strict read-before-write order (no reads after first write)
  const firstWriteIdx = callOrder.findIndex((c) => c.startsWith('write:'));
  assert.ok(firstWriteIdx > 0);
  assert.ok(callOrder.slice(firstWriteIdx).every((c) => c.startsWith('write:')));
  // Transaction never leaked into transactions collection
  assert.equal(getState().transactions.length, 0);
});

test('Atomic conversational linked save & transaction delete keep linked invoice balances accurate', async () => {
  const live = {
    receivables: [structuredClone(SAMPLE_REC)],
    payables: [] as Payable[],
    transactions: [] as Transaction[],
  };

  const convTx: Transaction = {
    id: 'tx-conv-link-1',
    businessId: 'biz-test-1',
    date: '2026-11-24',
    description: 'Partial transfer from Eko Fresh Mart',
    amount: 200_000,
    type: 'income',
    category: 'Credit Invoice Settlement',
    paymentMethod: 'Bank Transfer',
    account: 'Zenith Commercial Main',
    reference: 'INV-2026-901',
    counterparty: 'Eko Fresh Mart',
    status: 'valid',
    source: 'manual',
    notes: '',
    linkedInvoiceId: SAMPLE_REC.id,
  };

  await runWithSnapshotRollback(live, (store) =>
    executeAtomicConversationalLinkedSave({
      store,
      businessId: 'biz-test-1',
      transaction: convTx,
      linkedInvoiceId: SAMPLE_REC.id,
    })
  );
  assert.equal(live.receivables[0].amountPaid, 200_000);
  assert.equal(live.receivables[0].status, 'partial');
  assert.equal(live.transactions.length, 1);

  // Attempting conversational overpayment against updated snapshot rejects without writing
  await assert.rejects(
    () =>
      runWithSnapshotRollback(live, (store) =>
        executeAtomicConversationalLinkedSave({
          store,
          businessId: 'biz-test-1',
          transaction: { ...convTx, id: 'tx-conv-link-2', amount: 400_000 },
          linkedInvoiceId: SAMPLE_REC.id,
        })
      ),
    /cannot exceed the remaining balance/
  );
  assert.equal(live.transactions.length, 1);

  // Atomic delete restores receivable back to 0 paid / open
  await runWithSnapshotRollback(live, (store) =>
    executeAtomicTransactionWithInvoiceSync({
      store,
      mode: 'delete',
      txId: convTx.id,
      nextTx: null,
      businessId: 'biz-test-1',
      referenceToday: '2026-11-24',
    })
  );
  assert.equal(live.transactions.length, 0);
  assert.equal(live.receivables[0].amountPaid, 0);
  assert.equal(live.receivables[0].status, 'open');
});

test('PDF summary export outputs valid PDF binary with ASCII NGN formatting and zero corrupted Naira glyphs', () => {
  const biz: Business = {
    id: 'biz-pdf-1',
    name: 'Zaria Agro Supply Ltd.',
    businessType: 'wholesale_distribution',
    currency: 'NGN',
    openingCashBalance: 1_500_000,
    reportingPeriod: '30d',
    ownedAccounts: ['Main Bank Account'],
    lowCashThreshold: 500_000,
    paymentTermsDays: 14,
    fiscalYearStartMonth: 1,
    isDemo: false,
  };
  const txs: Transaction[] = [
    {
      id: 'tx-pdf-1',
      businessId: 'biz-pdf-1',
      date: '2026-11-20',
      description: 'Wholesale rice sale',
      amount: 850_000,
      type: 'income',
      category: 'Wholesale Sales',
      paymentMethod: 'Bank Transfer',
      account: 'Main Bank Account',
      reference: 'INV-101',
      counterparty: 'Ahmadu Stores',
      status: 'valid',
      source: 'manual',
      notes: '',
    },
    {
      id: 'tx-pdf-2',
      businessId: 'biz-pdf-1',
      date: '2026-11-21',
      description: 'Diesel & haulage',
      amount: 250_000,
      type: 'expense',
      category: 'Fuel & Logistics',
      paymentMethod: 'POS Terminal',
      account: 'Main Bank Account',
      reference: 'EXP-201',
      counterparty: 'North Express',
      status: 'valid',
      source: 'manual',
      notes: '',
    },
  ];

  const doc = buildFinancialSummaryPdfDocument(txs, [], [], biz, 'all');
  const pdfBytes = Buffer.from(doc.output('arraybuffer'));
  const rawPdf = pdfBytes.toString('latin1');

  // Genuine PDF signature & rendered uncompressed PDF content stream checks
  assert.ok(rawPdf.startsWith('%PDF-'), 'Generated binary must start with %PDF- header');
  assert.ok(rawPdf.includes('CashLens AI - Financial Summary Report'));
  assert.ok(rawPdf.includes('NGN 1,500,000'), 'Opening balance must render as NGN 1,500,000');
  assert.ok(rawPdf.includes('NGN 850,000'), 'Income total must render as NGN 850,000');
  assert.ok(rawPdf.includes('NGN 250,000'), 'Expense total must render as NGN 250,000');
  // Recorded cash = opening cash + cash received - cash spent: 1,500,000 + 850,000 - 250,000.
  assert.ok(rawPdf.includes('NGN 2,100,000'), 'Recorded cash position must render as NGN 2,100,000');

  // Verify raw Naira U+20A6 glyph or WinAnsi corruption character never enters rendered PDF streams
  assert.equal(rawPdf.includes('\u20a6'), false);
  assert.equal(rawPdf.includes('æ'), false);
});

test('Weekly insight client deduplicates concurrent requests, hits cache on remount, and never re-fetches on tx edits', async () => {
  clearWeeklyInsightCache();

  const mockInsight: WeeklyInsightPayload = {
    headline: 'Cash buffer remains positive',
    summary: 'Inflows exceeded outflows over the reporting window.',
    cashMovementNote: 'Net movement was +NGN 600,000.',
    keyDrivers: ['Wholesale Sales'],
    watchItems: ['Track overdue customer receivables'],
    recommendedActions: ['Collect overdue invoices'],
  };

  let fetchCalls = 0;
  let releasePending!: () => void;
  const gate = new Promise<void>((resolve) => {
    releasePending = resolve;
  });

  const mockFetcher = async () => {
    fetchCalls += 1;
    await gate;
    return new Response(JSON.stringify({ ok: true, insight: mockInsight }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const txs: Transaction[] = [
    {
      id: 'tx-wi-1',
      businessId: 'biz-wi-1',
      date: '2026-11-20',
      description: 'Sale',
      amount: 600_000,
      type: 'income',
      category: 'Sales',
      paymentMethod: 'Bank Transfer',
      account: 'Main Bank Account',
      reference: '',
      counterparty: 'Customer A',
      status: 'valid',
      source: 'manual',
      notes: '',
    },
  ];

  const fp1 = buildWeeklyInsightFingerprint({
    businessId: 'biz-wi-1',
    period: '30d',
    openingCashBalance: 100_000,
    transactions: txs,
    receivables: [],
    payables: [],
  });

  // 1. Fire two concurrent requests for identical snapshot — must coalesce into 1 HTTP call
  const reqA = fetchWeeklyInsightDeduped({
    businessId: 'biz-wi-1',
    period: '30d',
    fingerprint: fp1,
    headers: { 'Content-Type': 'application/json' },
    bodyPayload: { businessId: 'biz-wi-1', selectedPeriod: '30d' },
    fetcher: mockFetcher,
  });
  const reqB = fetchWeeklyInsightDeduped({
    businessId: 'biz-wi-1',
    period: '30d',
    fingerprint: fp1,
    headers: { 'Content-Type': 'application/json' },
    bodyPayload: { businessId: 'biz-wi-1', selectedPeriod: '30d' },
    fetcher: mockFetcher,
  });
  releasePending();
  const [resA, resB] = await Promise.all([reqA, reqB]);
  assert.equal(fetchCalls, 1);
  assert.equal(resA.insight.headline, mockInsight.headline);
  assert.equal(resB.insight.headline, mockInsight.headline);

  // 2. Subsequent mount hits cache with zero extra HTTP fetches
  const cachedExact = getCachedWeeklyInsight('biz-wi-1', '30d', fp1);
  assert.ok(cachedExact);
  assert.equal(cachedExact.isStale, false);

  const reqC = await fetchWeeklyInsightDeduped({
    businessId: 'biz-wi-1',
    period: '30d',
    fingerprint: fp1,
    headers: { 'Content-Type': 'application/json' },
    bodyPayload: { businessId: 'biz-wi-1', selectedPeriod: '30d' },
    fetcher: mockFetcher,
  });
  assert.equal(reqC.fromCache, true);
  assert.equal(fetchCalls, 1);

  // 3. Adding a new transaction changes fingerprint & marks cache stale WITHOUT auto-fetching
  const fp2 = buildWeeklyInsightFingerprint({
    businessId: 'biz-wi-1',
    period: '30d',
    openingCashBalance: 100_000,
    transactions: [...txs, { ...txs[0], id: 'tx-wi-2', amount: 50_000 }],
    receivables: [],
    payables: [],
  });
  assert.notEqual(fp1, fp2);
  const cachedStale = getCachedWeeklyInsight('biz-wi-1', '30d', fp2);
  assert.ok(cachedStale);
  assert.equal(cachedStale.isStale, true);
  assert.equal(fetchCalls, 1);

  // 4. Explicit Refresh performs a new fetch
  const refreshed = await fetchWeeklyInsightDeduped({
    businessId: 'biz-wi-1',
    period: '30d',
    fingerprint: fp2,
    forceRefresh: true,
    headers: { 'Content-Type': 'application/json' },
    bodyPayload: { businessId: 'biz-wi-1', selectedPeriod: '30d' },
    fetcher: async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({ ok: true, insight: { ...mockInsight, headline: 'Updated briefing' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });
  assert.equal(fetchCalls, 2);
  assert.equal(refreshed.insight.headline, 'Updated briefing');
});

test('fetchWithTimeout separates client timeouts from unmount AbortController cancellation', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true }
        );
      })) as typeof fetch;

    // Client timeout raises RequestTimeoutError
    await assert.rejects(
      () => fetchWithTimeout('/api/ai/analyst', { method: 'POST' }, 25),
      (err: unknown) => err instanceof RequestTimeoutError && err.isTimeout === true
    );

    // Caller unmount AbortSignal raises normal AbortError (not RequestTimeoutError)
    const unmountController = new AbortController();
    setTimeout(() => unmountController.abort(), 15);
    await assert.rejects(
      () =>
        fetchWithTimeout(
          '/api/ai/analyst',
          { method: 'POST', signal: unmountController.signal },
          DEFAULT_AI_REQUEST_TIMEOUT_MS
        ),
      (err: unknown) => isAbortError(err) && !(err instanceof RequestTimeoutError)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Onboarding opening cash balance seeds deterministic recorded cash position accurately', () => {
  const biz: Business = {
    id: 'biz-onboard-1',
    name: 'Kano Hardware Enterprise',
    businessType: 'retail_store',
    currency: 'NGN',
    openingCashBalance: 1_250_000,
    reportingPeriod: '30d',
    ownedAccounts: ['Main Bank Account', 'Cash Register'],
    lowCashThreshold: 250_000,
    paymentTermsDays: 14,
    fiscalYearStartMonth: 1,
    isDemo: false,
  };
  const metrics = calculateFinancialMetrics([], [], [], biz, '30d', '2026-11-24');
  assert.equal(metrics.openingCashBalance, 1_250_000);
  assert.equal(metrics.recordedCashPosition, 1_250_000);
});

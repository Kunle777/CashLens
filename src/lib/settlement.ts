import { addMinor, minorToMajor, parseToMinorUnits, subMinor } from '../engine/money.ts';
import { isValidIsoDate } from '../engine/validation.ts';
import {
  BLUEPRINT_LIMITS,
  type Payable,
  type PaymentMethod,
  type Receivable,
  type Transaction,
} from '../types/finance.ts';

export const SETTLEMENT_PAYMENT_METHODS: PaymentMethod[] = [
  'Bank Transfer',
  'POS Terminal',
  'Cash',
  'Cheque',
];

export interface SettlementInput {
  amount: number | string;
  account: string;
  date: string;
  paymentMethod: PaymentMethod;
  notes?: string;
}

export interface PreparedReceivableSettlement {
  updatedReceivable: Receivable;
  paymentTransaction: Transaction;
  settledAmount: number;
  remainingAfter: number;
}

export interface PreparedPayableSettlement {
  updatedPayable: Payable;
  paymentTransaction: Transaction;
  settledAmount: number;
  remainingAfter: number;
}

function validateCommonSettlementInput(
  input: SettlementInput,
  remainingMinor: number,
  ownedAccounts: string[]
): {
  payMinor: number;
  cleanAccount: string;
  cleanDate: string;
  paymentMethod: PaymentMethod;
} {
  if (!isValidIsoDate(input.date)) {
    throw new Error('Enter a valid payment date (YYYY-MM-DD).');
  }
  const cleanDate = input.date.trim();

  const cleanAccount =
    (input.account || '').trim().slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT) ||
    ownedAccounts[0] ||
    '';
  if (!cleanAccount) {
    throw new Error('Select the business account used for this payment.');
  }

  if (!SETTLEMENT_PAYMENT_METHODS.includes(input.paymentMethod)) {
    throw new Error(
      'Select a completed payment method (Bank Transfer, POS Terminal, Cash, or Cheque).'
    );
  }

  const payMinor = parseToMinorUnits(input.amount);
  if (payMinor === null || payMinor <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  if (payMinor > remainingMinor) {
    throw new Error(
      `Payment amount (${minorToMajor(payMinor).toLocaleString()}) cannot exceed the remaining balance (${minorToMajor(remainingMinor).toLocaleString()}).`
    );
  }

  return {
    payMinor,
    cleanAccount,
    cleanDate,
    paymentMethod: input.paymentMethod,
  };
}

function hasDuplicateSettlementTransaction(
  existingTransactions: Transaction[],
  invoiceId: string,
  txType: 'income' | 'expense',
  date: string,
  payMinor: number,
  account: string
): boolean {
  const normAccount = account.trim().toLowerCase();
  return existingTransactions.some((tx) => {
    if (tx.status === 'voided' || tx.status === 'deleted') return false;
    if (tx.linkedInvoiceId !== invoiceId || tx.type !== txType) return false;
    if (tx.date !== date) return false;
    if ((tx.account || '').trim().toLowerCase() !== normAccount) return false;
    return parseToMinorUnits(tx.amount) === payMinor;
  });
}

export function prepareReceivableSettlement(params: {
  receivable: Receivable;
  input: SettlementInput;
  businessId: string;
  ownedAccounts: string[];
  existingTransactions: Transaction[];
  inFlightIds?: Set<string>;
  transactionId?: string;
}): PreparedReceivableSettlement {
  const { receivable, input, businessId, ownedAccounts, existingTransactions, inFlightIds } = params;

  if (inFlightIds?.has(receivable.id)) {
    throw new Error('A settlement for this customer invoice is already being recorded.');
  }
  if (receivable.status === 'voided') {
    throw new Error('Voided invoices cannot be settled.');
  }

  const totalMinor = parseToMinorUnits(receivable.amount) ?? 0;
  const paidMinor = parseToMinorUnits(receivable.amountPaid) ?? 0;
  const remainingMinor = subMinor(totalMinor, paidMinor);

  if (receivable.status === 'paid' || remainingMinor <= 0) {
    throw new Error('This customer invoice is already fully settled.');
  }

  const { payMinor, cleanAccount, cleanDate, paymentMethod } = validateCommonSettlementInput(
    input,
    remainingMinor,
    ownedAccounts
  );

  if (
    hasDuplicateSettlementTransaction(
      existingTransactions,
      receivable.id,
      'income',
      cleanDate,
      payMinor,
      cleanAccount
    )
  ) {
    throw new Error(
      `A customer payment of ${minorToMajor(payMinor).toLocaleString()} to ${cleanAccount} on ${cleanDate} was already recorded for this invoice.`
    );
  }

  const nextPaidMinor = addMinor(paidMinor, payMinor);
  const nextRemainingMinor = subMinor(totalMinor, nextPaidMinor);

  const updatedReceivable: Receivable = {
    ...receivable,
    businessId,
    amountPaid: minorToMajor(nextPaidMinor),
    status: nextRemainingMinor <= 0 ? 'paid' : 'partial',
  };

  const refLabel = receivable.invoiceReference || receivable.id;
  const customNote = (input.notes || '').trim();
  const paymentTransaction: Transaction = {
    id:
      params.transactionId ||
      `tx-rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    businessId,
    date: cleanDate,
    description: `Invoice settlement received for ${refLabel}`,
    amount: minorToMajor(payMinor),
    type: 'income',
    category: 'Credit Invoice Settlement',
    paymentMethod,
    account: cleanAccount,
    reference: (receivable.invoiceReference || '').slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
    counterparty: receivable.customerName.slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY),
    status: 'valid',
    source: 'manual',
    notes: (customNote || `Linked payment for receivable ${refLabel}`).slice(
      0,
      BLUEPRINT_LIMITS.MAX_NOTES
    ),
    linkedInvoiceId: receivable.id,
  };

  return {
    updatedReceivable,
    paymentTransaction,
    settledAmount: minorToMajor(payMinor),
    remainingAfter: minorToMajor(Math.max(0, nextRemainingMinor)),
  };
}

export function preparePayableSettlement(params: {
  payable: Payable;
  input: SettlementInput;
  businessId: string;
  ownedAccounts: string[];
  existingTransactions: Transaction[];
  inFlightIds?: Set<string>;
  transactionId?: string;
}): PreparedPayableSettlement {
  const { payable, input, businessId, ownedAccounts, existingTransactions, inFlightIds } = params;

  if (inFlightIds?.has(payable.id)) {
    throw new Error('A settlement for this supplier bill is already being recorded.');
  }
  if (payable.status === 'voided') {
    throw new Error('Voided supplier bills cannot be settled.');
  }

  const totalMinor = parseToMinorUnits(payable.amount) ?? 0;
  const paidMinor = parseToMinorUnits(payable.amountPaid) ?? 0;
  const remainingMinor = subMinor(totalMinor, paidMinor);

  if (payable.status === 'paid' || remainingMinor <= 0) {
    throw new Error('This supplier bill is already fully settled.');
  }

  const { payMinor, cleanAccount, cleanDate, paymentMethod } = validateCommonSettlementInput(
    input,
    remainingMinor,
    ownedAccounts
  );

  if (
    hasDuplicateSettlementTransaction(
      existingTransactions,
      payable.id,
      'expense',
      cleanDate,
      payMinor,
      cleanAccount
    )
  ) {
    throw new Error(
      `A supplier payment of ${minorToMajor(payMinor).toLocaleString()} from ${cleanAccount} on ${cleanDate} was already recorded for this bill.`
    );
  }

  const nextPaidMinor = addMinor(paidMinor, payMinor);
  const nextRemainingMinor = subMinor(totalMinor, nextPaidMinor);

  const updatedPayable: Payable = {
    ...payable,
    businessId,
    amountPaid: minorToMajor(nextPaidMinor),
    status: nextRemainingMinor <= 0 ? 'paid' : 'partial',
  };

  const refLabel = payable.invoiceReference || payable.id;
  const customNote = (input.notes || '').trim();
  const paymentTransaction: Transaction = {
    id:
      params.transactionId ||
      `tx-pay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    businessId,
    date: cleanDate,
    description: `Supplier bill payment for ${refLabel}`,
    amount: minorToMajor(payMinor),
    type: 'expense',
    category: (payable.category || 'Inventory & Stock Purchase').slice(
      0,
      BLUEPRINT_LIMITS.MAX_CATEGORY
    ),
    paymentMethod,
    account: cleanAccount,
    reference: (payable.invoiceReference || '').slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
    counterparty: payable.supplierName.slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY),
    status: 'valid',
    source: 'manual',
    notes: (customNote || `Linked settlement for payable ${refLabel}`).slice(
      0,
      BLUEPRINT_LIMITS.MAX_NOTES
    ),
    linkedInvoiceId: payable.id,
  };

  return {
    updatedPayable,
    paymentTransaction,
    settledAmount: minorToMajor(payMinor),
    remainingAfter: minorToMajor(Math.max(0, nextRemainingMinor)),
  };
}

/**
 * Reconciles linked Receivable or Payable paid totals and statuses whenever a
 * settlement transaction is edited, voided, restored, or deleted.
 */
export function reconcileLinkedInvoiceOnTransactionChange(params: {
  prevTx: Transaction | null;
  nextTx: Transaction | null;
  receivables: Receivable[];
  payables: Payable[];
  referenceToday: string;
}): {
  updatedReceivables: Receivable[];
  updatedPayables: Payable[];
} {
  const { prevTx, nextTx, receivables, payables, referenceToday } = params;
  const updatedReceivables: Receivable[] = [];
  const updatedPayables: Payable[] = [];

  const candidateIds = new Set<string>();
  if (prevTx?.linkedInvoiceId) candidateIds.add(prevTx.linkedInvoiceId);
  if (nextTx?.linkedInvoiceId) candidateIds.add(nextTx.linkedInvoiceId);
  if (candidateIds.size === 0) {
    return { updatedReceivables, updatedPayables };
  }

  const getActiveMinor = (
    tx: Transaction | null,
    invoiceId: string,
    expectedType: 'income' | 'expense'
  ): number => {
    if (!tx) return 0;
    if (tx.linkedInvoiceId !== invoiceId || tx.type !== expectedType) return 0;
    if (tx.isInternalTransfer) return 0;
    if (tx.status === 'voided' || tx.status === 'deleted' || tx.status === 'pending') return 0;
    return Math.max(0, parseToMinorUnits(tx.amount) ?? 0);
  };

  for (const invoiceId of candidateIds) {
    const rec = receivables.find((r) => r.id === invoiceId);
    if (rec) {
      const prevMinor = getActiveMinor(prevTx, invoiceId, 'income');
      const nextMinor = getActiveMinor(nextTx, invoiceId, 'income');
      const deltaMinor = subMinor(nextMinor, prevMinor);
      if (deltaMinor !== 0) {
        const totalMinor = Math.max(0, parseToMinorUnits(rec.amount) ?? 0);
        const currentPaidMinor = Math.max(0, parseToMinorUnits(rec.amountPaid) ?? 0);
        const nextPaidMinor = Math.max(
          0,
          Math.min(totalMinor, addMinor(currentPaidMinor, deltaMinor))
        );
        let nextStatus: Receivable['status'] = rec.status;
        if (rec.status !== 'voided') {
          if (nextPaidMinor >= totalMinor && totalMinor > 0) nextStatus = 'paid';
          else if (nextPaidMinor > 0) nextStatus = 'partial';
          else if (isValidIsoDate(rec.dueDate) && rec.dueDate < referenceToday) nextStatus = 'overdue';
          else nextStatus = 'open';
        }
        updatedReceivables.push({
          ...rec,
          amountPaid: minorToMajor(nextPaidMinor),
          status: nextStatus,
        });
      }
    }

    const pay = payables.find((p) => p.id === invoiceId);
    if (pay) {
      const prevMinor = getActiveMinor(prevTx, invoiceId, 'expense');
      const nextMinor = getActiveMinor(nextTx, invoiceId, 'expense');
      const deltaMinor = subMinor(nextMinor, prevMinor);
      if (deltaMinor !== 0) {
        const totalMinor = Math.max(0, parseToMinorUnits(pay.amount) ?? 0);
        const currentPaidMinor = Math.max(0, parseToMinorUnits(pay.amountPaid) ?? 0);
        const nextPaidMinor = Math.max(
          0,
          Math.min(totalMinor, addMinor(currentPaidMinor, deltaMinor))
        );
        let nextStatus: Payable['status'] = pay.status;
        if (pay.status !== 'voided') {
          if (nextPaidMinor >= totalMinor && totalMinor > 0) nextStatus = 'paid';
          else if (nextPaidMinor > 0) nextStatus = 'partial';
          else if (isValidIsoDate(pay.dueDate) && pay.dueDate < referenceToday) nextStatus = 'overdue';
          else nextStatus = 'open';
        }
        updatedPayables.push({
          ...pay,
          amountPaid: minorToMajor(nextPaidMinor),
          status: nextStatus,
        });
      }
    }
  }

  return { updatedReceivables, updatedPayables };
}

export interface AtomicSettlementStore {
  getReceivable: (receivableId: string) => Promise<Receivable | null>;
  updateReceivable: (receivable: Receivable) => Promise<void>;
  getPayable: (payableId: string) => Promise<Payable | null>;
  updatePayable: (payable: Payable) => Promise<void>;
  getTransaction: (txId: string) => Promise<Transaction | null>;
  createTransaction: (tx: Transaction) => Promise<void>;
  updateTransaction: (tx: Transaction) => Promise<void>;
  deleteTransaction: (txId: string) => Promise<void>;
}

export function createSettlementTransactionId(prefix: 'tx-rec' | 'tx-pay'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Atomically reads authoritative receivable + idempotency transaction state, validates
 * settlement against server-fresh balance, and performs all writes in read-before-write order.
 */
export async function executeAtomicReceivableSettlement(params: {
  store: AtomicSettlementStore;
  receivableId: string;
  businessId: string;
  ownedAccounts: string[];
  input: SettlementInput;
  existingTransactions?: Transaction[];
  inFlightIds?: Set<string>;
  transactionId?: string;
}): Promise<PreparedReceivableSettlement> {
  const txId = params.transactionId || createSettlementTransactionId('tx-rec');
  const [freshReceivable, existingTx] = await Promise.all([
    params.store.getReceivable(params.receivableId),
    params.store.getTransaction(txId),
  ]);

  if (!freshReceivable) {
    throw new Error('Customer invoice could not be found.');
  }
  if (existingTx) {
    throw new Error('This settlement payment has already been recorded.');
  }

  const prepared = prepareReceivableSettlement({
    receivable: freshReceivable,
    input: params.input,
    businessId: params.businessId,
    ownedAccounts: params.ownedAccounts,
    existingTransactions: params.existingTransactions ?? [],
    inFlightIds: params.inFlightIds,
    transactionId: txId,
  });

  // Strict write phase after all reads complete (required by Firestore runTransaction)
  await params.store.updateReceivable(prepared.updatedReceivable);
  await params.store.createTransaction(prepared.paymentTransaction);
  return prepared;
}

/**
 * Atomically reads authoritative payable + idempotency transaction state, validates
 * settlement against server-fresh balance, and performs all writes in read-before-write order.
 */
export async function executeAtomicPayableSettlement(params: {
  store: AtomicSettlementStore;
  payableId: string;
  businessId: string;
  ownedAccounts: string[];
  input: SettlementInput;
  existingTransactions?: Transaction[];
  inFlightIds?: Set<string>;
  transactionId?: string;
}): Promise<PreparedPayableSettlement> {
  const txId = params.transactionId || createSettlementTransactionId('tx-pay');
  const [freshPayable, existingTx] = await Promise.all([
    params.store.getPayable(params.payableId),
    params.store.getTransaction(txId),
  ]);

  if (!freshPayable) {
    throw new Error('Supplier bill could not be found.');
  }
  if (existingTx) {
    throw new Error('This supplier payment has already been recorded.');
  }

  const prepared = preparePayableSettlement({
    payable: freshPayable,
    input: params.input,
    businessId: params.businessId,
    ownedAccounts: params.ownedAccounts,
    existingTransactions: params.existingTransactions ?? [],
    inFlightIds: params.inFlightIds,
    transactionId: txId,
  });

  await params.store.updatePayable(prepared.updatedPayable);
  await params.store.createTransaction(prepared.paymentTransaction);
  return prepared;
}

/**
 * Atomically saves a conversational transaction and updates its linked receivable/payable
 * using fresh store snapshots (read-before-write).
 */
export async function executeAtomicConversationalLinkedSave(params: {
  store: AtomicSettlementStore;
  businessId: string;
  transaction: Transaction;
  linkedInvoiceId: string;
}): Promise<{
  savedTransaction: Transaction;
  updatedReceivable: Receivable | null;
  updatedPayable: Payable | null;
}> {
  const scopedTx: Transaction = {
    ...params.transaction,
    businessId: params.businessId,
    linkedInvoiceId: params.linkedInvoiceId,
  };

  const payMinor = parseToMinorUnits(scopedTx.amount) ?? 0;
  if (payMinor <= 0) {
    throw new Error('Linked settlement amount must be greater than zero.');
  }

  // Read phase first
  const [existingTx, freshRec, freshPay] = await Promise.all([
    params.store.getTransaction(scopedTx.id),
    scopedTx.type === 'income' ? params.store.getReceivable(params.linkedInvoiceId) : Promise.resolve(null),
    scopedTx.type === 'expense' ? params.store.getPayable(params.linkedInvoiceId) : Promise.resolve(null),
  ]);

  if (existingTx) {
    throw new Error('This transaction has already been recorded.');
  }

  let updatedReceivable: Receivable | null = null;
  let updatedPayable: Payable | null = null;

  if (scopedTx.type === 'income') {
    if (!freshRec) {
      throw new Error('The linked customer invoice could not be found.');
    }
    if (freshRec.status === 'voided') {
      throw new Error('Voided invoices cannot be settled.');
    }
    const amtMinor = parseToMinorUnits(freshRec.amount) ?? 0;
    const paidMinor = parseToMinorUnits(freshRec.amountPaid) ?? 0;
    const remainingMinor = subMinor(amtMinor, paidMinor);
    if (freshRec.status === 'paid' || remainingMinor <= 0) {
      throw new Error('This customer invoice is already fully settled.');
    }
    if (payMinor > remainingMinor) {
      throw new Error(
        `Payment amount (${minorToMajor(payMinor).toLocaleString()}) cannot exceed the remaining balance (${minorToMajor(remainingMinor).toLocaleString()}).`
      );
    }
    const nextPaidMinor = addMinor(paidMinor, payMinor);
    updatedReceivable = {
      ...freshRec,
      businessId: params.businessId,
      amountPaid: minorToMajor(nextPaidMinor),
      status: nextPaidMinor >= amtMinor ? 'paid' : 'partial',
    };
  } else {
    if (!freshPay) {
      throw new Error('The linked supplier bill could not be found.');
    }
    if (freshPay.status === 'voided') {
      throw new Error('Voided supplier bills cannot be settled.');
    }
    const amtMinor = parseToMinorUnits(freshPay.amount) ?? 0;
    const paidMinor = parseToMinorUnits(freshPay.amountPaid) ?? 0;
    const remainingMinor = subMinor(amtMinor, paidMinor);
    if (freshPay.status === 'paid' || remainingMinor <= 0) {
      throw new Error('This supplier bill is already fully settled.');
    }
    if (payMinor > remainingMinor) {
      throw new Error(
        `Payment amount (${minorToMajor(payMinor).toLocaleString()}) cannot exceed the remaining balance (${minorToMajor(remainingMinor).toLocaleString()}).`
      );
    }
    const nextPaidMinor = addMinor(paidMinor, payMinor);
    updatedPayable = {
      ...freshPay,
      businessId: params.businessId,
      amountPaid: minorToMajor(nextPaidMinor),
      status: nextPaidMinor >= amtMinor ? 'paid' : 'partial',
    };
  }

  // Write phase after all reads
  if (updatedReceivable) {
    await params.store.updateReceivable(updatedReceivable);
  }
  if (updatedPayable) {
    await params.store.updatePayable(updatedPayable);
  }
  await params.store.createTransaction(scopedTx);

  return {
    savedTransaction: scopedTx,
    updatedReceivable,
    updatedPayable,
  };
}

/**
 * Atomically saves (creates/updates) or deletes a transaction and reconciles any linked
 * receivables or payables in the same transaction using fresh store reads.
 */
export async function executeAtomicTransactionWithInvoiceSync(params: {
  store: AtomicSettlementStore;
  mode: 'create' | 'update' | 'delete';
  txId: string;
  nextTx: Transaction | null;
  businessId: string;
  referenceToday: string;
  fallbackLinkedIds?: string[];
}): Promise<{
  updatedReceivables: Receivable[];
  updatedPayables: Payable[];
}> {
  const prevTx = await params.store.getTransaction(params.txId);
  if (params.mode === 'create' && prevTx) {
    throw new Error('This transaction has already been recorded.');
  }

  const candidateIds = new Set<string>(params.fallbackLinkedIds || []);
  if (prevTx?.linkedInvoiceId) candidateIds.add(prevTx.linkedInvoiceId);
  if (params.nextTx?.linkedInvoiceId) candidateIds.add(params.nextTx.linkedInvoiceId);

  const ids = Array.from(candidateIds);
  const [recResults, payResults] = await Promise.all([
    Promise.all(ids.map((id) => params.store.getReceivable(id))),
    Promise.all(ids.map((id) => params.store.getPayable(id))),
  ]);

  const receivables = recResults.filter((r): r is Receivable => r !== null);
  const payables = payResults.filter((p): p is Payable => p !== null);

  const { updatedReceivables, updatedPayables } = reconcileLinkedInvoiceOnTransactionChange({
    prevTx,
    nextTx: params.mode === 'delete' ? null : params.nextTx,
    receivables,
    payables,
    referenceToday: params.referenceToday,
  });

  // Write phase after all reads complete
  for (const rec of updatedReceivables) {
    await params.store.updateReceivable({ ...rec, businessId: params.businessId });
  }
  for (const pay of updatedPayables) {
    await params.store.updatePayable({ ...pay, businessId: params.businessId });
  }

  if (params.mode === 'delete') {
    await params.store.deleteTransaction(params.txId);
  } else if (params.nextTx) {
    const scopedTx: Transaction = { ...params.nextTx, businessId: params.businessId };
    if (params.mode === 'create') {
      await params.store.createTransaction(scopedTx);
    } else {
      await params.store.updateTransaction(scopedTx);
    }
  }

  return { updatedReceivables, updatedPayables };
}


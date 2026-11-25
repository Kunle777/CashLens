import { BUSINESS_TYPE_TEMPLATES, getAllCategoriesForBusinessType } from '../data/businessTemplates.ts';
import {
  DEFAULT_REFERENCE_TODAY,
  getReferenceDate,
  isGenericCounterparty,
  isValidIsoDate,
  minorToMajor,
  normalizeDateInput,
  parseToMinorUnits,
  subMinor,
  validateFinancialEntryCandidate,
} from '../engine/index.ts';
import {
  BLUEPRINT_LIMITS,
  type ConversationalEntryDraft,
  type ConversationalExtractionResponse,
  type ConversationalRecordKind,
  type MatchingOpenInvoice,
  type PaymentMethod,
  type TransactionType,
} from '../types/finance.ts';
import type { ScopedBusinessLedger } from './financialContextService.ts';

export interface RawExtractedEntryPayload {
  recordKind?: string;
  type?: string;
  date?: string;
  dueDate?: string;
  amount?: number | string | null;
  counterparty?: string;
  category?: string;
  description?: string;
  paymentMethod?: string;
  account?: string;
  reference?: string;
  notes?: string;
  linkedInvoiceId?: string | null;
  isAmbiguous?: boolean;
  missingFields?: string[];
  clarificationQuestion?: string;
  classificationReason?: string;
}

const VALID_RECORD_KINDS = new Set<ConversationalRecordKind>([
  'transaction',
  'receivable',
  'payable',
  'estimate',
]);

const VALID_PAYMENT_METHODS: PaymentMethod[] = [
  'Bank Transfer',
  'POS Terminal',
  'Cash',
  'Cheque',
  'Credit Invoice',
];

function normalizePaymentMethodChoice(raw: string | undefined, recordKind: ConversationalRecordKind): PaymentMethod {
  if (recordKind === 'receivable' || recordKind === 'payable') {
    return 'Credit Invoice';
  }
  const lower = (raw || '').toLowerCase();
  if (lower.includes('pos')) return 'POS Terminal';
  if (lower.includes('cash')) return 'Cash';
  if (lower.includes('cheque') || lower.includes('check')) return 'Cheque';
  if (lower.includes('credit') || lower.includes('invoice')) return 'Credit Invoice';
  if (VALID_PAYMENT_METHODS.includes(raw as PaymentMethod)) return raw as PaymentMethod;
  return 'Bank Transfer';
}

export function buildExtractionPromptContext(
  ledger: ScopedBusinessLedger,
  referenceToday?: string
) {
  const { business, transactions, receivables, payables } = ledger;
  const refDate =
    referenceToday && isValidIsoDate(referenceToday)
      ? referenceToday
      : getReferenceDate(transactions, DEFAULT_REFERENCE_TODAY);
  const categories = getAllCategoriesForBusinessType(business.businessType);
  const templateLabel =
    BUSINESS_TYPE_TEMPLATES[business.businessType]?.label || business.businessType;

  const openReceivables = receivables
    .filter((r) => {
      if (r.status === 'voided' || r.status === 'paid') return false;
      return subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0) > 0;
    })
    .slice(0, 15)
    .map((r) => ({
      id: r.id,
      customerName: r.customerName,
      invoiceReference: r.invoiceReference,
      outstandingAmount: minorToMajor(
        subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0)
      ),
      dueDate: r.dueDate,
    }));

  const openPayables = payables
    .filter((p) => {
      if (p.status === 'voided' || p.status === 'paid') return false;
      return subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0) > 0;
    })
    .slice(0, 15)
    .map((p) => ({
      id: p.id,
      supplierName: p.supplierName,
      invoiceReference: p.invoiceReference,
      outstandingAmount: minorToMajor(
        subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0)
      ),
      dueDate: p.dueDate,
      category: p.category || 'Inventory & Stock Purchase',
    }));

  return {
    referenceToday: refDate,
    business: {
      name: business.name,
      businessType: templateLabel,
      currency: business.currency,
      paymentTermsDays: business.paymentTermsDays,
      ownedAccounts: business.ownedAccounts,
    },
    allowedIncomeCategories: categories.income,
    allowedExpenseCategories: categories.expense,
    openReceivables,
    openPayables,
  };
}

export function findMatchingOpenInvoices(
  ledger: ScopedBusinessLedger,
  counterparty: string,
  recordKind: ConversationalRecordKind,
  type: TransactionType
): MatchingOpenInvoice[] {
  const query = counterparty.trim().toLowerCase();
  const list: MatchingOpenInvoice[] = [];

  // Look for receivables if cash inflow or receivable; payables if cash outflow or payable
  const checkReceivables =
    recordKind === 'receivable' || (recordKind === 'transaction' && type === 'income');
  const checkPayables =
    recordKind === 'payable' || (recordKind === 'transaction' && type === 'expense');

  if (checkReceivables) {
    for (const r of ledger.receivables) {
      if (r.status === 'voided' || r.status === 'paid') continue;
      const rem = subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0);
      if (rem <= 0) continue;
      const nameLower = r.customerName.toLowerCase();
      if (
        !query ||
        isGenericCounterparty(query) ||
        nameLower.includes(query) ||
        query.includes(nameLower)
      ) {
        list.push({
          id: r.id,
          kind: 'receivable',
          counterparty: r.customerName,
          invoiceReference: r.invoiceReference,
          outstandingAmount: minorToMajor(rem),
          dueDate: r.dueDate,
        });
      }
    }
  }

  if (checkPayables) {
    for (const p of ledger.payables) {
      if (p.status === 'voided' || p.status === 'paid') continue;
      const rem = subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0);
      if (rem <= 0) continue;
      const nameLower = p.supplierName.toLowerCase();
      if (
        !query ||
        isGenericCounterparty(query) ||
        nameLower.includes(query) ||
        query.includes(nameLower)
      ) {
        list.push({
          id: p.id,
          kind: 'payable',
          counterparty: p.supplierName,
          invoiceReference: p.invoiceReference,
          outstandingAmount: minorToMajor(rem),
          dueDate: p.dueDate,
        });
      }
    }
  }

  return list.slice(0, 6);
}

/**
 * Deterministically normalizes AI-extracted entry fields and validates them
 * through the exact same financial engine used by spreadsheet imports.
 */
export function normalizeAndValidateExtractedEntry(
  raw: RawExtractedEntryPayload,
  ledger: ScopedBusinessLedger,
  referenceToday?: string
): ConversationalExtractionResponse {
  const { business, transactions } = ledger;
  const refDate =
    referenceToday && isValidIsoDate(referenceToday)
      ? referenceToday
      : getReferenceDate(transactions, DEFAULT_REFERENCE_TODAY);
  const categories = getAllCategoriesForBusinessType(business.businessType);

  const recordKind: ConversationalRecordKind = VALID_RECORD_KINDS.has(
    raw.recordKind as ConversationalRecordKind
  )
    ? (raw.recordKind as ConversationalRecordKind)
    : 'transaction';

  let type: TransactionType = raw.type === 'income' ? 'income' : 'expense';
  if (recordKind === 'receivable') type = 'income';
  if (recordKind === 'payable') type = 'expense';

  const normalizedDate = raw.date ? normalizeDateInput(String(raw.date)) || '' : '';
  const normalizedDueDate = raw.dueDate ? normalizeDateInput(String(raw.dueDate)) || '' : '';

  const parsedMinor = parseToMinorUnits(raw.amount);
  const normalizedAmount =
    parsedMinor !== null && parsedMinor > 0 ? minorToMajor(parsedMinor) : null;

  const rawCounterparty = String(raw.counterparty || '')
    .trim()
    .slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY);
  const counterpartyGeneric = isGenericCounterparty(rawCounterparty);

  const allowedForType = type === 'income' ? categories.income : categories.expense;
  let category = String(raw.category || '').trim().slice(0, BLUEPRINT_LIMITS.MAX_CATEGORY);
  if (!category && recordKind === 'transaction') {
    category = allowedForType[0] || (type === 'income' ? 'Sales Revenue' : 'Operating Expense');
  } else if (!category && recordKind === 'receivable') {
    category = categories.income[0] || 'Wholesale Goods Sales';
  } else if (!category && recordKind === 'payable') {
    category = categories.expense[0] || 'Inventory & Stock Purchase';
  }

  const defaultAccount = business.ownedAccounts[0] || 'Main Bank Account';
  const rawAccount = String(raw.account || '').trim().slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT);
  const account = rawAccount || defaultAccount;
  const paymentMethod = normalizePaymentMethodChoice(raw.paymentMethod, recordKind);

  const description = String(raw.description || '')
    .trim()
    .slice(0, BLUEPRINT_LIMITS.MAX_DESCRIPTION);
  const reference = String(raw.reference || '')
    .trim()
    .slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE);
  const notes = String(raw.notes || '')
    .trim()
    .slice(0, BLUEPRINT_LIMITS.MAX_NOTES);

  const linkedInvoiceId =
    raw.linkedInvoiceId && typeof raw.linkedInvoiceId === 'string'
      ? raw.linkedInvoiceId.slice(0, 120)
      : null;

  // Compute validation using the shared spreadsheet/engine validator
  const validation = validateFinancialEntryCandidate({
    recordKind,
    date: recordKind === 'transaction' ? normalizedDate : normalizedDate || refDate,
    dueDate: normalizedDueDate,
    amount: normalizedAmount,
    counterparty: rawCounterparty,
    category,
    description,
    requireSpecificCounterparty: true,
    requireCategory: recordKind === 'transaction',
  });

  // Collect deterministic missing/ambiguous fields
  const missingSet = new Set<string>(
    Array.isArray(raw.missingFields) ? raw.missingFields.map((s) => String(s).trim()).filter(Boolean) : []
  );

  if (validation.fieldErrors.date) missingSet.add('date');
  if (validation.fieldErrors.dueDate) missingSet.add('dueDate');
  if (validation.fieldErrors.amount) missingSet.add('amount');
  if (validation.fieldErrors.counterparty || counterpartyGeneric) missingSet.add('counterparty');
  if (validation.fieldErrors.category) missingSet.add('category');

  const missingFields = Array.from(missingSet);
  const matchingOpenInvoices = findMatchingOpenInvoices(
    ledger,
    rawCounterparty,
    recordKind,
    type
  );

  const isAmbiguous =
    Boolean(raw.isAmbiguous) ||
    recordKind === 'estimate' ||
    missingFields.length > 0 ||
    !validation.isValid;

  let clarificationQuestion = String(raw.clarificationQuestion || '').trim();
  if (recordKind === 'estimate' && !clarificationQuestion) {
    clarificationQuestion =
      'This statement looks like an estimate or expectation rather than a completed transaction or confirmed invoice. Would you like to adjust your forecast assumptions instead, or confirm an actual amount and date if it has already occurred?';
  } else if (isAmbiguous && !clarificationQuestion) {
    const prompts: string[] = [];
    if (missingFields.includes('counterparty')) {
      prompts.push(
        type === 'income'
          ? 'Which customer or payer is this from?'
          : 'Which supplier, vendor, or transport provider did you pay?'
      );
    }
    if (missingFields.includes('amount')) {
      prompts.push('What is the exact amount?');
    }
    if (missingFields.includes('date')) {
      prompts.push('What date did this happen?');
    }
    if (missingFields.includes('dueDate')) {
      prompts.push('When is payment due (YYYY-MM-DD)?');
    }
    if (matchingOpenInvoices.length > 0 && !linkedInvoiceId && recordKind === 'transaction') {
      prompts.push(
        `Does this settle one of your open ${type === 'income' ? 'customer invoices' : 'supplier bills'}?`
      );
    }
    clarificationQuestion = prompts.join(' ');
  }

  const classificationReason =
    String(raw.classificationReason || '').trim() ||
    (recordKind === 'transaction'
      ? `Classified as an actual ${type} transaction affecting recorded cash once confirmed.`
      : recordKind === 'receivable'
        ? 'Classified as an unpaid customer receivable (excluded from recorded cash until collected).'
        : recordKind === 'payable'
          ? 'Classified as an unpaid supplier payable (excluded from cash spent until paid).'
          : 'Classified as a user estimate (kept separate from accounting records).');

  const draft: ConversationalEntryDraft = {
    recordKind,
    type,
    date: recordKind === 'transaction' ? normalizedDate : normalizedDate || refDate,
    dueDate: normalizedDueDate,
    amount: validation.normalizedAmount,
    counterparty: counterpartyGeneric ? '' : rawCounterparty,
    category,
    description,
    paymentMethod,
    account,
    reference,
    notes,
    linkedInvoiceId,
    isAmbiguous,
    missingFields,
    clarificationQuestion,
    classificationReason,
  };

  return {
    draft,
    validation,
    matchingOpenInvoices,
  };
}

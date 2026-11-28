import { minorToMajor, parseToMinorUnits } from './money.ts';
import {
  BLUEPRINT_LIMITS,
  type Business,
  type ConversationalRecordKind,
  type DataCompletenessReport,
  type EntryValidationResult,
  type IncompleteDataIssue,
  type Payable,
  type Receivable,
  type Transaction,
} from '../types/finance.ts';

/**
 * Strictly validates a YYYY-MM-DD calendar date (e.g. rejects 2026-02-30 or 2026-13-01).
 */
export function isValidIsoDate(dateStr: unknown): boolean {
  if (typeof dateStr !== 'string') return false;
  const match = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export type TransactionExclusionReason =
  | 'voided_or_deleted'
  | 'internal_transfer'
  | 'unpaid_pending'
  | 'invalid_date'
  | 'invalid_amount'
  | 'duplicate_invoice_payment';

export interface ClassifiedTransaction {
  tx: Transaction;
  amountMinor: number;
  included: boolean;
  exclusionReason: TransactionExclusionReason | null;
}

function normalizeName(val: string | undefined | null): string {
  return (val || '').trim().toLowerCase();
}

/**
 * Determines whether a transaction represents a transfer between two business-owned accounts.
 */
export function isBusinessInternalTransfer(tx: Transaction, business: Business): boolean {
  if (tx.isInternalTransfer) return true;
  if (normalizeName(tx.category) === 'internal transfer' || normalizeName(tx.category) === 'account transfer') {
    return true;
  }
  const owned = new Set((business.ownedAccounts || []).map((a) => normalizeName(a)).filter(Boolean));
  if (owned.size === 0) return false;
  const acct = normalizeName(tx.account);
  const cp = normalizeName(tx.counterparty);
  if (acct && cp && owned.has(acct) && owned.has(cp) && acct !== cp) {
    return true;
  }
  return false;
}

/**
 * Classifies every transaction without mutating input records:
 * - Excludes voided or deleted records
 * - Excludes internal transfers between two business-owned accounts
 * - Excludes unpaid/pending records from cash totals
 * - Excludes invalid dates or non-positive amounts safely
 * - Prevents double-counting multiple transactions referencing the exact same invoice payment
 */
export function classifyTransactions(
  transactions: Transaction[],
  business: Business,
  receivables: Receivable[] = [],
  payables: Payable[] = []
): ClassifiedTransaction[] {
  const seenInvoicePayments = new Set<string>();
  const receivableIds = new Set(receivables.map((r) => r.id));
  const payableIds = new Set(payables.map((p) => p.id));

  // Pre-collect invoice reference + amount + date signatures already matched via linkedInvoiceId
  // so duplicate detection is order-independent (e.g. when transactions are sorted newest-first).
  const seenLinkedInvoiceSignatures = new Set<string>();
  for (const tx of transactions) {
    if (tx.status === 'voided' || tx.status === 'deleted' || tx.status === 'pending') continue;
    if (!isValidIsoDate(tx.date)) continue;
    const amountMinor = parseToMinorUnits(tx.amount);
    if (amountMinor === null || amountMinor <= 0) continue;
    if (isBusinessInternalTransfer(tx, business)) continue;
    if (
      tx.linkedInvoiceId &&
      (receivableIds.has(tx.linkedInvoiceId) || payableIds.has(tx.linkedInvoiceId))
    ) {
      const normRef = normalizeName(tx.reference);
      if (normRef) {
        seenLinkedInvoiceSignatures.add(`${tx.type}:${normRef}:${amountMinor}:${tx.date}`);
      }
    }
  }

  return transactions.map((tx) => {
    if (tx.status === 'voided' || tx.status === 'deleted') {
      const amt = parseToMinorUnits(tx.amount) ?? 0;
      return { tx, amountMinor: amt, included: false, exclusionReason: 'voided_or_deleted' };
    }

    if (!isValidIsoDate(tx.date)) {
      const amt = parseToMinorUnits(tx.amount) ?? 0;
      return { tx, amountMinor: amt, included: false, exclusionReason: 'invalid_date' };
    }

    const amountMinor = parseToMinorUnits(tx.amount);
    if (amountMinor === null || amountMinor <= 0) {
      return { tx, amountMinor: 0, included: false, exclusionReason: 'invalid_amount' };
    }

    if (isBusinessInternalTransfer(tx, business)) {
      return { tx, amountMinor, included: false, exclusionReason: 'internal_transfer' };
    }

    if (tx.status === 'pending') {
      return { tx, amountMinor, included: false, exclusionReason: 'unpaid_pending' };
    }

    // Prevent double-counting a transaction and its corresponding invoice payment:
    // If a transaction explicitly links to an invoice ID, track the (linkedInvoiceId + amount + date)
    // and also guard against any unlinked duplicate payment entry for the same invoice reference on the same day & amount.
    if (tx.linkedInvoiceId) {
      const key = `${tx.type}:${tx.linkedInvoiceId}:${amountMinor}:${tx.date}`;
      if (seenInvoicePayments.has(key)) {
        return {
          tx,
          amountMinor,
          included: false,
          exclusionReason: 'duplicate_invoice_payment',
        };
      }
      seenInvoicePayments.add(key);
    } else if (normalizeName(tx.reference)) {
      const sig = `${tx.type}:${normalizeName(tx.reference)}:${amountMinor}:${tx.date}`;
      if (seenLinkedInvoiceSignatures.has(sig)) {
        return {
          tx,
          amountMinor,
          included: false,
          exclusionReason: 'duplicate_invoice_payment',
        };
      }
    }

    return { tx, amountMinor, included: true, exclusionReason: null };
  });
}

/**
 * Audits transactions, receivables, payables, and business settings to surface incomplete data
 * without silently mutating amounts or dates.
 */
export function assessDataCompleteness(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business
): DataCompletenessReport {
  const issues: IncompleteDataIssue[] = [];

  if (!business.name || !business.name.trim()) {
    issues.push({
      id: 'biz-name',
      recordType: 'business',
      recordId: business.id,
      field: 'name',
      reason: 'Business name is missing.',
    });
  }

  if (parseToMinorUnits(business.openingCashBalance) === null) {
    issues.push({
      id: 'biz-opening',
      recordType: 'business',
      recordId: business.id,
      field: 'openingCashBalance',
      reason: 'Opening cash balance is missing or invalid; treated as 0 until configured.',
    });
  }

  for (const tx of transactions) {
    if (tx.status === 'voided' || tx.status === 'deleted') continue;

    if (!isValidIsoDate(tx.date)) {
      issues.push({
        id: `tx-date-${tx.id}`,
        recordType: 'transaction',
        recordId: tx.id,
        field: 'date',
        reason: `Transaction "${tx.description || tx.id}" has an invalid or missing date ("${tx.date}") and was excluded from totals.`,
      });
    }

    const amt = parseToMinorUnits(tx.amount);
    if (amt === null || amt <= 0) {
      issues.push({
        id: `tx-amt-${tx.id}`,
        recordType: 'transaction',
        recordId: tx.id,
        field: 'amount',
        reason: `Transaction "${tx.description || tx.id}" has a missing or non-positive amount and was excluded from totals.`,
      });
    }

    if (!tx.category || !tx.category.trim() || ['uncategorized', 'unknown', 'n/a'].includes(tx.category.trim().toLowerCase())) {
      issues.push({
        id: `tx-cat-${tx.id}`,
        recordType: 'transaction',
        recordId: tx.id,
        field: 'category',
        reason: `Transaction on ${tx.date || 'unknown date'} is missing a meaningful category.`,
      });
    }

    if ((tx.source === 'csv_import' || tx.source === 'excel_import') && !tx.reconciledTransactionId) {
      issues.push({
        id: `tx-reconcile-${tx.id}`,
        recordType: 'transaction',
        recordId: tx.id,
        field: 'reconciliation',
        reason: 'An imported transaction has not been linked to a confirmed ledger match.',
      });
    }

    if (!tx.counterparty || !tx.counterparty.trim()) {
      issues.push({
        id: `tx-cp-${tx.id}`,
        recordType: 'transaction',
        recordId: tx.id,
        field: 'counterparty',
        reason: `Transaction on ${tx.date || 'unknown date'} is missing customer/supplier counterparty.`,
      });
    }
  }

  for (const r of receivables) {
    if (r.status === 'voided') continue;
    if (!isValidIsoDate(r.dueDate)) {
      issues.push({
        id: `rec-due-${r.id}`,
        recordType: 'receivable',
        recordId: r.id,
        field: 'dueDate',
        reason: `Receivable ${r.invoiceReference || r.id} (${r.customerName}) has an invalid due date.`,
      });
    }
    const amt = parseToMinorUnits(r.amount);
    const paid = parseToMinorUnits(r.amountPaid);
    if (amt === null || amt <= 0 || paid === null || paid < 0) {
      issues.push({
        id: `rec-amt-${r.id}`,
        recordType: 'receivable',
        recordId: r.id,
        field: 'amount',
        reason: `Receivable ${r.invoiceReference || r.id} has an invalid invoice or paid amount.`,
      });
    }
    if (!isValidIsoDate(r.issueDate || '')) {
      issues.push({
        id: `rec-issue-${r.id}`,
        recordType: 'receivable',
        recordId: r.id,
        field: 'issueDate',
        reason: 'A customer invoice is missing a valid issue date, so period sales timing cannot be confirmed.',
      });
    }
  }

  for (const p of payables) {
    if (p.status === 'voided') continue;
    if (!isValidIsoDate(p.dueDate)) {
      issues.push({
        id: `pay-due-${p.id}`,
        recordType: 'payable',
        recordId: p.id,
        field: 'dueDate',
        reason: `Payable ${p.invoiceReference || p.id} (${p.supplierName}) has an invalid due date.`,
      });
    }
    const amt = parseToMinorUnits(p.amount);
    const paid = parseToMinorUnits(p.amountPaid);
    if (amt === null || amt <= 0 || paid === null || paid < 0) {
      issues.push({
        id: `pay-amt-${p.id}`,
        recordType: 'payable',
        recordId: p.id,
        field: 'amount',
        reason: `Payable ${p.invoiceReference || p.id} has an invalid invoice or paid amount.`,
      });
    }
  }

  return {
    isComplete: issues.length === 0,
    issueCount: issues.length,
    issues,
    summary:
      issues.length === 0
        ? 'No tracked data-quality issues were found in the records CashLens processed. This does not confirm that every real business transaction or obligation has been entered.'
        : `${issues.length} tracked record-quality ${issues.length === 1 ? 'issue was' : 'issues were'} found in the records CashLens processed. CashLens cannot confirm that every real business transaction or obligation has been entered.`,
  };
}

/**
 * Normalizes ISO (YYYY-MM-DD), DD/MM/YYYY, or natural readable date strings into strict YYYY-MM-DD.
 * Shared by spreadsheet import and conversational financial data entry.
 */
export function normalizeDateInput(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return isValidIsoDate(trimmed) ? trimmed : null;
  }

  const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    const dmyCandidate = `${year}-${String(second).padStart(2, '0')}-${String(first).padStart(2, '0')}`;
    if (isValidIsoDate(dmyCandidate)) return dmyCandidate;

    // Fallback for MM/DD/YY(YY) dates (e.g. Excel US-formatted dates like 11/21/26)
    if (first >= 1 && first <= 12 && second > 12 && second <= 31) {
      const mdyCandidate = `${year}-${String(first).padStart(2, '0')}-${String(second).padStart(2, '0')}`;
      if (isValidIsoDate(mdyCandidate)) return mdyCandidate;
    }
    return null;
  }

  const ymd = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (ymd) {
    const candidate = `${ymd[1]}-${String(Number(ymd[2])).padStart(2, '0')}-${String(Number(ymd[3])).padStart(2, '0')}`;
    return isValidIsoDate(candidate) ? candidate : null;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const hasExplicitTz = /(?:Z|GMT|UTC|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    const year = hasExplicitTz ? parsed.getUTCFullYear() : parsed.getFullYear();
    const month = (hasExplicitTz ? parsed.getUTCMonth() : parsed.getMonth()) + 1;
    const day = hasExplicitTz ? parsed.getUTCDate() : parsed.getDate();
    const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (isValidIsoDate(iso)) return iso;
  }
  return null;
}

const GENERIC_COUNTERPARTY_PATTERNS = new Set([
  'supplier',
  'my supplier',
  'a supplier',
  'vendor',
  'my vendor',
  'customer',
  'my customer',
  'a customer',
  'client',
  'someone',
  'somebody',
  'unknown',
  'unspecified',
  'unspecified counterparty',
  'n/a',
  'na',
  'none',
  'tbd',
]);

export function isGenericCounterparty(value: string | undefined | null): boolean {
  const normalized = (value || '').trim().toLowerCase();
  if (!normalized) return true;
  return GENERIC_COUNTERPARTY_PATTERNS.has(normalized);
}

/**
 * Unified validation engine shared by CSV/Excel spreadsheet imports, manual forms,
 * and conversational financial data entry.
 */
export function validateFinancialEntryCandidate(input: {
  recordKind?: ConversationalRecordKind;
  date?: string;
  dueDate?: string;
  amount: number | string | null | undefined;
  counterparty?: string;
  category?: string;
  description?: string;
  requireSpecificCounterparty?: boolean;
  requireCategory?: boolean;
}): EntryValidationResult {
  const recordKind: ConversationalRecordKind = input.recordKind || 'transaction';
  const errors: string[] = [];
  const fieldErrors: EntryValidationResult['fieldErrors'] = {};

  const parsedMinor = parseToMinorUnits(input.amount);
  const normalizedAmount =
    parsedMinor !== null && parsedMinor > 0 ? minorToMajor(parsedMinor) : null;
  const normalizedAmountMinor = parsedMinor !== null && parsedMinor > 0 ? parsedMinor : null;

  if (recordKind === 'estimate') {
    const msg =
      "User estimates are kept separate from accounting ledgers and cannot be saved as transactions, receivables, or payables.";
    errors.push(msg);
    fieldErrors.recordKind = msg;
    return {
      isValid: false,
      canSave: false,
      errors,
      fieldErrors,
      normalizedAmount,
      normalizedAmountMinor,
    };
  }

  if (recordKind === 'transaction') {
    if (!isValidIsoDate(input.date)) {
      const msg = 'Valid calendar date (YYYY-MM-DD) is required.';
      errors.push(msg);
      fieldErrors.date = msg;
    }
  } else {
    // Receivable or Payable
    if (input.date && !isValidIsoDate(input.date)) {
      const msg = 'Issue date must be a valid YYYY-MM-DD date.';
      errors.push(msg);
      fieldErrors.date = msg;
    }
    if (!isValidIsoDate(input.dueDate)) {
      const msg = 'Valid due date (YYYY-MM-DD) is required for an open invoice or bill.';
      errors.push(msg);
      fieldErrors.dueDate = msg;
    }
  }

  if (normalizedAmountMinor === null || normalizedAmount === null) {
    const msg = 'Amount must be a positive monetary figure greater than zero.';
    errors.push(msg);
    fieldErrors.amount = msg;
  } else if (normalizedAmount > 100_000_000_000) {
    const msg = 'Amount exceeds the maximum supported single-entry limit.';
    errors.push(msg);
    fieldErrors.amount = msg;
  }

  const cp = (input.counterparty || '').trim();
  if (!cp) {
    const msg =
      recordKind === 'receivable'
        ? 'Customer name is required.'
        : recordKind === 'payable'
          ? 'Supplier name is required.'
          : 'Counterparty (customer, supplier, or payee) is required.';
    errors.push(msg);
    fieldErrors.counterparty = msg;
  } else if (cp.length > BLUEPRINT_LIMITS.MAX_COUNTERPARTY) {
    const msg = `Counterparty must be ${BLUEPRINT_LIMITS.MAX_COUNTERPARTY} characters or fewer.`;
    errors.push(msg);
    fieldErrors.counterparty = msg;
  } else if (input.requireSpecificCounterparty && isGenericCounterparty(cp)) {
    const msg =
      'Please specify the actual customer, supplier, or transport provider name rather than a generic label.';
    errors.push(msg);
    fieldErrors.counterparty = msg;
  }

  const cat = (input.category || '').trim();
  const mustHaveCategory = input.requireCategory ?? recordKind === 'transaction';
  if (mustHaveCategory && !cat) {
    const msg = 'Category is required.';
    errors.push(msg);
    fieldErrors.category = msg;
  } else if (cat.length > BLUEPRINT_LIMITS.MAX_CATEGORY) {
    const msg = `Category must be ${BLUEPRINT_LIMITS.MAX_CATEGORY} characters or fewer.`;
    errors.push(msg);
    fieldErrors.category = msg;
  }

  const desc = (input.description || '').trim();
  if (desc.length > BLUEPRINT_LIMITS.MAX_DESCRIPTION) {
    const msg = `Description must be ${BLUEPRINT_LIMITS.MAX_DESCRIPTION} characters or fewer.`;
    errors.push(msg);
    fieldErrors.description = msg;
  }

  const isValid = errors.length === 0;
  return {
    isValid,
    canSave: isValid,
    errors,
    fieldErrors,
    normalizedAmount,
    normalizedAmountMinor,
  };
}

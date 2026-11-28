import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { BUSINESS_TYPE_TEMPLATES, getAllCategoriesForBusinessType } from '../data/businessTemplates';
import {
  buildCategoryBreakdown,
  calculateFinancialMetrics,
  classifyTransactions,
  formatDisplayDate,
  isGenericCounterparty,
  minorToMajor,
  normalizeDateInput,
  parseToMinorUnits,
  validateFinancialEntryCandidate,
} from '../engine';
import type {
  Business,
  BusinessType,
  CurrencyCode,
  Payable,
  PaymentMethod,
  Receivable,
  ReconciliationRecord,
  ReconciliationSuggestion,
  ReportingPeriod,
  Transaction,
  TransactionSource,
  TransactionStatus,
  TransactionType,
} from '../types/finance';

export const MAX_IMPORT_ROWS = 2000;

export interface RawImportSheet {
  fileName: string;
  fileSize: number;
  fileHash: string;
  source: 'csv_import' | 'excel_import';
  sheetName?: string;
  headers: string[];
  rows: Record<string, string>[];
}

export interface ColumnMapping {
  date: string;
  description: string;
  debitAmount: string;
  creditAmount: string;
  amount: string;
  reference: string;
  counterparty: string;
  category: string;
  type: string;
  paymentMethod: string;
  account: string;
  status: string;
}

export interface ParsedImportCandidate {
  tempId: string;
  rowNumber: number;
  included: boolean;
  date: string;
  rawDate: string;
  type: TransactionType;
  status: TransactionStatus;
  amount: number;
  rawDebit: string;
  rawCredit: string;
  rawAmount: string;
  category: string;
  suggestedCategory: string;
  categoryWasSuggested: boolean;
  counterparty: string;
  paymentMethod: PaymentMethod;
  account: string;
  reference: string;
  originalReference: string;
  description: string;
  source: TransactionSource;
  validationError: string | null;
  ambiguityReason: string | null;
  isPossibleDuplicate: boolean;
  duplicateReason: string | null;
  duplicateMatchId: string | null;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fnvFallbackHash(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= bytes[i] + ((i * 31) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Computes a deterministic content fingerprint (SHA-256 hex digest when SubtleCrypto is present)
 * to prevent the exact same spreadsheet file from being accidentally processed twice.
 */
export async function computeFileFingerprint(input: ArrayBuffer | Uint8Array | string): Promise<string> {
  let bytes: Uint8Array;
  if (typeof input === 'string') {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    bytes = new Uint8Array(input);
  }

  try {
    if (globalThis.crypto && globalThis.crypto.subtle) {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
      return bytesToHex(new Uint8Array(digest));
    }
  } catch {
    // Fall back to deterministic hash below
  }
  return fnvFallbackHash(bytes);
}

const isSafeHeader = (h: string) =>
  Boolean(h && h.trim().length > 0 && h !== '__proto__' && h !== 'constructor' && h !== 'prototype');

/**
 * Parses CSV or XLSX/XLS bytes or text into structured rows without silently discarding partial rows.
 */
export async function parseSpreadsheetContent(params: {
  fileName: string;
  fileSize?: number;
  text?: string;
  buffer?: ArrayBuffer | Uint8Array;
}): Promise<RawImportSheet> {
  const { fileName } = params;
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.csv')) {
    const csvText =
      typeof params.text === 'string'
        ? params.text
        : params.buffer
          ? new TextDecoder('utf-8').decode(params.buffer)
          : '';
    if (!csvText.trim()) {
      throw new Error('The uploaded CSV file is empty.');
    }

    const fileHash = await computeFileFingerprint(csvText);
    const results = Papa.parse<Record<string, unknown>>(csvText, {
      header: true,
      skipEmptyLines: 'greedy',
    });

    const headers = (results.meta.fields || []).map((h) => h.trim()).filter(isSafeHeader);
    if (headers.length === 0) {
      throw new Error('No readable column headers were detected in this CSV file.');
    }

    const rawRows = (results.data || []).filter((row) =>
      headers.some((h) => {
        const v = Object.prototype.hasOwnProperty.call(row, h) ? row[h] : '';
        return v !== null && v !== undefined && String(v).trim() !== '';
      })
    );

    if (rawRows.length === 0) {
      throw new Error('No transaction rows were found in this CSV file.');
    }
    if (rawRows.length > MAX_IMPORT_ROWS) {
      throw new Error(
        `This file has ${rawRows.length} rows, exceeding the ${MAX_IMPORT_ROWS}-row single-import cap. Please split it into smaller batches so no records are dropped.`
      );
    }

    const rows = rawRows.map((row) => {
      const normalized: Record<string, string> = {};
      for (const h of headers) {
        const val = Object.prototype.hasOwnProperty.call(row, h) ? row[h] : '';
        normalized[h] = val == null ? '' : String(val).trim();
      }
      return normalized;
    });

    return {
      fileName,
      fileSize: params.fileSize ?? csvText.length,
      fileHash,
      source: 'csv_import',
      headers,
      rows,
    };
  }

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const rawBuffer = params.buffer;
    if (!rawBuffer) {
      throw new Error('Missing binary workbook data for Excel file.');
    }
    const uint8 = rawBuffer instanceof Uint8Array ? rawBuffer : new Uint8Array(rawBuffer);
    const fileHash = await computeFileFingerprint(uint8);

    const workbook = XLSX.read(uint8, { type: 'array', cellNF: true, cellDates: false });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new Error('The Excel workbook contains no readable sheets.');
    }
    const worksheet = workbook.Sheets[firstSheetName];
    const ref = worksheet['!ref'];
    if (!ref) {
      throw new Error('The first worksheet is empty.');
    }
    const range = XLSX.utils.decode_range(ref);
    const headerCols: Array<{ col: number; header: string }> = [];
    const headerSet = new Set<string>();
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const headerCell = worksheet[XLSX.utils.encode_cell({ r: range.s.r, c })];
      const rawHeader = headerCell ? String(headerCell.v ?? headerCell.w ?? '').trim() : '';
      if (isSafeHeader(rawHeader)) {
        headerCols.push({ col: c, header: rawHeader });
        headerSet.add(rawHeader);
      }
    }
    const headers = Array.from(headerSet);
    if (headers.length === 0) {
      throw new Error('No readable column headers were found in the Excel worksheet.');
    }

    const ssf = XLSX.SSF ?? (XLSX as unknown as { default?: typeof XLSX }).default?.SSF;

    const formatExcelCell = (cell: XLSX.CellObject | undefined, header: string): string => {
      if (!cell || cell.v === null || cell.v === undefined) return '';
      if (cell.t === 'e') return String(cell.w ?? '').trim();
      if (cell.t === 'd' && cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
        const y = cell.v.getUTCFullYear();
        const m = String(cell.v.getUTCMonth() + 1).padStart(2, '0');
        const d = String(cell.v.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
      if (cell.t === 'n' && typeof cell.v === 'number' && Number.isFinite(cell.v)) {
        const fmt = typeof cell.z === 'string' ? cell.z : '';
        const isFormattedDate = fmt && ssf?.is_date ? ssf.is_date(fmt) : false;
        const isDateHeaderSerial =
          cell.v >= 30000 && cell.v <= 80000 && /\b(date|dt|posted|value)\b/i.test(header);
        if (isFormattedDate || isDateHeaderSerial) {
          const dc = ssf?.parse_date_code ? ssf.parse_date_code(cell.v) : null;
          if (dc && dc.y >= 1900 && dc.m >= 1 && dc.m <= 12 && dc.d >= 1 && dc.d <= 31) {
            return `${String(dc.y).padStart(4, '0')}-${String(dc.m).padStart(2, '0')}-${String(dc.d).padStart(2, '0')}`;
          }
          const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(cell.v) * 86400000);
          if (!Number.isNaN(dt.getTime())) {
            return dt.toISOString().slice(0, 10);
          }
        }
      }
      return String(cell.v).trim();
    };

    const rows: Record<string, string>[] = [];
    for (let r = range.s.r + 1; r <= range.e.r; r += 1) {
      const normalized: Record<string, string> = {};
      let hasValue = false;
      for (const { col, header } of headerCols) {
        const cell = worksheet[XLSX.utils.encode_cell({ r, c: col })];
        const formatted = formatExcelCell(cell, header);
        normalized[header] = formatted;
        if (formatted !== '') hasValue = true;
      }
      if (hasValue) {
        rows.push(normalized);
      }
    }

    if (rows.length === 0) {
      throw new Error('No transaction rows were found in the Excel worksheet.');
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new Error(
        `This worksheet has ${rows.length} rows, exceeding the ${MAX_IMPORT_ROWS}-row single-import cap. Please split it into smaller batches so no records are dropped.`
      );
    }

    return {
      fileName,
      fileSize: params.fileSize ?? uint8.byteLength,
      fileHash,
      source: 'excel_import',
      sheetName: firstSheetName,
      headers,
      rows,
    };
  }

  throw new Error('Unsupported file format. Please upload a .csv, .xlsx, or .xls file.');
}

export async function parseSpreadsheetFile(file: File): Promise<RawImportSheet> {
  const MAX_BYTES = 5 * 1024 * 1024;
  if (file.size > MAX_BYTES) {
    throw new Error('File exceeds the 5 MB upload limit. Please split large ledgers before importing.');
  }
  const buffer = await file.arrayBuffer();
  return parseSpreadsheetContent({
    fileName: file.name,
    fileSize: file.size,
    buffer,
  });
}

function findHeader(headers: string[], candidates: string[]): string {
  const lowerMap = new Map(headers.map((h) => [h.toLowerCase().trim(), h]));
  for (const c of candidates) {
    const exact = lowerMap.get(c);
    if (exact) return exact;
  }
  for (const h of headers) {
    const hl = h.toLowerCase().trim();
    if (candidates.some((c) => hl.includes(c))) return h;
  }
  return '';
}

export function autoDetectColumnMapping(headers: string[]): ColumnMapping {
  return {
    date: findHeader(headers, ['date', 'transaction date', 'value date', 'posted date', 'trans date']),
    description: findHeader(headers, ['description', 'narration', 'memo', 'details', 'remarks', 'particulars']),
    debitAmount: findHeader(headers, ['debit', 'debit amount', 'outflow', 'withdrawal', 'dr', 'spent', 'paid out']),
    creditAmount: findHeader(headers, ['credit', 'credit amount', 'inflow', 'deposit', 'cr', 'received']),
    amount: findHeader(headers, ['amount', 'total', 'value', 'ngn', 'sum']),
    reference: findHeader(headers, ['reference', 'ref', 'ref no', 'session id', 'transaction id', 'trans id', 'invoice', 'receipt']),
    counterparty: findHeader(headers, ['counterparty', 'customer', 'supplier', 'vendor', 'merchant', 'beneficiary', 'name', 'party']),
    category: findHeader(headers, ['category', 'group', 'tag', 'classification']),
    type: findHeader(headers, ['type', 'direction', 'dr/cr', 'flow', 'entry type']),
    paymentMethod: findHeader(headers, ['payment method', 'method', 'channel', 'mode']),
    account: findHeader(headers, ['account', 'bank account', 'wallet', 'source account']),
    status: findHeader(headers, ['status', 'state', 'settlement']),
  };
}

function parseSignedAmountMajor(raw: string): number | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  const parenMatch = trimmed.match(/^\((.+)\)$/);
  const normalizedRaw = parenMatch ? `-${parenMatch[1]}` : trimmed;
  const minor = parseToMinorUnits(normalizedRaw);
  return minor === null ? null : minorToMajor(minor);
}

function normalizePaymentMethod(raw: string, narration = ''): PaymentMethod {
  const combined = `${raw} ${narration}`.toLowerCase();
  if (combined.includes('pos') || combined.includes('terminal') || combined.includes('moniepoint')) {
    return 'POS Terminal';
  }
  if (combined.includes('cash')) return 'Cash';
  if (combined.includes('cheque') || combined.includes('check')) return 'Cheque';
  if (combined.includes('credit') && combined.includes('invoice')) return 'Credit Invoice';
  return 'Bank Transfer';
}

function findBestCategoryMatch(
  categories: string[],
  preferredKeywords: string[],
  fallback: string
): string {
  for (const kw of preferredKeywords) {
    const matched = categories.find((cat) => cat.toLowerCase().includes(kw));
    if (matched) return matched;
  }
  return categories[0] || fallback;
}

/**
 * Deterministically suggests an industry-appropriate Nigerian SME category from transaction text.
 */
export function suggestCategoryForRow(params: {
  description: string;
  counterparty: string;
  type: TransactionType;
  businessType: BusinessType;
}): string {
  const { income, expense } = getAllCategoriesForBusinessType(params.businessType);
  const text = `${params.description} ${params.counterparty}`.toLowerCase();

  if (params.type === 'income') {
    if (text.includes('rebate') || text.includes('incentive')) {
      return findBestCategoryMatch(income, ['rebate', 'incentive'], income[0] || 'Sales Revenue');
    }
    if (text.includes('invoice') || text.includes('credit') || text.includes('settlement')) {
      return findBestCategoryMatch(income, ['settlement', 'credit', 'invoice', 'milestone'], income[0] || 'Sales Revenue');
    }
    if (text.includes('pos') || text.includes('terminal') || text.includes('counter')) {
      return findBestCategoryMatch(income, ['pos', 'counter', 'dine-in', 'wholesale'], income[0] || 'Sales Revenue');
    }
    if (text.includes('deposit') || text.includes('bulk')) {
      return findBestCategoryMatch(income, ['deposit', 'bulk', 'wholesale', 'distributor'], income[0] || 'Sales Revenue');
    }
    if (text.includes('catering') || text.includes('event')) {
      return findBestCategoryMatch(income, ['catering', 'event'], income[0] || 'Sales Revenue');
    }
    if (text.includes('freight') || text.includes('delivery')) {
      return findBestCategoryMatch(income, ['freight', 'delivery', 'handling'], income[0] || 'Sales Revenue');
    }
    if (text.includes('retainer') || text.includes('advisory') || text.includes('consulting')) {
      return findBestCategoryMatch(income, ['retainer', 'advisory', 'milestone'], income[0] || 'Sales Revenue');
    }
    return income[0] || 'Sales Revenue';
  }

  // Expense keyword rules tailored to Nigerian SME operations
  if (
    text.includes('diesel') ||
    text.includes('fuel') ||
    text.includes('petrol') ||
    text.includes('nepa') ||
    text.includes('ikedc') ||
    text.includes('ekedc') ||
    text.includes('aedc') ||
    text.includes('ibedc') ||
    text.includes('power') ||
    text.includes('electricity') ||
    text.includes('gas') ||
    text.includes('solar') ||
    text.includes('generator')
  ) {
    return findBestCategoryMatch(expense, ['diesel', 'power', 'utilities', 'fuel'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('haulage') ||
    text.includes('transport') ||
    text.includes('waybill') ||
    text.includes('dispatch') ||
    text.includes('rider') ||
    text.includes('logistics') ||
    text.includes('delivery') ||
    text.includes('toll')
  ) {
    return findBestCategoryMatch(expense, ['haulage', 'transport', 'delivery', 'dispatch'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('salary') ||
    text.includes('salaries') ||
    text.includes('payroll') ||
    text.includes('wage') ||
    text.includes('staff') ||
    text.includes('loader') ||
    text.includes('driver') ||
    text.includes('allowance')
  ) {
    return findBestCategoryMatch(expense, ['salar', 'payroll', 'wage', 'labour', 'staff'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('rent') ||
    text.includes('lease') ||
    text.includes('warehouse') ||
    text.includes('shop') ||
    text.includes('office') ||
    text.includes('depot')
  ) {
    return findBestCategoryMatch(expense, ['rent', 'lease', 'facility'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('charge') ||
    text.includes('stamp duty') ||
    text.includes('sms alert') ||
    text.includes('nip fee') ||
    text.includes('pos fee') ||
    text.includes('bank fee') ||
    text.includes('cot') ||
    text.includes('settlement fee')
  ) {
    return findBestCategoryMatch(expense, ['bank', 'pos', 'charge', 'fee'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('tax') ||
    text.includes('firs') ||
    text.includes('lirs') ||
    text.includes('paye') ||
    text.includes('wht') ||
    text.includes('vat') ||
    text.includes('levy') ||
    text.includes('permit') ||
    text.includes('nafdac') ||
    text.includes('son')
  ) {
    return findBestCategoryMatch(expense, ['tax', 'lev', 'permit', 'regulatory', 'licensing'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('repair') ||
    text.includes('tyre') ||
    text.includes('tire') ||
    text.includes('servicing') ||
    text.includes('maintenance') ||
    text.includes('spare')
  ) {
    return findBestCategoryMatch(expense, ['maintenance', 'repair', 'tyre'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('marketing') ||
    text.includes('promo') ||
    text.includes('advert') ||
    text.includes('commission')
  ) {
    return findBestCategoryMatch(expense, ['marketing', 'commission', 'business development'], expense[0] || 'Operating Expense');
  }

  if (
    text.includes('stock') ||
    text.includes('inventory') ||
    text.includes('restock') ||
    text.includes('merchandise') ||
    text.includes('raw material') ||
    text.includes('ingredient') ||
    text.includes('packaging') ||
    text.includes('flour') ||
    text.includes('sugar') ||
    text.includes('carton') ||
    text.includes('supplier') ||
    text.includes('wholesale')
  ) {
    return findBestCategoryMatch(
      expense,
      ['inventory', 'stock', 'merchandise', 'raw material', 'ingredient', 'packaging'],
      expense[0] || 'Operating Expense'
    );
  }

  const tpl = BUSINESS_TYPE_TEMPLATES[params.businessType] ?? BUSINESS_TYPE_TEMPLATES.wholesale_distribution;
  return tpl.expenseCategories[0] || 'Operating Expense';
}

function normalizeComparableText(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAutoPlaceholderReference(ref: string): boolean {
  return !ref || /^imp-\d+$/i.test(ref.trim());
}

/**
 * Flags possible duplicate transactions against existing ledger records AND within the uploaded file.
 * Sets `included: false` by default on flagged duplicates so users review before saving.
 */
export function detectCandidateDuplicates(
  candidates: ParsedImportCandidate[],
  existingTransactions: Transaction[]
): ParsedImportCandidate[] {
  const activeExisting = existingTransactions.filter(
    (t) => t.status !== 'voided' && t.status !== 'deleted'
  );

  const existingByRef = new Map<string, Transaction>();
  for (const tx of activeExisting) {
    const refs = [tx.originalReference, tx.reference].filter(
      (r): r is string => Boolean(r && !isAutoPlaceholderReference(r))
    );
    for (const r of refs) {
      existingByRef.set(r.trim().toLowerCase(), tx);
    }
  }

  const seenInFile = new Map<string, ParsedImportCandidate>();
  const seenRefInFile = new Map<string, ParsedImportCandidate>();

  return candidates.map((cand) => {
    const candMinor = parseToMinorUnits(cand.amount) ?? 0;
    const normCp = normalizeComparableText(cand.counterparty);
    const normDesc = normalizeComparableText(cand.description);
    const normOrigRef = !isAutoPlaceholderReference(cand.originalReference)
      ? cand.originalReference.trim().toLowerCase()
      : '';

    let duplicateReason: string | null = null;
    let duplicateMatchId: string | null = null;

    // 1. Check against existing ledger transactions by original reference + amount + type
    if (normOrigRef && existingByRef.has(normOrigRef)) {
      const existing = existingByRef.get(normOrigRef)!;
      const existingMinor = parseToMinorUnits(existing.amount) ?? 0;
      if (existing.type === cand.type && existingMinor === candMinor) {
        duplicateReason = `Matches existing ledger reference "${existing.reference}" on ${existing.date} (${existing.counterparty}).`;
        duplicateMatchId = existing.id;
      }
    }

    // 2. Check against existing ledger transactions by exact date + minor-unit amount + type + party/narration
    if (!duplicateReason && cand.date && candMinor > 0) {
      const match = activeExisting.find((tx) => {
        if (tx.date !== cand.date || tx.type !== cand.type) return false;
        const txMinor = parseToMinorUnits(tx.amount) ?? 0;
        if (txMinor !== candMinor) return false;
        const txCp = normalizeComparableText(tx.counterparty);
        const txDesc = normalizeComparableText(tx.description);
        if (normCp && txCp && (txCp === normCp || txCp.includes(normCp) || normCp.includes(txCp))) {
          return true;
        }
        if (normDesc && txDesc && (txDesc === normDesc || txDesc.includes(normDesc) || normDesc.includes(txDesc))) {
          return true;
        }
        return false;
      });
      if (match) {
        duplicateReason = `Possible duplicate of existing ledger record on ${match.date} for ${match.counterparty} (same amount & type).`;
        duplicateMatchId = match.id;
      }
    }

    // 3. Check within the same uploaded file (reference or date+amount+type+party/desc)
    if (!duplicateReason && normOrigRef && candMinor > 0) {
      const refKey = `${cand.type}:${candMinor}:${normOrigRef}`;
      const prior = seenRefInFile.get(refKey);
      if (prior) {
        duplicateReason = `Duplicate reference "${cand.originalReference}" also found on Row #${prior.rowNumber} of this file.`;
        duplicateMatchId = prior.tempId;
      } else {
        seenRefInFile.set(refKey, cand);
      }
    }

    if (!duplicateReason && cand.date && candMinor > 0) {
      const sigKey = `${cand.date}:${cand.type}:${candMinor}:${normCp || normDesc}`;
      const prior = seenInFile.get(sigKey);
      if (prior) {
        duplicateReason = `Matches Row #${prior.rowNumber} in this same file (same date, amount, type, and party).`;
        duplicateMatchId = prior.tempId;
      } else {
        seenInFile.set(sigKey, cand);
      }
    }

    const isPossibleDuplicate = Boolean(duplicateReason);
    return {
      ...cand,
      isPossibleDuplicate,
      duplicateReason,
      duplicateMatchId,
      included: cand.validationError ? false : !isPossibleDuplicate,
    };
  });
}

function inferDirectionFromNarration(text: string): TransactionType | null {
  const lower = text.toLowerCase();
  if (
    /\b(transfer from|credit|deposit|pos sale|sales|received from|payment from|inflow|settlement from)\b/.test(
      lower
    )
  ) {
    return 'income';
  }
  if (
    /\b(transfer to|debit|withdrawal|paid to|diesel|fuel|rent|salary|salaries|haulage|charge|stamp duty|levy|tax|purchase|restock|nepa|ekedc|ikedc)\b/.test(
      lower
    )
  ) {
    return 'expense';
  }
  return null;
}

export function mapRowsToCandidates(
  sheet: RawImportSheet,
  mapping: ColumnMapping,
  businessType: BusinessType,
  defaultAccount = 'Main Bank Account',
  existingTransactions: Transaction[] = []
): ParsedImportCandidate[] {
  const rawCandidates: ParsedImportCandidate[] = sheet.rows.map((row, idx) => {
    const rawDate = mapping.date ? row[mapping.date] || '' : '';
    const normalizedDate = normalizeDateInput(rawDate);

    const rawDebit = mapping.debitAmount ? row[mapping.debitAmount] || '' : '';
    const rawCredit = mapping.creditAmount ? row[mapping.creditAmount] || '' : '';
    const rawAmount = mapping.amount ? row[mapping.amount] || '' : '';

    const rawDescription = mapping.description ? (row[mapping.description] || '').trim() : '';
    const rawCounterparty = mapping.counterparty ? (row[mapping.counterparty] || '').trim() : '';
    const rawCategory = mapping.category ? (row[mapping.category] || '').trim() : '';
    const rawOriginalRef = mapping.reference ? (row[mapping.reference] || '').trim() : '';
    const rawType = mapping.type ? (row[mapping.type] || '').trim().toLowerCase() : '';

    let type: TransactionType = 'expense';
    let amount = 0;
    let directionAmbiguity: string | null = null;
    let conflictingDebitCreditError: string | null = null;

    const hasDebitOrCreditMapping = Boolean(mapping.debitAmount || mapping.creditAmount);
    const parsedCredit = mapping.creditAmount ? parseSignedAmountMajor(rawCredit) : null;
    const parsedDebit = mapping.debitAmount ? parseSignedAmountMajor(rawDebit) : null;

    if (
      hasDebitOrCreditMapping &&
      ((parsedCredit !== null && parsedCredit !== 0) || (parsedDebit !== null && parsedDebit !== 0))
    ) {
      const creditMag = parsedCredit !== null ? Math.abs(parsedCredit) : 0;
      const debitMag = parsedDebit !== null ? Math.abs(parsedDebit) : 0;
      if (creditMag > 0 && debitMag > 0) {
        conflictingDebitCreditError =
          'Both Debit and Credit columns have non-zero amounts; edit this row to keep a single amount and type.';
        amount = Math.max(creditMag, debitMag);
        type = creditMag >= debitMag ? 'income' : 'expense';
      } else if (parsedCredit !== null && parsedCredit < 0) {
        conflictingDebitCreditError =
          'Credit column contains a negative/parenthesized amount; confirm whether this is an Expense reversal or positive Income.';
        type = 'expense';
        amount = creditMag;
      } else if (creditMag > 0) {
        type = 'income';
        amount = creditMag;
      } else {
        type = 'expense';
        amount = debitMag;
        if (parsedDebit !== null && parsedDebit < 0) {
          directionAmbiguity =
            'Debit column used a negative value; confirm this is an expense outflow rather than a refund/reversal.';
        }
      }
    } else if (mapping.amount) {
      const parsedSingle = parseSignedAmountMajor(rawAmount);
      const val = parsedSingle ?? 0;
      if (rawType.includes('in') || rawType.includes('credit') || rawType.includes('sale') || rawType === 'cr') {
        type = 'income';
        amount = Math.abs(val);
      } else if (rawType.includes('out') || rawType.includes('debit') || rawType.includes('exp') || rawType === 'dr') {
        type = 'expense';
        amount = Math.abs(val);
      } else if (val < 0) {
        type = 'expense';
        amount = Math.abs(val);
      } else if (val > 0) {
        const inferred = inferDirectionFromNarration(`${rawDescription} ${rawCounterparty}`);
        if (inferred) {
          type = inferred;
          directionAmbiguity = `Direction inferred as ${inferred === 'income' ? 'Income' : 'Expense'} from narration; verify before saving.`;
        } else {
          type = 'income';
          directionAmbiguity = 'No Type or Debit/Credit column mapped; verify whether this positive amount is Income or Expense.';
        }
        amount = val;
      }
    }

    const rawStatus = mapping.status ? (row[mapping.status] || '').toLowerCase() : '';
    let status: TransactionStatus = 'valid';
    if (rawStatus.includes('void')) status = 'voided';
    else if (rawStatus.includes('del')) status = 'deleted';
    else if (rawStatus.includes('pend') || rawStatus.includes('unpaid')) status = 'pending';

    const description = rawDescription || 'Imported ledger entry';
    const derivedCounterparty =
      rawCounterparty ||
      (rawDescription ? rawDescription.split(' - ')[0].trim().slice(0, 60) : '') ||
      'Unspecified Counterparty';

    const suggestedCategory = suggestCategoryForRow({
      description,
      counterparty: derivedCounterparty,
      type,
      businessType,
    });
    const category = rawCategory || suggestedCategory;
    const categoryWasSuggested = !rawCategory;

    const reference = rawOriginalRef || `IMP-${idx + 1}`;
    const paymentMethod = normalizePaymentMethod(
      mapping.paymentMethod ? row[mapping.paymentMethod] : '',
      rawDescription
    );
    const account = (mapping.account ? row[mapping.account] : '').trim() || defaultAccount;

    const validation = validateFinancialEntryCandidate({
      recordKind: 'transaction',
      date: normalizedDate || '',
      amount,
      counterparty: derivedCounterparty,
      category,
      description,
      requireSpecificCounterparty: false,
    });

    const validationError = conflictingDebitCreditError || validation.errors[0] || null;

    const ambiguityNotes: string[] = [];
    if (directionAmbiguity) ambiguityNotes.push(directionAmbiguity);
    if (!rawCounterparty || isGenericCounterparty(derivedCounterparty)) {
      ambiguityNotes.push('Counterparty was missing or generic and inferred from narration.');
    }
    if (!rawDescription) {
      ambiguityNotes.push('Description column was unmapped or blank.');
    }
    if (!rawOriginalRef) {
      ambiguityNotes.push('No original reference number in source file.');
    }

    return {
      tempId: `imp-${sheet.fileHash.slice(0, 8)}-${idx + 1}`,
      rowNumber: idx + 1,
      included: validationError === null,
      date: normalizedDate || rawDate,
      rawDate,
      type,
      status,
      amount: validation.normalizedAmount ?? amount,
      rawDebit,
      rawCredit,
      rawAmount,
      category: category.slice(0, 80),
      suggestedCategory,
      categoryWasSuggested,
      counterparty: derivedCounterparty.slice(0, 140),
      paymentMethod,
      account: account.slice(0, 80),
      reference: reference.slice(0, 64),
      originalReference: rawOriginalRef.slice(0, 64),
      description: description.slice(0, 300),
      source: sheet.source,
      validationError,
      ambiguityReason: ambiguityNotes.length > 0 ? ambiguityNotes.join(' ') : null,
      isPossibleDuplicate: false,
      duplicateReason: null,
      duplicateMatchId: null,
    };
  });

  return detectCandidateDuplicates(rawCandidates, existingTransactions);
}

/**
 * Computes day difference |dateA - dateB| for YYYY-MM-DD strings.
 */
function daysBetweenIso(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.round(Math.abs(a - b) / (1000 * 60 * 60 * 24));
}

function tokenOverlapScore(a: string, b: string): number {
  const tokensA = new Set(normalizeComparableText(a).split(' ').filter((w) => w.length >= 3));
  const tokensB = new Set(normalizeComparableText(b).split(' ').filter((w) => w.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared++;
  }
  return shared;
}

/**
 * Generates suggested (NEVER auto-confirmed) reconciliation matches comparing uploaded Bank/POS imports
 * (`csv_import` | `excel_import`) against manually entered/ledger transactions (`manual` | `demo`).
 */
export function findReconciliationSuggestions(
  transactions: Transaction[],
  existingRecords: ReconciliationRecord[] = []
): ReconciliationSuggestion[] {
  const confirmedOrRejectedImportedIds = new Set(
    existingRecords.map((r) => r.importedTxId)
  );
  const alreadyConfirmedManualIds = new Set(
    existingRecords
      .filter((r) => r.status === 'confirmed' && r.matchedTxId)
      .map((r) => r.matchedTxId as string)
  );

  const importedTxs = transactions.filter(
    (t) =>
      t.status !== 'voided' &&
      t.status !== 'deleted' &&
      (t.source === 'csv_import' || t.source === 'excel_import') &&
      !confirmedOrRejectedImportedIds.has(t.id) &&
      !t.reconciledTransactionId
  );

  const manualTxs = transactions.filter(
    (t) =>
      t.status !== 'voided' &&
      t.status !== 'deleted' &&
      (t.source === 'manual' || t.source === 'demo') &&
      !alreadyConfirmedManualIds.has(t.id) &&
      !t.reconciledTransactionId
  );

  const suggestions: ReconciliationSuggestion[] = [];

  for (const imp of importedTxs) {
    const impMinor = parseToMinorUnits(imp.amount) ?? 0;
    if (impMinor <= 0) continue;

    let bestSuggestion: ReconciliationSuggestion | null = null;

    for (const man of manualTxs) {
      if (man.type !== imp.type) continue;
      const manMinor = parseToMinorUnits(man.amount) ?? 0;
      if (manMinor !== impMinor) continue;

      const dayDiff = daysBetweenIso(imp.date, man.date);
      const impRef = (imp.originalReference || imp.reference || '').trim().toLowerCase();
      const manRef = (man.reference || '').trim().toLowerCase();
      const exactRefMatch =
        Boolean(impRef && manRef) &&
        !isAutoPlaceholderReference(impRef) &&
        !isAutoPlaceholderReference(manRef) &&
        (impRef === manRef || impRef.includes(manRef) || manRef.includes(impRef));

      if (dayDiff > 4 && !exactRefMatch) continue;

      let score = 50; // exact minor-unit amount & direction
      const reasons: string[] = [
        `Exact amount & ${imp.type === 'income' ? 'inflow' : 'outflow'} direction match`,
      ];

      if (dayDiff === 0) {
        score += 30;
        reasons.push('Same transaction date');
      } else if (dayDiff <= 3) {
        score += 20 - dayDiff * 3;
        reasons.push(`${dayDiff} day${dayDiff === 1 ? '' : 's'} date offset (settlement timing)`);
      }

      if (exactRefMatch) {
        score += 40;
        reasons.push(`Matching reference (${man.reference})`);
      }

      const cpOverlap = tokenOverlapScore(imp.counterparty, man.counterparty);
      const descOverlap = tokenOverlapScore(
        `${imp.counterparty} ${imp.description}`,
        `${man.counterparty} ${man.description}`
      );
      if (cpOverlap > 0) {
        score += 20;
        reasons.push(`Counterparty similarity (${man.counterparty})`);
      } else if (descOverlap > 0) {
        score += 12;
        reasons.push('Description keyword match');
      }

      if (!bestSuggestion || score > bestSuggestion.score) {
        bestSuggestion = {
          importedTx: imp,
          candidateTx: man,
          confidence: score >= 85 ? 'high' : 'medium',
          score,
          reasons,
          dayDiff,
        };
      }
    }

    if (bestSuggestion) {
      suggestions.push(bestSuggestion);
    }
  }

  return suggestions.sort((a, b) => b.score - a.score);
}

export function downloadSampleTemplateCsv(): void {
  const sampleRows = [
    {
      Date: '2026-11-20',
      Description: '120 cartons beverage & detergent settlement',
      Debit: '',
      Credit: '1450000',
      Reference: 'INV-2026-1188',
      Counterparty: 'Oshodi Traders Association',
      Account: 'Zenith Commercial Main',
      'Payment Method': 'Bank Transfer',
      Category: 'Wholesale Goods Sales',
    },
    {
      Date: '2026-11-21',
      Description: 'Lagos Mainland van dispatch & diesel',
      Debit: '380000',
      Credit: '',
      Reference: 'TRN-2026-1121',
      Counterparty: 'Kano-Lagos Haulage Co.',
      Account: 'GTBank Operations',
      'Payment Method': 'Bank Transfer',
      Category: '',
    },
  ];
  const csv = Papa.unparse(sampleRows);
  triggerBrowserDownload(csv, 'cashlens-import-template.csv', 'text/csv;charset=utf-8;');
}

export function exportTransactionsToCsv(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  settings: Business,
  period: ReportingPeriod
): void {
  const metrics = calculateFinancialMetrics(transactions, receivables, payables, settings, period);
  const classified = classifyTransactions(transactions, settings, receivables, payables);
  const filtered = classified
    .filter(
      (c) =>
        c.included &&
        c.tx.date >= metrics.startDate &&
        c.tx.date <= metrics.endDate
    )
    .map((c) => c.tx)
    .sort((a, b) => b.date.localeCompare(a.date));

  const sanitizeCsvCell = (val: string): string => {
    const str = String(val ?? '');
    return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  };

  const rows = filtered.map((t) => ({
    Date: t.date,
    Type: t.type,
    Status: t.status,
    Amount: t.amount,
    Currency: settings.currency,
    Category: sanitizeCsvCell(t.category),
    Account: sanitizeCsvCell(t.account),
    Counterparty: sanitizeCsvCell(t.counterparty),
    'Payment Method': t.paymentMethod,
    Reference: sanitizeCsvCell(t.reference),
    'Original Import Ref': sanitizeCsvCell(t.originalReference || ''),
    'Import Source File': sanitizeCsvCell(t.importFileName || ''),
    Description: sanitizeCsvCell(t.description),
    Notes: sanitizeCsvCell(t.notes),
  }));

  const csv = Papa.unparse(rows);
  const safeName = settings.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  triggerBrowserDownload(csv, `${safeName}-financial-report-${period}.csv`, 'text/csv;charset=utf-8;');
}

export function sanitizePdfText(value: string): string {
  return String(value ?? '')
    .replace(/\u20a6/g, 'NGN ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatPdfCurrency(amount: number, currency: CurrencyCode = 'NGN'): string {
  const numeric = Number.isFinite(amount) ? amount : 0;
  const absVal = Math.abs(numeric);
  const decimals = currency === 'NGN' ? (Math.round(absVal * 100) % 100 === 0 ? 0 : 2) : 2;
  const formattedNumber = absVal.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const sign = numeric < 0 ? '-' : '';
  return `${sign}${currency} ${formattedNumber}`;
}

export function buildFinancialSummaryPdfDocument(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  settings: Business,
  period: ReportingPeriod
): jsPDF {
  const metrics = calculateFinancialMetrics(transactions, receivables, payables, settings, period);
  const { incomeCategories, expenseCategories } = buildCategoryBreakdown(
    transactions,
    receivables,
    payables,
    settings,
    period
  );
  const businessTypeLabel = sanitizePdfText(
    BUSINESS_TYPE_TEMPLATES[settings.businessType]?.label || settings.businessType
  );
  const cur = settings.currency;
  const safeBizName = sanitizePdfText(settings.name);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4', compress: false });

  doc.setFillColor(15, 41, 74);
  doc.rect(0, 0, 595, 86, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.text('CashLens AI - Financial Summary Report', 40, 38);
  doc.setFontSize(10);
  doc.text(
    sanitizePdfText(
      `${safeBizName} | ${businessTypeLabel} | Currency: ${cur}${settings.isDemo ? ' | Fictional Demo Data' : ''}`
    ),
    40,
    58
  );
  doc.text(
    sanitizePdfText(
      `Reporting Period: ${metrics.periodLabel} (${formatDisplayDate(metrics.startDate)} - ${formatDisplayDate(metrics.endDate)})`
    ),
    40,
    73
  );

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(12);
  doc.text('1. Executive Cash & Liquidity Summary', 40, 116);

  autoTable(doc, {
    startY: 126,
    head: [['Metric', 'Amount', 'Calculation Basis']],
    body: [
      [
        'Period Opening Cash Balance',
        formatPdfCurrency(metrics.openingCashBalance, cur),
        sanitizePdfText(metrics.derivations.recordedCashPosition.formula),
      ],
      [
        'Total Income (Cash Received)',
        formatPdfCurrency(metrics.totalMoneyReceived, cur),
        `${metrics.settledInflowCount} valid inflows`,
      ],
      [
        'Total Expenses (Cash Spent)',
        formatPdfCurrency(metrics.totalMoneySpent, cur),
        `${metrics.settledOutflowCount} valid outflows`,
      ],
      [
        'Net Cash Movement',
        formatPdfCurrency(metrics.netCashMovement, cur),
        'Total income minus total expenses (not profit)',
      ],
      [
        'Recorded Cash Position',
        formatPdfCurrency(metrics.recordedCashPosition, cur),
        'Opening cash + net movement',
      ],
      [
        'Outstanding Receivables',
        formatPdfCurrency(metrics.outstandingReceivables, cur),
        `${metrics.pendingReceivableCount} open/partial invoices`,
      ],
      [
        'Outstanding Payables',
        formatPdfCurrency(metrics.outstandingPayables, cur),
        `${metrics.pendingPayableCount} open/partial supplier bills`,
      ],
    ],
    styles: { fontSize: 9, cellPadding: 6 },
    headStyles: { fillColor: [15, 41, 74] },
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold', minCellWidth: 90 } },
  });

  const afterSummaryY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 330;

  doc.setFontSize(12);
  doc.text('2. Cash Outflows by Category', 40, afterSummaryY + 28);

  autoTable(doc, {
    startY: afterSummaryY + 38,
    head: [['Expense Category', 'Transactions', 'Total Spent', 'Share']],
    body:
      expenseCategories.length > 0
        ? expenseCategories.map((c) => [
            sanitizePdfText(c.category),
            String(c.count),
            formatPdfCurrency(c.total, cur),
            `${c.sharePercent}%`,
          ])
        : [['No valid expenses in selected period', '0', formatPdfCurrency(0, cur), '0%']],
    styles: { fontSize: 9, cellPadding: 5 },
    headStyles: { fillColor: [5, 150, 105] },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
  });

  const afterExpensesY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 520;

  doc.setFontSize(12);
  doc.text('3. Cash Inflows by Category', 40, afterExpensesY + 26);

  autoTable(doc, {
    startY: afterExpensesY + 36,
    head: [['Income Category', 'Transactions', 'Total Received', 'Share']],
    body:
      incomeCategories.length > 0
        ? incomeCategories.map((c) => [
            sanitizePdfText(c.category),
            String(c.count),
            formatPdfCurrency(c.total, cur),
            `${c.sharePercent}%`,
          ])
        : [['No valid inflows in selected period', '0', formatPdfCurrency(0, cur), '0%']],
    styles: { fontSize: 9, cellPadding: 5 },
    headStyles: { fillColor: [15, 41, 74] },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 680;
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Note: Cash position reflects cash-basis liquidity and excludes internal transfers, voided records, and unpaid invoices. Not accounting profit.',
    40,
    Math.min(805, finalY + 24)
  );

  return doc;
}

export function exportFinancialSummaryToPdf(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  settings: Business,
  period: ReportingPeriod
): void {
  const doc = buildFinancialSummaryPdfDocument(
    transactions,
    receivables,
    payables,
    settings,
    period
  );
  const safeName = settings.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  doc.save(`${safeName}-summary-${period}.pdf`);
}

function triggerBrowserDownload(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', fileName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

import { isDemoBusinessId, isLocalPreviewBusinessId } from '../data/demoBusiness';
import { BLUEPRINT_LIMITS, type ImportedFileRecord, type ReconciliationRecord, type Transaction } from '../types/finance';

const TRACE_PREFIX = '[CL|';
const TRACE_SUFFIX = ']';

function sanitizeTagValue(value: string | undefined | null, maxLen: number): string {
  if (!value) return '';
  return value.replace(/[|\[\]\r\n]/g, ' ').trim().slice(0, maxLen);
}

/**
 * Encodes import traceability and reconciliation metadata inside the 300-char Firestore `notes` limit
 * without adding unallowlisted fields to Firestore documents.
 */
export function encodeTraceabilityNotes(tx: Transaction): string {
  const baseNotes = (tx.notes || '').replace(/\s*\[CL\|[^\]]*\]$/, '').trim();
  const parts: string[] = [];

  if (tx.importFileName) {
    parts.push(`f=${sanitizeTagValue(tx.importFileName, 44)}`);
  }
  if (tx.originalReference) {
    parts.push(`r=${sanitizeTagValue(tx.originalReference, 36)}`);
  }
  if (tx.importFileHash) {
    parts.push(`h=${sanitizeTagValue(tx.importFileHash, 16)}`);
  }
  if (tx.importBatchId) {
    parts.push(`b=${sanitizeTagValue(tx.importBatchId, 28)}`);
  }
  if (tx.reconciledTransactionId) {
    parts.push(`rec=${sanitizeTagValue(tx.reconciledTransactionId, 36)}`);
  }

  if (parts.length === 0) {
    return baseNotes.slice(0, BLUEPRINT_LIMITS.MAX_NOTES);
  }

  const tag = `${TRACE_PREFIX}${parts.join('|')}${TRACE_SUFFIX}`;
  const availableForNotes = Math.max(0, BLUEPRINT_LIMITS.MAX_NOTES - tag.length - (baseNotes ? 1 : 0));
  const clippedNotes = baseNotes.slice(0, availableForNotes).trim();
  return clippedNotes ? `${clippedNotes} ${tag}` : tag.slice(0, BLUEPRINT_LIMITS.MAX_NOTES);
}

export function decodeTraceabilityNotes(rawNotes: string): {
  cleanNotes: string;
  importFileName?: string;
  originalReference?: string;
  importFileHash?: string;
  importBatchId?: string;
  reconciledTransactionId?: string | null;
} {
  const input = (rawNotes || '').trim();
  const match = input.match(/\[CL\|([^\]]*)\]$/);
  if (!match) {
    return { cleanNotes: input };
  }

  const cleanNotes = input.slice(0, match.index).trim();
  const pairs = match[1].split('|');
  const out: {
    cleanNotes: string;
    importFileName?: string;
    originalReference?: string;
    importFileHash?: string;
    importBatchId?: string;
    reconciledTransactionId?: string | null;
  } = { cleanNotes };

  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (!val) continue;
    if (key === 'f') out.importFileName = val;
    else if (key === 'r') out.originalReference = val;
    else if (key === 'h') out.importFileHash = val;
    else if (key === 'b') out.importBatchId = val;
    else if (key === 'rec') out.reconciledTransactionId = val;
  }

  return out;
}

const IMPORT_HISTORY_KEY_PREFIX = 'cashlens_imported_files_v1_';
const RECONCILIATION_KEY_PREFIX = 'cashlens_reconciliations_v1_';

function isLocalSessionStorageAllowed(businessId: string): boolean {
  return isDemoBusinessId(businessId) || isLocalPreviewBusinessId(businessId);
}

function safeGetStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function clearLocalTraceabilityCache(businessId: string): void {
  const storage = safeGetStorage();
  if (!storage || !businessId) return;
  try {
    storage.removeItem(`${IMPORT_HISTORY_KEY_PREFIX}${businessId}`);
    storage.removeItem(`${RECONCILIATION_KEY_PREFIX}${businessId}`);
  } catch {
    // Ignore storage removal errors
  }
}

export function loadImportedFileHistory(businessId: string): ImportedFileRecord[] {
  const storage = safeGetStorage();
  if (!storage || !businessId || !isLocalSessionStorageAllowed(businessId)) return [];
  try {
    const raw = storage.getItem(`${IMPORT_HISTORY_KEY_PREFIX}${businessId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveImportedFileHistory(businessId: string, record: ImportedFileRecord): ImportedFileRecord[] {
  const existing = loadImportedFileHistory(businessId);
  const next = [record, ...existing.filter((item) => item.batchId !== record.batchId)].slice(0, 100);
  const storage = safeGetStorage();
  if (storage && businessId && isLocalSessionStorageAllowed(businessId)) {
    try {
      storage.setItem(`${IMPORT_HISTORY_KEY_PREFIX}${businessId}`, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

export function findPriorImportedFileMatch(
  fileHash: string,
  existingTransactions: Transaction[],
  storedFiles: ImportedFileRecord[]
): ImportedFileRecord | null {
  if (!fileHash) return null;
  const shortHash = fileHash.slice(0, 16);

  const fromHistory = storedFiles.find(
    (f) => f.fileHash === fileHash || f.fileHash.slice(0, 16) === shortHash
  );
  if (fromHistory) return fromHistory;

  const matchingTxs = existingTransactions.filter(
    (tx) =>
      tx.importFileHash &&
      (tx.importFileHash === fileHash || tx.importFileHash.slice(0, 16) === shortHash)
  );
  if (matchingTxs.length > 0) {
    const sample = matchingTxs[0];
    return {
      businessId: sample.businessId,
      fileHash: sample.importFileHash || fileHash,
      fileName: sample.importFileName || 'Previously imported file',
      source: sample.source === 'excel_import' ? 'excel_import' : 'csv_import',
      batchId: sample.importBatchId || 'ledger-recorded',
      importedAt: sample.date,
      totalRowsParsed: matchingTxs.length,
      savedCount: matchingTxs.length,
    };
  }

  return null;
}

export function loadReconciliationRecords(businessId: string): ReconciliationRecord[] {
  const storage = safeGetStorage();
  if (!storage || !businessId || !isLocalSessionStorageAllowed(businessId)) return [];
  try {
    const raw = storage.getItem(`${RECONCILIATION_KEY_PREFIX}${businessId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveReconciliationRecords(
  businessId: string,
  records: ReconciliationRecord[]
): ReconciliationRecord[] {
  const storage = safeGetStorage();
  if (storage && businessId && isLocalSessionStorageAllowed(businessId)) {
    try {
      storage.setItem(`${RECONCILIATION_KEY_PREFIX}${businessId}`, JSON.stringify(records));
    } catch {
      // Ignore quota errors
    }
  }
  return records;
}

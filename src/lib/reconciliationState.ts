import type {
  ReconciliationRecord,
  ReconciliationSuggestion,
  Transaction,
} from '../types/finance';

export interface ReconciliationPartition {
  confirmedItems: Transaction[];
  suggestedItems: Transaction[];
  unmatchedItems: Transaction[];
}

/**
 * Determines whether an imported transaction is confirmed reconciled.
 * Handles both explicit ReconciliationRecord entries and fallback tx.reconciledTransactionId
 * linkage (unless an explicit rejected record exists for that row).
 */
export function isImportedConfirmed(
  importedTx: Transaction,
  recRecord?: ReconciliationRecord
): boolean {
  if (recRecord?.status === 'confirmed') return true;
  if (recRecord?.status === 'rejected') return false;
  return Boolean(importedTx.reconciledTransactionId);
}

/**
 * Partitions imported transactions into three mutually exclusive buckets:
 * confirmed, suggested, and unmatched.
 * Guarantees: confirmedItems.length + suggestedItems.length + unmatchedItems.length === importedTxs.length
 * and ignores orphaned reconciliationRecords whose imported transaction no longer exists.
 */
export function classifyReconciliationItems(
  importedTxs: Transaction[],
  recordByImportedId: ReadonlyMap<string, ReconciliationRecord>,
  suggestionByImportedId: ReadonlyMap<string, ReconciliationSuggestion>
): ReconciliationPartition {
  const confirmedItems: Transaction[] = [];
  const suggestedItems: Transaction[] = [];
  const unmatchedItems: Transaction[] = [];

  for (const tx of importedTxs) {
    const rec = recordByImportedId.get(tx.id);
    if (isImportedConfirmed(tx, rec)) {
      confirmedItems.push(tx);
    } else if (suggestionByImportedId.has(tx.id)) {
      suggestedItems.push(tx);
    } else {
      unmatchedItems.push(tx);
    }
  }

  return {
    confirmedItems,
    suggestedItems,
    unmatchedItems,
  };
}

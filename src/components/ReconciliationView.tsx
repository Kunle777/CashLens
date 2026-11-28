import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  FileSpreadsheet,
  GitCompareArrows,
  Link2,
  RotateCcw,
  Upload,
  XCircle,
} from 'lucide-react';
import { formatCurrency, formatDisplayDate } from '../lib/finance';
import { findReconciliationSuggestions } from '../lib/importExport';
import { classifyReconciliationItems, isImportedConfirmed } from '../lib/reconciliationState';
import { EmptyState, PageHeader } from './ui/Patterns';
import type {
  Business,
  ReconciliationRecord,
  ReconciliationSuggestion,
  Transaction,
} from '../types/finance';

interface ReconciliationViewProps {
  settings: Business;
  transactions: Transaction[];
  reconciliationRecords: ReconciliationRecord[];
  onOpenImportModal: () => void;
  onConfirmMatch: (params: {
    importedTx: Transaction;
    matchedTx: Transaction;
    voidDuplicateTarget: 'none' | 'imported' | 'manual';
  }) => Promise<void> | void;
  onDismissSuggestion: (importedTxId: string) => void;
  onUndoReconciliation: (record: ReconciliationRecord) => Promise<void> | void;
}

type ReconciliationFilter = 'all' | 'suggested' | 'unmatched' | 'reconciled';

export function ReconciliationView({
  settings,
  transactions,
  reconciliationRecords,
  onOpenImportModal,
  onConfirmMatch,
  onDismissSuggestion,
  onUndoReconciliation,
}: ReconciliationViewProps) {
  const [filter, setFilter] = useState<ReconciliationFilter>('all');
  const [manualLinkSelections, setManualLinkSelections] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const importedTxs = useMemo(
    () =>
      transactions
        .filter(
          (t) =>
            (t.source === 'csv_import' || t.source === 'excel_import') &&
            t.status !== 'deleted'
        )
        .sort((a, b) => b.date.localeCompare(a.date)),
    [transactions]
  );

  const manualTxs = useMemo(
    () =>
      transactions
        .filter(
          (t) =>
            (t.source === 'manual' || t.source === 'demo') &&
            t.status !== 'voided' &&
            t.status !== 'deleted'
        )
        .sort((a, b) => b.date.localeCompare(a.date)),
    [transactions]
  );

  const suggestions = useMemo(
    () => findReconciliationSuggestions(transactions, reconciliationRecords),
    [transactions, reconciliationRecords]
  );

  const suggestionByImportedId = useMemo(() => {
    const map = new Map<string, ReconciliationSuggestion>();
    for (const s of suggestions) {
      map.set(s.importedTx.id, s);
    }
    return map;
  }, [suggestions]);

  const recordByImportedId = useMemo(() => {
    const map = new Map<string, ReconciliationRecord>();
    for (const r of reconciliationRecords) {
      map.set(r.importedTxId, r);
    }
    return map;
  }, [reconciliationRecords]);

  const txById = useMemo(() => {
    const map = new Map<string, Transaction>();
    for (const t of transactions) {
      map.set(t.id, t);
    }
    return map;
  }, [transactions]);

  const partition = useMemo(
    () =>
      classifyReconciliationItems(
        importedTxs,
        recordByImportedId,
        suggestionByImportedId
      ),
    [importedTxs, recordByImportedId, suggestionByImportedId]
  );

  const confirmedCount = partition.confirmedItems.length;
  const suggestedCount = partition.suggestedItems.length;
  const unmatchedCount = partition.unmatchedItems.length;

  const displayedImported = useMemo(() => {
    if (filter === 'suggested') return partition.suggestedItems;
    if (filter === 'reconciled') return partition.confirmedItems;
    if (filter === 'unmatched') return partition.unmatchedItems;
    return importedTxs;
  }, [filter, importedTxs, partition]);

  async function runMatchAction(
    importedTx: Transaction,
    matchedTx: Transaction,
    voidDuplicateTarget: 'none' | 'imported' | 'manual'
  ) {
    setBusyId(importedTx.id);
    try {
      await onConfirmMatch({ importedTx, matchedTx, voidDuplicateTarget });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        title="Bank & POS Statement Reconciliation"
        icon={<GitCompareArrows className="w-4 h-4 text-[#0F294A]" />}
        subtitle="Compare uploaded bank or POS transactions against manually entered sales and expense records. Potential matches are surfaced as suggestions and require your explicit approval."
        actions={
          <button
            type="button"
            onClick={onOpenImportModal}
            className="min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] whitespace-nowrap shrink-0 w-full sm:w-auto"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import Bank / POS Sheet</span>
          </button>
        }
      />

      {/* Summary Grid */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Uploaded Bank / POS Rows</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
            {importedTxs.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            From CSV &amp; Excel statement imports
          </div>
        </div>
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Suggested Matches</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-amber-700 mt-1">
            {suggestedCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Pending your explicit review</div>
        </div>
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Confirmed Reconciled</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {confirmedCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Verified against manual ledger</div>
        </div>
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
          <div className="text-xs text-slate-500">Manual Ledger Entries</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
            {manualTxs.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {unmatchedCount} imported row(s) unmatched
          </div>
        </div>
      </div>

      {/* Empty State */}
      {importedTxs.length === 0 ? (
        <EmptyState
          icon={<FileSpreadsheet className="w-8 h-8 text-slate-400" />}
          title="No uploaded bank or POS statements yet"
          description="Import a bank statement or POS settlement export (.csv or .xlsx) to compare rows side-by-side with your manually entered sales and supplier payments."
          action={
            <button
              type="button"
              onClick={onOpenImportModal}
              className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import First Statement</span>
            </button>
          }
        />
      ) : (
        <div className="space-y-4">
          {/* Segmented Filter Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex sm:inline-flex items-center gap-1 p-1 bg-slate-200/75 rounded-lg text-xs w-full sm:w-auto max-w-full overflow-x-auto">
              {(
                [
                  ['all', `All Uploaded (${importedTxs.length})`],
                  ['suggested', `Suggested (${suggestedCount})`],
                  ['unmatched', `Unmatched (${unmatchedCount})`],
                  ['reconciled', `Confirmed (${confirmedCount})`],
                ] as Array<[ReconciliationFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 ${
                    filter === key
                      ? 'bg-white text-[#0F1E36] shadow-sm'
                      : 'text-slate-600 hover:text-[#0F1E36]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Side-by-Side Comparison Rows */}
          {displayedImported.length === 0 ? (
            <div className="bg-white border border-slate-200/90 rounded-xl p-8 text-center text-xs text-slate-500">
              No imported transactions fall under this reconciliation filter.
            </div>
          ) : (
            <div className="space-y-3">
              {displayedImported.map((impTx) => {
                const suggestion = suggestionByImportedId.get(impTx.id);
                const recRecord = recordByImportedId.get(impTx.id);
                const isConfirmed = isImportedConfirmed(impTx, recRecord);
                const matchedTxId = recRecord?.matchedTxId || impTx.reconciledTransactionId || null;
                const confirmedPartner =
                  isConfirmed && matchedTxId ? txById.get(matchedTxId) : undefined;
                const isVoided = impTx.status === 'voided';
                const selectedManualId = manualLinkSelections[impTx.id] || '';
                const selectedManualTx = selectedManualId ? txById.get(selectedManualId) : undefined;

                const linkableManualOptions = manualTxs.filter((m) => m.type === impTx.type);

                return (
                  <div
                    key={impTx.id}
                    className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-5"
                  >
                    {/* Left Column: Imported Bank/POS Transaction */}
                    <div className="space-y-2 pb-4 lg:pb-0 lg:pr-5 border-b lg:border-b-0 lg:border-r border-slate-100">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-slate-500">
                          Uploaded {impTx.source === 'excel_import' ? 'Excel' : 'CSV'} Record
                          {isVoided ? ' · Voided to prevent double-count' : ''}
                        </span>
                        <span className="font-mono tabular-nums text-slate-600">
                          {formatDisplayDate(impTx.date)}
                        </span>
                      </div>

                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-sm font-semibold text-[#0F1E36]">
                            {impTx.counterparty}
                          </div>
                          <div className="text-xs text-slate-600 mt-0.5">{impTx.description}</div>
                        </div>
                        <div
                          className={`text-sm font-bold font-mono tabular-nums whitespace-nowrap ${
                            isVoided
                              ? 'line-through text-slate-400'
                              : impTx.type === 'income'
                                ? 'text-emerald-700'
                                : 'text-[#0F1E36]'
                          }`}
                        >
                          {impTx.type === 'income' ? '+' : '-'}
                          {formatCurrency(impTx.amount, settings.currency)}
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
                        <span>Account: {impTx.account}</span>
                        <span aria-hidden="true">·</span>
                        <span>File: {impTx.importFileName || 'Uploaded sheet'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">
                          Orig Ref: {impTx.originalReference || impTx.reference || '—'}
                        </span>
                      </div>
                    </div>

                    {/* Right Column: Suggested / Confirmed / Manual Link Controls */}
                    <div className="space-y-3 min-w-0">
                      {isConfirmed ? (
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              <span>Confirmed Reconciled Match</span>
                            </div>
                            {recRecord && (
                              <button
                                type="button"
                                disabled={busyId === impTx.id}
                                onClick={() => onUndoReconciliation(recRecord)}
                                className="min-h-[44px] sm:min-h-0 px-2 inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#0F1E36]"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Undo</span>
                              </button>
                            )}
                          </div>

                          {confirmedPartner ? (
                            <div className="pt-2 border-t border-slate-100 text-xs space-y-1">
                              <div className="flex items-center justify-between gap-2 font-semibold text-[#0F1E36]">
                                <span className="break-words">{confirmedPartner.counterparty}</span>
                                <span className="font-mono tabular-nums shrink-0">
                                  {formatCurrency(confirmedPartner.amount, settings.currency)}
                                </span>
                              </div>
                              <div className="text-slate-600 break-words">
                                {formatDisplayDate(confirmedPartner.date)} ·{' '}
                                {confirmedPartner.category} · Ref:{' '}
                                <span className="font-mono">
                                  {confirmedPartner.reference || '—'}
                                </span>
                              </div>
                              {recRecord?.voidedDuplicateTxId && (
                                <div className="text-[11px] text-emerald-700 font-medium">
                                  Duplicate copy voided so cash position is counted once.
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="text-xs text-slate-600">
                              Linked to ledger entry{' '}
                              <span className="font-mono">{matchedTxId || 'manual match'}</span>.
                            </div>
                          )}
                        </div>
                      ) : suggestion ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-amber-800">
                              Suggested Match ({suggestion.confidence === 'high' ? 'High' : 'Medium'}{' '}
                              confidence · Unconfirmed)
                            </span>
                            <span className="font-mono tabular-nums text-slate-500">
                              {formatDisplayDate(suggestion.candidateTx.date)}
                            </span>
                          </div>

                          <div className="pt-2 border-t border-slate-100 text-xs space-y-1">
                            <div className="flex items-center justify-between gap-2 font-semibold text-[#0F1E36]">
                              <span>{suggestion.candidateTx.counterparty}</span>
                              <span className="font-mono tabular-nums">
                                {formatCurrency(suggestion.candidateTx.amount, settings.currency)}
                              </span>
                            </div>
                            <div className="text-slate-600">
                              {suggestion.candidateTx.description} · Ref:{' '}
                              <span className="font-mono">
                                {suggestion.candidateTx.reference || '—'}
                              </span>
                            </div>
                            <div className="text-[11px] text-amber-800">
                              Match basis: {suggestion.reasons.join(' · ')}
                            </div>
                          </div>

                          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={busyId === impTx.id}
                              onClick={() =>
                                runMatchAction(impTx, suggestion.candidateTx, 'imported')
                              }
                              className="min-h-[44px] sm:min-h-0 px-3 py-2 sm:py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 text-center"
                            >
                              Confirm Match &amp; Void Imported Copy
                            </button>
                            <button
                              type="button"
                              disabled={busyId === impTx.id}
                              onClick={() => runMatchAction(impTx, suggestion.candidateTx, 'none')}
                              className="min-h-[44px] sm:min-h-0 px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 text-center"
                            >
                              Confirm &amp; Keep Both
                            </button>
                            <button
                              type="button"
                              disabled={busyId === impTx.id}
                              onClick={() => onDismissSuggestion(impTx.id)}
                              className="min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1 px-2.5 py-2 sm:py-1.5 text-xs font-medium text-slate-600 hover:text-red-700"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Not a Match</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-slate-700">
                              {recRecord?.status === 'rejected'
                                ? 'Suggestion dismissed — Unmatched bank/POS entry'
                                : 'No automatic match found in manual records'}
                            </span>
                          </div>

                          <div className="flex flex-col sm:flex-row gap-2">
                            <select
                              aria-label={`Select manual record to match with ${impTx.counterparty}`}
                              value={selectedManualId}
                              onChange={(e) =>
                                setManualLinkSelections((prev) => ({
                                  ...prev,
                                  [impTx.id]: e.target.value,
                                }))
                              }
                              className="flex-1 min-h-[44px] sm:min-h-0 px-2.5 py-2 sm:py-1.5 text-xs bg-white border border-slate-200 rounded-lg min-w-0"
                            >
                              <option value="">Link manually to an existing record...</option>
                              {linkableManualOptions.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.date} · {m.counterparty} ·{' '}
                                  {formatCurrency(m.amount, settings.currency)}
                                </option>
                              ))}
                            </select>

                            {selectedManualTx && (
                              <button
                                type="button"
                                disabled={busyId === impTx.id}
                                onClick={() => runMatchAction(impTx, selectedManualTx, 'imported')}
                                className="min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] whitespace-nowrap shrink-0"
                              >
                                <Link2 className="w-3.5 h-3.5" />
                                <span>Confirm Link</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

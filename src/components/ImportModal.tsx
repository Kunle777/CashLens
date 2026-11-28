import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FileCheck2,
  FileSpreadsheet,
  GitCompareArrows,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import { getAllCategoriesForBusinessType } from '../data/businessTemplates';
import {
  addMinor,
  minorToMajor,
  normalizeDateInput,
  parseToMinorUnits,
  validateFinancialEntryCandidate,
} from '../engine';
import { formatCurrency } from '../lib/finance';
import {
  autoDetectColumnMapping,
  detectCandidateDuplicates,
  downloadSampleTemplateCsv,
  mapRowsToCandidates,
  parseSpreadsheetFile,
  suggestCategoryForRow,
  type ColumnMapping,
  type ParsedImportCandidate,
  type RawImportSheet,
} from '../lib/importExport';
import { findPriorImportedFileMatch } from '../lib/traceability';
import type {
  Business,
  ImportedFileRecord,
  ImportSummaryResult,
  Transaction,
  TransactionStatus,
  TransactionType,
} from '../types/finance';

interface ImportModalProps {
  settings: Business;
  transactions: Transaction[];
  importedFiles: ImportedFileRecord[];
  onClose: () => void;
  onSaveImported: (
    records: Transaction[],
    fileRecord: ImportedFileRecord,
    summary: ImportSummaryResult
  ) => Promise<void> | void;
  onOpenReconciliation?: () => void;
}

type ImportStep = 'upload' | 'map' | 'review' | 'summary';
type RowFilterTab = 'all' | 'ready' | 'duplicates' | 'attention';

export function ImportModal({
  settings,
  transactions,
  importedFiles,
  onClose,
  onSaveImported,
  onOpenReconciliation,
}: ImportModalProps) {
  const categories = getAllCategoriesForBusinessType(settings.businessType);
  const defaultAccount = settings.ownedAccounts?.[0] || 'Main Bank Account';

  const [step, setStep] = useState<ImportStep>('upload');
  const [sheet, setSheet] = useState<RawImportSheet | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [candidates, setCandidates] = useState<ParsedImportCandidate[]>([]);
  const [duplicateFileMatch, setDuplicateFileMatch] = useState<ImportedFileRecord | null>(null);
  const [overrideDuplicateFile, setOverrideDuplicateFile] = useState(false);

  const [filterTab, setFilterTab] = useState<RowFilterTab>('all');
  const [confirmedReadyToSave, setConfirmedReadyToSave] = useState(false);
  const [importSummary, setImportSummary] = useState<ImportSummaryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setError(null);
    setParsing(true);
    setDuplicateFileMatch(null);
    setOverrideDuplicateFile(false);
    setConfirmedReadyToSave(false);

    try {
      const parsed = await parseSpreadsheetFile(file);
      const detected = autoDetectColumnMapping(parsed.headers);
      const priorMatch = findPriorImportedFileMatch(parsed.fileHash, transactions, importedFiles);

      setSheet(parsed);
      setMapping(detected);

      if (priorMatch) {
        setDuplicateFileMatch(priorMatch);
        setStep('upload');
      } else {
        setStep('map');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to parse spreadsheet file.');
    } finally {
      setParsing(false);
    }
  }

  function handleProceedToPreview() {
    if (!sheet || !mapping) return;
    if (!mapping.date) {
      setError('Please map a Date column before previewing extracted records.');
      return;
    }
    if (!mapping.amount && !mapping.debitAmount && !mapping.creditAmount) {
      setError('Please map an Amount column or Debit/Credit columns before previewing.');
      return;
    }
    setError(null);
    const mapped = mapRowsToCandidates(
      sheet,
      mapping,
      settings.businessType,
      defaultAccount,
      transactions
    );
    setCandidates(mapped);
    setConfirmedReadyToSave(false);
    setFilterTab('all');
    setStep('review');
  }

  function handleMappingChange(key: keyof ColumnMapping, value: string) {
    if (!mapping) return;
    setError(null);
    setMapping({ ...mapping, [key]: value });
  }

  function updateCandidate(tempId: string, patch: Partial<ParsedImportCandidate>) {
    setConfirmedReadyToSave(false);
    setCandidates((prev) => {
      const updatedList = prev.map((c) => {
        if (c.tempId !== tempId) return c;
        const next = { ...c, ...patch };
        if (patch.date !== undefined) {
          const normalized = normalizeDateInput(patch.date);
          if (normalized) next.date = normalized;
        }
        if (patch.type !== undefined && patch.type !== c.type && patch.category === undefined) {
          const validForType = getAllCategoriesForBusinessType(settings.businessType)[patch.type];
          if (c.categoryWasSuggested || !validForType.includes(c.category)) {
            const updatedSuggestion = suggestCategoryForRow({
              description: next.description,
              counterparty: next.counterparty,
              type: patch.type,
              businessType: settings.businessType,
            });
            next.category = updatedSuggestion;
            next.suggestedCategory = updatedSuggestion;
            next.categoryWasSuggested = true;
          }
        }
        const validation = validateFinancialEntryCandidate({
          recordKind: 'transaction',
          date: next.date,
          amount: next.amount,
          counterparty: next.counterparty,
          category: next.category,
          description: next.description,
          requireSpecificCounterparty: false,
        });
        next.validationError = validation.errors[0] || null;
        if (validation.normalizedAmount !== null) {
          next.amount = validation.normalizedAmount;
        }
        if (patch.category !== undefined) {
          next.categoryWasSuggested = false;
        }
        if (next.validationError) {
          next.included = false;
        } else if (patch.included === undefined && c.validationError && !next.validationError) {
          next.included = !next.isPossibleDuplicate;
        }
        return next;
      });
      if (
        patch.date !== undefined ||
        patch.amount !== undefined ||
        patch.type !== undefined ||
        patch.reference !== undefined ||
        patch.counterparty !== undefined
      ) {
        const rechecked = detectCandidateDuplicates(updatedList, transactions);
        return rechecked.map((re, i) => ({
          ...re,
          included:
            re.validationError !== null
              ? false
              : updatedList[i].tempId === tempId && patch.included !== undefined
                ? patch.included
                : updatedList[i].included,
        }));
      }
      return updatedList;
    });
  }

  const stats = useMemo(() => {
    let validSelected = 0;
    let duplicateCount = 0;
    let invalidCount = 0;
    let ambiguousCount = 0;
    let incomeMinor = 0;
    let expenseMinor = 0;

    for (const c of candidates) {
      if (c.isPossibleDuplicate) duplicateCount++;
      if (c.validationError) invalidCount++;
      else if (c.ambiguityReason) ambiguousCount++;

      if (c.included && !c.validationError) {
        validSelected++;
        const m = parseToMinorUnits(c.amount) ?? 0;
        if (c.type === 'income') incomeMinor = addMinor(incomeMinor, m);
        else expenseMinor = addMinor(expenseMinor, m);
      }
    }

    return {
      total: candidates.length,
      validSelected,
      duplicateCount,
      invalidCount,
      ambiguousCount,
      attentionCount: invalidCount + ambiguousCount,
      readyCount: candidates.filter((c) => !c.validationError && !c.isPossibleDuplicate).length,
      incomeTotal: minorToMajor(incomeMinor),
      expenseTotal: minorToMajor(expenseMinor),
    };
  }, [candidates]);

  const filteredCandidates = useMemo(() => {
    switch (filterTab) {
      case 'ready':
        return candidates.filter((c) => !c.validationError && !c.isPossibleDuplicate);
      case 'duplicates':
        return candidates.filter((c) => c.isPossibleDuplicate);
      case 'attention':
        return candidates.filter((c) => Boolean(c.validationError || c.ambiguityReason));
      case 'all':
      default:
        return candidates;
    }
  }, [candidates, filterTab]);

  const validSelected = useMemo(
    () => candidates.filter((c) => c.included && !c.validationError),
    [candidates]
  );

  async function handleConfirmImport() {
    if (!sheet) return;
    if (validSelected.length === 0) {
      setError('Select at least one valid transaction row to save.');
      return;
    }
    if (!confirmedReadyToSave) {
      setError('Please tick the confirmation checkbox after reviewing your records.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const importedAt = new Date().toISOString();

      const records: Transaction[] = validSelected.map((c, idx) => ({
        id: `imp-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        businessId: settings.id,
        date: c.date,
        description: c.description,
        amount: c.amount,
        type: c.type,
        category: c.category,
        paymentMethod: c.paymentMethod,
        account: c.account || defaultAccount,
        reference: c.reference,
        counterparty: c.counterparty,
        status: c.status,
        source: c.source,
        notes: `Imported from ${sheet.fileName}`,
        importBatchId: batchId,
        importFileName: sheet.fileName,
        importFileHash: sheet.fileHash,
        originalReference: c.originalReference || c.reference,
      }));

      const fileRecord: ImportedFileRecord = {
        businessId: settings.id,
        fileHash: sheet.fileHash,
        fileName: sheet.fileName,
        source: sheet.source,
        batchId,
        importedAt,
        totalRowsParsed: candidates.length,
        savedCount: records.length,
      };

      const skippedDuplicateCount = candidates.filter(
        (c) => !c.included && c.isPossibleDuplicate
      ).length;
      const excludedInvalidOrUncheckedCount = candidates.length - records.length;

      const summary: ImportSummaryResult = {
        batchId,
        fileName: sheet.fileName,
        fileHash: sheet.fileHash,
        source: sheet.source,
        totalRowsParsed: candidates.length,
        savedCount: records.length,
        skippedDuplicateCount,
        excludedInvalidOrUncheckedCount,
        totalIncomeSaved: stats.incomeTotal,
        totalExpenseSaved: stats.expenseTotal,
        importedAt,
      };

      await onSaveImported(records, fileRecord, summary);
      setImportSummary(summary);
      setStep('summary');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save imported records.');
    } finally {
      setSaving(false);
    }
  }

  const stepIndex = step === 'upload' ? 1 : step === 'map' ? 2 : step === 'review' ? 3 : 4;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-[#0F1E36]">
              Import Bank, POS or Spreadsheet Records
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload CSV or Excel files, map columns, review duplicates &amp; categories, and
              confirm before saving.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 4-Stage Workflow Stepper */}
        <div className="px-5 py-2.5 bg-[#F7F8F6] border-b border-slate-200/80 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs shrink-0">
          {[
            { num: 1, label: '1. Upload File' },
            { num: 2, label: '2. Map Columns' },
            { num: 3, label: '3. Preview, Edit & Confirm' },
            { num: 4, label: '4. Import Summary' },
          ].map((s) => (
            <div
              key={s.num}
              className={`px-3 py-1.5 rounded-md font-medium truncate ${
                stepIndex === s.num
                  ? 'bg-[#0F294A] text-white'
                  : stepIndex > s.num
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'text-slate-500 bg-white border border-slate-200'
              }`}
            >
              {s.label}
            </div>
          ))}
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-5">
          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* STEP 1: UPLOAD FILE + DUPLICATE FILE GUARD */}
          {step === 'upload' && (
            <div className="space-y-4">
              <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-10 cursor-pointer hover:border-emerald-600 hover:bg-[#F7F8F6] transition-colors">
                <Upload className="w-8 h-8 text-slate-400 mb-3" />
                <span className="text-sm font-semibold text-[#0F1E36]">
                  {parsing ? 'Reading spreadsheet columns...' : 'Choose a CSV or Excel workbook'}
                </span>
                <span className="text-xs text-slate-500 mt-1">
                  Supports .csv, .xlsx, and .xls files (up to {2000} rows per import)
                </span>
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  disabled={parsing}
                  className="hidden"
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    e.target.value = '';
                    handleFileSelect(selected);
                  }}
                />
              </label>

              {parsing && (
                <div role="status" aria-live="polite" aria-busy="true" className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                  <span className="sr-only">Reading spreadsheet preview</span>
                  {[0, 1, 2, 3].map((row) => (
                    <div key={row} className="grid grid-cols-3 gap-3">
                      <div className="h-4 rounded bg-slate-200/70 motion-safe:animate-pulse motion-reduce:animate-none" />
                      <div className="h-4 rounded bg-slate-200/70 motion-safe:animate-pulse motion-reduce:animate-none" />
                      <div className="h-4 rounded bg-slate-200/70 motion-safe:animate-pulse motion-reduce:animate-none" />
                    </div>
                  ))}
                </div>
              )}

              {duplicateFileMatch && sheet && (
                <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl space-y-3">
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="space-y-1 text-xs">
                      <div className="font-semibold text-amber-950">
                        This exact file appears to have already been imported
                      </div>
                      <p className="text-amber-900 leading-relaxed">
                        File <strong>{sheet.fileName}</strong> matches the content fingerprint of{' '}
                        <strong>{duplicateFileMatch.fileName}</strong> (saved{' '}
                        {duplicateFileMatch.savedCount} record
                        {duplicateFileMatch.savedCount === 1 ? '' : 's'} · Batch{' '}
                        <span className="font-mono">{duplicateFileMatch.batchId}</span>).
                        CashLens blocks duplicate file processing by default to prevent
                        double-counting.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSheet(null);
                        setDuplicateFileMatch(null);
                      }}
                      className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Upload a Different File
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOverrideDuplicateFile(true);
                        setStep('map');
                      }}
                      className="px-3.5 py-2 text-xs font-medium text-amber-950 bg-amber-200/80 border border-amber-400 rounded-lg hover:bg-amber-200"
                    >
                      Proceed &amp; Review Rows Anyway
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-[#F7F8F6] border border-slate-200 rounded-xl">
                <div className="flex items-start gap-3">
                  <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-[#0F1E36]">
                      Need a ready-to-test Nigerian SME spreadsheet?
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Download a sample CSV template with Date, Description, Debit, Credit, and
                      Reference columns.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={downloadSampleTemplateCsv}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Sample CSV</span>
                </button>
              </div>

              <div className="p-3.5 bg-amber-50/75 border border-amber-200/90 rounded-xl text-xs text-amber-950 leading-relaxed">
                <strong className="font-semibold">Importing historical bank or POS statements?</strong>{' '}
                Ensure your <strong>Opening Cash Balance</strong> in Business Settings is set to
                the balance <em>before the earliest date in your file</em> — not today&apos;s ending
                balance, otherwise imported inflows and outflows will be added on top of today&apos;s
                figure.
              </div>
            </div>
          )}

          {/* STEP 2: IDENTIFY & MAP COLUMNS */}
          {step === 'map' && sheet && mapping && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200/80">
                <div className="text-xs text-slate-700 space-y-0.5">
                  <div className="font-semibold text-[#0F1E36]">
                    Detected {sheet.headers.length} columns across {sheet.rows.length} rows in{' '}
                    <span className="font-mono">{sheet.fileName}</span>
                    {sheet.sheetName ? ` (Sheet: ${sheet.sheetName})` : ''}
                  </div>
                  <div className="text-slate-500">
                    File fingerprint:{' '}
                    <span className="font-mono">{sheet.fileHash.slice(0, 16)}</span>
                    {overrideDuplicateFile &&
                      ' · Duplicate-file warning overridden for manual review'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStep('upload')}
                  className="text-xs font-semibold text-emerald-700 hover:underline self-start"
                >
                  Choose Another File
                </button>
              </div>

              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-[#0F1E36]">
                  Core Statement Columns (Required for Accurate Extraction)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  {(
                    [
                      ['date', 'Date *'],
                      ['description', 'Description / Narration'],
                      ['debitAmount', 'Debit (Money Out)'],
                      ['creditAmount', 'Credit (Money In)'],
                      ['amount', 'Amount (Single Col)'],
                      ['reference', 'Reference / Ref No'],
                    ] as Array<[keyof ColumnMapping, string]>
                  ).map(([fieldKey, label]) => (
                    <div key={fieldKey}>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        {label}
                      </label>
                      <select
                        aria-label={`Map ${label}`}
                        value={mapping[fieldKey]}
                        onChange={(e) => handleMappingChange(fieldKey, e.target.value)}
                        className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                      >
                        <option value="">-- Not mapped --</option>
                        {sheet.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-3 pt-2 border-t border-slate-100">
                <h3 className="text-xs font-semibold text-slate-700">
                  Optional Enrichment Columns (Auto-Suggested When Unmapped)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  {(
                    [
                      ['counterparty', 'Counterparty / Party'],
                      ['category', 'Category'],
                      ['type', 'Type (In/Out)'],
                      ['paymentMethod', 'Payment Channel'],
                      ['account', 'Bank / Account'],
                      ['status', 'Status'],
                    ] as Array<[keyof ColumnMapping, string]>
                  ).map(([fieldKey, label]) => (
                    <div key={fieldKey}>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        {label}
                      </label>
                      <select
                        aria-label={`Map ${label}`}
                        value={mapping[fieldKey]}
                        onChange={(e) => handleMappingChange(fieldKey, e.target.value)}
                        className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                      >
                        <option value="">-- Auto / Default --</option>
                        {sheet.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Raw sample preview */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 bg-[#F7F8F6] border-b border-slate-200 text-xs font-semibold text-[#0F1E36]">
                  Sample Source Rows (First {Math.min(3, sheet.rows.length)} of {sheet.rows.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-[#F7F8F6] border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="py-2 px-3">Row</th>
                        <th className="py-2 px-3">Date ({mapping.date || 'Unmapped'})</th>
                        <th className="py-2 px-3">
                          Description ({mapping.description || 'Unmapped'})
                        </th>
                        <th className="py-2 px-3 text-right">
                          Debit ({mapping.debitAmount || '—'})
                        </th>
                        <th className="py-2 px-3 text-right">
                          Credit ({mapping.creditAmount || '—'})
                        </th>
                        <th className="py-2 px-3 text-right">Amount ({mapping.amount || '—'})</th>
                        <th className="py-2 px-3">Reference ({mapping.reference || '—'})</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sheet.rows.slice(0, 3).map((row, idx) => (
                        <tr key={idx}>
                          <td className="py-2 px-3 font-mono text-slate-500">#{idx + 1}</td>
                          <td className="py-2 px-3 font-mono whitespace-nowrap">
                            {mapping.date ? row[mapping.date] || '—' : '—'}
                          </td>
                          <td className="py-2 px-3 max-w-xs truncate">
                            {mapping.description ? row[mapping.description] || '—' : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {mapping.debitAmount ? row[mapping.debitAmount] || '—' : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {mapping.creditAmount ? row[mapping.creditAmount] || '—' : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {mapping.amount ? row[mapping.amount] || '—' : '—'}
                          </td>
                          <td className="py-2 px-3 font-mono">
                            {mapping.reference ? row[mapping.reference] || '—' : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: PREVIEW, DUPLICATE DETECTION, CATEGORY SUGGESTIONS, EDITING & CONFIRMATION */}
          {step === 'review' && sheet && mapping && (
            <div className="space-y-4">
              {/* Review metrics strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="p-3 bg-[#F7F8F6] border border-slate-200 rounded-lg">
                  <div className="text-slate-500">Total Parsed Rows</div>
                  <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-0.5">
                    {stats.total}
                  </div>
                </div>
                <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-lg">
                  <div className="text-emerald-800">Selected to Save</div>
                  <div className="text-base font-bold font-mono tabular-nums text-emerald-900 mt-0.5">
                    {stats.validSelected}
                  </div>
                </div>
                <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-lg">
                  <div className="text-amber-800">Possible Duplicates</div>
                  <div className="text-base font-bold font-mono tabular-nums text-amber-950 mt-0.5">
                    {stats.duplicateCount}
                  </div>
                </div>
                <div className="p-3 bg-red-50/80 border border-red-200 rounded-lg">
                  <div className="text-red-800">Invalid / Ambiguous</div>
                  <div className="text-base font-bold font-mono tabular-nums text-red-900 mt-0.5">
                    {stats.invalidCount} invalid · {stats.ambiguousCount} review
                  </div>
                </div>
                <div className="p-3 bg-[#F7F8F6] border border-slate-200 rounded-lg">
                  <div className="text-slate-500">Selected Net Preview</div>
                  <div className="text-xs font-mono tabular-nums text-[#0F1E36] mt-1 font-semibold">
                    +{formatCurrency(stats.incomeTotal, settings.currency)} / -
                    {formatCurrency(stats.expenseTotal, settings.currency)}
                  </div>
                </div>
              </div>

              {/* Filter tabs & bulk controls */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs overflow-x-auto max-w-full">
                  {(
                    [
                      ['all', `All Rows (${stats.total})`],
                      ['ready', `Ready (${stats.readyCount})`],
                      ['duplicates', `Duplicates (${stats.duplicateCount})`],
                      ['attention', `Ambiguous / Invalid (${stats.attentionCount})`],
                    ] as Array<[RowFilterTab, string]>
                  ).map(([tabKey, tabLabel]) => (
                    <button
                      key={tabKey}
                      type="button"
                      onClick={() => setFilterTab(tabKey)}
                      className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 ${
                        filterTab === tabKey
                          ? 'bg-white text-[#0F1E36] shadow-sm'
                          : 'text-slate-600 hover:text-[#0F1E36]'
                      }`}
                    >
                      {tabLabel}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmedReadyToSave(false);
                      setCandidates((prev) =>
                        prev.map((c) => ({
                          ...c,
                          included: !c.validationError && !c.isPossibleDuplicate,
                        }))
                      );
                    }}
                    className="font-medium text-emerald-700 hover:underline whitespace-nowrap"
                  >
                    Select Non-Duplicate Valid
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmedReadyToSave(false);
                      setCandidates((prev) => prev.map((c) => ({ ...c, included: false })));
                    }}
                    className="font-medium text-slate-600 hover:underline whitespace-nowrap"
                  >
                    Deselect All
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep('map')}
                    className="font-medium text-[#0F294A] hover:underline whitespace-nowrap"
                  >
                    Edit Column Mapping
                  </button>
                </div>
              </div>

              {/* Mobile Review Cards */}
              <div className="md:hidden space-y-3 max-h-[48vh] overflow-y-auto pr-0.5">
                {filteredCandidates.length === 0 ? (
                  <div className="border border-slate-200 rounded-xl py-8 px-4 text-center text-xs text-slate-500">
                    No rows match this review filter.
                  </div>
                ) : (
                  filteredCandidates.map((row) => {
                    const hasInvalid = Boolean(row.validationError);
                    const hasDuplicate = row.isPossibleDuplicate;
                    const hasAmbiguity = Boolean(row.ambiguityReason);
                    const cardTone = hasInvalid
                      ? 'border-red-200 bg-red-50/35'
                      : hasDuplicate
                        ? 'border-amber-300 bg-amber-50/45'
                        : hasAmbiguity
                          ? 'border-amber-200 bg-amber-50/20'
                          : 'border-slate-200 bg-white';

                    return (
                      <div key={row.tempId} className={`border rounded-xl p-3.5 space-y-3 text-xs ${cardTone}`}>
                        <div className="flex items-start justify-between gap-2">
                          <label className="inline-flex items-center gap-2 font-semibold text-[#0F1E36]">
                            <input
                              type="checkbox"
                              aria-label={`Include row ${row.rowNumber} (mobile)`}
                              checked={row.included}
                              disabled={hasInvalid}
                              onChange={(e) =>
                                updateCandidate(row.tempId, { included: e.target.checked })
                              }
                            />
                            <span className="font-mono text-slate-600">Row #{row.rowNumber}</span>
                          </label>
                          <span
                            className={`text-[11px] font-medium ${
                              hasInvalid
                                ? 'text-red-700'
                                : hasDuplicate || hasAmbiguity
                                  ? 'text-amber-800'
                                  : 'text-emerald-700'
                            }`}
                          >
                            {hasInvalid
                              ? 'Invalid'
                              : hasDuplicate
                                ? 'Possible duplicate'
                                : hasAmbiguity
                                  ? 'Needs review'
                                  : 'Ready'}
                          </span>
                        </div>

                        {(row.validationError || row.isPossibleDuplicate || row.ambiguityReason) && (
                          <div className="text-[11px] leading-snug text-slate-700 bg-white/80 border border-slate-200/80 rounded-lg px-2.5 py-1.5">
                            {row.validationError
                              ? `Invalid: ${row.validationError}`
                              : row.isPossibleDuplicate
                                ? `Duplicate check: ${row.duplicateReason}`
                                : `Review: ${row.ambiguityReason}`}
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Date
                            </label>
                            <input
                              type="text"
                              aria-label={`Date for row ${row.rowNumber} (mobile)`}
                              value={row.date}
                              placeholder="YYYY-MM-DD"
                              onChange={(e) => updateCandidate(row.tempId, { date: e.target.value })}
                              className={`w-full px-2.5 py-1.5 border rounded text-xs font-mono bg-white ${
                                hasInvalid && !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
                                  ? 'border-red-400'
                                  : 'border-slate-200'
                              }`}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Amount ({settings.currency})
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              aria-label={`Amount for row ${row.rowNumber} (mobile)`}
                              value={row.amount || ''}
                              onChange={(e) =>
                                updateCandidate(row.tempId, {
                                  amount: Number(e.target.value) || 0,
                                })
                              }
                              className={`w-full px-2.5 py-1.5 border rounded text-xs font-mono text-right bg-white ${
                                hasInvalid && row.amount <= 0 ? 'border-red-400' : 'border-slate-200'
                              }`}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Type
                            </label>
                            <select
                              aria-label={`Type for row ${row.rowNumber} (mobile)`}
                              value={row.type}
                              onChange={(e) =>
                                updateCandidate(row.tempId, {
                                  type: e.target.value as TransactionType,
                                })
                              }
                              className="w-full px-2 py-1.5 border border-slate-200 rounded text-xs bg-white"
                            >
                              <option value="income">Income</option>
                              <option value="expense">Expense</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Status
                            </label>
                            <select
                              aria-label={`Status for row ${row.rowNumber} (mobile)`}
                              value={row.status}
                              onChange={(e) =>
                                updateCandidate(row.tempId, {
                                  status: e.target.value as TransactionStatus,
                                })
                              }
                              className="w-full px-2 py-1.5 border border-slate-200 rounded text-xs bg-white"
                            >
                              <option value="valid">Valid</option>
                              <option value="pending">Pending</option>
                              <option value="voided">Voided</option>
                            </select>
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Counterparty
                            </label>
                            <input
                              type="text"
                              aria-label={`Counterparty for row ${row.rowNumber} (mobile)`}
                              value={row.counterparty}
                              onChange={(e) =>
                                updateCandidate(row.tempId, { counterparty: e.target.value })
                              }
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded text-xs bg-white font-medium"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Description
                            </label>
                            <input
                              type="text"
                              aria-label={`Description for row ${row.rowNumber} (mobile)`}
                              value={row.description}
                              onChange={(e) =>
                                updateCandidate(row.tempId, { description: e.target.value })
                              }
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded text-xs bg-white"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Category
                            </label>
                            <select
                              aria-label={`Category for row ${row.rowNumber} (mobile)`}
                              value={
                                categories.all.includes(row.category) ? row.category : '__other__'
                              }
                              onChange={(e) => {
                                if (e.target.value !== '__other__') {
                                  updateCandidate(row.tempId, { category: e.target.value });
                                }
                              }}
                              className="w-full px-2 py-1.5 border border-slate-200 rounded text-xs bg-white"
                            >
                              {categories.all.map((cat) => (
                                <option key={cat} value={cat}>
                                  {cat}
                                </option>
                              ))}
                              {!categories.all.includes(row.category) && (
                                <option value="__other__">{row.category}</option>
                              )}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Reference
                            </label>
                            <input
                              type="text"
                              aria-label={`Reference for row ${row.rowNumber} (mobile)`}
                              value={row.reference}
                              onChange={(e) =>
                                updateCandidate(row.tempId, { reference: e.target.value })
                              }
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded text-xs font-mono bg-white"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Editable Extraction & Validation Table (Desktop) */}
              <div className="hidden md:block border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-96">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-[#F7F8F6] border-b border-slate-200 text-slate-500 sticky top-0 z-10">
                      <tr>
                        <th className="py-2 px-3">Save</th>
                        <th className="py-2 px-3">Row</th>
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Counterparty &amp; Description</th>
                        <th className="py-2 px-3">Reference</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Category</th>
                        <th className="py-2 px-3 text-right">Amount</th>
                        <th className="py-2 px-3">Status &amp; Flags</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredCandidates.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-8 text-center text-slate-500">
                            No rows match this review filter.
                          </td>
                        </tr>
                      ) : (
                        filteredCandidates.map((row) => {
                          const hasInvalid = Boolean(row.validationError);
                          const hasDuplicate = row.isPossibleDuplicate;
                          const hasAmbiguity = Boolean(row.ambiguityReason);
                          const rowBg = hasInvalid
                            ? 'bg-red-50/40'
                            : hasDuplicate
                              ? 'bg-amber-50/50'
                              : hasAmbiguity
                                ? 'bg-amber-50/20'
                                : 'hover:bg-slate-50';

                          return (
                            <tr key={row.tempId} className={rowBg}>
                              <td className="py-2 px-3 align-top">
                                <input
                                  type="checkbox"
                                  aria-label={`Include row ${row.rowNumber}`}
                                  checked={row.included}
                                  disabled={hasInvalid}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, { included: e.target.checked })
                                  }
                                  className="mt-1"
                                />
                              </td>
                              <td className="py-2 px-3 align-top font-mono text-slate-500 whitespace-nowrap">
                                #{row.rowNumber}
                              </td>
                              <td className="py-2 px-3 align-top">
                                <input
                                  type="text"
                                  aria-label={`Date for row ${row.rowNumber}`}
                                  value={row.date}
                                  placeholder="YYYY-MM-DD"
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, { date: e.target.value })
                                  }
                                  className={`w-28 px-2 py-1 border rounded text-xs font-mono tabular-nums bg-white ${
                                    hasInvalid && !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
                                      ? 'border-red-400'
                                      : 'border-slate-200'
                                  }`}
                                />
                              </td>
                              <td className="py-2 px-3 align-top space-y-1">
                                <input
                                  type="text"
                                  aria-label={`Counterparty for row ${row.rowNumber}`}
                                  value={row.counterparty}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, { counterparty: e.target.value })
                                  }
                                  className="w-40 px-2 py-1 border border-slate-200 rounded text-xs bg-white font-medium"
                                />
                                <input
                                  type="text"
                                  aria-label={`Description for row ${row.rowNumber}`}
                                  value={row.description}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, { description: e.target.value })
                                  }
                                  className="w-48 px-2 py-1 border border-slate-200 rounded text-[11px] text-slate-600 bg-white block"
                                />
                              </td>
                              <td className="py-2 px-3 align-top space-y-1">
                                <input
                                  type="text"
                                  aria-label={`Reference for row ${row.rowNumber}`}
                                  value={row.reference}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, { reference: e.target.value })
                                  }
                                  className="w-28 px-2 py-1 border border-slate-200 rounded text-xs font-mono bg-white"
                                />
                                {row.originalReference &&
                                  row.originalReference !== row.reference && (
                                    <div className="text-[10px] text-slate-500 font-mono">
                                      Orig: {row.originalReference}
                                    </div>
                                  )}
                              </td>
                              <td className="py-2 px-3 align-top space-y-1">
                                <select
                                  aria-label={`Type for row ${row.rowNumber}`}
                                  value={row.type}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, {
                                      type: e.target.value as TransactionType,
                                    })
                                  }
                                  className="px-2 py-1 border border-slate-200 rounded text-xs bg-white"
                                >
                                  <option value="income">Income</option>
                                  <option value="expense">Expense</option>
                                </select>
                                <select
                                  aria-label={`Status for row ${row.rowNumber}`}
                                  value={row.status}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, {
                                      status: e.target.value as TransactionStatus,
                                    })
                                  }
                                  className="px-2 py-1 border border-slate-200 rounded text-[11px] bg-white block"
                                >
                                  <option value="valid">Valid</option>
                                  <option value="pending">Pending</option>
                                  <option value="voided">Voided</option>
                                </select>
                              </td>
                              <td className="py-2 px-3 align-top space-y-1">
                                <select
                                  aria-label={`Category for row ${row.rowNumber}`}
                                  value={
                                    categories.all.includes(row.category)
                                      ? row.category
                                      : '__other__'
                                  }
                                  onChange={(e) => {
                                    if (e.target.value !== '__other__') {
                                      updateCandidate(row.tempId, { category: e.target.value });
                                    }
                                  }}
                                  className="w-44 px-2 py-1 border border-slate-200 rounded text-xs bg-white"
                                >
                                  {categories.all.map((cat) => (
                                    <option key={cat} value={cat}>
                                      {cat}
                                    </option>
                                  ))}
                                  {!categories.all.includes(row.category) && (
                                    <option value="__other__">{row.category}</option>
                                  )}
                                </select>
                                {row.categoryWasSuggested && (
                                  <div className="text-[10px] text-emerald-700 font-medium">
                                    Suggested from narration
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 align-top text-right">
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  aria-label={`Amount for row ${row.rowNumber}`}
                                  value={row.amount || ''}
                                  onChange={(e) =>
                                    updateCandidate(row.tempId, {
                                      amount: Number(e.target.value) || 0,
                                    })
                                  }
                                  className={`w-28 px-2 py-1 border rounded text-xs font-mono tabular-nums text-right bg-white ${
                                    hasInvalid && row.amount <= 0
                                      ? 'border-red-400'
                                      : 'border-slate-200'
                                  }`}
                                />
                              </td>
                              <td className="py-2 px-3 align-top min-w-[200px] space-y-1">
                                {row.validationError ? (
                                  <div className="text-red-700 font-medium leading-snug">
                                    Invalid: {row.validationError}
                                  </div>
                                ) : row.isPossibleDuplicate ? (
                                  <div className="text-amber-800 font-medium leading-snug">
                                    Possible duplicate: {row.duplicateReason}
                                  </div>
                                ) : row.ambiguityReason ? (
                                  <div className="text-amber-800 leading-snug">
                                    Needs review: {row.ambiguityReason}
                                  </div>
                                ) : (
                                  <div className="text-emerald-700 font-medium">Ready to import</div>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Explicit Confirmation Gate */}
              <label className="flex items-start gap-2.5 p-3.5 bg-[#F7F8F6] border border-slate-200 rounded-xl text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmedReadyToSave}
                  onChange={(e) => setConfirmedReadyToSave(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I confirm that I have reviewed the mapped columns, possible duplicates, suggested
                  categories, and any ambiguous records above, and want to save{' '}
                  <strong>{validSelected.length}</strong> selected record
                  {validSelected.length === 1 ? '' : 's'} with traceability to{' '}
                  <span className="font-mono">{sheet.fileName}</span>.
                </span>
              </label>
            </div>
          )}

          {/* STEP 4: IMPORT SUMMARY */}
          {step === 'summary' && importSummary && (
            <div className="space-y-5 py-2">
              <div className="p-5 bg-emerald-50/70 border border-emerald-200 rounded-xl flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-semibold text-emerald-950">
                    Spreadsheet Import Completed
                  </h3>
                  <p className="text-xs text-emerald-900 mt-1 leading-relaxed">
                    {importSummary.savedCount} transaction
                    {importSummary.savedCount === 1 ? '' : 's'} from{' '}
                    <strong>{importSummary.fileName}</strong>{' '}
                    {importSummary.savedCount === 1 ? 'has' : 'have'} been saved to your ledger with
                    full source file and original reference traceability.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-4 bg-white border border-slate-200 rounded-xl">
                  <div className="text-slate-500">Rows Parsed from File</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
                    {importSummary.totalRowsParsed}
                  </div>
                </div>
                <div className="p-4 bg-white border border-slate-200 rounded-xl">
                  <div className="text-slate-500">Records Saved</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                    {importSummary.savedCount}
                  </div>
                </div>
                <div className="p-4 bg-white border border-slate-200 rounded-xl">
                  <div className="text-slate-500">Duplicates Skipped</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-1">
                    {importSummary.skippedDuplicateCount}
                  </div>
                </div>
                <div className="p-4 bg-white border border-slate-200 rounded-xl">
                  <div className="text-slate-500">Excluded Invalid / Unchecked</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-700 mt-1">
                    {importSummary.excludedInvalidOrUncheckedCount}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-[#F7F8F6] border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-slate-500">Saved Income Total</div>
                  <div className="font-mono font-semibold text-emerald-700 tabular-nums mt-0.5">
                    +{formatCurrency(importSummary.totalIncomeSaved, settings.currency)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Saved Expense Total</div>
                  <div className="font-mono font-semibold text-[#0F1E36] tabular-nums mt-0.5">
                    -{formatCurrency(importSummary.totalExpenseSaved, settings.currency)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Import Traceability ID</div>
                  <div className="font-mono text-slate-700 truncate mt-0.5">
                    {importSummary.batchId} · {importSummary.fileHash.slice(0, 12)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-4 border-t border-slate-200/80 flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="text-xs text-slate-500">
            {step === 'review' &&
              'No rows are silently discarded. Unchecked or invalid rows stay excluded from your ledger.'}
          </div>

          <div className="flex items-center gap-2.5">
            {step !== 'summary' && (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
            )}

            {step === 'map' && (
              <>
                <button
                  type="button"
                  onClick={() => setStep('upload')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={handleProceedToPreview}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] whitespace-nowrap"
                >
                  <span>Preview &amp; Validate Rows</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            {step === 'review' && (
              <>
                <button
                  type="button"
                  onClick={() => setStep('map')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Map Columns</span>
                </button>
                <button
                  type="button"
                  disabled={saving || validSelected.length === 0 || !confirmedReadyToSave}
                  onClick={handleConfirmImport}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <FileCheck2 className="w-3.5 h-3.5" />
                  <span>
                    {saving
                      ? 'Saving Transactions...'
                      : `Confirm & Save ${validSelected.length} ${
                          validSelected.length === 1 ? 'Record' : 'Records'
                        }`}
                  </span>
                </button>
              </>
            )}

            {step === 'summary' && (
              <>
                {onOpenReconciliation && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenReconciliation();
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#0F294A] bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 whitespace-nowrap"
                  >
                    <GitCompareArrows className="w-3.5 h-3.5" />
                    <span>Open Bank &amp; POS Reconciliation</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
                >
                  Done
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

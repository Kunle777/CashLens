import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  GitCompareArrows,
  MessageSquarePlus,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  addMinor,
  assessDataCompleteness,
  classifyTransactions,
  detectTransactionAnomalies,
  formatCurrency,
  formatDisplayDate,
  isBusinessInternalTransfer,
  minorToMajor,
} from '../lib/finance';
import { findReconciliationSuggestions } from '../lib/importExport';
import { ReconciliationView } from './ReconciliationView';
import type {
  Business,
  Payable,
  Receivable,
  ReconciliationRecord,
  ReportingPeriod,
  Transaction,
} from '../types/finance';

interface TransactionsPageProps {
  settings: Business;
  transactions: Transaction[];
  receivables: Receivable[];
  payables: Payable[];
  period: ReportingPeriod;
  activeTab: 'ledger' | 'reconciliation';
  onChangeTab: (tab: 'ledger' | 'reconciliation') => void;
  reconciliationRecords: ReconciliationRecord[];
  onConfirmReconcileMatch: (params: {
    importedTx: Transaction;
    matchedTx: Transaction;
    voidDuplicateTarget: 'none' | 'imported' | 'manual';
  }) => Promise<void> | void;
  onDismissReconcileSuggestion: (importedTxId: string) => void;
  onUndoReconciliation: (record: ReconciliationRecord) => Promise<void> | void;
  selectedTransaction: Transaction | null;
  onSelectTransaction: (tx: Transaction | null) => void;
  onOpenAddModal: () => void;
  onOpenEditModal: (tx: Transaction) => void;
  onOpenImportModal: () => void;
  onOpenConversationalEntry: () => void;
  onDeleteTransaction: (txId: string) => Promise<void> | void;
  onToggleVoidTransaction: (tx: Transaction) => Promise<void> | void;
}

export function TransactionsPage({
  settings,
  transactions,
  receivables,
  payables,
  period,
  activeTab,
  onChangeTab,
  reconciliationRecords,
  onConfirmReconcileMatch,
  onDismissReconcileSuggestion,
  onUndoReconciliation,
  selectedTransaction,
  onSelectTransaction,
  onOpenAddModal,
  onOpenEditModal,
  onOpenImportModal,
  onOpenConversationalEntry,
  onDeleteTransaction,
  onToggleVoidTransaction,
}: TransactionsPageProps) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'income' | 'expense'>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'all' | 'voided'>('active');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc'>(
    'date_desc'
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showAnomalies, setShowAnomalies] = useState(false);

  const anomalies = useMemo(
    () => detectTransactionAnomalies(transactions, receivables, payables, settings, period),
    [transactions, receivables, payables, settings, period]
  );

  const completeness = useMemo(
    () => assessDataCompleteness(transactions, receivables, payables, settings),
    [transactions, receivables, payables, settings]
  );

  const pendingSuggestionsCount = useMemo(
    () => findReconciliationSuggestions(transactions, reconciliationRecords).length,
    [transactions, reconciliationRecords]
  );

  const uniqueCategories = useMemo(() => {
    const set = new Set(transactions.map((t) => t.category).filter(Boolean));
    return Array.from(set).sort();
  }, [transactions]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions
      .filter((tx) => {
        const isVoidOrDel = tx.status === 'voided' || tx.status === 'deleted';
        if (statusFilter === 'active' && isVoidOrDel) return false;
        if (statusFilter === 'voided' && !isVoidOrDel) return false;
        if (typeFilter !== 'all' && tx.type !== typeFilter) return false;
        if (categoryFilter !== 'all' && tx.category !== categoryFilter) return false;
        if (dateFrom && tx.date < dateFrom) return false;
        if (dateTo && tx.date > dateTo) return false;
        if (q) {
          const hay =
            `${tx.counterparty} ${tx.category} ${tx.description} ${tx.reference} ${tx.account} ${tx.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        switch (sortBy) {
          case 'date_asc':
            return a.date.localeCompare(b.date);
          case 'amount_desc':
            return b.amount - a.amount;
          case 'amount_asc':
            return a.amount - b.amount;
          case 'date_desc':
          default:
            return b.date.localeCompare(a.date);
        }
      });
  }, [transactions, search, typeFilter, statusFilter, categoryFilter, dateFrom, dateTo, sortBy]);

  const filteredTotals = useMemo(() => {
    const classified = classifyTransactions(transactions, settings, receivables, payables);
    const includedMinorById = new Map<string, number>();
    for (const item of classified) {
      if (item.included) {
        includedMinorById.set(item.tx.id, item.amountMinor);
      }
    }
    let inflowsMinor = 0;
    let outflowsMinor = 0;
    for (const tx of filtered) {
      const amountMinor = includedMinorById.get(tx.id);
      if (amountMinor === undefined) continue;
      if (tx.type === 'income') inflowsMinor = addMinor(inflowsMinor, amountMinor);
      else outflowsMinor = addMinor(outflowsMinor, amountMinor);
    }
    return {
      inflows: minorToMajor(inflowsMinor),
      outflows: minorToMajor(outflowsMinor),
    };
  }, [filtered, transactions, settings, receivables, payables]);

  function resetFilters() {
    setSearch('');
    setTypeFilter('all');
    setStatusFilter('active');
    setCategoryFilter('all');
    setDateFrom('');
    setDateTo('');
    setSortBy('date_desc');
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F1E36] tracking-tight">
            Transactions Ledger &amp; Reconciliation
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Audit inflows and outflows, import CSV/Excel statements, and match bank or POS records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenConversationalEntry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50/90 border border-emerald-200 rounded-lg hover:bg-emerald-100/80 whitespace-nowrap shrink-0"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>Quick Entry (AI)</span>
          </button>
          <button
            type="button"
            onClick={onOpenImportModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5 text-slate-500" />
            <span>Import CSV / Excel</span>
          </button>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Transaction</span>
          </button>
        </div>
      </div>

      {/* Ledger vs Bank/POS Reconciliation Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/75 rounded-lg text-xs">
          <button
            type="button"
            onClick={() => onChangeTab('ledger')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
              activeTab === 'ledger'
                ? 'bg-white text-[#0F1E36] shadow-sm'
                : 'text-slate-600 hover:text-[#0F1E36]'
            }`}
          >
            Ledger Transactions ({transactions.length})
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('reconciliation')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
              activeTab === 'reconciliation'
                ? 'bg-white text-[#0F1E36] shadow-sm'
                : 'text-slate-600 hover:text-[#0F1E36]'
            }`}
          >
            <GitCompareArrows className="w-3.5 h-3.5" />
            <span>
              Bank &amp; POS Reconciliation
              {pendingSuggestionsCount > 0 ? ` (${pendingSuggestionsCount} suggested)` : ''}
            </span>
          </button>
        </div>
      </div>

      {activeTab === 'reconciliation' ? (
        <ReconciliationView
          settings={settings}
          transactions={transactions}
          reconciliationRecords={reconciliationRecords}
          onOpenImportModal={onOpenImportModal}
          onConfirmMatch={onConfirmReconcileMatch}
          onDismissSuggestion={onDismissReconcileSuggestion}
          onUndoReconciliation={onUndoReconciliation}
        />
      ) : (
        <>
          {/* Anomaly Review & Completeness Banner */}
          {(anomalies.length > 0 || !completeness.isComplete) && (
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#0F1E36]">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {anomalies.length} transaction{' '}
                    {anomalies.length === 1 ? 'pattern' : 'patterns'} flagged for review
                    {!completeness.isComplete
                      ? ` · ${completeness.issueCount} incomplete record(s)`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAnomalies((prev) => !prev)}
                  className="text-xs font-semibold text-emerald-700 hover:underline self-start sm:self-center whitespace-nowrap"
                >
                  {showAnomalies ? 'Hide Review Details' : 'Review Flagged Items'}
                </button>
              </div>

              {showAnomalies && (
                <div className="divide-y divide-slate-100 pt-2 border-t border-slate-100">
                  {anomalies.map((anom) => (
                    <div key={anom.id} className="py-2.5 text-xs space-y-1">
                      <div className="font-semibold text-[#0F1E36]">{anom.title}</div>
                      <p className="text-slate-600 leading-relaxed">{anom.detail}</p>
                      <div className="text-[11px] text-slate-500">{anom.disclaimer}</div>
                    </div>
                  ))}
                  {completeness.issues.map((issue) => (
                    <div key={issue.id} className="py-2.5 text-xs text-amber-900">
                      <span className="font-semibold">Data completeness:</span> {issue.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Filters Toolbar */}
          <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="lg:col-span-2 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search customer, supplier, account, reference..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg bg-[#F7F8F6]/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <select
                aria-label="Filter by type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | 'income' | 'expense')}
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-[#0F1E36]"
              >
                <option value="all">All Types (Income &amp; Expense)</option>
                <option value="income">Income Only</option>
                <option value="expense">Expense Only</option>
              </select>

              <select
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'active' | 'all' | 'voided')}
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-[#0F1E36]"
              >
                <option value="active">Active Records Only</option>
                <option value="all">All (Include Voided)</option>
                <option value="voided">Voided / Deleted Only</option>
              </select>

              <select
                aria-label="Filter by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-[#0F1E36]"
              >
                <option value="all">All Categories</option>
                {uniqueCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <select
                aria-label="Sort transactions"
                value={sortBy}
                onChange={(e) =>
                  setSortBy(
                    e.target.value as 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc'
                  )
                }
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-[#0F1E36]"
              >
                <option value="date_desc">Newest First</option>
                <option value="date_asc">Oldest First</option>
                <option value="amount_desc">Largest Amount</option>
                <option value="amount_asc">Smallest Amount</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-slate-100 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">From:</span>
                  <input
                    type="date"
                    aria-label="Filter from date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="px-2 py-1 border border-slate-200 rounded-md text-xs bg-white"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">To:</span>
                  <input
                    type="date"
                    aria-label="Filter to date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="px-2 py-1 border border-slate-200 rounded-md text-xs bg-white"
                  />
                </div>
                {(search ||
                  typeFilter !== 'all' ||
                  statusFilter !== 'active' ||
                  categoryFilter !== 'all' ||
                  dateFrom ||
                  dateTo) && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap"
                  >
                    Reset Filters
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 tabular-nums">
                <span>
                  Showing <strong className="text-[#0F1E36]">{filtered.length}</strong> entries
                </span>
                <span>
                  Valid Income:{' '}
                  <strong className="text-emerald-700 font-mono">
                    {formatCurrency(filteredTotals.inflows, settings.currency)}
                  </strong>
                </span>
                <span>
                  Valid Expense:{' '}
                  <strong className="text-[#0F1E36] font-mono">
                    {formatCurrency(filteredTotals.outflows, settings.currency)}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {/* Main Content + Detail Drawer Split */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div
              className={`bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl overflow-hidden ${
                selectedTransaction ? 'lg:col-span-2' : 'lg:col-span-3'
              }`}
            >
              {/* Mobile Ledger Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-100">
                {filtered.length === 0 ? (
                  <div className="py-12 px-4 text-center text-xs text-slate-500">
                    No transactions match your current filters.
                  </div>
                ) : (
                  filtered.map((tx) => {
                    const isSelected = selectedTransaction?.id === tx.id;
                    const isVoided = tx.status === 'voided' || tx.status === 'deleted';
                    const isPending = tx.status === 'pending';
                    const isTransfer = isBusinessInternalTransfer(tx, settings);
                    return (
                      <div
                        key={tx.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectTransaction(tx)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectTransaction(tx);
                          }
                        }}
                        className={`p-4 space-y-2 text-xs cursor-pointer transition-colors ${
                          isSelected ? 'bg-emerald-50/50' : 'hover:bg-slate-50'
                        } ${isVoided ? 'opacity-65' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-[#0F1E36] truncate">
                              {tx.counterparty}
                              {isVoided && (
                                <span className="text-red-700 font-semibold ml-1.5">· Voided</span>
                              )}
                              {isPending && !isVoided && (
                                <span className="text-amber-700 font-semibold ml-1.5">
                                  · Pending
                                </span>
                              )}
                              {isTransfer && !isVoided && (
                                <span className="text-slate-500 font-normal ml-1.5">
                                  · Transfer
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate mt-0.5">
                              {formatDisplayDate(tx.date)} · {tx.category}
                            </div>
                          </div>
                          <div
                            className={`font-bold font-mono tabular-nums whitespace-nowrap shrink-0 ${
                              isVoided
                                ? 'line-through text-slate-400'
                                : isTransfer
                                  ? 'text-slate-500'
                                  : tx.type === 'income'
                                    ? 'text-emerald-700'
                                    : 'text-[#0F1E36]'
                            }`}
                          >
                            {isTransfer ? '' : tx.type === 'income' ? '+' : '-'}
                            {formatCurrency(tx.amount, settings.currency)}
                          </div>
                        </div>

                        {tx.description && (
                          <p className="text-[11px] text-slate-600 line-clamp-2">
                            {tx.reference ? `${tx.reference} · ` : ''}
                            {tx.description}
                          </p>
                        )}

                        <div
                          className="flex items-center justify-between pt-1 text-[11px] text-slate-500"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="truncate">{tx.account}</span>
                          <div className="inline-flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => onSelectTransaction(tx)}
                              className="font-semibold text-emerald-700 hover:underline px-1"
                            >
                              Details
                            </button>
                            <button
                              type="button"
                              aria-label={`Edit ${tx.counterparty}`}
                              onClick={() => onOpenEditModal(tx)}
                              className="p-1.5 text-slate-500 hover:text-[#0F1E36] rounded hover:bg-slate-200/60"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${tx.counterparty}`}
                              onClick={() => setConfirmDeleteId(tx.id)}
                              className="p-1.5 text-slate-500 hover:text-red-700 rounded hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Desktop Ledger Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 bg-[#F7F8F6] text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Counterparty &amp; Note</th>
                      <th className="py-2.5 px-4">Category</th>
                      <th className="py-2.5 px-4">Account</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filtered.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-12 text-center text-slate-500">
                          No transactions match your current filters.
                        </td>
                      </tr>
                    ) : (
                      filtered.map((tx) => {
                        const isSelected = selectedTransaction?.id === tx.id;
                        const isVoided = tx.status === 'voided' || tx.status === 'deleted';
                        const isPending = tx.status === 'pending';
                        const isTransfer = isBusinessInternalTransfer(tx, settings);
                        return (
                          <tr
                            key={tx.id}
                            onClick={() => onSelectTransaction(tx)}
                            className={`cursor-pointer transition-colors ${
                              isSelected ? 'bg-emerald-50/50' : 'hover:bg-slate-50/90'
                            } ${isVoided ? 'opacity-60' : ''}`}
                          >
                            <td className="py-3 px-4 text-slate-600 whitespace-nowrap tabular-nums">
                              {formatDisplayDate(tx.date)}
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-medium text-[#0F1E36]">
                                {tx.counterparty}
                                {isVoided && (
                                  <span className="text-red-700 font-semibold ml-1.5">
                                    · Voided
                                  </span>
                                )}
                                {isPending && !isVoided && (
                                  <span className="text-amber-700 font-semibold ml-1.5">
                                    · Pending
                                  </span>
                                )}
                                {isTransfer && !isVoided && (
                                  <span className="text-slate-500 font-normal ml-1.5">
                                    · Internal Transfer
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-500 truncate max-w-xs">
                                {tx.reference ? `${tx.reference} · ` : ''}
                                {tx.description}
                                {tx.importFileName ? ` · Source: ${tx.importFileName}` : ''}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                              {tx.category}
                            </td>
                            <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                              {tx.account}
                            </td>
                            <td
                              className={`py-3 px-4 text-right font-semibold whitespace-nowrap tabular-nums font-mono ${
                                isVoided
                                  ? 'line-through text-slate-400'
                                  : isTransfer
                                    ? 'text-slate-500'
                                    : tx.type === 'income'
                                      ? 'text-emerald-700'
                                      : 'text-[#0F1E36]'
                              }`}
                            >
                              {isTransfer ? '' : tx.type === 'income' ? '+' : '-'}
                              {formatCurrency(tx.amount, settings.currency)}
                            </td>
                            <td
                              className="py-3 px-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  aria-label={`Edit ${tx.counterparty}`}
                                  onClick={() => onOpenEditModal(tx)}
                                  className="p-1.5 text-slate-500 hover:text-[#0F1E36] rounded hover:bg-slate-200/60"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete ${tx.counterparty}`}
                                  onClick={() => setConfirmDeleteId(tx.id)}
                                  className="p-1.5 text-slate-500 hover:text-red-700 rounded hover:bg-red-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Desktop Transaction Details Side Panel (lg+) */}
            {selectedTransaction && (
              <div className="hidden lg:block bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-4">
                <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                      {selectedTransaction.type === 'income' ? 'Income Record' : 'Expense Record'} ·{' '}
                      {selectedTransaction.status}
                    </div>
                    <h2 className="text-base font-semibold text-[#0F1E36] mt-0.5">
                      {selectedTransaction.counterparty}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectTransaction(null)}
                    aria-label="Close details"
                    className="p-1 text-slate-400 hover:text-slate-700 rounded"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div
                  className={`text-2xl font-bold font-mono tabular-nums ${
                    selectedTransaction.type === 'income' ? 'text-emerald-700' : 'text-[#0F1E36]'
                  }`}
                >
                  {selectedTransaction.type === 'income' ? '+' : '-'}
                  {formatCurrency(selectedTransaction.amount, settings.currency)}
                </div>

                <dl className="space-y-2.5 text-xs pt-3 border-t border-slate-100">
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Date</dt>
                    <dd className="font-medium text-[#0F1E36] tabular-nums">
                      {formatDisplayDate(selectedTransaction.date)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Business Account</dt>
                    <dd className="font-medium text-[#0F1E36]">{selectedTransaction.account}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Category</dt>
                    <dd className="font-medium text-[#0F1E36]">{selectedTransaction.category}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Payment Method</dt>
                    <dd className="font-medium text-[#0F1E36]">
                      {selectedTransaction.paymentMethod}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Reference</dt>
                    <dd className="font-mono text-[#0F1E36]">
                      {selectedTransaction.reference || '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Entry Source</dt>
                    <dd className="font-medium text-[#0F1E36]">
                      {selectedTransaction.source === 'csv_import'
                        ? 'CSV Import'
                        : selectedTransaction.source === 'excel_import'
                          ? 'Excel Import'
                          : selectedTransaction.source === 'demo'
                            ? 'Demo Ledger'
                            : 'Manual / Conversational'}
                    </dd>
                  </div>
                  {selectedTransaction.importFileName && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Source File</dt>
                      <dd className="font-mono text-[#0F1E36] truncate max-w-[180px]">
                        {selectedTransaction.importFileName}
                      </dd>
                    </div>
                  )}
                  {selectedTransaction.originalReference && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Original Import Ref</dt>
                      <dd className="font-mono text-[#0F1E36]">
                        {selectedTransaction.originalReference}
                      </dd>
                    </div>
                  )}
                  {selectedTransaction.reconciledTransactionId && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Reconciled Match</dt>
                      <dd className="font-mono text-emerald-700">
                        {selectedTransaction.reconciledTransactionId}
                      </dd>
                    </div>
                  )}
                  <div className="pt-2.5 border-t border-slate-100">
                    <dt className="text-slate-500 mb-1">Description</dt>
                    <dd className="text-slate-700 leading-relaxed">
                      {selectedTransaction.description || 'No description provided.'}
                    </dd>
                  </div>
                  {selectedTransaction.notes && (
                    <div>
                      <dt className="text-slate-500 mb-1">Notes</dt>
                      <dd className="text-slate-700 leading-relaxed">
                        {selectedTransaction.notes}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <button
                    type="button"
                    onClick={() => onToggleVoidTransaction(selectedTransaction)}
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-[#F7F8F6] hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>
                      {selectedTransaction.status === 'voided'
                        ? 'Restore Entry to Valid'
                        : 'Void Transaction (Exclude from Totals)'}
                    </span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenEditModal(selectedTransaction)}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Edit Entry
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(selectedTransaction.id)}
                      className="px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Mobile & Tablet Transaction Details Bottom Sheet / Drawer (< lg) */}
          {selectedTransaction && (
            <div
              className="lg:hidden fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-[1px] sm:p-4"
              role="dialog"
              aria-modal="true"
              aria-label={`Transaction details for ${selectedTransaction.counterparty}`}
              onClick={() => onSelectTransaction(null)}
            >
              <div
                className="bg-white border-t sm:border border-slate-200 rounded-t-2xl sm:rounded-xl w-full sm:max-w-md max-h-[88vh] overflow-y-auto p-5 space-y-4 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                      {selectedTransaction.type === 'income' ? 'Income Record' : 'Expense Record'} ·{' '}
                      {selectedTransaction.status}
                    </div>
                    <h2 className="text-base font-semibold text-[#0F1E36] mt-0.5">
                      {selectedTransaction.counterparty}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectTransaction(null)}
                    aria-label="Close mobile transaction details"
                    className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div
                  className={`text-2xl font-bold font-mono tabular-nums ${
                    selectedTransaction.type === 'income' ? 'text-emerald-700' : 'text-[#0F1E36]'
                  }`}
                >
                  {selectedTransaction.type === 'income' ? '+' : '-'}
                  {formatCurrency(selectedTransaction.amount, settings.currency)}
                </div>

                <dl className="space-y-2.5 text-xs pt-3 border-t border-slate-100">
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Date</dt>
                    <dd className="font-medium text-[#0F1E36] tabular-nums">
                      {formatDisplayDate(selectedTransaction.date)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Business Account</dt>
                    <dd className="font-medium text-[#0F1E36]">{selectedTransaction.account}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Category</dt>
                    <dd className="font-medium text-[#0F1E36]">{selectedTransaction.category}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Payment Method</dt>
                    <dd className="font-medium text-[#0F1E36]">
                      {selectedTransaction.paymentMethod}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Reference</dt>
                    <dd className="font-mono text-[#0F1E36]">
                      {selectedTransaction.reference || '—'}
                    </dd>
                  </div>
                  <div className="pt-2.5 border-t border-slate-100">
                    <dt className="text-slate-500 mb-1">Description</dt>
                    <dd className="text-slate-700 leading-relaxed">
                      {selectedTransaction.description || 'No description provided.'}
                    </dd>
                  </div>
                  {selectedTransaction.notes && (
                    <div>
                      <dt className="text-slate-500 mb-1">Notes</dt>
                      <dd className="text-slate-700 leading-relaxed">
                        {selectedTransaction.notes}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <button
                    type="button"
                    onClick={() => onToggleVoidTransaction(selectedTransaction)}
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium text-slate-700 bg-[#F7F8F6] hover:bg-slate-100 border border-slate-200 rounded-lg"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>
                      {selectedTransaction.status === 'voided'
                        ? 'Restore Entry to Valid'
                        : 'Void Transaction'}
                    </span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenEditModal(selectedTransaction)}
                      className="px-3 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Edit Entry
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(selectedTransaction.id)}
                      className="px-3 py-2.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Delete Confirmation Dialog */}
          {confirmDeleteId && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4">
              <div className="bg-white border border-slate-200 rounded-xl max-w-sm w-full p-5 space-y-4 shadow-xl">
                <h3 className="text-sm font-semibold text-[#0F1E36]">Delete Transaction?</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  This removes the transaction from your ledger and recalculates cash position,
                  charts, and reports.
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const target = confirmDeleteId;
                      setConfirmDeleteId(null);
                      await onDeleteTransaction(target);
                    }}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700"
                  >
                    Confirm Delete
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

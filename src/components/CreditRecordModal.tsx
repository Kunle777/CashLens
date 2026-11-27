import { useState } from 'react';
import { X } from 'lucide-react';
import { getAllCategoriesForBusinessType } from '../data/businessTemplates';
import {
  addDaysISO,
  isValidIsoDate,
  minorToMajor,
  parseToMinorUnits,
  validateFinancialEntryCandidate,
} from '../engine';
import { formatCurrency } from '../lib/finance';
import {
  BLUEPRINT_LIMITS,
  type Business,
  type Payable,
  type Receivable,
} from '../types/finance';

interface CreditRecordModalProps {
  settings: Business;
  kind: 'receivable' | 'payable';
  referenceToday: string;
  initialReceivable?: Receivable | null;
  initialPayable?: Payable | null;
  onClose: () => void;
  onSaveReceivable: (rec: Receivable, isNew: boolean) => Promise<void>;
  onSavePayable: (pay: Payable, isNew: boolean) => Promise<void>;
}

export function CreditRecordModal({
  settings,
  kind,
  referenceToday,
  initialReceivable,
  initialPayable,
  onClose,
  onSaveReceivable,
  onSavePayable,
}: CreditRecordModalProps) {
  const isReceivable = kind === 'receivable';
  const existing = isReceivable ? initialReceivable : initialPayable;
  const isEdit = Boolean(existing);

  const categories = getAllCategoriesForBusinessType(settings.businessType);
  const defaultTerms = Math.max(0, settings.paymentTermsDays || 14);
  const safeDefaultIssue = isValidIsoDate(referenceToday)
    ? referenceToday
    : new Date().toISOString().slice(0, 10);

  const [counterparty, setCounterparty] = useState(
    isReceivable
      ? initialReceivable?.customerName || ''
      : initialPayable?.supplierName || ''
  );
  const [amount, setAmount] = useState(existing ? String(existing.amount) : '');
  const [issueDate, setIssueDate] = useState(existing?.issueDate || safeDefaultIssue);
  const [dueDate, setDueDate] = useState(
    existing?.dueDate || addDaysISO(safeDefaultIssue, defaultTerms)
  );
  const [invoiceReference, setInvoiceReference] = useState(existing?.invoiceReference || '');
  const [category, setCategory] = useState(
    (!isReceivable && initialPayable?.category) ||
      categories.expense[0] ||
      'Inventory & Stock Purchase'
  );
  const [notes, setNotes] = useState(existing?.notes || '');
  const [voided, setVoided] = useState(existing?.status === 'voided');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const existingPaidMinor = existing ? parseToMinorUnits(existing.amountPaid) ?? 0 : 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (!isValidIsoDate(issueDate)) {
      setError('Enter a valid calendar issue date (YYYY-MM-DD).');
      return;
    }
    if (!isValidIsoDate(dueDate)) {
      setError('Enter a valid calendar due date (YYYY-MM-DD).');
      return;
    }
    if (dueDate < issueDate) {
      setError('Due date cannot be earlier than the issue date.');
      return;
    }

    const validation = validateFinancialEntryCandidate({
      recordKind: kind,
      date: issueDate,
      dueDate,
      amount,
      counterparty,
      category: isReceivable ? undefined : category,
      description: notes,
      requireSpecificCounterparty: false,
      requireCategory: !isReceivable,
    });

    if (!validation.isValid || validation.normalizedAmount === null || validation.normalizedAmountMinor === null) {
      setError(validation.errors[0] || 'Please fix the highlighted fields.');
      return;
    }

    if (validation.normalizedAmountMinor < existingPaidMinor) {
      setError(
        `Total amount cannot be less than the amount already settled (${formatCurrency(
          minorToMajor(existingPaidMinor),
          settings.currency
        )}).`
      );
      return;
    }

    const cleanCounterparty = counterparty.trim().slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY);
    const cleanRef =
      invoiceReference.trim().slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE) ||
      `${isReceivable ? 'INV' : 'BILL'}-${issueDate.slice(0, 7).replace('-', '')}-${String(
        Date.now()
      ).slice(-4)}`;
    // Reserve up to 17 chars for [ISS|YYYY-MM-DD] tag in Firestore notes
    const cleanNotes = notes.trim().slice(0, 280);

    const nextStatus = voided
      ? 'voided'
      : existingPaidMinor >= validation.normalizedAmountMinor
        ? 'paid'
        : existingPaidMinor > 0
          ? 'partial'
          : dueDate < safeDefaultIssue
            ? 'overdue'
            : 'open';

    try {
      setSaving(true);
      if (isReceivable) {
        const rec: Receivable = {
          id:
            initialReceivable?.id ||
            `rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          businessId: initialReceivable?.businessId || settings.id,
          customerName: cleanCounterparty,
          invoiceReference: cleanRef,
          amount: validation.normalizedAmount,
          amountPaid: minorToMajor(existingPaidMinor),
          issueDate,
          dueDate,
          status: nextStatus,
          notes: cleanNotes || undefined,
        };
        await onSaveReceivable(rec, !isEdit);
      } else {
        const pay: Payable = {
          id:
            initialPayable?.id ||
            `pay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          businessId: initialPayable?.businessId || settings.id,
          supplierName: cleanCounterparty,
          invoiceReference: cleanRef,
          amount: validation.normalizedAmount,
          amountPaid: minorToMajor(existingPaidMinor),
          issueDate,
          dueDate,
          category: (category.trim() || 'Inventory & Stock Purchase').slice(
            0,
            BLUEPRINT_LIMITS.MAX_CATEGORY
          ),
          status: nextStatus,
          notes: cleanNotes || undefined,
        };
        await onSavePayable(pay, !isEdit);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save record.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#0F1E36]">
              {isEdit
                ? isReceivable
                  ? 'Edit Customer Receivable'
                  : 'Edit Supplier Payable'
                : isReceivable
                  ? 'Add Customer Receivable (Unpaid Invoice)'
                  : 'Add Supplier Payable (Unpaid Bill)'}
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {isReceivable
                ? 'Track money owed to your business by a customer.'
                : 'Track an unpaid supplier bill or payroll obligation.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="p-3 rounded-lg bg-amber-50/80 border border-amber-200 text-xs text-amber-950 leading-relaxed">
            {isReceivable
              ? 'Unpaid customer invoices do NOT count as Cash Received or increase your Cash Position until a payment is recorded.'
              : 'Unpaid supplier bills do NOT count as Expenses Paid or reduce your Cash Position until you record a payment.'}
          </div>

          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="credit-counterparty"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              {isReceivable ? 'Customer Name *' : 'Supplier / Payee Name *'}
            </label>
            <input
              id="credit-counterparty"
              type="text"
              required
              maxLength={BLUEPRINT_LIMITS.MAX_COUNTERPARTY}
              placeholder={
                isReceivable
                  ? 'e.g. Eko Fresh Mart Ltd.'
                  : 'e.g. Premier Breweries & Beverages'
              }
              value={counterparty}
              onChange={(e) => setCounterparty(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="credit-amount"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Total Invoice / Bill Amount ({settings.currency}) *
              </label>
              <input
                id="credit-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                placeholder="e.g. 450000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              {existing && existingPaidMinor > 0 && (
                <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                  Already paid:{' '}
                  {formatCurrency(minorToMajor(existingPaidMinor), settings.currency)}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="credit-ref" className="block text-xs font-medium text-slate-700 mb-1">
                Invoice / Bill Reference
              </label>
              <input
                id="credit-ref"
                type="text"
                maxLength={BLUEPRINT_LIMITS.MAX_REFERENCE}
                placeholder={isReceivable ? 'e.g. INV-2026-1201' : 'e.g. BILL-2026-1201'}
                value={invoiceReference}
                onChange={(e) => setInvoiceReference(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="credit-issue-date"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Issue Date *
              </label>
              <input
                id="credit-issue-date"
                type="date"
                required
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="credit-due-date"
                  className="block text-xs font-medium text-slate-700"
                >
                  Due Date *
                </label>
                {defaultTerms > 0 && isValidIsoDate(issueDate) && (
                  <button
                    type="button"
                    onClick={() => setDueDate(addDaysISO(issueDate, defaultTerms))}
                    className="text-[11px] font-medium text-emerald-700 hover:underline"
                  >
                    +{defaultTerms}d terms
                  </button>
                )}
              </div>
              <input
                id="credit-due-date"
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
          </div>

          {!isReceivable && (
            <div>
              <label
                htmlFor="credit-category"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Expense Category *
              </label>
              <select
                id="credit-category"
                value={
                  categories.expense.includes(category) ? category : '__custom__'
                }
                onChange={(e) => {
                  if (e.target.value !== '__custom__') setCategory(e.target.value);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {categories.expense.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                {!categories.expense.includes(category) && (
                  <option value="__custom__">{category}</option>
                )}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="credit-notes" className="block text-xs font-medium text-slate-700 mb-1">
              Description / Notes (optional)
            </label>
            <input
              id="credit-notes"
              type="text"
              maxLength={280}
              placeholder={
                isReceivable
                  ? 'e.g. 50 cartons cooking oil delivered on 14-day credit'
                  : 'e.g. Beverage restock bill payable on delivery clearance'
              }
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>

          {isEdit && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={voided}
                onChange={(e) => setVoided(e.target.checked)}
                className="rounded border-slate-300 text-red-600"
              />
              <span>
                Void this {isReceivable ? 'invoice' : 'bill'} (exclude from open{' '}
                {isReceivable ? 'receivables' : 'payables'})
              </span>
            </label>
          )}

          <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] disabled:opacity-50"
            >
              {saving
                ? 'Saving...'
                : isEdit
                  ? 'Save Changes'
                  : isReceivable
                    ? 'Save Customer Receivable'
                    : 'Save Supplier Payable'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

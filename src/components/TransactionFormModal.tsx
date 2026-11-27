import { useState } from 'react';
import { X } from 'lucide-react';
import { getAllCategoriesForBusinessType } from '../data/businessTemplates';
import { isValidIsoDate, parseToMinorUnits, minorToMajor } from '../engine';
import { SETTLEMENT_PAYMENT_METHODS } from '../lib/settlement';
import {
  BLUEPRINT_LIMITS,
  type Business,
  type PaymentMethod,
  type Transaction,
  type TransactionStatus,
  type TransactionType,
} from '../types/finance';

interface TransactionFormModalProps {
  settings: Business;
  initialTransaction?: Transaction | null;
  onClose: () => void;
  onSave: (tx: Transaction, isNew: boolean) => Promise<void> | void;
  onSwitchToReceivable?: () => void;
}

const PAYMENT_METHODS: PaymentMethod[] = SETTLEMENT_PAYMENT_METHODS;

export function TransactionFormModal({
  settings,
  initialTransaction,
  onClose,
  onSave,
  onSwitchToReceivable,
}: TransactionFormModalProps) {
  const isEdit = Boolean(initialTransaction);
  const categories = getAllCategoriesForBusinessType(settings.businessType);
  const accounts =
    settings.ownedAccounts && settings.ownedAccounts.length > 0
      ? settings.ownedAccounts
      : ['Main Bank Account', 'Cash Register'];

  const [date, setDate] = useState(
    initialTransaction?.date || new Date().toISOString().slice(0, 10)
  );
  const [type, setType] = useState<TransactionType>(initialTransaction?.type || 'income');
  const [status, setStatus] = useState<TransactionStatus>(initialTransaction?.status || 'valid');
  const [amount, setAmount] = useState(
    initialTransaction ? String(initialTransaction.amount) : ''
  );
  const [category, setCategory] = useState(
    initialTransaction?.category ||
      (initialTransaction?.type === 'expense' ? categories.expense[0] : categories.income[0])
  );
  const [account, setAccount] = useState(initialTransaction?.account || accounts[0]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    initialTransaction?.paymentMethod &&
      PAYMENT_METHODS.includes(initialTransaction.paymentMethod)
      ? initialTransaction.paymentMethod
      : 'Bank Transfer'
  );
  const [counterparty, setCounterparty] = useState(initialTransaction?.counterparty || '');
  const hadLegacyCreditInvoice = initialTransaction?.paymentMethod === 'Credit Invoice';
  const [reference, setReference] = useState(initialTransaction?.reference || '');
  const [description, setDescription] = useState(initialTransaction?.description || '');
  const [notes, setNotes] = useState(initialTransaction?.notes || '');
  const [isInternalTransfer, setIsInternalTransfer] = useState(
    Boolean(initialTransaction?.isInternalTransfer)
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const availableCategories = type === 'income' ? categories.income : categories.expense;

  function handleTypeChange(nextType: TransactionType) {
    setType(nextType);
    const list = nextType === 'income' ? categories.income : categories.expense;
    if (!list.includes(category) && !isInternalTransfer) {
      setCategory(list[0] || '');
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!isValidIsoDate(date)) {
      setError('Enter a valid calendar date (YYYY-MM-DD).');
      return;
    }
    const minor = parseToMinorUnits(amount);
    if (minor === null || minor <= 0) {
      setError('Amount must be a positive number.');
      return;
    }
    if (!counterparty.trim()) {
      setError('Enter the customer, supplier, or destination account.');
      return;
    }
    if (!category.trim()) {
      setError('Select or enter a category.');
      return;
    }
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      setError('Unpaid credit sales must be recorded under Customer Receivables, not cash transactions.');
      return;
    }

    const record: Transaction = {
      id: initialTransaction?.id || `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      businessId: initialTransaction?.businessId || settings.id,
      date,
      description: description.trim().slice(0, BLUEPRINT_LIMITS.MAX_DESCRIPTION),
      amount: minorToMajor(minor),
      type,
      category: (isInternalTransfer ? 'Internal Transfer' : category.trim()).slice(
        0,
        BLUEPRINT_LIMITS.MAX_CATEGORY
      ),
      paymentMethod,
      account: account.trim().slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT) || accounts[0],
      reference: reference.trim().slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
      counterparty: counterparty.trim().slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY),
      status,
      source: initialTransaction?.source || 'manual',
      notes: notes.trim().slice(0, BLUEPRINT_LIMITS.MAX_NOTES),
      isInternalTransfer,
      linkedInvoiceId: initialTransaction?.linkedInvoiceId || null,
    };

    try {
      setSaving(true);
      await onSave(record, !isEdit);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save transaction.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#0F1E36]">
            {isEdit ? 'Edit Transaction' : 'Add Transaction'}
          </h2>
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
          {hadLegacyCreditInvoice && (
            <div className="p-3 text-xs text-amber-950 bg-amber-50 border border-amber-200 rounded-lg leading-relaxed">
              This legacy entry previously used &ldquo;Credit Invoice&rdquo;. If the customer has
              paid, select the settled payment channel below; if it is still unpaid, void this
              entry and record it as a Customer Receivable instead.
            </div>
          )}

          {type === 'income' && !isInternalTransfer && onSwitchToReceivable && (
            <div className="p-3 text-xs text-slate-700 bg-[#F7F8F6] border border-slate-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                Customer buying on credit (paying later)? Keep cash totals accurate by tracking it
                as an unpaid invoice.
              </span>
              <button
                type="button"
                onClick={onSwitchToReceivable}
                className="font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0 text-left"
              >
                Record Credit Sale (Receivable) →
              </button>
            </div>
          )}

          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Transaction Type
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => handleTypeChange('income')}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    type === 'income'
                      ? 'bg-white text-emerald-700 shadow-sm'
                      : 'text-slate-600 hover:text-[#0F1E36]'
                  }`}
                >
                  Income
                </button>
                <button
                  type="button"
                  onClick={() => handleTypeChange('expense')}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    type === 'expense'
                      ? 'bg-white text-[#0F1E36] shadow-sm'
                      : 'text-slate-600 hover:text-[#0F1E36]'
                  }`}
                >
                  Expense
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="tx-status" className="block text-xs font-medium text-slate-700 mb-1">
                Status
              </label>
              <select
                id="tx-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as TransactionStatus)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="valid">Valid (Recorded)</option>
                <option value="voided">Voided (Excluded)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-date" className="block text-xs font-medium text-slate-700 mb-1">
                Date
              </label>
              <input
                id="tx-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <label htmlFor="tx-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Amount ({settings.currency})
              </label>
              <input
                id="tx-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                placeholder="e.g. 450000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isInternalTransfer}
              onChange={(e) => {
                const checked = e.target.checked;
                setIsInternalTransfer(checked);
                if (!checked && category.trim().toLowerCase() === 'internal transfer') {
                  setCategory(availableCategories[0] || '');
                }
              }}
              className="rounded border-slate-300 text-emerald-600"
            />
            <span>
              Internal transfer between two business-owned accounts (excluded from income &amp;
              expenses)
            </span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-account" className="block text-xs font-medium text-slate-700 mb-1">
                Business Account
              </label>
              <select
                id="tx-account"
                value={accounts.includes(account) ? account : '__custom__'}
                onChange={(e) => {
                  if (e.target.value !== '__custom__') setAccount(e.target.value);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {accounts.map((acc) => (
                  <option key={acc} value={acc}>
                    {acc}
                  </option>
                ))}
                {!accounts.includes(account) && <option value="__custom__">{account}</option>}
              </select>
            </div>

            <div>
              <label
                htmlFor="tx-counterparty"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                {isInternalTransfer
                  ? 'Destination Business Account'
                  : type === 'income'
                    ? 'Customer / Payer'
                    : 'Supplier / Payee'}
              </label>
              <input
                id="tx-counterparty"
                type="text"
                required
                maxLength={BLUEPRINT_LIMITS.MAX_COUNTERPARTY}
                placeholder={
                  isInternalTransfer
                    ? 'e.g. GTBank Operations'
                    : type === 'income'
                      ? 'e.g. Balogun Market Retailers Co-op'
                      : 'e.g. Golden Penny Depot'
                }
                value={counterparty}
                onChange={(e) => setCounterparty(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-category" className="block text-xs font-medium text-slate-700 mb-1">
                Category
              </label>
              <select
                id="tx-category"
                disabled={isInternalTransfer}
                value={
                  isInternalTransfer
                    ? '__transfer__'
                    : availableCategories.includes(category)
                      ? category
                      : '__custom__'
                }
                onChange={(e) => {
                  if (e.target.value !== '__custom__' && e.target.value !== '__transfer__') {
                    setCategory(e.target.value);
                  }
                }}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white disabled:bg-[#F7F8F6]"
              >
                {isInternalTransfer && <option value="__transfer__">Internal Transfer</option>}
                {availableCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                {!isInternalTransfer && !availableCategories.includes(category) && (
                  <option value="__custom__">{category}</option>
                )}
              </select>
            </div>

            <div>
              <label htmlFor="tx-method" className="block text-xs font-medium text-slate-700 mb-1">
                Payment Method
              </label>
              <select
                id="tx-method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="tx-ref" className="block text-xs font-medium text-slate-700 mb-1">
              Reference (optional)
            </label>
            <input
              id="tx-ref"
              type="text"
              maxLength={BLUEPRINT_LIMITS.MAX_REFERENCE}
              placeholder="e.g. INV-2026-1199"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </div>

          <div>
            <label htmlFor="tx-desc" className="block text-xs font-medium text-slate-700 mb-1">
              Description
            </label>
            <input
              id="tx-desc"
              type="text"
              maxLength={BLUEPRINT_LIMITS.MAX_DESCRIPTION}
              placeholder="Brief transaction narration"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="tx-notes" className="block text-xs font-medium text-slate-700 mb-1">
              Notes (optional)
            </label>
            <input
              id="tx-notes"
              type="text"
              maxLength={BLUEPRINT_LIMITS.MAX_NOTES}
              placeholder="Internal verification note or receipt memo"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>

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
              {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Add Transaction'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

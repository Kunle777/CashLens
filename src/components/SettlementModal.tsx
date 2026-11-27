import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { isValidIsoDate, minorToMajor, parseToMinorUnits, subMinor } from '../engine';
import { formatCurrency } from '../lib/finance';
import { SETTLEMENT_PAYMENT_METHODS, type SettlementInput } from '../lib/settlement';
import type {
  Business,
  Payable,
  PaymentMethod,
  Receivable,
} from '../types/finance';

interface SettlementModalProps {
  settings: Business;
  kind: 'receivable' | 'payable';
  receivable?: Receivable | null;
  payable?: Payable | null;
  defaultDate: string;
  onClose: () => void;
  onConfirm: (payload: SettlementInput) => Promise<void>;
}

export function SettlementModal({
  settings,
  kind,
  receivable,
  payable,
  defaultDate,
  onClose,
  onConfirm,
}: SettlementModalProps) {
  const isReceivable = kind === 'receivable';
  const record = isReceivable ? receivable : payable;
  if (!record) return null;

  const counterparty = isReceivable
    ? (receivable as Receivable).customerName
    : (payable as Payable).supplierName;

  const totalMinor = parseToMinorUnits(record.amount) ?? 0;
  const paidMinor = parseToMinorUnits(record.amountPaid) ?? 0;
  const remainingMinor = Math.max(0, subMinor(totalMinor, paidMinor));
  const remainingMajor = minorToMajor(remainingMinor);

  const accounts =
    settings.ownedAccounts && settings.ownedAccounts.length > 0
      ? settings.ownedAccounts
      : ['Main Bank Account', 'Cash Register'];

  const [amountText, setAmountText] = useState(String(remainingMajor));
  const [account, setAccount] = useState(accounts[0]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Bank Transfer');
  const [date, setDate] = useState(
    isValidIsoDate(defaultDate) ? defaultDate : new Date().toISOString().slice(0, 10)
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => {
    const payMinor = parseToMinorUnits(amountText);
    if (payMinor === null || payMinor <= 0) {
      return { valid: false, payMajor: 0, afterRemaining: remainingMajor, isFull: false };
    }
    const exceeds = payMinor > remainingMinor;
    const afterMinor = Math.max(0, subMinor(remainingMinor, payMinor));
    return {
      valid: !exceeds,
      exceeds,
      payMajor: minorToMajor(payMinor),
      afterRemaining: minorToMajor(afterMinor),
      isFull: !exceeds && afterMinor === 0,
    };
  }, [amountText, remainingMinor, remainingMajor]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const payMinor = parseToMinorUnits(amountText);
    if (payMinor === null || payMinor <= 0) {
      setError('Payment amount must be greater than zero.');
      return;
    }
    if (payMinor > remainingMinor) {
      setError(
        `Payment amount cannot exceed remaining balance (${formatCurrency(
          remainingMajor,
          settings.currency
        )}).`
      );
      return;
    }
    if (!isValidIsoDate(date)) {
      setError('Enter a valid payment date (YYYY-MM-DD).');
      return;
    }
    if (!account.trim()) {
      setError('Select the business account used for this settlement.');
      return;
    }

    try {
      setSubmitting(true);
      await onConfirm({
        amount: minorToMajor(payMinor),
        account: account.trim(),
        date,
        paymentMethod,
        notes: notes.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record settlement.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#0F1E36]">
              {isReceivable ? 'Record Customer Payment' : 'Record Supplier Payment'}
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {counterparty} · <span className="font-mono">{record.invoiceReference || record.id}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settlement dialog"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Balance Summary */}
          <div className="grid grid-cols-3 gap-2 p-3 bg-[#F7F8F6] border border-slate-200 rounded-lg text-xs">
            <div>
              <div className="text-slate-500 text-[11px]">Total</div>
              <div className="font-mono font-semibold text-[#0F1E36] tabular-nums mt-0.5">
                {formatCurrency(record.amount, settings.currency)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[11px]">Paid So Far</div>
              <div className="font-mono font-semibold text-slate-700 tabular-nums mt-0.5">
                {formatCurrency(record.amountPaid, settings.currency)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[11px]">Remaining</div>
              <div className="font-mono font-bold text-amber-800 tabular-nums mt-0.5">
                {formatCurrency(remainingMajor, settings.currency)}
              </div>
            </div>
          </div>

          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="settle-amount"
                className="block text-xs font-medium text-slate-700"
              >
                Payment Amount ({settings.currency}) *
              </label>
              <div className="inline-flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setAmountText(String(remainingMajor))}
                  className="font-semibold text-emerald-700 hover:underline"
                >
                  Full Balance
                </button>
                {remainingMinor >= 2 && (
                  <>
                    <span className="text-slate-300">·</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAmountText(String(minorToMajor(Math.round(remainingMinor / 2))))
                      }
                      className="font-medium text-slate-600 hover:underline"
                    >
                      50% Partial
                    </button>
                  </>
                )}
              </div>
            </div>
            <input
              id="settle-amount"
              type="number"
              step="0.01"
              min="0.01"
              max={remainingMajor}
              required
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="settle-account"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                {isReceivable ? 'Deposited Into Account *' : 'Paid From Account *'}
              </label>
              <select
                id="settle-account"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
              >
                {accounts.map((acc) => (
                  <option key={acc} value={acc}>
                    {acc}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="settle-date" className="block text-xs font-medium text-slate-700 mb-1">
                Payment Date *
              </label>
              <input
                id="settle-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label htmlFor="settle-method" className="block text-xs font-medium text-slate-700 mb-1">
              Payment Method *
            </label>
            <select
              id="settle-method"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              {SETTLEMENT_PAYMENT_METHODS.map((pm) => (
                <option key={pm} value={pm}>
                  {pm}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="settle-notes" className="block text-xs font-medium text-slate-700 mb-1">
              Note (optional)
            </label>
            <input
              id="settle-notes"
              type="text"
              maxLength={240}
              placeholder="e.g. Bank NIP transfer reference or receipt number"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          {/* Settlement Effect Confirmation Box */}
          <div
            className={`p-3 rounded-lg border text-xs space-y-1 ${
              preview.exceeds
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
            }`}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>
                {preview.exceeds
                  ? 'Amount exceeds remaining balance'
                  : preview.valid
                    ? isReceivable
                      ? `Will record +${formatCurrency(preview.payMajor, settings.currency)} cash inflow into ${account}`
                      : `Will record -${formatCurrency(preview.payMajor, settings.currency)} cash payment from ${account}`
                    : 'Enter a valid payment amount'}
              </span>
            </div>
            {preview.valid && (
              <div className="text-[11px] opacity-90 pl-5 tabular-nums">
                {preview.isFull
                  ? 'Remaining balance after payment: ₦0 (marks record Paid).'
                  : `Remaining balance after partial payment: ${formatCurrency(
                      preview.afterRemaining,
                      settings.currency
                    )} (marks record Partial).`}
              </div>
            )}
          </div>

          <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !preview.valid}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
            >
              {submitting ? 'Recording...' : 'Confirm & Record Payment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

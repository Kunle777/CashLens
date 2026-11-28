import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { getAllCategoriesForBusinessType } from '../data/businessTemplates';
import { isLocalPreviewBusinessId, isRegisteredBusinessId } from '../data/demoBusiness';
import {
  addDaysISO,
  getReferenceDate,
  isValidIsoDate,
  minorToMajor,
  parseToMinorUnits,
  validateFinancialEntryCandidate,
} from '../engine';
import { formatCurrency } from '../lib/finance';
import {
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  isAbortError,
  parseApiJsonResponse,
  resolveApiUrl,
} from '../lib/apiClient';
import { getCurrentUserIdToken } from '../lib/firebase';
import { SETTLEMENT_PAYMENT_METHODS } from '../lib/settlement';
import {
  BLUEPRINT_LIMITS,
  type Business,
  type ConversationalEntryDraft,
  type ConversationalExtractionResponse,
  type ConversationalRecordKind,
  type MatchingOpenInvoice,
  type Payable,
  type PaymentMethod,
  type Receivable,
  type Transaction,
  type TransactionType,
} from '../types/finance';

export type ConfirmedConversationalSavePayload =
  | {
      kind: 'transaction';
      transaction: Transaction;
      linkedInvoiceId?: string | null;
    }
  | {
      kind: 'receivable';
      receivable: Receivable;
    }
  | {
      kind: 'payable';
      payable: Payable;
    };

interface ConversationalEntryModalProps {
  settings: Business;
  transactions: Transaction[];
  receivables: Receivable[];
  payables: Payable[];
  initialStatement?: string;
  onClose: () => void;
  onConfirmSave: (payload: ConfirmedConversationalSavePayload) => Promise<void> | void;
  onOpenScenarios?: () => void;
}

const EXAMPLE_STATEMENTS = [
  'I received ₦250,000 from Ade Stores today.',
  'I paid ₦45,000 for transportation.',
  'Sunrise Supermarket still owes me ₦180,000.',
  'I paid my supplier ₦300,000.',
  'I expect diesel will cost around ₦150,000 next month.',
];

const PAYMENT_METHODS: PaymentMethod[] = SETTLEMENT_PAYMENT_METHODS;

const RECORD_KIND_META: Record<
  ConversationalRecordKind,
  { label: string; shortNote: string; badgeClass: string }
> = {
  transaction: {
    label: 'Actual Transaction',
    shortNote: 'Completed cash inflow or outflow. Updates Recorded Cash Position once saved.',
    badgeClass: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  },
  receivable: {
    label: 'Customer Receivable',
    shortNote:
      'Unpaid money owed TO your business. Excluded from cash received until collected.',
    badgeClass: 'border-amber-300 bg-amber-50 text-amber-900',
  },
  payable: {
    label: 'Supplier Payable',
    shortNote:
      'Unpaid bill owed BY your business. Excluded from cash spent until settled.',
    badgeClass: 'border-slate-300 bg-slate-100 text-slate-900',
  },
  estimate: {
    label: 'User Estimate',
    shortNote:
      'Forecast note or rough expectation. Cannot be saved into confirmed financial ledgers.',
    badgeClass: 'border-purple-300 bg-purple-50 text-purple-900',
  },
};

export function ConversationalEntryModal({
  settings,
  transactions,
  receivables,
  payables,
  initialStatement,
  onClose,
  onConfirmSave,
  onOpenScenarios,
}: ConversationalEntryModalProps) {
  const categories = getAllCategoriesForBusinessType(settings.businessType);
  const accounts =
    settings.ownedAccounts && settings.ownedAccounts.length > 0
      ? settings.ownedAccounts
      : ['Main Bank Account', 'Cash Register'];
  const referenceToday = settings.isDemo
    ? getReferenceDate(transactions)
    : new Date().toISOString().slice(0, 10);

  const [statement, setStatement] = useState(initialStatement || '');
  const [clarificationReply, setClarificationReply] = useState('');
  const [history, setHistory] = useState<Array<{ role: 'user' | 'model'; text: string }>>([]);

  useEffect(() => {
    if (initialStatement && initialStatement.trim()) {
      setStatement(initialStatement.trim());
      runExtraction(initialStatement.trim(), false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialStatement]);

  const [draft, setDraft] = useState<ConversationalEntryDraft | null>(null);
  const [amountText, setAmountText] = useState('');
  const [matchingInvoices, setMatchingInvoices] = useState<MatchingOpenInvoice[]>([]);
  const [confirmed, setConfirmed] = useState(false);

  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      extractAbortRef.current?.abort();
    };
  }, []);

  const liveValidation = useMemo(() => {
    if (!draft) return null;
    return validateFinancialEntryCandidate({
      recordKind: draft.recordKind,
      date: draft.date,
      dueDate: draft.dueDate,
      amount: amountText,
      counterparty: draft.counterparty,
      category: draft.category,
      description: draft.description,
      requireSpecificCounterparty: true,
      requireCategory: draft.recordKind === 'transaction',
    });
  }, [draft, amountText]);

  const availableCategories = useMemo(() => {
    if (!draft) return categories.all;
    return draft.type === 'income' ? categories.income : categories.expense;
  }, [draft, categories]);

  async function runExtraction(text: string, isClarification = false) {
    const trimmed = text.trim();
    if (!trimmed || extracting) return;

    setExtractError(null);
    setSaveError(null);
    setLastSubmittedPrompt(trimmed);
    setExtracting(true);
    setConfirmed(false);
    extractAbortRef.current?.abort();
    const controller = new AbortController();
    extractAbortRef.current = controller;

    const activeDraft = isClarification && draft
      ? {
          ...draft,
          amount: parseToMinorUnits(amountText)
            ? minorToMajor(parseToMinorUnits(amountText)!)
            : draft.amount,
        }
      : null;

    const priorHistory = isClarification ? history : [];

    try {
      const isRegistered = isRegisteredBusinessId(settings.id);
      const idToken = await getCurrentUserIdToken();
      if (controller.signal.aborted) return;
      if (isRegistered && !idToken) {
        throw new Error('Please sign in with the business owner account to extract records.');
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }

      const bodyPayload: Record<string, unknown> = {
        message: trimmed,
        currentDraft: activeDraft,
        history: priorHistory,
        businessId: settings.id,
        referenceToday,
      };
      if (!isRegistered && (settings.isDemo || isLocalPreviewBusinessId(settings.id))) {
        bodyPayload.workspace = {
          business: settings,
          transactions,
          receivables,
          payables,
        };
      }

      const res = await fetchWithTimeout(
        resolveApiUrl('/api/ai/extract-entry'),
        {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        },
        DEFAULT_AI_REQUEST_TIMEOUT_MS
      );

      const data = await parseApiJsonResponse<ConversationalExtractionResponse>(
        res,
        'Could not extract structured details from statement.'
      );

      if (!controller.signal.aborted) {
        setDraft(data.draft);
        setAmountText(data.draft.amount !== null ? String(data.draft.amount) : '');
        setMatchingInvoices(data.matchingOpenInvoices || []);
        setHistory([
          ...priorHistory,
          { role: 'user', text: trimmed },
          {
            role: 'model',
            text:
              data.draft.clarificationQuestion ||
              `Extracted ${data.draft.recordKind} draft for ${data.draft.counterparty || 'review'}.`,
          },
        ]);
        if (isClarification) {
          setClarificationReply('');
        }
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      setExtractError(
        err instanceof Error ? err.message : 'Unable to process conversational entry.'
      );
    } finally {
      if (extractAbortRef.current === controller) {
        extractAbortRef.current = null;
      }
      if (!controller.signal.aborted) {
        setExtracting(false);
      }
    }
  }

  function updateDraft(patch: Partial<ConversationalEntryDraft>) {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setConfirmed(false);
    setSaveError(null);
  }

  function handleRecordKindChange(nextKind: ConversationalRecordKind) {
    if (!draft) return;
    let nextType: TransactionType = draft.type;
    if (nextKind === 'receivable') nextType = 'income';
    if (nextKind === 'payable') nextType = 'expense';

    const nextCatList = nextType === 'income' ? categories.income : categories.expense;
    const nextCategory = nextCatList.includes(draft.category)
      ? draft.category
      : nextCatList[0] || draft.category;

    const nextPaymentMethod: PaymentMethod =
      nextKind === 'receivable' || nextKind === 'payable'
        ? 'Credit Invoice'
        : draft.paymentMethod === 'Credit Invoice'
          ? 'Bank Transfer'
          : draft.paymentMethod;

    updateDraft({
      recordKind: nextKind,
      type: nextType,
      category: nextCategory,
      paymentMethod: nextPaymentMethod,
      linkedInvoiceId: nextKind === 'transaction' ? draft.linkedInvoiceId : null,
    });
  }

  function handleSelectOpenInvoice(inv: MatchingOpenInvoice) {
    if (!draft) return;
    const currentMinor = parseToMinorUnits(amountText);
    const shouldPrefillAmt = currentMinor === null || currentMinor <= 0;
    if (shouldPrefillAmt) {
      setAmountText(String(inv.outstandingAmount));
    }
    updateDraft({
      counterparty: inv.counterparty,
      reference: inv.invoiceReference || draft.reference,
      linkedInvoiceId: inv.id,
      category:
        inv.kind === 'receivable'
          ? 'Credit Invoice Settlement'
          : categories.expense[0] || 'Inventory & Stock Purchase',
      description:
        draft.description ||
        `${inv.kind === 'receivable' ? 'Customer settlement' : 'Supplier payment'} for ${inv.invoiceReference}`,
    });
  }

  async function handleConfirmAndSave() {
    if (!draft || !liveValidation || !liveValidation.canSave || !confirmed || saving) return;
    if (liveValidation.normalizedAmount === null) return;

    setSaveError(null);
    setSaving(true);
    try {
      const amount = liveValidation.normalizedAmount;
      const safeCounterparty = draft.counterparty.trim().slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY);
      const safeDescription =
        draft.description.trim().slice(0, BLUEPRINT_LIMITS.MAX_DESCRIPTION) ||
        `${draft.recordKind === 'receivable' ? 'Credit sale to' : draft.recordKind === 'payable' ? 'Bill from' : draft.type === 'income' ? 'Receipt from' : 'Payment to'} ${safeCounterparty}`;

      if (draft.recordKind === 'transaction') {
        const resolvedMethod: PaymentMethod = PAYMENT_METHODS.includes(draft.paymentMethod)
          ? draft.paymentMethod
          : 'Bank Transfer';
        const tx: Transaction = {
          id: `tx-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          businessId: settings.id,
          date: draft.date,
          description: safeDescription,
          amount,
          type: draft.type,
          category: draft.category.trim().slice(0, BLUEPRINT_LIMITS.MAX_CATEGORY),
          paymentMethod: resolvedMethod,
          account: draft.account.trim().slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT) || accounts[0],
          reference: draft.reference.trim().slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
          counterparty: safeCounterparty,
          status: 'valid',
          source: 'manual',
          notes: (draft.notes || 'Recorded via conversational entry after review').slice(
            0,
            BLUEPRINT_LIMITS.MAX_NOTES
          ),
          linkedInvoiceId: draft.linkedInvoiceId || null,
        };
        await onConfirmSave({
          kind: 'transaction',
          transaction: tx,
          linkedInvoiceId: draft.linkedInvoiceId || null,
        });
      } else if (draft.recordKind === 'receivable') {
        const rec: Receivable = {
          id: `rec-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          businessId: settings.id,
          customerName: safeCounterparty,
          invoiceReference:
            draft.reference.trim().slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE) ||
            `INV-${draft.date.slice(0, 7).replace('-', '')}-${String(Date.now()).slice(-3)}`,
          amount,
          amountPaid: 0,
          dueDate: draft.dueDate,
          issueDate: isValidIsoDate(draft.date) ? draft.date : referenceToday,
          status: draft.dueDate < referenceToday ? 'overdue' : 'open',
          notes: (draft.notes || safeDescription).slice(0, BLUEPRINT_LIMITS.MAX_NOTES),
        };
        await onConfirmSave({ kind: 'receivable', receivable: rec });
      } else if (draft.recordKind === 'payable') {
        const pay: Payable = {
          id: `pay-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          businessId: settings.id,
          supplierName: safeCounterparty,
          invoiceReference:
            draft.reference.trim().slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE) ||
            `BILL-${draft.date.slice(0, 7).replace('-', '')}-${String(Date.now()).slice(-3)}`,
          amount,
          amountPaid: 0,
          dueDate: draft.dueDate,
          issueDate: isValidIsoDate(draft.date) ? draft.date : referenceToday,
          category: (draft.category || 'Inventory & Stock Purchase').slice(
            0,
            BLUEPRINT_LIMITS.MAX_CATEGORY
          ),
          status: draft.dueDate < referenceToday ? 'overdue' : 'open',
          notes: (draft.notes || safeDescription).slice(0, BLUEPRINT_LIMITS.MAX_NOTES),
        };
        await onConfirmSave({ kind: 'payable', payable: pay });
      }

      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save confirmed record.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <MessageSquarePlus className="w-5 h-5 text-emerald-700" />
            <div>
              <h2 className="text-base font-semibold text-[#0F1E36]">
                Conversational Financial Entry
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Describe a receipt, payment, customer debt, or supplier bill in plain English —
                review and confirm before saving.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close conversational entry modal"
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-5">
          {/* Statement Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runExtraction(statement, false);
            }}
            className="space-y-3"
          >
            <label
              htmlFor="conversational-entry-input"
              className="block text-xs font-semibold text-[#0F1E36]"
            >
              What happened?
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="conversational-entry-input"
                type="text"
                value={statement}
                onChange={(e) => setStatement(e.target.value)}
                disabled={extracting}
                placeholder='e.g. "I received ₦250,000 from Ade Stores today." or "Sunrise Supermarket still owes me ₦180,000."'
                className="flex-1 px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-[#F7F8F6]/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              <button
                type="submit"
                disabled={extracting || !statement.trim()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#17365E] rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{extracting ? 'Extracting...' : 'Extract Details'}</span>
              </button>
            </div>

            {/* Sample Prompts */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-500">
                Try an example statement:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {EXAMPLE_STATEMENTS.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    disabled={extracting}
                    onClick={() => {
                      setStatement(ex);
                      runExtraction(ex, false);
                    }}
                    className="px-2.5 py-1.5 text-[11px] text-slate-700 bg-[#F7F8F6] hover:bg-slate-100 border border-slate-200 rounded-md text-left transition-colors disabled:opacity-50"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          </form>

          {extracting && (
            <div className="p-4 bg-[#F7F8F6] border border-slate-200 rounded-xl flex items-center gap-2.5 text-xs text-slate-700">
              <RefreshCw className="w-4 h-4 animate-spin text-emerald-700 shrink-0" />
              <span>
                Extracting fields and checking ledger rules (transaction vs receivable vs payable
                vs estimate)...
              </span>
            </div>
          )}

          {extractError && (
            <div className="p-3.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>{extractError}</span>
              {lastSubmittedPrompt && (
                <button
                  type="button"
                  disabled={extracting}
                  onClick={() => runExtraction(lastSubmittedPrompt, Boolean(draft))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-white border border-red-200 rounded-md hover:bg-red-100 shrink-0 self-start"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          )}

          {/* Extracted Draft Review & Clarification */}
          {draft && liveValidation && (
            <div className="space-y-4 pt-2 border-t border-slate-200">
              {/* Record Kind Classification */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    1. Record Classification
                  </span>
                  <span className="text-[11px] text-slate-500">
                    No entry is saved until you review and confirm below
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(Object.keys(RECORD_KIND_META) as ConversationalRecordKind[]).map((kind) => {
                    const selected = draft.recordKind === kind;
                    const meta = RECORD_KIND_META[kind];
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => handleRecordKindChange(kind)}
                        className={`p-2.5 text-left rounded-lg border text-xs transition-colors ${
                          selected
                            ? meta.badgeClass + ' font-semibold'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div>{meta.label}</div>
                      </button>
                    );
                  })}
                </div>

                <div
                  className={`p-3 rounded-lg border text-xs ${RECORD_KIND_META[draft.recordKind].badgeClass}`}
                >
                  <div className="font-medium">{RECORD_KIND_META[draft.recordKind].shortNote}</div>
                  {draft.classificationReason && (
                    <div className="text-[11px] opacity-90 mt-1">{draft.classificationReason}</div>
                  )}
                </div>
              </div>

              {/* Clarification Prompt & Conversational Reply */}
              {(draft.clarificationQuestion ||
                draft.missingFields.length > 0 ||
                !liveValidation.isValid) && (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div className="space-y-1 flex-1">
                      <div className="text-xs font-semibold text-amber-900">
                        {draft.recordKind === 'estimate'
                          ? 'Estimate Detected — Not Saved to Ledger'
                          : 'Clarification Needed Before Saving'}
                      </div>
                      {draft.clarificationQuestion && (
                        <p className="text-xs text-amber-900 leading-relaxed">
                          {draft.clarificationQuestion}
                        </p>
                      )}
                      {liveValidation.errors.length > 0 && (
                        <ul className="list-disc pl-4 text-[11px] text-amber-900 space-y-0.5 pt-1">
                          {liveValidation.errors.map((err, i) => (
                            <li key={i}>{err}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  {/* Quick reply box to clarify conversationally */}
                  {draft.recordKind !== 'estimate' && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={clarificationReply}
                        onChange={(e) => setClarificationReply(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            runExtraction(clarificationReply, true);
                          }
                        }}
                        disabled={extracting}
                        placeholder="Reply here to clarify (e.g. 'GIG Logistics via Bank Transfer' or 'Due in 14 days')..."
                        className="flex-1 px-3 py-2 text-xs bg-white border border-amber-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                      <button
                        type="button"
                        disabled={extracting || !clarificationReply.trim()}
                        onClick={() => runExtraction(clarificationReply, true)}
                        className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-amber-950 bg-amber-200 hover:bg-amber-300 rounded-lg disabled:opacity-50 shrink-0"
                      >
                        <Send className="w-3 h-3" />
                        <span>Update Draft</span>
                      </button>
                    </div>
                  )}

                  {draft.recordKind === 'estimate' && onOpenScenarios && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenScenarios();
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F294A] hover:underline"
                      >
                        <span>Explore this estimate inside Scenarios / Cash Flow</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Matching Open Invoices Helper */}
              {draft.recordKind === 'transaction' && matchingInvoices.length > 0 && (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Does this payment settle an open {draft.type === 'income' ? 'receivable' : 'payable'}? (Optional)
                    </span>
                    {draft.linkedInvoiceId && (
                      <button
                        type="button"
                        onClick={() => updateDraft({ linkedInvoiceId: null })}
                        className="text-[11px] font-medium text-slate-600 hover:underline"
                      >
                        Unlink invoice
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {matchingInvoices.map((inv) => {
                      const isLinked = draft.linkedInvoiceId === inv.id;
                      return (
                        <button
                          key={inv.id}
                          type="button"
                          onClick={() => handleSelectOpenInvoice(inv)}
                          className={`p-2.5 text-left rounded-lg border text-xs transition-colors ${
                            isLinked
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                              : 'border-slate-200 bg-white hover:bg-slate-100 text-slate-800'
                          }`}
                        >
                          <div className="font-semibold truncate">{inv.counterparty}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            {inv.invoiceReference || 'Open bill'} ·{' '}
                            {formatCurrency(inv.outstandingAmount, settings.currency)} due{' '}
                            {inv.dueDate}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Editable Structured Fields */}
              {draft.recordKind !== 'estimate' && (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-slate-900">
                    2. Review &amp; Edit Extracted Details
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {/* Type */}
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Type
                      </label>
                      {draft.recordKind === 'transaction' ? (
                        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft({
                                type: 'income',
                                category: categories.income.includes(draft.category)
                                  ? draft.category
                                  : categories.income[0] || '',
                              })
                            }
                            className={`py-1.5 text-xs font-medium rounded-md ${
                              draft.type === 'income'
                                ? 'bg-white text-emerald-700 shadow-sm'
                                : 'text-slate-600'
                            }`}
                          >
                            Income
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft({
                                type: 'expense',
                                category: categories.expense.includes(draft.category)
                                  ? draft.category
                                  : categories.expense[0] || '',
                              })
                            }
                            className={`py-1.5 text-xs font-medium rounded-md ${
                              draft.type === 'expense'
                                ? 'bg-white text-slate-900 shadow-sm'
                                : 'text-slate-600'
                            }`}
                          >
                            Expense
                          </button>
                        </div>
                      ) : (
                        <div className="px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-700">
                          {draft.recordKind === 'receivable'
                            ? 'Receivable (Customer Owes)'
                            : 'Payable (Supplier Bill)'}
                        </div>
                      )}
                    </div>

                    {/* Date */}
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label
                          htmlFor="conv-date"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          {draft.recordKind === 'transaction' ? 'Transaction Date *' : 'Issue Date'}
                        </label>
                        {draft.recordKind === 'transaction' && !draft.date && (
                          <button
                            type="button"
                            onClick={() => updateDraft({ date: referenceToday })}
                            className="text-[11px] font-medium text-emerald-700 hover:underline"
                          >
                            Use today ({referenceToday})
                          </button>
                        )}
                      </div>
                      <input
                        id="conv-date"
                        type="date"
                        value={draft.date}
                        onChange={(e) => updateDraft({ date: e.target.value })}
                        className={`w-full px-3 py-2 text-xs border rounded-lg ${
                          liveValidation.fieldErrors.date
                            ? 'border-red-400 bg-red-50/40'
                            : 'border-slate-200'
                        }`}
                      />
                    </div>

                    {/* Amount */}
                    <div>
                      <label
                        htmlFor="conv-amount"
                        className="block text-[11px] font-medium text-slate-700 mb-1"
                      >
                        Amount ({settings.currency}) *
                      </label>
                      <input
                        id="conv-amount"
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={amountText}
                        onChange={(e) => {
                          setAmountText(e.target.value);
                          setConfirmed(false);
                        }}
                        placeholder="0.00"
                        className={`w-full px-3 py-2 text-xs border rounded-lg font-mono tabular-nums ${
                          liveValidation.fieldErrors.amount
                            ? 'border-red-400 bg-red-50/40'
                            : 'border-slate-200'
                        }`}
                      />
                    </div>
                  </div>

                  {/* Due Date if Receivable or Payable */}
                  {(draft.recordKind === 'receivable' || draft.recordKind === 'payable') && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                      <div>
                        <label
                          htmlFor="conv-due-date"
                          className="block text-[11px] font-medium text-slate-700 mb-1"
                        >
                          Due Date *
                        </label>
                        <input
                          id="conv-due-date"
                          type="date"
                          value={draft.dueDate}
                          onChange={(e) => updateDraft({ dueDate: e.target.value })}
                          className={`w-full px-3 py-2 text-xs border rounded-lg ${
                            liveValidation.fieldErrors.dueDate
                              ? 'border-red-400 bg-red-50/40'
                              : 'border-slate-200'
                          }`}
                        />
                      </div>
                      <div>
                        <button
                          type="button"
                          onClick={() =>
                            updateDraft({
                              dueDate: addDaysISO(
                                isValidIsoDate(draft.date) ? draft.date : referenceToday,
                                settings.paymentTermsDays || 14
                              ),
                            })
                          }
                          className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                        >
                          Use default terms (+{settings.paymentTermsDays || 14} days)
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Counterparty */}
                    <div>
                      <label
                        htmlFor="conv-counterparty"
                        className="block text-[11px] font-medium text-slate-700 mb-1"
                      >
                        {draft.recordKind === 'receivable'
                          ? 'Customer Name *'
                          : draft.recordKind === 'payable'
                            ? 'Supplier Name *'
                            : 'Counterparty (Customer / Supplier / Payee) *'}
                      </label>
                      <input
                        id="conv-counterparty"
                        type="text"
                        maxLength={BLUEPRINT_LIMITS.MAX_COUNTERPARTY}
                        value={draft.counterparty}
                        onChange={(e) => updateDraft({ counterparty: e.target.value })}
                        placeholder="Enter exact customer, supplier, or vendor name"
                        className={`w-full px-3 py-2 text-xs border rounded-lg ${
                          liveValidation.fieldErrors.counterparty
                            ? 'border-red-400 bg-red-50/40'
                            : 'border-slate-200'
                        }`}
                      />
                    </div>

                    {/* Category */}
                    <div>
                      <label
                        htmlFor="conv-category"
                        className="block text-[11px] font-medium text-slate-700 mb-1"
                      >
                        Category *
                      </label>
                      <select
                        id="conv-category"
                        value={
                          availableCategories.includes(draft.category)
                            ? draft.category
                            : '__custom__'
                        }
                        onChange={(e) => {
                          if (e.target.value !== '__custom__') {
                            updateDraft({ category: e.target.value });
                          }
                        }}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        {availableCategories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                        {!availableCategories.includes(draft.category) && draft.category && (
                          <option value="__custom__">{draft.category}</option>
                        )}
                      </select>
                    </div>
                  </div>

                  {/* Account, Payment Method, Reference */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {draft.recordKind === 'transaction' && (
                      <>
                        <div>
                          <label
                            htmlFor="conv-account"
                            className="block text-[11px] font-medium text-slate-700 mb-1"
                          >
                            Business Account
                          </label>
                          <select
                            id="conv-account"
                            value={accounts.includes(draft.account) ? draft.account : '__custom__'}
                            onChange={(e) => {
                              if (e.target.value !== '__custom__') {
                                updateDraft({ account: e.target.value });
                              }
                            }}
                            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            {accounts.map((acc) => (
                              <option key={acc} value={acc}>
                                {acc}
                              </option>
                            ))}
                            {!accounts.includes(draft.account) && (
                              <option value="__custom__">{draft.account}</option>
                            )}
                          </select>
                        </div>

                        <div>
                          <label
                            htmlFor="conv-method"
                            className="block text-[11px] font-medium text-slate-700 mb-1"
                          >
                            Payment Method
                          </label>
                          <select
                            id="conv-method"
                            value={
                              PAYMENT_METHODS.includes(draft.paymentMethod)
                                ? draft.paymentMethod
                                : 'Bank Transfer'
                            }
                            onChange={(e) =>
                              updateDraft({ paymentMethod: e.target.value as PaymentMethod })
                            }
                            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            {PAYMENT_METHODS.map((pm) => (
                              <option key={pm} value={pm}>
                                {pm}
                              </option>
                            ))}
                          </select>
                        </div>
                      </>
                    )}

                    <div className={draft.recordKind === 'transaction' ? '' : 'sm:col-span-3'}>
                      <label
                        htmlFor="conv-ref"
                        className="block text-[11px] font-medium text-slate-700 mb-1"
                      >
                        Invoice / Receipt Reference
                      </label>
                      <input
                        id="conv-ref"
                        type="text"
                        maxLength={BLUEPRINT_LIMITS.MAX_REFERENCE}
                        value={draft.reference}
                        onChange={(e) => updateDraft({ reference: e.target.value })}
                        placeholder="Optional e.g. INV-2026-1204"
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  {/* Description */}
                  <div>
                    <label
                      htmlFor="conv-desc"
                      className="block text-[11px] font-medium text-slate-700 mb-1"
                    >
                      Description
                    </label>
                    <input
                      id="conv-desc"
                      type="text"
                      maxLength={BLUEPRINT_LIMITS.MAX_DESCRIPTION}
                      value={draft.description}
                      onChange={(e) => updateDraft({ description: e.target.value })}
                      placeholder="Brief factual description of the transaction or invoice"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                  </div>

                  {/* Explicit Confirmation Gate */}
                  <div
                    className={`p-3.5 rounded-xl border space-y-2 ${
                      liveValidation.isValid
                        ? 'bg-emerald-50/60 border-emerald-200'
                        : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      {liveValidation.isValid ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                          <span className="text-emerald-900">
                            Passed Ledger Validation — Ready for Your Confirmation
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-700">
                          Resolve the highlighted fields above before confirming.
                        </span>
                      )}
                    </div>

                    <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmed}
                        disabled={!liveValidation.canSave}
                        onChange={(e) => setConfirmed(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-emerald-600 disabled:opacity-40"
                      />
                      <span>
                        I confirm these reviewed details are accurate and want to save this as a{' '}
                        <strong>{RECORD_KIND_META[draft.recordKind].label}</strong>
                        {liveValidation.normalizedAmount !== null
                          ? ` for ${formatCurrency(liveValidation.normalizedAmount, settings.currency)}`
                          : ''}
                        .
                      </span>
                    </label>
                  </div>
                </div>
              )}

              {/* Estimate Structured Preview (non-savable unless reclassified) */}
              {draft.recordKind === 'estimate' && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5 text-xs">
                  <div className="font-semibold text-slate-900">
                    Extracted Estimate Summary (Excluded from Ledger)
                  </div>
                  <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div>
                      <dt className="text-[11px] text-slate-500">Type</dt>
                      <dd className="font-medium text-slate-900">Estimate ({draft.type})</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Target Date</dt>
                      <dd className="font-medium text-slate-900 tabular-nums">
                        {draft.date || 'Unspecified'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Estimated Amount</dt>
                      <dd className="font-semibold text-slate-900 font-mono tabular-nums">
                        {liveValidation.normalizedAmount !== null
                          ? formatCurrency(liveValidation.normalizedAmount, settings.currency)
                          : 'Unspecified'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Category</dt>
                      <dd className="font-medium text-slate-900">{draft.category || 'Unspecified'}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Counterparty</dt>
                      <dd className="font-medium text-slate-900">
                        {draft.counterparty || 'Unspecified'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Description</dt>
                      <dd className="font-medium text-slate-900">
                        {draft.description || '—'}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}

              {saveError && (
                <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                  {saveError}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="text-[11px] text-slate-500">
            Validated with the shared CashLens spreadsheet &amp; minor-unit financial engine.
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!draft || !liveValidation?.canSave || !confirmed || saving}
              onClick={handleConfirmAndSave}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-50"
            >
              {saving
                ? 'Saving...'
                : draft?.recordKind === 'receivable'
                  ? 'Confirm & Save Receivable'
                  : draft?.recordKind === 'payable'
                    ? 'Confirm & Save Payable'
                    : 'Confirm & Save Transaction'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

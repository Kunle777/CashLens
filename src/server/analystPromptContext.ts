import type { AnalystMetricEvidence } from './analystGrounding.ts';
import type { AnalystModelTier } from './analystModelRouter.ts';

/** Slim metric projection for the model prompt; the validator always uses full evidence. */
export interface PromptMetric {
  metricId: string;
  label: string;
  value: string;
  unit: 'NGN' | 'percent';
  kind: 'period_total' | 'snapshot';
  periodStartDate: string;
  periodEndDate: string;
  denominatorMetricId?: string;
  deltaMetricId?: string;
  shareOfMetricId?: string;
}

export interface PromptFocus {
  cash: boolean;
  expenses: boolean;
  income: boolean;
  receivables: boolean;
  payables: boolean;
  comparison: boolean;
  anomalies: boolean;
  forecast: boolean;
}

export interface AnalystPromptPack {
  promptContext: Record<string, unknown>;
  promptMetrics: PromptMetric[];
  coverageNotes: string[];
}

const PROMPT_EVIDENCE_CAPS: Record<AnalystModelTier, {
  expense: number; income: number; excluded: number; receivables: number;
  payables: number; anomalies: number; categories: number; topChanges: number;
}> = {
  routine: { expense: 4, income: 4, excluded: 4, receivables: 6, payables: 6, anomalies: 4, categories: 8, topChanges: 5 },
  intermediate: { expense: 8, income: 8, excluded: 6, receivables: 10, payables: 10, anomalies: 6, categories: 14, topChanges: 8 },
  advanced: { expense: 12, income: 10, excluded: 10, receivables: 12, payables: 12, anomalies: 10, categories: 24, topChanges: 8 },
};

/** Narrow, non-cascading relevance signals. A bare "cash" question does not imply every section. */
export function resolvePromptFocus(question: string): PromptFocus {
  const q = (question || '').toLowerCase();
  return {
    cash: /\bcash\b|\bliquidity\b|\bbalances?\b|\bposition\b/.test(q),
    expenses: /\bexpenses?\b|\bspen[dt]\b|\bcosts?\b|\boutflows?\b|\bstock\b|\bpurchases?\b|\bpayments?\b|\bpaid\b|\bpay\b/.test(q),
    income: /\bsales?\b|\bincome\b|\brevenue\b|\bturnover\b|\bcollect\w*\b|\breceiv\w*\b|\breceipt\b|\binflows?\b/.test(q),
    receivables: /\breceivables?\b|\bowe\b|\bowing\b|\bowed\b|\bcustomers?\b|\boverdue\b|\bunpaid\b|\binvoices?\b|\bcollect\w*\b/.test(q),
    payables: /\bpayables?\b|\bsuppliers?\b|\bbills?\b|\bvendors?\b|\bdue\b|\bcreditors?\b|\bowe\b|\bowing\b|\bowed\b/.test(q),
    comparison: /\bcompar\w*\b|\bvs\.?\b|\bversus\b|\btrends?\b|\bchange[sd]?\b|\bover time\b|\blast two\b|\bboth periods\b|\bgrew\b|\brose\b|\bfell\b|\bincreas\w*\b|\bdecreas\w*\b/.test(q),
    anomalies: /\banomal\w*\b|\bunusu\w*\b|\bduplicat\w*\b|\bflag\w*\b|\breview\b|\battention\b|\bwatch\b|\bvoid\w*\b|\bexclud\w*\b|\btransfer\b|\bmissing\b|\bwrong\b|\bcomplete\b|\bcorrect\b|\baccurate\b/.test(q),
    forecast: /\bforecast\b|\bproject\w*\b|\bfuture\b|\bafford\b|\brunway\b|\bnext (?:month|week)\b|\benough\b/.test(q),
  };
}

type PlainObject = Record<string, unknown>;
const asObject = (value: unknown): PlainObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as PlainObject) : {};
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

function pick(source: unknown, keys: string[]): PlainObject {
  const record = asObject(source);
  const out: PlainObject = {};
  for (const key of keys) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  return out;
}

function sliceWithNote(
  items: unknown[],
  baseOmitted: unknown,
  cap: number,
  label: string,
  notes: string[]
): { shown: unknown[]; omitted: number } {
  const total = items.length + asCount(baseOmitted);
  const shown = items.slice(0, Math.max(0, cap));
  const omitted = Math.max(0, total - shown.length);
  if (omitted > 0) {
    notes.push(`Showing ${shown.length} of ${total} ${label}; totals cover all ${total}.`);
  }
  return { shown, omitted };
}

function isPreviousOrChangeMetric(metricId: string): boolean {
  return /\.(previous|change)(:|$)/.test(metricId) || /change_percent$/.test(metricId);
}

/**
 * Derives a focused, compact model brief from the authoritative context.
 * The server-side validator keeps the full scopedContext, so prompt filtering
 * can never weaken grounding; every sampling decision is disclosed.
 */
export function buildAnalystPromptPack(input: {
  scopedContext: Record<string, unknown>;
  metricEvidence: AnalystMetricEvidence[];
  tier: AnalystModelTier;
  question: string;
}): AnalystPromptPack {
  const { scopedContext, metricEvidence, tier, question } = input;
  const focus = resolvePromptFocus(question);
  const caps = PROMPT_EVIDENCE_CAPS[tier];
  const notes: string[] = [];
  const promptContext: Record<string, unknown> = {};

  for (const key of [
    'referenceToday', 'insufficientData', 'business', 'resolvedPeriod',
    'coreCashMetrics', 'accountingGuardrails', 'dataCompleteness',
  ]) {
    if (scopedContext[key] !== undefined) promptContext[key] = scopedContext[key];
  }

  const wantExpenses = focus.expenses || tier !== 'routine';
  const wantIncome = focus.income || tier !== 'routine';
  const wantComparison = focus.comparison || tier !== 'routine';
  const wantCategories = focus.expenses || focus.income || focus.comparison || tier !== 'routine';
  const wantReceivables = focus.receivables || tier === 'advanced' || (tier === 'intermediate' && focus.cash);
  const wantPayables = focus.payables || tier === 'advanced' || (tier === 'intermediate' && focus.cash);
  const wantExcluded = focus.anomalies || tier !== 'routine';
  const wantAnomalies = focus.anomalies || tier === 'advanced';

  const expenseSection = asObject(scopedContext.expenseBreakdownAndEvidence);
  if (Object.keys(expenseSection).length > 0) {
    if (!wantExpenses) {
      notes.push('Expense transaction detail omitted from this brief; expense totals remain in coreCashMetrics.');
    } else {
      const items = asArray(expenseSection.largestExpenseTransactionsInPeriod);
      const { shown, omitted } = sliceWithNote(items, expenseSection.omittedExpenseEvidenceCount, caps.expense, 'expense records', notes);
      promptContext.expenseBreakdownAndEvidence = {
        ...pick(expenseSection, ['supplierAndInventoryPaymentsTotal', 'supplierAndInventoryPaymentCount']),
        ...(Array.isArray(expenseSection.largestSupplierPayments)
          ? { largestSupplierPayments: expenseSection.largestSupplierPayments }
          : {}),
        omittedExpenseEvidenceCount: omitted,
        largestExpenseTransactionsInPeriod: shown.map((item) =>
          pick(item, ['date', 'counterparty', 'category', 'amount', 'reference', 'description'])
        ),
      };
    }
  }

  const incomeSection = asObject(scopedContext.incomeBreakdownAndEvidence);
  if (Object.keys(incomeSection).length > 0) {
    if (!wantIncome) {
      notes.push('Income transaction detail omitted from this brief; collection totals remain in coreCashMetrics.');
    } else {
      const items = asArray(incomeSection.largestIncomeTransactionsInPeriod);
      const { shown, omitted } = sliceWithNote(items, incomeSection.omittedIncomeEvidenceCount, caps.income, 'income records', notes);
      promptContext.incomeBreakdownAndEvidence = {
        omittedIncomeEvidenceCount: omitted,
        largestIncomeTransactionsInPeriod: shown.map((item) =>
          pick(item, ['date', 'counterparty', 'category', 'amount', 'reference', 'description'])
        ),
      };
    }
  }

  const comparisonSection = asObject(scopedContext.periodOverPeriodComparison);
  if (Object.keys(comparisonSection).length > 0) {
    if (!wantComparison) {
      notes.push('Period comparison omitted from this brief; current-period totals remain in coreCashMetrics.');
    } else {
      const changes = asArray(comparisonSection.topCategoryChanges);
      const { shown, omitted } = sliceWithNote(changes, 0, caps.topChanges, 'category changes', notes);
      promptContext.periodOverPeriodComparison = {
        ...pick(comparisonSection, [
          'previousIncome', 'incomeDelta', 'incomeDeltaPct',
          'recordedInvoiceSalesPrevious', 'recordedInvoiceSalesDelta', 'recordedInvoiceSalesDeltaPct',
          'previousExpenses', 'expenseDelta', 'expenseDeltaPct',
        ]),
        omittedTopCategoryChangesCount: omitted,
        topCategoryChanges: shown.map((item) =>
          pick(item, ['category', 'type', 'previousFormatted', 'deltaFormatted', 'deltaPct'])
        ),
      };
    }
  }

  const categorySection = asObject(scopedContext.categoryTotals);
  if (Object.keys(categorySection).length > 0) {
    if (!wantCategories) {
      notes.push('Category breakdown omitted from this brief.');
    } else {
      const slimCategories = (value: unknown, label: string) => {
        const { shown, omitted } = sliceWithNote(asArray(value), 0, caps.categories, label, notes);
        return {
          shown: shown.map((item) => pick(item, ['category', 'totalFormatted', 'sharePercent'])),
          omitted,
        };
      };
      const expenses = slimCategories(categorySection.expenseCategories, 'expense categories');
      const income = slimCategories(categorySection.incomeCategories, 'income categories');
      promptContext.categoryTotals = {
        expenseCategories: expenses.shown,
        omittedExpenseCategoryCount: expenses.omitted,
        incomeCategories: income.shown,
        omittedIncomeCategoryCount: income.omitted,
      };
    }
  }

  const receivables = asArray(scopedContext.openCustomerReceivables);
  if (receivables.length > 0 || scopedContext.openCustomerReceivables !== undefined) {
    if (!wantReceivables) {
      notes.push('Receivables detail omitted from this brief; outstanding and overdue totals remain in coreCashMetrics.');
    } else {
      const { shown, omitted } = sliceWithNote(receivables, scopedContext.openCustomerReceivablesOmittedCount, caps.receivables, 'open receivables', notes);
      promptContext.openCustomerReceivables = shown.map((item) =>
        pick(item, ['customerName', 'invoiceReference', 'outstandingBalance', 'dueDate', 'dueDateStatus', 'notes'])
      );
      promptContext.openCustomerReceivablesOmittedCount = omitted;
    }
  }

  const payables = asArray(scopedContext.openSupplierPayables);
  if (payables.length > 0 || scopedContext.openSupplierPayables !== undefined) {
    if (!wantPayables) {
      notes.push('Payables detail omitted from this brief; outstanding totals remain in coreCashMetrics.');
    } else {
      const { shown, omitted } = sliceWithNote(payables, scopedContext.openSupplierPayablesOmittedCount, caps.payables, 'open payables', notes);
      promptContext.openSupplierPayables = shown.map((item) =>
        pick(item, ['supplierName', 'invoiceReference', 'category', 'outstandingBalance', 'dueDate', 'dueDateStatus', 'notes'])
      );
      promptContext.openSupplierPayablesOmittedCount = omitted;
    }
  }

  const excluded = asArray(scopedContext.excludedTransactionsInPeriod);
  if (excluded.length > 0 || scopedContext.excludedTransactionsInPeriod !== undefined) {
    if (!wantExcluded) {
      notes.push('Excluded and voided entries omitted from this brief.');
    } else {
      const { shown, omitted } = sliceWithNote(excluded, scopedContext.excludedTransactionsOmittedCount, caps.excluded, 'excluded entries', notes);
      promptContext.excludedTransactionsInPeriod = shown.map((item) =>
        pick(item, ['date', 'counterparty', 'amount', 'reference', 'exclusionReason', 'inResolvedPeriod'])
      );
      promptContext.excludedTransactionsOmittedCount = omitted;
    }
  }

  const anomalies = asArray(scopedContext.anomaliesRequiringReview);
  if (anomalies.length > 0 || scopedContext.anomaliesRequiringReview !== undefined) {
    if (!wantAnomalies) {
      notes.push('Anomaly review list omitted from this brief.');
    } else {
      const { shown, omitted } = sliceWithNote(anomalies, scopedContext.anomaliesOmittedCount, caps.anomalies, 'flagged anomalies', notes);
      promptContext.anomaliesRequiringReview = shown.map((item) =>
        pick(item, ['kind', 'title', 'detail', 'reviewNote'])
      );
      promptContext.anomaliesOmittedCount = omitted;
    }
  }

  if (scopedContext.illustrativeCashProjection !== undefined) {
    promptContext.illustrativeCashProjection = scopedContext.illustrativeCashProjection;
  }

  const visibleMetrics = tier === 'routine'
    ? metricEvidence.filter((metric) => !isPreviousOrChangeMetric(metric.metricId))
    : metricEvidence;
  if (visibleMetrics.length < metricEvidence.length) {
    notes.push('Previous-period and change metrics omitted from this routine brief; comparison figures are available when the user asks to compare periods.');
  }
  const promptMetrics: PromptMetric[] = visibleMetrics.map((metric) => ({
    metricId: metric.metricId,
    label: metric.label,
    value: metric.value,
    unit: metric.unit,
    kind: metric.kind,
    periodStartDate: metric.periodStartDate,
    periodEndDate: metric.periodEndDate,
    ...(metric.denominatorMetricId ? { denominatorMetricId: metric.denominatorMetricId } : {}),
    ...(metric.deltaMetricId ? { deltaMetricId: metric.deltaMetricId } : {}),
    ...(metric.shareOfMetricId ? { shareOfMetricId: metric.shareOfMetricId } : {}),
  }));

  if (notes.length > 0) {
    promptContext.coverageNotes = [...notes];
  }

  return { promptContext, promptMetrics, coverageNotes: notes };
}

export function measurePromptPackBytes(pack: AnalystPromptPack): number {
  return Buffer.byteLength(JSON.stringify(pack.promptContext), 'utf8')
    + Buffer.byteLength(JSON.stringify(pack.promptMetrics), 'utf8');
}

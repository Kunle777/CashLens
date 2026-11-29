import type { AnalystEvidenceItem, AnalystFigureItem, AnalystGroundingReasonCode, AnalystStructuredAnswer } from '../types/finance.ts';

export interface AnalystMetricEvidence {
  metricId: string;
  label: string;
  value: string;
  unit: 'NGN' | 'percent';
  /** Period totals accumulate over the date window; snapshots are point-in-time balances. */
  kind: 'period_total' | 'snapshot';
  currencyCode: string;
  periodLabel: string;
  periodStartDate: string;
  periodEndDate: string;
  denominatorMetricId?: string;
  deltaMetricId?: string;
  /** For share-of-total percentages: the whole metric this value is a fraction of (no delta link). */
  shareOfMetricId?: string;
}

type ObjectValue = Record<string, unknown>;
const asObject = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
const asText = (value: unknown): string => typeof value === 'string' ? value : '';
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const money = (value: unknown): string => {
  const text = asText(value);
  return !text || /^unavailable\b/i.test(text) ? '' : text;
};

/** Structured, period-scoped facts the model may cite. Values come only from the deterministic context. */
export function buildAnalystMetricEvidence(contextValue: Record<string, unknown>): AnalystMetricEvidence[] {
  const context = asObject(contextValue);
  const period = asObject(context.resolvedPeriod);
  const core = asObject(context.coreCashMetrics);
  const comparison = asObject(context.periodOverPeriodComparison);
  const start = asText(period.startDate);
  const end = asText(period.endDate);
  const label = asText(period.label);
  const business = asObject(context.business);
  const currencyCode = asText(business.currency) || 'NGN';
  const prevStart = asText(period.comparisonStartDate);
  const prevEnd = asText(period.comparisonEndDate);
  const prevLabel = asText(period.comparisonPeriodLabel);
  const referenceDate = asText(context.referenceToday) || end;
  const items: AnalystMetricEvidence[] = [];
  const current = { label, start, end };
  const previous = { label: prevLabel, start: prevStart, end: prevEnd };
  const snapshot = { label: `As of ${referenceDate}`, start: referenceDate, end: referenceDate };

  const add = (metricId: string, title: string, value: unknown, unit: 'NGN' | 'percent', range: {
    label: string; start: string; end: string;
  }, denominatorMetricId?: string, deltaMetricId?: string, shareOfMetricId?: string) => {
    const formatted = unit === 'percent' && typeof value === 'number' && Number.isFinite(value)
      ? `${value}%`
      : money(value);
    if (!formatted || !range.start || !range.end) return;
    items.push({
      // Snapshot metrics always share the single as-of reference-date range object.
      metricId, label: title, value: formatted, unit, kind: range === snapshot ? 'snapshot' : 'period_total', currencyCode,
      periodLabel: range.label, periodStartDate: range.start, periodEndDate: range.end,
      ...(denominatorMetricId ? { denominatorMetricId } : {}),
      ...(deltaMetricId ? { deltaMetricId } : {}),
      ...(shareOfMetricId ? { shareOfMetricId } : {}),
    });
  };
  add('cash_collections.current', 'Cash collected', core.totalIncomeReceivedInPeriod, 'NGN', current);
  add('invoice_sales.current', 'Sales recorded through invoices', core.recordedInvoiceSalesInPeriod, 'NGN', current);
  add('expenses_paid.current', 'Expenses paid', core.totalExpensesPaidInPeriod, 'NGN', current);
  add('opening_cash.current', 'Opening cash', core.openingCashAtPeriodStart, 'NGN', current);
  add('closing_cash.current', 'Closing cash', core.closingCashAtPeriodEnd, 'NGN', current);
  add('cash_movement.current', 'Net cash movement', core.netCashMovementInPeriod, 'NGN', current);
  const signedMovement = money(core.netCashMovementInPeriod);
  if (signedMovement.startsWith('-')) {
    add('cash_movement.shortfall', 'Cash outflow exceeded collections by', signedMovement.slice(1), 'NGN', current);
  }
  add('receivables.total', 'Outstanding customer invoices', core.outstandingReceivablesTotal, 'NGN', snapshot);
  add('receivables.overdue', 'Overdue customer invoices', core.overdueReceivablesTotal, 'NGN', snapshot);
  add('payables.total', 'Unpaid supplier bills', core.outstandingPayablesTotal, 'NGN', snapshot);
  add('payables.due_30_days', 'Recorded bills due within 30 days', core.upcomingPayablesWithin30Days, 'NGN', snapshot);

  add('cash_collections.previous', 'Cash collected', comparison.previousIncome, 'NGN', previous);
  add('cash_collections.change', 'Change in cash collected', comparison.incomeDelta, 'NGN', current);
  add('cash_collections.change_percent', 'Change in cash collected', comparison.incomeDeltaPct, 'percent', current, 'cash_collections.previous', 'cash_collections.change');
  add('invoice_sales.previous', 'Invoice sales', comparison.recordedInvoiceSalesPrevious, 'NGN', previous);
  add('invoice_sales.change', 'Change in invoice sales', comparison.recordedInvoiceSalesDelta, 'NGN', current);
  add('invoice_sales.change_percent', 'Change in invoice sales', comparison.recordedInvoiceSalesDeltaPct, 'percent', current, 'invoice_sales.previous', 'invoice_sales.change');
  add('expenses_paid.previous', 'Expenses paid', comparison.previousExpenses, 'NGN', previous);
  add('expenses_paid.change', 'Change in expenses paid', comparison.expenseDelta, 'NGN', current);
  add('expenses_paid.change_percent', 'Change in expenses paid', comparison.expenseDeltaPct, 'percent', current, 'expenses_paid.previous', 'expenses_paid.change');

  const categories = asObject(context.categoryTotals);
  for (const itemValue of Array.isArray(categories.expenseCategories) ? categories.expenseCategories : []) {
    const item = asObject(itemValue);
    const category = asText(item.category);
    if (!category) continue;
    add(`expense_category.current:${category}`, category, item.totalFormatted, 'NGN', current);
    if (typeof item.sharePercent === 'number' && Number.isFinite(item.sharePercent)) {
      add(`expense_share.current:${category}`, `${category} share of expenses paid`, item.sharePercent, 'percent', current, 'expenses_paid.current', undefined, 'expenses_paid.current');
    }
  }
  for (const itemValue of Array.isArray(comparison.topCategoryChanges) ? comparison.topCategoryChanges : []) {
    const item = asObject(itemValue);
    const category = asText(item.category);
    if (!category || item.type !== 'expense') continue;
    add(`expense_category.previous:${category}`, `${category} spending`, item.previousFormatted, 'NGN', previous);
    add(`expense_category.change:${category}`, `Change in ${category} spending`, item.deltaFormatted, 'NGN', current);
  }
  return items;
}

function parseNumeric(value: string, unit: 'NGN' | 'percent'): number | null {
  const normalized = unit === 'percent'
    ? value.replace(/%/g, '').replace(/,/g, '').trim()
    : value.replace(/NGN|₦|[$]/gi, '').replace(/,/g, '').trim();
  const parsed = Number(normalized.replace(/^\+/, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Applies an explicit negative sign to a parsed money magnitude. A leading
 * hyphen/minus (ASCII or U+2212) or balanced parentheses negate; unbalanced
 * marks are ignored so malformed text can never manufacture a negative.
 */
function applyMoneySign(raw: string, magnitude: number): number {
  const text = raw.trim();
  if (/^[-\u2212]/.test(text)) return -Math.abs(magnitude);
  if (/^\(.*\)$/.test(text)) return -Math.abs(magnitude);
  return magnitude;
}

function currencyClaimMatchesContext(claim: string, currencyCode: string): boolean {
  const hasDollar = /\$/.test(claim);
  const hasNaira = /₦|â‚¦/.test(claim);
  const hasCode = /\b(NGN|USD|GBP|EUR)\b/i.exec(claim)?.[1]?.toUpperCase();
  if (hasDollar && currencyCode !== 'USD') return false;
  if (hasNaira && currencyCode !== 'NGN') return false;
  if (hasCode && hasCode !== currencyCode) return false;
  return true;
}

function sameValue(claim: string, evidence: AnalystMetricEvidence): boolean {
  const actual = parseNumeric(claim, evidence.unit);
  const expected = parseNumeric(evidence.value, evidence.unit);
  return actual !== null && expected !== null && Math.abs(actual - expected) < 0.005;
}

const ILLUSTRATIVE_MARKERS: RegExp[] = [
  /\bhypothetic\w*\b/i,
  /\billustrat\w*\b/i,
  /\bassum(?:e|es|ed|ing|ption)\b/i,
  /\bsuppos\w*\b/i,
  /\bfor example\b/i,
  /\bfor instance\b/i,
  /\be\.g\./i,
  /\bscenario\b/i,
  /\bproject(?:ed|ion)\b/i,
  /\bwhat[-\s]?if\b/i,
  /\bimagine\b/i,
  /\bif\b/i,
];

const RECOMMENDATION_MARKERS: RegExp[] = [
  /\bsuggest\w*\b/i,
  /\brecommend\w*\b/i,
  /\bconsider\w*\b/i,
  /\billustrat\w*\b/i,
  /\bfor example\b/i,
  /\bfor instance\b/i,
  /\be\.g\./i,
  /\bcondition(?:al)?\b/i,
  /\bif\b/i,
  /\bcould\b/i,
  /\btry\b/i,
  /\baim(?:ing|s)?\b/i,
  /\btarget(?:ing|s|ed)?\b/i,
  /\bset aside\b/i,
  /\bput aside\b/i,
  /\ballocat\w+\b/i,
  /\bbudget\w*\b/i,
  /\bsav(?:e|ing|ings)\b/i,
  /\bplan to\b/i,
  /\bwork toward?s?\b/i,
];

const EXCLUSION_MARKERS: RegExp[] = [
  /\bexclud\w*\b/i,
  /\bomit\w*\b/i,
  /\bomission\b/i,
  /\bvoid\w*\b/i,
  /\binternal transfer\b/i,
  /\bnot included\b/i,
  /\bnot counted\b/i,
  /\boutside (?:the )?totals\b/i,
  /\bseparate from\b/i,
  /\bnot part of\b/i,
];

const REVIEW_MARKERS: RegExp[] = [
  /\banomal\w*\b/i,
  /\bunusu\w*\b/i,
  /\bduplicat\w*\b/i,
  /\bflag\w*\b/i,
  /\breview\b/i,
  /\battention\b/i,
  /\bwatch\b/i,
  /\bsuspicious\b/i,
  /\bdata quality\b/i,
  /\bpossible error\b/i,
];

function containsMarker(sentence: string, markers: RegExp[]): boolean {
  return markers.some((pattern) => pattern.test(sentence));
}

function sentenceSpanAround(value: string, offset: number): { start: number; end: number } {
  const sentenceStart = Math.max(value.lastIndexOf('.', offset), value.lastIndexOf('!', offset), value.lastIndexOf('?', offset), value.lastIndexOf('\n', offset)) + 1;
  const sentenceEndCandidates = ['.', '!', '?', '\n'].map((mark) => value.indexOf(mark, offset)).filter((index) => index >= 0);
  return { start: sentenceStart, end: sentenceEndCandidates.length ? Math.min(...sentenceEndCandidates) : value.length };
}

function sentenceAround(value: string, offset: number): string {
  const span = sentenceSpanAround(value, offset);
  return value.slice(span.start, span.end);
}

const MONEY_PRESENCE_PATTERN = /(?:\bNGN\b|₦|\$)\s*[+-]?\d[\d,]*(?:\.\d+)?\s*[kmb]?|\b[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b[+-]?\d+(?:\.\d+)?\s*[kmb]\b/i;
const PERCENTAGE_PRESENCE_PATTERN = /\b[+-]?\d+(?:\.\d+)?%/;

/**
 * Truncates analyst prose to at most maxLength characters without splitting a
 * sentence — and therefore without splitting a monetary claim — in half. Cuts
 * at the last sentence boundary within the limit; when no sentence boundary
 * fits, falls back to the last whitespace so digits are never split
 * mid-number; only cuts mid-token when a single token exceeds the limit. The
 * result never exceeds maxLength, preserving existing size limits.
 */
export function truncateAnalystProseToSentence(value: string | undefined, maxLength: number): string {
  const text = (value || '').trim();
  if (text.length <= maxLength) return text;
  const window = text.slice(0, maxLength);
  let boundary = -1;
  for (let index = 0; index < window.length; index += 1) {
    const char = window[index];
    if (char === '\n') {
      boundary = index;
      continue;
    }
    if (char !== '.' && char !== '!' && char !== '?') continue;
    const next = text[index + 1];
    // A terminator only ends a sentence when followed by whitespace or the end
    // of the text, so decimals (77.8%) never split.
    if (next === undefined || /\s/.test(next)) boundary = index;
  }
  if (boundary > 0) return window.slice(0, boundary + 1).trimEnd();
  const trimmedWindow = window.trimEnd();
  const lastWhitespace = Math.max(trimmedWindow.lastIndexOf(' '), trimmedWindow.lastIndexOf('\n'), trimmedWindow.lastIndexOf('\t'));
  if (lastWhitespace > 0) return trimmedWindow.slice(0, lastWhitespace);
  return trimmedWindow;
}

function extractSentenceMoneyAmounts(sentence: string): Array<{ raw: string; amount: number }> {
  const found: Array<{ raw: string; amount: number }> = [];
  const patterns = [
    /(?:[(\u2212-])?\s*(?:\bNGN\b|\u20a6|\$)\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*([kmb])?\s*\)?/gi,
    /\(?\b([+\-\u2212]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)\b\)?/g,
    /\b([+-]?\d+(?:\.\d+)?)\s*([kmb])\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of sentence.matchAll(pattern)) {
      const magnitude = Number(match[1].replace(/,/g, '')) * (
        match[2]?.toLowerCase() === 'k' ? 1_000 : match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2]?.toLowerCase() === 'b' ? 1_000_000_000 : 1
      );
      const amount = applyMoneySign(match[0], magnitude);
      if (Number.isFinite(amount)) found.push({ raw: match[0], amount });
    }
  }
  return found;
}

function buildExcludedAmountEvidence(contextValue: Record<string, unknown>): number[] {
  const items = asObject(contextValue).excludedTransactionsInPeriod;
  if (!Array.isArray(items)) return [];
  const amounts: number[] = [];
  for (const item of items) {
    const parsed = parseNumeric(asText(asObject(item).amount), 'NGN');
    if (parsed !== null) amounts.push(parsed);
  }
  return amounts;
}

function buildAnomalyAmountEvidence(contextValue: Record<string, unknown>): number[] {
  const section = asObject(contextValue).anomaliesRequiringReview;
  if (section === undefined) return [];
  return extractSentenceMoneyAmounts(JSON.stringify(section)).map((entry) => entry.amount);
}

function sentenceAllowsExcludedAmount(sentence: string, amount: number, excludedAmounts: number[]): boolean {
  if (!containsMarker(sentence, EXCLUSION_MARKERS)) return false;
  return excludedAmounts.some((allowed) => Math.abs(allowed - amount) < 0.005);
}

function sentenceAllowsAnomalyAmount(sentence: string, amount: number, anomalyAmounts: number[]): boolean {
  if (!containsMarker(sentence, REVIEW_MARKERS)) return false;
  return anomalyAmounts.some((allowed) => Math.abs(allowed - amount) < 0.005);
}

/**
 * Validates a segregated advisory field (recommendations or illustrative
 * assumptions). Numbers are allowed only in sentences that explicitly label
 * them as suggested/illustrative/conditional, use the business currency, and
 * any unknown date is likewise labelled. Verified-field rules still apply
 * everywhere else, so labelled advice can never satisfy ledger verification.
 */
function validateLabeledNumbersField(
  field: string,
  markers: RegExp[],
  currencyCode: string,
  contextText: string
): { ok: true } | { ok: false; start: number; end: number } {
  if (!field) return { ok: true };
  const sentences = field.split(/(?<=[.!?\n])\s+/);
  let cursor = 0;
  for (const sentence of sentences) {
    const start = field.indexOf(sentence, cursor);
    cursor = start + sentence.length;
    const failed = { ok: false as const, start, end: start + sentence.length };
    const hasMoney = MONEY_PRESENCE_PATTERN.test(sentence);
    const hasPercentage = PERCENTAGE_PRESENCE_PATTERN.test(sentence);
    const dateMatches = sentence.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
    const unknownDates = dateMatches.filter((date) => !contextText.includes(date));
    if (!hasMoney && !hasPercentage && unknownDates.length === 0) continue;
    if (hasMoney) {
      for (const entry of extractSentenceMoneyAmounts(sentence)) {
        if (!currencyClaimMatchesContext(entry.raw, currencyCode)) return failed;
      }
    }
    if (!containsMarker(sentence, markers)) return failed;
  }
  return { ok: true };
}

const CLAIM_METRIC_PATTERNS: Array<{ ids: string[]; pattern: RegExp }> = [
  { ids: ['invoice_sales.current', 'invoice_sales.previous', 'invoice_sales.change', 'invoice_sales.change_percent'], pattern: /\b(?:invoice sales|sales recorded through invoices|recorded invoice sales|sales recorded|sales)\b/i },
  { ids: ['cash_collections.current', 'cash_collections.previous', 'cash_collections.change', 'cash_collections.change_percent'], pattern: /\b(?:cash collected|cash collections?|money received|collected in cash|cash receipts?|collected|received)\b/i },
  { ids: ['expenses_paid.current', 'expenses_paid.previous', 'expenses_paid.change', 'expenses_paid.change_percent'], pattern: /\b(?:expenses? paid|paid expenses|cash expenses|recorded spending|money spent|expenses?|spent|spending)\b/i },
  { ids: ['opening_cash.current'], pattern: /\bopening cash\b/i },
  { ids: ['closing_cash.current'], pattern: /\b(?:closing cash|cash position|cash balance|money left|cash left)\b/i },
  { ids: ['cash_movement.current'], pattern: /\b(?:net cash movement|cash movement|cash went out|cash outflow)\b/i },
  { ids: ['cash_movement.shortfall'], pattern: /\b(?:more cash (?:went|goes) out than (?:came|comes) in|cash shortfall|outflow exceeded collections)\b/i },
  { ids: ['receivables.total', 'receivables.overdue'], pattern: /\b(?:receivables?|customers? (?:still )?owe|unpaid customer invoices?)\b/i },
  { ids: ['payables.total', 'payables.due_30_days'], pattern: /\b(?:payables?|unpaid supplier bills?|bills? (?:due|still to pay))\b/i },
];

function claimIdsNearOffset(value: string, offset: number, evidence: AnalystMetricEvidence[]): string[] {
  const sentenceStart = Math.max(value.lastIndexOf('.', offset), value.lastIndexOf('!', offset), value.lastIndexOf('?', offset), value.lastIndexOf('\n', offset)) + 1;
  const sentenceEndCandidates = ['.', '!', '?', '\n'].map((mark) => value.indexOf(mark, offset)).filter((index) => index >= 0);
  const sentence = value.slice(sentenceStart, sentenceEndCandidates.length ? Math.min(...sentenceEndCandidates) : value.length);
  const positions: Array<{ id: string; distance: number }> = [];
  for (const entry of CLAIM_METRIC_PATTERNS) {
    const flags = entry.pattern.flags.includes('g') ? entry.pattern.flags : `${entry.pattern.flags}g`;
    for (const match of sentence.matchAll(new RegExp(entry.pattern.source, flags))) {
      const start = sentenceStart + (match.index ?? 0);
      const end = start + match[0].length;
      positions.push(...entry.ids.map((id) => ({ id, distance: offset < start ? start - offset : offset > end ? offset - end : 0 })));
    }
  }
  for (const item of evidence) {
    const isShare = item.metricId.startsWith('expense_share.');
    if ((!item.metricId.startsWith('expense_category.') && !isShare) || !item.label) continue;
    // Share labels describe the whole ("... share of expenses paid"); match prose on the category name from the metricId suffix.
    const matchText = isShare && item.metricId.includes(':') ? item.metricId.slice(item.metricId.indexOf(':') + 1) : item.label;
    const label = matchText.toLocaleLowerCase();
    const lowerSentence = sentence.toLocaleLowerCase();
    let foundAt = lowerSentence.indexOf(label);
    while (foundAt >= 0) {
      const start = sentenceStart + foundAt;
      const end = start + label.length;
      positions.push({ id: item.metricId, distance: offset < start ? start - offset : offset > end ? offset - end : 0 });
      foundAt = lowerSentence.indexOf(label, foundAt + label.length);
    }
  }
  if (!positions.length) return [];
  const nearest = Math.min(...positions.map((item) => item.distance));
  return [...new Set(positions.filter((item) => item.distance === nearest).map((item) => item.id))];
}

const ORDINARY_WORD_MONTHS = new Set(['May', 'March']);

function hasWrongMonthOnlyLabel(answerText: string, startDate: string, endDate: string): { matched: boolean; start: number; end: number } {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const fullMonth = startYear === endYear && startMonth === endMonth && startDay === 1 &&
    endDay === new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  if (fullMonth) return { matched: false, start: 0, end: 0 };
  for (const month of months) {
    const expression = new RegExp(`\\b${month}(?:\\s+\\d{4})?\\b`, 'gi');
    for (const match of answerText.matchAll(expression)) {
      const token = (match[0].split(/\s+/)[0] ?? '').trim();
      if (ORDINARY_WORD_MONTHS.has(month) && token === token.toLowerCase()) continue;
      const start = Math.max(0, (match.index ?? 0) - 4);
      const end = Math.min(answerText.length, (match.index ?? 0) + match[0].length + 5);
      const nearby = answerText.slice(start, end);
      if (/\b\d{1,2}\b/.test(nearby)) continue;
      const sentence = sentenceAround(answerText, match.index ?? 0);
      if (!MONEY_PRESENCE_PATTERN.test(sentence) && !PERCENTAGE_PRESENCE_PATTERN.test(sentence)) continue;
      return { matched: true, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length };
    }
  }
  return { matched: false, start: 0, end: 0 };
}

function unsupportedCausalClaim(answerText: string, evidence: AnalystMetricEvidence[]): { matched: boolean; start: number; end: number } {
  const causal = /\b(?:because|due to|caus(?:e|es|ed|ing)(?: by)?|driven by|as a result of|resulted from|contributed to)\b/gi;
  for (const match of answerText.matchAll(causal)) {
    const tail = answerText.slice((match.index ?? 0) + match[0].length).split(/[.!?\n]/, 1)[0] || '';
    const arithmeticCause = /\bexpenses? paid\b.{0,60}\b(?:exceed(?:s|ed)?|more than)\b.{0,40}\bcash collected\b/i.test(tail);
    if (arithmeticCause) {
      const paid = evidence.find((item) => item.metricId === 'expenses_paid.current');
      const collected = evidence.find((item) => item.metricId === 'cash_collections.current');
      if (paid && collected && (parseNumeric(paid.value, 'NGN') ?? 0) > (parseNumeric(collected.value, 'NGN') ?? 0)) continue;
    }
    const categoryContribution = /\bcontributed to\b/i.test(match[0] + tail) &&
      evidence.some((item) => item.metricId.startsWith('expense_category.current:') &&
        item.label && tail.toLowerCase().includes(item.label.toLowerCase()));
    if (!categoryContribution) return { matched: true, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length };
  }
  return { matched: false, start: 0, end: 0 };
}

export type AnalystGroundingFailureField =
  | 'directAnswer'
  | 'explanation'
  | 'missingInfoOrAssumptions'
  | 'practicalNextConsideration'
  | 'illustrativeAssumptions';

/**
 * Locates the exact claim that failed validation using field names and
 * character offsets only. Privacy-safe: carries no claim text, amounts,
 * counterparties, or other financial PII.
 */
export interface AnalystGroundingFailureLocation {
  field?: AnalystGroundingFailureField;
  startOffset?: number;
  endOffset?: number;
  figureIndex?: number;
}

export interface AnalystGroundingVerdict {
  grounded: boolean;
  /** Names the failed check when grounded is false; null when grounded. Privacy-safe: no claim text or PII. */
  reasonCode: AnalystGroundingReasonCode | null;
  /** Locates the offending claim for safe sentence-level filtering; null when grounded. */
  location: AnalystGroundingFailureLocation | null;
}

/** Boolean wrapper preserved for existing callers; prefer validateAnalystResponseGrounding for diagnostics. */
export function isAnalystResponseGrounded(
  answer: AnalystStructuredAnswer,
  context: Record<string, unknown>
): boolean {
  return validateAnalystResponseGrounding(answer, context).grounded;
}

/** Strictly checks model-cited values against metric identity, amount, unit, and exact period. */
export function validateAnalystResponseGrounding(
  answer: AnalystStructuredAnswer,
  context: Record<string, unknown>
): AnalystGroundingVerdict {
  const fail = (reasonCode: AnalystGroundingReasonCode, location: AnalystGroundingFailureLocation | null = null): AnalystGroundingVerdict => ({ grounded: false, reasonCode, location });
  const evidence = buildAnalystMetricEvidence(context);
  const period = asObject(context.resolvedPeriod);
  const start = asText(period.startDate);
  const end = asText(period.endDate);
  const previousStart = asText(period.comparisonStartDate);
  const previousEnd = asText(period.comparisonEndDate);
  const contextText = JSON.stringify(context);
  const currencyCode = asText(asObject(context.business).currency) || 'NGN';
  const selectedIds = new Set<string>();

  for (const [figureIndex, figure] of answer.relevantFigures.entries()) {
    const metricId = figure.metricId || '';
    const source = evidence.find((item) => item.metricId === metricId);
    if (!source) return fail('relevant_figure_unknown_metric', { figureIndex });
    if (!sameValue(figure.value, source) ||
      figure.periodStartDate !== source.periodStartDate || figure.periodEndDate !== source.periodEndDate) return fail('relevant_figure_value_mismatch', { figureIndex });
    if (source.denominatorMetricId && !evidence.some((item) => item.metricId === source.denominatorMetricId)) return fail('relevant_figure_denominator_missing', { figureIndex });
    if (source.deltaMetricId && !evidence.some((item) => item.metricId === source.deltaMetricId)) return fail('relevant_figure_delta_missing', { figureIndex });
    if (source.shareOfMetricId && !evidence.some((item) => item.metricId === source.shareOfMetricId)) return fail('relevant_figure_denominator_missing', { figureIndex });
    selectedIds.add(metricId);
  }

  const illustrativeText = answer.illustrativeAssumptions || '';
  const verifiedEntries = [
    ['directAnswer', answer.directAnswer],
    ['explanation', answer.explanation],
    ['missingInfoOrAssumptions', answer.missingInfoOrAssumptions],
  ] as const;
  const verifiedFields = verifiedEntries.map(([, text]) => text);
  const verifiedText = verifiedFields.join(' ');
  const monthOffence = hasWrongMonthOnlyLabel(verifiedText, start, end);
  if (monthOffence.matched) return fail('unsupported_month_label', fieldLocationForJoinedOffset(verifiedEntries, monthOffence.start, monthOffence.end));
  const causalOffence = unsupportedCausalClaim(verifiedText, evidence);
  if (causalOffence.matched) return fail('unsupported_causal_claim', fieldLocationForJoinedOffset(verifiedEntries, causalOffence.start, causalOffence.end));
  const unsupportedDate = [...verifiedText.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].find((match) => !contextText.includes(match[0]));
  if (unsupportedDate) return fail('unsupported_date', fieldLocationForJoinedOffset(verifiedEntries, unsupportedDate.index ?? 0, (unsupportedDate.index ?? 0) + unsupportedDate[0].length));

  const excludedAmounts = buildExcludedAmountEvidence(context);
  const anomalyAmounts = buildAnomalyAmountEvidence(context);

  const moneyPatterns = [
    /(?:[(\u2212-])?\s*(?:\bNGN\b|\u20a6|\$)\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*([kmb])?\s*\)?/gi,
    /\(?\b([+\-\u2212]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)\b\)?/g,
    /\b([+-]?\d+(?:\.\d+)?)\s*([kmb])\b/gi,
  ];
  for (const [fieldName, field] of verifiedEntries) {
    for (const pattern of moneyPatterns) {
      for (const match of field.matchAll(pattern)) {
        const index = match.index ?? 0;
        const magnitude = Number(match[1].replace(/,/g, '')) * (
          match[2]?.toLowerCase() === 'k' ? 1_000 : match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2]?.toLowerCase() === 'b' ? 1_000_000_000 : 1
        );
        const amount = applyMoneySign(match[0], magnitude);
        if (!currencyClaimMatchesContext(match[0], currencyCode)) return fail('currency_mismatch', { field: fieldName, startOffset: index, endOffset: index + match[0].length });
        const ids = claimIdsNearOffset(field, index, evidence);
        const metricMatch = ids.some((id) => {
          const source = evidence.find((item) => item.metricId === id);
          return source?.unit === 'NGN' && selectedIds.has(id) && Math.abs((parseNumeric(source.value, 'NGN') ?? NaN) - amount) < 0.005;
        });
        if (metricMatch) continue;
        const sentence = sentenceAround(field, index);
        if (sentenceAllowsExcludedAmount(sentence, amount, excludedAmounts)) continue;
        if (sentenceAllowsAnomalyAmount(sentence, amount, anomalyAmounts)) continue;
        if (ids.length === 0) return fail('money_missing_attribution', { field: fieldName, startOffset: index, endOffset: index + match[0].length });
        const attributedValueMatches = ids.some((id) => {
          const source = evidence.find((item) => item.metricId === id);
          return source?.unit === 'NGN' && Math.abs((parseNumeric(source.value, 'NGN') ?? NaN) - amount) < 0.005;
        });
        if (!attributedValueMatches) return fail('money_value_mismatch', { field: fieldName, startOffset: index, endOffset: index + match[0].length });
        return fail('money_missing_citation', { field: fieldName, startOffset: index, endOffset: index + match[0].length });
      }
    }
  }

  const percentagePattern = /\b([+-]?\d+(?:\.\d+)?)%/g;
  for (const [fieldName, field] of verifiedEntries) {
    for (const match of field.matchAll(percentagePattern)) {
      const index = match.index ?? 0;
      const percentage = Number(match[1]);
      if (!claimIdsNearOffset(field, index, evidence).some((id) => {
        const source = evidence.find((item) => item.metricId === id && item.unit === 'percent');
        return Boolean(source && selectedIds.has(id) && sameValue(match[0], source) && source.denominatorMetricId && (source.deltaMetricId || source.shareOfMetricId));
      })) return fail('ungrounded_percentage', { field: fieldName, startOffset: index, endOffset: index + match[0].length });
      if (!Number.isFinite(percentage)) return fail('nonfinite_percentage', { field: fieldName, startOffset: index, endOffset: index + match[0].length });
    }
  }

  const text = answer.directAnswer.toLowerCase();
  const invoiceTrend = /\b(?:invoice sales|sales recorded through invoices|recorded sales)\b.{0,45}\b(?:increased|rose|grew|went up|decreased|fell|dropped)\b/i.exec(text);
  if (invoiceTrend) {
    const trendLocation: AnalystGroundingFailureLocation = { field: 'directAnswer', startOffset: invoiceTrend.index, endOffset: invoiceTrend.index + invoiceTrend[0].length };
    const current = evidence.find((item) => item.metricId === 'invoice_sales.current');
    const previous = evidence.find((item) => item.metricId === 'invoice_sales.previous');
    if (!current || !previous) return fail('unsupported_trend_invoice_sales', trendLocation);
    const delta = (parseNumeric(current.value, 'NGN') ?? 0) - (parseNumeric(previous.value, 'NGN') ?? 0);
    if (/\b(?:increased|rose|grew|went up)\b/i.test(text) && delta <= 0) return fail('unsupported_trend_invoice_sales', trendLocation);
    if (/\b(?:decreased|fell|dropped)\b/i.test(text) && delta >= 0) return fail('unsupported_trend_invoice_sales', trendLocation);
  }
  const expensesTrend = /\b(?:expenses? paid|paid expenses)\b.{0,45}\b(?:increased|rose|grew|went up|decreased|fell|dropped)\b/i.exec(text);
  if (expensesTrend) {
    const trendLocation: AnalystGroundingFailureLocation = { field: 'directAnswer', startOffset: expensesTrend.index, endOffset: expensesTrend.index + expensesTrend[0].length };
    const current = evidence.find((item) => item.metricId === 'expenses_paid.current');
    const previous = evidence.find((item) => item.metricId === 'expenses_paid.previous');
    if (!current || !previous) return fail('unsupported_trend_expenses', trendLocation);
    const delta = (parseNumeric(current.value, 'NGN') ?? 0) - (parseNumeric(previous.value, 'NGN') ?? 0);
    if (/\b(?:increased|rose|grew|went up)\b/i.test(text) && delta <= 0) return fail('unsupported_trend_expenses', trendLocation);
    if (/\b(?:decreased|fell|dropped)\b/i.test(text) && delta >= 0) return fail('unsupported_trend_expenses', trendLocation);
  }
  const collectionsTrend = /\b(?:cash collected|cash collections?|money received)\b.{0,45}\b(?:increased|rose|grew|went up|decreased|fell|dropped)\b/i.exec(text);
  if (collectionsTrend) {
    const trendLocation: AnalystGroundingFailureLocation = { field: 'directAnswer', startOffset: collectionsTrend.index, endOffset: collectionsTrend.index + collectionsTrend[0].length };
    const current = evidence.find((item) => item.metricId === 'cash_collections.current');
    const previous = evidence.find((item) => item.metricId === 'cash_collections.previous');
    if (!current || !previous) return fail('unsupported_trend_collections', trendLocation);
    const delta = (parseNumeric(current.value, 'NGN') ?? 0) - (parseNumeric(previous.value, 'NGN') ?? 0);
    if (/\b(?:increased|rose|grew|went up)\b/i.test(text) && delta <= 0) return fail('unsupported_trend_collections', trendLocation);
    if (/\b(?:decreased|fell|dropped)\b/i.test(text) && delta >= 0) return fail('unsupported_trend_collections', trendLocation);
  }
  const cashPositionTrend = /\bcash position\b.{0,45}\b(?:reducing|falling|declining|going down|decreased|fell|dropped)\b/i.exec(text);
  if (cashPositionTrend) {
    const movement = evidence.find((item) => item.metricId === 'cash_movement.current');
    if (!movement || (parseNumeric(movement.value, 'NGN') ?? 0) >= 0) return fail('unsupported_trend_cash_position', { field: 'directAnswer', startOffset: cashPositionTrend.index, endOffset: cashPositionTrend.index + cashPositionTrend[0].length });
  }
  const snapshotTrend = /\b(?:receivables?|customers? (?:still )?owe|unpaid customer invoices?|payables?|unpaid supplier bills?|supplier obligations?)\b.{0,45}\b(?:increased|rose|grew|went up|decreased|fell(?!\s+due\b)|dropped)\b/i.exec(text);
  if (snapshotTrend) return fail('unsupported_trend_snapshot', { field: 'directAnswer', startOffset: snapshotTrend.index, endOffset: snapshotTrend.index + snapshotTrend[0].length });
  const exceedClaim = /\bexpenses? paid\b.{0,60}\b(?:exceed(?:s|ed)?|more than)\b.{0,40}\bcash collected\b/i.exec(text);
  if (exceedClaim) {
    const paid = evidence.find((item) => item.metricId === 'expenses_paid.current');
    const collected = evidence.find((item) => item.metricId === 'cash_collections.current');
    if (!paid || !collected || (parseNumeric(paid.value, 'NGN') ?? 0) <= (parseNumeric(collected.value, 'NGN') ?? 0)) return fail('unsupported_expenses_exceed_collections', { field: 'directAnswer', startOffset: exceedClaim.index, endOffset: exceedClaim.index + exceedClaim[0].length });
  }
  const advisoryEntries = [...verifiedEntries, ['practicalNextConsideration', answer.practicalNextConsideration], ['illustrativeAssumptions', illustrativeText]] as const;
  const advisoryText = [verifiedText, answer.practicalNextConsideration, illustrativeText].join(' ');
  const advisoryOffence = /customers? (?:delayed|stopped|increased|reduced|failed to pay)|suppliers? (?:raised|increased|reduced) prices|prices? (?:rose|increased|fell) because/i.exec(advisoryText);
  if (advisoryOffence) return fail('unsupported_advisory_causal', fieldLocationForJoinedOffset(advisoryEntries, advisoryOffence.index, advisoryOffence.index + advisoryOffence[0].length));

  const recommendationCheck = validateLabeledNumbersField(answer.practicalNextConsideration, RECOMMENDATION_MARKERS, currencyCode, contextText);
  if (!recommendationCheck.ok) return fail('unmarked_recommendation_figure', { field: 'practicalNextConsideration', startOffset: recommendationCheck.start, endOffset: recommendationCheck.end });
  const illustrativeCheck = validateLabeledNumbersField(illustrativeText, ILLUSTRATIVE_MARKERS, currencyCode, contextText);
  if (!illustrativeCheck.ok) return fail('unmarked_illustrative_figure', { field: 'illustrativeAssumptions', startOffset: illustrativeCheck.start, endOffset: illustrativeCheck.end });
  return { grounded: true, reasonCode: null, location: null };
}

/**
 * Maps an offset inside space-joined field text back to the owning field and
 * field-local offsets. Defensive fallback targets the end of the last field;
 * even a wrong location cannot produce invalid output because the filter
 * revalidates after every removal.
 */
function fieldLocationForJoinedOffset(
  entries: ReadonlyArray<readonly [AnalystGroundingFailureField, string]>,
  joinedStart: number,
  joinedEnd: number
): AnalystGroundingFailureLocation {
  let cursor = 0;
  for (const [field, text] of entries) {
    const fieldEnd = cursor + text.length;
    if (joinedStart >= cursor && joinedStart < fieldEnd) {
      return { field, startOffset: joinedStart - cursor, endOffset: Math.min(joinedEnd, fieldEnd) - cursor };
    }
    cursor = fieldEnd + 1;
  }
  const [lastField, lastText] = entries[entries.length - 1];
  return { field: lastField, startOffset: lastText.length, endOffset: lastText.length };
}

/** Removes the sentence containing the given span, swallowing its terminator and surrounding whitespace. */
function removeSentenceAtOffsets(field: string, startOffset: number, endOffset: number): string {
  const { start } = sentenceSpanAround(field, startOffset);
  const { end: spanEnd } = sentenceSpanAround(field, endOffset);
  let end = spanEnd;
  if (end < field.length && '.!?\n'.includes(field[end])) end += 1;
  while (end < field.length && /\s/.test(field[end])) end += 1;
  return (field.slice(0, start) + ' ' + field.slice(end)).replace(/\s+/g, ' ').trim();
}

function removeFieldSentence(
  answer: AnalystStructuredAnswer,
  field: AnalystGroundingFailureField,
  startOffset: number,
  endOffset: number
): AnalystStructuredAnswer | null {
  switch (field) {
    case 'directAnswer':
      return { ...answer, directAnswer: removeSentenceAtOffsets(answer.directAnswer, startOffset, endOffset) };
    case 'explanation':
      return { ...answer, explanation: removeSentenceAtOffsets(answer.explanation, startOffset, endOffset) };
    case 'missingInfoOrAssumptions':
      return { ...answer, missingInfoOrAssumptions: removeSentenceAtOffsets(answer.missingInfoOrAssumptions, startOffset, endOffset) };
    case 'practicalNextConsideration':
      return { ...answer, practicalNextConsideration: removeSentenceAtOffsets(answer.practicalNextConsideration, startOffset, endOffset) };
    case 'illustrativeAssumptions':
      return { ...answer, illustrativeAssumptions: removeSentenceAtOffsets(answer.illustrativeAssumptions || '', startOffset, endOffset) };
    default:
      return null;
  }
}

export interface AnalystGroundingFilterResult {
  /** Surviving answer, or null when nothing safely retainable remains (serve deterministic). */
  answer: AnalystStructuredAnswer | null;
  removedClaims: number;
  removedReasonCodes: AnalystGroundingReasonCode[];
  /** Null when an answer survived, else the terminal code to report. */
  reasonCode: AnalystGroundingReasonCode | null;
}

/**
 * Claim-level grounding filter. Drops exactly the sentence or figure the
 * validator rejected and revalidates the remainder with the unchanged strict
 * rules, so one unsupported clause no longer destroys an otherwise valid
 * answer. Removal-only: nothing is rewritten, invented, or relaxed, and every
 * surviving claim passed validation. Returns null when the direct answer is
 * emptied, no safe location exists, or the remainder still fails.
 */
export function filterUngroundedAnalystClaims(
  answer: AnalystStructuredAnswer,
  context: Record<string, unknown>
): AnalystGroundingFilterResult {
  let current: AnalystStructuredAnswer = { ...answer, relevantFigures: [...answer.relevantFigures] };
  const removedReasonCodes: AnalystGroundingReasonCode[] = [];
  let lastReasonCode: AnalystGroundingReasonCode | null = null;
  for (let iteration = 0; iteration < 25; iteration += 1) {
    const verdict = validateAnalystResponseGrounding(current, context);
    if (verdict.grounded) {
      return { answer: current, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: null };
    }
    lastReasonCode = verdict.reasonCode;
    const location = verdict.location;
    if (!verdict.reasonCode || !location) {
      return { answer: null, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: lastReasonCode };
    }
    removedReasonCodes.push(verdict.reasonCode);
    if (location.figureIndex !== undefined) {
      if (location.figureIndex < 0 || location.figureIndex >= current.relevantFigures.length) {
        return { answer: null, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: lastReasonCode };
      }
      current = { ...current, relevantFigures: current.relevantFigures.filter((_, index) => index !== location.figureIndex) };
    } else if (location.field !== undefined && location.startOffset !== undefined && location.endOffset !== undefined) {
      const next = removeFieldSentence(current, location.field, location.startOffset, location.endOffset);
      if (next === null) {
        return { answer: null, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: lastReasonCode };
      }
      current = next;
    } else {
      return { answer: null, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: lastReasonCode };
    }
    if (!current.directAnswer.trim()) {
      return { answer: null, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: lastReasonCode };
    }
  }
  return { answer: null, removedClaims: removedReasonCodes.length, removedReasonCodes, reasonCode: lastReasonCode };
}

interface EvidencePoolRecord {
  reference: string;
  counterparty: string;
  amounts: number[];
  dates: string[];
}

function normalizeEvidenceName(value: string): string {
  return (value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function buildEvidencePool(context: Record<string, unknown>): EvidencePoolRecord[] {
  const pool: EvidencePoolRecord[] = [];
  const pushTx = (item: unknown) => {
    const record = asObject(item);
    const amount = parseNumeric(asText(record.amount), 'NGN');
    pool.push({
      reference: asText(record.reference),
      counterparty: asText(record.counterparty),
      amounts: amount === null ? [] : [amount],
      dates: asText(record.date) ? [asText(record.date)] : [],
    });
  };
  const txSections = asObject(context.expenseBreakdownAndEvidence).largestExpenseTransactionsInPeriod;
  for (const item of asArray(txSections)) pushTx(item);
  const incomeSections = asObject(context.incomeBreakdownAndEvidence).largestIncomeTransactionsInPeriod;
  for (const item of asArray(incomeSections)) pushTx(item);
  for (const item of asArray(asObject(context).excludedTransactionsInPeriod)) pushTx(item);
  const pushInvoice = (item: unknown, nameKey: string) => {
    const record = asObject(item);
    const amounts: number[] = [];
    for (const key of ['invoiceAmount', 'amountPaid', 'outstandingBalance']) {
      const parsed = parseNumeric(asText(record[key]), 'NGN');
      if (parsed !== null) amounts.push(parsed);
    }
    const dates = [asText(record.dueDate), asText(record.issueDate)].filter((date) => date.length > 0);
    pool.push({
      reference: asText(record.invoiceReference),
      counterparty: asText(record[nameKey]),
      amounts,
      dates,
    });
  };
  for (const item of asArray(asObject(context).openCustomerReceivables)) pushInvoice(item, 'customerName');
  for (const item of asArray(asObject(context).openSupplierPayables)) pushInvoice(item, 'supplierName');
  return pool;
}

function evidenceItemMatchesPool(
  item: AnalystEvidenceItem,
  pool: EvidencePoolRecord[],
  currencyCode: string
): boolean {
  const citedRef = (item.referenceOrNote || '').trim();
  const citedParty = normalizeEvidenceName(item.counterparty || '');
  const citedAmount = parseNumeric(item.amount || '', 'NGN');
  const citedDate = (item.date || '').trim();
  if (!citedParty || citedAmount === null) return false;
  if (!currencyClaimMatchesContext(item.amount || '', currencyCode)) return false;
  return pool.some((record) => {
    if (normalizeEvidenceName(record.counterparty) !== citedParty) return false;
    if (!record.amounts.some((value) => Math.abs(value - citedAmount) < 0.005)) return false;
    if (citedRef) {
      if (!record.reference || record.reference.trim().toLowerCase() !== citedRef.toLowerCase()) return false;
    } else if (!citedDate || !record.dates.includes(citedDate)) {
      return false;
    }
    if (citedDate && !record.dates.includes(citedDate)) return false;
    return true;
  });
}

/**
 * Keeps only citations verifiable against authorized context records. Every
 * compared field must belong to the SAME record: a cited reference must equal
 * that record's reference with agreeing counterparty and amount, while a
 * reference-less citation additionally requires an agreeing date. Amount alone
 * never verifies, and unverifiable items are dropped so they can never render
 * as verified evidence.
 */
export function normalizeGroundedAnalystEvidence(
  items: AnalystEvidenceItem[],
  context: Record<string, unknown>
): AnalystEvidenceItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const pool = buildEvidencePool(context);
  if (pool.length === 0) return [];
  const currencyCode = asText(asObject(context.business).currency) || 'NGN';
  return items.filter((item) => item && evidenceItemMatchesPool(item, pool, currencyCode));
}

/** Replaces model-supplied labels and values with the exact deterministic facts it cited. */
export function normalizeGroundedAnalystFigures(
  figures: AnalystFigureItem[],
  context: Record<string, unknown>
): AnalystFigureItem[] {
  const evidence = buildAnalystMetricEvidence(context);
  return figures.flatMap((figure) => {
    const source = evidence.find((item) => item.metricId === figure.metricId);
    return source ? [{
      metricId: source.metricId,
      label: source.label,
      value: source.value,
      basis: `${source.periodLabel} (${source.periodStartDate} to ${source.periodEndDate})${source.denominatorMetricId ? `; percentage denominator: ${source.denominatorMetricId}` : ''}`,
      periodStartDate: source.periodStartDate,
      periodEndDate: source.periodEndDate,
    }] : [];
  });
}

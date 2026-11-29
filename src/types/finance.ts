export type BusinessType =
  | 'wholesale_distribution'
  | 'retail_store'
  | 'professional_services'
  | 'hospitality_food'
  | 'logistics_transport'
  | 'agro_manufacturing';

export type CurrencyCode = 'NGN' | 'USD' | 'GBP' | 'EUR';

export type ReportingPeriod = '30d' | 'this_month' | 'last_month' | '90d' | 'ytd' | 'all';

export type TransactionType = 'income' | 'expense';

export type TransactionStatus = 'valid' | 'settled' | 'voided' | 'deleted' | 'pending';

export type InvoiceStatus = 'open' | 'partial' | 'paid' | 'overdue' | 'voided';

export type PaymentMethod =
  | 'Bank Transfer'
  | 'POS Terminal'
  | 'Cash'
  | 'Cheque'
  | 'Credit Invoice';

export type TransactionSource = 'demo' | 'manual' | 'csv_import' | 'excel_import';

export type NavSection =
  | 'overview'
  | 'transactions'
  | 'analyst'
  | 'cashflow'
  | 'scenarios'
  | 'reports'
  | 'settings';

export type ScenarioType =
  | 'stock_purchase'
  | 'large_expense'
  | 'delayed_receivable'
  | 'opex_change';

export interface Business {
  id: string;
  name: string;
  businessType: BusinessType;
  currency: CurrencyCode;
  openingCashBalance: number;
  reportingPeriod: ReportingPeriod;
  ownedAccounts: string[];
  lowCashThreshold: number;
  paymentTermsDays: number;
  fiscalYearStartMonth: number;
  isDemo: boolean;
}

// Alias preserved for settings forms
export type BusinessSettings = Business;

export interface Transaction {
  id: string;
  businessId: string;
  date: string; // YYYY-MM-DD
  description: string;
  amount: number; // Major currency units (parsed to integer minor units in engine)
  type: TransactionType;
  category: string;
  paymentMethod: PaymentMethod;
  account: string;
  reference: string;
  counterparty: string;
  status: TransactionStatus;
  source: TransactionSource;
  notes: string;
  isInternalTransfer?: boolean;
  linkedInvoiceId?: string | null;
  importBatchId?: string;
  importFileName?: string;
  importFileHash?: string;
  originalReference?: string;
  reconciledTransactionId?: string | null;
}

export type TransactionRecord = Transaction;

export interface ImportedFileRecord {
  businessId?: string;
  fileHash: string;
  fileName: string;
  source: 'csv_import' | 'excel_import';
  batchId: string;
  importedAt: string;
  totalRowsParsed: number;
  savedCount: number;
}

export interface ImportSummaryResult {
  batchId: string;
  fileName: string;
  fileHash: string;
  source: 'csv_import' | 'excel_import';
  totalRowsParsed: number;
  savedCount: number;
  skippedDuplicateCount: number;
  excludedInvalidOrUncheckedCount: number;
  totalIncomeSaved: number;
  totalExpenseSaved: number;
  importedAt: string;
}

export interface ReconciliationRecord {
  id: string;
  businessId: string;
  importedTxId: string;
  matchedTxId: string | null;
  status: 'confirmed' | 'rejected';
  voidedDuplicateTxId?: string | null;
  confirmedAt: string;
  note?: string;
}

export interface ReconciliationSuggestion {
  importedTx: Transaction;
  candidateTx: Transaction;
  confidence: 'high' | 'medium';
  score: number;
  reasons: string[];
  dayDiff: number;
}

export interface Receivable {
  id: string;
  businessId: string;
  customerName: string;
  invoiceReference: string;
  amount: number;
  amountPaid: number;
  dueDate: string; // YYYY-MM-DD
  issueDate?: string;
  status: InvoiceStatus;
  notes?: string;
}

export interface Payable {
  id: string;
  businessId: string;
  supplierName: string;
  invoiceReference: string;
  amount: number;
  amountPaid: number;
  dueDate: string; // YYYY-MM-DD
  issueDate?: string;
  category?: string;
  status: InvoiceStatus;
  notes?: string;
}

export interface PeriodBounds {
  period: ReportingPeriod;
  label: string;
  startDate: string;
  endDate: string;
}

export interface PreviousPeriodBounds {
  label: string;
  startDate: string;
  endDate: string;
}

export interface MetricDerivation {
  key:
    | 'recordedCashPosition'
    | 'totalIncome'
    | 'totalExpenses'
    | 'netCashMovement'
    | 'outstandingReceivables'
    | 'outstandingPayables';
  label: string;
  formattedValue: string;
  amountMinor: number;
  formula: string;
  explanation: string;
  includedCount: number;
  excludedCount: number;
  accountingNote: string;
}

export interface PeriodComparison {
  currentPeriod: PeriodBounds;
  previousPeriod: PreviousPeriodBounds;
  currentIncomeMinor: number;
  previousIncomeMinor: number;
  incomeDeltaMinor: number;
  incomeDeltaPct: number | null;
  currentExpenseMinor: number;
  previousExpenseMinor: number;
  expenseDeltaMinor: number;
  expenseDeltaPct: number | null;
  currentNetMovementMinor: number;
  previousNetMovementMinor: number;
  netMovementDeltaMinor: number;
  categoryChanges: Array<{
    category: string;
    type: TransactionType;
    currentMinor: number;
    previousMinor: number;
    deltaMinor: number;
    deltaPct: number | null;
  }>;
}

export interface FinancialMetrics {
  periodLabel: string;
  startDate: string;
  endDate: string;
  openingCashBalance: number;
  openingCashBalanceMinor: number;
  periodOpeningCashBalance: number;
  periodOpeningCashBalanceMinor: number;
  totalMoneyReceived: number;
  totalMoneyReceivedMinor: number;
  totalMoneySpent: number;
  totalMoneySpentMinor: number;
  netCashMovement: number;
  netCashMovementMinor: number;
  recordedCashPosition: number;
  recordedCashPositionMinor: number;
  outstandingReceivables: number;
  outstandingReceivablesMinor: number;
  overdueReceivables: number;
  overdueReceivablesMinor: number;
  outstandingPayables: number;
  outstandingPayablesMinor: number;
  overduePayables: number;
  overduePayablesMinor: number;
  settledInflowCount: number;
  settledOutflowCount: number;
  pendingReceivableCount: number;
  pendingPayableCount: number;
  excludedTransactionCount: number;
  derivations: Record<MetricDerivation['key'], MetricDerivation>;
}

export interface IncompleteDataIssue {
  id: string;
  recordType: 'transaction' | 'receivable' | 'payable' | 'business';
  recordId: string;
  field: string;
  reason: string;
}

export interface DataCompletenessReport {
  isComplete: boolean;
  issueCount: number;
  issues: IncompleteDataIssue[];
  summary: string;
}

export type AnomalyKind = 'possible_duplicate' | 'unusually_large' | 'unexplained_change';

export interface TransactionAnomaly {
  id: string;
  kind: AnomalyKind;
  severity: 'review' | 'attention';
  title: string;
  detail: string;
  transactionIds: string[];
  amountMinor: number;
  disclaimer: string;
}

export interface CategorySummary {
  category: string;
  type: TransactionType;
  total: number;
  totalMinor: number;
  count: number;
  sharePercent: number;
}

export interface MonthlyCashSummary {
  monthKey: string; // YYYY-MM
  monthLabel: string;
  received: number;
  spent: number;
  netMovement: number;
  closingCash: number;
}

export interface CashTimelinePoint {
  date: string;
  label: string;
  received: number;
  spent: number;
  cashBalance: number;
}

export interface FinancialAlert {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  actionLabel: string;
  targetSection: NavSection;
}

export interface ForecastAssumptions {
  horizonDays: 30 | 60 | 90;
  receivableCollectionRate: number; // % 0-100
  monthlyRevenueGrowthPct: number; // % -50 to 100
  monthlyExpenseVariancePct: number; // % -50 to 100
}

export interface CashProjectionPoint {
  weekLabel: string;
  date: string;
  projectedBalance: number;
  expectedInflows: number;
  expectedOutflows: number;
  scenarioBalance?: number;
}

export interface ScenarioConfig {
  id: string;
  businessId?: string;
  name: string;
  scenarioType: ScenarioType;
  amount: number;
  delayDays: number;
  percentChange: number;
  notes: string;
}

export interface WeeklyInsightPayload {
  headline: string;
  summary: string;
  cashMovementNote: string;
  keyDrivers: string[];
  recommendedActions: string[];
  watchItems: string[];
}

export interface AnalystFigureItem {
  metricId?: string;
  label: string;
  value: string;
  basis: string;
  periodStartDate?: string;
  periodEndDate?: string;
}

export interface AnalystEvidenceItem {
  date: string;
  counterparty: string;
  amount: string;
  referenceOrNote: string;
}

export interface AnalystStructuredAnswer {
  directAnswer: string;
  relevantFigures: AnalystFigureItem[];
  explanation: string;
  evidenceTransactions: AnalystEvidenceItem[];
  missingInfoOrAssumptions: string;
  practicalNextConsideration: string;
    /** Hypothetical or illustrative assumptions, segregated from verified ledger claims. */
  illustrativeAssumptions?: string;
}

/**
 * Stable, privacy-safe reason codes identifying which grounding rule rejected
 * a model response. Codes name the failed check only; they never carry claim
 * text, amounts, counterparties, or other financial PII.
 */
export type AnalystGroundingReasonCode =
  | 'relevant_figure_unknown_metric'
  | 'relevant_figure_value_mismatch'
  | 'relevant_figure_denominator_missing'
  | 'relevant_figure_delta_missing'
  | 'unsupported_month_label'
  | 'unsupported_causal_claim'
  | 'unsupported_date'
  | 'currency_mismatch'
  | 'money_missing_attribution'
  | 'money_value_mismatch'
  | 'money_missing_citation'
  | 'ungrounded_percentage'
  | 'nonfinite_percentage'
  | 'unsupported_trend_invoice_sales'
  | 'unsupported_trend_expenses'
  | 'unsupported_trend_collections'
  | 'unsupported_trend_cash_position'
  | 'unsupported_trend_snapshot'
  | 'unsupported_expenses_exceed_collections'
  | 'unsupported_advisory_causal'
  | 'unmarked_recommendation_figure'
  | 'unmarked_illustrative_figure';

export interface AnalystResponseMetadata {
  resolvedPeriodLabel: string;
  startDate: string;
  endDate: string;
  comparisonLabel: string;
  questionFocus: string[];
  dataSource: 'server_demo_repository' | 'firestore_scoped' | 'validated_workspace_snapshot';
  recordsEvaluated: number;
}

export interface AnalystMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  structured?: AnalystStructuredAnswer;
  meta?: AnalystResponseMetadata;
  analysisSource?: 'ai' | 'deterministic' | 'acknowledgement' | 'clarification';
  timestamp: string;
}

export type ConversationalRecordKind = 'transaction' | 'receivable' | 'payable' | 'estimate';

export interface ConversationalEntryDraft {
  recordKind: ConversationalRecordKind;
  type: TransactionType;
  date: string;
  dueDate: string;
  amount: number | null;
  counterparty: string;
  category: string;
  description: string;
  paymentMethod: PaymentMethod;
  account: string;
  reference: string;
  notes: string;
  linkedInvoiceId: string | null;
  isAmbiguous: boolean;
  missingFields: string[];
  clarificationQuestion: string;
  classificationReason: string;
}

export interface MatchingOpenInvoice {
  id: string;
  kind: 'receivable' | 'payable';
  counterparty: string;
  invoiceReference: string;
  outstandingAmount: number;
  dueDate: string;
}

export interface EntryValidationResult {
  isValid: boolean;
  canSave: boolean;
  errors: string[];
  fieldErrors: Partial<
    Record<'recordKind' | 'date' | 'dueDate' | 'amount' | 'counterparty' | 'category' | 'description', string>
  >;
  normalizedAmount: number | null;
  normalizedAmountMinor: number | null;
}

export interface ConversationalExtractionResponse {
  draft: ConversationalEntryDraft;
  validation: EntryValidationResult;
  matchingOpenInvoices: MatchingOpenInvoice[];
}

export const BLUEPRINT_LIMITS = {
  MAX_BUSINESS_NAME: 140,
  MAX_CATEGORY: 80,
  MAX_COUNTERPARTY: 140,
  MAX_REFERENCE: 64,
  MAX_DESCRIPTION: 300,
  MAX_NOTES: 300,
  MAX_ACCOUNT: 80,
  MAX_SCENARIO_NAME: 120,
  MAX_SCENARIO_NOTES: 300,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  DATE_PATTERN: /^\d{4}-\d{2}-\d{2}$/,
} as const;

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEMO_BUSINESS_ID,
  DEMO_BUSINESS_SETTINGS,
  DEMO_PAYABLES,
  DEMO_RECEIVABLES,
  DEMO_TRANSACTIONS,
  isDemoBusinessId,
  isLocalPreviewBusinessId,
} from '../data/demoBusiness.ts';
import {
  DEFAULT_REFERENCE_TODAY,
  addDaysISO,
  addMinor,
  assessDataCompleteness,
  buildCashFlowProjection,
  buildCategoryBreakdown,
  calculateFinancialMetrics,
  calculatePeriodComparison,
  classifyTransactions,
  detectTransactionAnomalies,
  diffDaysISO,
  formatDisplayDate,
  formatMinorCurrency,
  getPeriodBounds,
  getPreviousEquivalentBounds,
  getReferenceDate,
  isValidIsoDate,
  minorToMajor,
  parseToMinorUnits,
  pctChange,
  subMinor,
  toMinorUnitsSafe,
} from '../engine/index.ts';
import {
  BLUEPRINT_LIMITS,
  type AnalystResponseMetadata,
  type Business,
  type BusinessType,
  type CurrencyCode,
  type Payable,
  type Receivable,
  type ReportingPeriod,
  type Transaction,
  type TransactionType,
} from '../types/finance.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseClientConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
  apiKey?: string;
}

export class BusinessAccessError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'BusinessAccessError';
    this.status = status;
    this.code = code;
  }
}

export interface VerifiedFirebaseToken {
  uid: string;
  emailVerified: boolean;
}

function loadFirebaseConfig(): FirebaseClientConfig {
  let fileConfig: FirebaseClientConfig = {};
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, '../../firebase-applet-config.json'),
    path.resolve(__dirname, '../firebase-applet-config.json'),
    path.resolve(__dirname, 'firebase-applet-config.json'),
  ];

  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseClientConfig;
        break;
      }
    } catch {
      // Try next candidate path
    }
  }

  return {
    projectId: process.env.FIREBASE_PROJECT_ID?.trim() || fileConfig.projectId,
    firestoreDatabaseId:
      process.env.FIREBASE_FIRESTORE_DATABASE_ID?.trim() || fileConfig.firestoreDatabaseId,
    apiKey: process.env.FIREBASE_API_KEY?.trim() || fileConfig.apiKey,
  };
}

function decodeJwtPayloadUnsafe(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Firebase Auth ID token against the configured project's Identity Toolkit endpoint
 * and validates JWT claims (aud, iss, exp, sub) without logging sensitive token or PII fields.
 */
export async function verifyFirebaseBearerToken(
  bearerToken: string,
  options?: {
    config?: FirebaseClientConfig;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
  }
): Promise<VerifiedFirebaseToken> {
  const config = options?.config ?? loadFirebaseConfig();
  const fetchFn = options?.fetchFn ?? fetch;
  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);

  const claims = decodeJwtPayloadUnsafe(bearerToken);
  if (!claims) {
    throw new BusinessAccessError(401, 'INVALID_AUTH_TOKEN', 'Invalid authentication token.');
  }

  const uid = typeof claims.sub === 'string'
    ? claims.sub
    : typeof claims.user_id === 'string'
      ? claims.user_id
      : '';
  if (!uid || !BLUEPRINT_LIMITS.ID_PATTERN.test(uid)) {
    throw new BusinessAccessError(401, 'INVALID_AUTH_TOKEN', 'Invalid authentication subject.');
  }

  const exp = typeof claims.exp === 'number' ? claims.exp : 0;
  if (exp <= nowSec - 30) {
    throw new BusinessAccessError(
      401,
      'AUTH_TOKEN_EXPIRED',
      'Your session has expired. Please sign in again.'
    );
  }

  if (config.projectId) {
    if (claims.aud !== config.projectId) {
      throw new BusinessAccessError(
        401,
        'INVALID_AUTH_TOKEN',
        'Authentication token does not match this project.'
      );
    }
    const expectedIss = `https://securetoken.google.com/${config.projectId}`;
    if (claims.iss !== expectedIss) {
      throw new BusinessAccessError(
        401,
        'INVALID_AUTH_TOKEN',
        'Authentication token issuer is not valid for this project.'
      );
    }
  }

  if (!config.apiKey) {
    throw new BusinessAccessError(
      503,
      'FIREBASE_CONFIG_MISSING',
      'Firebase authentication configuration is unavailable on the server.'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(3500, options?.timeoutMs ?? 3500)));
  try {
    const res = await fetchFn(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(config.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: bearerToken }),
        signal: controller.signal,
      }
    );

    if (!res.ok) {
      throw new BusinessAccessError(
        401,
        'INVALID_AUTH_TOKEN',
        'Could not verify your sign-in session. Please sign in again.'
      );
    }

    const body = (await res.json()) as {
      users?: Array<{ localId?: string; emailVerified?: boolean; disabled?: boolean }>;
    };
    const matchedUser = body.users?.[0];
    if (!matchedUser || matchedUser.localId !== uid) {
      throw new BusinessAccessError(
        401,
        'INVALID_AUTH_TOKEN',
        'Authenticated user could not be verified.'
      );
    }
    if (matchedUser.disabled) {
      throw new BusinessAccessError(403, 'ACCOUNT_DISABLED', 'This user account is disabled.');
    }

    return {
      uid,
      emailVerified: Boolean(matchedUser.emailVerified ?? claims.email_verified),
    };
  } catch (err) {
    if (err instanceof BusinessAccessError) throw err;
    throw new BusinessAccessError(
      503,
      'AUTH_VERIFICATION_UNAVAILABLE',
      'Unable to verify authentication session right now.'
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface WorkspaceSnapshotInput {
  business?: Partial<Business>;
  transactions?: Array<Partial<Transaction>>;
  receivables?: Array<Partial<Receivable>>;
  payables?: Array<Partial<Payable>>;
}

export interface ScopedBusinessLedger {
  business: Business;
  transactions: Transaction[];
  receivables: Receivable[];
  payables: Payable[];
  dataSource: AnalystResponseMetadata['dataSource'];
}

export interface ResolvedPeriodWindow {
  label: string;
  startDate: string;
  endDate: string;
  previousLabel: string;
  previousStartDate: string;
  previousEndDate: string;
  inferredFromQuestion: boolean;
  standardPeriod: ReportingPeriod | null;
}

export interface QuestionFocusFlags {
  cashFlowAndDrivers: boolean;
  expenses: boolean;
  incomeAndSales: boolean;
  receivables: boolean;
  payables: boolean;
  anomaliesAndAttention: boolean;
  forecast: boolean;
}

export interface ScopedAiContextResult {
  scopedContext: Record<string, unknown>;
  meta: AnalystResponseMetadata;
  insufficientData: boolean;
}

const VALID_BUSINESS_TYPES = new Set<BusinessType>([
  'wholesale_distribution',
  'retail_store',
  'professional_services',
  'hospitality_food',
  'logistics_transport',
  'agro_manufacturing',
]);

const VALID_CURRENCIES = new Set<CurrencyCode>(['NGN', 'USD', 'GBP', 'EUR']);
const VALID_PERIODS = new Set<ReportingPeriod>([
  '30d',
  'this_month',
  'last_month',
  '90d',
  'ytd',
  'all',
]);

function sanitizeBusiness(raw: Partial<Business> | undefined, fallbackId: string): Business {
  const safeId =
    typeof raw?.id === 'string' && BLUEPRINT_LIMITS.ID_PATTERN.test(raw.id)
      ? raw.id.slice(0, 120)
      : fallbackId;
  const businessType: BusinessType =
    raw?.businessType && VALID_BUSINESS_TYPES.has(raw.businessType)
      ? raw.businessType
      : 'wholesale_distribution';
  const currency: CurrencyCode =
    raw?.currency && VALID_CURRENCIES.has(raw.currency) ? raw.currency : 'NGN';
  const reportingPeriod: ReportingPeriod =
    raw?.reportingPeriod && VALID_PERIODS.has(raw.reportingPeriod) ? raw.reportingPeriod : '30d';

  return {
    id: safeId,
    name: String(raw?.name || 'SME Workspace').trim().slice(0, BLUEPRINT_LIMITS.MAX_BUSINESS_NAME),
    businessType,
    currency,
    openingCashBalance: Math.max(0, Number(raw?.openingCashBalance) || 0),
    reportingPeriod,
    ownedAccounts: Array.isArray(raw?.ownedAccounts)
      ? raw.ownedAccounts
          .map((a) => String(a).trim().slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT))
          .filter(Boolean)
          .slice(0, 20)
      : ['Main Bank Account'],
    lowCashThreshold: Math.max(0, Number(raw?.lowCashThreshold) || 0),
    paymentTermsDays: Math.max(0, Math.min(365, Math.round(Number(raw?.paymentTermsDays) || 14))),
    fiscalYearStartMonth: Math.max(
      1,
      Math.min(12, Math.round(Number(raw?.fiscalYearStartMonth) || 1))
    ),
    isDemo: Boolean(raw?.isDemo),
  };
}

export const DEFAULT_FIRESTORE_PAGE_SIZE = 300;
export const MAX_FIRESTORE_COLLECTION_PAGES = 25;
export const MAX_CLIENT_SNAPSHOT_RECORDS = 10000;

function sanitizeTransactions(
  rawList: Array<Partial<Transaction>> | undefined,
  businessId: string,
  maxItems = MAX_CLIENT_SNAPSHOT_RECORDS
): Transaction[] {
  if (!Array.isArray(rawList)) return [];
  if (rawList.length > maxItems) {
    throw new BusinessAccessError(
      400,
      'LEDGER_SIZE_LIMIT_EXCEEDED',
      `Transaction snapshot exceeds the maximum supported limit (${maxItems} records).`
    );
  }
  return rawList.map((t, idx) => ({
    id: String(t?.id || `tx-${idx}`).slice(0, 120),
    businessId,
    date: String(t?.date || '').slice(0, 32),
    description: String(t?.description || '').slice(0, BLUEPRINT_LIMITS.MAX_DESCRIPTION),
    amount: Number(t?.amount ?? 0),
    type: t?.type === 'income' ? 'income' : 'expense',
    category: String(t?.category || '').slice(0, BLUEPRINT_LIMITS.MAX_CATEGORY),
    paymentMethod: t?.paymentMethod || 'Bank Transfer',
    account: String(t?.account || 'Main Bank Account').slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT),
    reference: String(t?.reference || '').slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
    counterparty: String(t?.counterparty || '').slice(0, BLUEPRINT_LIMITS.MAX_COUNTERPARTY),
    status:
      t?.status === 'voided' ||
      t?.status === 'deleted' ||
      t?.status === 'pending' ||
      t?.status === 'settled'
        ? t.status
        : 'valid',
    source:
      t?.source === 'demo' || t?.source === 'csv_import' || t?.source === 'excel_import'
        ? t.source
        : 'manual',
    notes: String(t?.notes || '').slice(0, BLUEPRINT_LIMITS.MAX_NOTES),
    isInternalTransfer: Boolean(t?.isInternalTransfer),
    linkedInvoiceId: t?.linkedInvoiceId ? String(t.linkedInvoiceId).slice(0, 120) : null,
  }));
}

function sanitizeReceivables(
  rawList: Array<Partial<Receivable>> | undefined,
  businessId: string,
  maxItems = MAX_CLIENT_SNAPSHOT_RECORDS
): Receivable[] {
  if (!Array.isArray(rawList)) return [];
  if (rawList.length > maxItems) {
    throw new BusinessAccessError(
      400,
      'LEDGER_SIZE_LIMIT_EXCEEDED',
      `Receivables snapshot exceeds the maximum supported limit (${maxItems} records).`
    );
  }
  return rawList.map((r, idx) => ({
    id: String(r?.id || `rec-${idx}`).slice(0, 120),
    businessId,
    customerName: String(r?.customerName || 'Unknown Customer').slice(
      0,
      BLUEPRINT_LIMITS.MAX_COUNTERPARTY
    ),
    invoiceReference: String(r?.invoiceReference || '').slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
    amount: Number(r?.amount ?? 0),
    amountPaid: Number(r?.amountPaid ?? 0),
    dueDate: String(r?.dueDate || '').slice(0, 32),
    issueDate: String(r?.issueDate || '').slice(0, 32),
    status:
      r?.status === 'paid' ||
      r?.status === 'partial' ||
      r?.status === 'overdue' ||
      r?.status === 'voided'
        ? r.status
        : 'open',
    notes: r?.notes ? String(r.notes).slice(0, BLUEPRINT_LIMITS.MAX_NOTES) : undefined,
  }));
}

function sanitizePayables(
  rawList: Array<Partial<Payable>> | undefined,
  businessId: string,
  maxItems = MAX_CLIENT_SNAPSHOT_RECORDS
): Payable[] {
  if (!Array.isArray(rawList)) return [];
  if (rawList.length > maxItems) {
    throw new BusinessAccessError(
      400,
      'LEDGER_SIZE_LIMIT_EXCEEDED',
      `Payables snapshot exceeds the maximum supported limit (${maxItems} records).`
    );
  }
  return rawList.map((p, idx) => ({
    id: String(p?.id || `pay-${idx}`).slice(0, 120),
    businessId,
    supplierName: String(p?.supplierName || 'Unknown Supplier').slice(
      0,
      BLUEPRINT_LIMITS.MAX_COUNTERPARTY
    ),
    invoiceReference: String(p?.invoiceReference || '').slice(0, BLUEPRINT_LIMITS.MAX_REFERENCE),
    amount: Number(p?.amount ?? 0),
    amountPaid: Number(p?.amountPaid ?? 0),
    dueDate: String(p?.dueDate || '').slice(0, 32),
    category: p?.category ? String(p.category).slice(0, BLUEPRINT_LIMITS.MAX_CATEGORY) : undefined,
    status:
      p?.status === 'paid' ||
      p?.status === 'partial' ||
      p?.status === 'overdue' ||
      p?.status === 'voided'
        ? p.status
        : 'open',
    notes: p?.notes ? String(p.notes).slice(0, BLUEPRINT_LIMITS.MAX_NOTES) : undefined,
  }));
}

// Decode a single Firestore REST field value into a JS primitive/array
type FirestoreValue = {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  nullValue?: null;
  arrayValue?: { values?: FirestoreValue[] };
};

function decodeFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val) return undefined;
  if (val.stringValue !== undefined) return val.stringValue;
  if (val.doubleValue !== undefined) return val.doubleValue;
  if (val.integerValue !== undefined) return Number(val.integerValue);
  if (val.booleanValue !== undefined) return val.booleanValue;
  if (val.nullValue !== undefined) return null;
  if (val.arrayValue) {
    return (val.arrayValue.values || []).map((v) => decodeFirestoreValue(v));
  }
  return undefined;
}

function decodeFirestoreFields(fields: Record<string, FirestoreValue> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

export interface FetchFirestoreRestOptions {
  pageSize?: number;
  maxPages?: number;
  timeoutMs?: number;
}

async function fetchAllFirestoreCollectionPages(params: {
  baseUrl: string;
  collectionName: 'transactions' | 'receivables' | 'payables';
  businessId: string;
  verifiedUid: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  fetchFn: typeof fetch;
  pageSize: number;
  maxPages: number;
}): Promise<Record<string, unknown>[]> {
  const {
    baseUrl,
    collectionName,
    businessId,
    verifiedUid,
    headers,
    signal,
    fetchFn,
    pageSize,
    maxPages,
  } = params;

  const records: Record<string, unknown>[] = [];
  const seenDocIds = new Set<string>();
  const seenPageTokens = new Set<string>();
  let nextPageToken: string | undefined;

  for (let page = 1; page <= maxPages; page += 1) {
    const queryParams = new URLSearchParams({ pageSize: String(pageSize) });
    if (nextPageToken) {
      queryParams.set('pageToken', nextPageToken);
    }

    const res = await fetchFn(`${baseUrl}/${collectionName}?${queryParams.toString()}`, {
      headers,
      signal,
    });

    if (res.status === 401) {
      throw new BusinessAccessError(
        401,
        'INVALID_AUTH_TOKEN',
        'Authentication expired or invalid. Please sign in again.'
      );
    }
    if (res.status === 403) {
      throw new BusinessAccessError(
        403,
        'BUSINESS_ACCESS_DENIED',
        'You do not have permission to read financial records for this business.'
      );
    }
    if (!res.ok) {
      throw new BusinessAccessError(
        503,
        'FIRESTORE_UNAVAILABLE',
        `Unable to load complete ${collectionName} records for this business.`
      );
    }

    const data = (await res.json()) as {
      documents?: Array<{ name?: string; fields?: Record<string, FirestoreValue> }>;
      nextPageToken?: string;
    };

    for (const d of data.documents || []) {
      const docIdFromName = d.name ? d.name.split('/').pop() : undefined;
      const decoded = {
        id: docIdFromName,
        ...decodeFirestoreFields(d.fields),
      } as Record<string, unknown>;

      const canonicalId = typeof decoded.id === 'string' && decoded.id ? decoded.id : docIdFromName;
      if (canonicalId) {
        if (seenDocIds.has(canonicalId)) continue;
        seenDocIds.add(canonicalId);
      }

      if (decoded.businessId && decoded.businessId !== businessId) continue;
      if (decoded.ownerId && decoded.ownerId !== verifiedUid) continue;
      if (decoded.source === 'demo') continue;
      records.push(decoded);
    }

    const incomingToken =
      typeof data.nextPageToken === 'string' && data.nextPageToken.trim()
        ? data.nextPageToken.trim()
        : undefined;

    if (!incomingToken) {
      return records;
    }

    if (seenPageTokens.has(incomingToken)) {
      throw new BusinessAccessError(
        503,
        'FIRESTORE_PAGINATION_ERROR',
        `Detected repeated pagination cursor while reading ${collectionName}.`
      );
    }
    if (page >= maxPages) {
      throw new BusinessAccessError(
        503,
        'FIRESTORE_PAGINATION_LIMIT_EXCEEDED',
        `Business ${collectionName} exceed the maximum safe pagination limit (${maxPages} pages).`
      );
    }

    seenPageTokens.add(incomingToken);
    nextPageToken = incomingToken;
  }

  return records;
}

export async function fetchBusinessFromFirestoreRest(
  businessId: string,
  bearerToken: string,
  verifiedUid: string,
  fetchFn: typeof fetch = fetch,
  options: FetchFirestoreRestOptions = {}
): Promise<ScopedBusinessLedger> {
  if (!BLUEPRINT_LIMITS.ID_PATTERN.test(businessId)) {
    throw new BusinessAccessError(400, 'INVALID_BUSINESS_ID', 'Invalid business workspace identifier.');
  }
  const { projectId, firestoreDatabaseId } = loadFirebaseConfig();
  if (!projectId || !firestoreDatabaseId) {
    throw new BusinessAccessError(
      503,
      'FIREBASE_CONFIG_MISSING',
      'Firebase database configuration is unavailable on the server.'
    );
  }

  const pageSize = Math.max(1, Math.min(1000, Math.trunc(options.pageSize ?? DEFAULT_FIRESTORE_PAGE_SIZE)));
  const maxPages = Math.max(1, Math.min(100, Math.trunc(options.maxPages ?? MAX_FIRESTORE_COLLECTION_PAGES)));
  const timeoutMs = Math.max(1, Math.min(20000, Math.trunc(options.timeoutMs ?? 8500)));

  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents/businesses/${encodeURIComponent(businessId)}`;
  const headers = {
    Authorization: `Bearer ${bearerToken}`,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const bizRes = await fetchFn(baseUrl, { headers, signal: controller.signal });
    if (bizRes.status === 401) {
      throw new BusinessAccessError(
        401,
        'INVALID_AUTH_TOKEN',
        'Authentication expired or invalid. Please sign in again.'
      );
    }
    if (bizRes.status === 403) {
      throw new BusinessAccessError(
        403,
        'BUSINESS_ACCESS_DENIED',
        'You do not have permission to access this business workspace.'
      );
    }
    if (bizRes.status === 404) {
      throw new BusinessAccessError(
        404,
        'BUSINESS_NOT_FOUND',
        'Business workspace not found.'
      );
    }
    if (!bizRes.ok) {
      throw new BusinessAccessError(
        503,
        'FIRESTORE_UNAVAILABLE',
        'Unable to verify business workspace access right now.'
      );
    }

    const bizDoc = (await bizRes.json()) as { fields?: Record<string, FirestoreValue> };
    const bizData = decodeFirestoreFields(bizDoc.fields);
    if (bizData.ownerId !== verifiedUid) {
      throw new BusinessAccessError(
        403,
        'BUSINESS_ACCESS_DENIED',
        'You do not have permission to access this business workspace.'
      );
    }
    if (bizData.id && bizData.id !== businessId) {
      throw new BusinessAccessError(
        403,
        'BUSINESS_ID_MISMATCH',
        'Business record identifier mismatch.'
      );
    }

    const business = sanitizeBusiness(
      { ...(bizData as Partial<Business>), id: businessId, isDemo: false },
      businessId
    );

    const [txRaw, recRaw, payRaw] = await Promise.all([
      fetchAllFirestoreCollectionPages({
        baseUrl,
        collectionName: 'transactions',
        businessId,
        verifiedUid,
        headers,
        signal: controller.signal,
        fetchFn,
        pageSize,
        maxPages,
      }),
      fetchAllFirestoreCollectionPages({
        baseUrl,
        collectionName: 'receivables',
        businessId,
        verifiedUid,
        headers,
        signal: controller.signal,
        fetchFn,
        pageSize,
        maxPages,
      }),
      fetchAllFirestoreCollectionPages({
        baseUrl,
        collectionName: 'payables',
        businessId,
        verifiedUid,
        headers,
        signal: controller.signal,
        fetchFn,
        pageSize,
        maxPages,
      }),
    ]);

    const maxFirestoreRecords = pageSize * maxPages;
    return {
      business,
      transactions: sanitizeTransactions(
        txRaw as Array<Partial<Transaction>>,
        business.id,
        maxFirestoreRecords
      ),
      receivables: sanitizeReceivables(
        recRaw as Array<Partial<Receivable>>,
        business.id,
        maxFirestoreRecords
      ),
      payables: sanitizePayables(
        payRaw as Array<Partial<Payable>>,
        business.id,
        maxFirestoreRecords
      ),
      dataSource: 'firestore_scoped',
    };
  } catch (err) {
    if (err instanceof BusinessAccessError) throw err;
    throw new BusinessAccessError(
      503,
      'FIRESTORE_UNAVAILABLE',
      'Unable to reach business workspace database right now.'
    );
  } finally {
    clearTimeout(timer);
  }
}

function assertSnapshotRecordIsolation(
  workspacePayload: WorkspaceSnapshotInput,
  expectedBusinessId: string,
  allowDemoSource: boolean
): void {
  const checkRecords = (
    items: Array<{ businessId?: unknown; source?: unknown }> | undefined
  ) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.businessId === 'string' && item.businessId && item.businessId !== expectedBusinessId) {
        throw new BusinessAccessError(
          403,
          'BUSINESS_ID_MISMATCH',
          'Cross-business record mismatch detected.'
        );
      }
      if (!allowDemoSource && item.source === 'demo') {
        throw new BusinessAccessError(
          403,
          'DEMO_REGISTERED_MIX_FORBIDDEN',
          'Demo records cannot be mixed into a non-demo business workspace.'
        );
      }
    }
  };

  checkRecords(workspacePayload.transactions);
  checkRecords(workspacePayload.receivables);
  checkRecords(workspacePayload.payables);
}

export interface RetrieveLedgerDependencies {
  verifyTokenFn?: (bearerToken: string) => Promise<VerifiedFirebaseToken>;
  fetchFirestoreBusinessFn?: (
    businessId: string,
    bearerToken: string,
    verifiedUid: string,
    options?: { timeoutMs?: number }
  ) => Promise<ScopedBusinessLedger>;
}

/**
 * Server-side data retrieval service with strict access control:
 * - Registered business IDs ALWAYS require a verified Firebase Bearer token and Firestore ownership check,
 *   and NEVER fall back to client-supplied workspace payloads.
 * - Demo mode is strictly isolated to `DEMO_BUSINESS_ID` and fictional demo records.
 * - Local unauthenticated scratchpad preview is restricted to `local-preview-*` IDs with zero demo mixing.
 */
export async function retrieveScopedBusinessLedger(
  params: {
    businessId?: string;
    authBearerToken?: string | null;
    workspacePayload?: WorkspaceSnapshotInput;
    deadlineAtMs?: number;
    onPhaseDuration?: (phase: 'authentication' | 'firestore', durationMs: number) => void;
  },
  deps?: RetrieveLedgerDependencies
): Promise<ScopedBusinessLedger> {
  const { businessId, authBearerToken, workspacePayload } = params;

  const requestedBusinessId = typeof businessId === 'string' ? businessId.trim() : '';
  const payloadBusinessId =
    typeof workspacePayload?.business?.id === 'string'
      ? workspacePayload.business.id.trim()
      : '';

  if (requestedBusinessId && payloadBusinessId && requestedBusinessId !== payloadBusinessId) {
    throw new BusinessAccessError(
      403,
      'BUSINESS_ID_MISMATCH',
      'Supplied workspace businessId does not match request businessId.'
    );
  }

  let targetId = requestedBusinessId || payloadBusinessId;
  if (!targetId) {
    if (workspacePayload?.business?.isDemo === true) {
      targetId = DEMO_BUSINESS_ID;
    } else {
      throw new BusinessAccessError(
        400,
        'MISSING_BUSINESS_ID',
        'Missing business workspace identifier.'
      );
    }
  }

  // 1. Canonical Demo Business Scope (strictly fictional sandbox)
  if (isDemoBusinessId(targetId)) {
    if (workspacePayload?.business && workspacePayload.business.isDemo === false) {
      throw new BusinessAccessError(
        403,
        'DEMO_REGISTERED_MIX_FORBIDDEN',
        'Registered business settings cannot use the demo workspace ID.'
      );
    }
    if (workspacePayload) {
      assertSnapshotRecordIsolation(workspacePayload, DEMO_BUSINESS_ID, true);
    }

    const hasCustomDemoEdits = (() => {
      if (!workspacePayload || !workspacePayload.business) return false;
      const b = workspacePayload.business;
      if (
        (b.name !== undefined && b.name !== DEMO_BUSINESS_SETTINGS.name) ||
        (b.businessType !== undefined && b.businessType !== DEMO_BUSINESS_SETTINGS.businessType) ||
        (b.currency !== undefined && b.currency !== DEMO_BUSINESS_SETTINGS.currency) ||
        (b.openingCashBalance !== undefined &&
          Number(b.openingCashBalance) !== DEMO_BUSINESS_SETTINGS.openingCashBalance) ||
        (b.lowCashThreshold !== undefined &&
          Number(b.lowCashThreshold) !== DEMO_BUSINESS_SETTINGS.lowCashThreshold) ||
        (Array.isArray(b.ownedAccounts) &&
          JSON.stringify(b.ownedAccounts) !== JSON.stringify(DEMO_BUSINESS_SETTINGS.ownedAccounts))
      ) {
        return true;
      }
      if (Array.isArray(workspacePayload.transactions)) {
        if (workspacePayload.transactions.length !== DEMO_TRANSACTIONS.length) return true;
        for (let i = 0; i < DEMO_TRANSACTIONS.length; i += 1) {
          const cur = workspacePayload.transactions[i];
          const ref = DEMO_TRANSACTIONS[i];
          if (
            !cur ||
            cur.id !== ref.id ||
            Number(cur.amount) !== ref.amount ||
            cur.type !== ref.type ||
            cur.status !== ref.status ||
            cur.date !== ref.date ||
            cur.category !== ref.category ||
            Boolean(cur.isInternalTransfer) !== Boolean(ref.isInternalTransfer)
          ) {
            return true;
          }
        }
      }
      if (Array.isArray(workspacePayload.receivables)) {
        if (workspacePayload.receivables.length !== DEMO_RECEIVABLES.length) return true;
        for (let i = 0; i < DEMO_RECEIVABLES.length; i += 1) {
          const cur = workspacePayload.receivables[i];
          const ref = DEMO_RECEIVABLES[i];
          if (
            !cur ||
            cur.id !== ref.id ||
            Number(cur.amount) !== ref.amount ||
            Number(cur.amountPaid ?? 0) !== ref.amountPaid ||
            cur.status !== ref.status
          ) {
            return true;
          }
        }
      }
      if (Array.isArray(workspacePayload.payables)) {
        if (workspacePayload.payables.length !== DEMO_PAYABLES.length) return true;
        for (let i = 0; i < DEMO_PAYABLES.length; i += 1) {
          const cur = workspacePayload.payables[i];
          const ref = DEMO_PAYABLES[i];
          if (
            !cur ||
            cur.id !== ref.id ||
            Number(cur.amount) !== ref.amount ||
            Number(cur.amountPaid ?? 0) !== ref.amountPaid ||
            cur.status !== ref.status
          ) {
            return true;
          }
        }
      }
      return false;
    })();

    if (workspacePayload && hasCustomDemoEdits) {
      const biz = sanitizeBusiness(
        { ...workspacePayload.business, id: DEMO_BUSINESS_ID, isDemo: true },
        DEMO_BUSINESS_ID
      );
      return {
        business: biz,
        transactions: Array.isArray(workspacePayload.transactions)
          ? sanitizeTransactions(workspacePayload.transactions, DEMO_BUSINESS_ID)
          : DEMO_TRANSACTIONS,
        receivables: Array.isArray(workspacePayload.receivables)
          ? sanitizeReceivables(workspacePayload.receivables, DEMO_BUSINESS_ID)
          : DEMO_RECEIVABLES,
        payables: Array.isArray(workspacePayload.payables)
          ? sanitizePayables(workspacePayload.payables, DEMO_BUSINESS_ID)
          : DEMO_PAYABLES,
        dataSource: 'validated_workspace_snapshot',
      };
    }

    return {
      business: DEMO_BUSINESS_SETTINGS,
      transactions: DEMO_TRANSACTIONS,
      receivables: DEMO_RECEIVABLES,
      payables: DEMO_PAYABLES,
      dataSource: 'server_demo_repository',
    };
  }

  // 2. Unauthenticated Local Preview Scratchpad Scope
  if (isLocalPreviewBusinessId(targetId)) {
    if (!BLUEPRINT_LIMITS.ID_PATTERN.test(targetId)) {
      throw new BusinessAccessError(400, 'INVALID_BUSINESS_ID', 'Invalid preview workspace identifier.');
    }
    if (authBearerToken) {
      throw new BusinessAccessError(
        403,
        'LOCAL_PREVIEW_WITH_AUTH_FORBIDDEN',
        'Signed-in sessions must use a saved cloud business workspace.'
      );
    }
    if (!workspacePayload || !workspacePayload.business) {
      return {
        business: sanitizeBusiness({ id: targetId, isDemo: false }, targetId),
        transactions: [],
        receivables: [],
        payables: [],
        dataSource: 'validated_workspace_snapshot',
      };
    }
    if (workspacePayload.business.isDemo === true) {
      throw new BusinessAccessError(
        403,
        'DEMO_REGISTERED_MIX_FORBIDDEN',
        'Demo data cannot be mixed into a clean SME workspace.'
      );
    }
    assertSnapshotRecordIsolation(workspacePayload, targetId, false);
    const biz = sanitizeBusiness({ ...workspacePayload.business, isDemo: false }, targetId);
    return {
      business: biz,
      transactions: sanitizeTransactions(workspacePayload.transactions, biz.id),
      receivables: sanitizeReceivables(workspacePayload.receivables, biz.id),
      payables: sanitizePayables(workspacePayload.payables, biz.id),
      dataSource: 'validated_workspace_snapshot',
    };
  }

  // 3. Registered Cloud Business Scope: NEVER trust client-supplied businessId or workspace payload!
  if (!BLUEPRINT_LIMITS.ID_PATTERN.test(targetId)) {
    throw new BusinessAccessError(400, 'INVALID_BUSINESS_ID', 'Invalid business workspace identifier.');
  }
  if (!authBearerToken) {
    throw new BusinessAccessError(
      401,
      'AUTH_REQUIRED',
      'Authentication is required to access a registered business workspace.'
    );
  }

  const remainingMs = params.deadlineAtMs === undefined ? undefined : Math.max(1, params.deadlineAtMs - Date.now());
  const verifyFn = deps?.verifyTokenFn ?? ((token: string) => verifyFirebaseBearerToken(token, {
    timeoutMs: remainingMs === undefined ? undefined : Math.min(3500, remainingMs),
  }));
  const authStartedAt = Date.now();
  const verified = await verifyFn(authBearerToken);
  params.onPhaseDuration?.('authentication', Date.now() - authStartedAt);

  const fetchBizFn =
    deps?.fetchFirestoreBusinessFn ??
    ((bizId: string, token: string, uid: string, options?: { timeoutMs?: number }) =>
      fetchBusinessFromFirestoreRest(bizId, token, uid, fetch, { timeoutMs: options?.timeoutMs }));

  const firestoreBudgetMs = params.deadlineAtMs === undefined ? undefined : Math.max(1, params.deadlineAtMs - Date.now());
  if (firestoreBudgetMs !== undefined && firestoreBudgetMs <= 1) {
    throw new BusinessAccessError(504, 'REQUEST_DEADLINE_EXCEEDED', 'The financial data request exceeded its allowed time. Please try again.');
  }
  const firestoreStartedAt = Date.now();
  const ledger = await fetchBizFn(targetId, authBearerToken, verified.uid, { timeoutMs: firestoreBudgetMs });
  params.onPhaseDuration?.('firestore', Date.now() - firestoreStartedAt);
  return ledger;
}

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function getMonthRange(year: number, monthIndex0: number): {
  label: string;
  startDate: string;
  endDate: string;
  previousLabel: string;
  previousStartDate: string;
  previousEndDate: string;
} {
  const start = new Date(Date.UTC(year, monthIndex0, 1));
  const end = new Date(Date.UTC(year, monthIndex0 + 1, 0));
  const prevStart = new Date(Date.UTC(year, monthIndex0 - 1, 1));
  const prevEnd = new Date(Date.UTC(year, monthIndex0, 0));

  const fmtMonth = (d: Date) =>
    d.toLocaleDateString('en-NG', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return {
    label: fmtMonth(start),
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
    previousLabel: fmtMonth(prevStart),
    previousStartDate: prevStart.toISOString().slice(0, 10),
    previousEndDate: prevEnd.toISOString().slice(0, 10),
  };
}

/**
 * Step 1 & 2: Understands the natural-language question and identifies the relevant reporting period
 * and required data slices.
 */
export function resolveQuestionIntentAndPeriod(
  question: string,
  fallbackPeriod: ReportingPeriod,
  transactions: Transaction[],
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): { periodWindow: ResolvedPeriodWindow; focus: QuestionFocusFlags } {
  const q = question.toLowerCase();
  const refDate = getReferenceDate(transactions, referenceToday);
  const refYear = Number(refDate.slice(0, 4));
  const refMonth0 = Number(refDate.slice(5, 7)) - 1;

  let periodWindow: ResolvedPeriodWindow | null = null;

  // Check explicit month names safely (guarding against English modal verb "may").
  // When multiple months appear (e.g. "Compare October vs November" or "October compared to September"),
  // select the chronologically latest target month so previousLabel covers the earlier baseline month.
  const matchedMonths: Array<{ monthIndex: number; targetYear: number; position: number }> = [];
  for (let m = 0; m < MONTH_NAMES.length; m += 1) {
    const name = MONTH_NAMES[m];
    const short = name.slice(0, 3);
    const regex =
      m === 4
        ? /(?:\b(?:in|for|during|from|since|before|after|until|till|of|on|by|compare|vs|versus)\s+may\b|\bmay\s+(?:20\d{2}|expenses?|income|sales|revenue|cash|spending|outflows?|inflows?|numbers?|figures?|ledger|records?|summary|report)\b)(?:\s+(20\d{2}))?/i
        : new RegExp(`\\b(?:${name}|${short})\\b(?:\\s+(20\\d{2}))?`, 'i');

    const match = regex.exec(q);
    if (match) {
      const explicitYearStr = match[1] && /^20\d{2}$/.test(match[1]) ? match[1] : null;
      const targetYear = explicitYearStr
        ? Number(explicitYearStr)
        : m > refMonth0
          ? refYear - 1
          : refYear;
      matchedMonths.push({
        monthIndex: m,
        targetYear,
        position: match.index,
      });
    }
  }

  if (matchedMonths.length > 0) {
    matchedMonths.sort((a, b) => {
      const aScore = a.targetYear * 12 + a.monthIndex;
      const bScore = b.targetYear * 12 + b.monthIndex;
      if (bScore !== aScore) return bScore - aScore;
      return b.position - a.position;
    });
    const chosen = matchedMonths[0];
    const range = getMonthRange(chosen.targetYear, chosen.monthIndex);
    const isCurrentMonth = chosen.targetYear === refYear && chosen.monthIndex === refMonth0;
    periodWindow = {
      label: range.label,
      startDate: range.startDate,
      endDate: isCurrentMonth ? refDate : range.endDate,
      previousLabel: range.previousLabel,
      previousStartDate: range.previousStartDate,
      previousEndDate: range.previousEndDate,
      inferredFromQuestion: true,
      standardPeriod: null,
    };
  }

  if (!periodWindow) {
    if (/\b(this week|past 7 days|last 7 days|weekly)\b/i.test(q)) {
      const startDate = addDaysISO(refDate, -6);
      const prevEnd = addDaysISO(startDate, -1);
      const prevStart = addDaysISO(prevEnd, -6);
      periodWindow = {
        label: 'Last 7 Days',
        startDate,
        endDate: refDate,
        previousLabel: 'Prior 7 Days',
        previousStartDate: prevStart,
        previousEndDate: prevEnd,
        inferredFromQuestion: true,
        standardPeriod: null,
      };
    } else if (/\b(this month|current month)\b/i.test(q)) {
      const cur = getPeriodBounds('this_month', transactions, refDate);
      const prev = getPreviousEquivalentBounds(cur);
      periodWindow = {
        label: cur.label,
        startDate: cur.startDate,
        endDate: cur.endDate,
        previousLabel: prev.label,
        previousStartDate: prev.startDate,
        previousEndDate: prev.endDate,
        inferredFromQuestion: true,
        standardPeriod: 'this_month',
      };
    } else if (/\b(last month|previous month|prior month)\b/i.test(q)) {
      const cur = getPeriodBounds('last_month', transactions, refDate);
      const prev = getPreviousEquivalentBounds(cur);
      periodWindow = {
        label: cur.label,
        startDate: cur.startDate,
        endDate: cur.endDate,
        previousLabel: prev.label,
        previousStartDate: prev.startDate,
        previousEndDate: prev.endDate,
        inferredFromQuestion: true,
        standardPeriod: 'last_month',
      };
    } else if (/\b(90 days|quarter|last 3 months|past 3 months)\b/i.test(q)) {
      const cur = getPeriodBounds('90d', transactions, refDate);
      const prev = getPreviousEquivalentBounds(cur);
      periodWindow = {
        label: cur.label,
        startDate: cur.startDate,
        endDate: cur.endDate,
        previousLabel: prev.label,
        previousStartDate: prev.startDate,
        previousEndDate: prev.endDate,
        inferredFromQuestion: true,
        standardPeriod: '90d',
      };
    } else if (/\b(year to date|ytd|this year)\b/i.test(q)) {
      const cur = getPeriodBounds('ytd', transactions, refDate);
      const prev = getPreviousEquivalentBounds(cur);
      periodWindow = {
        label: cur.label,
        startDate: cur.startDate,
        endDate: cur.endDate,
        previousLabel: prev.label,
        previousStartDate: prev.startDate,
        previousEndDate: prev.endDate,
        inferredFromQuestion: true,
        standardPeriod: 'ytd',
      };
    } else if (
      /\b(all time|overall|entire history|all records|all recorded dates|all dates|since inception|from the beginning)\b/i.test(
        q
      )
    ) {
      const cur = getPeriodBounds('all', transactions, refDate);
      const prev = getPreviousEquivalentBounds(cur);
      periodWindow = {
        label: cur.label,
        startDate: cur.startDate,
        endDate: cur.endDate,
        previousLabel: prev.label,
        previousStartDate: prev.startDate,
        previousEndDate: prev.endDate,
        inferredFromQuestion: true,
        standardPeriod: 'all',
      };
    } else {
      const inferred30 = /\b(30 days|past month|last month's)\b/i.test(q);
      const chosen = inferred30 ? '30d' : fallbackPeriod;
      const cur = getPeriodBounds(chosen, transactions, refDate);
      const prev = getPreviousEquivalentBounds(cur);
      periodWindow = {
        label: cur.label,
        startDate: cur.startDate,
        endDate: cur.endDate,
        previousLabel: prev.label,
        previousStartDate: prev.startDate,
        previousEndDate: prev.endDate,
        inferredFromQuestion: inferred30,
        standardPeriod: chosen,
      };
    }
  }

  const cashFlowAndDrivers =
    /\b(cash|position|reduc|drop|decreas|shrink|low|balance|liquidity|movement|margin|profit|loss|even though|why|perform)\b/i.test(
      q
    );
  const expenses =
    /\b(expense|spend|spent|cost|outflow|diesel|fuel|haulage|transport|rent|salary|salaries|payroll|wage|wages|staff|utility|utilities|stock|inventory|maintenance|tax|levy|levies|charge|charges|fee|fees|commission|bank|largest|highest|biggest|increas|spike|rose|up|sweep|voided|excluded)\b/i.test(
      q
    );
  const incomeAndSales =
    /\b(sale|sales|income|revenue|turnover|inflow|earned|received|receipt|collect\w*|pos|rebate|paid us|pay us)\b/i.test(
      q
    );
  const receivables =
    /\b(owe|owes|owing|receivables?|debtor|customer|invoices?|unpaid|overdue|collect\w*|credit sale|credit invoice)\b/i.test(
      q
    );
  const payables =
    /\b(payables?|suppliers?|vendor|bill|bills|owed to|creditors|due|stock payment|inventory payment|payroll)\b/i.test(
      q
    );
  const anomaliesAndAttention =
    /\b(attention|focus|watch|alert|risk|duplicate|unusual|anomal|flag|review|urgent|this week|voided|sweep|internal transfer|excluded)\b/i.test(
      q
    );
  const forecast =
    /\b(forecast|project|future|next month|next week|next two weeks|next 2 weeks|next few weeks|upcoming weeks|in \d+ (?:days|weeks)|afford|runway|enough (?:cash|money)|can (?:i|we) pay|will (?:i|we) have enough|cover (?:payroll|salaries|bills|rent))\b/i.test(
      q
    );

  const anyMatched =
    cashFlowAndDrivers ||
    expenses ||
    incomeAndSales ||
    receivables ||
    payables ||
    anomaliesAndAttention ||
    forecast;

  const focus: QuestionFocusFlags = anyMatched
    ? {
        cashFlowAndDrivers: cashFlowAndDrivers || forecast,
        expenses: expenses || cashFlowAndDrivers,
        incomeAndSales: incomeAndSales || cashFlowAndDrivers,
        receivables: receivables || cashFlowAndDrivers || anomaliesAndAttention || forecast,
        payables: payables || cashFlowAndDrivers || anomaliesAndAttention || forecast,
        anomaliesAndAttention: anomaliesAndAttention || cashFlowAndDrivers || forecast,
        forecast,
      }
    : {
        cashFlowAndDrivers: true,
        expenses: true,
        incomeAndSales: true,
        receivables: true,
        payables: true,
        anomaliesAndAttention: true,
        forecast: false,
      };

  return { periodWindow, focus };
}

/**
 * Computes deterministic minor-unit period metrics & comparisons for any resolved date window.
 */
function computeWindowBreakdown(
  ledger: ScopedBusinessLedger,
  window: ResolvedPeriodWindow,
  refDate: string
) {
  const { business, transactions, receivables, payables } = ledger;
  const cur = business.currency;
  const classified = classifyTransactions(transactions, business, receivables, payables);
  const ledgerOpeningMinor = Math.max(0, toMinorUnitsSafe(business.openingCashBalance, 0));

  let priorIncomeMinor = 0;
  let priorExpenseMinor = 0;
  let curIncomeMinor = 0;
  let curExpenseMinor = 0;
  let prevIncomeMinor = 0;
  let prevExpenseMinor = 0;
  let curInflowCount = 0;
  let curOutflowCount = 0;
  let transferCount = 0;
  let voidedCount = 0;
  let classifiedValidTotalCount = 0;

  const catMap = new Map<
    string,
    { category: string; type: TransactionType; currentMinor: number; previousMinor: number; count: number }
  >();
  const curValidTxs: Array<{ tx: Transaction; amountMinor: number }> = [];
  const excludedItems: Array<{
    tx: Transaction;
    amountMinor: number;
    exclusionReason: string;
    inCurrentWindow: boolean;
  }> = [];

  for (const item of classified) {
    if (!item.included) {
      if (item.exclusionReason === 'internal_transfer') transferCount += 1;
      if (item.exclusionReason === 'voided_or_deleted') voidedCount += 1;
      const inCurrentWindow =
        isValidIsoDate(item.tx.date) &&
        item.tx.date >= window.startDate &&
        item.tx.date <= window.endDate;
      excludedItems.push({
        tx: item.tx,
        amountMinor: item.amountMinor,
        exclusionReason: item.exclusionReason || 'excluded',
        inCurrentWindow,
      });
      continue;
    }

    classifiedValidTotalCount += 1;

    const { tx, amountMinor } = item;
    if (tx.date < window.startDate) {
      if (tx.type === 'income') priorIncomeMinor = addMinor(priorIncomeMinor, amountMinor);
      else priorExpenseMinor = addMinor(priorExpenseMinor, amountMinor);
    }

    const inCur = tx.date >= window.startDate && tx.date <= window.endDate;
    const inPrev = tx.date >= window.previousStartDate && tx.date <= window.previousEndDate;

    if (inCur) {
      curValidTxs.push({ tx, amountMinor });
      if (tx.type === 'income') {
        curIncomeMinor = addMinor(curIncomeMinor, amountMinor);
        curInflowCount += 1;
      } else {
        curExpenseMinor = addMinor(curExpenseMinor, amountMinor);
        curOutflowCount += 1;
      }
    }

    if (inPrev) {
      if (tx.type === 'income') prevIncomeMinor = addMinor(prevIncomeMinor, amountMinor);
      else prevExpenseMinor = addMinor(prevExpenseMinor, amountMinor);
    }

    if (inCur || inPrev) {
      const cat = tx.category?.trim() || 'Uncategorized';
      const key = `${tx.type}::${cat}`;
      const existing = catMap.get(key) || {
        category: cat,
        type: tx.type,
        currentMinor: 0,
        previousMinor: 0,
        count: 0,
      };
      if (inCur) {
        existing.currentMinor = addMinor(existing.currentMinor, amountMinor);
        existing.count += 1;
      }
      if (inPrev) {
        existing.previousMinor = addMinor(existing.previousMinor, amountMinor);
      }
      catMap.set(key, existing);
    }
  }

  const openingAtWindowStartMinor = subMinor(
    addMinor(ledgerOpeningMinor, priorIncomeMinor),
    priorExpenseMinor
  );
  const netMovementMinor = subMinor(curIncomeMinor, curExpenseMinor);
  const closingAtWindowEndMinor = addMinor(openingAtWindowStartMinor, netMovementMinor);

  const metrics = calculateFinancialMetrics(
    transactions,
    receivables,
    payables,
    business,
    window.standardPeriod || '30d',
    refDate
  );

  const categoryChanges = Array.from(catMap.values())
    .map((c) => {
      const deltaMinor = subMinor(c.currentMinor, c.previousMinor);
      return {
        category: c.category,
        type: c.type,
        count: c.count,
        currentAmount: minorToMajor(c.currentMinor),
        currentFormatted: formatMinorCurrency(c.currentMinor, cur),
        previousAmount: minorToMajor(c.previousMinor),
        previousFormatted: formatMinorCurrency(c.previousMinor, cur),
        deltaAmount: minorToMajor(deltaMinor),
        deltaFormatted: `${deltaMinor >= 0 ? '+' : ''}${formatMinorCurrency(deltaMinor, cur)}`,
        deltaPct: pctChange(c.currentMinor, c.previousMinor),
      };
    })
    .sort((a, b) => Math.abs(b.deltaAmount) - Math.abs(a.deltaAmount));

  const buildCategoryTotalsForType = (type: TransactionType, totalTypeMinor: number) =>
    Array.from(catMap.values())
      .filter((c) => c.type === type && c.currentMinor > 0)
      .sort((a, b) => b.currentMinor - a.currentMinor)
      .map((c) => ({
        category: c.category,
        count: c.count,
        totalAmount: minorToMajor(c.currentMinor),
        totalFormatted: formatMinorCurrency(c.currentMinor, cur),
        sharePercent:
          totalTypeMinor > 0 ? Math.round((c.currentMinor / totalTypeMinor) * 1000) / 10 : 0,
      }));

  const expenseCategoryTotals = buildCategoryTotalsForType('expense', curExpenseMinor);
  const incomeCategoryTotals = buildCategoryTotalsForType('income', curIncomeMinor);

  // Prioritize excluded items within the resolved window, then recent ledger exclusions
  const sortedExcluded = [...excludedItems].sort((a, b) => {
    if (a.inCurrentWindow !== b.inCurrentWindow) return a.inCurrentWindow ? -1 : 1;
    return b.tx.date.localeCompare(a.tx.date);
  });

  return {
    openingAtWindowStartMinor,
    curIncomeMinor,
    curExpenseMinor,
    prevIncomeMinor,
    prevExpenseMinor,
    netMovementMinor,
    closingAtWindowEndMinor,
    curInflowCount,
    curOutflowCount,
    transferCount,
    voidedCount,
    classifiedValidTotalCount,
    currentRecordedCashPositionMinor: metrics.recordedCashPositionMinor,
    outstandingReceivablesMinor: metrics.outstandingReceivablesMinor,
    overdueReceivablesMinor: metrics.overdueReceivablesMinor,
    outstandingPayablesMinor: metrics.outstandingPayablesMinor,
    overduePayablesMinor: metrics.overduePayablesMinor,
    pendingReceivableCount: metrics.pendingReceivableCount,
    pendingPayableCount: metrics.pendingPayableCount,
    categoryChanges,
    expenseCategoryTotals,
    incomeCategoryTotals,
    curValidTxs,
    excludedItems: sortedExcluded,
  };
}

/**
 * Builds a minimal, question-relevant deterministic financial context for the AI Analyst.
 * Never passes unrestricted database tables to the model.
 */
export function buildQuestionFinancialContext(params: {
  ledger: ScopedBusinessLedger;
  question: string;
  selectedPeriod: ReportingPeriod;
  referenceToday?: string;
}): ScopedAiContextResult {
  const { ledger, question, selectedPeriod, referenceToday = DEFAULT_REFERENCE_TODAY } = params;
  const { business, transactions, receivables, payables, dataSource } = ledger;
  const cur = business.currency;
  const refDate = getReferenceDate(transactions, referenceToday);
  const { periodWindow, focus } = resolveQuestionIntentAndPeriod(
    question,
    selectedPeriod,
    transactions,
    refDate
  );

  const completeness = assessDataCompleteness(transactions, receivables, payables, business);
  const computed = computeWindowBreakdown(ledger, periodWindow, refDate);
  const totalRecordCount = transactions.length + receivables.length + payables.length;
  const insufficientData =
    totalRecordCount === 0 ||
    (computed.classifiedValidTotalCount === 0 &&
      computed.pendingReceivableCount === 0 &&
      computed.pendingPayableCount === 0);
  const periodHasTransactions = computed.curValidTxs.length > 0;
  // Invoice value at issue date is the available accrual sales basis. Cash income
  // transactions remain collections and are never added to this figure.
  const recordedInvoiceSalesMinor = receivables.reduce((sum, invoice) => {
    if (invoice.status === 'voided' || !isValidIsoDate(invoice.issueDate || '')) return sum;
    if (invoice.issueDate! < periodWindow.startDate || invoice.issueDate! > periodWindow.endDate) return sum;
    return addMinor(sum, parseToMinorUnits(invoice.amount) ?? 0);
  }, 0);
  const previousInvoiceSalesMinor = receivables.reduce((sum, invoice) => {
    if (invoice.status === 'voided' || !isValidIsoDate(invoice.issueDate || '')) return sum;
    if (invoice.issueDate! < periodWindow.previousStartDate || invoice.issueDate! > periodWindow.previousEndDate) return sum;
    return addMinor(sum, parseToMinorUnits(invoice.amount) ?? 0);
  }, 0);
  const invoicesMissingIssueDateCount = receivables.filter((invoice) =>
    invoice.status !== 'voided' && !isValidIsoDate(invoice.issueDate || '')
  ).length;
  const unknownDueDateReceivables = receivables.filter((invoice) => {
    if (invoice.status === 'voided' || invoice.status === 'paid') return false;
    const outstanding = subMinor(parseToMinorUnits(invoice.amount) ?? 0, parseToMinorUnits(invoice.amountPaid) ?? 0);
    return outstanding > 0 && !isValidIsoDate(invoice.dueDate);
  }).length;
  const upcomingPayables = payables.filter((bill) => {
    if (bill.status === 'voided' || bill.status === 'paid' || !isValidIsoDate(bill.dueDate)) return false;
    const remaining = subMinor(parseToMinorUnits(bill.amount) ?? 0, parseToMinorUnits(bill.amountPaid) ?? 0);
    return remaining > 0 && bill.dueDate >= refDate && bill.dueDate <= addDaysISO(refDate, 30);
  });
  const upcomingPayablesMinor = upcomingPayables.reduce((sum, bill) => addMinor(
    sum,
    subMinor(parseToMinorUnits(bill.amount) ?? 0, parseToMinorUnits(bill.amountPaid) ?? 0)
  ), 0);
  const payablesWithUnknownDueDateCount = payables.filter((bill) => {
    if (bill.status === 'voided' || bill.status === 'paid') return false;
    const remaining = subMinor(parseToMinorUnits(bill.amount) ?? 0, parseToMinorUnits(bill.amountPaid) ?? 0);
    return remaining > 0 && !isValidIsoDate(bill.dueDate);
  }).length;

  const incomeDeltaMinor = subMinor(computed.curIncomeMinor, computed.prevIncomeMinor);
  const expenseDeltaMinor = subMinor(computed.curExpenseMinor, computed.prevExpenseMinor);

  const focusLabels = Object.entries(focus)
    .filter(([, active]) => active)
    .map(([key]) => key);

  const scopedContext: Record<string, unknown> = {
    referenceToday: refDate,
    insufficientData,
    business: {
      name: business.name,
      businessType: business.businessType,
      currency: cur,
      isDemonstrationData: business.isDemo,
      lowCashThreshold: formatMinorCurrency(toMinorUnitsSafe(business.lowCashThreshold, 0), cur),
    },
    resolvedPeriod: {
      label: periodWindow.label,
      startDate: periodWindow.startDate,
      endDate: periodWindow.endDate,
      comparisonPeriodLabel: periodWindow.previousLabel,
      comparisonStartDate: periodWindow.previousStartDate,
      comparisonEndDate: periodWindow.previousEndDate,
      inferredFromQuestion: periodWindow.inferredFromQuestion,
    },
    coreCashMetrics: {
      periodHasTransactions,
      ...(!periodHasTransactions
        ? {
            emptyPeriodNotice:
              'Zero valid transactions were recorded within this resolved date window. Report ₦0 for inflows/outflows in this period and do not borrow totals from other periods.',
          }
        : {}),
      openingCashAtPeriodStart: formatMinorCurrency(computed.openingAtWindowStartMinor, cur),
      totalIncomeReceivedInPeriod: formatMinorCurrency(computed.curIncomeMinor, cur),
      recordedInvoiceSalesInPeriod: invoicesMissingIssueDateCount > 0
        ? `Unavailable (${invoicesMissingIssueDateCount} invoice(s) missing a valid issue date)`
        : formatMinorCurrency(recordedInvoiceSalesMinor, cur),
      invoicesMissingIssueDateCount,
      invoiceSalesBasis: 'Issued receivable invoices with a valid issue date; excludes voided invoices. Cash income without an invoice is not classified as sales.',
      totalExpensesPaidInPeriod: formatMinorCurrency(computed.curExpenseMinor, cur),
      netCashMovementInPeriod: `${computed.netMovementMinor >= 0 ? '+' : ''}${formatMinorCurrency(computed.netMovementMinor, cur)}`,
      closingCashAtPeriodEnd: formatMinorCurrency(computed.closingAtWindowEndMinor, cur),
      currentOverallRecordedCashPosition: formatMinorCurrency(
        computed.currentRecordedCashPositionMinor,
        cur
      ),
      validInflowCount: computed.curInflowCount,
      validOutflowCount: computed.curOutflowCount,
      outstandingReceivablesTotal: formatMinorCurrency(computed.outstandingReceivablesMinor, cur),
      overdueReceivablesTotal: formatMinorCurrency(computed.overdueReceivablesMinor, cur),
      receivablesWithUnknownDueDateCount: unknownDueDateReceivables,
      openReceivablesCount: computed.pendingReceivableCount,
      outstandingPayablesTotal: formatMinorCurrency(computed.outstandingPayablesMinor, cur),
      upcomingPayablesWithin30Days: formatMinorCurrency(upcomingPayablesMinor, cur),
      upcomingPayablesWithin30DaysCount: upcomingPayables.length,
      payablesWithUnknownDueDateCount,
      openPayablesCount: computed.pendingPayableCount,
    },
    accountingGuardrails: {
      cashVsProfitRule:
        'Recorded cash position and net cash movement measure cash liquidity, NOT accrual profit or loss.',
      excludedInternalTransfersCount: computed.transferCount,
      excludedVoidedOrDeletedCount: computed.voidedCount,
      unpaidInvoicesRule:
        'Unpaid customer receivables are excluded from cash received until cash actually settles.',
    },
    dataCompleteness: {
      isComplete: completeness.isComplete,
      issueCount: completeness.issues.length,
      summary: completeness.summary,
      issues: completeness.issues.slice(0, 6).map((i) => i.reason),
    },
  };

  if (focus.cashFlowAndDrivers || focus.expenses || focus.incomeAndSales) {
    scopedContext.periodOverPeriodComparison = {
      currentIncome: formatMinorCurrency(computed.curIncomeMinor, cur),
      previousIncome: formatMinorCurrency(computed.prevIncomeMinor, cur),
      incomeDelta: `${incomeDeltaMinor >= 0 ? '+' : ''}${formatMinorCurrency(incomeDeltaMinor, cur)}`,
      incomeDeltaPct: pctChange(computed.curIncomeMinor, computed.prevIncomeMinor),
      recordedInvoiceSalesCurrent: invoicesMissingIssueDateCount > 0 ? 'Unavailable' : formatMinorCurrency(recordedInvoiceSalesMinor, cur),
      recordedInvoiceSalesPrevious: invoicesMissingIssueDateCount > 0 ? 'Unavailable' : formatMinorCurrency(previousInvoiceSalesMinor, cur),
      recordedInvoiceSalesDelta: invoicesMissingIssueDateCount > 0 ? 'Unavailable' : `${subMinor(recordedInvoiceSalesMinor, previousInvoiceSalesMinor) >= 0 ? '+' : ''}${formatMinorCurrency(subMinor(recordedInvoiceSalesMinor, previousInvoiceSalesMinor), cur)}`,
      recordedInvoiceSalesDeltaPct: invoicesMissingIssueDateCount > 0 ? null : pctChange(recordedInvoiceSalesMinor, previousInvoiceSalesMinor),
      currentExpenses: formatMinorCurrency(computed.curExpenseMinor, cur),
      previousExpenses: formatMinorCurrency(computed.prevExpenseMinor, cur),
      expenseDelta: `${expenseDeltaMinor >= 0 ? '+' : ''}${formatMinorCurrency(expenseDeltaMinor, cur)}`,
      expenseDeltaPct: pctChange(computed.curExpenseMinor, computed.prevExpenseMinor),
      topCategoryChanges: computed.categoryChanges.slice(0, 8),
    };

    scopedContext.categoryTotals = {
      expenseCategories: computed.expenseCategoryTotals,
      incomeCategories: computed.incomeCategoryTotals,
    };
  }

  if (focus.expenses || focus.cashFlowAndDrivers) {
    const expenseTxs = computed.curValidTxs
      .filter((item) => item.tx.type === 'expense')
      .sort((a, b) => b.amountMinor - a.amountMinor);

    const supplierOutflows = expenseTxs.filter(
      (item) =>
        Boolean(item.tx.linkedInvoiceId) ||
        item.tx.category.toLowerCase().includes('inventory') ||
        item.tx.category.toLowerCase().includes('stock') ||
        item.tx.category.toLowerCase().includes('supplier')
    );
    const supplierPaidMinor = supplierOutflows.reduce(
      (sum, item) => addMinor(sum, item.amountMinor),
      0
    );
    const supplierTotals = new Map<string, number>();
    for (const item of supplierOutflows) {
      const name = item.tx.counterparty.trim();
      if (!name) continue;
      supplierTotals.set(name, addMinor(supplierTotals.get(name) || 0, item.amountMinor));
    }

    scopedContext.expenseBreakdownAndEvidence = {
      supplierAndInventoryPaymentsTotal: formatMinorCurrency(supplierPaidMinor, cur),
      supplierAndInventoryPaymentCount: supplierOutflows.length,
      largestSupplierPayments: [...supplierTotals.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([supplierName, amountMinor]) => ({ supplierName, amount: formatMinorCurrency(amountMinor, cur) })),
      omittedExpenseEvidenceCount: Math.max(0, expenseTxs.length - 12),
      largestExpenseTransactionsInPeriod: expenseTxs.slice(0, 12).map((item) => ({
        date: item.tx.date,
        counterparty: item.tx.counterparty,
        category: item.tx.category,
        account: item.tx.account,
        paymentMethod: item.tx.paymentMethod,
        amount: formatMinorCurrency(item.amountMinor, cur),
        reference: item.tx.reference,
        description: item.tx.description,
        isLinkedInvoicePayment: Boolean(item.tx.linkedInvoiceId),
      })),
    };
  }

  if (focus.incomeAndSales) {
    const incomeTxs = computed.curValidTxs
      .filter((item) => item.tx.type === 'income')
      .sort((a, b) => b.amountMinor - a.amountMinor);

    scopedContext.incomeBreakdownAndEvidence = {
      omittedIncomeEvidenceCount: Math.max(0, incomeTxs.length - 10),
      largestIncomeTransactionsInPeriod: incomeTxs.slice(0, 10).map((item) => ({
        date: item.tx.date,
        counterparty: item.tx.counterparty,
        category: item.tx.category,
        account: item.tx.account,
        paymentMethod: item.tx.paymentMethod,
        amount: formatMinorCurrency(item.amountMinor, cur),
        reference: item.tx.reference,
        description: item.tx.description,
        isLinkedInvoiceSettlement: Boolean(item.tx.linkedInvoiceId),
      })),
    };
  }

  if (
    computed.excludedItems.length > 0 &&
    (focus.anomaliesAndAttention || focus.expenses || focus.cashFlowAndDrivers)
  ) {
    scopedContext.excludedTransactionsInPeriod = computed.excludedItems.slice(0, 10).map((item) => ({
      date: item.tx.date,
      counterparty: item.tx.counterparty,
      category: item.tx.category,
      account: item.tx.account,
      amount: formatMinorCurrency(item.amountMinor, cur),
      reference: item.tx.reference,
      description: item.tx.description,
      status: item.tx.status,
      exclusionReason: item.exclusionReason,
      inResolvedPeriod: item.inCurrentWindow,
    }));
    scopedContext.excludedTransactionsOmittedCount = Math.max(0, computed.excludedItems.length - 10);
  }

  if (focus.receivables) {
    const openReceivables = receivables
      .filter((r) => {
        if (r.status === 'voided' || r.status === 'paid') return false;
        return subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0) > 0;
      })
      .map((r) => {
        const amtMinor = parseToMinorUnits(r.amount) ?? 0;
        const paidMinor = parseToMinorUnits(r.amountPaid) ?? 0;
        const remMinor = subMinor(amtMinor, paidMinor);
        const isOverdue = isValidIsoDate(r.dueDate) && r.dueDate < refDate;
        const daysPastDue = isOverdue ? diffDaysISO(r.dueDate, refDate) : 0;
        return {
          customerName: r.customerName,
          invoiceReference: r.invoiceReference,
          invoiceAmount: formatMinorCurrency(amtMinor, cur),
          amountPaid: formatMinorCurrency(paidMinor, cur),
          outstandingBalance: formatMinorCurrency(remMinor, cur),
          remainingMinor: remMinor,
          dueDate: r.dueDate,
          isOverdue,
          daysPastDue,
          notes: r.notes || '',
        };
      })
      .sort((a, b) => b.remainingMinor - a.remainingMinor)
      .map(({ remainingMinor: _rm, ...rest }) => rest);

    scopedContext.openCustomerReceivables = openReceivables.slice(0, 12).map((item) => ({
      ...item,
      dueDateStatus: !isValidIsoDate(item.dueDate) ? 'unknown' :
        item.dueDate < refDate ? 'overdue' : item.dueDate === refDate ? 'due_today' : 'not_yet_due',
    }));
    scopedContext.openCustomerReceivablesOmittedCount = Math.max(0, openReceivables.length - 12);
  }

  if (focus.payables) {
    const openPayables = payables
      .filter((p) => {
        if (p.status === 'voided' || p.status === 'paid') return false;
        return subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0) > 0;
      })
      .map((p) => {
        const amtMinor = parseToMinorUnits(p.amount) ?? 0;
        const paidMinor = parseToMinorUnits(p.amountPaid) ?? 0;
        const remMinor = subMinor(amtMinor, paidMinor);
        const daysUntilDue = isValidIsoDate(p.dueDate) ? diffDaysISO(refDate, p.dueDate) : null;
        return {
          supplierName: p.supplierName,
          invoiceReference: p.invoiceReference,
          category: p.category || 'Supplier Bill',
          invoiceAmount: formatMinorCurrency(amtMinor, cur),
          amountPaid: formatMinorCurrency(paidMinor, cur),
          outstandingBalance: formatMinorCurrency(remMinor, cur),
          dueDate: p.dueDate,
          daysUntilDue,
          notes: p.notes || '',
        };
      });

    scopedContext.openSupplierPayables = openPayables.slice(0, 12).map((item) => ({
      ...item,
      dueDateStatus: !isValidIsoDate(item.dueDate) ? 'unknown' :
        item.dueDate < refDate ? 'overdue' : item.dueDate === refDate ? 'due_today' : 'not_yet_due',
    }));
    scopedContext.openSupplierPayablesOmittedCount = Math.max(0, openPayables.length - 12);
  }

  if (focus.anomaliesAndAttention) {
    const anomalies = detectTransactionAnomalies(
      transactions,
      receivables,
      payables,
      business,
      periodWindow.standardPeriod || selectedPeriod,
      refDate
    );
    scopedContext.anomaliesRequiringReview = anomalies.slice(0, 10).map((a) => ({
      kind: a.kind,
      title: a.title,
      detail: a.detail,
      reviewNote: a.disclaimer,
    }));
    scopedContext.anomaliesOmittedCount = Math.max(0, anomalies.length - 10);
  }

  if (focus.forecast) {
    const projection = buildCashFlowProjection(
      transactions,
      receivables,
      payables,
      business,
      {
        horizonDays: 60,
        receivableCollectionRate: 85,
        monthlyRevenueGrowthPct: 0,
        monthlyExpenseVariancePct: 0,
      },
      refDate
    );
    scopedContext.illustrativeCashProjection = {
      note: 'Assumptions-based projection (85% receivable collection, trailing 60-day velocity). Not a guaranteed outcome.',
      horizonDays: 60,
      startingCash: formatMinorCurrency(toMinorUnitsSafe(projection[0]?.projectedBalance, 0), cur),
      projectedEndingCash: formatMinorCurrency(
        toMinorUnitsSafe(projection[projection.length - 1]?.projectedBalance, 0),
        cur
      ),
      weeklyMilestones: projection.slice(0, 6).map((pt) => ({
        week: pt.weekLabel,
        date: pt.date,
        projectedBalance: formatMinorCurrency(toMinorUnitsSafe(pt.projectedBalance, 0), cur),
      })),
    };
  }

  return {
    scopedContext,
    insufficientData,
    meta: {
      resolvedPeriodLabel: `${periodWindow.label} (${formatDisplayDate(periodWindow.startDate)} – ${formatDisplayDate(periodWindow.endDate)})`,
      startDate: periodWindow.startDate,
      endDate: periodWindow.endDate,
      comparisonLabel: periodWindow.previousLabel,
      questionFocus: focusLabels,
      dataSource,
      recordsEvaluated: totalRecordCount,
    },
  };
}

/**
 * Server-side context builder for the Overview weekly executive insight route.
 */
export function buildWeeklyInsightServerContext(params: {
  ledger: ScopedBusinessLedger;
  selectedPeriod: ReportingPeriod;
  referenceToday?: string;
}) {
  const { ledger, selectedPeriod, referenceToday = DEFAULT_REFERENCE_TODAY } = params;
  const { business, transactions, receivables, payables } = ledger;
  const refDate = getReferenceDate(transactions, referenceToday);
  const metrics = calculateFinancialMetrics(
    transactions,
    receivables,
    payables,
    business,
    selectedPeriod,
    refDate
  );
  const comparison = calculatePeriodComparison(
    transactions,
    receivables,
    payables,
    business,
    selectedPeriod,
    refDate
  );
  const { incomeCategories, expenseCategories } = buildCategoryBreakdown(
    transactions,
    receivables,
    payables,
    business,
    selectedPeriod,
    refDate
  );
  const anomalies = detectTransactionAnomalies(
    transactions,
    receivables,
    payables,
    business,
    selectedPeriod,
    refDate
  );
  const completeness = assessDataCompleteness(transactions, receivables, payables, business);

  return {
    referenceToday: refDate,
    business: {
      name: business.name,
      businessType: business.businessType,
      currency: business.currency,
      lowCashThreshold: business.lowCashThreshold,
      isDemonstrationData: business.isDemo,
    },
    metrics: {
      periodLabel: metrics.periodLabel,
      startDate: metrics.startDate,
      endDate: metrics.endDate,
      openingCashBalance: metrics.openingCashBalance,
      totalIncomeReceived: metrics.totalMoneyReceived,
      totalExpensesSpent: metrics.totalMoneySpent,
      netCashMovement: metrics.netCashMovement,
      recordedCashPosition: metrics.recordedCashPosition,
      outstandingReceivables: metrics.outstandingReceivables,
      overdueReceivables: metrics.overdueReceivables,
      outstandingPayables: metrics.outstandingPayables,
    },
    comparison: {
      previousPeriodLabel: comparison.previousPeriod.label,
      incomeDelta: minorToMajor(comparison.incomeDeltaMinor),
      incomeDeltaPct: comparison.incomeDeltaPct,
      expenseDelta: minorToMajor(comparison.expenseDeltaMinor),
      expenseDeltaPct: comparison.expenseDeltaPct,
      topCategoryChanges: comparison.categoryChanges.slice(0, 5),
    },
    topExpenseCategories: expenseCategories.slice(0, 5),
    topIncomeCategories: incomeCategories.slice(0, 4),
    openReceivables: receivables
      .filter((r) => {
        if (r.status === 'paid' || r.status === 'voided') return false;
        return subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0) > 0;
      })
      .map((r) => ({
        customerName: r.customerName,
        invoiceReference: r.invoiceReference,
        outstandingBalance: minorToMajor(
          subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0)
        ),
        dueDate: r.dueDate,
        isOverdue: isValidIsoDate(r.dueDate) && r.dueDate < refDate,
      })),
    openPayables: payables
      .filter((p) => {
        if (p.status === 'paid' || p.status === 'voided') return false;
        return subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0) > 0;
      })
      .map((p) => ({
        supplierName: p.supplierName,
        invoiceReference: p.invoiceReference,
        outstandingBalance: minorToMajor(
          subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0)
        ),
        dueDate: p.dueDate,
      })),
    anomaliesForReview: anomalies.slice(0, 4),
    dataCompleteness: completeness,
  };
}

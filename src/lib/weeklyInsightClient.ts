import type {
  Payable,
  Receivable,
  ReportingPeriod,
  Transaction,
  WeeklyInsightPayload,
} from '../types/finance';
import {
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  parseApiJsonResponse,
  resolveApiUrl,
} from './apiClient';

export interface WeeklyInsightFingerprintInput {
  businessId: string;
  period: ReportingPeriod;
  openingCashBalance: number;
  transactions: Transaction[];
  receivables: Receivable[];
  payables: Payable[];
}

export interface CachedWeeklyInsightEntry {
  fingerprint: string;
  insight: WeeklyInsightPayload;
  fetchedAt: number;
}

interface InFlightWeeklyInsightEntry {
  promise: Promise<WeeklyInsightPayload>;
  controller: AbortController;
  subscribers: number;
}

const insightCache = new Map<string, CachedWeeklyInsightEntry>();
const inFlightRequests = new Map<string, InFlightWeeklyInsightEntry>();

function buildCacheKey(businessId: string, period: ReportingPeriod): string {
  return `${businessId}::${period}`;
}

function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildWeeklyInsightFingerprint(input: WeeklyInsightFingerprintInput): string {
  const txParts = input.transactions
    .map(
      (tx) =>
        `${tx.id}|${tx.date}|${tx.amount}|${tx.type}|${tx.status || 'valid'}|${tx.isInternalTransfer ? 1 : 0}|${tx.linkedInvoiceId || ''}`
    )
    .sort()
    .join(';');

  const recParts = input.receivables
    .map((r) => `${r.id}|${r.amount}|${r.amountPaid}|${r.dueDate}|${r.status}`)
    .sort()
    .join(';');

  const payParts = input.payables
    .map((p) => `${p.id}|${p.amount}|${p.amountPaid}|${p.dueDate}|${p.status}`)
    .sort()
    .join(';');

  return stableHash(
    [
      input.businessId,
      input.period,
      String(Number(input.openingCashBalance) || 0),
      txParts,
      recParts,
      payParts,
    ].join('||')
  );
}

export function getCachedWeeklyInsight(
  businessId: string,
  period: ReportingPeriod,
  currentFingerprint: string
): {
  insight: WeeklyInsightPayload;
  isStale: boolean;
  fetchedAt: number;
} | null {
  const entry = insightCache.get(buildCacheKey(businessId, period));
  if (!entry) return null;
  return {
    insight: entry.insight,
    isStale: entry.fingerprint !== currentFingerprint,
    fetchedAt: entry.fetchedAt,
  };
}

export function clearWeeklyInsightCache(businessId?: string): void {
  if (!businessId) {
    insightCache.clear();
    return;
  }
  const prefix = `${businessId}::`;
  for (const key of insightCache.keys()) {
    if (key.startsWith(prefix)) {
      insightCache.delete(key);
    }
  }
}

export interface FetchWeeklyInsightParams {
  businessId: string;
  period: ReportingPeriod;
  fingerprint: string;
  headers: Record<string, string>;
  bodyPayload: Record<string, unknown>;
  forceRefresh?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: (url: string, init: RequestInit, timeoutMs: number) => Promise<Response>;
}

export async function fetchWeeklyInsightDeduped(
  params: FetchWeeklyInsightParams
): Promise<{ insight: WeeklyInsightPayload; fromCache: boolean }> {
  const cacheKey = buildCacheKey(params.businessId, params.period);
  const cached = insightCache.get(cacheKey);
  if (!params.forceRefresh && cached && cached.fingerprint === params.fingerprint) {
    return { insight: cached.insight, fromCache: true };
  }

  if (params.signal?.aborted) {
    const abortErr = new Error('The request was aborted.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const inFlightKey = `${cacheKey}::${params.fingerprint}`;
  let entry = inFlightRequests.get(inFlightKey);

  if (!entry) {
    const controller = new AbortController();
    const runFetch = params.fetcher ?? ((url, init, ms) => fetchWithTimeout(url, init, ms));
    const timeoutMs = params.timeoutMs ?? DEFAULT_AI_REQUEST_TIMEOUT_MS;

    const promise = (async () => {
      try {
        const res = await runFetch(
          resolveApiUrl('/api/ai/weekly-insight'),
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: params.headers,
            body: JSON.stringify(params.bodyPayload),
            signal: controller.signal,
          },
          timeoutMs
        );
        const data = await parseApiJsonResponse<{ insight: WeeklyInsightPayload }>(
          res,
          'Could not generate weekly insight.'
        );
        insightCache.set(cacheKey, {
          fingerprint: params.fingerprint,
          insight: data.insight,
          fetchedAt: Date.now(),
        });
        return data.insight;
      } finally {
        if (inFlightRequests.get(inFlightKey) === entry) {
          inFlightRequests.delete(inFlightKey);
        }
      }
    })();

    entry = {
      promise,
      controller,
      subscribers: 0,
    };
    inFlightRequests.set(inFlightKey, entry);
  }

  entry.subscribers += 1;

  try {
    if (!params.signal) {
      const insight = await entry.promise;
      return { insight, fromCache: false };
    }

    const insight = await new Promise<WeeklyInsightPayload>((resolve, reject) => {
      const onAbort = () => {
        const abortErr = new Error('The request was aborted.');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };
      if (params.signal!.aborted) {
        onAbort();
        return;
      }
      params.signal!.addEventListener('abort', onAbort, { once: true });
      entry!.promise.then(
        (val) => {
          params.signal!.removeEventListener('abort', onAbort);
          resolve(val);
        },
        (err) => {
          params.signal!.removeEventListener('abort', onAbort);
          reject(err);
        }
      );
    });
    return { insight, fromCache: false };
  } finally {
    entry.subscribers = Math.max(0, entry.subscribers - 1);
    if (entry.subscribers === 0 && inFlightRequests.get(inFlightKey) === entry) {
      entry.controller.abort();
      inFlightRequests.delete(inFlightKey);
    }
  }
}

export function resolveApiUrl(
  path: string,
  configuredBaseUrl?: string
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const rawBase =
    configuredBaseUrl !== undefined
      ? configuredBaseUrl
      : ((typeof import.meta !== 'undefined' &&
          (import.meta as unknown as { env?: Record<string, string | undefined> }).env
            ?.VITE_API_BASE_URL) ||
        '');
  const trimmed = rawBase.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return normalizedPath;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return normalizedPath;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}${normalizedPath}`;
  } catch {
    return normalizedPath;
  }
}

export async function parseApiJsonResponse<T>(
  res: Response,
  fallbackError: string
): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trim();
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const looksLikeHtml =
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    contentType.includes('text/html');

  const isProxyCookieGate =
    (typeof res.url === 'string' && res.url.includes('__cookie_check.html')) ||
    trimmed.includes('__SECURE-aistudio_auth_flow_may_set_cookies') ||
    trimmed.includes('Action required to load your app');

  if (isProxyCookieGate) {
    throw new Error(
      'The hosting proxy redirected the API request to its cookie verification page. Reload the preview or open the app in a new tab with cookies enabled, then click Refresh.'
    );
  }

  if (looksLikeHtml) {
    if (res.status === 404) {
      throw new Error(
        'The AI API route returned HTTP 404 (HTML). If you are viewing a Shared/Deployed URL, redeploy or republish the app so the Express backend handles /api/* requests.'
      );
    }
    if (res.status >= 500) {
      throw new Error(
        `The AI service is temporarily unreachable (HTTP ${res.status}). Please try again shortly.`
      );
    }
    throw new Error(
      `The AI service endpoint returned an HTML page (HTTP ${res.status}) instead of JSON. Please verify the CashLens AI backend server is running.`
    );
  }

  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }
    throw new Error('Empty response received from the server.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(
      res.ok
        ? 'Received an invalid JSON response from the server.'
        : `${fallbackError} (HTTP ${res.status})`
    );
  }

  if (!res.ok) {
    const errorMessage =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string' &&
      (parsed as { error: string }).error.trim()
        ? (parsed as { error: string }).error
        : fallbackError;
    throw new Error(errorMessage);
  }

  return parsed as T;
}

export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 27_000;

export class RequestTimeoutError extends Error {
  readonly isTimeout = true;

  constructor(message = 'The AI request timed out. Please try again.') {
    super(message);
    this.name = 'RequestTimeoutError';
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof RequestTimeoutError) return false;
  const err = error as { name?: unknown };
  return err.name === 'AbortError';
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = DEFAULT_AI_REQUEST_TIMEOUT_MS
): Promise<Response> {
  const externalSignal = init.signal;
  if (externalSignal?.aborted) {
    const abortErr = new Error('The request was aborted.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const boundedTimeoutMs = Math.max(1, Math.floor(timeoutMs));
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, boundedTimeoutMs);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut && !externalSignal?.aborted) {
      throw new RequestTimeoutError(
        'The AI service took too long to respond. Your deterministic ledger data remains accurate—please try again.'
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}


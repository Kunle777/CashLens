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

  if (looksLikeHtml) {
    if (res.status >= 500) {
      throw new Error('The AI service is temporarily unreachable. Please try again shortly.');
    }
    throw new Error(
      'The AI service endpoint returned an HTML page instead of JSON. Please verify the CashLens AI backend server is running.'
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

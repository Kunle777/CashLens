import test from 'node:test';
import assert from 'node:assert/strict';
import { parseApiJsonResponse, resolveApiUrl } from '../apiClient.ts';

test('resolveApiUrl defaults to same-origin relative /api paths and safely supports explicit VITE_API_BASE_URL', () => {
  assert.equal(resolveApiUrl('/api/health', ''), '/api/health');
  assert.equal(resolveApiUrl('api/ai/weekly-insight', undefined), '/api/ai/weekly-insight');
  assert.equal(
    resolveApiUrl('/api/ai/analyst', 'https://api.cashlens.ng/'),
    'https://api.cashlens.ng/api/ai/analyst'
  );
  assert.equal(
    resolveApiUrl('/api/health', 'javascript:alert(1)'),
    '/api/health'
  );
});

test('parseApiJsonResponse returns parsed JSON on 200 OK', async () => {
  const res = new Response(JSON.stringify({ insight: { headline: 'Cash steady' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const data = await parseApiJsonResponse<{ insight: { headline: string } }>(res, 'Failed');
  assert.equal(data.insight.headline, 'Cash steady');
});

test('parseApiJsonResponse surfaces structured backend JSON errors for 429 and 503', async () => {
  const res = new Response(
    JSON.stringify({
      ok: false,
      error: 'The AI model is temporarily busy due to high demand. Please try again in a moment.',
      code: 'GEMINI_TEMPORARILY_UNAVAILABLE',
    }),
    { status: 503, headers: { 'content-type': 'application/json' } }
  );
  await assert.rejects(
    () => parseApiJsonResponse(res, 'Fallback error'),
    /temporarily busy due to high demand/
  );
});

test('parseApiJsonResponse identifies AI Studio proxy cookie-check HTML redirects cleanly', async () => {
  const html =
    '<!doctype html><html><body><script>const AUTH_FLOW_TEST_COOKIE_NAME = "__SECURE-aistudio_auth_flow_may_set_cookies";</script></body></html>';
  const res = new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
  await assert.rejects(
    () => parseApiJsonResponse(res, 'Fallback'),
    /cookie verification page/i
  );
});

test('parseApiJsonResponse reports HTML 404 and 502 responses without JSON SyntaxError', async () => {
  const res404 = new Response('<html><title>404 Page not found</title></html>', {
    status: 404,
    headers: { 'content-type': 'text/html' },
  });
  await assert.rejects(
    () => parseApiJsonResponse(res404, 'Fallback'),
    /HTTP 404 \(HTML\)/
  );

  const res502 = new Response('<!doctype html><html><body>502 Bad Gateway</body></html>', {
    status: 502,
    headers: { 'content-type': 'text/html' },
  });
  await assert.rejects(
    () => parseApiJsonResponse(res502, 'Fallback'),
    /temporarily unreachable \(HTTP 502\)/
  );
});

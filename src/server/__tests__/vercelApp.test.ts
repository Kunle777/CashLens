import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../app.ts';

async function withTestServer(
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('Vercel serverless Express app serves /api/health JSON without HTML or wildcard CORS', async () => {
  await withTestServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);

    const body = (await res.json()) as {
      status: string;
      service: string;
      configuredModel: string;
      fallbackModel: string;
    };
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'cashlens-ai');
    assert.ok(body.configuredModel.startsWith('gemini-'));
    assert.ok(body.fallbackModel.startsWith('gemini-'));
  });
});

test('CORS preflight allows same-host or explicitly configured origins and rejects untrusted origins', async () => {
  const prevAllowed = process.env.ALLOWED_ORIGINS;
  process.env.ALLOWED_ORIGINS = 'https://cashlens-prod.vercel.app';
  try {
    await withTestServer(async (baseUrl) => {
      // Allowed configured production origin
      const okPreflight = await fetch(`${baseUrl}/api/ai/weekly-insight`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://cashlens-prod.vercel.app' },
      });
      assert.equal(okPreflight.status, 204);
      assert.equal(
        okPreflight.headers.get('access-control-allow-origin'),
        'https://cashlens-prod.vercel.app'
      );
      assert.notEqual(okPreflight.headers.get('access-control-allow-origin'), '*');

      // Same-host origin
      const sameHostPreflight = await fetch(`${baseUrl}/api/health`, {
        method: 'OPTIONS',
        headers: { Origin: baseUrl },
      });
      assert.equal(sameHostPreflight.status, 204);
      assert.equal(sameHostPreflight.headers.get('access-control-allow-origin'), baseUrl);

      // Untrusted external origin
      const blocked = await fetch(`${baseUrl}/api/ai/weekly-insight`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil-site.example.com' },
      });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers.get('access-control-allow-origin'), null);
      const blockedJson = (await blocked.json()) as { code: string };
      assert.equal(blockedJson.code, 'CORS_ORIGIN_FORBIDDEN');
    });
  } finally {
    if (prevAllowed === undefined) {
      delete process.env.ALLOWED_ORIGINS;
    } else {
      process.env.ALLOWED_ORIGINS = prevAllowed;
    }
  }
});

test('Unauthenticated requests for registered businesses return 401 JSON and unknown /api routes return 404 JSON', async () => {
  await withTestServer(async (baseUrl) => {
    const authRes = await fetch(`${baseUrl}/api/ai/weekly-insight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessId: 'biz-registered-123',
        selectedPeriod: '30d',
      }),
    });
    assert.equal(authRes.status, 401);
    const authBody = (await authRes.json()) as { code: string };
    assert.equal(authBody.code, 'AUTH_REQUIRED');

    const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    assert.match(notFoundRes.headers.get('content-type') || '', /application\/json/);
    const notFoundBody = (await notFoundRes.json()) as { code: string };
    assert.equal(notFoundBody.code, 'API_NOT_FOUND');
  });
});

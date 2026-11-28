import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_BUSINESS_ID } from '../../data/demoBusiness';
import {
  clearLocalTraceabilityCache,
  loadImportedFileHistory,
  loadReconciliationRecords,
  saveImportedFileHistory,
  saveReconciliationRecords,
} from '../../lib/traceability';
import {
  BusinessAccessError,
  fetchBusinessFromFirestoreRest,
  retrieveScopedBusinessLedger,
  verifyFirebaseBearerToken,
} from '../financialContextService';

function createFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fakesig`;
}

function makeFirestoreString(v: string) {
  return { stringValue: v };
}

function makeFirestoreNumber(v: number) {
  return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
}

test('rejects unauthenticated registered businessId even if spoofed workspacePayload is supplied', async () => {
  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: 'biz-registered-victim',
        workspacePayload: {
          business: {
            id: 'biz-registered-victim',
            name: 'Spoofed Client Ledger',
            openingCashBalance: 9999999,
            isDemo: false,
          },
          transactions: [
            {
              id: 'spoof-tx-1',
              businessId: 'biz-registered-victim',
              date: '2026-11-20',
              amount: 500000,
              type: 'income',
              category: 'Sales',
              counterparty: 'Spoofed Customer',
              status: 'valid',
              source: 'manual',
            },
          ],
        },
      }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 401 && err.code === 'AUTH_REQUIRED'
  );
});

test('rejects missing businessId and invalid businessId format', async () => {
  await assert.rejects(
    () => retrieveScopedBusinessLedger({}),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 400 && err.code === 'MISSING_BUSINESS_ID'
  );

  await assert.rejects(
    () => retrieveScopedBusinessLedger({ businessId: 'invalid id with spaces!' }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 400 && err.code === 'INVALID_BUSINESS_ID'
  );
});

test('enforces cross-business isolation and blocks demo/registered data mixing', async () => {
  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: 'biz-owner-a',
        authBearerToken: 'dummy-token-value-1234567890',
        workspacePayload: {
          business: { id: 'biz-owner-b' },
        },
      }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 403 && err.code === 'BUSINESS_ID_MISMATCH'
  );

  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: 'local-preview-123',
        workspacePayload: {
          business: { id: 'local-preview-123', isDemo: false },
          transactions: [
            {
              id: 'foreign-tx',
              businessId: 'biz-other',
              date: '2026-11-20',
              amount: 1000,
              type: 'income',
              category: 'Sales',
              counterparty: 'Client',
              status: 'valid',
              source: 'manual',
            },
          ],
        },
      }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 403 && err.code === 'BUSINESS_ID_MISMATCH'
  );

  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: 'local-preview-123',
        workspacePayload: {
          business: { id: 'local-preview-123', isDemo: false },
          transactions: [
            {
              id: 'mixed-demo-tx',
              businessId: 'local-preview-123',
              date: '2026-11-20',
              amount: 1000,
              type: 'income',
              category: 'Sales',
              counterparty: 'Client',
              status: 'valid',
              source: 'demo',
            },
          ],
        },
      }),
    (err: unknown) =>
      err instanceof BusinessAccessError &&
      err.status === 403 &&
      err.code === 'DEMO_REGISTERED_MIX_FORBIDDEN'
  );

  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: DEMO_BUSINESS_ID,
        workspacePayload: {
          business: { id: DEMO_BUSINESS_ID, isDemo: false },
        },
      }),
    (err: unknown) =>
      err instanceof BusinessAccessError &&
      err.status === 403 &&
      err.code === 'DEMO_REGISTERED_MIX_FORBIDDEN'
  );

  await assert.rejects(
    () =>
      retrieveScopedBusinessLedger({
        businessId: 'local-preview-123',
        authBearerToken: 'signed-in-token-1234567890',
      }),
    (err: unknown) =>
      err instanceof BusinessAccessError &&
      err.status === 403 &&
      err.code === 'LOCAL_PREVIEW_WITH_AUTH_FORBIDDEN'
  );
});

test('verifyFirebaseBearerToken validates JWT claims and Identity Toolkit response', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const config = { projectId: 'cashlens-test-proj', apiKey: 'test-public-firebase-key' };

  await assert.rejects(
    () => verifyFirebaseBearerToken('not-a-jwt', { config }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 401 && err.code === 'INVALID_AUTH_TOKEN'
  );

  const expiredJwt = createFakeJwt({
    sub: 'user-owner-1',
    aud: config.projectId,
    iss: `https://securetoken.google.com/${config.projectId}`,
    exp: nowSec - 120,
  });
  await assert.rejects(
    () => verifyFirebaseBearerToken(expiredJwt, { config, nowMs: nowSec * 1000 }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 401 && err.code === 'AUTH_TOKEN_EXPIRED'
  );

  const wrongAudJwt = createFakeJwt({
    sub: 'user-owner-1',
    aud: 'another-project',
    iss: `https://securetoken.google.com/${config.projectId}`,
    exp: nowSec + 3600,
  });
  await assert.rejects(
    () => verifyFirebaseBearerToken(wrongAudJwt, { config, nowMs: nowSec * 1000 }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 401 && err.code === 'INVALID_AUTH_TOKEN'
  );

  const validJwt = createFakeJwt({
    sub: 'user-owner-1',
    aud: config.projectId,
    iss: `https://securetoken.google.com/${config.projectId}`,
    exp: nowSec + 3600,
    email_verified: true,
  });

  const disabledUserFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({ users: [{ localId: 'user-owner-1', emailVerified: true, disabled: true }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  await assert.rejects(
    () => verifyFirebaseBearerToken(validJwt, { config, fetchFn: disabledUserFetch, nowMs: nowSec * 1000 }),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 403 && err.code === 'ACCOUNT_DISABLED'
  );

  const okFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({ users: [{ localId: 'user-owner-1', emailVerified: true, disabled: false }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  const verified = await verifyFirebaseBearerToken(validJwt, {
    config,
    fetchFn: okFetch,
    nowMs: nowSec * 1000,
  });
  assert.deepEqual(verified, { uid: 'user-owner-1', emailVerified: true });
});

test('fetchBusinessFromFirestoreRest enforces ownerId match and strips mismatched or demo records', async () => {
  const crossTenantFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        fields: {
          id: makeFirestoreString('biz-tenant-a'),
          ownerId: makeFirestoreString('owner-a'),
          name: makeFirestoreString('Tenant A Business'),
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  await assert.rejects(
    () =>
      fetchBusinessFromFirestoreRest(
        'biz-tenant-a',
        'fake-token-1234567890123456',
        'attacker-uid-b',
        crossTenantFetch
      ),
    (err: unknown) =>
      err instanceof BusinessAccessError &&
      err.status === 403 &&
      err.code === 'BUSINESS_ACCESS_DENIED'
  );

  const deniedFetch: typeof fetch = async () => new Response('{}', { status: 403 });
  await assert.rejects(
    () =>
      fetchBusinessFromFirestoreRest(
        'biz-tenant-a',
        'fake-token-1234567890123456',
        'owner-a',
        deniedFetch
      ),
    (err: unknown) =>
      err instanceof BusinessAccessError &&
      err.status === 403 &&
      err.code === 'BUSINESS_ACCESS_DENIED'
  );

  const notFoundFetch: typeof fetch = async () => new Response('{}', { status: 404 });
  await assert.rejects(
    () =>
      fetchBusinessFromFirestoreRest(
        'biz-missing',
        'fake-token-1234567890123456',
        'owner-a',
        notFoundFetch
      ),
    (err: unknown) =>
      err instanceof BusinessAccessError && err.status === 404 && err.code === 'BUSINESS_NOT_FOUND'
  );

  const validOwnerFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/businesses/biz-owner-a')) {
      return new Response(
        JSON.stringify({
          fields: {
            id: makeFirestoreString('biz-owner-a'),
            ownerId: makeFirestoreString('owner-a'),
            name: makeFirestoreString('Kano Verified Trading Ltd.'),
            businessType: makeFirestoreString('wholesale_distribution'),
            currency: makeFirestoreString('NGN'),
            openingCashBalance: makeFirestoreNumber(1200000),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/transactions')) {
      return new Response(
        JSON.stringify({
          documents: [
            {
              name: 'projects/p/databases/d/documents/businesses/biz-owner-a/transactions/tx-legit',
              fields: {
                id: makeFirestoreString('tx-legit'),
                businessId: makeFirestoreString('biz-owner-a'),
                ownerId: makeFirestoreString('owner-a'),
                date: makeFirestoreString('2026-11-20'),
                description: makeFirestoreString('Wholesale settlement'),
                amount: makeFirestoreNumber(450000),
                type: makeFirestoreString('income'),
                category: makeFirestoreString('Wholesale Goods Sales'),
                counterparty: makeFirestoreString('Kano Buyer'),
                status: makeFirestoreString('valid'),
                source: makeFirestoreString('manual'),
              },
            },
            {
              name: 'projects/p/databases/d/documents/businesses/biz-owner-a/transactions/tx-demo-leak',
              fields: {
                id: makeFirestoreString('tx-demo-leak'),
                businessId: makeFirestoreString('biz-owner-a'),
                ownerId: makeFirestoreString('owner-a'),
                date: makeFirestoreString('2026-11-20'),
                description: makeFirestoreString('Injected demo row'),
                amount: makeFirestoreNumber(999999),
                type: makeFirestoreString('income'),
                category: makeFirestoreString('Sales'),
                counterparty: makeFirestoreString('Demo'),
                status: makeFirestoreString('valid'),
                source: makeFirestoreString('demo'),
              },
            },
            {
              name: 'projects/p/databases/d/documents/businesses/biz-owner-a/transactions/tx-foreign-biz',
              fields: {
                id: makeFirestoreString('tx-foreign-biz'),
                businessId: makeFirestoreString('biz-other'),
                ownerId: makeFirestoreString('owner-a'),
                date: makeFirestoreString('2026-11-20'),
                description: makeFirestoreString('Cross-biz row'),
                amount: makeFirestoreNumber(888888),
                type: makeFirestoreString('income'),
                category: makeFirestoreString('Sales'),
                counterparty: makeFirestoreString('Other'),
                status: makeFirestoreString('valid'),
                source: makeFirestoreString('manual'),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ documents: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const scoped = await fetchBusinessFromFirestoreRest(
    'biz-owner-a',
    'fake-token-1234567890123456',
    'owner-a',
    validOwnerFetch
  );
  assert.equal(scoped.dataSource, 'firestore_scoped');
  assert.equal(scoped.business.id, 'biz-owner-a');
  assert.equal(scoped.business.isDemo, false);
  assert.equal(scoped.transactions.length, 1);
  assert.equal(scoped.transactions[0].id, 'tx-legit');
});

test('retrieveScopedBusinessLedger serves verified owner Firestore scope and ignores browser payload', async () => {
  const ledger = await retrieveScopedBusinessLedger(
    {
      businessId: 'biz-real-123',
      authBearerToken: 'bearer-token-1234567890',
      workspacePayload: {
        business: { id: 'biz-real-123', name: 'Forged Name', openingCashBalance: 1 },
        transactions: [],
      },
    },
    {
      verifyTokenFn: async () => ({ uid: 'uid-real-owner', emailVerified: true }),
      fetchFirestoreBusinessFn: async (bizId) => ({
        business: {
          id: bizId,
          name: 'Verified Cloud SME',
          businessType: 'retail_store',
          currency: 'NGN',
          openingCashBalance: 500000,
          reportingPeriod: '30d',
          ownedAccounts: ['Main Bank Account'],
          lowCashThreshold: 200000,
          paymentTermsDays: 14,
          fiscalYearStartMonth: 1,
          isDemo: false,
        },
        transactions: [],
        receivables: [],
        payables: [],
        dataSource: 'firestore_scoped',
      }),
    }
  );

  assert.equal(ledger.dataSource, 'firestore_scoped');
  assert.equal(ledger.business.name, 'Verified Cloud SME');
  assert.equal(ledger.business.openingCashBalance, 500000);
});

test('ledger retrieval passes the route deadline remainder to Firestore after authentication', async () => {
  let firestoreBudget = 0;
  await assert.rejects(() => retrieveScopedBusinessLedger(
    {
      businessId: 'biz-deadline-123',
      authBearerToken: 'verified-token',
      deadlineAtMs: Date.now() + 250,
    },
    {
      verifyTokenFn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { uid: 'uid-owner-123', emailVerified: true };
      },
      fetchFirestoreBusinessFn: async (_businessId, _token, _uid, options) => {
        firestoreBudget = options?.timeoutMs ?? 0;
        throw new BusinessAccessError(503, 'TEST_STOP', 'stop after observing deadline budget');
      },
    }
  ));
  assert.ok(firestoreBudget > 0 && firestoreBudget < 250, `expected reduced deadline budget, received ${firestoreBudget}`);
});

test('traceability storage never writes registered business upload or reconciliation metadata to localStorage', () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };

  try {
    saveImportedFileHistory('biz-registered-001', {
      businessId: 'biz-registered-001',
      fileHash: 'abcdef1234567890',
      fileName: 'secret-bank-statement.csv',
      source: 'csv_import',
      batchId: 'batch-1',
      importedAt: '2026-11-24T10:00:00Z',
      totalRowsParsed: 10,
      savedCount: 10,
    });
    saveReconciliationRecords('biz-registered-001', [
      {
        id: 'rec-1',
        businessId: 'biz-registered-001',
        importedTxId: 'imp-1',
        matchedTxId: 'tx-1',
        status: 'confirmed',
        confirmedAt: '2026-11-24T10:05:00Z',
      },
    ]);

    assert.equal(store.size, 0);
    assert.deepEqual(loadImportedFileHistory('biz-registered-001'), []);
    assert.deepEqual(loadReconciliationRecords('biz-registered-001'), []);

    // Demo mode remains locally cached
    saveImportedFileHistory(DEMO_BUSINESS_ID, {
      businessId: DEMO_BUSINESS_ID,
      fileHash: '12345678abcdef90',
      fileName: 'demo-statement.csv',
      source: 'csv_import',
      batchId: 'batch-demo',
      importedAt: '2026-11-24T10:00:00Z',
      totalRowsParsed: 2,
      savedCount: 2,
    });
    assert.equal(loadImportedFileHistory(DEMO_BUSINESS_ID).length, 1);
    clearLocalTraceabilityCache(DEMO_BUSINESS_ID);
    assert.deepEqual(loadImportedFileHistory(DEMO_BUSINESS_ID), []);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

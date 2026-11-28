import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatAuthErrorMessage, getAuthDiagnosticCode } from '../authErrors';
import {
  parseAppRoute,
  resolveInitialRouteState,
  routeToPath,
  shouldRedirectUnauthenticatedWorkspace,
} from '../routing';
import type { PersistedLocalWorkspace } from '../localWorkspaceStorage';
import { DEMO_BUSINESS_SETTINGS, DEMO_PAYABLES, DEMO_RECEIVABLES, DEMO_TRANSACTIONS } from '../../data/demoBusiness';
import { calculateFinancialMetrics } from '../../engine';
import { formatCurrency } from '../finance';
import { LandingPage } from '../../components/LandingPage';
import { TopBar } from '../../components/TopBar';
import { Sidebar } from '../../components/Sidebar';

const LOCAL_SNAPSHOT: PersistedLocalWorkspace = {
  version: 1,
  activeWorkspaceMode: 'local_blank',
  business: {
    id: 'local-preview-1732700000000',
    name: 'Abuja Corner Mart',
    businessType: 'retail_store',
    currency: 'NGN',
    openingCashBalance: 120000,
    reportingPeriod: '30d',
    ownedAccounts: ['Main Bank Account'],
    lowCashThreshold: 50000,
    paymentTermsDays: 14,
    fiscalYearStartMonth: 1,
    isDemo: false,
  },
  period: '30d',
  transactions: [],
  receivables: [],
  payables: [],
  scenarios: [],
  updatedAt: '2026-11-28T00:00:00.000Z',
};

test('Flow A & D: route parsing and refresh state resolution across /, /demo, and /app', () => {
  assert.equal(parseAppRoute('/'), 'landing');
  assert.equal(parseAppRoute('/unknown-path'), 'landing');
  assert.equal(parseAppRoute('/demo'), 'demo');
  assert.equal(parseAppRoute('/demo/'), 'demo');
  assert.equal(parseAppRoute('/app'), 'workspace');
  assert.equal(parseAppRoute('/workspace'), 'workspace');

  assert.equal(routeToPath('landing'), '/');
  assert.equal(routeToPath('demo'), '/demo');
  assert.equal(routeToPath('workspace'), '/app');

  // Opening `/` renders landing page even if a local snapshot exists
  const rootInit = resolveInitialRouteState('/', LOCAL_SNAPSHOT);
  assert.equal(rootInit.route, 'landing');

  // Refreshing `/demo` always stays in isolated demo mode
  const demoRefreshInit = resolveInitialRouteState('/demo', LOCAL_SNAPSHOT);
  assert.equal(demoRefreshInit.route, 'demo');
  assert.equal(demoRefreshInit.workspaceMode, 'demo');
  assert.equal(demoRefreshInit.userInitiatedDemo, true);
  assert.equal(demoRefreshInit.explicitMode, 'demo');

  // `/app` restores local_blank when active, otherwise protected cloud mode
  const localAppInit = resolveInitialRouteState('/app', LOCAL_SNAPSHOT);
  assert.equal(localAppInit.route, 'workspace');
  assert.equal(localAppInit.workspaceMode, 'local_blank');

  const cloudAppInit = resolveInitialRouteState('/app', null);
  assert.equal(cloudAppInit.route, 'workspace');
  assert.equal(cloudAppInit.workspaceMode, 'cloud');
});

test('Flow I & J: unauthenticated /app cloud visits redirect back to landing while demo & authenticated visits remain allowed', () => {
  assert.equal(
    shouldRedirectUnauthenticatedWorkspace({
      route: 'workspace',
      authInitializing: false,
      isAuthenticated: false,
      workspaceMode: 'cloud',
    }),
    true
  );

  // While Firebase auth is still restoring session, do not prematurely redirect
  assert.equal(
    shouldRedirectUnauthenticatedWorkspace({
      route: 'workspace',
      authInitializing: true,
      isAuthenticated: false,
      workspaceMode: 'cloud',
    }),
    false
  );

  // Authenticated cloud workspace is allowed
  assert.equal(
    shouldRedirectUnauthenticatedWorkspace({
      route: 'workspace',
      authInitializing: false,
      isAuthenticated: true,
      workspaceMode: 'cloud',
    }),
    false
  );

  // Demo and local_blank remain accessible without cloud auth
  assert.equal(
    shouldRedirectUnauthenticatedWorkspace({
      route: 'demo',
      authInitializing: false,
      isAuthenticated: false,
      workspaceMode: 'demo',
    }),
    false
  );
  assert.equal(
    shouldRedirectUnauthenticatedWorkspace({
      route: 'workspace',
      authInitializing: false,
      isAuthenticated: false,
      workspaceMode: 'local_blank',
    }),
    false
  );
});

test('Flow H: formatAuthErrorMessage hides raw Firebase codes, JSON, and stack traces across failure modes', () => {
  const unauthErr = Object.assign(
    new Error('Firebase: Error (auth/unauthorized-domain).'),
    { code: 'auth/unauthorized-domain' }
  );
  assert.equal(getAuthDiagnosticCode(unauthErr), 'auth/unauthorized-domain');
  const unauthMsg = formatAuthErrorMessage(unauthErr, 'cashlens-preview.vercel.app');
  assert.ok(unauthMsg.includes('Authorized Domains'));
  assert.ok(unauthMsg.includes('cashlens-preview.vercel.app'));
  assert.ok(!unauthMsg.includes('auth/unauthorized-domain'));
  assert.ok(!unauthMsg.includes('Firebase: Error'));

  const popupBlocked = { code: 'auth/popup-blocked', message: 'Firebase: Error (auth/popup-blocked).' };
  const popupBlockedMsg = formatAuthErrorMessage(popupBlocked);
  assert.ok(popupBlockedMsg.includes('blocked'));
  assert.ok(!popupBlockedMsg.includes('auth/'));

  const cancelled = { code: 'auth/popup-closed-by-user', message: 'Firebase: Error (auth/popup-closed-by-user).' };
  const cancelledMsg = formatAuthErrorMessage(cancelled);
  assert.ok(cancelledMsg.includes('cancelled'));
  assert.ok(!cancelledMsg.includes('Firebase:'));

  const network = { code: 'auth/network-request-failed', message: 'Firebase: Error (auth/network-request-failed).' };
  const networkMsg = formatAuthErrorMessage(network);
  assert.ok(networkMsg.includes('internet connection'));
  assert.ok(!networkMsg.includes('auth/'));

  const firestoreJsonErr = new Error(
    JSON.stringify({
      error: 'Missing or insufficient permissions (permission-denied).',
      operationType: 'write',
      path: 'users/u1',
    })
  );
  const firestoreMsg = formatAuthErrorMessage(firestoreJsonErr);
  assert.ok(!firestoreMsg.includes('{'));
  assert.ok(firestoreMsg.includes('Google account'));

  const stackErr = new Error('Unexpected crash\n    at signInWithPopup (firebase.js:12:3)');
  const stackMsg = formatAuthErrorMessage(stackErr);
  assert.ok(!stackMsg.includes('firebase.js'));
  assert.ok(!stackMsg.includes('at signInWithPopup'));
});

test('Flow A, B, C, E, H: LandingPage renders CashLens positioning, live demo metrics, Continue with Google states, and zero unsolicited auth errors', () => {
  const noop = () => {};
  const initialHtml = renderToStaticMarkup(
    React.createElement(LandingPage, {
      user: null,
      authInitializing: false,
      authLoading: false,
      authError: null,
      onExploreDemo: noop,
      onContinueWithGoogle: noop,
      onOpenCloudWorkspace: noop,
      onSignOut: noop,
      onDismissAuthError: noop,
    })
  );

  assert.ok(initialHtml.includes('CashLens AI'));
  assert.ok(initialHtml.includes('Your business finances, understood.'));
  assert.ok(
    initialHtml.includes(
      'Turn scattered business records into clear financial insights, cash-flow visibility and smarter decisions.'
    )
  );
  assert.ok(initialHtml.includes('Explore the live demo'));
  assert.ok(initialHtml.includes('Continue with Google'));
  assert.ok(initialHtml.includes('Google is used for secure account access.'));
  assert.ok(initialHtml.includes('Zaria &amp; Sons Wholesale Distributors Ltd.'));

  // Verify landing snapshot displays real deterministic demo metrics
  const demoMetrics = calculateFinancialMetrics(
    DEMO_TRANSACTIONS,
    DEMO_RECEIVABLES,
    DEMO_PAYABLES,
    DEMO_BUSINESS_SETTINGS,
    '30d'
  );
  assert.ok(
    initialHtml.includes(formatCurrency(demoMetrics.recordedCashPosition, 'NGN'))
  );

  // Must not display unsupported email/password fields or unsolicited auth errors
  assert.ok(!initialHtml.includes('type="password"'));
  assert.ok(!initialHtml.includes('role="alert"'));

  // Loading state disables button and shows clear progress label
  const loadingHtml = renderToStaticMarkup(
    React.createElement(LandingPage, {
      user: null,
      authInitializing: false,
      authLoading: true,
      authError: null,
      onExploreDemo: noop,
      onContinueWithGoogle: noop,
      onOpenCloudWorkspace: noop,
      onSignOut: noop,
      onDismissAuthError: noop,
    })
  );
  assert.ok(loadingHtml.includes('Signing in with Google...'));
  assert.ok(loadingHtml.includes('disabled=""'));

  // Auth error state shows clean alert with retry and demo fallback
  const errorHtml = renderToStaticMarkup(
    React.createElement(LandingPage, {
      user: null,
      authInitializing: false,
      authLoading: false,
      authError: 'Google sign-in was cancelled before finishing.',
      onExploreDemo: noop,
      onContinueWithGoogle: noop,
      onOpenCloudWorkspace: noop,
      onSignOut: noop,
      onDismissAuthError: noop,
    })
  );
  assert.ok(errorHtml.includes('role="alert"'));
  assert.ok(errorHtml.includes('Google sign-in was cancelled before finishing.'));
  assert.ok(errorHtml.includes('Try Google Sign-In Again'));
  assert.ok(errorHtml.includes('Explore the live demo instead'));
});

test('Workspace navigation & TopBar show Continue with Google and Home link back to landing', () => {
  const noop = () => {};
  const topBarHtml = renderToStaticMarkup(
    React.createElement(TopBar, {
      settings: DEMO_BUSINESS_SETTINGS,
      workspaceMode: 'demo',
      period: '30d',
      onChangePeriod: noop,
      alerts: [],
      onNavigate: noop,
      user: null,
      authLoading: false,
      onSignIn: noop,
      onSignOut: noop,
      onOpenMobileNav: noop,
      onExploreDemo: noop,
    })
  );
  assert.ok(topBarHtml.includes('Continue with Google'));
  assert.ok(topBarHtml.includes('Demo Data (Fictional)'));

  const sidebarHtml = renderToStaticMarkup(
    React.createElement(Sidebar, {
      activeSection: 'overview',
      onSelectSection: noop,
      isDemoMode: true,
      workspaceMode: 'demo',
      onExploreDemo: noop,
      savedBusinesses: [],
      activeBusinessId: '',
      onSelectSavedBusiness: noop,
      onCreateNewBusiness: noop,
      onGoToLanding: noop,
      isAuthenticated: false,
      mobileOpen: false,
      onCloseMobile: noop,
    })
  );
  assert.ok(sidebarHtml.includes('Return to CashLens AI home page'));
  assert.ok(sidebarHtml.includes('Back to Home Page'));
});

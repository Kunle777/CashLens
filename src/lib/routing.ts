import type { PersistedLocalWorkspace } from './localWorkspaceStorage.ts';

export type AppRoute = 'landing' | 'demo' | 'workspace';

export type WorkspaceMode = 'demo' | 'cloud' | 'local_blank';

export function parseAppRoute(pathname: string): AppRoute {
  const normalized = pathname.trim().toLowerCase().replace(/\/+$/, '') || '/';
  if (normalized === '/demo') return 'demo';
  if (normalized === '/app' || normalized === '/workspace') return 'workspace';
  return 'landing';
}

export function routeToPath(route: AppRoute): string {
  switch (route) {
    case 'demo':
      return '/demo';
    case 'workspace':
      return '/app';
    case 'landing':
    default:
      return '/';
  }
}

export interface InitialRouteResolution {
  route: AppRoute;
  workspaceMode: WorkspaceMode;
  userInitiatedDemo: boolean;
  explicitMode: 'demo' | 'local_blank' | null;
}

/**
 * Resolves initial route and workspace mode deterministically on load or browser refresh.
 * - `/` renders the public landing page cleanly without forcing auth or dumping into demo.
 * - `/demo` always starts in isolated demo mode, remaining consistent across page refreshes.
 * - `/app` restores an existing `local_blank` browser workspace if active, otherwise starts in
 *   protected `'cloud'` mode (which redirects back to `/` if no authenticated user is found).
 */
export function resolveInitialRouteState(
  pathname: string,
  localSnapshot: PersistedLocalWorkspace | null
): InitialRouteResolution {
  const route = parseAppRoute(pathname);

  if (route === 'demo') {
    return {
      route: 'demo',
      workspaceMode: 'demo',
      userInitiatedDemo: true,
      explicitMode: 'demo',
    };
  }

  if (route === 'workspace') {
    if (localSnapshot?.activeWorkspaceMode === 'local_blank') {
      return {
        route: 'workspace',
        workspaceMode: 'local_blank',
        userInitiatedDemo: false,
        explicitMode: 'local_blank',
      };
    }
    return {
      route: 'workspace',
      workspaceMode: 'cloud',
      userInitiatedDemo: false,
      explicitMode: null,
    };
  }

  return {
    route: 'landing',
    workspaceMode: 'demo',
    userInitiatedDemo: false,
    explicitMode: null,
  };
}

export function shouldRedirectUnauthenticatedWorkspace(params: {
  route: AppRoute;
  authInitializing: boolean;
  isAuthenticated: boolean;
  workspaceMode: WorkspaceMode;
}): boolean {
  if (params.route !== 'workspace') return false;
  if (params.authInitializing) return false;
  if (params.isAuthenticated) return false;
  if (params.workspaceMode === 'local_blank') return false;
  return true;
}

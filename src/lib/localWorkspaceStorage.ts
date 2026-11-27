import {
  isDemoBusinessId,
  isLocalPreviewBusinessId,
  isRegisteredBusinessId,
} from '../data/demoBusiness';
import type {
  BusinessSettings,
  Payable,
  Receivable,
  ReportingPeriod,
  ScenarioConfig,
  TransactionRecord,
} from '../types/finance';

export const LOCAL_BLANK_WORKSPACE_KEY = 'cashlens_local_blank_workspace_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PersistedLocalWorkspace {
  version: 1;
  activeWorkspaceMode: 'demo' | 'local_blank';
  business: BusinessSettings;
  period: ReportingPeriod;
  transactions: TransactionRecord[];
  receivables: Receivable[];
  payables: Payable[];
  scenarios: ScenarioConfig[];
  updatedAt: string;
}

function resolveStorage(customStorage?: StorageLike | null): StorageLike | null {
  if (customStorage !== undefined) return customStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors (e.g. private browsing / restricted iframe)
  }
  return null;
}

export function isValidLocalBlankBusiness(business?: BusinessSettings | null): boolean {
  if (!business || typeof business.id !== 'string') return false;
  if (business.isDemo) return false;
  if (isDemoBusinessId(business.id)) return false;
  if (isRegisteredBusinessId(business.id)) return false;
  return isLocalPreviewBusinessId(business.id);
}

export function loadLocalBlankWorkspace(
  customStorage?: StorageLike | null
): PersistedLocalWorkspace | null {
  const storage = resolveStorage(customStorage);
  if (!storage) return null;

  try {
    const raw = storage.getItem(LOCAL_BLANK_WORKSPACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedLocalWorkspace> | null;
    if (!parsed || parsed.version !== 1 || !isValidLocalBlankBusiness(parsed.business)) {
      return null;
    }

    const bizId = parsed.business!.id;
    const business: BusinessSettings = {
      ...parsed.business!,
      isDemo: false,
      ownedAccounts:
        Array.isArray(parsed.business!.ownedAccounts) && parsed.business!.ownedAccounts.length > 0
          ? parsed.business!.ownedAccounts.map(String)
          : ['Main Bank Account', 'Cash Register'],
    };

    const transactions = Array.isArray(parsed.transactions)
      ? parsed.transactions.filter(
          (tx) => tx && tx.businessId === bizId && tx.source !== 'demo'
        )
      : [];
    const receivables = Array.isArray(parsed.receivables)
      ? parsed.receivables.filter((r) => r && r.businessId === bizId)
      : [];
    const payables = Array.isArray(parsed.payables)
      ? parsed.payables.filter((p) => p && p.businessId === bizId)
      : [];
    const scenarios = Array.isArray(parsed.scenarios)
      ? parsed.scenarios.filter((s) => s && (!s.businessId || s.businessId === bizId))
      : [];

    const activeWorkspaceMode: 'demo' | 'local_blank' =
      parsed.activeWorkspaceMode === 'demo' ? 'demo' : 'local_blank';

    return {
      version: 1,
      activeWorkspaceMode,
      business,
      period: parsed.period || business.reportingPeriod || '30d',
      transactions,
      receivables,
      payables,
      scenarios,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalBlankWorkspace(
  payload: Omit<PersistedLocalWorkspace, 'version' | 'updatedAt'>,
  customStorage?: StorageLike | null
): { saved: boolean; error?: string } {
  if (!isValidLocalBlankBusiness(payload.business)) {
    return {
      saved: false,
      error: 'Only local browser workspaces may be stored in local persistence.',
    };
  }

  const storage = resolveStorage(customStorage);
  if (!storage) {
    return {
      saved: false,
      error: 'Browser local storage is unavailable in this session.',
    };
  }

  const bizId = payload.business.id;
  const serialized: PersistedLocalWorkspace = {
    version: 1,
    activeWorkspaceMode: payload.activeWorkspaceMode === 'demo' ? 'demo' : 'local_blank',
    business: { ...payload.business, isDemo: false },
    period: payload.period,
    transactions: payload.transactions.filter(
      (tx) => tx.businessId === bizId && tx.source !== 'demo'
    ),
    receivables: payload.receivables.filter((r) => r.businessId === bizId),
    payables: payload.payables.filter((p) => p.businessId === bizId),
    scenarios: payload.scenarios.filter((s) => !s.businessId || s.businessId === bizId),
    updatedAt: new Date().toISOString(),
  };

  try {
    storage.setItem(LOCAL_BLANK_WORKSPACE_KEY, JSON.stringify(serialized));
    return { saved: true };
  } catch {
    return {
      saved: false,
      error: 'Unable to persist local workspace to browser storage (quota or privacy restriction).',
    };
  }
}

export function setLocalWorkspaceActiveMode(
  mode: 'demo' | 'local_blank',
  customStorage?: StorageLike | null
): void {
  const existing = loadLocalBlankWorkspace(customStorage);
  if (!existing) return;
  saveLocalBlankWorkspace(
    {
      activeWorkspaceMode: mode,
      business: existing.business,
      period: existing.period,
      transactions: existing.transactions,
      receivables: existing.receivables,
      payables: existing.payables,
      scenarios: existing.scenarios,
    },
    customStorage
  );
}

export function clearLocalBlankWorkspace(customStorage?: StorageLike | null): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(LOCAL_BLANK_WORKSPACE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

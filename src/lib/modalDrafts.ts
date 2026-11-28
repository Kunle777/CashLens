export interface SessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export type ModalDraftKind = 'transaction_form' | 'credit_record' | 'conversational_entry';

const DRAFT_KEY_PREFIX = 'cashlens_modal_draft_v1:';

interface StoredDraftEnvelope<T> {
  version: 1;
  scopeKey: string;
  updatedAt: string;
  payload: T;
}

function getSessionStorage(storage?: SessionStorageLike | null): SessionStorageLike | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function buildDraftScopeKey(
  workspaceMode: 'landing' | 'demo' | 'local' | 'cloud',
  businessId: string | null | undefined
): string {
  const safeId = businessId && businessId.trim() ? businessId.trim() : 'default';
  return `${workspaceMode}:${safeId}`;
}

function makeStorageKey(scopeKey: string, kind: ModalDraftKind): string {
  return `${DRAFT_KEY_PREFIX}${scopeKey}:${kind}`;
}

export function loadModalDraft<T>(
  scopeKey: string,
  kind: ModalDraftKind,
  storage?: SessionStorageLike | null
): T | null {
  const target = getSessionStorage(storage);
  if (!target || !scopeKey.trim()) return null;

  try {
    const raw = target.getItem(makeStorageKey(scopeKey, kind));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraftEnvelope<T>>;
    if (!parsed || parsed.version !== 1 || parsed.scopeKey !== scopeKey || !parsed.payload) {
      return null;
    }
    return parsed.payload;
  } catch {
    return null;
  }
}

export function saveModalDraft<T>(
  scopeKey: string,
  kind: ModalDraftKind,
  payload: T,
  storage?: SessionStorageLike | null
): void {
  const target = getSessionStorage(storage);
  if (!target || !scopeKey.trim()) return;

  try {
    const envelope: StoredDraftEnvelope<T> = {
      version: 1,
      scopeKey,
      updatedAt: new Date().toISOString(),
      payload,
    };
    target.setItem(makeStorageKey(scopeKey, kind), JSON.stringify(envelope));
  } catch {
    // Ignore storage quota or restricted context errors
  }
}

export function clearModalDraft(
  scopeKey: string,
  kind: ModalDraftKind,
  storage?: SessionStorageLike | null
): void {
  const target = getSessionStorage(storage);
  if (!target || !scopeKey.trim()) return;

  try {
    target.removeItem(makeStorageKey(scopeKey, kind));
  } catch {
    // Ignore storage errors
  }
}

export function clearAllModalDrafts(storage?: SessionStorageLike | null): void {
  const target = getSessionStorage(storage);
  if (!target) return;

  try {
    if (typeof target.length === 'number' && typeof target.key === 'function') {
      const keysToDelete: string[] = [];
      for (let i = 0; i < target.length; i += 1) {
        const key = target.key(i);
        if (key && key.startsWith(DRAFT_KEY_PREFIX)) {
          keysToDelete.push(key);
        }
      }
      for (const key of keysToDelete) {
        target.removeItem(key);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

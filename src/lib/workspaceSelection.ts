import type { Business } from '../types/finance';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const ACTIVE_CLOUD_BUSINESS_STORAGE_KEY = 'cashlens_active_cloud_biz_v1';

function getBrowserLocalStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readPreferenceMap(storage: StorageLike | null): Record<string, string> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(ACTIVE_CLOUD_BUSINESS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
        cleaned[k] = v;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

export function loadPreferredCloudBusinessId(
  uid: string | null | undefined,
  storage?: StorageLike | null
): string | null {
  if (!uid || !uid.trim()) return null;
  const targetStorage = getBrowserLocalStorage(storage);
  const map = readPreferenceMap(targetStorage);
  return map[uid] ?? null;
}

export function savePreferredCloudBusinessId(
  uid: string | null | undefined,
  businessId: string | null | undefined,
  storage?: StorageLike | null
): void {
  if (!uid || !uid.trim()) return;
  const targetStorage = getBrowserLocalStorage(storage);
  if (!targetStorage) return;

  try {
    const map = readPreferenceMap(targetStorage);
    if (!businessId || !businessId.trim()) {
      delete map[uid];
    } else {
      map[uid] = businessId.trim();
    }

    if (Object.keys(map).length === 0) {
      targetStorage.removeItem(ACTIVE_CLOUD_BUSINESS_STORAGE_KEY);
    } else {
      targetStorage.setItem(ACTIVE_CLOUD_BUSINESS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota or restricted context failures
  }
}

export function clearPreferredCloudBusinessId(
  uid?: string | null,
  storage?: StorageLike | null
): void {
  const targetStorage = getBrowserLocalStorage(storage);
  if (!targetStorage) return;

  try {
    if (!uid || !uid.trim()) {
      targetStorage.removeItem(ACTIVE_CLOUD_BUSINESS_STORAGE_KEY);
      return;
    }
    const map = readPreferenceMap(targetStorage);
    delete map[uid];
    if (Object.keys(map).length === 0) {
      targetStorage.removeItem(ACTIVE_CLOUD_BUSINESS_STORAGE_KEY);
    } else {
      targetStorage.setItem(ACTIVE_CLOUD_BUSINESS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Resolves the active cloud business deterministically for a signed-in user:
 * 1. If the user already has a valid current selection in this list, keep it.
 * 2. Otherwise restore the stored per-UID business preference if that business still exists.
 * 3. Otherwise fall back to the first owned business (or null if none exist).
 */
export function resolveActiveCloudBusinessId(
  uid: string | null | undefined,
  businesses: Pick<Business, 'id'>[],
  currentActiveId: string | null | undefined,
  storage?: StorageLike | null
): string | null {
  if (!businesses.length) return null;

  const validIds = new Set(businesses.map((b) => b.id));
  if (currentActiveId && validIds.has(currentActiveId)) {
    return currentActiveId;
  }

  const storedId = loadPreferredCloudBusinessId(uid, storage);
  if (storedId && validIds.has(storedId)) {
    return storedId;
  }

  return businesses[0].id;
}

import bundledSavedAccountsSnapshot from '../../data/saved-accounts.json';
import { apiFetch, isApiBackendConfigured, isBackendUnavailableError } from './apiClient.ts';
import { getAdminSessionToken, subscribeAdminSession } from './adminSession.ts';

type WorkspaceDoc = Record<string, unknown> & { id: string; createdAt?: { seconds?: number } };
type CollectionListener = (docs: WorkspaceDoc[]) => void;

const STATIC_WORKSPACE_STORAGE_KEY = 'mm_static_admin_workspace_v1';

const collectionsCache = new Map<string, WorkspaceDoc[]>();
const collectionListeners = new Map<string, Set<CollectionListener>>();
let inFlightHydration: Promise<void> | null = null;
let hydratedForToken: string | null = null;
let staticFallbackActive = false;

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function nowTimestamp(): { seconds: number; nanoseconds: number } {
  return { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 };
}

function normalizeStaticDocFields(
  input: Record<string, unknown>,
  existing?: WorkspaceDoc
): Record<string, unknown> {
  const result: Record<string, unknown> = existing ? { ...existing } : {};
  for (const [key, value] of Object.entries(input)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const sentinel = value as Record<string, unknown>;
      if (sentinel.__serverTimestamp === true) {
        result[key] = nowTimestamp();
        continue;
      }
      if (sentinel.__deleteField === true) {
        delete result[key];
        continue;
      }
    }
    result[key] = value;
  }
  return result;
}

function loadStaticWorkspaceFromStorage(): Record<string, WorkspaceDoc[]> {
  const storage = getStorage();
  if (storage) {
    try {
      const raw = storage.getItem(STATIC_WORKSPACE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { collections?: Record<string, WorkspaceDoc[]> } | null;
        if (parsed && parsed.collections && typeof parsed.collections === 'object') {
          return parsed.collections;
        }
      }
    } catch {
      // Fall back to bundled snapshot below
    }
  }

  const seededCols: Record<string, WorkspaceDoc[]> = {};
  const snapshotCols = (
    bundledSavedAccountsSnapshot as { collections?: Record<string, WorkspaceDoc[]> } | null
  )?.collections;
  if (snapshotCols && typeof snapshotCols === 'object') {
    for (const [colName, docs] of Object.entries(snapshotCols)) {
      if (Array.isArray(docs)) {
        seededCols[colName] = docs.map((d) => ({ ...d }));
      }
    }
  }
  return seededCols;
}

function saveStaticWorkspaceToStorage(): void {
  const storage = getStorage();
  if (!storage) return;
  const collections: Record<string, WorkspaceDoc[]> = {};
  for (const [colName, docs] of collectionsCache.entries()) {
    collections[colName] = docs;
  }
  try {
    storage.setItem(
      STATIC_WORKSPACE_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        collections,
      })
    );
  } catch {
    // Non-fatal if storage quota is full
  }
}

function hydrateFromStaticStorage(token: string): void {
  const cols = loadStaticWorkspaceFromStorage();
  collectionsCache.clear();
  const knownCols = new Set<string>([
    ...Object.keys(cols),
    ...collectionListeners.keys(),
  ]);
  for (const colName of knownCols) {
    const docs = Array.isArray(cols[colName]) ? cols[colName] : [];
    collectionsCache.set(colName, docs);
    notifyCollection(colName);
  }
  hydratedForToken = token;
  staticFallbackActive = true;
}

function shouldUseStaticWorkspace(): boolean {
  const token = getAdminSessionToken();
  return !isApiBackendConfigured() || staticFallbackActive || Boolean(token?.startsWith('mm_static_admin_'));
}

function notifyCollection(colName: string): void {
  const listeners = collectionListeners.get(colName);
  if (!listeners || listeners.size === 0) return;
  const rows = collectionsCache.get(colName) || [];
  for (const cb of listeners) {
    cb(rows);
  }
}

export function clearAdminWorkspaceCache(): void {
  collectionsCache.clear();
  hydratedForToken = null;
  inFlightHydration = null;
  staticFallbackActive = false;
}

subscribeAdminSession((_user, token) => {
  if (!token) {
    clearAdminWorkspaceCache();
  }
});

export async function ensureAdminWorkspaceHydrated(force = false): Promise<void> {
  const token = getAdminSessionToken();
  if (!token) return;
  if (!force && hydratedForToken === token) return;
  if (inFlightHydration) {
    return inFlightHydration;
  }

  if (shouldUseStaticWorkspace()) {
    hydrateFromStaticStorage(token);
    return;
  }

  inFlightHydration = (async () => {
    try {
      const res = await apiFetch<{ collections: Record<string, WorkspaceDoc[]> }>('/api/admin-workspace/state');
      const cols = res.collections || {};
      collectionsCache.clear();
      for (const [colName, docs] of Object.entries(cols)) {
        collectionsCache.set(colName, Array.isArray(docs) ? docs : []);
        notifyCollection(colName);
      }
      hydratedForToken = token;
    } catch (err) {
      if (isBackendUnavailableError(err)) {
        hydrateFromStaticStorage(token);
        return;
      }
      throw err;
    } finally {
      inFlightHydration = null;
    }
  })();
  return inFlightHydration;
}

export async function refreshAdminWorkspaceFromServer(): Promise<void> {
  hydratedForToken = null;
  return ensureAdminWorkspaceHydrated(true);
}

export function subscribeAdminWorkspaceCollection<T>(
  colName: string,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  let active = true;
  let set = collectionListeners.get(colName);
  if (!set) {
    set = new Set();
    collectionListeners.set(colName, set);
  }
  const wrapped: CollectionListener = (docs) => {
    if (active) {
      onData(docs as unknown as T[]);
    }
  };
  set.add(wrapped);

  if (collectionsCache.has(colName)) {
    wrapped(collectionsCache.get(colName) || []);
  }

  void ensureAdminWorkspaceHydrated()
    .then(() => {
      if (active) {
        wrapped(collectionsCache.get(colName) || []);
      }
    })
    .catch((err) => {
      if (active && onError && err instanceof Error) {
        onError(err);
      }
    });

  return () => {
    active = false;
    collectionListeners.get(colName)?.delete(wrapped);
  };
}

function addDocLocally(colName: string, data: Record<string, unknown>): { id: string } {
  const token = getAdminSessionToken();
  if (token && hydratedForToken !== token) {
    hydrateFromStaticStorage(token);
  }
  const id = `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const normalized = normalizeStaticDocFields(data);
  const doc: WorkspaceDoc = {
    ...normalized,
    id,
    createdAt: (normalized.createdAt as { seconds?: number } | undefined) || nowTimestamp(),
  };
  const current = collectionsCache.get(colName) || [];
  collectionsCache.set(colName, [doc, ...current]);
  saveStaticWorkspaceToStorage();
  notifyCollection(colName);
  return { id };
}

function setDocLocally(colName: string, docId: string, data: Record<string, unknown>): void {
  const token = getAdminSessionToken();
  if (token && hydratedForToken !== token) {
    hydrateFromStaticStorage(token);
  }
  const current = collectionsCache.get(colName) || [];
  const existing = current.find((d) => d.id === docId);
  const normalized = normalizeStaticDocFields(data, existing);
  const doc: WorkspaceDoc = {
    ...normalized,
    id: docId,
  };
  collectionsCache.set(
    colName,
    existing ? current.map((d) => (d.id === docId ? doc : d)) : [doc, ...current]
  );
  saveStaticWorkspaceToStorage();
  notifyCollection(colName);
}

function updateDocLocally(colName: string, docId: string, data: Record<string, unknown>): void {
  const token = getAdminSessionToken();
  if (token && hydratedForToken !== token) {
    hydrateFromStaticStorage(token);
  }
  const current = collectionsCache.get(colName) || [];
  const existing = current.find((d) => d.id === docId);
  const normalized = normalizeStaticDocFields(data, existing);
  const doc: WorkspaceDoc = {
    ...normalized,
    id: docId,
  };
  collectionsCache.set(
    colName,
    existing ? current.map((d) => (d.id === docId ? doc : d)) : [doc, ...current]
  );
  saveStaticWorkspaceToStorage();
  notifyCollection(colName);
}

function deleteDocLocally(colName: string, docId: string): void {
  const token = getAdminSessionToken();
  if (token && hydratedForToken !== token) {
    hydrateFromStaticStorage(token);
  }
  const current = collectionsCache.get(colName) || [];
  collectionsCache.set(
    colName,
    current.filter((d) => d.id !== docId)
  );
  saveStaticWorkspaceToStorage();
  notifyCollection(colName);
}

export async function adminWorkspaceAddDoc(
  colName: string,
  data: Record<string, unknown>
): Promise<{ id: string }> {
  if (shouldUseStaticWorkspace()) {
    return addDocLocally(colName, data);
  }
  try {
    const res = await apiFetch<{ id: string; doc: WorkspaceDoc }>('/api/admin-workspace/mutate', {
      method: 'POST',
      body: JSON.stringify({ op: 'add', collectionName: colName, data }),
    });
    const current = collectionsCache.get(colName) || [];
    collectionsCache.set(colName, [res.doc, ...current.filter((d) => d.id !== res.id)]);
    notifyCollection(colName);
    return { id: res.id };
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      staticFallbackActive = true;
      return addDocLocally(colName, data);
    }
    throw err;
  }
}

export async function adminWorkspaceSetDoc(
  colName: string,
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
  if (shouldUseStaticWorkspace()) {
    setDocLocally(colName, docId, data);
    return;
  }
  try {
    const res = await apiFetch<{ id: string; doc: WorkspaceDoc }>('/api/admin-workspace/mutate', {
      method: 'POST',
      body: JSON.stringify({ op: 'set', collectionName: colName, docId, data }),
    });
    const current = collectionsCache.get(colName) || [];
    const exists = current.some((d) => d.id === res.id);
    collectionsCache.set(
      colName,
      exists ? current.map((d) => (d.id === res.id ? res.doc : d)) : [res.doc, ...current]
    );
    notifyCollection(colName);
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      staticFallbackActive = true;
      setDocLocally(colName, docId, data);
      return;
    }
    throw err;
  }
}

export async function adminWorkspaceUpdateDoc(
  colName: string,
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
  if (shouldUseStaticWorkspace()) {
    updateDocLocally(colName, docId, data);
    return;
  }
  try {
    const res = await apiFetch<{ id: string; doc: WorkspaceDoc }>('/api/admin-workspace/mutate', {
      method: 'POST',
      body: JSON.stringify({ op: 'update', collectionName: colName, docId, data }),
    });
    const current = collectionsCache.get(colName) || [];
    collectionsCache.set(
      colName,
      current.map((d) => (d.id === res.id ? res.doc : d))
    );
    notifyCollection(colName);
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      staticFallbackActive = true;
      updateDocLocally(colName, docId, data);
      return;
    }
    throw err;
  }
}

export async function adminWorkspaceDeleteDoc(colName: string, docId: string): Promise<void> {
  if (shouldUseStaticWorkspace()) {
    deleteDocLocally(colName, docId);
    return;
  }
  try {
    await apiFetch<{ deleted: boolean }>('/api/admin-workspace/mutate', {
      method: 'POST',
      body: JSON.stringify({ op: 'delete', collectionName: colName, docId }),
    });
    const current = collectionsCache.get(colName) || [];
    collectionsCache.set(
      colName,
      current.filter((d) => d.id !== docId)
    );
    notifyCollection(colName);
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      staticFallbackActive = true;
      deleteDocLocally(colName, docId);
      return;
    }
    throw err;
  }
}

export async function adminWorkspaceGetDoc(
  colName: string,
  docId: string
): Promise<{ exists: () => boolean; id: string; data: () => Record<string, unknown> | undefined }> {
  if (shouldUseStaticWorkspace()) {
    const token = getAdminSessionToken();
    if (token && hydratedForToken !== token) {
      hydrateFromStaticStorage(token);
    }
    const found = (collectionsCache.get(colName) || []).find((d) => d.id === docId);
    return {
      exists: () => Boolean(found),
      id: docId,
      data: () => found,
    };
  }
  try {
    const res = await apiFetch<{ exists: boolean; doc: WorkspaceDoc | null }>(
      `/api/admin-workspace/doc/${encodeURIComponent(colName)}/${encodeURIComponent(docId)}`
    );
    return {
      exists: () => Boolean(res.exists && res.doc),
      id: docId,
      data: () => (res.doc ? res.doc : undefined),
    };
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      staticFallbackActive = true;
      const token = getAdminSessionToken();
      if (token && hydratedForToken !== token) {
        hydrateFromStaticStorage(token);
      }
      const found = (collectionsCache.get(colName) || []).find((d) => d.id === docId);
      return {
        exists: () => Boolean(found),
        id: docId,
        data: () => found,
      };
    }
    throw err;
  }
}

export function clearStaticAdminWorkspaceForTests(): void {
  clearAdminWorkspaceCache();
  const storage = getStorage();
  if (storage) {
    storage.removeItem(STATIC_WORKSPACE_STORAGE_KEY);
  }
}

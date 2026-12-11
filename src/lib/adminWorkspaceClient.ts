import { apiFetch } from './apiClient.ts';
import { getAdminSessionToken, subscribeAdminSession } from './adminSession.ts';

type WorkspaceDoc = Record<string, unknown> & { id: string; createdAt?: { seconds?: number } };
type CollectionListener = (docs: WorkspaceDoc[]) => void;

const collectionsCache = new Map<string, WorkspaceDoc[]>();
const collectionListeners = new Map<string, Set<CollectionListener>>();
let inFlightHydration: Promise<void> | null = null;
let hydratedForToken: string | null = null;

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

export async function adminWorkspaceAddDoc(
  colName: string,
  data: Record<string, unknown>
): Promise<{ id: string }> {
  const res = await apiFetch<{ id: string; doc: WorkspaceDoc }>('/api/admin-workspace/mutate', {
    method: 'POST',
    body: JSON.stringify({ op: 'add', collectionName: colName, data }),
  });
  const current = collectionsCache.get(colName) || [];
  collectionsCache.set(colName, [res.doc, ...current.filter((d) => d.id !== res.id)]);
  notifyCollection(colName);
  return { id: res.id };
}

export async function adminWorkspaceSetDoc(
  colName: string,
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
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
}

export async function adminWorkspaceUpdateDoc(
  colName: string,
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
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
}

export async function adminWorkspaceDeleteDoc(colName: string, docId: string): Promise<void> {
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
}

export async function adminWorkspaceGetDoc(
  colName: string,
  docId: string
): Promise<{ exists: () => boolean; id: string; data: () => Record<string, unknown> | undefined }> {
  const res = await apiFetch<{ exists: boolean; doc: WorkspaceDoc | null }>(
    `/api/admin-workspace/doc/${encodeURIComponent(colName)}/${encodeURIComponent(docId)}`
  );
  return {
    exists: () => Boolean(res.exists && res.doc),
    id: docId,
    data: () => (res.doc ? res.doc : undefined),
  };
}

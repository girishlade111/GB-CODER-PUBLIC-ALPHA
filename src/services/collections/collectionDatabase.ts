/**
 * Local IndexedDB storage for GB Coder Project Collections (Phase 07).
 *
 * Uses a dedicated versioned IndexedDB database (`gb-coder-collections-db`, v1)
 * alongside `gb-coder-projects-db` so existing project storage and legacy
 * direct DB openers remain 100% non-destructive and backward-compatible.
 *
 * Design invariants:
 * - Stores project references (`projectId`) rather than duplicating project files.
 * - Collections are private by default (`visibility: 'private'`).
 * - Deleting a collection never deletes any project from `gb-coder-projects-db`.
 * - Deleted project references are handled gracefully at read time and cleaned up
 *   safely without breaking collection integrity.
 * - Supports transactional updates, refresh persistence, and cross-tab sync.
 */

import type { ProjectRecord } from '../projects/projectDatabase';
import {
  STORAGE_WARNING_EVENT,
  type StorageErrorCode,
  type StorageWarningDetail,
} from '../projects/projectDatabase';
import {
  sanitizeCollectionColor,
  sanitizeCollectionDescription,
  sanitizeCollectionIcon,
  validateCollectionName,
  type CollectionColorKey,
  type CollectionIconKey,
  type CollectionMembershipRecord,
  type CollectionRecord,
  type CollectionVisibility,
  type CollectionWithItems,
  type NewCollectionInput,
} from './collectionTypes';

export const COLLECTIONS_DB_NAME = 'gb-coder-collections-db';
export const COLLECTIONS_DB_VERSION = 1;

const COLLECTIONS_STORE = 'collections';
const COLLECTION_ITEMS_STORE = 'collectionItems';

const UPDATED_AT_INDEX = 'updatedAt';
const CREATED_AT_INDEX = 'createdAt';
const NAME_INDEX = 'name';
const COLLECTION_ID_INDEX = 'collectionId';
const PROJECT_ID_INDEX = 'projectId';

export const COLLECTIONS_UPDATED_EVENT = 'gb-coder:collections-updated';
const COLLECTIONS_SYNC_CHANNEL = 'gb-coder-collections-sync';
const COLLECTIONS_SYNC_STORAGE_KEY = 'gb-coder-collections-sync-ts';

const dispatchCollectionStorageWarning = (
  reason: string,
  quotaExceeded = false,
  code?: StorageErrorCode,
): void => {
  const resolvedCode =
    code || (quotaExceeded ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_TRANSACTION_FAILED');
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent<StorageWarningDetail>(STORAGE_WARNING_EVENT, {
          detail: { reason, quotaExceeded, code: resolvedCode },
        }),
      );
    } catch {
      // Ignored in non-window / test environments
    }
  }
};

const createCollectionId = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
};

const openDatabase = (): Promise<IDBDatabase | null> =>
  new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      dispatchCollectionStorageWarning(
        'IndexedDB unavailable or blocked',
        false,
        'STORAGE_UNAVAILABLE',
      );
      resolve(null);
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(COLLECTIONS_DB_NAME, COLLECTIONS_DB_VERSION);
    } catch {
      dispatchCollectionStorageWarning(
        'Collections IndexedDB open threw error',
        false,
        'STORAGE_DATABASE_OPEN_FAILED',
      );
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(COLLECTIONS_STORE)) {
        const store = db.createObjectStore(COLLECTIONS_STORE, { keyPath: 'id' });
        store.createIndex(UPDATED_AT_INDEX, 'updatedAt');
        store.createIndex(CREATED_AT_INDEX, 'createdAt');
        store.createIndex(NAME_INDEX, 'name');
      }

      if (!db.objectStoreNames.contains(COLLECTION_ITEMS_STORE)) {
        const items = db.createObjectStore(COLLECTION_ITEMS_STORE, {
          keyPath: ['collectionId', 'projectId'],
        });
        items.createIndex(COLLECTION_ID_INDEX, 'collectionId');
        items.createIndex(PROJECT_ID_INDEX, 'projectId');
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dispatchCollectionStorageWarning(
        'Failed to open collections database',
        false,
        'STORAGE_DATABASE_OPEN_FAILED',
      );
      resolve(null);
    };
    request.onblocked = () => {
      dispatchCollectionStorageWarning(
        'Collections database open blocked',
        false,
        'STORAGE_DATABASE_OPEN_FAILED',
      );
      resolve(null);
    };
  });

let pending: Promise<unknown> = Promise.resolve();

const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = pending.then(operation, operation);
  pending = result.catch(() => undefined);
  return result;
};

const awaitRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const withTransaction = <T>(
  storeNames: string[],
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction) => Promise<T>,
): Promise<T | null> =>
  openDatabase().then((db) => {
    if (!db) {
      dispatchCollectionStorageWarning(
        'IndexedDB unavailable or blocked',
        false,
        'STORAGE_UNAVAILABLE',
      );
      return null;
    }

    return new Promise<T | null>((resolve) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(storeNames, mode);
      } catch (err) {
        const isQuota = (err as Error)?.name === 'QuotaExceededError';
        dispatchCollectionStorageWarning(
          isQuota ? 'Storage quota exceeded' : 'Collections transaction failed',
          isQuota,
          isQuota ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_TRANSACTION_FAILED',
        );
        db.close();
        resolve(null);
        return;
      }

      let value: T | null = null;
      let settled = false;
      const settle = (result: T | null) => {
        if (settled) return;
        settled = true;
        db.close();
        resolve(result);
      };

      transaction.oncomplete = () => settle(value);
      transaction.onerror = () => {
        const error = transaction.error;
        const isQuota = error?.name === 'QuotaExceededError';
        dispatchCollectionStorageWarning(
          isQuota ? 'Storage quota exceeded' : error?.message || 'Collection storage write failed',
          isQuota,
          isQuota ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_TRANSACTION_FAILED',
        );
        settle(null);
      };
      transaction.onabort = () => {
        dispatchCollectionStorageWarning(
          'Collection transaction aborted',
          false,
          'STORAGE_OPERATION_ABORTED',
        );
        settle(null);
      };

      work(transaction).then(
        (result) => {
          value = result;
        },
        () => {
          try {
            transaction.abort();
          } catch {
            settle(null);
          }
        },
      );
    });
  });

const normalizeCollectionRecord = (raw: CollectionRecord): CollectionRecord => ({
  id: raw.id,
  name: (raw.name || 'Untitled Collection').trim(),
  description: sanitizeCollectionDescription(raw.description ?? ''),
  icon: sanitizeCollectionIcon(raw.icon),
  color: sanitizeCollectionColor(raw.color),
  visibility: raw.visibility === 'public' ? 'public' : 'private',
  publicSlug: raw.visibility === 'public' && raw.publicSlug ? raw.publicSlug : null,
  cloudId: typeof raw.cloudId === 'string' && raw.cloudId ? raw.cloudId : null,
  lastSyncedAt: typeof raw.lastSyncedAt === 'number' ? raw.lastSyncedAt : null,
  createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
  updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
});

const normalizeMembershipRecord = (
  raw: CollectionMembershipRecord,
): CollectionMembershipRecord => ({
  collectionId: raw.collectionId,
  projectId: raw.projectId,
  addedAt: typeof raw.addedAt === 'number' ? raw.addedAt : Date.now(),
  position: typeof raw.position === 'number' && raw.position >= 0 ? raw.position : 0,
  publishable: Boolean(raw.publishable),
});

let syncChannel: BroadcastChannel | null = null;
const getBroadcastChannel = (): BroadcastChannel | null => {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!syncChannel) {
    try {
      syncChannel = new BroadcastChannel(COLLECTIONS_SYNC_CHANNEL);
    } catch {
      return null;
    }
  }
  return syncChannel;
};

/**
 * Notifies both same-tab React subscribers and other open browser tabs
 * whenever collections or memberships change.
 */
export const notifyCollectionsUpdated = (): void => {
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(COLLECTIONS_UPDATED_EVENT));
    } catch {
      // Ignored in restricted environments
    }

    try {
      window.localStorage?.setItem(COLLECTIONS_SYNC_STORAGE_KEY, `${Date.now()}:${Math.random()}`);
    } catch {
      // Storage may be blocked in private browsing
    }
  }

  const channel = getBroadcastChannel();
  if (channel) {
    try {
      channel.postMessage({ type: 'collections-updated', at: Date.now() });
    } catch {
      // Ignore closed/unsupported channel
    }
  }
};

/**
 * Subscribes to both same-tab and cross-tab collection update signals.
 */
export const subscribeToCollectionsUpdates = (listener: () => void): (() => void) => {
  const handleWindowEvent = () => listener();
  const handleStorageEvent = (event: StorageEvent) => {
    if (event.key === COLLECTIONS_SYNC_STORAGE_KEY) {
      listener();
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(COLLECTIONS_UPDATED_EVENT, handleWindowEvent);
    window.addEventListener('storage', handleStorageEvent);
  }

  let channel: BroadcastChannel | null = null;
  const handleChannelMessage = () => listener();
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(COLLECTIONS_SYNC_CHANNEL);
      channel.addEventListener('message', handleChannelMessage);
    } catch {
      channel = null;
    }
  }

  return () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener(COLLECTIONS_UPDATED_EVENT, handleWindowEvent);
      window.removeEventListener('storage', handleStorageEvent);
    }
    if (channel) {
      try {
        channel.removeEventListener('message', handleChannelMessage);
        channel.close();
      } catch {
        // Ignore
      }
    }
  };
};

/** Lists all local collections ordered by most recently modified first. */
export const listCollections = (): Promise<CollectionRecord[]> =>
  enqueue(() =>
    withTransaction<CollectionRecord[]>([COLLECTIONS_STORE], 'readonly', async (transaction) => {
      const index = transaction.objectStore(COLLECTIONS_STORE).index(UPDATED_AT_INDEX);
      const records = await awaitRequest(index.getAll() as IDBRequest<CollectionRecord[]>);
      return records.map(normalizeCollectionRecord).reverse();
    }),
  ).then((records) => records ?? []);

export const getCollection = (id: string): Promise<CollectionRecord | null> => {
  if (!id) return Promise.resolve(null);
  return enqueue(() =>
    withTransaction<CollectionRecord | null>(
      [COLLECTIONS_STORE],
      'readonly',
      async (transaction) => {
        const record = await awaitRequest(
          transaction
            .objectStore(COLLECTIONS_STORE)
            .get(id) as IDBRequest<CollectionRecord | undefined>,
        );
        return record ? normalizeCollectionRecord(record) : null;
      },
    ),
  ).then((record) => record ?? null);
};

/** Lists all membership rows across all collections (or for a single collection). */
export const listCollectionItems = (
  collectionId?: string,
): Promise<CollectionMembershipRecord[]> =>
  enqueue(() =>
    withTransaction<CollectionMembershipRecord[]>(
      [COLLECTION_ITEMS_STORE],
      'readonly',
      async (transaction) => {
        const store = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const records = collectionId
          ? await awaitRequest(
              store
                .index(COLLECTION_ID_INDEX)
                .getAll(collectionId) as IDBRequest<CollectionMembershipRecord[]>,
            )
          : await awaitRequest(store.getAll() as IDBRequest<CollectionMembershipRecord[]>);
        return records
          .map(normalizeMembershipRecord)
          .sort((a, b) => a.position - b.position || a.addedAt - b.addedAt);
      },
    ),
  ).then((items) => items ?? []);

export const listCollectionsWithItems = (): Promise<CollectionWithItems[]> =>
  enqueue(() =>
    withTransaction<CollectionWithItems[]>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readonly',
      async (transaction) => {
        const colIndex = transaction.objectStore(COLLECTIONS_STORE).index(UPDATED_AT_INDEX);
        const itemStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const [rawCols, rawItems] = await Promise.all([
          awaitRequest(colIndex.getAll() as IDBRequest<CollectionRecord[]>),
          awaitRequest(itemStore.getAll() as IDBRequest<CollectionMembershipRecord[]>),
        ]);

        const byCollection = new Map<string, CollectionMembershipRecord[]>();
        for (const item of rawItems) {
          const normalized = normalizeMembershipRecord(item);
          const list = byCollection.get(normalized.collectionId) ?? [];
          list.push(normalized);
          byCollection.set(normalized.collectionId, list);
        }

        return rawCols
          .map(normalizeCollectionRecord)
          .reverse()
          .map((collection) => ({
            collection,
            items: (byCollection.get(collection.id) ?? []).sort(
              (a, b) => a.position - b.position || a.addedAt - b.addedAt,
            ),
          }));
      },
    ),
  ).then((rows) => rows ?? []);

export const getCollectionsForProject = (projectId: string): Promise<CollectionRecord[]> => {
  if (!projectId) return Promise.resolve([]);
  return enqueue(() =>
    withTransaction<CollectionRecord[]>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readonly',
      async (transaction) => {
        const itemsIndex = transaction
          .objectStore(COLLECTION_ITEMS_STORE)
          .index(PROJECT_ID_INDEX);
        const memberships = await awaitRequest(
          itemsIndex.getAll(projectId) as IDBRequest<CollectionMembershipRecord[]>,
        );
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const results: CollectionRecord[] = [];
        for (const m of memberships) {
          const col = await awaitRequest(
            colStore.get(m.collectionId) as IDBRequest<CollectionRecord | undefined>,
          );
          if (col) results.push(normalizeCollectionRecord(col));
        }
        return results.sort((a, b) => b.updatedAt - a.updatedAt);
      },
    ),
  ).then((cols) => cols ?? []);
};

/** Creates a new private-by-default collection and optional initial project memberships. */
export const createCollection = (input: NewCollectionInput): Promise<CollectionRecord | null> => {
  const validation = validateCollectionName(input.name);
  if (!validation.valid) {
    return Promise.resolve(null);
  }

  const now = Date.now();
  const record: CollectionRecord = {
    id: createCollectionId(),
    name: input.name.trim(),
    description: sanitizeCollectionDescription(input.description ?? ''),
    icon: sanitizeCollectionIcon(input.icon),
    color: sanitizeCollectionColor(input.color),
    visibility: 'private',
    publicSlug: null,
    cloudId: null,
    lastSyncedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const uniqueProjectIds = Array.from(
    new Set((input.projectIds ?? []).filter((pid) => typeof pid === 'string' && pid.trim().length > 0)),
  );

  return enqueue(() =>
    withTransaction<CollectionRecord>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        transaction.objectStore(COLLECTIONS_STORE).put(record);
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        uniqueProjectIds.forEach((projectId, idx) => {
          const item: CollectionMembershipRecord = {
            collectionId: record.id,
            projectId,
            addedAt: now,
            position: idx,
            publishable: false,
          };
          itemsStore.put(item);
        });
        return record;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return res;
  });
};

export interface CollectionUpdatePatch {
  name?: string;
  description?: string;
  icon?: CollectionIconKey;
  color?: CollectionColorKey;
  visibility?: CollectionVisibility;
  publicSlug?: string | null;
  cloudId?: string | null;
  lastSyncedAt?: number | null;
}

export const updateCollection = (
  id: string,
  patch: CollectionUpdatePatch,
): Promise<CollectionRecord | null> => {
  if (!id) return Promise.resolve(null);
  if (patch.name !== undefined) {
    const validation = validateCollectionName(patch.name);
    if (!validation.valid) return Promise.resolve(null);
  }

  return enqueue(() =>
    withTransaction<CollectionRecord | null>(
      [COLLECTIONS_STORE],
      'readwrite',
      async (transaction) => {
        const store = transaction.objectStore(COLLECTIONS_STORE);
        const existing = await awaitRequest(
          store.get(id) as IDBRequest<CollectionRecord | undefined>,
        );
        if (!existing) return null;

        const nextVisibility: CollectionVisibility =
          patch.visibility !== undefined
            ? patch.visibility === 'public'
              ? 'public'
              : 'private'
            : existing.visibility === 'public'
              ? 'public'
              : 'private';

        const nextSlug =
          nextVisibility === 'private'
            ? null
            : patch.publicSlug !== undefined
              ? patch.publicSlug
              : existing.publicSlug;

        const updated: CollectionRecord = normalizeCollectionRecord({
          ...existing,
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.description !== undefined
            ? { description: sanitizeCollectionDescription(patch.description) }
            : {}),
          ...(patch.icon !== undefined ? { icon: sanitizeCollectionIcon(patch.icon) } : {}),
          ...(patch.color !== undefined ? { color: sanitizeCollectionColor(patch.color) } : {}),
          visibility: nextVisibility,
          publicSlug: nextSlug,
          ...(patch.cloudId !== undefined ? { cloudId: patch.cloudId } : {}),
          ...(patch.lastSyncedAt !== undefined ? { lastSyncedAt: patch.lastSyncedAt } : {}),
          updatedAt: Date.now(),
        });

        store.put(updated);
        return updated;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return res;
  });
};

export const renameCollection = (
  id: string,
  newName: string,
): Promise<CollectionRecord | null> => updateCollection(id, { name: newName });

/**
 * Duplicates a collection and its project memberships in one atomic transaction.
 * References the same existing project IDs (never duplicates project files)
 * and always creates the duplicate as private.
 */
export const duplicateCollection = (
  id: string,
  newName?: string,
): Promise<CollectionRecord | null> => {
  if (!id) return Promise.resolve(null);
  if (newName !== undefined && !validateCollectionName(newName).valid) {
    return Promise.resolve(null);
  }

  return enqueue(() =>
    withTransaction<CollectionRecord | null>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const original = await awaitRequest(
          colStore.get(id) as IDBRequest<CollectionRecord | undefined>,
        );
        if (!original) return null;

        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const originalItems = await awaitRequest(
          itemsStore
            .index(COLLECTION_ID_INDEX)
            .getAll(id) as IDBRequest<CollectionMembershipRecord[]>,
        );

        const newId = createCollectionId();
        const now = Date.now();
        const candidateName = (newName ?? `${original.name} (Copy)`).trim().slice(0, 100);

        const copy: CollectionRecord = normalizeCollectionRecord({
          ...original,
          id: newId,
          name: candidateName,
          visibility: 'private',
          publicSlug: null,
          cloudId: null,
          lastSyncedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        colStore.put(copy);
        for (const item of originalItems) {
          itemsStore.put({
            collectionId: newId,
            projectId: item.projectId,
            addedAt: now,
            position: item.position ?? 0,
            publishable: false,
          });
        }
        return copy;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return res;
  });
};

/**
 * Deletes a collection and its membership entries ONLY.
 * Never deletes or modifies any project in `gb-coder-projects-db`.
 */
export const deleteCollection = (id: string): Promise<boolean> => {
  if (!id) return Promise.resolve(false);
  return enqueue(() =>
    withTransaction<boolean>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        transaction.objectStore(COLLECTIONS_STORE).delete(id);
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const keys = await awaitRequest(
          itemsStore.index(COLLECTION_ID_INDEX).getAllKeys(id) as IDBRequest<IDBValidKey[]>,
        );
        for (const key of keys) {
          itemsStore.delete(key);
        }
        return true;
      },
    ),
  ).then((res) => {
    if (res !== null) {
      notifyCollectionsUpdated();
      return true;
    }
    return false;
  });
};

export const addProjectToCollection = (
  collectionId: string,
  projectId: string,
  options?: { publishable?: boolean },
): Promise<CollectionMembershipRecord | null> => {
  if (!collectionId || !projectId) return Promise.resolve(null);

  return enqueue(() =>
    withTransaction<CollectionMembershipRecord | null>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const collection = await awaitRequest(
          colStore.get(collectionId) as IDBRequest<CollectionRecord | undefined>,
        );
        if (!collection) return null;

        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const existing = await awaitRequest(
          itemsStore.get([collectionId, projectId]) as IDBRequest<
            CollectionMembershipRecord | undefined
          >,
        );

        const now = Date.now();
        if (existing) {
          const updatedItem: CollectionMembershipRecord = {
            ...normalizeMembershipRecord(existing),
            ...(options?.publishable !== undefined
              ? { publishable: Boolean(options.publishable) }
              : {}),
          };
          itemsStore.put(updatedItem);
          return updatedItem;
        }

        const currentItems = await awaitRequest(
          itemsStore
            .index(COLLECTION_ID_INDEX)
            .getAll(collectionId) as IDBRequest<CollectionMembershipRecord[]>,
        );
        const maxPosition = currentItems.reduce(
          (max, item) => Math.max(max, typeof item.position === 'number' ? item.position : 0),
          -1,
        );

        const created: CollectionMembershipRecord = {
          collectionId,
          projectId,
          addedAt: now,
          position: maxPosition + 1,
          publishable: Boolean(options?.publishable),
        };
        itemsStore.put(created);
        colStore.put({ ...normalizeCollectionRecord(collection), updatedAt: now });
        return created;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return res;
  });
};

export const removeProjectFromCollection = (
  collectionId: string,
  projectId: string,
): Promise<boolean> => {
  if (!collectionId || !projectId) return Promise.resolve(false);

  return enqueue(() =>
    withTransaction<boolean>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const collection = await awaitRequest(
          colStore.get(collectionId) as IDBRequest<CollectionRecord | undefined>,
        );
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        itemsStore.delete([collectionId, projectId]);
        if (collection) {
          colStore.put({ ...normalizeCollectionRecord(collection), updatedAt: Date.now() });
        }
        return true;
      },
    ),
  ).then((res) => {
    if (res !== null) {
      notifyCollectionsUpdated();
      return true;
    }
    return false;
  });
};

/**
 * Atomically updates a collection's member project IDs, preserving existing
 * membership metadata (`addedAt`, `publishable`) for projects that remain.
 */
export const setCollectionProjects = (
  collectionId: string,
  projectIds: string[],
): Promise<boolean> => {
  if (!collectionId) return Promise.resolve(false);
  const desiredIds = Array.from(
    new Set(projectIds.filter((pid) => typeof pid === 'string' && pid.trim().length > 0)),
  );
  const desiredSet = new Set(desiredIds);

  return enqueue(() =>
    withTransaction<boolean>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const collection = await awaitRequest(
          colStore.get(collectionId) as IDBRequest<CollectionRecord | undefined>,
        );
        if (!collection) return false;

        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const currentItems = await awaitRequest(
          itemsStore
            .index(COLLECTION_ID_INDEX)
            .getAll(collectionId) as IDBRequest<CollectionMembershipRecord[]>,
        );
        const byProjectId = new Map(currentItems.map((i) => [i.projectId, i]));

        for (const existing of currentItems) {
          if (!desiredSet.has(existing.projectId)) {
            itemsStore.delete([collectionId, existing.projectId]);
          }
        }

        const now = Date.now();
        desiredIds.forEach((projectId, position) => {
          const prev = byProjectId.get(projectId);
          itemsStore.put({
            collectionId,
            projectId,
            addedAt: prev?.addedAt ?? now,
            position,
            publishable: Boolean(prev?.publishable),
          });
        });

        colStore.put({ ...normalizeCollectionRecord(collection), updatedAt: now });
        return true;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return Boolean(res);
  });
};

/**
 * Atomically assigns which collections a given project belongs to.
 */
export const setProjectCollections = (
  projectId: string,
  collectionIds: string[],
): Promise<boolean> => {
  if (!projectId) return Promise.resolve(false);
  const targetSet = new Set(
    collectionIds.filter((cid) => typeof cid === 'string' && cid.trim().length > 0),
  );

  return enqueue(() =>
    withTransaction<boolean>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);

        const existingForProject = await awaitRequest(
          itemsStore
            .index(PROJECT_ID_INDEX)
            .getAll(projectId) as IDBRequest<CollectionMembershipRecord[]>,
        );
        const currentSet = new Set(existingForProject.map((m) => m.collectionId));
        const now = Date.now();

        for (const membership of existingForProject) {
          if (!targetSet.has(membership.collectionId)) {
            itemsStore.delete([membership.collectionId, projectId]);
            const col = await awaitRequest(
              colStore.get(membership.collectionId) as IDBRequest<CollectionRecord | undefined>,
            );
            if (col) {
              colStore.put({ ...normalizeCollectionRecord(col), updatedAt: now });
            }
          }
        }

        for (const colId of targetSet) {
          if (!currentSet.has(colId)) {
            const col = await awaitRequest(
              colStore.get(colId) as IDBRequest<CollectionRecord | undefined>,
            );
            if (!col) continue;

            const existingItems = await awaitRequest(
              itemsStore
                .index(COLLECTION_ID_INDEX)
                .getAll(colId) as IDBRequest<CollectionMembershipRecord[]>,
            );
            const maxPos = existingItems.reduce(
              (max, item) => Math.max(max, typeof item.position === 'number' ? item.position : 0),
              -1,
            );
            itemsStore.put({
              collectionId: colId,
              projectId,
              addedAt: now,
              position: maxPos + 1,
              publishable: false,
            });
            colStore.put({ ...normalizeCollectionRecord(col), updatedAt: now });
          }
        }

        return true;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return Boolean(res);
  });
};

export const setCollectionProjectPublishable = (
  collectionId: string,
  projectId: string,
  publishable: boolean,
): Promise<CollectionMembershipRecord | null> => {
  if (!collectionId || !projectId) return Promise.resolve(null);

  return enqueue(() =>
    withTransaction<CollectionMembershipRecord | null>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const existing = await awaitRequest(
          itemsStore.get([collectionId, projectId]) as IDBRequest<
            CollectionMembershipRecord | undefined
          >,
        );
        if (!existing) return null;

        const updated: CollectionMembershipRecord = {
          ...normalizeMembershipRecord(existing),
          publishable: Boolean(publishable),
        };
        itemsStore.put(updated);

        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const col = await awaitRequest(
          colStore.get(collectionId) as IDBRequest<CollectionRecord | undefined>,
        );
        if (col) {
          colStore.put({ ...normalizeCollectionRecord(col), updatedAt: Date.now() });
        }
        return updated;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return res;
  });
};

/**
 * Removes all membership entries referencing a deleted project.
 * Safe no-op when the collections store has no entries for that project.
 */
export const removeProjectFromAllCollections = (projectId: string): Promise<number> => {
  if (!projectId) return Promise.resolve(0);

  return enqueue(() =>
    withTransaction<number>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const items = await awaitRequest(
          itemsStore
            .index(PROJECT_ID_INDEX)
            .getAll(projectId) as IDBRequest<CollectionMembershipRecord[]>,
        );
        if (items.length === 0) return 0;

        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const now = Date.now();
        for (const item of items) {
          itemsStore.delete([item.collectionId, projectId]);
          const col = await awaitRequest(
            colStore.get(item.collectionId) as IDBRequest<CollectionRecord | undefined>,
          );
          if (col) {
            colStore.put({ ...normalizeCollectionRecord(col), updatedAt: now });
          }
        }
        return items.length;
      },
    ),
  ).then((count) => {
    if (count && count > 0) notifyCollectionsUpdated();
    return count ?? 0;
  });
};

/**
 * Removes stale membership references from a collection whose projects no longer exist.
 */
export const pruneMissingProjectReferences = (
  collectionId: string,
  validProjectIds: ReadonlySet<string>,
): Promise<number> => {
  if (!collectionId) return Promise.resolve(0);

  return enqueue(() =>
    withTransaction<number>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);
        const items = await awaitRequest(
          itemsStore
            .index(COLLECTION_ID_INDEX)
            .getAll(collectionId) as IDBRequest<CollectionMembershipRecord[]>,
        );
        let removed = 0;
        for (const item of items) {
          if (!validProjectIds.has(item.projectId)) {
            itemsStore.delete([collectionId, item.projectId]);
            removed += 1;
          }
        }
        if (removed > 0) {
          const colStore = transaction.objectStore(COLLECTIONS_STORE);
          const col = await awaitRequest(
            colStore.get(collectionId) as IDBRequest<CollectionRecord | undefined>,
          );
          if (col) {
            colStore.put({ ...normalizeCollectionRecord(col), updatedAt: Date.now() });
          }
        }
        return removed;
      },
    ),
  ).then((removed) => {
    if (removed && removed > 0) notifyCollectionsUpdated();
    return removed ?? 0;
  });
};

/**
 * Resolves a collection's membership rows against known local projects,
 * separating valid resolved projects from stale/deleted project IDs so the UI
 * never crashes on orphaned references.
 */
export const resolveCollectionProjects = (
  items: CollectionMembershipRecord[],
  projects: ProjectRecord[],
): {
  resolved: Array<{ membership: CollectionMembershipRecord; project: ProjectRecord }>;
  missingProjectIds: string[];
} => {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const resolved: Array<{ membership: CollectionMembershipRecord; project: ProjectRecord }> = [];
  const missingProjectIds: string[] = [];

  for (const membership of items) {
    const project = byId.get(membership.projectId);
    if (project) {
      resolved.push({ membership, project });
    } else {
      missingProjectIds.push(membership.projectId);
    }
  }

  return { resolved, missingProjectIds };
};

/**
 * Atomically inserts or restores collections and their memberships (used by Backup Restore).
 * Always restores collections as private locally to prevent accidental public exposure.
 */
export const restoreCollectionsBatch = (
  collections: CollectionRecord[],
  items: CollectionMembershipRecord[],
): Promise<boolean> => {
  if (collections.length === 0) return Promise.resolve(true);

  return enqueue(() =>
    withTransaction<boolean>(
      [COLLECTIONS_STORE, COLLECTION_ITEMS_STORE],
      'readwrite',
      async (transaction) => {
        const colStore = transaction.objectStore(COLLECTIONS_STORE);
        const itemsStore = transaction.objectStore(COLLECTION_ITEMS_STORE);

        for (const col of collections) {
          colStore.put(
            normalizeCollectionRecord({
              ...col,
              visibility: 'private',
              publicSlug: null,
            }),
          );
        }

        for (const item of items) {
          itemsStore.put(normalizeMembershipRecord(item));
        }

        return true;
      },
    ),
  ).then((res) => {
    if (res) notifyCollectionsUpdated();
    return Boolean(res);
  });
};

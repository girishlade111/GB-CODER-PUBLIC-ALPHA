import type { UnifiedTemplateDescriptor } from './templateTypes';

export const REMOTE_CACHE_DB_NAME = 'gb-coder-template-cache-v1';
export const REMOTE_CACHE_STORE = 'archives';
export const REMOTE_CACHE_DB_VERSION = 1;
export const REMOTE_CATALOG_STORAGE_KEY = 'gb-coder:remote-catalog-cache-v1';

export const MAX_CACHED_TEMPLATES = 40;
export const MAX_CACHE_BYTES = 25 * 1024 * 1024; // 25 MB archive cache ceiling

export interface CachedTemplateArchiveRecord {
  cacheKey: string;
  templateId: string;
  version: string;
  sha256: string;
  archiveSize: number;
  bytes: ArrayBuffer;
  cachedAt: number;
  lastAccessedAt: number;
}

export interface RemoteCacheSummaryItem {
  cacheKey: string;
  templateId: string;
  version: string;
  sha256: string;
  archiveSize: number;
  cachedAt: number;
  lastAccessedAt: number;
}

export interface RemoteCacheStats {
  entryCount: number;
  totalBytes: number;
  maxEntries: number;
  maxBytes: number;
  backend: 'indexeddb' | 'memory';
}

const memoryFallbackCache = new Map<string, CachedTemplateArchiveRecord>();

export function buildTemplateCacheKey(templateId: string, version: string, sha256: string): string {
  return `${templateId}@${version}:${sha256.toLowerCase()}`;
}

function hasIndexedDB(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

async function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(REMOTE_CACHE_DB_NAME, REMOTE_CACHE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(REMOTE_CACHE_STORE)) {
        const store = db.createObjectStore(REMOTE_CACHE_STORE, { keyPath: 'cacheKey' });
        store.createIndex('templateId', 'templateId', { unique: false });
        store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open template cache database'));
  });
}

function cloneToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function evictMemoryIfNeeded(incomingBytes: number): void {
  let totalBytes = 0;
  for (const item of memoryFallbackCache.values()) {
    totalBytes += item.archiveSize;
  }
  if (memoryFallbackCache.size < MAX_CACHED_TEMPLATES && totalBytes + incomingBytes <= MAX_CACHE_BYTES) {
    return;
  }
  const sorted = [...memoryFallbackCache.values()].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
  for (const candidate of sorted) {
    if (memoryFallbackCache.size < MAX_CACHED_TEMPLATES && totalBytes + incomingBytes <= MAX_CACHE_BYTES) {
      break;
    }
    memoryFallbackCache.delete(candidate.cacheKey);
    totalBytes -= candidate.archiveSize;
  }
}

async function readAllDbRecords(db: IDBDatabase): Promise<CachedTemplateArchiveRecord[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(REMOTE_CACHE_STORE, 'readonly');
    const store = tx.objectStore(REMOTE_CACHE_STORE);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as CachedTemplateArchiveRecord[]) || []);
    req.onerror = () => reject(req.error || new Error('Failed to read template cache entries'));
  });
}

export async function getCachedTemplateArchive(
  templateId: string,
  version: string,
  sha256: string,
): Promise<Uint8Array | null> {
  const cacheKey = buildTemplateCacheKey(templateId, version, sha256);

  if (!hasIndexedDB()) {
    const hit = memoryFallbackCache.get(cacheKey);
    if (!hit) return null;
    hit.lastAccessedAt = Date.now();
    return new Uint8Array(hit.bytes);
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openCacheDb();
    const record = await new Promise<CachedTemplateArchiveRecord | undefined>((resolve, reject) => {
      const tx = db!.transaction(REMOTE_CACHE_STORE, 'readwrite');
      const store = tx.objectStore(REMOTE_CACHE_STORE);
      const req = store.get(cacheKey);
      let loadedRecord: CachedTemplateArchiveRecord | undefined;
      req.onsuccess = () => {
        const res = req.result as CachedTemplateArchiveRecord | undefined;
        loadedRecord = res;
        if (res) {
          res.lastAccessedAt = Date.now();
          store.put(res);
        }
      };
      req.onerror = () => reject(req.error || new Error('Failed to read cached archive'));
      tx.oncomplete = () => resolve(loadedRecord);
      tx.onerror = () => reject(tx.error || new Error('Failed to commit cache access timestamp'));
    });

    if (!record || !(record.bytes instanceof ArrayBuffer)) {
      return null;
    }
    return new Uint8Array(record.bytes);
  } catch {
    const hit = memoryFallbackCache.get(cacheKey);
    return hit ? new Uint8Array(hit.bytes) : null;
  } finally {
    db?.close();
  }
}

/**
 * Finds the most recently cached archive for a template ID regardless of version,
 * used when offline or when network refresh fails after initial caching.
 */
export async function findOfflineCachedArchiveByTemplateId(
  templateId: string,
): Promise<{ version: string; sha256: string; bytes: Uint8Array } | null> {
  if (!hasIndexedDB()) {
    const matches = [...memoryFallbackCache.values()]
      .filter((r) => r.templateId === templateId)
      .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
    const top = matches[0];
    if (!top) return null;
    top.lastAccessedAt = Date.now();
    return { version: top.version, sha256: top.sha256, bytes: new Uint8Array(top.bytes) };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openCacheDb();
    const records = await readAllDbRecords(db);
    const matches = records
      .filter((r) => r.templateId === templateId && r.bytes instanceof ArrayBuffer)
      .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
    const top = matches[0];
    if (!top) return null;
    return { version: top.version, sha256: top.sha256, bytes: new Uint8Array(top.bytes) };
  } catch {
    const hit = [...memoryFallbackCache.values()].find((r) => r.templateId === templateId);
    return hit ? { version: hit.version, sha256: hit.sha256, bytes: new Uint8Array(hit.bytes) } : null;
  } finally {
    db?.close();
  }
}

export async function putCachedTemplateArchive(options: {
  templateId: string;
  version: string;
  sha256: string;
  bytes: Uint8Array;
}): Promise<void> {
  const { templateId, version, sha256, bytes } = options;
  if (bytes.byteLength > MAX_CACHE_BYTES) {
    return;
  }
  const now = Date.now();
  const record: CachedTemplateArchiveRecord = {
    cacheKey: buildTemplateCacheKey(templateId, version, sha256),
    templateId,
    version,
    sha256: sha256.toLowerCase(),
    archiveSize: bytes.byteLength,
    bytes: cloneToArrayBuffer(bytes),
    cachedAt: now,
    lastAccessedAt: now,
  };

  if (!hasIndexedDB()) {
    memoryFallbackCache.delete(record.cacheKey);
    evictMemoryIfNeeded(record.archiveSize);
    memoryFallbackCache.set(record.cacheKey, record);
    return;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openCacheDb();
    const existing = await readAllDbRecords(db);
    const remaining = existing.filter((r) => r.cacheKey !== record.cacheKey);
    let totalBytes = remaining.reduce((sum, item) => sum + (item.archiveSize || 0), 0);

    const toDelete: string[] = [];
    if (remaining.length >= MAX_CACHED_TEMPLATES || totalBytes + record.archiveSize > MAX_CACHE_BYTES) {
      const sorted = [...remaining].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      let currentCount = remaining.length;
      for (const candidate of sorted) {
        if (currentCount < MAX_CACHED_TEMPLATES && totalBytes + record.archiveSize <= MAX_CACHE_BYTES) {
          break;
        }
        toDelete.push(candidate.cacheKey);
        currentCount -= 1;
        totalBytes -= candidate.archiveSize || 0;
      }
    }

    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(REMOTE_CACHE_STORE, 'readwrite');
      const store = tx.objectStore(REMOTE_CACHE_STORE);
      for (const delKey of toDelete) {
        store.delete(delKey);
      }
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to store template archive'));
    });
  } catch (err) {
    // On QuotaExceededError, attempt one aggressive LRU prune of half the cache before degrading to memory
    const isQuotaError =
      err instanceof DOMException &&
      (err.name === 'QuotaExceededError' || err.code === 22);
    if (isQuotaError && db) {
      try {
        const all = await readAllDbRecords(db);
        const oldestHalf = [...all]
          .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt)
          .slice(0, Math.max(1, Math.ceil(all.length / 2)));
        await new Promise<void>((resolve, reject) => {
          const tx = db!.transaction(REMOTE_CACHE_STORE, 'readwrite');
          const store = tx.objectStore(REMOTE_CACHE_STORE);
          for (const item of oldestHalf) store.delete(item.cacheKey);
          store.put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error('Quota recovery write failed'));
        });
        return;
      } catch {
        // Fall through to memory fallback with warning
      }
    }
    console.warn('[remoteTemplateCache] Persisting template archive to IndexedDB failed; using memory cache:', err);
    memoryFallbackCache.delete(record.cacheKey);
    evictMemoryIfNeeded(record.archiveSize);
    memoryFallbackCache.set(record.cacheKey, record);
  } finally {
    db?.close();
  }
}

export async function evictCachedTemplate(templateId: string): Promise<number> {
  let removed = 0;
  for (const [key, item] of memoryFallbackCache.entries()) {
    if (item.templateId === templateId) {
      memoryFallbackCache.delete(key);
      removed += 1;
    }
  }

  if (!hasIndexedDB()) return removed;

  let db: IDBDatabase | null = null;
  try {
    db = await openCacheDb();
    const all = await readAllDbRecords(db);
    const keys = all.filter((r) => r.templateId === templateId).map((r) => r.cacheKey);
    if (keys.length === 0) return removed;
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(REMOTE_CACHE_STORE, 'readwrite');
      const store = tx.objectStore(REMOTE_CACHE_STORE);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to evict cached template'));
    });
    return Math.max(removed, keys.length);
  } catch {
    return removed;
  } finally {
    db?.close();
  }
}

export async function clearRemoteTemplateCache(): Promise<void> {
  memoryFallbackCache.clear();
  if (!hasIndexedDB()) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(REMOTE_CACHE_STORE, 'readwrite');
      tx.objectStore(REMOTE_CACHE_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear template cache'));
    });
  } catch {
    // Ignore storage errors
  } finally {
    db?.close();
  }
}

export async function listCachedTemplates(): Promise<RemoteCacheSummaryItem[]> {
  if (!hasIndexedDB()) {
    return [...memoryFallbackCache.values()].map(
      ({ bytes: _unused, ...meta }) => meta,
    );
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openCacheDb();
    const all = await readAllDbRecords(db);
    return all.map(({ bytes: _unused, ...meta }) => meta);
  } catch {
    return [...memoryFallbackCache.values()].map(({ bytes: _unused, ...meta }) => meta);
  } finally {
    db?.close();
  }
}

export async function getRemoteCacheStats(): Promise<RemoteCacheStats> {
  const entries = await listCachedTemplates();
  const totalBytes = entries.reduce((sum, item) => sum + (item.archiveSize || 0), 0);
  return {
    entryCount: entries.length,
    totalBytes,
    maxEntries: MAX_CACHED_TEMPLATES,
    maxBytes: MAX_CACHE_BYTES,
    backend: hasIndexedDB() ? 'indexeddb' : 'memory',
  };
}

export function saveCachedRemoteCatalog(descriptors: UnifiedTemplateDescriptor[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      REMOTE_CATALOG_STORAGE_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        descriptors,
      }),
    );
  } catch {
    // Ignore quota failures
  }
}

export function loadCachedRemoteCatalog(): UnifiedTemplateDescriptor[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(REMOTE_CATALOG_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { descriptors?: UnifiedTemplateDescriptor[] };
    return Array.isArray(parsed?.descriptors) ? parsed.descriptors : [];
  } catch {
    return [];
  }
}

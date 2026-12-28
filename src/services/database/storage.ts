import {
  DatabaseError,
  type DatabaseHistoryEntry,
  type DatabaseRecordMeta,
  type DatabaseSnapshotRecord,
} from './contracts';
import { MAX_HISTORY_ENTRIES } from './manifest';

/**
 * Project-Scoped IndexedDB Persistence Store for MR-11.
 *
 * Isolates databases, binary payloads, snapshots, and query history per `projectId`.
 * Falls back cleanly to in-memory Maps with explicit warning if IndexedDB is unavailable
 * (e.g. headless Node unit tests or restricted private browsing).
 */

const IDB_NAME = 'gb-coder-databases-v1';
const IDB_VERSION = 1;
const STORE_META = 'db_meta';
const STORE_BLOBS = 'db_blobs';
const STORE_SNAPSHOTS = 'db_snapshots';
const STORE_HISTORY = 'db_history';
const STORE_MIGRATIONS = 'db_migrations';

export interface MigrationAppliedRecord {
  key: string; // `${databaseId}:${migrationId}`
  databaseId: string;
  projectId: string;
  migrationId: string;
  checksum?: string;
  appliedAt: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function estimateStorageQuota(): Promise<{ quotaBytes?: number; usageBytes?: number }> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      return { quotaBytes: est.quota, usageBytes: est.usage };
    }
  } catch {
    // Ignore estimate failure
  }
  return {};
}

export async function isOpfsAvailable(): Promise<boolean> {
  try {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.storage && typeof navigator.storage.getDirectory === 'function')
    );
  } catch {
    return false;
  }
}

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function mapQuotaError(err: unknown): DatabaseError {
  const msg = err instanceof Error ? err.message : String(err);
  if (/quota|storage.*full|QuotaExceededError/i.test(msg)) {
    return new DatabaseError(
      'Browser storage quota exceeded. Delete unused snapshots or export and remove old databases.',
      'DB_QUOTA_EXCEEDED',
      { recoverable: true, cause: err },
    );
  }
  return new DatabaseError(msg, 'DB_QUERY_FAILED', { recoverable: true, cause: err });
}

export class DatabasePersistenceStore {
  private idbPromise: Promise<IDBDatabase> | null = null;
  private memMeta = new Map<string, DatabaseRecordMeta>();
  private memBlobs = new Map<string, Uint8Array>();
  private memSnapshots = new Map<string, DatabaseSnapshotRecord>();
  private memHistory: DatabaseHistoryEntry[] = [];
  private memMigrations = new Map<string, MigrationAppliedRecord>();

  private openIdb(): Promise<IDBDatabase> {
    if (this.idbPromise) return this.idbPromise;
    this.idbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          const s = db.createObjectStore(STORE_META, { keyPath: 'id' });
          s.createIndex('projectId', 'projectId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          const s = db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
          s.createIndex('databaseId', 'databaseId', { unique: false });
          s.createIndex('projectId', 'projectId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_HISTORY)) {
          const s = db.createObjectStore(STORE_HISTORY, { keyPath: 'id' });
          s.createIndex('projectId', 'projectId', { unique: false });
          s.createIndex('databaseId', 'databaseId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_MIGRATIONS)) {
          const s = db.createObjectStore(STORE_MIGRATIONS, { keyPath: 'key' });
          s.createIndex('databaseId', 'databaseId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.idbPromise = null;
        reject(req.error || new Error('Failed to open IndexedDB.'));
      };
    });
    return this.idbPromise;
  }

  private async runTx<T>(
    storeName: string,
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.openIdb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(mapQuotaError(req.error));
      tx.onerror = () => reject(mapQuotaError(tx.error));
      tx.onabort = () => reject(mapQuotaError(tx.error || new Error('IndexedDB transaction aborted.')));
    });
  }

  public async saveMeta(meta: DatabaseRecordMeta): Promise<void> {
    if (!isIndexedDbAvailable()) {
      this.memMeta.set(meta.id, { ...meta });
      return;
    }
    await this.runTx(STORE_META, 'readwrite', (s) => s.put(meta));
  }

  public async listMetaByProject(projectId: string): Promise<DatabaseRecordMeta[]> {
    if (!isIndexedDbAvailable()) {
      return [...this.memMeta.values()]
        .filter((m) => m.projectId === projectId)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }
    const db = await this.openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const idx = tx.objectStore(STORE_META).index('projectId');
      const req = idx.getAll(IDBKeyRange.only(projectId));
      req.onsuccess = () => {
        const list = ((req.result || []) as DatabaseRecordMeta[]).sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(list);
      };
      req.onerror = () => reject(mapQuotaError(req.error));
    });
  }

  public async getMeta(id: string): Promise<DatabaseRecordMeta | null> {
    if (!isIndexedDbAvailable()) return this.memMeta.get(id) ?? null;
    const res = await this.runTx<DatabaseRecordMeta | undefined>(STORE_META, 'readonly', (s) => s.get(id));
    return res ?? null;
  }

  public async deleteMeta(id: string): Promise<void> {
    if (!isIndexedDbAvailable()) {
      this.memMeta.delete(id);
      this.memBlobs.delete(id);
      return;
    }
    await this.runTx(STORE_META, 'readwrite', (s) => s.delete(id));
    await this.runTx(STORE_BLOBS, 'readwrite', (s) => s.delete(id));
  }

  public async saveBinaryBlob(id: string, bytes: Uint8Array): Promise<void> {
    const copy = new Uint8Array(bytes);
    if (!isIndexedDbAvailable()) {
      this.memBlobs.set(id, copy);
      return;
    }
    await this.runTx(STORE_BLOBS, 'readwrite', (s) =>
      s.put({ id, bytes: copy, updatedAt: Date.now() }),
    );
  }

  public async loadBinaryBlob(id: string): Promise<Uint8Array | null> {
    if (!isIndexedDbAvailable()) {
      const b = this.memBlobs.get(id);
      return b ? new Uint8Array(b) : null;
    }
    const rec = await this.runTx<{ id: string; bytes: Uint8Array | ArrayBuffer } | undefined>(
      STORE_BLOBS,
      'readonly',
      (s) => s.get(id),
    );
    if (!rec || !rec.bytes) return null;
    return rec.bytes instanceof Uint8Array ? new Uint8Array(rec.bytes) : new Uint8Array(rec.bytes);
  }

  public async saveSnapshot(snap: DatabaseSnapshotRecord): Promise<void> {
    if (!isIndexedDbAvailable()) {
      this.memSnapshots.set(snap.id, { ...snap });
      return;
    }
    await this.runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.put(snap));
  }

  public async listSnapshots(databaseId: string): Promise<DatabaseSnapshotRecord[]> {
    if (!isIndexedDbAvailable()) {
      return [...this.memSnapshots.values()]
        .filter((s) => s.databaseId === databaseId)
        .sort((a, b) => b.createdAt - a.createdAt);
    }
    const db = await this.openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const idx = tx.objectStore(STORE_SNAPSHOTS).index('databaseId');
      const req = idx.getAll(IDBKeyRange.only(databaseId));
      req.onsuccess = () => {
        resolve(((req.result || []) as DatabaseSnapshotRecord[]).sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(mapQuotaError(req.error));
    });
  }

  public async getSnapshot(id: string): Promise<DatabaseSnapshotRecord | null> {
    if (!isIndexedDbAvailable()) return this.memSnapshots.get(id) ?? null;
    const res = await this.runTx<DatabaseSnapshotRecord | undefined>(STORE_SNAPSHOTS, 'readonly', (s) => s.get(id));
    return res ?? null;
  }

  public async deleteSnapshot(id: string): Promise<void> {
    if (!isIndexedDbAvailable()) {
      this.memSnapshots.delete(id);
      return;
    }
    await this.runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.delete(id));
  }

  public async appendHistory(entry: DatabaseHistoryEntry): Promise<void> {
    if (!isIndexedDbAvailable()) {
      this.memHistory.unshift(entry);
      if (this.memHistory.length > MAX_HISTORY_ENTRIES) this.memHistory.length = MAX_HISTORY_ENTRIES;
      return;
    }
    await this.runTx(STORE_HISTORY, 'readwrite', (s) => s.put(entry));
  }

  public async listHistory(projectId: string, databaseId?: string): Promise<DatabaseHistoryEntry[]> {
    let rows: DatabaseHistoryEntry[];
    if (!isIndexedDbAvailable()) {
      rows = this.memHistory.filter((h) => h.projectId === projectId);
    } else {
      const db = await this.openIdb();
      rows = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_HISTORY, 'readonly');
        const idx = tx.objectStore(STORE_HISTORY).index('projectId');
        const req = idx.getAll(IDBKeyRange.only(projectId));
        req.onsuccess = () => resolve((req.result || []) as DatabaseHistoryEntry[]);
        req.onerror = () => reject(mapQuotaError(req.error));
      });
    }
    if (databaseId) rows = rows.filter((h) => h.databaseId === databaseId);
    return rows.sort((a, b) => b.executedAt - a.executedAt).slice(0, MAX_HISTORY_ENTRIES);
  }

  public async recordMigration(rec: MigrationAppliedRecord): Promise<void> {
    if (!isIndexedDbAvailable()) {
      this.memMigrations.set(rec.key, { ...rec });
      return;
    }
    await this.runTx(STORE_MIGRATIONS, 'readwrite', (s) => s.put(rec));
  }

  public async listMigrations(databaseId: string): Promise<MigrationAppliedRecord[]> {
    if (!isIndexedDbAvailable()) {
      return [...this.memMigrations.values()].filter((m) => m.databaseId === databaseId);
    }
    const db = await this.openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_MIGRATIONS, 'readonly');
      const idx = tx.objectStore(STORE_MIGRATIONS).index('databaseId');
      const req = idx.getAll(IDBKeyRange.only(databaseId));
      req.onsuccess = () => resolve((req.result || []) as MigrationAppliedRecord[]);
      req.onerror = () => reject(mapQuotaError(req.error));
    });
  }

  public async deleteDatabaseArtifacts(databaseId: string): Promise<void> {
    await this.deleteMeta(databaseId);
    const snaps = await this.listSnapshots(databaseId);
    for (const sn of snaps) await this.deleteSnapshot(sn.id);
    if (!isIndexedDbAvailable()) {
      for (const [k, v] of this.memMigrations.entries()) {
        if (v.databaseId === databaseId) this.memMigrations.delete(k);
      }
      this.memHistory = this.memHistory.filter((h) => h.databaseId !== databaseId);
      return;
    }
    const db = await this.openIdb();
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_MIGRATIONS, 'readwrite');
        const store = tx.objectStore(STORE_MIGRATIONS);
        const idx = store.index('databaseId');
        const req = idx.openCursor(IDBKeyRange.only(databaseId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
        req.onerror = () => reject(mapQuotaError(req.error));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(mapQuotaError(tx.error));
        tx.onabort = () => reject(mapQuotaError(tx.error || new Error('Failed to delete migration records.')));
      }),
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_HISTORY, 'readwrite');
        const store = tx.objectStore(STORE_HISTORY);
        const idx = store.index('databaseId');
        const req = idx.openCursor(IDBKeyRange.only(databaseId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
        req.onerror = () => reject(mapQuotaError(req.error));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(mapQuotaError(tx.error));
        tx.onabort = () => reject(mapQuotaError(tx.error || new Error('Failed to delete query history.')));
      }),
    ]);
  }

  public static encodeBytes = bytesToBase64;
  public static decodeBytes = base64ToBytes;
}

export const defaultDatabasePersistenceStore = new DatabasePersistenceStore();

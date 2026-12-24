/**
 * Read-only Storage Accounting Service (Issue #58 / Phase 11A).
 *
 * Design invariants:
 * - Strictly read-only: never modifies, creates, or deletes any database or cache.
 * - Uses `indexedDB.databases()` before opening any database so missing DBs are
 *   never created accidentally during inspection.
 * - Never returns or logs private record contents, tokens, or file bodies.
 * - Distinguishes logical record sizes from `navigator.storage.estimate()`.
 * - Deduplicates content-addressed checkpoint blobs (counts shared blobs once).
 * - Inspects only known application-owned CacheStorage namespaces with bounded
 *   concurrency and memory limits. Never treats unknown/opaque sizes as zero.
 */
import { isGBCoderCacheName, isGBCoderStaleShellCache } from '../../utils/chunkRecovery';
import { RUNTIME_ASSET_CACHE_NAME, runtimeCacheManager } from '../runtime/runtimeCacheManager';
import {
  isPersistenceSupported,
  isStoragePersisted,
  loadStoragePreferences,
  type StorageEstimateResult,
} from '../storagePersistenceService';

export type StorageBucket = 'permanent' | 'disposable-cache' | 'unverified';

export type StorageMeasurementStatus = 'measured' | 'estimated' | 'partial' | 'unknown' | 'unavailable';

export type StorageCategoryId =
  | 'project-files'
  | 'checkpoints'
  | 'legacy-snapshots'
  | 'collections'
  | 'local-databases'
  | 'workspace-metadata'
  | 'audit-history'
  | 'editor-conflicts'
  | 'legacy-workspace'
  | 'runtime-assets'
  | 'template-cache'
  | 'app-shell-cache'
  | 'app-chunks-cache'
  | 'cdn-cache'
  | 'fonts-images-cache'
  | 'other-app-storage';

export interface StorageCategorySummary {
  id: StorageCategoryId;
  label: string;
  bucket: StorageBucket;
  description: string;
  status: StorageMeasurementStatus;
  logicalBytes: number | null;
  entryCount: number;
  unknownSizeCount: number;
  protectedByDefault: boolean;
  note?: string;
}

export interface ProjectStorageBreakdown {
  projectId: string;
  projectName: string;
  fileCount: number;
  fileLogicalBytes: number;
  checkpointCount: number;
  checkpointLogicalReferenceBytes: number;
  databaseCount: number;
  databaseLogicalBytes: number;
  auditRunCount: number;
  auditLogicalBytes: number;
}

export interface CheckpointDeduplicationSummary {
  available: boolean;
  checkpointCount: number;
  logicalReferenceBytes: number;
  uniqueBlobCount: number;
  uniqueBlobBytes: number;
  sharedBlobCount: number;
  sharedBlobBytes: number;
  crossProjectSharedBlobCount: number;
  dedupSavedBytes: number;
}

export interface CacheEntryDescriptor {
  /** Stable unique ID combining cacheName and requestUrl. */
  entryId: string;
  cacheName: string;
  requestUrl: string;
  displayLabel: string;
  category: StorageCategoryId;
  sizeBytes: number | null;
  sizeStatus: 'exact' | 'header' | 'unknown';
  isOpaque: boolean;
  isProtected: boolean;
  protectionReason?: string;
  affectedCapability: string;
  runtimeId?: string;
  runtimeVersion?: string;
  integrityVerified?: boolean;
}

export interface StorageBrowserEstimate {
  supported: boolean;
  persisted: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
  remainingBytes: number | null;
  percentUsed: number | null;
  thresholdPercent: number;
  isNearQuota: boolean;
  isEstimate: true;
  unavailableReason?: string;
}

export interface StorageFootprintReport {
  measuredAt: number;
  cancelled: boolean;
  browserEstimate: StorageBrowserEstimate;
  categories: StorageCategorySummary[];
  projects: ProjectStorageBreakdown[];
  checkpointDeduplication: CheckpointDeduplicationSummary;
  cacheEntries: CacheEntryDescriptor[];
  totals: {
    permanentLogicalBytes: number;
    disposableKnownCacheBytes: number;
    unknownSizeCacheEntries: number;
    totalMeasuredLogicalBytes: number;
  };
  limitations: string[];
  disclosures: string[];
}

export interface StorageScanOptions {
  signal?: AbortSignal;
  /** Maximum number of concurrent CacheStorage entry inspections (default: 4). */
  cacheConcurrency?: number;
  /** Maximum bytes allowed when reading a non-opaque response lacking Content-Length (default: 2 MB). */
  maxBodyInspectBytes?: number;
  /** Optional runtime IDs currently in active use (protected from cleanup). */
  activeRuntimeIds?: ReadonlySet<string>;
  /** Override for tests: list existing IndexedDB database names without creating any. */
  listIndexedDbNames?: () => Promise<string[] | null>;
  /** Override for tests: custom CacheStorage instance. */
  cacheStorage?: CacheStorage | null;
  /** Override for tests: custom localStorage-like object. */
  localStorageLike?: Pick<Storage, 'length' | 'key' | 'getItem'> | null;
  /** Override for tests: custom StorageManager estimate. */
  estimateOverride?: StorageEstimateResult | null;
}

export const KNOWN_APP_INDEXED_DBS = {
  projects: 'gb-coder-projects-db',
  checkpoints: 'gb-coder-checkpoints',
  databases: 'gb-coder-databases-v1',
  collections: 'gb-coder-collections-db',
  workspace: 'gb-coder-workspace',
  conflicts: 'gb-coder-editor-conflicts',
  templateCache: 'gb-coder-template-cache-v1',
} as const;

const KNOWN_LOCAL_STORAGE_PREFIXES = ['gb-coder-', 'gb-coder:', 'gbcoder_'] as const;

const LEGACY_SNAPSHOT_KEYS = new Set(['gbcoder_snapshots', 'gbcoder_autosave_current']);
const LEGACY_SNAPSHOT_BACKUP_PREFIX = 'gbcoder_autosave_backup_';
const AUDIT_KEYS = new Set(['gb-coder-audit-history-v1', 'gb-coder-audit-settings-v1']);

const DEFAULT_CACHE_CONCURRENCY = 4;
const DEFAULT_MAX_BODY_INSPECT_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_ENTRIES_PER_CACHE = 250;

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8Bytes(str: string): number {
  if (!str) return 0;
  if (textEncoder) return textEncoder.encode(str).byteLength;
  return str.length;
}

function utf16Bytes(str: string): number {
  return str.length * 2;
}

function base64DecodedBytes(b64: string): number {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function binaryByteLength(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Uint8Array) return val.byteLength;
  if (typeof ArrayBuffer !== 'undefined' && val instanceof ArrayBuffer) return val.byteLength;
  if (ArrayBuffer.isView(val)) return val.byteLength;
  return 0;
}

/** Estimates logical JSON-serialized byte length without retaining the payload string. */
function structuredLogicalBytes(val: unknown): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'string') return utf8Bytes(val);
  if (typeof val === 'number' || typeof val === 'boolean') return 8;
  const bin = binaryByteLength(val);
  if (bin > 0) return bin;
  try {
    return utf8Bytes(JSON.stringify(val));
  } catch {
    return 0;
  }
}

export function isKnownAppLocalStorageKey(key: string): boolean {
  return KNOWN_LOCAL_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function isKnownAppCacheName(name: string): boolean {
  return name === RUNTIME_ASSET_CACHE_NAME || isGBCoderCacheName(name);
}

export function classifyCacheCategory(cacheName: string): {
  category: StorageCategoryId;
  affectedCapability: string;
  isShell: boolean;
} {
  if (cacheName === RUNTIME_ASSET_CACHE_NAME) {
    return {
      category: 'runtime-assets',
      affectedCapability: 'Offline database WASM runtimes (SQLite, PGlite, DuckDB). Removing requires re-downloading from pinned CDN.',
      isShell: false,
    };
  }
  if (cacheName.startsWith('workbox-precache')) {
    return {
      category: 'app-shell-cache',
      affectedCapability: 'Active service worker application shell required for cold offline startup.',
      isShell: true,
    };
  }
  if (cacheName === 'gbcoder-app-chunks-cache' || isGBCoderStaleShellCache(cacheName)) {
    return {
      category: 'app-chunks-cache',
      affectedCapability: 'Cached lazy editor, compiler, and UI chunks (e.g. Monaco). Removing requires network access on next cold open.',
      isShell: false,
    };
  }
  if (
    cacheName === 'gbcoder-cdn-jsdelivr-cache' ||
    cacheName === 'gbcoder-unpkg-cache' ||
    cacheName === 'gbcoder-esm-sh-cache'
  ) {
    return {
      category: 'cdn-cache',
      affectedCapability: 'Cached third-party ESM/CDN modules used by database loaders, compilers, or preview projects.',
      isShell: false,
    };
  }
  return {
    category: 'fonts-images-cache',
    affectedCapability: 'Cached fonts or images. Removing only affects visual assets while offline.',
    isShell: false,
  };
}

function makeCacheDisplayLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const tail = parts.slice(-2).join('/') || parsed.pathname;
    return `${parsed.host}/${tail}`;
  } catch {
    return url.slice(0, 96);
  }
}

async function defaultListIndexedDbNames(): Promise<string[] | null> {
  if (typeof indexedDB === 'undefined' || !indexedDB) return null;
  if (typeof (indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> }).databases !== 'function') {
    return null;
  }
  try {
    const list = await (indexedDB as IDBFactory & { databases: () => Promise<Array<{ name?: string }>> }).databases();
    return list
      .map((entry) => entry.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
  } catch {
    return null;
  }
}

function openExistingDbReadOnly(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      // Open without specifying a version so we never trigger an accidental upgrade.
      const req = indexedDB.open(name);
      req.onsuccess = () => finish(req.result);
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
      req.onupgradeneeded = () => {
        // Safety net: abort immediately if a race removed the DB between databases() and open().
        try {
          req.transaction?.abort();
        } catch {
          // ignore
        }
        finish(null);
      };
    } catch {
      finish(null);
    }
  });
}

function readAllFromStore<T>(
  db: IDBDatabase,
  storeName: string,
): Promise<T[] | null> {
  if (!db.objectStoreNames.contains(storeName)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result ?? []) as T[]);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results: R[] = [];
  let index = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));

  async function next(): Promise<void> {
    while (index < items.length) {
      if (signal?.aborted) return;
      const current = index++;
      results[current] = await worker(items[current]);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

async function measureBrowserEstimate(
  override?: StorageEstimateResult | null,
): Promise<StorageBrowserEstimate> {
  const prefs = loadStoragePreferences();
  const thresholdPercent = prefs.quotaWarningThresholdPercent;
  const persisted = isPersistenceSupported() ? await isStoragePersisted() : false;

  if (override !== undefined) {
    if (!override) {
      return {
        supported: false,
        persisted,
        usageBytes: null,
        quotaBytes: null,
        remainingBytes: null,
        percentUsed: null,
        thresholdPercent,
        isNearQuota: false,
        isEstimate: true,
        unavailableReason: 'navigator.storage.estimate() is unavailable in this browser.',
      };
    }
    const isNearQuota = override.quota > 0 && override.percentUsed >= thresholdPercent;
    return {
      supported: true,
      persisted,
      usageBytes: override.usage,
      quotaBytes: override.quota,
      remainingBytes: override.availableBytes,
      percentUsed: override.percentUsed,
      thresholdPercent,
      isNearQuota,
      isEstimate: true,
    };
  }

  if (
    typeof navigator === 'undefined' ||
    typeof navigator.storage === 'undefined' ||
    typeof navigator.storage.estimate !== 'function'
  ) {
    return {
      supported: false,
      persisted,
      usageBytes: null,
      quotaBytes: null,
      remainingBytes: null,
      percentUsed: null,
      thresholdPercent,
      isNearQuota: false,
      isEstimate: true,
      unavailableReason: 'navigator.storage.estimate() is not supported in this browser.',
    };
  }

  try {
    const est = await navigator.storage.estimate();
    const usageBytes = typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : null;
    const quotaBytes = typeof est.quota === 'number' && Number.isFinite(est.quota) ? est.quota : null;
    const remainingBytes =
      usageBytes !== null && quotaBytes !== null ? Math.max(0, quotaBytes - usageBytes) : null;
    const percentUsed =
      usageBytes !== null && quotaBytes !== null && quotaBytes > 0
        ? (usageBytes / quotaBytes) * 100
        : null;
    const isNearQuota = percentUsed !== null && percentUsed >= thresholdPercent;
    return {
      supported: true,
      persisted,
      usageBytes,
      quotaBytes,
      remainingBytes,
      percentUsed,
      thresholdPercent,
      isNearQuota,
      isEstimate: true,
    };
  } catch {
    return {
      supported: false,
      persisted,
      usageBytes: null,
      quotaBytes: null,
      remainingBytes: null,
      percentUsed: null,
      thresholdPercent,
      isNearQuota: false,
      isEstimate: true,
      unavailableReason: 'Storage estimate request failed or was restricted.',
    };
  }
}

interface RawProjectRecord {
  id: string;
  name?: string;
  fileCount?: number;
}

interface RawProjectFileRecord {
  projectId: string;
  path?: string;
  content?: string;
  encoding?: string;
}

interface RawCheckpointRecord {
  id: string;
  projectId: string;
  totalLogicalBytes?: number;
  files?: Array<{ hash?: string; sizeBytes?: number }>;
}

interface RawCheckpointBlobRecord {
  hash: string;
  sizeBytes?: number;
  content?: string;
  encoding?: string;
}

interface RawDbMetaRecord {
  id: string;
  projectId: string;
}

interface RawDbBlobRecord {
  id: string;
  bytes?: Uint8Array | ArrayBuffer;
}

interface RawDbSnapshotRecord {
  id: string;
  projectId: string;
  bytes?: Uint8Array | ArrayBuffer;
  sqlDump?: string;
  sizeBytes?: number;
}

interface RawDbHistoryRecord {
  id: string;
  projectId: string;
}

interface RawTemplateCacheRecord {
  archiveSize?: number;
  bytes?: ArrayBuffer | Uint8Array;
}

export async function scanStorageFootprint(
  options: StorageScanOptions = {},
): Promise<StorageFootprintReport> {
  const signal = options.signal;
  const cacheConcurrency = options.cacheConcurrency ?? DEFAULT_CACHE_CONCURRENCY;
  const maxBodyInspectBytes = options.maxBodyInspectBytes ?? DEFAULT_MAX_BODY_INSPECT_BYTES;
  const activeRuntimeIds = options.activeRuntimeIds ?? new Set<string>();
  const limitations: string[] = [
    'Logical record sizes measure payload content lengths and do not equal physical disk usage (IndexedDB framing, SQLite/WAL overhead, compression, and browser eviction metadata are excluded).',
    'Browser usage and quota values from navigator.storage.estimate() are approximate origin-wide estimates and may differ from measured application totals.',
    'Only known GB Coder storage scopes are inspected. Unrelated browser storage on the same origin is never read.',
  ];
  const disclosures: string[] = [];

  const browserEstimate = await measureBrowserEstimate(options.estimateOverride);
  if (!browserEstimate.supported && browserEstimate.unavailableReason) {
    limitations.push(browserEstimate.unavailableReason);
  }

  const projectMap = new Map<string, ProjectStorageBreakdown>();
  const ensureProject = (projectId: string, name?: string): ProjectStorageBreakdown => {
    let row = projectMap.get(projectId);
    if (!row) {
      row = {
        projectId,
        projectName: name || projectId,
        fileCount: 0,
        fileLogicalBytes: 0,
        checkpointCount: 0,
        checkpointLogicalReferenceBytes: 0,
        databaseCount: 0,
        databaseLogicalBytes: 0,
        auditRunCount: 0,
        auditLogicalBytes: 0,
      };
      projectMap.set(projectId, row);
    } else if (name && row.projectName === projectId) {
      row.projectName = name;
    }
    return row;
  };

  const categories: StorageCategorySummary[] = [];
  const checkpointDeduplication: CheckpointDeduplicationSummary = {
    available: false,
    checkpointCount: 0,
    logicalReferenceBytes: 0,
    uniqueBlobCount: 0,
    uniqueBlobBytes: 0,
    sharedBlobCount: 0,
    sharedBlobBytes: 0,
    crossProjectSharedBlobCount: 0,
    dedupSavedBytes: 0,
  };

  // 1. Inspect existing IndexedDB databases without creating missing ones.
  const dbList = options.listIndexedDbNames
    ? await options.listIndexedDbNames()
    : await defaultListIndexedDbNames();

  const existingDbSet = dbList ? new Set(dbList) : null;
  if (!existingDbSet) {
    limitations.push(
      'indexedDB.databases() is unavailable in this browser; IndexedDB stores were not opened to avoid creating empty databases.',
    );
  }

  const checkDbExists = (name: string): boolean => Boolean(existingDbSet && existingDbSet.has(name));

  // 1a. Projects & projectFiles
  if (!existingDbSet) {
    categories.push({
      id: 'project-files',
      label: 'Project Files',
      bucket: 'permanent',
      description: 'Authored project metadata and files stored in gb-coder-projects-db.',
      status: 'unknown',
      logicalBytes: null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
      note: 'Cannot enumerate IndexedDB databases safely without indexedDB.databases().',
    });
  } else if (!checkDbExists(KNOWN_APP_INDEXED_DBS.projects)) {
    categories.push({
      id: 'project-files',
      label: 'Project Files',
      bucket: 'permanent',
      description: 'Authored project metadata and files stored in gb-coder-projects-db.',
      status: 'measured',
      logicalBytes: 0,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
      note: 'Database not yet created (no saved projects).',
    });
  } else if (!signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.projects);
    if (db) {
      try {
        const projects = (await readAllFromStore<RawProjectRecord>(db, 'projects')) ?? [];
        const files = (await readAllFromStore<RawProjectFileRecord>(db, 'projectFiles')) ?? [];
        let totalBytes = 0;
        for (const p of projects) {
          if (p?.id) {
            ensureProject(p.id, p.name);
            totalBytes += structuredLogicalBytes(p);
          }
        }
        for (const f of files) {
          if (!f?.projectId) continue;
          const contentBytes =
            typeof f.content === 'string'
              ? f.encoding === 'base64'
                ? base64DecodedBytes(f.content)
                : utf8Bytes(f.content)
              : 0;
          const metaBytes = typeof f.path === 'string' ? utf8Bytes(f.path) : 0;
          const entryBytes = contentBytes + metaBytes;
          totalBytes += entryBytes;
          const row = ensureProject(f.projectId);
          row.fileCount += 1;
          row.fileLogicalBytes += entryBytes;
        }
        categories.push({
          id: 'project-files',
          label: 'Project Files',
          bucket: 'permanent',
          description: 'Authored project metadata and source files in gb-coder-projects-db.',
          status: 'measured',
          logicalBytes: totalBytes,
          entryCount: files.length,
          unknownSizeCount: 0,
          protectedByDefault: true,
          note: `${projects.length} project(s), ${files.length} file record(s).`,
        });
      } finally {
        db.close();
      }
    } else {
      categories.push({
        id: 'project-files',
        label: 'Project Files',
        bucket: 'permanent',
        description: 'Authored project metadata and source files in gb-coder-projects-db.',
        status: 'unavailable',
        logicalBytes: null,
        entryCount: 0,
        unknownSizeCount: 0,
        protectedByDefault: true,
        note: 'Could not open existing project database.',
      });
    }
  }

  // 1b. Checkpoints (content-addressed deduplication!)
  if (!existingDbSet) {
    categories.push({
      id: 'checkpoints',
      label: 'Checkpoints (Deduplicated)',
      bucket: 'permanent',
      description: 'Time Machine checkpoints and content-addressed blobs in gb-coder-checkpoints.',
      status: 'unknown',
      logicalBytes: null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
      note: 'Cannot enumerate IndexedDB databases safely.',
    });
  } else if (!checkDbExists(KNOWN_APP_INDEXED_DBS.checkpoints)) {
    categories.push({
      id: 'checkpoints',
      label: 'Checkpoints (Deduplicated)',
      bucket: 'permanent',
      description: 'Time Machine checkpoints and content-addressed blobs in gb-coder-checkpoints.',
      status: 'measured',
      logicalBytes: 0,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
      note: 'Database not yet created.',
    });
  } else if (!signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.checkpoints);
    if (db) {
      try {
        const records = (await readAllFromStore<RawCheckpointRecord>(db, 'checkpoints')) ?? [];
        const blobs = (await readAllFromStore<RawCheckpointBlobRecord>(db, 'blobs')) ?? [];
        const hashRefCount = new Map<string, number>();
        const hashProjects = new Map<string, Set<string>>();
        let logicalRefBytes = 0;

        for (const rec of records) {
          if (!rec) continue;
          const recLogical = typeof rec.totalLogicalBytes === 'number'
            ? rec.totalLogicalBytes
            : (rec.files ?? []).reduce((acc, f) => acc + (Number(f.sizeBytes) || 0), 0);
          logicalRefBytes += recLogical;
          if (rec.projectId) {
            const pRow = ensureProject(rec.projectId);
            pRow.checkpointCount += 1;
            pRow.checkpointLogicalReferenceBytes += recLogical;
          }
          for (const f of rec.files ?? []) {
            if (!f?.hash) continue;
            hashRefCount.set(f.hash, (hashRefCount.get(f.hash) ?? 0) + 1);
            if (rec.projectId) {
              let set = hashProjects.get(f.hash);
              if (!set) {
                set = new Set<string>();
                hashProjects.set(f.hash, set);
              }
              set.add(rec.projectId);
            }
          }
        }

        let uniqueBlobBytes = 0;
        let sharedBlobCount = 0;
        let sharedBlobBytes = 0;
        let crossProjectSharedBlobCount = 0;
        for (const blob of blobs) {
          if (!blob?.hash) continue;
          const size =
            typeof blob.sizeBytes === 'number'
              ? blob.sizeBytes
              : typeof blob.content === 'string'
                ? blob.encoding === 'base64'
                  ? base64DecodedBytes(blob.content)
                  : utf8Bytes(blob.content)
                : 0;
          uniqueBlobBytes += size;
          const refs = hashRefCount.get(blob.hash) ?? 0;
          if (refs > 1) {
            sharedBlobCount += 1;
            sharedBlobBytes += size;
          }
          if ((hashProjects.get(blob.hash)?.size ?? 0) > 1) {
            crossProjectSharedBlobCount += 1;
          }
        }

        const dedupSavedBytes = Math.max(0, logicalRefBytes - uniqueBlobBytes);
        checkpointDeduplication.available = true;
        checkpointDeduplication.checkpointCount = records.length;
        checkpointDeduplication.logicalReferenceBytes = logicalRefBytes;
        checkpointDeduplication.uniqueBlobCount = blobs.length;
        checkpointDeduplication.uniqueBlobBytes = uniqueBlobBytes;
        checkpointDeduplication.sharedBlobCount = sharedBlobCount;
        checkpointDeduplication.sharedBlobBytes = sharedBlobBytes;
        checkpointDeduplication.crossProjectSharedBlobCount = crossProjectSharedBlobCount;
        checkpointDeduplication.dedupSavedBytes = dedupSavedBytes;

        categories.push({
          id: 'checkpoints',
          label: 'Checkpoints (Deduplicated)',
          bucket: 'permanent',
          description: 'Content-addressed checkpoint blobs counted once in totals.',
          status: 'measured',
          logicalBytes: uniqueBlobBytes,
          entryCount: records.length,
          unknownSizeCount: 0,
          protectedByDefault: true,
          note: `${records.length} checkpoint(s), ${blobs.length} unique blob(s), ${sharedBlobCount} shared (${crossProjectSharedBlobCount} across projects).`,
        });
      } finally {
        db.close();
      }
    } else {
      categories.push({
        id: 'checkpoints',
        label: 'Checkpoints (Deduplicated)',
        bucket: 'permanent',
        description: 'Content-addressed checkpoint blobs in gb-coder-checkpoints.',
        status: 'unavailable',
        logicalBytes: null,
        entryCount: 0,
        unknownSizeCount: 0,
        protectedByDefault: true,
      });
    }
  }

  // 1c. Local databases (gb-coder-databases-v1)
  if (existingDbSet && checkDbExists(KNOWN_APP_INDEXED_DBS.databases) && !signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.databases);
    if (db) {
      try {
        const metas = (await readAllFromStore<RawDbMetaRecord>(db, 'db_meta')) ?? [];
        const blobs = (await readAllFromStore<RawDbBlobRecord>(db, 'db_blobs')) ?? [];
        const snaps = (await readAllFromStore<RawDbSnapshotRecord>(db, 'db_snapshots')) ?? [];
        const history = (await readAllFromStore<RawDbHistoryRecord>(db, 'db_history')) ?? [];
        const migrations = (await readAllFromStore<unknown>(db, 'db_migrations')) ?? [];

        const dbProject = new Map<string, string>();
        let totalBytes = 0;
        for (const m of metas) {
          if (m?.id && m?.projectId) {
            dbProject.set(m.id, m.projectId);
            const sz = structuredLogicalBytes(m);
            totalBytes += sz;
            const row = ensureProject(m.projectId);
            row.databaseCount += 1;
            row.databaseLogicalBytes += sz;
          }
        }
        for (const b of blobs) {
          const sz = binaryByteLength(b?.bytes);
          totalBytes += sz;
          const pid = b?.id ? dbProject.get(b.id) : undefined;
          if (pid) ensureProject(pid).databaseLogicalBytes += sz;
        }
        for (const s of snaps) {
          const sz =
            typeof s?.sizeBytes === 'number'
              ? s.sizeBytes
              : binaryByteLength(s?.bytes) + (typeof s?.sqlDump === 'string' ? utf8Bytes(s.sqlDump) : 0);
          totalBytes += sz;
          if (s?.projectId) ensureProject(s.projectId).databaseLogicalBytes += sz;
        }
        for (const h of history) {
          const sz = structuredLogicalBytes(h);
          totalBytes += sz;
          if (h?.projectId) ensureProject(h.projectId).databaseLogicalBytes += sz;
        }
        for (const mig of migrations) {
          totalBytes += structuredLogicalBytes(mig);
        }

        categories.push({
          id: 'local-databases',
          label: 'Local Databases',
          bucket: 'permanent',
          description: 'SQLite, PGlite, and DuckDB persisted databases, snapshots, and query history.',
          status: 'measured',
          logicalBytes: totalBytes,
          entryCount: metas.length + snaps.length,
          unknownSizeCount: 0,
          protectedByDefault: true,
          note: `${metas.length} database(s), ${snaps.length} DB snapshot(s), ${history.length} history item(s).`,
        });
      } finally {
        db.close();
      }
    }
  } else {
    categories.push({
      id: 'local-databases',
      label: 'Local Databases',
      bucket: 'permanent',
      description: 'SQLite, PGlite, and DuckDB persisted databases, snapshots, and query history.',
      status: existingDbSet ? 'measured' : 'unknown',
      logicalBytes: existingDbSet ? 0 : null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
      note: existingDbSet ? 'No local databases created yet.' : 'Cannot enumerate IndexedDB safely.',
    });
  }

  // 1d. Collections
  if (existingDbSet && checkDbExists(KNOWN_APP_INDEXED_DBS.collections) && !signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.collections);
    if (db) {
      try {
        const cols = (await readAllFromStore<unknown>(db, 'collections')) ?? [];
        const items = (await readAllFromStore<unknown>(db, 'collectionItems')) ?? [];
        const bytes =
          cols.reduce<number>((sum, c) => sum + structuredLogicalBytes(c), 0) +
          items.reduce<number>((sum, i) => sum + structuredLogicalBytes(i), 0);
        categories.push({
          id: 'collections',
          label: 'Collections',
          bucket: 'permanent',
          description: 'Project collection definitions and memberships (references only).',
          status: 'measured',
          logicalBytes: bytes,
          entryCount: cols.length,
          unknownSizeCount: 0,
          protectedByDefault: true,
        });
      } finally {
        db.close();
      }
    }
  } else {
    categories.push({
      id: 'collections',
      label: 'Collections',
      bucket: 'permanent',
      description: 'Project collection definitions and memberships (references only).',
      status: existingDbSet ? 'measured' : 'unknown',
      logicalBytes: existingDbSet ? 0 : null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
    });
  }

  // 1e. Editor conflicts
  if (existingDbSet && checkDbExists(KNOWN_APP_INDEXED_DBS.conflicts) && !signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.conflicts);
    if (db) {
      try {
        const conflicts = (await readAllFromStore<unknown>(db, 'conflicts')) ?? [];
        const bytes = conflicts.reduce<number>((sum, c) => sum + structuredLogicalBytes(c), 0);
        categories.push({
          id: 'editor-conflicts',
          label: 'Conflict Recovery Records',
          bucket: 'permanent',
          description: 'Durable unsaved/external file conflict snapshots in gb-coder-editor-conflicts.',
          status: 'measured',
          logicalBytes: bytes,
          entryCount: conflicts.length,
          unknownSizeCount: 0,
          protectedByDefault: true,
        });
      } finally {
        db.close();
      }
    }
  }

  // 1f. Legacy single-workspace IDB
  if (existingDbSet && checkDbExists(KNOWN_APP_INDEXED_DBS.workspace) && !signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.workspace);
    if (db) {
      try {
        const recs = (await readAllFromStore<unknown>(db, 'vscode')) ?? [];
        const bytes = recs.reduce<number>((sum, r) => sum + structuredLogicalBytes(r), 0);
        categories.push({
          id: 'legacy-workspace',
          label: 'Legacy Single Workspace',
          bucket: 'permanent',
          description: 'Backward-compatible workspace snapshot in gb-coder-workspace.',
          status: 'measured',
          logicalBytes: bytes,
          entryCount: recs.length,
          unknownSizeCount: 0,
          protectedByDefault: true,
        });
      } finally {
        db.close();
      }
    }
  }

  // 1g. Remote template archive cache (disposable IndexedDB cache)
  if (existingDbSet && checkDbExists(KNOWN_APP_INDEXED_DBS.templateCache) && !signal?.aborted) {
    const db = await openExistingDbReadOnly(KNOWN_APP_INDEXED_DBS.templateCache);
    if (db) {
      try {
        const archives = (await readAllFromStore<RawTemplateCacheRecord>(db, 'archives')) ?? [];
        const bytes = archives.reduce<number>(
          (sum, a) => sum + (typeof a?.archiveSize === 'number' ? a.archiveSize : binaryByteLength(a?.bytes)),
          0,
        );
        categories.push({
          id: 'template-cache',
          label: 'Cached Remote Templates',
          bucket: 'disposable-cache',
          description: 'Downloaded remote template ZIP archives in gb-coder-template-cache-v1.',
          status: 'measured',
          logicalBytes: bytes,
          entryCount: archives.length,
          unknownSizeCount: 0,
          protectedByDefault: false,
          note: 'Can be re-downloaded when online. Manage from the Template Library cache controls.',
        });
      } finally {
        db.close();
      }
    }
  } else {
    categories.push({
      id: 'template-cache',
      label: 'Cached Remote Templates',
      bucket: 'disposable-cache',
      description: 'Downloaded remote template ZIP archives in gb-coder-template-cache-v1.',
      status: existingDbSet ? 'measured' : 'unknown',
      logicalBytes: existingDbSet ? 0 : null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: false,
    });
  }

  // 2. Inspect known GB Coder localStorage keys only (never reads unrelated keys).
  const ls =
    options.localStorageLike !== undefined
      ? options.localStorageLike
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;

  let legacySnapBytes = 0;
  let legacySnapCount = 0;
  let auditBytes = 0;
  let auditCount = 0;
  let workspaceMetaBytes = 0;
  let workspaceMetaCount = 0;
  let lsUnavailable = false;

  if (ls) {
    try {
      for (let i = 0; i < ls.length; i++) {
        const key = ls.key(i);
        if (!key || !isKnownAppLocalStorageKey(key)) continue;
        const val = ls.getItem(key) ?? '';
        const size = utf16Bytes(key) + utf16Bytes(val);
        if (LEGACY_SNAPSHOT_KEYS.has(key) || key.startsWith(LEGACY_SNAPSHOT_BACKUP_PREFIX)) {
          legacySnapBytes += size;
          legacySnapCount += 1;
        } else if (AUDIT_KEYS.has(key)) {
          auditBytes += size;
          auditCount += 1;
          if (key === 'gb-coder-audit-history-v1' && val) {
            try {
              const parsed = JSON.parse(val) as Record<string, unknown[]>;
              if (parsed && typeof parsed === 'object') {
                for (const [pid, runs] of Object.entries(parsed)) {
                  if (!Array.isArray(runs)) continue;
                  const pRow = ensureProject(pid);
                  pRow.auditRunCount += runs.length;
                  pRow.auditLogicalBytes += utf16Bytes(JSON.stringify(runs));
                }
              }
            } catch {
              // Ignore malformed audit history payload
            }
          }
        } else {
          workspaceMetaBytes += size;
          workspaceMetaCount += 1;
        }
      }
    } catch {
      lsUnavailable = true;
    }
  } else {
    lsUnavailable = true;
  }

  categories.push({
    id: 'legacy-snapshots',
    label: 'Legacy Snapshots & Autosave',
    bucket: 'permanent',
    description: 'localStorage autosave slots and legacy snapshot history (UTF-16 byte length).',
    status: lsUnavailable ? 'unavailable' : 'measured',
    logicalBytes: lsUnavailable ? null : legacySnapBytes,
    entryCount: legacySnapCount,
    unknownSizeCount: 0,
    protectedByDefault: true,
  });

  categories.push({
    id: 'audit-history',
    label: 'Audit History & Settings',
    bucket: 'permanent',
    description: 'Project-scoped Website Quality Auditor reports and preferences.',
    status: lsUnavailable ? 'unavailable' : 'measured',
    logicalBytes: lsUnavailable ? null : auditBytes,
    entryCount: auditCount,
    unknownSizeCount: 0,
    protectedByDefault: true,
  });

  categories.push({
    id: 'workspace-metadata',
    label: 'Workspace Metadata & Preferences',
    bucket: 'permanent',
    description: 'Open tabs, editor preferences, and non-secret GB Coder localStorage keys.',
    status: lsUnavailable ? 'unavailable' : 'measured',
    logicalBytes: lsUnavailable ? null : workspaceMetaBytes,
    entryCount: workspaceMetaCount,
    unknownSizeCount: 0,
    protectedByDefault: true,
  });

  // 3. Inspect known GB Coder CacheStorage namespaces with bounded concurrency & memory.
  const cacheEntries: CacheEntryDescriptor[] = [];
  const cacheCategoryMap = new Map<StorageCategoryId, { bytes: number; count: number; unknownCount: number; protected: boolean }>();

  const cacheStorage =
    options.cacheStorage !== undefined
      ? options.cacheStorage
      : typeof globalThis !== 'undefined' && 'caches' in globalThis && globalThis.caches
        ? globalThis.caches
        : null;

  const runtimeMetaByUrl = new Map<string, ReturnType<typeof runtimeCacheManager.listEntries>[number]>();
  for (const meta of runtimeCacheManager.listEntries()) {
    runtimeMetaByUrl.set(meta.url, meta);
  }

  if (!cacheStorage) {
    limitations.push('CacheStorage API is unavailable; cached runtime assets and app shell sizes cannot be measured.');
    categories.push({
      id: 'runtime-assets',
      label: 'Runtime Asset Cache',
      bucket: 'disposable-cache',
      description: 'Verified WASM database/runtime binaries in gb-coder-runtime-assets-v1.',
      status: 'unavailable',
      logicalBytes: null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: false,
    });
    categories.push({
      id: 'app-shell-cache',
      label: 'Active App Shell Cache',
      bucket: 'unverified',
      description: 'Service worker precache required for cold offline startup.',
      status: 'unavailable',
      logicalBytes: null,
      entryCount: 0,
      unknownSizeCount: 0,
      protectedByDefault: true,
    });
  } else if (!signal?.aborted) {
    let cacheNames: string[] = [];
    try {
      cacheNames = (await cacheStorage.keys()).filter(isKnownAppCacheName);
    } catch {
      cacheNames = [];
      limitations.push('Unable to enumerate CacheStorage keys.');
    }

    for (const cacheName of cacheNames) {
      if (signal?.aborted) break;
      const { category, affectedCapability, isShell } = classifyCacheCategory(cacheName);
      let cache: Cache;
      try {
        cache = await cacheStorage.open(cacheName);
      } catch {
        continue;
      }

      let requests: readonly Request[] = [];
      try {
        requests = await cache.keys();
      } catch {
        continue;
      }

      if (requests.length > MAX_CACHE_ENTRIES_PER_CACHE) {
        disclosures.push(
          `Cache "${cacheName}" contains ${requests.length} entries; inspection capped at ${MAX_CACHE_ENTRIES_PER_CACHE} entries to keep memory bounded.`,
        );
        requests = requests.slice(0, MAX_CACHE_ENTRIES_PER_CACHE);
      }

      const measured = await runWithConcurrency(
        requests,
        cacheConcurrency,
        async (req): Promise<CacheEntryDescriptor> => {
          const url = req.url;
          const rtMeta = cacheName === RUNTIME_ASSET_CACHE_NAME ? runtimeMetaByUrl.get(url) : undefined;
          let sizeBytes: number | null = null;
          let sizeStatus: 'exact' | 'header' | 'unknown' = 'unknown';
          let isOpaque = false;
          let runtimeId = rtMeta?.runtimeId;
          let runtimeVersion = rtMeta?.version;

          try {
            const resp = await cache.match(req);
            if (resp) {
              runtimeId = runtimeId ?? resp.headers.get('X-GBC-Runtime-Id') ?? undefined;
              runtimeVersion = runtimeVersion ?? resp.headers.get('X-GBC-Runtime-Version') ?? undefined;
              if (resp.type === 'opaque' || resp.type === 'opaqueredirect') {
                isOpaque = true;
                sizeBytes = null;
                sizeStatus = 'unknown';
              } else {
                const lenHeader = resp.headers.get('content-length');
                const parsedLen = lenHeader ? Number(lenHeader) : NaN;
                if (Number.isFinite(parsedLen) && parsedLen > 0) {
                  sizeBytes = parsedLen;
                  sizeStatus = 'header';
                } else if (rtMeta && rtMeta.sizeBytes >= 0) {
                  sizeBytes = rtMeta.sizeBytes;
                  sizeStatus = 'exact';
                } else {
                  // Only inspect body for small same-origin/CORS responses without Content-Length.
                  const clone = resp.clone();
                  const blob = await clone.blob();
                  if (blob.size <= maxBodyInspectBytes) {
                    sizeBytes = blob.size;
                    sizeStatus = 'exact';
                  } else {
                    sizeBytes = null;
                    sizeStatus = 'unknown';
                  }
                }
              }
            }
          } catch {
            sizeBytes = null;
            sizeStatus = 'unknown';
          }

          const isActiveRuntime = Boolean(runtimeId && activeRuntimeIds.has(runtimeId));
          const isProtected = isShell || isActiveRuntime;
          const protectionReason = isShell
            ? 'Active service worker application shell cannot be deleted from Storage Explorer.'
            : isActiveRuntime
              ? `Currently required by active runtime (${runtimeId}).`
              : undefined;

          return {
            entryId: `${cacheName}::${url}`,
            cacheName,
            requestUrl: url,
            displayLabel: makeCacheDisplayLabel(url),
            category,
            sizeBytes,
            sizeStatus,
            isOpaque,
            isProtected,
            protectionReason,
            affectedCapability,
            runtimeId,
            runtimeVersion,
            integrityVerified: rtMeta?.integrityVerified,
          };
        },
        signal,
      );

      for (const entry of measured) {
        if (!entry) continue;
        cacheEntries.push(entry);
        const bucket = cacheCategoryMap.get(entry.category) ?? {
          bytes: 0,
          count: 0,
          unknownCount: 0,
          protected: isShell,
        };
        bucket.count += 1;
        if (entry.sizeBytes === null) {
          bucket.unknownCount += 1;
        } else {
          bucket.bytes += entry.sizeBytes;
        }
        cacheCategoryMap.set(entry.category, bucket);
      }
    }

    const cacheMeta: Array<{
      id: StorageCategoryId;
      label: string;
      bucket: StorageBucket;
      description: string;
      protectedByDefault: boolean;
    }> = [
      {
        id: 'app-shell-cache',
        label: 'Active App Shell Cache',
        bucket: 'unverified',
        description: 'Service worker precache protected for cold offline startup.',
        protectedByDefault: true,
      },
      {
        id: 'runtime-assets',
        label: 'Runtime Asset Cache',
        bucket: 'disposable-cache',
        description: 'Verified WASM database binaries (gb-coder-runtime-assets-v1).',
        protectedByDefault: false,
      },
      {
        id: 'app-chunks-cache',
        label: 'Lazy App Chunks Cache',
        bucket: 'disposable-cache',
        description: 'Cached lazy editor, compiler, and worker chunks (gbcoder-app-chunks-cache).',
        protectedByDefault: false,
      },
      {
        id: 'cdn-cache',
        label: 'CDN Module Caches',
        bucket: 'disposable-cache',
        description: 'Cached third-party CDN modules (jsDelivr, unpkg, esm.sh).',
        protectedByDefault: false,
      },
      {
        id: 'fonts-images-cache',
        label: 'Fonts & Images Cache',
        bucket: 'disposable-cache',
        description: 'Cached Google Fonts and static image assets.',
        protectedByDefault: false,
      },
    ];

    for (const meta of cacheMeta) {
      const stats = cacheCategoryMap.get(meta.id);
      if (!stats) {
        categories.push({
          ...meta,
          status: 'measured',
          logicalBytes: 0,
          entryCount: 0,
          unknownSizeCount: 0,
        });
      } else {
        const status: StorageMeasurementStatus =
          stats.unknownCount === 0
            ? 'measured'
            : stats.unknownCount === stats.count
              ? 'unknown'
              : 'partial';
        categories.push({
          ...meta,
          status,
          logicalBytes: stats.unknownCount === stats.count ? null : stats.bytes,
          entryCount: stats.count,
          unknownSizeCount: stats.unknownCount,
          note:
            stats.unknownCount > 0
              ? `${stats.unknownCount} entry(s) have unknown or opaque size (not counted as zero).`
              : undefined,
        });
      }
    }
  }

  const unknownSizeCacheEntries = cacheEntries.filter((e) => e.sizeBytes === null).length;
  if (unknownSizeCacheEntries > 0) {
    disclosures.push(
      `${unknownSizeCacheEntries} cached resource(s) report unknown or opaque sizes. Their true disk size is not zero and is excluded from summed totals.`,
    );
  }

  const permanentLogicalBytes = categories
    .filter((c) => c.bucket === 'permanent' && typeof c.logicalBytes === 'number')
    .reduce((sum, c) => sum + (c.logicalBytes ?? 0), 0);

  const disposableKnownCacheBytes = categories
    .filter((c) => c.bucket === 'disposable-cache' && typeof c.logicalBytes === 'number')
    .reduce((sum, c) => sum + (c.logicalBytes ?? 0), 0);

  const totalMeasuredLogicalBytes =
    permanentLogicalBytes +
    disposableKnownCacheBytes +
    categories
      .filter((c) => c.bucket === 'unverified' && typeof c.logicalBytes === 'number')
      .reduce((sum, c) => sum + (c.logicalBytes ?? 0), 0);

  const projects = Array.from(projectMap.values()).sort(
    (a, b) =>
      b.fileLogicalBytes + b.databaseLogicalBytes + b.checkpointLogicalReferenceBytes -
      (a.fileLogicalBytes + a.databaseLogicalBytes + a.checkpointLogicalReferenceBytes),
  );

  return {
    measuredAt: Date.now(),
    cancelled: Boolean(signal?.aborted),
    browserEstimate,
    categories,
    projects,
    checkpointDeduplication,
    cacheEntries,
    totals: {
      permanentLogicalBytes,
      disposableKnownCacheBytes,
      unknownSizeCacheEntries,
      totalMeasuredLogicalBytes,
    },
    limitations,
    disclosures,
  };
}

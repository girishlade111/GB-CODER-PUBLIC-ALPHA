/**
 * Offline Database Asset Readiness Inspector & Explicit Preparation (Phase 09 / Issue #160).
 *
 * Preserves SHA-256 + byte-length verification via `assetLoader.ts` and
 * `RUNTIME_ASSET_CACHE_NAME`. Never downloads WASM engines automatically on startup.
 */
import {
  RUNTIME_ASSET_CACHE_NAME,
  runtimeCacheManager,
} from '../runtime/runtimeCacheManager';
import { fetchVerifiedBinaryAsset } from './assetLoader';
import type { DatabaseEngineId } from './contracts';
import {
  DUCKDB_VERSION,
  DUCKDB_WASM_BYTES,
  DUCKDB_WASM_FALLBACK_URLS,
  DUCKDB_WASM_SHA256,
  DUCKDB_WASM_URL,
  DUCKDB_WORKER_BYTES,
  DUCKDB_WORKER_FALLBACK_URLS,
  DUCKDB_WORKER_SHA256,
  DUCKDB_WORKER_URL,
  PGLITE_DATA_BYTES,
  PGLITE_DATA_SHA256,
  PGLITE_DATA_URL,
  PGLITE_VERSION,
  PGLITE_WASM_BYTES,
  PGLITE_WASM_SHA256,
  PGLITE_WASM_URL,
  SQLITE_WASM_BYTES,
  SQLITE_WASM_SHA256,
  SQLITE_WASM_URL,
  SQLITE_WASM_VERSION,
} from './manifest';

export interface EngineAssetSpec {
  engineId: DatabaseEngineId;
  runtimeId: string;
  version: string;
  label: string;
  urls: readonly string[];
  expectedBytes: number;
  expectedSha256: string;
  contentType: string;
}

export const DATABASE_ENGINE_ASSET_SPECS: Record<DatabaseEngineId, readonly EngineAssetSpec[]> = {
  'sqlite-wasm': [
    {
      engineId: 'sqlite-wasm',
      runtimeId: 'sqlite-wasm',
      version: SQLITE_WASM_VERSION,
      label: 'sqlite3.wasm',
      urls: [SQLITE_WASM_URL],
      expectedBytes: SQLITE_WASM_BYTES,
      expectedSha256: SQLITE_WASM_SHA256,
      contentType: 'application/wasm',
    },
  ],
  pglite: [
    {
      engineId: 'pglite',
      runtimeId: 'pglite',
      version: PGLITE_VERSION,
      label: 'pglite.wasm',
      urls: [PGLITE_WASM_URL],
      expectedBytes: PGLITE_WASM_BYTES,
      expectedSha256: PGLITE_WASM_SHA256,
      contentType: 'application/wasm',
    },
    {
      engineId: 'pglite',
      runtimeId: 'pglite',
      version: PGLITE_VERSION,
      label: 'pglite.data',
      urls: [PGLITE_DATA_URL],
      expectedBytes: PGLITE_DATA_BYTES,
      expectedSha256: PGLITE_DATA_SHA256,
      contentType: 'application/octet-stream',
    },
  ],
  'duckdb-wasm': [
    {
      engineId: 'duckdb-wasm',
      runtimeId: 'duckdb-wasm',
      version: DUCKDB_VERSION,
      label: 'duckdb-eh.wasm',
      urls: [DUCKDB_WASM_URL, ...DUCKDB_WASM_FALLBACK_URLS],
      expectedBytes: DUCKDB_WASM_BYTES,
      expectedSha256: DUCKDB_WASM_SHA256,
      contentType: 'application/wasm',
    },
    {
      engineId: 'duckdb-wasm',
      runtimeId: 'duckdb-wasm',
      version: DUCKDB_VERSION,
      label: 'duckdb-browser-eh.worker.js',
      urls: [DUCKDB_WORKER_URL, ...DUCKDB_WORKER_FALLBACK_URLS],
      expectedBytes: DUCKDB_WORKER_BYTES,
      expectedSha256: DUCKDB_WORKER_SHA256,
      contentType: 'application/javascript',
    },
  ],
};

export interface EngineOfflineReadiness {
  engineId: DatabaseEngineId;
  version: string;
  cachedBinaryAssets: boolean;
  totalBytes: number;
  cachedBytes: number;
  cachedAssets: string[];
  missingAssets: string[];
  esmModuleNote: string;
  onlineRequired: boolean;
}

export async function checkEngineOfflineReadiness(
  engineId: DatabaseEngineId,
  options?: {
    cacheManager?: typeof runtimeCacheManager;
    cacheStorage?: CacheStorage | null;
  },
): Promise<EngineOfflineReadiness> {
  const specs = DATABASE_ENGINE_ASSET_SPECS[engineId];
  const manager = options?.cacheManager ?? runtimeCacheManager;
  const storage =
    options?.cacheStorage !== undefined
      ? options.cacheStorage
      : typeof globalThis !== 'undefined' && 'caches' in globalThis
        ? globalThis.caches
        : null;

  let cache: Cache | null = null;
  if (storage) {
    try {
      cache = await storage.open(RUNTIME_ASSET_CACHE_NAME);
    } catch {
      cache = null;
    }
  }

  let totalBytes = 0;
  let cachedBytes = 0;
  const cachedAssets: string[] = [];
  const missingAssets: string[] = [];

  for (const spec of specs) {
    totalBytes += spec.expectedBytes;
    let found = Boolean(manager.getEntry(spec.runtimeId, spec.version, spec.urls[0]));
    if (!found && cache) {
      for (const url of spec.urls) {
        try {
          const hit = await cache.match(url);
          if (hit) {
            found = true;
            break;
          }
        } catch {
          // Ignore CacheStorage lookup errors
        }
      }
    }
    if (found) {
      cachedBytes += spec.expectedBytes;
      cachedAssets.push(spec.label);
    } else {
      missingAssets.push(spec.label);
    }
  }

  const cachedBinaryAssets = missingAssets.length === 0;
  return {
    engineId,
    version: specs[0]?.version ?? 'unknown',
    cachedBinaryAssets,
    totalBytes,
    cachedBytes,
    cachedAssets,
    missingAssets,
    esmModuleNote:
      'ESM loader scripts are fetched from the pinned CDN on cold start unless cached by the browser HTTP cache or service worker.',
    onlineRequired: !cachedBinaryAssets,
  };
}

/**
 * Explicit user-triggered preparation of verified binary assets into the
 * dedicated runtime cache (`gb-coder-runtime-assets-v1`).
 */
export async function prepareEngineForOffline(
  engineId: DatabaseEngineId,
  options?: {
    onProgress?: (label: string) => void;
    fetchFn?: typeof fetch;
    cacheManager?: typeof runtimeCacheManager;
    cacheStorage?: CacheStorage | null;
    signal?: AbortSignal;
  },
): Promise<{ ok: boolean; cachedAssets: string[]; cancelled?: boolean; error?: string }> {
  const specs = DATABASE_ENGINE_ASSET_SPECS[engineId];
  const cachedAssets: string[] = [];
  for (const spec of specs) {
    if (options?.signal?.aborted) {
      return { ok: false, cachedAssets, cancelled: true, error: 'Asset preparation cancelled.' };
    }
    try {
      await fetchVerifiedBinaryAsset({
        engineId: spec.engineId,
        runtimeId: spec.runtimeId,
        version: spec.version,
        label: spec.label,
        urls: spec.urls,
        expectedBytes: spec.expectedBytes,
        expectedSha256: spec.expectedSha256,
        contentType: spec.contentType,
        onProgress: options?.onProgress,
        fetchFn: options?.fetchFn,
        cacheManager: options?.cacheManager,
        cacheStorage: options?.cacheStorage,
      });
      cachedAssets.push(spec.label);
    } catch (err) {
      return {
        ok: false,
        cachedAssets,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: true, cachedAssets };
}

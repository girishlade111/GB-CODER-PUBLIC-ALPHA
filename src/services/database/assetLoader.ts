import {
  RUNTIME_ASSET_CACHE_NAME,
  runtimeCacheManager,
} from '../runtime/runtimeCacheManager';
import { DatabaseError, type DatabaseEngineId } from './contracts';
import { computeSha256Hex } from './manifest';

/**
 * Shared resilient asset loader for pinned browser database runtimes.
 *
 * Uses the existing RuntimeCacheManager namespace (`gb-coder-runtime-assets-v1`)
 * with SHA-256 + byte-length verification, persistent CacheStorage lookup across
 * reloads, bounded retry-with-backoff, and pinned secondary CDN mirror fallback.
 */

export interface VerifiedBinaryAssetRequest {
  engineId: DatabaseEngineId;
  runtimeId: string;
  version: string;
  label: string;
  urls: readonly string[];
  expectedBytes: number;
  expectedSha256: string;
  contentType: string;
  timeoutMs?: number;
  retriesPerUrl?: number;
  backoffMs?: number;
  onProgress?: (label: string) => void;
  /** Optional injectable hooks for unit tests. */
  fetchFn?: typeof fetch;
  cacheManager?: typeof runtimeCacheManager;
  cacheStorage?: CacheStorage | null;
}

export interface VerifiedBinaryAssetResult {
  bytes: Uint8Array;
  sourceUrl: string;
  fromCache: boolean;
  attempts: Array<{ url: string; ok: boolean; error?: string }>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRIES_PER_URL = 2;
const DEFAULT_BACKOFF_MS = 350;

const delay = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

function resolveCacheStorage(override?: CacheStorage | null): CacheStorage | null {
  if (override !== undefined) return override;
  if (typeof globalThis !== 'undefined' && 'caches' in globalThis && globalThis.caches) {
    return globalThis.caches;
  }
  return null;
}

async function verifyAssetBytes(
  bytes: Uint8Array,
  expectedBytes: number,
  expectedSha256: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (bytes.byteLength !== expectedBytes) {
    return {
      ok: false,
      reason: `byte length mismatch: expected ${expectedBytes}, got ${bytes.byteLength}`,
    };
  }
  const actualSha = await computeSha256Hex(bytes);
  if (actualSha.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
    return {
      ok: false,
      reason: `SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha}`,
    };
  }
  return { ok: true };
}

async function readPersistentCachedBytes(
  request: VerifiedBinaryAssetRequest,
): Promise<{ bytes: Uint8Array; url: string } | null> {
  const manager = request.cacheManager ?? runtimeCacheManager;
  const canonicalUrl = request.urls[0];

  // 1. Check in-session RuntimeCacheManager registry first.
  for (const url of request.urls) {
    const cached = await manager.readAssetBytes(request.runtimeId, request.version, url);
    if (cached && cached.byteLength > 0) {
      const check = await verifyAssetBytes(cached, request.expectedBytes, request.expectedSha256);
      if (check.ok) return { bytes: cached, url };
      await manager.invalidate(request.runtimeId, request.version).catch(() => {});
    }
  }

  // 2. Check persistent browser CacheStorage across page reloads.
  const storage = resolveCacheStorage(request.cacheStorage);
  if (!storage) return null;
  try {
    const cache = await storage.open(RUNTIME_ASSET_CACHE_NAME);
    for (const url of request.urls) {
      const resp = await cache.match(url);
      if (!resp) continue;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const check = await verifyAssetBytes(bytes, request.expectedBytes, request.expectedSha256);
      if (check.ok) {
        return { bytes, url: canonicalUrl };
      }
      await cache.delete(url).catch(() => {});
    }
  } catch {
    // CacheStorage unavailable or blocked; fall through to network fetch.
  }
  return null;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, controller ? { signal: controller.signal } : undefined);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchVerifiedBinaryAsset(
  request: VerifiedBinaryAssetRequest,
): Promise<VerifiedBinaryAssetResult> {
  const {
    engineId,
    runtimeId,
    version,
    label,
    urls,
    expectedBytes,
    expectedSha256,
    contentType,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retriesPerUrl = DEFAULT_RETRIES_PER_URL,
    backoffMs = DEFAULT_BACKOFF_MS,
    onProgress,
  } = request;

  if (!urls || urls.length === 0) {
    throw new DatabaseError(`No asset URLs configured for ${label}.`, 'DB_ASSET_FETCH_FAILED', {
      engineId,
      recoverable: false,
    });
  }

  const cached = await readPersistentCachedBytes(request);
  if (cached) {
    onProgress?.(`Loaded verified ${label} from offline cache`);
    return {
      bytes: cached.bytes,
      sourceUrl: cached.url,
      fromCache: true,
      attempts: [{ url: cached.url, ok: true }],
    };
  }

  const fetchFn = request.fetchFn ?? fetch;
  const manager = request.cacheManager ?? runtimeCacheManager;
  const attempts: Array<{ url: string; ok: boolean; error?: string }> = [];
  let sawIntegrityFailure = false;
  let lastError = 'Unknown network error';

  for (let uIdx = 0; uIdx < urls.length; uIdx++) {
    const url = urls[uIdx];
    const host = (() => {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    })();

    for (let attempt = 1; attempt <= retriesPerUrl; attempt++) {
      try {
        onProgress?.(
          uIdx === 0 && attempt === 1
            ? `Downloading ${label} (${host})...`
            : `Retrying ${label} from ${host} (${attempt}/${retriesPerUrl})...`,
        );
        const resp = await fetchWithTimeout(fetchFn, url, timeoutMs);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const check = await verifyAssetBytes(bytes, expectedBytes, expectedSha256);
        if (!check.ok) {
          sawIntegrityFailure = true;
          lastError = `${label} ${check.reason}`;
          attempts.push({ url, ok: false, error: check.reason });
          // Integrity failure from a mirror is not transient; move to next mirror immediately.
          break;
        }

        attempts.push({ url, ok: true });
        // Cache under canonical primary URL so offline lookups hit consistently.
        await manager
          .putAsset({
            runtimeId,
            version,
            url: urls[0],
            bytes,
            expectedSha256,
            contentType,
          })
          .catch(() => {
            // Best-effort caching: quota/private-mode must not block a verified download.
          });

        return { bytes, sourceUrl: url, fromCache: false, attempts };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = msg;
        attempts.push({ url, ok: false, error: msg });
        if (attempt < retriesPerUrl) {
          await delay(backoffMs * Math.pow(2, attempt - 1));
        }
      }
    }
  }

  const triedHosts = attempts.map((a) => `${a.url} (${a.error || 'failed'})`).join('; ');
  const offlineHint =
    typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'You appear to be offline and this asset is not cached locally yet. Reconnect once to download and cache it for offline use.'
      : 'Check your network or firewall access to the pinned CDN mirrors, or retry shortly.';

  throw new DatabaseError(
    `Failed to load verified ${label} ${version} from all configured sources. Last error: ${lastError}. ${offlineHint} Attempted: ${triedHosts}`,
    sawIntegrityFailure && attempts.every((a) => a.error?.includes('mismatch'))
      ? 'DB_ASSET_INTEGRITY_FAILED'
      : 'DB_ASSET_FETCH_FAILED',
    { engineId, recoverable: true },
  );
}

export interface EsmFallbackRequest<T> {
  engineId: DatabaseEngineId;
  label: string;
  urls: readonly string[];
  timeoutMs?: number;
  retriesPerUrl?: number;
  backoffMs?: number;
  onProgress?: (label: string) => void;
  importer?: (url: string) => Promise<T>;
}

export async function importEsmWithFallback<T>(
  request: EsmFallbackRequest<T>,
): Promise<{ mod: T; sourceUrl: string; attempts: Array<{ url: string; ok: boolean; error?: string }> }> {
  const {
    engineId,
    label,
    urls,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retriesPerUrl = DEFAULT_RETRIES_PER_URL,
    backoffMs = DEFAULT_BACKOFF_MS,
    onProgress,
    importer = (url: string) => import(/* @vite-ignore */ url) as Promise<T>,
  } = request;

  const attempts: Array<{ url: string; ok: boolean; error?: string }> = [];
  let lastError = 'Unknown import error';

  for (let uIdx = 0; uIdx < urls.length; uIdx++) {
    const url = urls[uIdx];
    const host = (() => {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    })();

    for (let attempt = 1; attempt <= retriesPerUrl; attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        onProgress?.(
          uIdx === 0 && attempt === 1
            ? `Loading ${label} module (${host})...`
            : `Retrying ${label} module from ${host} (${attempt}/${retriesPerUrl})...`,
        );
        const mod = await Promise.race([
          importer(url),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timed out after ${timeoutMs}ms`)),
              timeoutMs,
            );
          }),
        ]);
        attempts.push({ url, ok: true });
        return { mod, sourceUrl: url, attempts };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = msg;
        attempts.push({ url, ok: false, error: msg });
        if (attempt < retriesPerUrl) {
          await delay(backoffMs * Math.pow(2, attempt - 1));
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }

  const offlineHint =
    typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'You appear to be offline and this runtime module is not cached yet. Reconnect once to download it.'
      : 'Both primary and fallback CDN mirrors failed or timed out. Retry or check network access.';

  throw new DatabaseError(
    `Failed to load ${label} module from all configured sources (${urls.join(', ')}). Last error: ${lastError}. ${offlineHint}`,
    'DB_ASSET_FETCH_FAILED',
    { engineId, recoverable: true },
  );
}

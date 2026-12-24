import { RuntimeError } from './contracts';

/**
 * Version-Aware Runtime Asset Cache Manager (MR-04).
 *
 * Uses a dedicated browser CacheStorage namespace strictly separated from
 * workspace IndexedDB data and localStorage secrets. Falls back to an in-memory
 * metadata store when CacheStorage is unavailable (private browsing / Node).
 */

export const RUNTIME_ASSET_CACHE_NAME = 'gb-coder-runtime-assets-v1';

export interface CachedRuntimeAsset {
  key: string;
  runtimeId: string;
  version: string;
  url: string;
  sizeBytes: number;
  sizeIsEstimate: boolean;
  sha256?: string;
  integrityVerified: boolean;
  cachedAt: number;
  lastAccessedAt: number;
}

export interface StorageQuotaSnapshot {
  supported: boolean;
  quotaBytes: number | null;
  usageBytes: number | null;
  availableBytes: number | null;
  isEstimate: true;
}

function buildAssetKey(runtimeId: string, version: string, url: string): string {
  return `${runtimeId}@${version}::${url}`;
}

export async function computeSha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle) {
    throw new RuntimeError('Web Crypto API unavailable for SHA-256 integrity check.', {
      code: 'RUNTIME_UNAVAILABLE',
      operation: 'computeSha256Hex',
      recoverable: false,
    });
  }
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const digest = await subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class RuntimeCacheManager {
  private readonly cacheName: string;
  private readonly entries = new Map<string, CachedRuntimeAsset>();
  private readonly memoryPayloads = new Map<string, Uint8Array>();

  constructor(cacheName: string = RUNTIME_ASSET_CACHE_NAME) {
    this.cacheName = cacheName;
  }

  private async openBrowserCache(): Promise<Cache | null> {
    if (typeof globalThis === 'undefined' || !('caches' in globalThis) || !globalThis.caches) {
      return null;
    }
    try {
      return await globalThis.caches.open(this.cacheName);
    } catch {
      return null;
    }
  }

  public async getQuota(): Promise<StorageQuotaSnapshot> {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage || typeof storage.estimate !== 'function') {
      return {
        supported: false,
        quotaBytes: null,
        usageBytes: null,
        availableBytes: null,
        isEstimate: true,
      };
    }
    try {
      const est = await storage.estimate();
      const quotaBytes = typeof est.quota === 'number' ? est.quota : null;
      const usageBytes = typeof est.usage === 'number' ? est.usage : null;
      return {
        supported: true,
        quotaBytes,
        usageBytes,
        availableBytes:
          quotaBytes !== null && usageBytes !== null ? Math.max(0, quotaBytes - usageBytes) : null,
        isEstimate: true,
      };
    } catch {
      return {
        supported: false,
        quotaBytes: null,
        usageBytes: null,
        availableBytes: null,
        isEstimate: true,
      };
    }
  }

  public getEntry(runtimeId: string, version: string, url: string): CachedRuntimeAsset | undefined {
    const key = buildAssetKey(runtimeId, version, url);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    entry.lastAccessedAt = Date.now();
    return { ...entry };
  }

  public listEntries(runtimeId?: string): CachedRuntimeAsset[] {
    const all = Array.from(this.entries.values());
    const filtered = runtimeId ? all.filter((e) => e.runtimeId === runtimeId) : all;
    return filtered.map((e) => ({ ...e }));
  }

  public hasCachedVersion(runtimeId: string, version: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.runtimeId === runtimeId && entry.version === version) return true;
    }
    return false;
  }

  /**
   * Stores a runtime asset after optional SHA-256 integrity verification.
   * Never stores workspace files or host secrets.
   */
  public async putAsset(input: {
    runtimeId: string;
    version: string;
    url: string;
    bytes: Uint8Array;
    expectedSha256?: string;
    contentType?: string;
  }): Promise<CachedRuntimeAsset> {
    let sha256: string | undefined;
    let integrityVerified = false;

    if (input.expectedSha256) {
      sha256 = await computeSha256Hex(input.bytes);
      if (sha256.toLowerCase() !== input.expectedSha256.trim().toLowerCase()) {
        throw new RuntimeError(
          `Integrity check failed for "${input.runtimeId}@${input.version}" asset "${input.url}". Expected SHA-256 ${input.expectedSha256}, got ${sha256}.`,
          {
            code: 'ENVIRONMENT_INVALID',
            runtimeId: input.runtimeId,
            operation: 'putAsset',
            recoverable: false,
            userAction: 'Clear runtime cache and retry from a pinned official source.',
          },
        );
      }
      integrityVerified = true;
    }

    const quota = await this.getQuota();
    if (quota.availableBytes !== null && input.bytes.byteLength > quota.availableBytes) {
      throw new RuntimeError(
        `Insufficient browser storage quota for "${input.runtimeId}@${input.version}" (${input.bytes.byteLength} bytes needed, ~${quota.availableBytes} bytes available).`,
        {
          code: 'RUNTIME_UNAVAILABLE',
          runtimeId: input.runtimeId,
          operation: 'putAsset',
          recoverable: true,
          userAction: 'Evict unused cached runtime assets and retry.',
        },
      );
    }

    const key = buildAssetKey(input.runtimeId, input.version, input.url);
    const cache = await this.openBrowserCache();
    if (cache) {
      try {
        const resp = new Response(input.bytes as BodyInit, {
          headers: {
            'Content-Type': input.contentType || 'application/octet-stream',
            'X-GBC-Runtime-Id': input.runtimeId,
            'X-GBC-Runtime-Version': input.version,
          },
        });
        await cache.put(input.url, resp);
      } catch (err) {
        throw new RuntimeError(
          `Failed to cache runtime asset "${input.url}": ${err instanceof Error ? err.message : String(err)}`,
          {
            code: 'RUNTIME_UNAVAILABLE',
            runtimeId: input.runtimeId,
            operation: 'putAsset',
            recoverable: true,
            cause: err,
          },
        );
      }
    } else {
      this.memoryPayloads.set(key, input.bytes);
    }

    const now = Date.now();
    const record: CachedRuntimeAsset = {
      key,
      runtimeId: input.runtimeId,
      version: input.version,
      url: input.url,
      sizeBytes: input.bytes.byteLength,
      sizeIsEstimate: false,
      sha256,
      integrityVerified,
      cachedAt: now,
      lastAccessedAt: now,
    };
    this.entries.set(key, record);
    return { ...record };
  }

  public async readAssetBytes(
    runtimeId: string,
    version: string,
    url: string,
  ): Promise<Uint8Array | null> {
    const key = buildAssetKey(runtimeId, version, url);
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.lastAccessedAt = Date.now();

    const cache = await this.openBrowserCache();
    if (cache) {
      try {
        const match = await cache.match(url);
        if (match) {
          return new Uint8Array(await match.arrayBuffer());
        }
      } catch {
        return null;
      }
    }
    return this.memoryPayloads.get(key) ?? null;
  }

  /**
   * Invalidates a single cached asset entry without removing sibling assets for the same runtime.
   */
  public async invalidateEntry(runtimeId: string, version: string, url: string): Promise<boolean> {
    const key = buildAssetKey(runtimeId, version, url);
    const existed = this.entries.delete(key);
    this.memoryPayloads.delete(key);
    const cache = await this.openBrowserCache();
    let cacheDeleted = false;
    if (cache) {
      try {
        cacheDeleted = await cache.delete(url);
      } catch {
        // Ignore delete errors during cleanup
      }
    }
    return existed || cacheDeleted;
  }

  /**
   * Invalidates cached assets for a runtime ID (and optional version).
   */
  public async invalidate(runtimeId: string, version?: string): Promise<number> {
    const cache = await this.openBrowserCache();
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.runtimeId !== runtimeId) continue;
      if (version && entry.version !== version) continue;
      this.entries.delete(key);
      this.memoryPayloads.delete(key);
      if (cache) {
        try {
          await cache.delete(entry.url);
        } catch {
          // Ignore delete errors during cleanup
        }
      }
      removed += 1;
    }
    return removed;
  }

  /**
   * Evicts least-recently-used cached runtime assets until total cached bytes
   * are at or below `maxBytes`, skipping any runtime IDs listed in `protectedIds`.
   */
  public async evictLRU(
    maxBytes: number,
    protectedIds: ReadonlySet<string> = new Set(),
  ): Promise<number> {
    const total = () =>
      Array.from(this.entries.values()).reduce((sum, e) => sum + e.sizeBytes, 0);
    if (total() <= maxBytes) return 0;

    const candidates = Array.from(this.entries.values())
      .filter((e) => !protectedIds.has(e.runtimeId))
      .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

    const cache = await this.openBrowserCache();
    let evicted = 0;
    for (const entry of candidates) {
      if (total() <= maxBytes) break;
      this.entries.delete(entry.key);
      this.memoryPayloads.delete(entry.key);
      if (cache) {
        try {
          await cache.delete(entry.url);
        } catch {
          // Ignore
        }
      }
      evicted += 1;
    }
    return evicted;
  }

  public async clearAll(): Promise<number> {
    const count = this.entries.size;
    this.entries.clear();
    this.memoryPayloads.clear();
    if (typeof globalThis !== 'undefined' && 'caches' in globalThis && globalThis.caches) {
      try {
        await globalThis.caches.delete(this.cacheName);
      } catch {
        // Ignore
      }
    }
    return count;
  }
}

export const runtimeCacheManager = new RuntimeCacheManager();

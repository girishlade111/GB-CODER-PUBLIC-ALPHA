import { EXECUTION_MODE } from './executionPolicy';
import { RuntimeError, type RuntimeDescriptor } from './contracts';
import {
  runtimeCacheManager,
  type CachedRuntimeAsset,
  type RuntimeCacheManager,
} from './runtimeCacheManager';

/**
 * Runtime Asset Installer (MR-04).
 *
 * Reuses `RuntimeCacheManager`, deduplicates concurrent downloads, enforces
 * version pinning and integrity validation, and surfaces offline errors cleanly.
 */

export interface InstallAssetRequest {
  descriptor: RuntimeDescriptor;
  url: string;
  expectedSha256?: string;
  signal?: AbortSignal;
  onProgress?: (label: string, loadedBytes?: number, totalBytes?: number) => void;
  fetcher?: typeof fetch;
}

export interface InstallAssetResult {
  cached: boolean;
  offlineUsed: boolean;
  asset: CachedRuntimeAsset;
}

const FLOATING_VERSION_PATTERN = /(?:^|[@/])(?:latest|trunk|main|master|nightly|canary)(?:$|[/+?])/i;

function isPinnedHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    return !FLOATING_VERSION_PATTERN.test(parsed.pathname + parsed.search);
  } catch {
    return false;
  }
}

export class RuntimeInstaller {
  private readonly inFlight = new Map<string, Promise<InstallAssetResult>>();

  constructor(private readonly cache: RuntimeCacheManager = runtimeCacheManager) {}

  public async installAsset(request: InstallAssetRequest): Promise<InstallAssetResult> {
    const { descriptor, url, expectedSha256, signal, onProgress } = request;

    if (descriptor.executionMode !== EXECUTION_MODE) {
      throw new RuntimeError('Cannot install assets for a non-browser runtime.', {
        code: 'REMOTE_EXECUTION_DISABLED',
        runtimeId: descriptor.id,
        operation: 'installAsset',
        recoverable: false,
      });
    }

    if (
      descriptor.license.commercialUseStatus === 'restricted' ||
      descriptor.license.redistributionStatus === 'restricted'
    ) {
      throw new RuntimeError(
        `License gate blocked asset download for "${descriptor.id}" (${descriptor.license.spdx}).`,
        {
          code: 'LICENSE_REVIEW_REQUIRED',
          runtimeId: descriptor.id,
          operation: 'installAsset',
          recoverable: false,
        },
      );
    }

    if (!isPinnedHttpsUrl(url)) {
      throw new RuntimeError(
        `Unpinned or insecure runtime asset URL rejected: "${url}". Assets must use version-pinned HTTPS URLs.`,
        {
          code: 'ENVIRONMENT_INVALID',
          runtimeId: descriptor.id,
          operation: 'installAsset',
          recoverable: false,
        },
      );
    }

    // Reuse valid cached asset first (supports offline execution!)
    const existing = this.cache.getEntry(descriptor.id, descriptor.version, url);
    if (existing) {
      onProgress?.(`Using cached ${descriptor.name} ${descriptor.version}`, existing.sizeBytes, existing.sizeBytes);
      return {
        cached: true,
        offlineUsed: typeof navigator !== 'undefined' && navigator.onLine === false,
        asset: existing,
      };
    }

    if (signal?.aborted) {
      throw new RuntimeError('Asset download cancelled before start.', {
        code: 'EXECUTION_CANCELLED',
        runtimeId: descriptor.id,
        operation: 'installAsset',
        recoverable: true,
      });
    }

    const dedupeKey = `${descriptor.id}@${descriptor.version}::${url}`;
    const active = this.inFlight.get(dedupeKey);
    if (active) {
      return active;
    }

    const task = (async (): Promise<InstallAssetResult> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new RuntimeError(
          `Network connection required to download "${descriptor.name}" (${descriptor.version}). Asset is not cached offline.`,
          {
            code: 'RUNTIME_UNAVAILABLE',
            runtimeId: descriptor.id,
            operation: 'installAsset',
            recoverable: true,
            userAction: 'Reconnect to the internet to download this runtime once for offline reuse.',
          },
        );
      }

      onProgress?.(`Downloading ${descriptor.name} ${descriptor.version}...`);
      const fetchFn = request.fetcher ?? globalThis.fetch;
      if (typeof fetchFn !== 'function') {
        throw new RuntimeError('Fetch API unavailable to download runtime assets.', {
          code: 'RUNTIME_UNAVAILABLE',
          runtimeId: descriptor.id,
          operation: 'installAsset',
          recoverable: false,
        });
      }

      let response: Response;
      try {
        response = await fetchFn(url, {
          method: 'GET',
          credentials: 'omit',
          signal,
        });
      } catch (err) {
        if (signal?.aborted) {
          throw new RuntimeError('Asset download cancelled.', {
            code: 'EXECUTION_CANCELLED',
            runtimeId: descriptor.id,
            operation: 'installAsset',
            recoverable: true,
            cause: err,
          });
        }
        throw new RuntimeError(
          `Network error downloading "${descriptor.name}" asset: ${err instanceof Error ? err.message : String(err)}`,
          {
            code: 'RUNTIME_UNAVAILABLE',
            runtimeId: descriptor.id,
            operation: 'installAsset',
            recoverable: true,
            cause: err,
          },
        );
      }

      if (!response.ok) {
        throw new RuntimeError(
          `Failed to download "${descriptor.name}" asset (HTTP ${response.status}).`,
          {
            code: 'RUNTIME_UNAVAILABLE',
            runtimeId: descriptor.id,
            operation: 'installAsset',
            recoverable: response.status >= 500 || response.status === 429,
          },
        );
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      const contentType = response.headers?.get?.('content-type') || 'application/octet-stream';
      const asset = await this.cache.putAsset({
        runtimeId: descriptor.id,
        version: descriptor.version,
        url,
        bytes,
        expectedSha256,
        contentType,
      });

      onProgress?.(`Cached ${descriptor.name} ${descriptor.version}`, bytes.byteLength, bytes.byteLength);
      return { cached: false, offlineUsed: false, asset };
    })();

    this.inFlight.set(dedupeKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(dedupeKey);
    }
  }
}

export const runtimeInstaller = new RuntimeInstaller();

/**
 * Safe Cache Cleanup Preview & Revalidated Execution Service (Issue #58 / Phase 11A).
 *
 * Safety invariants:
 * - Never performs blanket CacheStorage deletion.
 * - Never calls localStorage.clear().
 * - Never deletes project files, checkpoint blobs, credentials, or databases.
 * - Protects the active service-worker application shell and active runtimes.
 * - Requires an explicit preview plan and revalidates ownership, staleness, and
 *   protection rules immediately before removing any individual cache entry.
 */
import { RUNTIME_ASSET_CACHE_NAME, runtimeCacheManager } from '../runtime/runtimeCacheManager';
import {
  isKnownAppCacheName,
  type CacheEntryDescriptor,
  type StorageFootprintReport,
} from './storageAccountingService';

export const CLEANUP_PLAN_MAX_AGE_MS = 5 * 60 * 1000;

export interface CacheCleanupCandidate {
  entryId: string;
  cacheName: string;
  requestUrl: string;
  displayLabel: string;
  sizeBytes: number | null;
  sizeStatus: 'exact' | 'header' | 'unknown';
  affectedCapability: string;
  runtimeId?: string;
  runtimeVersion?: string;
}

export interface RejectedCleanupCandidate {
  entryId: string;
  displayLabel: string;
  reason: string;
}

export interface CacheCleanupPlan {
  planId: string;
  createdAt: number;
  expiresAt: number;
  fingerprint: string;
  candidates: CacheCleanupCandidate[];
  rejected: RejectedCleanupCandidate[];
  knownReclaimableBytes: number;
  unknownSizeCount: number;
  affectedCapabilities: string[];
}

export interface CacheCleanupResult {
  ok: boolean;
  staleRejected?: boolean;
  error?: string;
  removedCount: number;
  skippedProtectedCount: number;
  failedCount: number;
  knownReclaimedBytes: number;
  unknownSizeRemovedCount: number;
  removedEntryIds: string[];
  details: string[];
}

function buildPlanFingerprint(candidates: CacheCleanupCandidate[], createdAt: number): string {
  const joined = candidates
    .map((c) => `${c.cacheName}|${c.requestUrl}|${c.sizeBytes ?? 'u'}`)
    .sort()
    .join('\n');
  let h = 2166136261;
  const input = `${createdAt}::${joined}`;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `cp-${h.toString(16).padStart(8, '0')}`;
}

export function buildCacheCleanupPlan(
  report: StorageFootprintReport,
  selectedEntryIds: Iterable<string>,
  options: { activeRuntimeIds?: ReadonlySet<string>; now?: number } = {},
): CacheCleanupPlan {
  const now = options.now ?? Date.now();
  const activeRuntimeIds = options.activeRuntimeIds ?? new Set<string>();
  const wanted = new Set(selectedEntryIds);
  const byId = new Map<string, CacheEntryDescriptor>(
    report.cacheEntries.map((entry) => [entry.entryId, entry]),
  );

  const candidates: CacheCleanupCandidate[] = [];
  const rejected: RejectedCleanupCandidate[] = [];
  const capabilitySet = new Set<string>();
  let knownReclaimableBytes = 0;
  let unknownSizeCount = 0;

  for (const id of wanted) {
    const entry = byId.get(id);
    if (!entry) {
      rejected.push({ entryId: id, displayLabel: id, reason: 'Entry no longer present in latest storage scan.' });
      continue;
    }
    if (!isKnownAppCacheName(entry.cacheName)) {
      rejected.push({
        entryId: entry.entryId,
        displayLabel: entry.displayLabel,
        reason: 'Cache does not belong to a known GB Coder scope.',
      });
      continue;
    }
    if (entry.cacheName.startsWith('workbox-precache')) {
      rejected.push({
        entryId: entry.entryId,
        displayLabel: entry.displayLabel,
        reason: 'Active service worker application shell is protected.',
      });
      continue;
    }
    if (entry.isProtected) {
      rejected.push({
        entryId: entry.entryId,
        displayLabel: entry.displayLabel,
        reason: entry.protectionReason || 'Entry is currently protected.',
      });
      continue;
    }
    if (entry.runtimeId && activeRuntimeIds.has(entry.runtimeId)) {
      rejected.push({
        entryId: entry.entryId,
        displayLabel: entry.displayLabel,
        reason: `Runtime "${entry.runtimeId}" is currently active.`,
      });
      continue;
    }

    candidates.push({
      entryId: entry.entryId,
      cacheName: entry.cacheName,
      requestUrl: entry.requestUrl,
      displayLabel: entry.displayLabel,
      sizeBytes: entry.sizeBytes,
      sizeStatus: entry.sizeStatus,
      affectedCapability: entry.affectedCapability,
      runtimeId: entry.runtimeId,
      runtimeVersion: entry.runtimeVersion,
    });
    capabilitySet.add(entry.affectedCapability);
    if (entry.sizeBytes === null) {
      unknownSizeCount += 1;
    } else {
      knownReclaimableBytes += entry.sizeBytes;
    }
  }

  const fingerprint = buildPlanFingerprint(candidates, now);
  return {
    planId: `cleanup-${now.toString(36)}-${fingerprint}`,
    createdAt: now,
    expiresAt: now + CLEANUP_PLAN_MAX_AGE_MS,
    fingerprint,
    candidates,
    rejected,
    knownReclaimableBytes,
    unknownSizeCount,
    affectedCapabilities: Array.from(capabilitySet),
  };
}

export async function executeCacheCleanupPlan(
  plan: CacheCleanupPlan,
  options: {
    confirmed: boolean;
    activeRuntimeIds?: ReadonlySet<string>;
    cacheStorage?: CacheStorage | null;
    cacheManager?: typeof runtimeCacheManager;
    now?: number;
  },
): Promise<CacheCleanupResult> {
  if (!options.confirmed) {
    return {
      ok: false,
      error: 'Cleanup cancelled because explicit user confirmation was not provided.',
      removedCount: 0,
      skippedProtectedCount: 0,
      failedCount: 0,
      knownReclaimedBytes: 0,
      unknownSizeRemovedCount: 0,
      removedEntryIds: [],
      details: [],
    };
  }

  const now = options.now ?? Date.now();
  if (now > plan.expiresAt) {
    return {
      ok: false,
      staleRejected: true,
      error: 'Cleanup plan expired. Refresh storage footprint and preview again before deleting.',
      removedCount: 0,
      skippedProtectedCount: 0,
      failedCount: 0,
      knownReclaimedBytes: 0,
      unknownSizeRemovedCount: 0,
      removedEntryIds: [],
      details: [],
    };
  }

  const expectedFingerprint = buildPlanFingerprint(plan.candidates, plan.createdAt);
  if (expectedFingerprint !== plan.fingerprint) {
    return {
      ok: false,
      staleRejected: true,
      error: 'Cleanup plan integrity check failed (modified or stale plan). Refresh and preview again.',
      removedCount: 0,
      skippedProtectedCount: 0,
      failedCount: 0,
      knownReclaimedBytes: 0,
      unknownSizeRemovedCount: 0,
      removedEntryIds: [],
      details: [],
    };
  }

  const storage =
    options.cacheStorage !== undefined
      ? options.cacheStorage
      : typeof globalThis !== 'undefined' && 'caches' in globalThis && globalThis.caches
        ? globalThis.caches
        : null;

  if (!storage) {
    return {
      ok: false,
      error: 'CacheStorage API is unavailable in this environment.',
      removedCount: 0,
      skippedProtectedCount: 0,
      failedCount: plan.candidates.length,
      knownReclaimedBytes: 0,
      unknownSizeRemovedCount: 0,
      removedEntryIds: [],
      details: [],
    };
  }

  const activeRuntimeIds = options.activeRuntimeIds ?? new Set<string>();
  const manager = options.cacheManager ?? runtimeCacheManager;
  const openedCaches = new Map<string, Cache>();
  let removedCount = 0;
  let skippedProtectedCount = 0;
  let failedCount = 0;
  let knownReclaimedBytes = 0;
  let unknownSizeRemovedCount = 0;
  const removedEntryIds: string[] = [];
  const details: string[] = [];

  for (const candidate of plan.candidates) {
    // Revalidate ownership and active protection right before deletion.
    if (!isKnownAppCacheName(candidate.cacheName) || candidate.cacheName.startsWith('workbox-precache')) {
      skippedProtectedCount += 1;
      details.push(`Skipped protected or unowned cache entry: ${candidate.displayLabel}`);
      continue;
    }

    if (candidate.runtimeId && activeRuntimeIds.has(candidate.runtimeId)) {
      skippedProtectedCount += 1;
      details.push(`Skipped newly active runtime asset: ${candidate.displayLabel} (${candidate.runtimeId})`);
      continue;
    }

    try {
      let cache = openedCaches.get(candidate.cacheName);
      if (!cache) {
        cache = await storage.open(candidate.cacheName);
        openedCaches.set(candidate.cacheName, cache);
      }

      // Inspect header again if runtime metadata became active after preview.
      const existing = await cache.match(candidate.requestUrl);
      if (!existing) {
        details.push(`Already absent: ${candidate.displayLabel}`);
        continue;
      }
      const liveRuntimeId = existing.headers.get('X-GBC-Runtime-Id') ?? candidate.runtimeId;
      if (liveRuntimeId && activeRuntimeIds.has(liveRuntimeId)) {
        skippedProtectedCount += 1;
        details.push(`Skipped active runtime entry on revalidation: ${candidate.displayLabel}`);
        continue;
      }

      const deleted = await cache.delete(candidate.requestUrl);
      if (deleted) {
        removedCount += 1;
        removedEntryIds.push(candidate.entryId);
        if (candidate.sizeBytes === null) {
          unknownSizeRemovedCount += 1;
        } else {
          knownReclaimedBytes += candidate.sizeBytes;
        }
        if (candidate.cacheName === RUNTIME_ASSET_CACHE_NAME && candidate.runtimeId && candidate.runtimeVersion) {
          await manager
            .invalidateEntry(candidate.runtimeId, candidate.runtimeVersion, candidate.requestUrl)
            .catch(() => {});
        }
        details.push(`Removed: ${candidate.displayLabel}`);
      } else {
        failedCount += 1;
        details.push(`Failed to remove: ${candidate.displayLabel}`);
      }
    } catch (err) {
      failedCount += 1;
      details.push(
        `Error removing ${candidate.displayLabel}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return {
    ok: failedCount === 0,
    removedCount,
    skippedProtectedCount,
    failedCount,
    knownReclaimedBytes,
    unknownSizeRemovedCount,
    removedEntryIds,
    details,
  };
}

/**
 * Storage persistence and quota evaluation service for GB Coder.
 *
 * Evaluates browser storage persistence capabilities using the StorageManager API:
 * - navigator.storage.persist()
 * - navigator.storage.persisted()
 * - navigator.storage.estimate()
 *
 * Provides safe detection, non-blocking persistence requests, and quota estimation
 * without promising permanent retention or blocking project creation.
 */

export const STORAGE_PERSIST_CHECKED_KEY = 'gbcoder_storage_persist_checked';
export const DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT = 80;

export interface StorageEstimateResult {
  usage: number;
  quota: number;
  percentUsed: number;
  availableBytes: number;
  isEstimate: true;
}

export interface StoragePersistenceStatus {
  isSupported: boolean;
  isPersisted: boolean;
  estimate: StorageEstimateResult | null;
  warning: string | null;
  isNearQuota: boolean;
}

export interface PersistenceRequestOptions {
  /** Bypass session-scoped throttling for explicit user-initiated retries. */
  force?: boolean;
}

export interface PersistenceRequestResult {
  persisted: boolean;
  supported: boolean;
  throttled?: boolean;
  reason?: string;
}

function readSessionCheckedFlag(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' &&
      sessionStorage.getItem(STORAGE_PERSIST_CHECKED_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeSessionCheckedFlag(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(STORAGE_PERSIST_CHECKED_KEY, 'true');
    }
  } catch {
    // sessionStorage unavailable or restricted
  }
}

function clearLegacyLocalStorageFlag(): void {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_PERSIST_CHECKED_KEY) !== null) {
      localStorage.removeItem(STORAGE_PERSIST_CHECKED_KEY);
    }
  } catch {
    // localStorage unavailable or restricted
  }
}

/**
 * Returns true if the browser supports the StorageManager persistence API.
 */
export function isPersistenceSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.persist === 'function' &&
    typeof navigator.storage.persisted === 'function'
  );
}

/**
 * Queries whether the current origin has already been granted persistent storage.
 */
export async function isStoragePersisted(): Promise<boolean> {
  if (!isPersistenceSupported()) return false;
  try {
    return await navigator.storage.persisted();
  } catch {
    return false;
  }
}

/**
 * Requests persistent storage from the browser if supported and not previously granted.
 * Uses session-scoped throttling (`sessionStorage`) so declines never suppress retries
 * permanently across browser restarts, and supports `{ force: true }` for explicit retries.
 * Never throws, never blocks the caller, and never guarantees permanent retention.
 */
export async function requestStoragePersistence(
  options: PersistenceRequestOptions = {},
): Promise<PersistenceRequestResult> {
  if (!isPersistenceSupported()) {
    return {
      persisted: false,
      supported: false,
      reason: 'StorageManager persistence API is not supported in this browser.',
    };
  }

  try {
    // Clean up legacy permanent localStorage throttle flag without touching project data.
    clearLegacyLocalStorageFlag();

    const alreadyPersisted = await navigator.storage.persisted();
    if (alreadyPersisted) {
      return {
        persisted: true,
        supported: true,
        reason: 'Persistent storage is already granted for this origin.',
      };
    }

    if (!options.force && readSessionCheckedFlag()) {
      return {
        persisted: false,
        supported: true,
        throttled: true,
        reason: 'Persistence was already evaluated this session. Use Retry to request again.',
      };
    }

    const granted = await navigator.storage.persist();
    writeSessionCheckedFlag();

    return {
      persisted: granted,
      supported: true,
      reason: granted
        ? 'Persistent storage granted (helps reduce browser eviction, though data should still be backed up).'
        : 'Browser declined persistent storage permission. Existing local projects remain accessible.',
    };
  } catch (err) {
    return {
      persisted: false,
      supported: true,
      reason: `Storage persistence request failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Retrieves the current storage quota and estimated usage (always marked as an estimate).
 */
export async function getStorageEstimate(): Promise<StorageEstimateResult | null> {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.storage === 'undefined' ||
    typeof navigator.storage.estimate !== 'function'
  ) {
    return null;
  }

  try {
    const estimate = await navigator.storage.estimate();
    const usage = estimate.usage ?? 0;
    const quota = estimate.quota ?? 0;
    const percentUsed = quota > 0 ? (usage / quota) * 100 : 0;
    const availableBytes = Math.max(0, quota - usage);

    return {
      usage,
      quota,
      percentUsed,
      availableBytes,
      isEstimate: true,
    };
  } catch {
    return null;
  }
}

export function isNearStorageQuota(
  estimate: StorageEstimateResult | null,
  thresholdPercent: number = DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT,
): boolean {
  return Boolean(estimate && estimate.quota > 0 && estimate.percentUsed >= thresholdPercent);
}

/**
 * Returns a comprehensive status report for diagnostics and UI indicators.
 */
export async function getStoragePersistenceStatus(
  thresholdPercent: number = DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT,
): Promise<StoragePersistenceStatus> {
  const supported = isPersistenceSupported();
  const persisted = await isStoragePersisted();
  const estimate = await getStorageEstimate();
  const isNearQuota = isNearStorageQuota(estimate, thresholdPercent);

  let warning: string | null = null;
  if (isNearQuota && estimate) {
    warning = `Estimated browser storage is nearly full (${estimate.percentUsed.toFixed(1)}% used). Export a workspace backup or prune old snapshots to avoid write errors.`;
  } else if (!persisted) {
    warning =
      'Browser storage is best-effort and may be evicted under disk pressure. Export workspace backups periodically.';
  }

  return {
    isSupported: supported,
    isPersisted: persisted,
    estimate,
    warning,
    isNearQuota,
  };
}

export const storagePersistenceService = {
  isPersistenceSupported,
  isStoragePersisted,
  requestStoragePersistence,
  getStorageEstimate,
  getStoragePersistenceStatus,
  isNearStorageQuota,
};


/**
 * Cross-Tab Single-Writer Database Lease (EXTRA-03H / FT-02).
 *
 * Uses the standard Web Locks API (`navigator.locks`) when available so that
 * only one browser tab can hold a writable session for a given `(projectId, databaseId)`
 * at a time. When a tab closes or crashes, the browser automatically releases the lock.
 *
 * Fallback when `navigator.locks` is unavailable or rejects: uses a conservative
 * `localStorage` lease with TTL expiry, heartbeat renewal, post-write tie-break
 * re-read, and `beforeunload` cleanup so browsers without Web Locks cannot silently
 * overwrite another tab's committed database state.
 */

export interface CrossTabDbLease {
  acquired: boolean;
  lockName: string;
  mechanism: 'web-locks' | 'local-storage-lease' | 'unavailable';
  release: () => void;
  /**
   * Re-checks that this lease still owns the database before a persistent write.
   * Returns `{ ok: false, reason }` if a fallback lease expired/was reclaimed or
   * if exclusive cross-tab coordination is unavailable.
   */
  verifyOwnership: () => { ok: boolean; reason?: string };
  reason?: string;
}

const LEASE_KEY_PREFIX = 'gb-coder-db-lease:';
const LEASE_TTL_MS = 15_000;
const LEASE_HEARTBEAT_MS = 5_000;

interface StoredLeaseRecord {
  holderId: string;
  acquiredAt: number;
  expiresAt: number;
}

function createHolderId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `lease-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) return null;
    const ls = globalThis.localStorage;
    if (!ls || typeof ls.getItem !== 'function' || typeof ls.setItem !== 'function' || typeof ls.removeItem !== 'function') {
      return null;
    }
    return ls;
  } catch {
    return null;
  }
}

function parseLease(raw: string | null): StoredLeaseRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredLeaseRecord>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.holderId === 'string' &&
      typeof parsed.expiresAt === 'number' &&
      Number.isFinite(parsed.expiresAt)
    ) {
      return {
        holderId: parsed.holderId,
        acquiredAt: typeof parsed.acquiredAt === 'number' ? parsed.acquiredAt : 0,
        expiresAt: parsed.expiresAt,
      };
    }
  } catch {
    // Malformed lease value treated as absent.
  }
  return null;
}

function acquireLocalStorageLease(lockName: string): CrossTabDbLease {
  const storage = getSafeLocalStorage();
  if (!storage) {
    const unavailableReason =
      'Cross-tab single-writer locking is unavailable in this browser (no Web Locks or localStorage). Persistent writes are restricted to prevent silent cross-tab overwrites; use an in-memory database or a browser supporting Web Locks.';
    return {
      acquired: true,
      lockName,
      mechanism: 'unavailable',
      release: () => {},
      verifyOwnership: () => ({ ok: false, reason: unavailableReason }),
      reason: unavailableReason,
    };
  }

  const key = `${LEASE_KEY_PREFIX}${lockName}`;
  const holderId = createHolderId();
  const now = Date.now();

  try {
    const existing = parseLease(storage.getItem(key));
    if (existing && existing.expiresAt > now && existing.holderId !== holderId) {
      return {
        acquired: false,
        lockName,
        mechanism: 'local-storage-lease',
        release: () => {},
        verifyOwnership: () => ({ ok: false, reason: 'Lease not acquired.' }),
        reason:
          'This database is currently open in another browser tab (localStorage fallback lease). Close it in the other tab before opening or deleting it here to prevent data loss.',
      };
    }

    const record: StoredLeaseRecord = {
      holderId,
      acquiredAt: now,
      expiresAt: now + LEASE_TTL_MS,
    };
    storage.setItem(key, JSON.stringify(record));

    // Conservative re-read check to detect simultaneous acquisition races across tabs.
    const verified = parseLease(storage.getItem(key));
    if (!verified || verified.holderId !== holderId) {
      return {
        acquired: false,
        lockName,
        mechanism: 'local-storage-lease',
        release: () => {},
        verifyOwnership: () => ({ ok: false, reason: 'Lease not acquired.' }),
        reason:
          'Another browser tab acquired this database lock simultaneously (localStorage fallback lease). Close it in the other tab and retry.',
      };
    }
  } catch {
    const unavailableReason =
      'Cross-tab single-writer locking is unavailable because browser storage refused the lease write. Persistent writes are restricted to prevent silent cross-tab overwrites.';
    return {
      acquired: true,
      lockName,
      mechanism: 'unavailable',
      release: () => {},
      verifyOwnership: () => ({ ok: false, reason: unavailableReason }),
      reason: unavailableReason,
    };
  }

  let released = false;
  let lost = false;
  const heartbeat = setInterval(() => {
    if (released || lost) return;
    try {
      const current = parseLease(storage.getItem(key));
      if (!current || current.holderId === holderId) {
        storage.setItem(
          key,
          JSON.stringify({
            holderId,
            acquiredAt: current?.acquiredAt ?? now,
            expiresAt: Date.now() + LEASE_TTL_MS,
          } satisfies StoredLeaseRecord),
        );
      } else {
        lost = true;
        clearInterval(heartbeat);
      }
    } catch {
      // Ignore transient quota/storage errors during heartbeat; verifyOwnership will fail closed if expired.
    }
  }, LEASE_HEARTBEAT_MS);
  if (typeof (heartbeat as { unref?: () => void }).unref === 'function') {
    (heartbeat as { unref: () => void }).unref();
  }

  const release = () => {
    if (released) return;
    released = true;
    clearInterval(heartbeat);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeunload', release);
    }
    try {
      const current = parseLease(storage.getItem(key));
      if (current && current.holderId === holderId) {
        storage.removeItem(key);
      }
    } catch {
      // Ignore storage cleanup errors on teardown.
    }
  };

  const verifyOwnership = (): { ok: boolean; reason?: string } => {
    if (released) {
      return { ok: false, reason: 'Cross-tab database lease was already released. Reopen the database before writing.' };
    }
    if (lost) {
      return {
        ok: false,
        reason: 'Cross-tab database lease was reclaimed by another browser tab. Write blocked to protect newer data. Reopen the database first.',
      };
    }
    try {
      const current = parseLease(storage.getItem(key));
      if (!current || current.holderId !== holderId || current.expiresAt <= Date.now()) {
        lost = true;
        clearInterval(heartbeat);
        return {
          ok: false,
          reason:
            'Cross-tab database lease expired or changed ownership. Write blocked to protect newer data. Reopen the database to refresh.',
        };
      }
      // Refresh TTL synchronously on verified write ownership.
      storage.setItem(
        key,
        JSON.stringify({
          holderId,
          acquiredAt: current.acquiredAt,
          expiresAt: Date.now() + LEASE_TTL_MS,
        } satisfies StoredLeaseRecord),
      );
      return { ok: true };
    } catch {
      return {
        ok: false,
        reason: 'Could not verify cross-tab database lease ownership. Write blocked to prevent silent overwrites.',
      };
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', release);
  }

  return {
    acquired: true,
    lockName,
    mechanism: 'local-storage-lease',
    release,
    verifyOwnership,
  };
}

export function buildDatabaseLockName(projectId: string, databaseId: string): string {
  return `gb-coder-db-lock:${encodeURIComponent(projectId)}:${encodeURIComponent(databaseId)}`;
}

export async function acquireDatabaseCrossTabLock(
  projectId: string,
  databaseId: string,
): Promise<CrossTabDbLease> {
  const lockName = buildDatabaseLockName(projectId, databaseId);
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks || typeof locks.request !== 'function') {
    return acquireLocalStorageLease(lockName);
  }

  return new Promise<CrossTabDbLease>((resolve) => {
    let settled = false;
    let releaseLock!: () => void;
    const heldPromise = new Promise<void>((res) => {
      releaseLock = res;
    });

    const release = () => {
      if (releaseLock) releaseLock();
    };

    void locks
      .request(lockName, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) {
          if (!settled) {
            settled = true;
            resolve({
              acquired: false,
              lockName,
              mechanism: 'web-locks',
              release: () => {},
              verifyOwnership: () => ({ ok: false, reason: 'Lock not acquired.' }),
              reason:
                'This database is currently open in another browser tab (single-writer lock). Close it in the other tab before opening or deleting it here to prevent data loss.',
            });
          }
          return;
        }
        if (!settled) {
          settled = true;
          resolve({
            acquired: true,
            lockName,
            mechanism: 'web-locks',
            release,
            verifyOwnership: () => ({ ok: true }),
          });
        }
        await heldPromise;
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          resolve(acquireLocalStorageLease(lockName));
        }
      });
  });
}

export async function isDatabaseLockedByAnotherTab(
  projectId: string,
  databaseId: string,
): Promise<boolean> {
  const lease = await acquireDatabaseCrossTabLock(projectId, databaseId);
  if (lease.acquired) {
    lease.release();
    return false;
  }
  return true;
}

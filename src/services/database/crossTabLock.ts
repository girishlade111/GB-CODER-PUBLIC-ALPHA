/**
 * Cross-Tab Single-Writer Database Lease (EXTRA-03H).
 *
 * Uses the standard Web Locks API (`navigator.locks`) when available so that
 * only one browser tab can hold a writable session for a given `(projectId, databaseId)`
 * at a time. When a tab closes or crashes, the browser automatically releases the lock,
 * eliminating stale lock files and preventing silent IndexedDB snapshot overwrites.
 */

export interface CrossTabDbLease {
  acquired: boolean;
  lockName: string;
  mechanism: 'web-locks' | 'unavailable';
  release: () => void;
  reason?: string;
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
    return {
      acquired: true,
      lockName,
      mechanism: 'unavailable',
      release: () => {},
    };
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
          });
        }
        await heldPromise;
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          resolve({
            acquired: true,
            lockName,
            mechanism: 'unavailable',
            release: () => {},
          });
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

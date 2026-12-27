/**
 * Zero-dependency identity helpers for Disposable Guest Sessions (Issue #91 / F-P11B-01).
 *
 * Kept intentionally tiny and dependency-free so core persistence modules
 * (`projectDatabase`, `multiProjectWorkspaceStore`, `checkpointStore`,
 * `aiOperationHistoryStore`) can reject guest IDs without pulling guest UI
 * or workspace services into the initial bundle.
 */

export const GUEST_SESSION_ID_PREFIX = 'guest-session-';
export const GUEST_PROJECT_ID_PREFIX = 'guest-proj-';

function randomToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    }
  } catch {
    // Non-secure contexts or restricted runtimes fall back to timestamp + random.
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Returns true if `id` belongs to a disposable guest project or session.
 * Permanent projects created via `projectDatabase.createProject()` never use
 * the `guest-` prefix.
 */
export function isGuestProjectId(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  return trimmed.startsWith('guest-') || trimmed.startsWith(GUEST_PROJECT_ID_PREFIX);
}

/** Generates a fresh, tab-local guest session ID and guest project ID. */
export function createGuestSessionIdentity(): { sessionId: string; projectId: string } {
  const token = randomToken();
  return {
    sessionId: `${GUEST_SESSION_ID_PREFIX}${token}`,
    projectId: `${GUEST_PROJECT_ID_PREFIX}${token}`,
  };
}

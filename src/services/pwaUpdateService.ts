/**
 * Safe user-controlled PWA update lifecycle manager.
 *
 * Replaces silent mid-session autoUpdate reloads with explicit prompt-based
 * updates so active editing sessions and unsaved buffers are never destroyed.
 */

export interface PwaUpdateState {
  supported: boolean;
  needRefresh: boolean;
  offlineReady: boolean;
  postponed: boolean;
  isUpdating: boolean;
  error: string | null;
}

type PwaUpdateListener = () => void;

const listeners = new Set<PwaUpdateListener>();
let applySwUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let initialized = false;

let state: PwaUpdateState = {
  supported: typeof window !== 'undefined' && 'serviceWorker' in navigator,
  needRefresh: false,
  offlineReady: false,
  postponed: false,
  isUpdating: false,
  error: null,
};

function patchState(partial: Partial<PwaUpdateState>): void {
  state = { ...state, ...partial };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must not break update coordination
    }
  }
}

export function getPwaUpdateState(): PwaUpdateState {
  return state;
}

export function subscribePwaUpdate(listener: PwaUpdateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function postponePwaUpdate(): void {
  patchState({ postponed: true });
}

export function dismissOfflineReady(): void {
  patchState({ offlineReady: false });
}

/**
 * Registers the VitePWA service worker in prompt mode.
 * Safe no-op in SSR, Node test environments, and dev servers without SW support.
 */
export async function registerPwaUpdates(): Promise<void> {
  if (initialized) return;
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  initialized = true;

  try {
    const { registerSW } = await import('virtual:pwa-register');
    applySwUpdateFn = registerSW({
      immediate: false,
      onNeedRefresh() {
        patchState({ needRefresh: true, postponed: false, error: null });
      },
      onOfflineReady() {
        patchState({ offlineReady: true, error: null });
      },
      onRegisterError(err: unknown) {
        patchState({
          error: err instanceof Error ? err.message : 'Service worker registration failed.',
        });
      },
    });
  } catch {
    // Non-PWA dev mode or virtual module unavailable; keep app fully usable.
  }
}

/**
 * Flushes pending editor writes via `beforeReload` before activating the waiting
 * service worker. If `beforeReload` returns false or throws, the update is aborted
 * so no unsaved work is lost.
 */
export async function applyPwaUpdate(
  beforeReload?: () => Promise<boolean>,
): Promise<{ applied: boolean; reason?: string }> {
  if (!applySwUpdateFn) {
    return { applied: false, reason: 'No pending service worker update is available.' };
  }

  patchState({ isUpdating: true, error: null });

  try {
    if (beforeReload) {
      const safeToReload = await beforeReload();
      if (!safeToReload) {
        patchState({
          isUpdating: false,
          error: 'Update paused because pending project changes could not be saved safely.',
        });
        return { applied: false, reason: 'Unsaved changes could not be flushed.' };
      }
    }

    await applySwUpdateFn(true);
    return { applied: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to apply update.';
    patchState({ isUpdating: false, error: msg });
    return { applied: false, reason: msg };
  }
}

export const pwaUpdateService = {
  getState: getPwaUpdateState,
  subscribe: subscribePwaUpdate,
  register: registerPwaUpdates,
  postpone: postponePwaUpdate,
  dismissOfflineReady,
  apply: applyPwaUpdate,
};

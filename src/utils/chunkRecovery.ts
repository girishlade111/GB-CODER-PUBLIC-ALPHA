/**
 * React-free core for resilient loading of code-split chunks.
 *
 * Kept separate from `loadChunk.ts` so services that are themselves lazily
 * loaded (the import engine, backup services, archive services) can route their
 * own dynamic imports through the same recovery without pulling React into
 * their chunk.
 *
 * ## The failure this exists to fix
 *
 * The app is a long-lived single page app whose assets carry content hashes, and
 * it is installed as a PWA whose service worker *precaches* `index.html` and
 * serves navigations from that cache. Both facts together produce a specific,
 * guaranteed breakage:
 *
 *  1. A tab loads `index.html`, which references `importEngine-<hashA>.js`.
 *  2. A new version is deployed. Every chunk gets a new hash and the old files
 *     are removed from the server.
 *  3. The tab is still running the old HTML, so the first time the user does
 *     something that needs a not-yet-fetched chunk, it requests `<hashA>` — which
 *     now 404s. The browser reports:
 *       "Failed to fetch dynamically imported module: .../jszip.min-<hashA>.js"
 *
 * Nothing about the feature is broken; the app is simply asking for a file that
 * no longer exists. It cannot be fixed by retrying the same URL, because the URL
 * itself is stale — the only cure is to get fresh HTML.
 *
 * ## What this does
 *
 * One retry to absorb a genuine network blip, then, if the failure looks like a
 * stale chunk reference, it clears the service worker and its caches and reloads
 * once. Unregistering is deliberate: it guarantees the next navigation bypasses
 * the cached `index.html` and gets the current asset names. `vite-plugin-pwa`
 * re-registers on that load, so the PWA is not lost.
 *
 * Only the Cache Storage API is cleared. Projects live in `localStorage`, which
 * is untouched, so recovery cannot cost the user their work. Small, explicit
 * UI-state snapshots (the repository URL and selected ref of an import in
 * progress) are written to `sessionStorage` before the reload so the user does
 * not have to retype anything.
 */

/** Timestamp of the last self-heal, so a real outage cannot become a reload loop. */
const RECOVERY_KEY = 'gbcoder_chunk_recovery_at';

/*
 * Time-based rather than a one-shot flag. A one-shot flag is loop-safe but means
 * a tab that has recovered once can never recover again — and this is an editor
 * people leave open for days, across more than one deploy. A cooldown gives both
 * properties: an immediate repeat failure (a genuine outage, or a chunk that is
 * missing for some other reason) cannot reload again, while a fresh deploy an
 * hour later still heals itself.
 */
const RECOVERY_COOLDOWN_MS = 60_000;

const RETRY_DELAY_MS = 500;

/** Prefix for short-lived UI state snapshots restored after a recovery reload. */
const SNAPSHOT_PREFIX = 'gbcoder_recovery_state:';

/**
 * Cache names owned by GB Coder's own service worker.
 *
 * Recovery must not wipe caches belonging to anything else on the origin (the
 * marketing site, other apps, or a co-hosted tool). Only the precache that holds
 * the stale `index.html` and hashed chunks is deleted; the runtime caches for
 * fonts and images are left alone so offline behaviour survives recovery.
 */
const GBCODER_CACHE_PREFIXES = ['workbox-precache', 'gbcoder'];
const GBCODER_SHELL_CACHE_PREFIXES = ['workbox-precache', 'gbcoder-app-chunks-cache'];

/** True when a Cache Storage key belongs to GB Coder. */
export const isGBCoderCacheName = (name: string): boolean =>
  GBCODER_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix));

/**
 * True when a Cache Storage key holds GB Coder's versioned app shell or hashed
 * JS/CSS chunks that must be evicted during stale-chunk recovery. Runtime caches
 * for fonts, images, and pinned CDN packages are preserved for offline use.
 */
export const isGBCoderStaleShellCache = (name: string): boolean =>
  GBCODER_SHELL_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix));

/**
 * True when a service worker registration belongs to GB Coder.
 *
 * The app's worker is registered at scope `/app/` from `/app/sw.js`. A worker
 * registered by another app on the same origin must never be unregistered by
 * recovery.
 */
export const isGBCoderServiceWorker = (registration: ServiceWorkerRegistration): boolean => {
  try {
    const scopePath = new URL(registration.scope).pathname;
    if (scopePath === '/app/' || scopePath.startsWith('/app/')) return true;
    const scriptUrl = registration.active?.scriptURL || registration.waiting?.scriptURL || registration.installing?.scriptURL || '';
    return scriptURLPath(scriptUrl).startsWith('/app/');
  } catch {
    return false;
  }
};

const scriptURLPath = (scriptUrl: string): string => {
  try {
    return new URL(scriptUrl).pathname;
  } catch {
    return scriptUrl;
  }
};

/**
 * Guards that must pass before recovery is allowed to reload the page.
 *
 * The editor registers one that flushes pending edits and refuses the reload
 * when they cannot be persisted, so recovery can never cost the user unsaved
 * work. A guard returns `{ ok: false, reason }` to block the reload.
 */
export type RecoveryGuard = () =>
  | Promise<{ ok: boolean; reason?: string }>
  | { ok: boolean; reason?: string };

const recoveryGuards = new Set<RecoveryGuard>();

/** Registers a guard; returns an unregister function. */
export const registerRecoveryGuard = (guard: RecoveryGuard): (() => void) => {
  recoveryGuards.add(guard);
  return () => {
    recoveryGuards.delete(guard);
  };
};

const runRecoveryGuards = async (): Promise<{ ok: boolean; reason?: string }> => {
  for (const guard of recoveryGuards) {
    try {
      const verdict = await guard();
      if (verdict && verdict.ok === false) return verdict;
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'Unsaved work could not be preserved.',
      };
    }
  }
  return { ok: true };
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * True when an error is a module/chunk fetch failure rather than an error thrown
 * *by* the module once it ran.
 *
 * The wording differs per engine, so all the known phrasings are matched:
 * Chromium and Safari report "Failed to fetch dynamically imported module" and
 * "Importing a module script failed", Firefox uses "error loading dynamically
 * imported module", and bundler-generated loaders throw `ChunkLoadError`.
 */
export const isChunkLoadError = (error: unknown): boolean => {
  const message =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '');
  return /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|chunkloaderror|loading chunk \S+ failed|failed to import/i.test(
    message,
  );
};

/** True when enough time has passed since the last self-heal to try another. */
const canRecover = (): boolean => {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RECOVERY_KEY)) || 0;
  } catch {
    // Private mode or blocked storage: allow one attempt rather than none.
    return true;
  }
  return Date.now() - last > RECOVERY_COOLDOWN_MS;
};

const markRecoveryAttempted = (): void => {
  try {
    sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
  } catch {
    /* the guard is best-effort; a reload is still preferable to a dead app */
  }
};

/**
 * Saves a small piece of UI state so it survives the recovery reload.
 *
 * Best-effort: a snapshot is a convenience, never a requirement for recovery.
 */
export const saveRecoverySnapshot = (key: string, value: unknown): void => {
  try {
    sessionStorage.setItem(`${SNAPSHOT_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    /* ignore */
  }
};

/** Reads and clears a snapshot saved before a recovery reload. */
export const consumeRecoverySnapshot = <T>(key: string): T | null => {
  try {
    const raw = sessionStorage.getItem(`${SNAPSHOT_PREFIX}${key}`);
    if (!raw) return null;
    sessionStorage.removeItem(`${SNAPSHOT_PREFIX}${key}`);
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

/**
 * Drops GB Coder's own service worker and precache, then reloads.
 *
 * Scoped deliberately: only the `/app/` service worker registration and the
 * caches GB Coder owns are touched. Anything else on the origin — the marketing
 * site's caches, another app's worker — is left alone, and the font/image
 * runtime caches survive so offline behaviour is not lost.
 *
 * Best-effort throughout: if any step is unavailable or throws, the reload still
 * happens, because a plain reload is strictly better than staying on a build
 * whose chunks have gone. Guards run first: when unsaved work cannot be
 * preserved the reload is refused and the caller surfaces an actionable error.
 */
const isBrowserOffline = (): boolean =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Verifies the origin is genuinely reachable over the network before purging
 * the Service Worker or caches. `navigator.onLine` can report true transiently
 * after a SW-served offline reload; a cache-busted HEAD probe catches real
 * disconnects so offline mode never wipes its own app shell.
 */
const isOriginReachable = async (): Promise<boolean> => {
  if (isBrowserOffline()) return false;
  if (typeof fetch !== 'function') return true;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
  try {
    const res = await fetch(`/app/index.html?__gb_probe=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller?.signal,
    });
    return res.status > 0;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

type PurgeOutcome = {
  reloaded: boolean;
  code?: 'CHUNK_LOAD_BLOCKED_UNSAVED' | 'CHUNK_LOAD_OFFLINE' | 'CHUNK_LOAD_FAILED';
  reason?: string;
};

const purgeAndReload = async (): Promise<PurgeOutcome> => {
  // Always flush/check recovery guards before probing the network or reloading
  // so unsaved editor buffers are preserved regardless of connectivity state.
  const verdict = await runRecoveryGuards();
  if (!verdict.ok) {
    return {
      reloaded: false,
      code: 'CHUNK_LOAD_BLOCKED_UNSAVED',
      reason: verdict.reason,
    };
  }

  if (!(await isOriginReachable())) {
    return {
      reloaded: false,
      code: 'CHUNK_LOAD_OFFLINE',
      reason: 'You are currently offline.',
    };
  }

  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      const ours = registrations.filter((registration) => isGBCoderServiceWorker(registration));
      await Promise.all(ours.map((registration) => registration.unregister()));
    }
  } catch {
    /* ignore */
  }

  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      const ours = keys.filter((key) => isGBCoderStaleShellCache(key));
      await Promise.all(ours.map((key) => caches.delete(key)));
    }
  } catch {
    /* ignore */
  }

  try {
    window.location.reload();
    return { reloaded: true };
  } catch (err) {
    return {
      reloaded: false,
      code: 'CHUNK_LOAD_FAILED',
      reason: err instanceof Error ? err.message : 'Page reload failed.',
    };
  }
};

/**
 * Loads a dynamically imported module, recovering from a stale-deploy failure.
 *
 * `label` is only used in the message shown if recovery has already been tried,
 * so it should read as a thing the user was doing: "The import engine".
 */
export const loadChunk = async <T>(
  load: () => Promise<T>,
  label = 'A part of the app',
): Promise<T> => {
  try {
    return await load();
  } catch (firstError) {
    // An error from inside the module must not be mistaken for a load failure.
    if (!isChunkLoadError(firstError)) throw firstError;

    // Never unregister the service worker or purge caches while offline.
    if (isBrowserOffline()) {
      const offline = new Error(
        `${label} is unavailable offline. Reconnect to the internet once to load it.`,
      );
      (offline as { code?: string }).code = 'CHUNK_LOAD_OFFLINE';
      throw offline;
    }

    await delay(RETRY_DELAY_MS);

    try {
      return await load();
    } catch (secondError) {
      if (!isChunkLoadError(secondError)) throw secondError;

      if (canRecover()) {
        markRecoveryAttempted();
        let outcome: PurgeOutcome;
        try {
          outcome = await purgeAndReload();
        } catch (err) {
          outcome = {
            reloaded: false,
            code: 'CHUNK_LOAD_FAILED',
            reason: err instanceof Error ? err.message : 'Recovery failed unexpectedly.',
          };
        }
        if (outcome.reloaded) {
          // Reload is in flight; this promise never usefully settles.
          const error = new Error(`${label} is being updated. Reloading…`);
          (error as { code?: string }).code = 'CHUNK_LOAD_RECOVERING';
          throw error;
        }
        if (outcome.code === 'CHUNK_LOAD_OFFLINE') {
          const offline = new Error(
            `${label} is unavailable offline. Cached offline assets and your saved work were preserved. ` +
              `Reconnect to the internet and try again.`,
          );
          (offline as { code?: string }).code = 'CHUNK_LOAD_OFFLINE';
          throw offline;
        }
        if (outcome.code === 'CHUNK_LOAD_FAILED') {
          const failed = new Error(
            `${label} could not be loaded because automatic recovery failed` +
              `${outcome.reason ? ` (${outcome.reason})` : ''}. Please refresh the page manually.`,
          );
          (failed as { code?: string }).code = 'CHUNK_LOAD_FAILED';
          throw failed;
        }
        // The reload was refused because unsaved work could not be preserved.
        const blocked = new Error(
          `${label} could not be loaded, and this tab is still on an older version of the app. ` +
            `Automatic reload was skipped so your unsaved work is not lost` +
            `${outcome.reason ? ` (${outcome.reason})` : ''}. Save your changes, then reload the page.`,
        );
        (blocked as { code?: string }).code = 'CHUNK_LOAD_BLOCKED_UNSAVED';
        throw blocked;
      }

      const error = new Error(
        `${label} could not be loaded. A new version was deployed and this tab is ` +
          'still on the old one. Please refresh the page — if that does not help, ' +
          'clear the site cache and try again.',
      );
      (error as { code?: string }).code = 'CHUNK_LOAD_FAILED';
      throw error;
    }
  }
};

/**
 * Loads a lazily-imported third-party dependency through the same recovery path.
 *
 * Every `import('jszip')` in the app goes through this: JSZip is the single
 * chunk most likely to be requested long after first paint (first export, first
 * import, first backup), which is exactly when a stale hash bites.
 */
export const loadJSZip = () =>
  loadChunk(() => import('jszip'), 'The archive engine');

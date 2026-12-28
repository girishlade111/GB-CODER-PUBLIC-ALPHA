/**
 * Monaco Editor Web Worker Environment Configuration for GB Coder.
 *
 * Configures `globalThis.MonacoEnvironment.getWorker` using Vite's native `?worker`
 * bundling. Each worker is bundled as an isolated, same-origin ES module worker,
 * completely offloading syntax validation, tokenization, and language services from
 * the main browser thread without triggering cross-origin worker script restrictions
 * or COEP / CSP blocking.
 */

import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

export interface MonacoWorkerStats {
  editor: number;
  json: number;
  css: number;
  html: number;
  typescript: number;
  optionalTsWorkerUnavailable: boolean;
  unavailableWorkers: string[];
}

const workerStats: MonacoWorkerStats = {
  editor: 0,
  json: 0,
  css: 0,
  html: 0,
  typescript: 0,
  optionalTsWorkerUnavailable: false,
  unavailableWorkers: [],
};

function recordUnavailableWorker(label: string): void {
  if (!workerStats.unavailableWorkers.includes(label)) {
    workerStats.unavailableWorkers.push(label);
  }
}

/**
 * Guards Monaco workers against bare script-load failure `Event` objects
 * during offline transitions (when an uncached lazy worker fetch is aborted
 * or disconnected) while letting real JS runtime errors (events carrying a
 * message, filename, lineno, or error object) propagate normally.
 */
function attachOfflineWorkerErrorGuard(worker: Worker, label: string): Worker {
  worker.addEventListener('error', (event) => {
    const isBareLoadEvent =
      !event.message &&
      !event.lineno &&
      !event.colno &&
      (event as ErrorEvent).error == null;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const isTs = label === 'typescript' || label === 'javascript';

    // Stop bare load-failure Events when offline or when a lazy worker script failed
    // to load during an offline/reload transition (e.g. Chromium switching offline).
    if (isBareLoadEvent && (isOffline || isTs || optionalTsWorkerCached === false || !event.filename)) {
      if (isTs) {
        workerStats.optionalTsWorkerUnavailable = true;
      }
      recordUnavailableWorker(label);
      console.warn(
        `[Monaco] Worker "${label}" failed to load while offline or uncached; basic editing and syntax highlighting remain active.`,
      );
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });
  return worker;
}

const APP_CHUNKS_CACHE_NAME = 'gbcoder-app-chunks-cache';
const OFFLINE_EDITOR_MANIFEST_URL = '/app/offline-editor-manifest.json';

interface TsModeConfiguration {
  completionItems: boolean;
  hovers: boolean;
  documentSymbols: boolean;
  definitions: boolean;
  references: boolean;
  documentHighlights: boolean;
  rename: boolean;
  diagnostics: boolean;
  documentRangeFormattingEdits: boolean;
  signatureHelp: boolean;
  onTypeFormattingEdits: boolean;
  codeActions: boolean;
  inlayHints: boolean;
}

const DISABLED_TS_MODE_CONFIG: TsModeConfiguration = {
  completionItems: false,
  hovers: false,
  documentSymbols: false,
  definitions: false,
  references: false,
  documentHighlights: false,
  rename: false,
  diagnostics: false,
  documentRangeFormattingEdits: false,
  signatureHelp: false,
  onTypeFormattingEdits: false,
  codeActions: false,
  inlayHints: false,
};

const ENABLED_TS_MODE_CONFIG: TsModeConfiguration = {
  completionItems: true,
  hovers: true,
  documentSymbols: true,
  definitions: true,
  references: true,
  documentHighlights: true,
  rename: true,
  diagnostics: true,
  documentRangeFormattingEdits: true,
  signatureHelp: true,
  onTypeFormattingEdits: true,
  codeActions: true,
  inlayHints: true,
};

interface MonacoTsDefaultsLike {
  setModeConfiguration?: (config: TsModeConfiguration) => void;
}

interface MonacoWithTsLike {
  typescript?: {
    javascriptDefaults?: MonacoTsDefaultsLike;
    typescriptDefaults?: MonacoTsDefaultsLike;
  };
}

let optionalTsWorkerCached: boolean | null = null;
let optionalTsWorkerReachable: boolean | null = null;
let optionalTsProbePromise: Promise<boolean> | null = null;

export function getOptionalTsWorkerCached(): boolean | null {
  return optionalTsWorkerCached;
}

export function getOptionalTsWorkerReady(): boolean | null {
  return optionalTsWorkerReachable;
}

async function checkWorkerUrlReachable(url: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export function probeOptionalTsWorkerCached(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof caches === 'undefined') {
    optionalTsWorkerCached = false;
    optionalTsWorkerReachable = typeof navigator === 'undefined' || navigator.onLine !== false;
    return Promise.resolve(false);
  }
  if (optionalTsProbePromise) {
    return optionalTsProbePromise;
  }
  optionalTsProbePromise = (async () => {
    try {
      const cache = await caches.open(APP_CHUNKS_CACHE_NAME);
      let optionalUrls: string[] = [];
      try {
        const res = await fetch(OFFLINE_EDITOR_MANIFEST_URL, { cache: 'no-store' });
        if (res.ok) {
          const manifest = (await res.json()) as { optional?: unknown };
          if (Array.isArray(manifest.optional)) {
            optionalUrls = manifest.optional.filter((u): u is string => typeof u === 'string' && u.length > 0);
          }
        }
      } catch {
        // Offline without cached manifest: verify directly against CacheStorage keys below.
      }

      if (optionalUrls.length > 0) {
        const matches = await Promise.all(
          optionalUrls.map(async (url) => {
            const absUrl = new URL(url, window.location.origin).toString();
            const hit = await cache.match(absUrl);
            if (hit) return true;
            return Boolean(await caches.match(absUrl));
          }),
        );
        optionalTsWorkerCached = matches.every(Boolean);
      } else {
        const keys = await cache.keys();
        optionalTsWorkerCached = keys.some((req) => /\/assets\/ts\.worker-[^/?]+\.js$/i.test(req.url));
      }

      if (optionalTsWorkerCached) {
        optionalTsWorkerReachable = true;
      } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        optionalTsWorkerReachable = false;
      } else if (optionalUrls.length > 0) {
        const absUrl = new URL(optionalUrls[0], window.location.origin).toString();
        optionalTsWorkerReachable = await checkWorkerUrlReachable(absUrl);
      } else {
        optionalTsWorkerReachable = await checkWorkerUrlReachable(OFFLINE_EDITOR_MANIFEST_URL);
      }

      const winMonaco = (window as unknown as { monaco?: unknown }).monaco;
      if (winMonaco) {
        applyOfflineTsModeGuard(winMonaco);
      }
      return optionalTsWorkerCached;
    } catch {
      optionalTsWorkerCached = false;
      optionalTsWorkerReachable = false;
      return false;
    } finally {
      optionalTsProbePromise = null;
    }
  })();
  return optionalTsProbePromise;
}

/**
 * Prevents Monaco 0.58's tsMode WorkerManager (which bypasses MonacoEnvironment.getWorker)
 * from spawning an uncached optional ts.worker when offline or unreachable. Uses actual
 * CacheStorage + HEAD reachability rather than trusting navigator.onLine alone. Basic
 * editing, Monarch syntax highlighting, and built-in textual word highlighting stay active.
 */
export function applyOfflineTsModeGuard(monaco: unknown): void {
  const ts = (monaco as MonacoWithTsLike | null | undefined)?.typescript;
  if (!ts) return;

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (optionalTsWorkerReachable === false || (isOffline && optionalTsWorkerCached === false)) {
    workerStats.optionalTsWorkerUnavailable = true;
    ts.javascriptDefaults?.setModeConfiguration?.(DISABLED_TS_MODE_CONFIG);
    ts.typescriptDefaults?.setModeConfiguration?.(DISABLED_TS_MODE_CONFIG);
    console.warn(
      '[Monaco] Optional JS/TS language worker unavailable offline; disabling semantic TS worker providers while keeping basic editing, syntax highlighting, and textual word highlighting active.',
    );
  } else if (optionalTsWorkerReachable === true || optionalTsWorkerCached === true) {
    workerStats.optionalTsWorkerUnavailable = false;
    ts.javascriptDefaults?.setModeConfiguration?.(ENABLED_TS_MODE_CONFIG);
    ts.typescriptDefaults?.setModeConfiguration?.(ENABLED_TS_MODE_CONFIG);
  }
}

export function getMonacoWorkerStats(): Readonly<MonacoWorkerStats> {
  return { ...workerStats };
}

export function setupMonacoEnvironment(): void {
  if (typeof window === 'undefined') return;

  // Prevent duplicate definition if already configured
  const existing = (window as unknown as { MonacoEnvironment?: { getWorker?: unknown } }).MonacoEnvironment;
  if (existing && typeof existing.getWorker === 'function') {
    return;
  }

  (window as unknown as { MonacoEnvironment: { getWorker: (workerId: string, label: string) => Worker } }).MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
      if (label === 'json') {
        workerStats.json++;
        return attachOfflineWorkerErrorGuard(new jsonWorker(), label);
      }
      if (label === 'css' || label === 'scss' || label === 'less') {
        workerStats.css++;
        return attachOfflineWorkerErrorGuard(new cssWorker(), label);
      }
      if (label === 'html' || label === 'handlebars' || label === 'razor') {
        workerStats.html++;
        return attachOfflineWorkerErrorGuard(new htmlWorker(), label);
      }
      if (label === 'typescript' || label === 'javascript') {
        workerStats.typescript++;
        return attachOfflineWorkerErrorGuard(new tsWorker(), label);
      }
      workerStats.editor++;
      return attachOfflineWorkerErrorGuard(new editorWorker(), label || 'editor');
    },
  };

  (window as unknown as { __gbCoderWorkerStats: MonacoWorkerStats }).__gbCoderWorkerStats = workerStats;
}

// Automatically configure when imported in browser environment
setupMonacoEnvironment();
// Kick off optional TS worker cache + reachability probe inside the lazy editor chunk.
if (typeof window !== 'undefined') {
  void probeOptionalTsWorkerCached();
  window.addEventListener('online', () => {
    void probeOptionalTsWorkerCached();
  });
  window.addEventListener('offline', () => {
    void probeOptionalTsWorkerCached();
  });
}

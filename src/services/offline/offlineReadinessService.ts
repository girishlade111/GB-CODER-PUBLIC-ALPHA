/**
 * On-Demand Offline Readiness Checker & Explicit Preparation Service (Issue #59 / Phase 11A).
 *
 * Design invariants:
 * - Never infers offline readiness solely from `navigator.onLine`.
 * - Never assumes a single cached URL proves an entire runtime is ready.
 * - Reuses existing `runtimeCacheManager`, `database/offlineReadiness`,
 *   `database/manifest`, `compiler/manifest`, and `pwaUpdateService`.
 * - Never downloads optional runtimes automatically on startup.
 * - Never bypasses SHA-256 or byte-length verification.
 */
import type { ProjectFile } from '../../types/files';
import {
  ASSEMBLYSCRIPT_ASC_BYTES,
  ASSEMBLYSCRIPT_CORE_BYTES,
  ASSEMBLYSCRIPT_VERSION,
  CLANG_WASM_VERSION,
  WABT_INDEX_BYTES,
  WABT_VERSION,
} from '../compiler/manifest';
import type { DatabaseEngineId } from '../database/contracts';
import {
  checkEngineOfflineReadiness,
  DATABASE_ENGINE_ASSET_SPECS,
  prepareEngineForOffline,
  type EngineOfflineReadiness,
} from '../database/offlineReadiness';
import { getPwaUpdateState } from '../pwaUpdateService';
import {
  inspectProjectExternalDependencies,
  type ProjectDependencyScanResult,
} from './projectDependencyInspector';

export type OfflineReadinessStatus = 'ready' | 'partial' | 'not-ready' | 'unknown';

export type OfflineCategoryId = 'edit' | 'preview' | 'run' | 'database' | 'backup';

export type CheckedResourceState = 'cached' | 'available' | 'missing' | 'network-required' | 'unknown';

export interface CheckedOfflineResource {
  name: string;
  state: CheckedResourceState;
  detail: string;
  cacheName?: string;
}

export interface OfflineCategoryAssessment {
  id: OfflineCategoryId;
  label: string;
  status: OfflineReadinessStatus;
  summary: string;
  checkedAt: number;
  checkedResources: CheckedOfflineResource[];
  missingDependencies: string[];
  limitations: string[];
  recoveryActions: string[];
  warmOfflineNote: string;
  coldStartNote: string;
}

export interface OfflineReadinessReport {
  checkedAt: number;
  cancelled: boolean;
  /** Connectivity hint only; never used alone to determine readiness. */
  navigatorOnline: boolean | null;
  serviceWorkerActive: boolean;
  serviceWorkerSupported: boolean;
  serviceWorkerState: 'active' | 'installing' | 'waiting' | 'unregistered' | 'unsupported' | 'unknown';
  indexedDbAvailable: boolean;
  cacheStorageAvailable: boolean;
  categories: OfflineCategoryAssessment[];
  databaseEngines: EngineOfflineReadiness[];
  projectDependencies: ProjectDependencyScanResult | null;
  disclosures: string[];
}

export interface OfflinePrepItem {
  id: 'sqlite-wasm' | 'pglite' | 'duckdb-wasm' | 'lazy-editor-chunks' | 'optional-ts-worker' | 'lazy-backup-chunks';
  label: string;
  kind: 'database-engine' | 'app-chunks';
  version?: string;
  approximateBytes: number | null;
  description: string;
  integrityVerified: boolean;
  alreadyPrepared: boolean;
  note: string;
}

export interface OfflineEditorManifest {
  schemaVersion: 1;
  buildId: string;
  required: string[];
  optional?: string[];
}

export interface OfflineReadinessOptions {
  signal?: AbortSignal;
  projectFiles?: readonly ProjectFile[];
  includeProjectDependencies?: boolean;
  /** Override for tests. */
  cacheStorage?: CacheStorage | null;
  /** Override for tests. */
  serviceWorkerStateOverride?: OfflineReadinessReport['serviceWorkerState'];
  /** Override for tests. */
  indexedDbAvailableOverride?: boolean;
  /** Override for tests. */
  navigatorOnlineOverride?: boolean | null;
  /** Override for tests: pre-computed database readiness checks. */
  databaseReadinessOverride?: EngineOfflineReadiness[];
  /** Override for tests: build-specific editor offline asset manifest. */
  editorManifestOverride?: OfflineEditorManifest | null;
}

const APP_CHUNKS_CACHE_NAME = 'gbcoder-app-chunks-cache';
const OFFLINE_EDITOR_MANIFEST_URL = '/app/offline-editor-manifest.json';
const FALLBACK_REQUIRED_EDITOR_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'IDE route chunk (fullstackFeature)', pattern: /assets\/fullstackFeature-[^/?]+\.js/i },
  { label: 'Monaco React wrapper (monaco-react)', pattern: /assets\/monaco-react-[^/?]+\.js/i },
  { label: 'Monaco core bundle (editor.main)', pattern: /assets\/editor\.main-[^/?]+\.js/i },
  { label: 'Monaco API bundle (editor.api)', pattern: /assets\/editor\.api-[^/?]+\.js/i },
  { label: 'Monaco base worker (editor.worker)', pattern: /assets\/editor\.worker-[^/?]+\.js/i },
];

function isSafeAppAssetPath(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.startsWith('/app/assets/') &&
    !raw.includes('..') &&
    !raw.includes('\\') &&
    !raw.includes('\0')
  );
}

function toPathname(url: string): string {
  try {
    return new URL(url, 'http://localhost').pathname;
  } catch {
    return url.split('?')[0].split('#')[0];
  }
}

export async function loadOfflineEditorManifest(
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<OfflineEditorManifest | null> {
  if (typeof fetchFn !== 'function') return null;
  try {
    const res = await fetchFn(OFFLINE_EDITOR_MANIFEST_URL, { signal, cache: 'no-cache' });
    if (!res.ok) return null;
    const raw = (await res.json()) as Partial<OfflineEditorManifest>;
    if (!raw || raw.schemaVersion !== 1 || typeof raw.buildId !== 'string' || !Array.isArray(raw.required)) {
      return null;
    }
    const required = raw.required.filter(isSafeAppAssetPath);
    if (required.length === 0) return null;
    const optional = Array.isArray(raw.optional) ? raw.optional.filter(isSafeAppAssetPath) : [];
    return { schemaVersion: 1, buildId: raw.buildId, required, optional };
  } catch {
    return null;
  }
}

function checkEditorOfflineAssets(
  allAppUrls: readonly string[],
  manifest: OfflineEditorManifest | null,
): {
  ready: boolean;
  anyCached: boolean;
  cachedCount: number;
  totalCount: number;
  missing: string[];
  mode: 'manifest' | 'fallback';
  buildId?: string;
} {
  if (manifest && manifest.required.length > 0) {
    const cachedPaths = new Set(allAppUrls.map(toPathname));
    const missing = manifest.required.filter((reqPath) => !cachedPaths.has(reqPath));
    const cachedCount = manifest.required.length - missing.length;
    return {
      ready: missing.length === 0,
      anyCached: cachedCount > 0,
      cachedCount,
      totalCount: manifest.required.length,
      missing,
      mode: 'manifest',
      buildId: manifest.buildId,
    };
  }

  const missing: string[] = [];
  let cachedCount = 0;
  for (const spec of FALLBACK_REQUIRED_EDITOR_PATTERNS) {
    if (hasMatchingUrl(allAppUrls, spec.pattern)) {
      cachedCount += 1;
    } else {
      missing.push(spec.label);
    }
  }
  return {
    ready: missing.length === 0,
    anyCached: cachedCount > 0,
    cachedCount,
    totalCount: FALLBACK_REQUIRED_EDITOR_PATTERNS.length,
    missing,
    mode: 'fallback',
  };
}
const CDN_CACHE_NAMES = [
  'gbcoder-cdn-jsdelivr-cache',
  'gbcoder-unpkg-cache',
  'gbcoder-esm-sh-cache',
] as const;

async function collectKnownCacheUrls(
  cacheStorage: CacheStorage | null,
): Promise<{
  available: boolean;
  shellUrls: string[];
  appChunkUrls: string[];
  cdnUrls: string[];
}> {
  if (!cacheStorage) {
    return { available: false, shellUrls: [], appChunkUrls: [], cdnUrls: [] };
  }
  const shellUrls: string[] = [];
  const appChunkUrls: string[] = [];
  const cdnUrls: string[] = [];

  try {
    const names = await cacheStorage.keys();
    for (const name of names) {
      if (name.startsWith('workbox-precache')) {
        try {
          const cache = await cacheStorage.open(name);
          const keys = await cache.keys();
          for (const k of keys) shellUrls.push(k.url);
        } catch {
          // ignore
        }
      } else if (name === APP_CHUNKS_CACHE_NAME) {
        try {
          const cache = await cacheStorage.open(name);
          const keys = await cache.keys();
          for (const k of keys) appChunkUrls.push(k.url);
        } catch {
          // ignore
        }
      } else if ((CDN_CACHE_NAMES as readonly string[]).includes(name)) {
        try {
          const cache = await cacheStorage.open(name);
          const keys = await cache.keys();
          for (const k of keys) cdnUrls.push(k.url);
        } catch {
          // ignore
        }
      }
    }
    return { available: true, shellUrls, appChunkUrls, cdnUrls };
  } catch {
    return { available: false, shellUrls: [], appChunkUrls: [], cdnUrls: [] };
  }
}

async function detectServiceWorkerState(
  override?: OfflineReadinessReport['serviceWorkerState'],
): Promise<{
  supported: boolean;
  active: boolean;
  state: OfflineReadinessReport['serviceWorkerState'];
}> {
  if (override !== undefined) {
    return {
      supported: override !== 'unsupported',
      active: override === 'active',
      state: override,
    };
  }
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return { supported: false, active: false, state: 'unsupported' };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration('/app/');
    if (!reg) {
      return { supported: true, active: false, state: 'unregistered' };
    }
    if (reg.active?.state === 'activated' || navigator.serviceWorker.controller) {
      return { supported: true, active: true, state: 'active' };
    }
    if (reg.waiting) return { supported: true, active: false, state: 'waiting' };
    if (reg.installing) return { supported: true, active: false, state: 'installing' };
    return { supported: true, active: false, state: 'unregistered' };
  } catch {
    return { supported: true, active: false, state: 'unknown' };
  }
}

function hasMatchingUrl(urls: readonly string[], pattern: RegExp): boolean {
  return urls.some((u) => pattern.test(u));
}

export function getOfflinePrepCatalog(
  databaseEngines: readonly EngineOfflineReadiness[],
  report?: OfflineReadinessReport | null,
): OfflinePrepItem[] {
  const byEngine = new Map<DatabaseEngineId, EngineOfflineReadiness>(
    databaseEngines.map((e) => [e.engineId, e]),
  );

  const editCat = report?.categories.find((c) => c.id === 'edit');
  const backupCat = report?.categories.find((c) => c.id === 'backup');

  const engineBytes = (id: DatabaseEngineId) =>
    DATABASE_ENGINE_ASSET_SPECS[id].reduce((sum, s) => sum + s.expectedBytes, 0);

  return [
    {
      id: 'sqlite-wasm',
      label: 'SQLite WASM runtime',
      kind: 'database-engine',
      version: byEngine.get('sqlite-wasm')?.version,
      approximateBytes: engineBytes('sqlite-wasm'),
      description: 'Pinned sqlite3.wasm binary verified by SHA-256 and byte length.',
      integrityVerified: true,
      alreadyPrepared: Boolean(byEngine.get('sqlite-wasm')?.cachedBinaryAssets),
      note: 'ESM loader script may still require HTTP/SW cache on a cold offline start.',
    },
    {
      id: 'pglite',
      label: 'PGlite PostgreSQL runtime',
      kind: 'database-engine',
      version: byEngine.get('pglite')?.version,
      approximateBytes: engineBytes('pglite'),
      description: 'Pinned pglite.wasm + pglite.data binaries verified by SHA-256 and byte length.',
      integrityVerified: true,
      alreadyPrepared: Boolean(byEngine.get('pglite')?.cachedBinaryAssets),
      note: 'ESM loader script may still require HTTP/SW cache on a cold offline start.',
    },
    {
      id: 'duckdb-wasm',
      label: 'DuckDB-WASM analytics runtime',
      kind: 'database-engine',
      version: byEngine.get('duckdb-wasm')?.version,
      approximateBytes: engineBytes('duckdb-wasm'),
      description: 'Pinned duckdb-eh.wasm + worker bundle verified by SHA-256 and byte length.',
      integrityVerified: true,
      alreadyPrepared: Boolean(byEngine.get('duckdb-wasm')?.cachedBinaryAssets),
      note: 'Large download (~35 MB). ESM loader script may still require HTTP/SW cache on cold start.',
    },
    {
      id: 'lazy-editor-chunks',
      label: 'Editor lazy chunks (Monaco)',
      kind: 'app-chunks',
      approximateBytes: null,
      description: 'Downloads and verifies required Monaco editor, IDE route, and worker assets listed in the build manifest.',
      integrityVerified: false,
      alreadyPrepared: editCat?.status === 'ready',
      note: 'Size varies by browser transfer encoding. Requires an active service worker to persist offline.',
    },
    {
      id: 'optional-ts-worker',
      label: 'JS/TS language intelligence worker (optional)',
      kind: 'app-chunks',
      approximateBytes: 6908000,
      description: 'Caches the optional TypeScript/JavaScript worker (~6.9 MB) for offline semantic word highlighting, diagnostics, and IntelliSense.',
      integrityVerified: false,
      alreadyPrepared: Boolean(
        editCat?.checkedResources.some(
          (r) => r.name.includes('optional TS/JS worker') && r.state === 'cached',
        ),
      ),
      note: 'Optional: basic editing and syntax highlighting work offline without this worker.',
    },
    {
      id: 'lazy-backup-chunks',
      label: 'Backup archive module (JSZip)',
      kind: 'app-chunks',
      approximateBytes: null,
      description: 'Triggers approved same-origin dynamic import of JSZip so ZIP and encrypted backups work cold offline.',
      integrityVerified: false,
      alreadyPrepared: backupCat?.status === 'ready',
      note: 'Requires an active service worker to persist across cold offline reloads.',
    },
  ];
}

export async function runOfflineReadinessCheck(
  options: OfflineReadinessOptions = {},
): Promise<OfflineReadinessReport> {
  const signal = options.signal;
  const checkedAt = Date.now();
  const navigatorOnline =
    options.navigatorOnlineOverride !== undefined
      ? options.navigatorOnlineOverride
      : typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : null;

  const indexedDbAvailable =
    options.indexedDbAvailableOverride !== undefined
      ? options.indexedDbAvailableOverride
      : typeof indexedDB !== 'undefined' && indexedDB !== null;

  const cacheStorage =
    options.cacheStorage !== undefined
      ? options.cacheStorage
      : typeof globalThis !== 'undefined' && 'caches' in globalThis && globalThis.caches
        ? globalThis.caches
        : null;

  const [sw, cacheUrls, dbEngines, editorManifest] = await Promise.all([
    detectServiceWorkerState(options.serviceWorkerStateOverride),
    collectKnownCacheUrls(cacheStorage),
    options.databaseReadinessOverride
      ? Promise.resolve(options.databaseReadinessOverride)
      : Promise.all([
          checkEngineOfflineReadiness('sqlite-wasm', { cacheStorage }),
          checkEngineOfflineReadiness('pglite', { cacheStorage }),
          checkEngineOfflineReadiness('duckdb-wasm', { cacheStorage }),
        ]),
    options.editorManifestOverride !== undefined
      ? Promise.resolve(options.editorManifestOverride)
      : options.cacheStorage !== undefined
        ? Promise.resolve(null)
        : loadOfflineEditorManifest(fetch, signal),
  ]);

  const projectDependencies =
    options.includeProjectDependencies !== false && options.projectFiles && !signal?.aborted
      ? inspectProjectExternalDependencies(options.projectFiles, { signal })
      : null;

  const allAppUrls = [...cacheUrls.shellUrls, ...cacheUrls.appChunkUrls];
  const hasAppShellIndex = hasMatchingUrl(cacheUrls.shellUrls, /index\.html/i);
  const hasMainAppBundle = hasMatchingUrl(cacheUrls.shellUrls, /assets\/index-[^/?]+\.js/i);
  const editorAssets = checkEditorOfflineAssets(allAppUrls, editorManifest);
  const hasMonacoChunk = editorAssets.ready;
  const cachedPathSet = new Set(allAppUrls.map(toPathname));
  const optionalTsUrls = editorManifest?.optional ?? [];
  const hasOptionalTsWorker =
    optionalTsUrls.length > 0
      ? optionalTsUrls.every((u) => cachedPathSet.has(u))
      : hasMatchingUrl(allAppUrls, /assets\/ts\.worker-[^/?]+\.js/i);
  const hasVueCompilerChunk = hasMatchingUrl(allAppUrls, /vue-compiler[^/?]*\.js/i);
  const hasTsCompilerChunk = hasMatchingUrl(allAppUrls, /typescript-compiler[^/?]*\.js/i);
  const hasEsbuildChunk = hasMatchingUrl(allAppUrls, /esbuild[^/?]*\.js/i);
  const hasJszipChunk = hasMatchingUrl(allAppUrls, /jszip[^/?]*\.js/i);
  const hasWebCrypto =
    typeof globalThis !== 'undefined' &&
    Boolean(globalThis.crypto && globalThis.crypto.subtle && typeof globalThis.crypto.subtle.encrypt === 'function');

  const hasAssemblyScriptCdn = hasMatchingUrl(cacheUrls.cdnUrls, /assemblyscript/i);
  const hasWabtCdn = hasMatchingUrl(cacheUrls.cdnUrls, /wabt/i);
  const hasClangCdn = hasMatchingUrl(cacheUrls.cdnUrls, /clang-wasm/i);

  const pwaState = getPwaUpdateState();

  const externalWebDeps = (projectDependencies?.dependencies ?? []).filter(
    (d) =>
      d.kind === 'external-script' ||
      d.kind === 'external-stylesheet' ||
      d.kind === 'css-import' ||
      d.kind === 'css-url' ||
      d.kind === 'external-asset' ||
      d.kind === 'esm-import',
  );
  const hasPackageDeps = (projectDependencies?.packageDependencyCount ?? 0) > 0;

  // 1. Edit readiness
  const editResources: CheckedOfflineResource[] = [
    {
      name: 'Service worker (/app/)',
      state: sw.active ? 'available' : sw.supported ? 'missing' : 'unknown',
      detail: `State: ${sw.state}. Needed to serve the app shell and lazy editor chunks offline.`,
    },
    {
      name: 'App shell (index.html & main bundle)',
      state: !cacheUrls.available
        ? 'unknown'
        : hasAppShellIndex && hasMainAppBundle
          ? 'cached'
          : 'missing',
      detail:
        hasAppShellIndex && hasMainAppBundle
          ? 'Core shell entries found in Workbox precache.'
          : 'Core shell entries not found in Workbox precache.',
      cacheName: 'workbox-precache',
    },
    {
      name: 'IndexedDB project storage',
      state: indexedDbAvailable ? 'available' : 'missing',
      detail: indexedDbAvailable
        ? 'IndexedDB API available for saving project edits locally.'
        : 'IndexedDB API unavailable; edits cannot be persisted locally.',
    },
    {
      name: 'Lazy Monaco editor & IDE chunks',
      state: !cacheUrls.available ? 'unknown' : hasMonacoChunk ? 'cached' : 'missing',
      detail: hasMonacoChunk
        ? `All ${editorAssets.totalCount} required editor/IDE assets verified cached${editorAssets.buildId ? ` (${editorAssets.buildId})` : ''}.`
        : `${editorAssets.cachedCount}/${editorAssets.totalCount} required editor/IDE assets cached. Missing: ${editorAssets.missing.slice(0, 4).join(', ')}${editorAssets.missing.length > 4 ? ` (+${editorAssets.missing.length - 4} more)` : ''}.`,
      cacheName: APP_CHUNKS_CACHE_NAME,
    },
    {
      name: 'JS/TS semantic intelligence (optional TS/JS worker)',
      state: !cacheUrls.available ? 'unknown' : hasOptionalTsWorker ? 'cached' : 'missing',
      detail: hasOptionalTsWorker
        ? 'Optional ts.worker cached for offline JS/TS semantic highlighting, diagnostics, and IntelliSense.'
        : 'Optional ts.worker (~6.9 MB) not cached. Basic JS/TS editing and syntax highlighting still work offline.',
      cacheName: APP_CHUNKS_CACHE_NAME,
    },
  ];
  const editMissing: string[] = [];
  if (!sw.active && sw.supported) editMissing.push('Active service worker (/app/)');
  if (cacheUrls.available && !(hasAppShellIndex && hasMainAppBundle)) {
    editMissing.push('Precached app shell (index.html / main JS)');
  }
  if (!indexedDbAvailable) editMissing.push('IndexedDB API');
  if (cacheUrls.available && !hasMonacoChunk) {
    editMissing.push(
      `Editor/IDE offline chunks (${editorAssets.cachedCount}/${editorAssets.totalCount} cached; missing ${editorAssets.missing.slice(0, 3).join(', ')}${editorAssets.missing.length > 3 ? '...' : ''})`,
    );
  }

  const editStatus: OfflineReadinessStatus = !indexedDbAvailable
    ? 'not-ready'
    : !cacheUrls.available && !sw.supported
      ? 'unknown'
      : sw.active && hasAppShellIndex && hasMainAppBundle && hasMonacoChunk
        ? 'ready'
        : sw.active || (hasAppShellIndex && hasMainAppBundle)
          ? 'partial'
          : 'not-ready';

  const editAssessment: OfflineCategoryAssessment = {
    id: 'edit',
    label: 'Edit',
    status: editStatus,
    summary:
      editStatus === 'ready'
        ? 'Core app shell, IndexedDB, and Monaco editor chunks are cached for offline editing.'
        : editStatus === 'partial'
          ? 'Local editing works if already open, but some cold-start or lazy editor chunks are missing.'
          : editStatus === 'unknown'
            ? 'Browser does not expose CacheStorage or Service Worker APIs to verify offline edit readiness.'
            : 'Required app shell or local storage resources are missing for offline editing.',
    checkedAt,
    checkedResources: editResources,
    missingDependencies: editMissing,
    limitations: [
      'Monaco lazy chunks are excluded from startup precache to protect initial load speed.',
      hasOptionalTsWorker
        ? 'Optional JS/TS language worker is cached locally for offline semantic intelligence.'
        : 'JS/TS semantic word highlighting, diagnostics, and IntelliSense require the optional TS worker (~6.9 MB) when offline; basic editing, syntax highlighting, and textual word highlighting work offline. If started cold offline without it, reload after reconnecting to re-enable semantic JS/TS features.',
      pwaState.needRefresh
        ? 'A newer app version is waiting. Use Save & Reload when safe before going offline.'
        : 'PWA updates wait for explicit Save & Reload so unsaved buffers are protected.',
    ],
    recoveryActions:
      editStatus === 'ready'
        ? ['Keep periodic encrypted backups exported as defense against browser eviction.']
        : [
            'Load GB Coder once online over HTTPS or localhost so the service worker precaches the app shell.',
            'Run Prepare for Offline for Editor lazy chunks before disconnecting.',
          ],
    warmOfflineNote: 'Already-open editor tabs stay usable and persist to IndexedDB while offline.',
    coldStartNote:
      hasAppShellIndex && hasMainAppBundle && sw.active
        ? 'Cold start can load the app shell offline; Monaco requires its lazy chunk to be cached.'
        : 'Cold start offline is not verified until the app shell and service worker are active.',
  };

  // 2. Preview readiness
  const previewResources: CheckedOfflineResource[] = [
    {
      name: 'Static HTML/CSS/JS preview path',
      state: sw.active && hasAppShellIndex ? 'cached' : cacheUrls.available ? 'missing' : 'unknown',
      detail: 'Same-origin/srcdoc static preview does not require WebContainer or network.',
    },
    {
      name: 'Framework compiler chunks (TS / Vue / esbuild)',
      state: !cacheUrls.available
        ? 'unknown'
        : hasVueCompilerChunk || hasTsCompilerChunk || hasEsbuildChunk
          ? 'cached'
          : 'missing',
      detail: `TS: ${hasTsCompilerChunk ? 'cached' : 'not cached'}, Vue: ${hasVueCompilerChunk ? 'cached' : 'not cached'}, esbuild: ${hasEsbuildChunk ? 'cached' : 'not cached'}.`,
      cacheName: APP_CHUNKS_CACHE_NAME,
    },
  ];
  if (projectDependencies) {
    previewResources.push({
      name: 'Active project external URLs',
      state: externalWebDeps.length === 0 ? 'available' : 'network-required',
      detail:
        externalWebDeps.length === 0
          ? `No external scripts/styles/assets found across ${projectDependencies.scannedFileCount} scanned file(s).`
          : `${externalWebDeps.length} external reference(s) detected in active project (query strings redacted).`,
    });
  }
  const previewMissing: string[] = [];
  if (cacheUrls.available && !hasAppShellIndex) previewMissing.push('App shell precache');
  if (externalWebDeps.length > 0) {
    previewMissing.push(`${externalWebDeps.length} external project dependency reference(s)`);
  }
  const previewStatus: OfflineReadinessStatus = !cacheUrls.available
    ? 'unknown'
    : sw.active && hasAppShellIndex && externalWebDeps.length === 0
      ? 'ready'
      : sw.active || hasAppShellIndex
        ? 'partial'
        : 'not-ready';

  const previewAssessment: OfflineCategoryAssessment = {
    id: 'preview',
    label: 'Preview',
    status: previewStatus,
    summary:
      previewStatus === 'ready'
        ? 'Static preview shell is cached and no external project URLs were detected.'
        : previewStatus === 'partial'
          ? 'Static preview works locally, with uncached framework bundlers or external project URLs.'
          : previewStatus === 'unknown'
            ? 'Preview cache availability cannot be verified without CacheStorage.'
            : 'App shell is not yet cached for offline preview reloads.',
    checkedAt,
    checkedResources: previewResources,
    missingDependencies: previewMissing,
    limitations: [
      'External CDNs, fonts, images, and API calls inside user projects may fail offline.',
      'Heuristic dependency scanning does not execute scripts and cannot guarantee all runtime fetches are found.',
    ],
    recoveryActions:
      externalWebDeps.length > 0
        ? [
            'Bundle or vendor critical CSS/JS/font assets locally inside the project if offline preview is required.',
            'Open framework projects once online if TS/Vue/esbuild chunks are needed offline.',
          ]
        : ['Open the project once online to cache lazy framework compilers if using React/Vue/TS.'],
    warmOfflineNote: 'Static HTML/CSS/JS preview continues working offline in an open session.',
    coldStartNote: 'Framework previews require lazy compiler chunks to be cached prior to disconnecting.',
  };

  // 3. Run readiness (compilers + WebContainer)
  const runResources: CheckedOfflineResource[] = [
    {
      name: 'WebContainer / npm install',
      state: 'network-required',
      detail: 'WebContainer runtime boot and npm package installs require network access.',
    },
    {
      name: `AssemblyScript (${ASSEMBLYSCRIPT_VERSION})`,
      state: !cacheUrls.available ? 'unknown' : hasAssemblyScriptCdn ? 'cached' : 'missing',
      detail: hasAssemblyScriptCdn
        ? 'CDN entry seen in cache; full compiler graph is not SHA-256 verified as a single offline bundle.'
        : `Not cached (~${Math.round((ASSEMBLYSCRIPT_ASC_BYTES + ASSEMBLYSCRIPT_CORE_BYTES) / 1024)} KB core assets on CDN).`,
    },
    {
      name: `WABT (${WABT_VERSION})`,
      state: !cacheUrls.available ? 'unknown' : hasWabtCdn ? 'cached' : 'missing',
      detail: hasWabtCdn
        ? 'CDN entry seen in cache; verify full module graph before relying on offline use.'
        : `Not cached (~${Math.round(WABT_INDEX_BYTES / 1024)} KB on CDN).`,
    },
    {
      name: `Clang/LLVM WASM (${CLANG_WASM_VERSION})`,
      state: !cacheUrls.available ? 'unknown' : hasClangCdn ? 'cached' : 'missing',
      detail: hasClangCdn
        ? 'Partial CDN entry seen in cache (~29 MB sysroot/WASM may still be incomplete).'
        : 'Not cached (full LLVM/Clang + sysroot is ~29 MB gzipped on CDN).',
    },
  ];
  const runMissing: string[] = ['WebContainer boot & npm registry access (always online)'];
  if (!hasAssemblyScriptCdn) runMissing.push('AssemblyScript compiler CDN assets');
  if (!hasWabtCdn) runMissing.push('WABT toolkit CDN assets');
  if (!hasClangCdn) runMissing.push('Clang/LLVM WASM compiler assets');
  if (hasPackageDeps) {
    runMissing.push(`${projectDependencies!.packageDependencyCount} package.json dependency(s)`);
  }

  const runAssessment: OfflineCategoryAssessment = {
    id: 'run',
    label: 'Run',
    status: !cacheUrls.available
      ? 'unknown'
      : hasAssemblyScriptCdn || hasWabtCdn || hasClangCdn
        ? 'partial'
        : 'not-ready',
    summary:
      'Browser compilers are uncached or partially cached; WebContainer boot and npm installs require network access.',
    checkedAt,
    checkedResources: runResources,
    missingDependencies: runMissing,
    limitations: [
      'Caching a single CDN URL never proves an entire multi-file compiler toolchain works offline.',
      'WebContainer boot, npm installs, GitHub sync, and BYOK AI calls always require connectivity.',
    ],
    recoveryActions: [
      'Use static HTML/CSS/JS preview while offline.',
      'Load required browser compilers once online before disconnecting, and verify with a test compile.',
    ],
    warmOfflineNote: 'Static JS executes in the browser preview without network access.',
    coldStartNote: 'Full-stack Node/WebContainer workflows and uncached compilers require connectivity on cold start.',
  };

  // 4. Database tools readiness
  const dbResources: CheckedOfflineResource[] = dbEngines.map((eng) => ({
    name: `${eng.engineId} (${eng.version})`,
    state: eng.cachedBinaryAssets ? 'cached' : 'missing',
    detail: eng.cachedBinaryAssets
      ? `Verified binary assets cached (${eng.cachedAssets.join(', ')}). ${eng.esmModuleNote}`
      : `Missing: ${eng.missingAssets.join(', ')}.`,
    cacheName: 'gb-coder-runtime-assets-v1',
  }));
  const dbReadyCount = dbEngines.filter((e) => e.cachedBinaryAssets).length;
  const dbMissing = dbEngines.flatMap((e) =>
    e.missingAssets.map((asset) => `${e.engineId}: ${asset}`),
  );
  const dbStatus: OfflineReadinessStatus = !cacheStorage
    ? 'unknown'
    : dbReadyCount === dbEngines.length
      ? 'partial'
      : dbReadyCount > 0
        ? 'partial'
        : 'not-ready';
  // Even when all binary assets are cached, ESM loader modules may still require HTTP/SW cache on cold start.
  const dbSummary =
    dbReadyCount === 0
      ? 'No database WASM binary assets are cached locally yet.'
      : `${dbReadyCount}/${dbEngines.length} database engine(s) have SHA-256 verified binary assets cached. ESM loader scripts may still require browser/SW cache on cold start.`;

  const databaseAssessment: OfflineCategoryAssessment = {
    id: 'database',
    label: 'Database tools',
    status: dbStatus,
    summary: dbSummary,
    checkedAt,
    checkedResources: dbResources,
    missingDependencies: dbMissing,
    limitations: [
      'Verified binary caching covers WASM/data/worker payloads; ESM loader scripts still depend on HTTP cache or service-worker caching.',
      'Existing databases remain stored locally in IndexedDB regardless of runtime cache state.',
    ],
    recoveryActions:
      dbReadyCount === dbEngines.length
        ? ['Open each needed database engine once online to warm its ESM loader module in browser/SW cache.']
        : ['Use Prepare for Offline below to download and SHA-256 verify the database engines you need.'],
    warmOfflineNote: 'Already-opened database sessions continue querying local data offline.',
    coldStartNote: 'Cold offline startup requires both verified binary assets and cached ESM loader scripts.',
  };

  // 5. Backup and recovery readiness
  const backupResources: CheckedOfflineResource[] = [
    {
      name: 'Web Crypto API (AES-GCM / PBKDF2)',
      state: hasWebCrypto ? 'available' : 'missing',
      detail: hasWebCrypto
        ? 'Required for encrypted workspace backup export and restore.'
        : 'Web Crypto API unavailable (secure HTTPS/localhost context required).',
    },
    {
      name: 'Local IndexedDB read/write',
      state: indexedDbAvailable ? 'available' : 'missing',
      detail: indexedDbAvailable
        ? 'Local project and checkpoint stores can be read for backup.'
        : 'IndexedDB unavailable.',
    },
    {
      name: 'Lazy JSZip archive module',
      state: !cacheUrls.available ? 'unknown' : hasJszipChunk ? 'cached' : 'missing',
      detail: hasJszipChunk
        ? 'JSZip chunk detected in local cache.'
        : 'JSZip lazy chunk not yet cached; export may fail on a cold offline reload.',
      cacheName: APP_CHUNKS_CACHE_NAME,
    },
  ];
  const backupMissing: string[] = [];
  if (!hasWebCrypto) backupMissing.push('Web Crypto API');
  if (!indexedDbAvailable) backupMissing.push('IndexedDB API');
  if (cacheUrls.available && !hasJszipChunk) backupMissing.push('Lazy JSZip archive module');

  const backupStatus: OfflineReadinessStatus =
    !hasWebCrypto || !indexedDbAvailable
      ? 'not-ready'
      : !cacheUrls.available
        ? 'partial'
        : hasJszipChunk
          ? 'ready'
          : 'partial';

  const backupAssessment: OfflineCategoryAssessment = {
    id: 'backup',
    label: 'Backup and recovery',
    status: backupStatus,
    summary:
      backupStatus === 'ready'
        ? 'Local IndexedDB, Web Crypto, and lazy JSZip chunk are ready for offline backup export/restore.'
        : backupStatus === 'partial'
          ? 'Local backup primitives are available, but lazy JSZip chunk is not yet cached for cold offline use.'
          : 'Backup encryption or local storage API is unavailable.',
    checkedAt,
    checkedResources: backupResources,
    missingDependencies: backupMissing,
    limitations: ['Cloud sync and remote GitHub backup always require network connectivity.'],
    recoveryActions:
      hasJszipChunk
        ? ['Store exported encrypted backups outside browser storage to protect against eviction.']
        : ['Run Prepare for Offline for Backup archive module (JSZip) while online.'],
    warmOfflineNote: 'If JSZip was already loaded in the current tab, encrypted ZIP backups work offline.',
    coldStartNote: 'Cold offline export requires the lazy JSZip chunk to be cached in advance.',
  };

  const disclosures: string[] = [
    'navigator.onLine reports only local network interface state and is never used alone to certify offline readiness.',
    'Warm offline (tab already open) differs from cold-start offline (full reload without network).',
    'Features requiring network always: WebContainer boot, npm installs, GitHub sync, remote templates (uncached), and BYOK AI APIs.',
  ];

  return {
    checkedAt,
    cancelled: Boolean(signal?.aborted),
    navigatorOnline,
    serviceWorkerActive: sw.active,
    serviceWorkerSupported: sw.supported,
    serviceWorkerState: sw.state,
    indexedDbAvailable,
    cacheStorageAvailable: cacheUrls.available,
    categories: [
      editAssessment,
      previewAssessment,
      runAssessment,
      databaseAssessment,
      backupAssessment,
    ],
    databaseEngines: dbEngines,
    projectDependencies,
    disclosures,
  };
}

export interface OfflinePrepResult {
  ok: boolean;
  cancelled: boolean;
  completedIds: string[];
  failed: Array<{ id: string; error: string }>;
  failedAssetPaths: string[];
  notes: string[];
  verifiedAt?: number;
}

const LAST_OFFLINE_PREP_KEY = 'gbcoder_offline_last_prep_at';

export function getLastOfflinePrepTimestamp(): number | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_OFFLINE_PREP_KEY);
    if (!raw) return null;
    const ts = Number(raw);
    return Number.isFinite(ts) && ts > 0 ? ts : null;
  } catch {
    return null;
  }
}

function saveLastOfflinePrepTimestamp(ts: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_OFFLINE_PREP_KEY, String(ts));
  } catch {
    // Non-fatal in restricted storage contexts.
  }
}

/**
 * Explicit user-triggered preparation of supported offline assets.
 * Preserves SHA-256 verification for database binaries and warms approved
 * same-origin lazy chunks via dynamic imports (never arbitrary external URLs).
 */
export async function prepareSelectedOfflineAssets(
  selectedIds: readonly OfflinePrepItem['id'][],
  options: {
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
    prepareEngineFn?: typeof prepareEngineForOffline;
    warmEditorFn?: () => Promise<unknown>;
    warmBackupFn?: () => Promise<unknown>;
    cacheStorage?: CacheStorage | null;
    fetchFn?: typeof fetch;
    editorManifestOverride?: OfflineEditorManifest | null;
  } = {},
): Promise<OfflinePrepResult> {
  const completedIds: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const failedAssetPaths: string[] = [];
  const notes: string[] = [];
  const prepEngine = options.prepareEngineFn ?? prepareEngineForOffline;
  const warmBackup = options.warmBackupFn ?? (() => import('jszip'));
  const fetchFn = options.fetchFn ?? fetch;
  const cacheStorage =
    options.cacheStorage !== undefined
      ? options.cacheStorage
      : typeof globalThis !== 'undefined' && 'caches' in globalThis && globalThis.caches
        ? globalThis.caches
        : null;

  for (const id of selectedIds) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        cancelled: true,
        completedIds,
        failed,
        failedAssetPaths,
        notes: [...notes, 'Preparation cancelled by user.'],
      };
    }

    if (id === 'sqlite-wasm' || id === 'pglite' || id === 'duckdb-wasm') {
      options.onProgress?.(`Preparing verified ${id} binary assets...`);
      const res = await prepEngine(id, {
        signal: options.signal,
        onProgress: (label) => options.onProgress?.(`${id}: ${label}`),
      });
      if (res.cancelled) {
        return {
          ok: false,
          cancelled: true,
          completedIds,
          failed,
          failedAssetPaths,
          notes: [...notes, `${id} preparation cancelled.`],
        };
      }
      if (res.ok) {
        completedIds.push(id);
        notes.push(`${id}: cached and SHA-256 verified (${res.cachedAssets.join(', ')}).`);
      } else {
        failed.push({ id, error: res.error || 'Unknown preparation error.' });
      }
    } else if (id === 'lazy-editor-chunks') {
      if (options.warmEditorFn) {
        options.onProgress?.('Warming editor module chunk...');
        try {
          await options.warmEditorFn();
          completedIds.push(id);
          notes.push('Editor module warmed via injected callback.');
        } catch (err) {
          failed.push({ id, error: err instanceof Error ? err.message : String(err) });
        }
        continue;
      }

      options.onProgress?.('Inspecting required offline editor & IDE asset manifest...');
      try {
        const sw = await detectServiceWorkerState();
        if (!sw.active) {
          failed.push({
            id,
            error: 'Active service worker is required to persist editor chunks for offline reloads. Reload once online and retry.',
          });
          continue;
        }
        const manifest =
          options.editorManifestOverride !== undefined
            ? options.editorManifestOverride
            : await loadOfflineEditorManifest(fetchFn, options.signal);

        if (manifest && manifest.required.length > 0) {
          const appChunksCache = cacheStorage ? await cacheStorage.open(APP_CHUNKS_CACHE_NAME) : null;
          let fetched = 0;
          const fetchErrors: string[] = [];
          for (const assetPath of manifest.required) {
            if (options.signal?.aborted) {
              return {
                ok: false,
                cancelled: true,
                completedIds,
                failed,
                failedAssetPaths,
                notes: [...notes, 'Editor offline preparation cancelled by user.'],
              };
            }
            fetched += 1;
            options.onProgress?.(`Caching editor/IDE asset ${fetched}/${manifest.required.length}...`);
            try {
              const res = await fetchFn(assetPath, { signal: options.signal });
              if (!res.ok) {
                failedAssetPaths.push(assetPath);
                fetchErrors.push(`${assetPath} (HTTP ${res.status})`);
                continue;
              }
              if (appChunksCache) {
                await appChunksCache.put(assetPath, res.clone());
              }
            } catch (err) {
              if (options.signal?.aborted) {
                return {
                  ok: false,
                  cancelled: true,
                  completedIds,
                  failed,
                  failedAssetPaths,
                  notes: [...notes, 'Editor offline preparation cancelled by user.'],
                };
              }
              failedAssetPaths.push(assetPath);
              fetchErrors.push(`${assetPath} (${err instanceof Error ? err.message : String(err)})`);
            }
          }
          if (fetchErrors.length > 0) {
            failed.push({
              id,
              error: `Failed to cache ${fetchErrors.length} required editor asset(s): ${fetchErrors.slice(0, 3).join(', ')}.`,
            });
            continue;
          }
        } else {
          failed.push({
            id,
            error: 'Offline editor asset manifest (/app/offline-editor-manifest.json) is unavailable. Reload once online or run against a production build.',
          });
          continue;
        }

        // Verify cached assets actually exist in CacheStorage before reporting success.
        const postCache = await collectKnownCacheUrls(cacheStorage);
        const postCheck = checkEditorOfflineAssets(
          [...postCache.shellUrls, ...postCache.appChunkUrls],
          manifest,
        );
        if (!postCache.available || !postCheck.ready) {
          failed.push({
            id,
            error: `Editor offline verification incomplete (${postCheck.cachedCount}/${postCheck.totalCount} cached). Missing: ${postCheck.missing.slice(0, 4).join(', ')}.`,
          });
        } else {
          completedIds.push(id);
          notes.push(
            `Editor/IDE offline pack verified (${postCheck.cachedCount}/${postCheck.totalCount} required assets cached${postCheck.buildId ? `, ${postCheck.buildId}` : ''}).`,
          );
        }
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    } else if (id === 'optional-ts-worker') {
      options.onProgress?.('Inspecting optional JS/TS language intelligence worker...');
      try {
        const sw = await detectServiceWorkerState();
        if (!sw.active) {
          failed.push({
            id,
            error: 'Active service worker is required to persist the optional JS/TS worker offline. Reload once online and retry.',
          });
          continue;
        }
        const manifest =
          options.editorManifestOverride !== undefined
            ? options.editorManifestOverride
            : await loadOfflineEditorManifest(fetchFn, options.signal);
        const optionalAssets = manifest?.optional ?? [];
        if (optionalAssets.length === 0) {
          failed.push({
            id,
            error: 'No optional JS/TS worker assets listed in /app/offline-editor-manifest.json.',
          });
          continue;
        }
        const appChunksCache = cacheStorage ? await cacheStorage.open(APP_CHUNKS_CACHE_NAME) : null;
        const fetchErrors: string[] = [];
        for (const assetPath of optionalAssets) {
          if (options.signal?.aborted) {
            return {
              ok: false,
              cancelled: true,
              completedIds,
              failed,
              failedAssetPaths,
              notes: [...notes, 'Optional JS/TS worker preparation cancelled by user.'],
            };
          }
          options.onProgress?.(`Caching optional JS/TS worker: ${assetPath}...`);
          try {
            const res = await fetchFn(assetPath, { signal: options.signal });
            if (!res.ok) {
              fetchErrors.push(`${assetPath} (HTTP ${res.status})`);
              continue;
            }
            if (appChunksCache) {
              await appChunksCache.put(assetPath, res.clone());
            }
          } catch (err) {
            if (options.signal?.aborted) {
              return {
                ok: false,
                cancelled: true,
                completedIds,
                failed,
                failedAssetPaths,
                notes: [...notes, 'Optional JS/TS worker preparation cancelled by user.'],
              };
            }
            fetchErrors.push(`${assetPath} (${err instanceof Error ? err.message : String(err)})`);
          }
        }
        if (fetchErrors.length > 0) {
          failed.push({
            id,
            error: `Failed to cache optional JS/TS worker: ${fetchErrors.join(', ')}.`,
          });
          continue;
        }
        const postCache = await collectKnownCacheUrls(cacheStorage);
        const cachedPaths = new Set([...postCache.shellUrls, ...postCache.appChunkUrls].map(toPathname));
        const missing = optionalAssets.filter((p) => !cachedPaths.has(p));
        if (!postCache.available || missing.length > 0) {
          failed.push({
            id,
            error: `Optional JS/TS worker verification incomplete. Missing: ${missing.join(', ')}.`,
          });
        } else {
          completedIds.push(id);
          notes.push(`Optional JS/TS language worker verified cached (${optionalAssets.length}/${optionalAssets.length}).`);
        }
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    } else if (id === 'lazy-backup-chunks') {
      options.onProgress?.('Warming approved JSZip backup module chunk...');
      try {
        await warmBackup();
        completedIds.push(id);
        notes.push('JSZip module loaded via dynamic import (cached if service worker is active).');
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  const verifiedAt = failed.length === 0 && completedIds.length > 0 ? Date.now() : undefined;
  if (verifiedAt) {
    saveLastOfflinePrepTimestamp(verifiedAt);
  }
  return {
    ok: failed.length === 0,
    cancelled: false,
    completedIds,
    failed,
    failedAssetPaths,
    notes,
    verifiedAt,
  };
}

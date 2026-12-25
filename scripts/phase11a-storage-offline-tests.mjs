/**
 * Phase 11A Targeted Unit & Integration Tests:
 * - Issue #58: Storage Footprint Explorer accounting & safe cleanup
 * - Issue #59: Offline Readiness Checker, external dependency inspection & preparation
 * - Step 2C: Database read-only syntactic guard verification
 * - Settings: Configurable quota warning threshold & preferences
 *
 * Uses fake-indexeddb and synthetic in-memory CacheStorage/localStorage fixtures.
 * Never touches real user data or developer storage.
 *
 * Run with: node --experimental-strip-types scripts/phase11a-storage-offline-tests.mjs
 * Or compiled via esbuild (preferred for Node compatibility with TS imports).
 */
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

// Minimal localStorage polyfill for Node
class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    this.map.clear();
  }
}

class MemoryResponse {
  constructor(body, { headers = {}, type = 'basic' } = {}) {
    this._body = body instanceof Uint8Array ? body : new TextEncoder().encode(String(body ?? ''));
    this._headers = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    this.type = type;
  }
  get headers() {
    return {
      get: (k) => this._headers.get(String(k).toLowerCase()) ?? null,
    };
  }
  clone() {
    return new MemoryResponse(new Uint8Array(this._body), {
      headers: Object.fromEntries(this._headers.entries()),
      type: this.type,
    });
  }
  async blob() {
    return { size: this._body.byteLength };
  }
  async arrayBuffer() {
    return this._body.buffer.slice(this._body.byteOffset, this._body.byteOffset + this._body.byteLength);
  }
}

class MemoryCache {
  constructor() {
    this.entries = new Map();
  }
  async put(req, resp) {
    const url = typeof req === 'string' ? req : req.url;
    this.entries.set(url, resp);
  }
  async match(req) {
    const url = typeof req === 'string' ? req : req.url;
    return this.entries.get(url) ?? undefined;
  }
  async delete(req) {
    const url = typeof req === 'string' ? req : req.url;
    return this.entries.delete(url);
  }
  async keys() {
    return Array.from(this.entries.keys()).map((url) => ({ url }));
  }
}

class MemoryCacheStorage {
  constructor() {
    this.caches = new Map();
  }
  async keys() {
    return Array.from(this.caches.keys());
  }
  async open(name) {
    if (!this.caches.has(name)) this.caches.set(name, new MemoryCache());
    return this.caches.get(name);
  }
  async delete(name) {
    return this.caches.delete(name);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-phase11a-'));
const bundleFile = path.join(tmpDir, 'bundle.mjs');

const entrySource = `
export * from ${JSON.stringify(path.resolve('src/services/storagePersistenceService.ts'))};
export * from ${JSON.stringify(path.resolve('src/services/storage/storageAccountingService.ts'))};
export * from ${JSON.stringify(path.resolve('src/services/storage/storageCleanupService.ts'))};
export * from ${JSON.stringify(path.resolve('src/services/offline/projectDependencyInspector.ts'))};
export * from ${JSON.stringify(path.resolve('src/services/offline/offlineReadinessService.ts'))};
export * from ${JSON.stringify(path.resolve('src/services/database/manifest.ts'))};
export * from ${JSON.stringify(path.resolve('src/services/runtime/runtimeCacheManager.ts'))};
`;

const entryPath = path.join(tmpDir, 'entry.ts');
fs.writeFileSync(entryPath, entrySource);

await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundleFile,
  external: ['virtual:*'],
});

const mod = await import(pathToFileURL(bundleFile).href);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

async function seedDb(name, version, onUpgrade, onWrite) {
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = () => onUpgrade(req.result);
    req.onsuccess = () => {
      const db = req.result;
      Promise.resolve(onWrite(db))
        .then(() => {
          db.close();
          resolve();
        })
        .catch((err) => {
          db.close();
          reject(err);
        });
    };
    req.onerror = () => reject(req.error);
  });
}

function writeStore(db, storeNames, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    fn(tx);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}

// Install synthetic global localStorage
globalThis.localStorage = new MemoryStorage();

// ---------------------------------------------------------------------------
// 1. Seed synthetic IndexedDB fixtures (Projects A & B, Checkpoints, DB, Collections)
// ---------------------------------------------------------------------------
const sharedContent = 'export const shared = "hello world";\n'.repeat(10); // 370 bytes
const sharedBytes = new TextEncoder().encode(sharedContent).byteLength;
const uniqueABytes = new TextEncoder().encode('project-A-only').byteLength;
const uniqueBBytes = new TextEncoder().encode('project-B-only-data').byteLength;
const binaryBase64 = Buffer.from(new Uint8Array(64).fill(7)).toString('base64');

await seedDb(
  'gb-coder-projects-db',
  1,
  (db) => {
    db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
    db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
  },
  (db) =>
    writeStore(db, ['projects', 'projectFiles'], (tx) => {
      tx.objectStore('projects').put({ id: 'proj-a', name: 'Project A', createdAt: 1, lastOpenedAt: 2, fileCount: 2 });
      tx.objectStore('projects').put({ id: 'proj-b', name: 'Project B', createdAt: 1, lastOpenedAt: 1, fileCount: 1 });
      tx.objectStore('projectFiles').put({ projectId: 'proj-a', path: 'index.js', content: sharedContent });
      tx.objectStore('projectFiles').put({ projectId: 'proj-a', path: 'asset.bin', content: binaryBase64, encoding: 'base64' });
      tx.objectStore('projectFiles').put({ projectId: 'proj-b', path: 'app.js', content: 'console.log("B")' });
    }),
);

await seedDb(
  'gb-coder-checkpoints',
  1,
  (db) => {
    db.createObjectStore('blobs', { keyPath: 'hash' });
    db.createObjectStore('checkpoints', { keyPath: 'id' }).createIndex('by_project', 'projectId');
  },
  (db) =>
    writeStore(db, ['blobs', 'checkpoints'], (tx) => {
      tx.objectStore('blobs').put({ hash: 'h-shared', content: sharedContent, encoding: 'utf-8', sizeBytes: sharedBytes });
      tx.objectStore('blobs').put({ hash: 'h-a', content: 'project-A-only', encoding: 'utf-8', sizeBytes: uniqueABytes });
      tx.objectStore('blobs').put({ hash: 'h-b', content: 'project-B-only-data', encoding: 'utf-8', sizeBytes: uniqueBBytes });
      tx.objectStore('checkpoints').put({
        id: 'cp-a1',
        projectId: 'proj-a',
        totalLogicalBytes: sharedBytes + uniqueABytes,
        files: [{ hash: 'h-shared', sizeBytes: sharedBytes }, { hash: 'h-a', sizeBytes: uniqueABytes }],
      });
      tx.objectStore('checkpoints').put({
        id: 'cp-a2',
        projectId: 'proj-a',
        totalLogicalBytes: sharedBytes + uniqueABytes,
        files: [{ hash: 'h-shared', sizeBytes: sharedBytes }, { hash: 'h-a', sizeBytes: uniqueABytes }],
      });
      tx.objectStore('checkpoints').put({
        id: 'cp-b1',
        projectId: 'proj-b',
        totalLogicalBytes: sharedBytes + uniqueBBytes,
        files: [{ hash: 'h-shared', sizeBytes: sharedBytes }, { hash: 'h-b', sizeBytes: uniqueBBytes }],
      });
    }),
);

await seedDb(
  'gb-coder-databases-v1',
  1,
  (db) => {
    db.createObjectStore('db_meta', { keyPath: 'id' }).createIndex('projectId', 'projectId');
    db.createObjectStore('db_blobs', { keyPath: 'id' });
    db.createObjectStore('db_snapshots', { keyPath: 'id' });
    db.createObjectStore('db_history', { keyPath: 'id' });
    db.createObjectStore('db_migrations', { keyPath: 'key' });
  },
  (db) =>
    writeStore(db, ['db_meta', 'db_blobs', 'db_snapshots'], (tx) => {
      tx.objectStore('db_meta').put({ id: 'db-1', projectId: 'proj-a', name: 'local_sqlite' });
      tx.objectStore('db_blobs').put({ id: 'db-1', bytes: new Uint8Array(2048).fill(1) });
      tx.objectStore('db_snapshots').put({ id: 'snap-1', projectId: 'proj-a', bytes: new Uint8Array(512).fill(2) });
    }),
);

// Synthetic localStorage including unrelated third-party key
localStorage.setItem('unrelated_app_secret', 'MUST_NOT_BE_COUNTED_OR_READ');
localStorage.setItem('gbcoder_snapshots', JSON.stringify([{ id: 's1' }]));
localStorage.setItem('gb-coder-audit-history-v1', JSON.stringify({ 'proj-a': [{ runId: 'r1' }] }));
localStorage.setItem('gb-coder-multi-project-workspace-v1', JSON.stringify({ openProjectIds: ['proj-a'] }));

// Synthetic CacheStorage including unrelated cache, active shell, opaque response, runtime assets
const fakeCaches = new MemoryCacheStorage();
const shellCache = await fakeCaches.open('workbox-precache-v2-http://localhost/app/');
await shellCache.put('http://localhost/app/index.html', new MemoryResponse('<html></html>', { headers: { 'content-length': '13' } }));
await shellCache.put('http://localhost/app/assets/index-abc123.js', new MemoryResponse('/*app*/', { headers: { 'content-length': '1024' } }));

const rtCache = await fakeCaches.open('gb-coder-runtime-assets-v1');
await rtCache.put(
  'https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@3.55.0-build1/dist/sqlite3.wasm',
  new MemoryResponse(new Uint8Array(100), {
    headers: { 'content-length': '909466', 'X-GBC-Runtime-Id': 'sqlite-wasm', 'X-GBC-Runtime-Version': '3.55.0-build1' },
  }),
);
await rtCache.put(
  'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/pglite.wasm',
  new MemoryResponse(new Uint8Array(100), {
    headers: { 'content-length': '500000', 'X-GBC-Runtime-Id': 'pglite', 'X-GBC-Runtime-Version': '0.6.3' },
  }),
);
await rtCache.put(
  'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/pglite.data',
  new MemoryResponse(new Uint8Array(100), {
    headers: { 'content-length': '300000', 'X-GBC-Runtime-Id': 'pglite', 'X-GBC-Runtime-Version': '0.6.3' },
  }),
);

const cdnCache = await fakeCaches.open('gbcoder-cdn-jsdelivr-cache');
await cdnCache.put('https://cdn.jsdelivr.net/npm/opaque-mod/index.js', new MemoryResponse('', { type: 'opaque' }));

const unrelatedCache = await fakeCaches.open('other-origin-app-cache');
await unrelatedCache.put('https://example.com/private.json', new MemoryResponse('secret', { headers: { 'content-length': '999999' } }));

// ---------------------------------------------------------------------------
// A. Storage Accounting Tests (#58)
// ---------------------------------------------------------------------------
let latestReport = null;

await test('A1: Measures project files (text + decoded base64) and isolates projects', async () => {
  const report = await mod.scanStorageFootprint({
    cacheStorage: fakeCaches,
    listIndexedDbNames: async () => ['gb-coder-projects-db', 'gb-coder-checkpoints', 'gb-coder-databases-v1'],
    estimateOverride: { usage: 5000000, quota: 10000000, percentUsed: 50, availableBytes: 5000000, isEstimate: true },
  });
  latestReport = report;
  const projA = report.projects.find((p) => p.projectId === 'proj-a');
  const projB = report.projects.find((p) => p.projectId === 'proj-b');
  assert.ok(projA && projB);
  assert.equal(projA.fileCount, 2);
  assert.equal(projB.fileCount, 1);
  // asset.bin base64 decodes to 64 bytes
  assert.equal(projA.fileLogicalBytes, sharedBytes + Buffer.byteLength('index.js') + 64 + Buffer.byteLength('asset.bin'));
  assert.equal(projA.databaseCount, 1);
  assert.ok(projA.databaseLogicalBytes >= 2560);
  assert.equal(projB.databaseCount, 0);
  assert.equal(projB.databaseLogicalBytes, 0);
});

await test('A2: Deduplicates shared checkpoint blobs across checkpoints and projects', async () => {
  const d = latestReport.checkpointDeduplication;
  assert.equal(d.available, true);
  assert.equal(d.checkpointCount, 3);
  assert.equal(d.uniqueBlobCount, 3);
  assert.equal(d.uniqueBlobBytes, sharedBytes + uniqueABytes + uniqueBBytes);
  assert.equal(d.logicalReferenceBytes, sharedBytes * 3 + uniqueABytes * 2 + uniqueBBytes);
  assert.equal(d.crossProjectSharedBlobCount, 1);
  assert.equal(d.dedupSavedBytes, d.logicalReferenceBytes - d.uniqueBlobBytes);
  const cpCat = latestReport.categories.find((c) => c.id === 'checkpoints');
  assert.equal(cpCat.logicalBytes, d.uniqueBlobBytes);
});

await test('A3: Ignores unrelated caches/localStorage and never treats opaque sizes as zero', async () => {
  assert.ok(!latestReport.cacheEntries.some((e) => e.cacheName === 'other-origin-app-cache'));
  const opaque = latestReport.cacheEntries.find((e) => e.requestUrl.includes('opaque-mod'));
  assert.ok(opaque);
  assert.equal(opaque.isOpaque, true);
  assert.equal(opaque.sizeBytes, null);
  assert.equal(opaque.sizeStatus, 'unknown');
  assert.equal(latestReport.totals.unknownSizeCacheEntries, 1);
  // Unrelated localStorage key must not be counted
  const wsCat = latestReport.categories.find((c) => c.id === 'workspace-metadata');
  assert.equal(wsCat.entryCount, 1);
});

await test('A4: Handles unavailable quota API and unavailable indexedDB.databases() without creating DBs', async () => {
  const report = await mod.scanStorageFootprint({
    cacheStorage: null,
    listIndexedDbNames: async () => null,
    estimateOverride: null,
  });
  assert.equal(report.browserEstimate.supported, false);
  assert.equal(report.browserEstimate.quotaBytes, null);
  assert.equal(report.categories.find((c) => c.id === 'project-files').status, 'unknown');
  assert.equal(report.categories.find((c) => c.id === 'runtime-assets').status, 'unavailable');
});

await test('A5: Supports cancellation via AbortSignal', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const report = await mod.scanStorageFootprint({
    signal: ctrl.signal,
    cacheStorage: fakeCaches,
    listIndexedDbNames: async () => ['gb-coder-projects-db'],
  });
  assert.equal(report.cancelled, true);
});

// ---------------------------------------------------------------------------
// B. Safe Cache Cleanup Tests (#58)
// ---------------------------------------------------------------------------
await test('B1: Cleanup preview protects active SW app shell and active runtimes', async () => {
  const shellEntry = latestReport.cacheEntries.find((e) => e.cacheName.startsWith('workbox-precache'));
  const sqliteEntry = latestReport.cacheEntries.find((e) => e.runtimeId === 'sqlite-wasm');
  const pgWasmEntry = latestReport.cacheEntries.find((e) => e.requestUrl.endsWith('pglite.wasm'));
  const plan = mod.buildCacheCleanupPlan(
    latestReport,
    [shellEntry.entryId, sqliteEntry.entryId, pgWasmEntry.entryId],
    { activeRuntimeIds: new Set(['sqlite-wasm']) },
  );
  assert.equal(plan.candidates.length, 1);
  assert.equal(plan.candidates[0].entryId, pgWasmEntry.entryId);
  assert.equal(plan.rejected.length, 2);
  assert.equal(plan.knownReclaimableBytes, 500000);
});

await test('B2: Unconfirmed, expired, or tampered cleanup plans are rejected', async () => {
  const pgWasmEntry = latestReport.cacheEntries.find((e) => e.requestUrl.endsWith('pglite.wasm'));
  const plan = mod.buildCacheCleanupPlan(latestReport, [pgWasmEntry.entryId], { now: 1000 });

  const unconfirmed = await mod.executeCacheCleanupPlan(plan, { confirmed: false, cacheStorage: fakeCaches, now: 2000 });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.removedCount, 0);

  const expired = await mod.executeCacheCleanupPlan(plan, {
    confirmed: true,
    cacheStorage: fakeCaches,
    now: 1000 + mod.CLEANUP_PLAN_MAX_AGE_MS + 1,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.staleRejected, true);

  const tampered = { ...plan, candidates: [{ ...plan.candidates[0], sizeBytes: 1 }] };
  const badSig = await mod.executeCacheCleanupPlan(tampered, { confirmed: true, cacheStorage: fakeCaches, now: 2000 });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.staleRejected, true);
});

await test('B3: Confirmed cleanup removes ONLY selected entry, keeps sibling asset & unrelated cache', async () => {
  const pgWasmEntry = latestReport.cacheEntries.find((e) => e.requestUrl.endsWith('pglite.wasm'));
  const now = Date.now();
  const plan = mod.buildCacheCleanupPlan(latestReport, [pgWasmEntry.entryId], { now });
  const res = await mod.executeCacheCleanupPlan(plan, {
    confirmed: true,
    cacheStorage: fakeCaches,
    now: now + 10,
  });
  assert.equal(res.ok, true);
  assert.equal(res.removedCount, 1);
  assert.equal(res.knownReclaimedBytes, 500000);
  // Sibling pglite.data must still be present
  assert.ok(await rtCache.match('https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/pglite.data'));
  // Unrelated cache untouched
  assert.ok(await unrelatedCache.match('https://example.com/private.json'));
  // Active shell untouched
  assert.ok(await shellCache.match('http://localhost/app/index.html'));
});

await test('B4: Revalidation skips entry if runtime becomes active after preview', async () => {
  const sqliteEntry = latestReport.cacheEntries.find((e) => e.runtimeId === 'sqlite-wasm');
  const now = Date.now();
  const plan = mod.buildCacheCleanupPlan(latestReport, [sqliteEntry.entryId], { now });
  const res = await mod.executeCacheCleanupPlan(plan, {
    confirmed: true,
    activeRuntimeIds: new Set(['sqlite-wasm']),
    cacheStorage: fakeCaches,
    now: now + 10,
  });
  assert.equal(res.removedCount, 0);
  assert.equal(res.skippedProtectedCount, 1);
  assert.ok(await rtCache.match(sqliteEntry.requestUrl));
});

// ---------------------------------------------------------------------------
// C. Offline Readiness & External Dependency Inspection (#59)
// ---------------------------------------------------------------------------
await test('C1: Does not infer readiness solely from navigator.onLine', async () => {
  const report = await mod.runOfflineReadinessCheck({
    cacheStorage: new MemoryCacheStorage(),
    serviceWorkerStateOverride: 'unregistered',
    indexedDbAvailableOverride: true,
    navigatorOnlineOverride: true,
    databaseReadinessOverride: [
      { engineId: 'sqlite-wasm', version: '3.55', cachedBinaryAssets: false, totalBytes: 100, cachedBytes: 0, cachedAssets: [], missingAssets: ['sqlite3.wasm'], esmModuleNote: 'note', onlineRequired: true },
    ],
  });
  assert.equal(report.categories.find((c) => c.id === 'edit').status, 'not-ready');
  assert.equal(report.categories.find((c) => c.id === 'database').status, 'not-ready');
  assert.equal(report.categories.find((c) => c.id === 'run').status, 'not-ready');
});

await test('C2: Reports edit READY only when ALL required editor/IDE chunks & workers are cached', async () => {
  const cs = new MemoryCacheStorage();
  const pre = await cs.open('workbox-precache-v2');
  await pre.put('http://localhost/app/index.html', new MemoryResponse('ok'));
  await pre.put('http://localhost/app/assets/index-123.js', new MemoryResponse('ok'));
  const chunks = await cs.open('gbcoder-app-chunks-cache');
  // Single editor.api.js or editor.main.js MUST remain PARTIAL (GB-QA-001 regression guard)
  await chunks.put('http://localhost/app/assets/editor.api-111.js', new MemoryResponse('ok'));
  const partialApiOnly = await mod.runOfflineReadinessCheck({
    cacheStorage: cs,
    serviceWorkerStateOverride: 'active',
    indexedDbAvailableOverride: true,
    navigatorOnlineOverride: false,
    databaseReadinessOverride: [],
  });
  assert.equal(partialApiOnly.categories.find((c) => c.id === 'edit').status, 'partial');

  // Missing worker keeps status PARTIAL
  await chunks.put('http://localhost/app/assets/editor.main-456.js', new MemoryResponse('ok'));
  await chunks.put('http://localhost/app/assets/monaco-react-222.js', new MemoryResponse('ok'));
  await chunks.put('http://localhost/app/assets/fullstackFeature-333.js', new MemoryResponse('ok'));
  const missingWorker = await mod.runOfflineReadinessCheck({
    cacheStorage: cs,
    serviceWorkerStateOverride: 'active',
    indexedDbAvailableOverride: true,
    navigatorOnlineOverride: false,
    databaseReadinessOverride: [],
  });
  assert.equal(missingWorker.categories.find((c) => c.id === 'edit').status, 'partial');

  // Adding required worker promotes Edit to READY
  await chunks.put('http://localhost/app/assets/editor.worker-444.js', new MemoryResponse('ok'));
  await chunks.put('http://localhost/app/assets/jszip-789.js', new MemoryResponse('ok'));

  const report = await mod.runOfflineReadinessCheck({
    cacheStorage: cs,
    serviceWorkerStateOverride: 'active',
    indexedDbAvailableOverride: true,
    navigatorOnlineOverride: false,
    projectFiles: [{ path: 'index.html', content: '<h1>Offline OK</h1>', language: 'html' }],
    databaseReadinessOverride: [
      { engineId: 'sqlite-wasm', version: '3.55', cachedBinaryAssets: true, totalBytes: 100, cachedBytes: 100, cachedAssets: ['sqlite3.wasm'], missingAssets: [], esmModuleNote: 'ESM note', onlineRequired: false },
    ],
  });
  assert.equal(report.categories.find((c) => c.id === 'edit').status, 'ready');
  assert.equal(report.categories.find((c) => c.id === 'preview').status, 'ready');
  assert.equal(report.categories.find((c) => c.id === 'backup').status, 'ready');
  // Database stays partial honestly because ESM loader scripts may still need HTTP/SW cache
  assert.equal(report.categories.find((c) => c.id === 'database').status, 'partial');

  // Stale build hash in manifest MUST downgrade back to PARTIAL
  const staleCheck = await mod.runOfflineReadinessCheck({
    cacheStorage: cs,
    serviceWorkerStateOverride: 'active',
    indexedDbAvailableOverride: true,
    navigatorOnlineOverride: false,
    databaseReadinessOverride: [],
    editorManifestOverride: {
      schemaVersion: 1,
      buildId: 'ed-newhash',
      required: ['/app/assets/editor.main-NEWHASH.js'],
    },
  });
  assert.equal(staleCheck.categories.find((c) => c.id === 'edit').status, 'partial');
});

await test('C3: External dependency scanner redacts tokens and classifies dynamic imports', () => {
  const scan = mod.inspectProjectExternalDependencies([
    {
      path: 'index.html',
      language: 'html',
      content: `<script src="https://cdn.example.com/lib.js?api_key=SECRET123"></script>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">`,
    },
    {
      path: 'style.css',
      language: 'css',
      content: `@import url("https://cdn.jsdelivr.net/npm/reset.css");\nbody{background:url("https://images.example.com/bg.png?token=ABC")}`,
    },
    {
      path: 'app.js',
      language: 'javascript',
      content: `import x from "https://esm.sh/lodash";\nconst m = import(dynamicPath);\nconst u = "https://unpkg.com/pkg/index.js";`,
    },
    {
      path: 'package.json',
      language: 'json',
      content: JSON.stringify({ dependencies: { react: '^18.3.0' }, devDependencies: { vite: '^7.0.0' } }),
    },
  ]);
  assert.ok(!JSON.stringify(scan).includes('SECRET123'));
  assert.ok(!JSON.stringify(scan).includes('token=ABC'));
  assert.ok(scan.dependencies.some((d) => d.kind === 'external-script' && d.target.includes('?<redacted>')));
  assert.ok(scan.dependencies.some((d) => d.kind === 'css-import' && d.confidence === 'verified-static'));
  assert.ok(scan.dependencies.some((d) => d.kind === 'esm-import' && d.confidence === 'verified-static'));
  assert.equal(scan.dynamicUnresolvedCount, 1);
  assert.equal(scan.packageDependencyCount, 2);
  assert.ok(scan.dependencies.some((d) => d.kind === 'cdn-reference' && d.confidence === 'heuristic'));
});

await test('C4: Explicit offline preparation supports cancellation and progress', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const res = await mod.prepareSelectedOfflineAssets(['sqlite-wasm', 'lazy-editor-chunks'], {
    signal: ctrl.signal,
  });
  assert.equal(res.cancelled, true);
  assert.equal(res.ok, false);
});

// ---------------------------------------------------------------------------
// D. Settings & Database Read-Only Safety Repair (Step 2C & Step 7)
// ---------------------------------------------------------------------------
await test('D1: Quota warning threshold clamps invalid values, persists, and resets', () => {
  assert.equal(mod.saveStoragePreferences({ quotaWarningThresholdPercent: 10 }).preferences.quotaWarningThresholdPercent, 50);
  assert.equal(mod.saveStoragePreferences({ quotaWarningThresholdPercent: 150 }).preferences.quotaWarningThresholdPercent, 95);
  assert.equal(mod.saveStoragePreferences({ quotaWarningThresholdPercent: 72 }).preferences.quotaWarningThresholdPercent, 72);
  assert.equal(mod.loadStoragePreferences().quotaWarningThresholdPercent, 72);
  const reset = mod.resetStoragePreferences();
  assert.equal(reset.quotaWarningThresholdPercent, 80);
});

await test('D2: Database read-only syntactic guard blocks multi-statement & writable queries', () => {
  assert.equal(mod.validateReadOnlySql('SELECT id, name FROM users WHERE id = 1;', 'sqlite').allowed, true);
  assert.equal(mod.validateReadOnlySql('PRAGMA table_info("users");', 'sqlite').allowed, true);
  assert.equal(mod.validateReadOnlySql('SELECT * FROM "deleted_items_update";', 'sqlite').allowed, true);
  assert.equal(mod.validateReadOnlySql('SELECT 1; DROP TABLE users;', 'sqlite').allowed, false);
  assert.equal(mod.validateReadOnlySql('SELECT 1; INSERT INTO users VALUES (1);', 'sqlite').allowed, false);
  assert.equal(mod.validateReadOnlySql('WITH x AS (SELECT 1) DELETE FROM users WHERE id = 1;', 'postgresql').allowed, false);
  assert.equal(mod.validateReadOnlySql('PRAGMA writable_schema = ON;', 'sqlite').allowed, false);
  assert.equal(mod.validateReadOnlySql('SELECT * INTO backup_tbl FROM users;', 'postgresql').allowed, false);
  assert.equal(mod.validateReadOnlySql('UPDATE users SET a = 1;', 'duckdb').allowed, false);
});

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log(`\nPhase 11A tests: ${passed} PASS, ${failed} FAIL`);
if (failed > 0) process.exit(1);

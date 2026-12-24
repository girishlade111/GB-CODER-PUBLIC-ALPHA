/**
 * Phase 04 focused regression tests:
 * Per-file Timeline queries, path validation, project isolation, single-file
 * restoration (unrelated file & dirty-buffer preservation, post-preview conflict
 * detection, deleted-file recreation, destination conflict, abort, persistence
 * failure recovery), privacy exclusion rules, and Timeline settings persistence.
 *
 * Run with: node scripts/phase04-timeline-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
  };
}

const localStorageMock = makeStorage();
globalThis.localStorage = localStorageMock;
globalThis.sessionStorage = makeStorage();
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}
if (typeof globalThis.window.dispatchEvent !== 'function') {
  globalThis.window.dispatchEvent = () => true;
}

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase04-'));

await build({
  stdin: {
    contents: `
      export * from './src/services/checkpoints/checkpointTypes.ts';
      export * from './src/services/checkpoints/checkpointPrivacy.ts';
      export * from './src/services/checkpoints/checkpointStore.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);
const {
  checkpointStore,
  loadTimelineSettings,
  saveTimelineSettings,
  resetTimelineSettings,
  isCheckpointExcludedByDefault,
  CHECKPOINT_DB_NAME,
  CHECKPOINT_BLOBS_STORE,
} = mod;

test.after(async () => {
  await checkpointStore.close();
  rmSync(outdir, { recursive: true, force: true });
});

async function resetStore() {
  localStorageMock.clear();
  resetTimelineSettings();
  const cps = await checkpointStore.listAllCheckpoints();
  for (const cp of cps) {
    await checkpointStore.deleteCheckpoint(cp.projectId, cp.id, { allowProtected: true });
  }
  await checkpointStore.garbageCollectUnreferencedBlobs();
}

test('A. Timeline queries: chronological order, empty, invalid paths, corrupted blob integrity', async () => {
  await resetStore();

  // Empty timeline
  assert.deepEqual(await checkpointStore.listFileRevisions('proj-a', 'index.html'), []);

  // Path traversal / invalid path rejection
  await assert.rejects(() => checkpointStore.listFileRevisions('proj-a', '../etc/passwd'));
  await assert.rejects(() => checkpointStore.listFileRevisions('proj-a', '/abs/path.js'));
  await assert.rejects(() => checkpointStore.readFileAtCheckpoint('proj-a', 'cp-1', 'a\\..\\b.js'));

  const r1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-a',
    name: 'Version 1',
    trigger: 'manual',
    createdAt: 1000,
    files: [{ path: 'index.html', content: '<h1>v1</h1>', language: 'html' }],
  });
  await checkpointStore.createCheckpoint({
    projectId: 'proj-a',
    name: 'Version 2',
    trigger: 'auto:interval',
    createdAt: 2000,
    files: [{ path: 'index.html', content: '<h1>v2</h1>', language: 'html' }],
  });
  const r3 = await checkpointStore.createCheckpoint({
    projectId: 'proj-a',
    name: 'Version 3',
    trigger: 'manual',
    protected: true,
    createdAt: 3000,
    files: [
      { path: 'index.html', content: '<h1>v2</h1>', language: 'html' },
      { path: 'style.css', content: 'body { color: red; }', language: 'css' },
    ],
  });

  const revs = await checkpointStore.listFileRevisions('proj-a', 'index.html');
  assert.equal(revs.length, 3);
  assert.deepEqual(revs.map((r) => r.checkpointName), ['Version 3', 'Version 2', 'Version 1']);
  assert.equal(revs[0].protected, true);
  assert.equal(revs[1].trigger, 'auto:interval');
  assert.equal(revs[0].hash, revs[1].hash); // identical revision detectable by hash
  assert.notEqual(revs[1].hash, revs[2].hash);

  // Style.css only existed in Version 3
  const cssRevs = await checkpointStore.listFileRevisions('proj-a', 'style.css');
  assert.equal(cssRevs.length, 1);
  assert.equal(cssRevs[0].checkpointId, r3.checkpoint.id);

  // Corrupt blob content directly in IDB -> readFileAtCheckpoint must reject with integrity error
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(CHECKPOINT_DB_NAME, 1);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(CHECKPOINT_BLOBS_STORE, 'readwrite');
      const store = tx.objectStore(CHECKPOINT_BLOBS_STORE);
      const getReq = store.get(revs[2].hash);
      getReq.onsuccess = () => {
        store.put({ ...getReq.result, content: '<h1>CORRUPTED</h1>' });
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
  await assert.rejects(
    () => checkpointStore.readFileAtCheckpoint('proj-a', r1.checkpoint.id, 'index.html'),
    /Integrity check failed/i,
  );
});

test('B. Strict project isolation for identical filenames & cross-project rejection', async () => {
  await resetStore();
  const a1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-alpha',
    name: 'Alpha v1',
    files: [{ path: 'index.html', content: '<h1>Alpha</h1>', language: 'html' }],
  });
  await checkpointStore.createCheckpoint({
    projectId: 'proj-beta',
    name: 'Beta v1',
    files: [{ path: 'index.html', content: '<h1>Beta</h1>', language: 'html' }],
  });

  const betaRevs = await checkpointStore.listFileRevisions('proj-beta', 'index.html');
  assert.equal(betaRevs.length, 1);
  assert.equal(betaRevs[0].checkpointName, 'Beta v1');

  // Cross-project read returns null
  assert.equal(await checkpointStore.readFileAtCheckpoint('proj-beta', a1.checkpoint.id, 'index.html'), null);

  // Cross-project single-file restore rejects
  await assert.rejects(
    () =>
      checkpointStore.executeSingleFileRestore({
        projectId: 'proj-beta',
        checkpointId: a1.checkpoint.id,
        filePath: 'index.html',
        currentFiles: [{ path: 'index.html', content: '<h1>Beta</h1>', language: 'html' }],
        expectedExisted: true,
        expectedCurrentContent: '<h1>Beta</h1>',
        applySingleFile: async () => {},
      }),
    /not found in this project/i,
  );
});

test('C. Single-file restore preserves unrelated files, dirty buffers, supports pre-restore undo', async () => {
  await resetStore();
  const v1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-one',
    name: 'Version 1',
    createdAt: 1000,
    files: [
      { path: 'index.html', content: '<h1>v1</h1>', language: 'html' },
      { path: 'style.css', content: 'body { color: black; }', language: 'css' },
      { path: 'script.js', content: 'console.log("v1");', language: 'javascript' },
    ],
  });

  // Current workspace: index.html modified, style.css modified, script.js has UNSAVED change
  const currentFiles = [
    { path: 'index.html', content: '<h1>v2</h1>', language: 'html' },
    { path: 'style.css', content: 'body { color: green; }', language: 'css' },
    { path: 'script.js', content: 'console.log("unsaved dirty edit");', language: 'javascript' },
  ];

  // Abort cancels without modifying anything
  const ac = new AbortController();
  ac.abort();
  let appliedOnAbort = false;
  await assert.rejects(
    () =>
      checkpointStore.executeSingleFileRestore({
        projectId: 'proj-one',
        checkpointId: v1.checkpoint.id,
        filePath: 'index.html',
        currentFiles,
        expectedExisted: true,
        expectedCurrentContent: '<h1>v2</h1>',
        signal: ac.signal,
        applySingleFile: async () => {
          appliedOnAbort = true;
        },
      }),
    /cancelled/i,
  );
  assert.equal(appliedOnAbort, false);

  // Actual single-file restore touches ONLY index.html
  let appliedFile = null;
  const res = await checkpointStore.executeSingleFileRestore({
    projectId: 'proj-one',
    checkpointId: v1.checkpoint.id,
    filePath: 'index.html',
    currentFiles,
    expectedExisted: true,
    expectedCurrentContent: '<h1>v2</h1>',
    applySingleFile: async (file) => {
      appliedFile = file;
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.recreated, false);
  assert.equal(appliedFile.path, 'index.html');
  assert.equal(appliedFile.content, '<h1>v1</h1>');
  assert.ok(res.preRestoreCheckpointId);

  // Pre-restore checkpoint preserves v2 index.html + style.css + UNSAVED script.js!
  const preFiles = await checkpointStore.readCheckpointFiles('proj-one', res.preRestoreCheckpointId);
  assert.equal(preFiles.find((f) => f.path === 'index.html')?.content, '<h1>v2</h1>');
  assert.equal(preFiles.find((f) => f.path === 'style.css')?.content, 'body { color: green; }');
  assert.equal(preFiles.find((f) => f.path === 'script.js')?.content, 'console.log("unsaved dirty edit");');
});

test('D. Post-preview conflict detection, deleted-file recreation, destination conflict, persistence failure', async () => {
  await resetStore();
  const v1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-edge',
    name: 'V1',
    files: [{ path: 'src/util.js', content: 'export const x = 1;', language: 'javascript' }],
  });

  // 1. Target modified after preview opened -> returns conflict instead of overwriting
  const modifiedConflict = await checkpointStore.executeSingleFileRestore({
    projectId: 'proj-edge',
    checkpointId: v1.checkpoint.id,
    filePath: 'src/util.js',
    currentFiles: [{ path: 'src/util.js', content: 'export const x = 999;', language: 'javascript' }],
    expectedExisted: true,
    expectedCurrentContent: 'export const x = 2;',
    applySingleFile: async () => {
      throw new Error('should not be called on conflict');
    },
  });
  assert.equal(modifiedConflict.ok, false);
  assert.equal(modifiedConflict.conflict, true);

  // 2. Deleted file requires explicit recreateIfMissing=true
  await assert.rejects(
    () =>
      checkpointStore.executeSingleFileRestore({
        projectId: 'proj-edge',
        checkpointId: v1.checkpoint.id,
        filePath: 'src/util.js',
        currentFiles: [],
        expectedExisted: false,
        recreateIfMissing: false,
        applySingleFile: async () => {},
      }),
    /does not exist/i,
  );

  // 3. Deleted file recreation succeeds when explicitly approved
  const recreated = await checkpointStore.executeSingleFileRestore({
    projectId: 'proj-edge',
    checkpointId: v1.checkpoint.id,
    filePath: 'src/util.js',
    currentFiles: [],
    expectedExisted: false,
    recreateIfMissing: true,
    applySingleFile: async () => {},
  });
  assert.equal(recreated.ok, true);
  assert.equal(recreated.recreated, true);

  // 4. Destination conflict: file recreated after preview opened
  const destConflict = await checkpointStore.executeSingleFileRestore({
    projectId: 'proj-edge',
    checkpointId: v1.checkpoint.id,
    filePath: 'src/util.js',
    currentFiles: [{ path: 'src/util.js', content: 'new file', language: 'javascript' }],
    expectedExisted: false,
    recreateIfMissing: true,
    applySingleFile: async () => {},
  });
  assert.equal(destConflict.ok, false);
  assert.equal(destConflict.conflict, true);

  // 5. Persistence failure surfaces error referencing pre-restore checkpoint
  await assert.rejects(
    () =>
      checkpointStore.executeSingleFileRestore({
        projectId: 'proj-edge',
        checkpointId: v1.checkpoint.id,
        filePath: 'src/util.js',
        currentFiles: [{ path: 'src/util.js', content: 'export const x = 5;', language: 'javascript' }],
        expectedExisted: true,
        expectedCurrentContent: 'export const x = 5;',
        applySingleFile: async () => {
          throw new Error('QuotaExceededError');
        },
      }),
    /pre-restore recovery checkpoint is available/i,
  );
});

test('E. Binary single-file restore integrity, privacy exclusion, and Timeline settings', async () => {
  await resetStore();
  const binB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
  const cp = await checkpointStore.createCheckpoint({
    projectId: 'proj-priv',
    name: 'Privacy Check',
    files: [
      { path: 'assets/icon.png', content: binB64, encoding: 'base64', language: 'plaintext' },
      { path: '.env', content: 'SECRET=should_not_checkpoint', language: 'plaintext' },
    ],
  });

  // Sensitive .env excluded from timeline
  assert.equal(isCheckpointExcludedByDefault('.env'), true);
  assert.deepEqual(await checkpointStore.listFileRevisions('proj-priv', '.env'), []);

  // Binary file restored verbatim with base64 encoding
  const binRestore = await checkpointStore.executeSingleFileRestore({
    projectId: 'proj-priv',
    checkpointId: cp.checkpoint.id,
    filePath: 'assets/icon.png',
    currentFiles: [{ path: 'assets/icon.png', content: 'AAAA', encoding: 'base64', language: 'plaintext' }],
    expectedExisted: true,
    expectedCurrentContent: 'AAAA',
    applySingleFile: async () => {},
  });
  assert.equal(binRestore.ok, true);
  assert.equal(binRestore.restoredFile.encoding, 'base64');
  assert.equal(binRestore.restoredFile.content, binB64);

  // Timeline settings persist & reset cleanly
  const saved = saveTimelineSettings({
    sortOrder: 'oldest',
    compareMode: 'inline',
    autoRefresh: false,
    showIdenticalRevisions: false,
  });
  assert.deepEqual(saved, {
    sortOrder: 'oldest',
    compareMode: 'inline',
    autoRefresh: false,
    showIdenticalRevisions: false,
  });
  assert.deepEqual(loadTimelineSettings(), saved);
  const reset = resetTimelineSettings();
  assert.equal(reset.sortOrder, 'newest');
  assert.equal(reset.compareMode, 'side-by-side');
});

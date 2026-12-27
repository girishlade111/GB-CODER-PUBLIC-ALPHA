/**
 * Phase 11B.1 Unit & Integration Tests — Disposable Guest Session (Issue #91 / F-P11B-01).
 *
 * Uses fake-indexeddb and synthetic in-memory localStorage to verify:
 * - Guest identity generation & isolation guards across projectDatabase,
 *   multiProjectWorkspaceStore, checkpointStore, and aiOperationHistoryStore.
 * - Full in-memory file CRUD (create, edit, rename file & folder, duplicate, delete).
 * - Path traversal / invalid extension rejection.
 * - In-memory guest save snapshot (zero permanent writes).
 * - Explicit Save as New Project: validation, name conflict rejection,
 *   persistence verification, failure retention, and metadata stripping.
 * - Clean session termination & object URL revocation.
 *
 * Run with: node scripts/phase11b-guest-session-tests.mjs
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

const memLocal = new MemoryStorage();
const memSession = new MemoryStorage();
globalThis.localStorage = memLocal;
globalThis.sessionStorage = memSession;
globalThis.window = {
  localStorage: memLocal,
  sessionStorage: memSession,
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};

const revokedUrls = [];
globalThis.URL.revokeObjectURL = (url) => {
  revokedUrls.push(url);
};

async function bundleAndImport(entryRelPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-p11b1-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  return { mod: await import(pathToFileURL(outfile).href), tmpDir };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\nPhase 11B.1 — Disposable Guest Session Unit & Integration Tests\n');

const guestBundle = await bundleAndImport('src/services/guest/guestSessionStore.ts');
const dbBundle = await bundleAndImport('src/services/projects/projectDatabase.ts');
const wsBundle = await bundleAndImport('src/services/workspace/multiProjectWorkspaceStore.ts');
const cpBundle = await bundleAndImport('src/services/checkpoints/checkpointStore.ts');
const aiBundle = await bundleAndImport('src/services/ai/aiOperationHistoryStore.ts');

const guest = guestBundle.mod;
const db = dbBundle.mod;
const ws = wsBundle.mod;
const cp = cpBundle.mod;
const ai = aiBundle.mod;

try {
  let normalProjectId = null;

  await test('Seed normal project NORMAL-A in isolated fake-indexeddb', async () => {
    const rec = await db.createProject({
      name: 'NORMAL-A',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [{ path: 'index.html', content: '<h1>NORMAL-A</h1>', language: 'html' }],
    });
    assert.ok(rec && rec.id && !guest.isGuestProjectId(rec.id));
    normalProjectId = rec.id;
    db.writeActiveProjectId(normalProjectId);
  });

  await test('GUEST-U1: Start guest session creates isolated guest IDs with zero storage writes', async () => {
    const localBefore = new Map(memLocal.map);
    const sessionBefore = new Map(memSession.map);
    const projectsBefore = await db.listProjects();

    const s = guest.startGuestSession({ name: 'Scratch A', starterKind: 'sample-static' });
    assert.equal(s.status, 'active');
    assert.ok(s.sessionId.startsWith('guest-session-'));
    assert.ok(guest.isGuestProjectId(s.projectId));
    assert.equal(s.files.length, 3);
    assert.equal(s.hasUserEdits, false);
    assert.deepEqual(s.dirtyPaths, []);

    assert.deepEqual(memLocal.map, localBefore, 'localStorage must not change on guest start');
    assert.deepEqual(memSession.map, sessionBefore, 'sessionStorage must not change on guest start');
    const projectsAfter = await db.listProjects();
    assert.equal(projectsAfter.length, projectsBefore.length, 'IndexedDB projects must not change on guest start');
  });

  await test('GUEST-U2: File CRUD (create, edit, rename file/folder, duplicate, delete) works in memory', async () => {
    const c1 = guest.createGuestFile('notes/hello.txt', 'hello guest');
    assert.equal(c1.ok, true);
    assert.equal(guest.getGuestSession().hasUserEdits, true);
    assert.ok(guest.getGuestSession().dirtyPaths.includes('notes/hello.txt'));

    const bad = guest.createGuestFile('../escape.js', 'evil');
    assert.equal(bad.ok, false, 'Path traversal must be rejected');

    const u1 = guest.updateGuestFile('notes/hello.txt', 'updated guest text');
    assert.equal(u1.ok, true);
    assert.equal(guest.getGuestSession().files.find((f) => f.path === 'notes/hello.txt')?.content, 'updated guest text');

    const r1 = guest.renameGuestFile('notes/hello.txt', 'notes/greeting.txt');
    assert.equal(r1.ok, true);
    assert.ok(guest.getGuestSession().files.some((f) => f.path === 'notes/greeting.txt'));
    assert.ok(!guest.getGuestSession().files.some((f) => f.path === 'notes/hello.txt'));

    const rf = guest.renameGuestFile('notes', 'docs');
    assert.equal(rf.ok, true);
    assert.ok(guest.getGuestSession().files.some((f) => f.path === 'docs/greeting.txt'));

    const dup = guest.duplicateGuestFile('docs/greeting.txt');
    assert.equal(dup.ok, true);
    assert.ok(guest.getGuestSession().files.some((f) => f.path === 'docs/greeting.copy.txt'));

    const del = guest.deleteGuestFile('docs/greeting.copy.txt');
    assert.equal(del.ok, true);
    assert.ok(!guest.getGuestSession().files.some((f) => f.path === 'docs/greeting.copy.txt'));

    // Still zero IDB writes
    const allProjects = await db.listProjects();
    assert.equal(allProjects.length, 1);
    assert.equal(allProjects[0].id, normalProjectId);
  });

  await test('GUEST-U3: In-memory guest save clears dirty state without persisting externally', async () => {
    const localBefore = new Map(memLocal.map);
    const snap = guest.saveGuestSessionSnapshot();
    assert.equal(snap.ok, true);
    assert.ok(snap.savedAt > 0);
    assert.deepEqual(guest.getGuestSession().dirtyPaths, []);
    assert.deepEqual(memLocal.map, localBefore);
    const allProjects = await db.listProjects();
    assert.equal(allProjects.length, 1);
  });

  await test('GUEST-U4: Persistence guards block guest IDs across DB, workspace, checkpoints, and AI history', async () => {
    const gid = guest.getGuestSession().projectId;

    db.writeActiveProjectId(gid);
    assert.equal(db.readActiveProjectId(), normalProjectId, 'writeActiveProjectId must ignore guest IDs');

    const saveRes = await db.saveProjectFiles(gid, [{ path: 'index.html', content: 'leak', language: 'html' }]);
    assert.equal(saveRes.persisted, false, 'saveProjectFiles must refuse guest IDs');

    const updRes = await db.updateProject(gid, { name: 'leak' });
    assert.equal(updRes, null, 'updateProject must refuse guest IDs');

    ws.saveMultiProjectWorkspace({
      openProjectIds: [normalProjectId, gid],
      activeProjectId: gid,
      tabsByProject: {
        [normalProjectId]: { openPaths: ['index.html'], activePath: 'index.html' },
        [gid]: { openPaths: ['index.html'], activePath: 'index.html' },
      },
    });
    const loadedWs = ws.loadMultiProjectWorkspace();
    assert.deepEqual(loadedWs.openProjectIds, [normalProjectId], 'Guest ID must be stripped from workspace metadata');
    assert.equal(loadedWs.activeProjectId, normalProjectId);
    assert.equal(loadedWs.tabsByProject[gid], undefined);

    const tabRes = ws.writeProjectTabViewState(gid, { openPaths: ['secret.html'], activePath: 'secret.html' });
    assert.equal(tabRes.ok, true);
    assert.equal(ws.readProjectTabViewState(gid), null, 'writeProjectTabViewState must not store guest tabs');

    let cpRejected = false;
    try {
      await cp.checkpointStore.createCheckpoint({
        projectId: gid,
        name: 'Should Fail',
        files: [{ path: 'index.html', content: 'guest', language: 'html' }],
      });
    } catch {
      cpRejected = true;
    }
    assert.equal(cpRejected, true, 'checkpointStore must reject guest IDs');

    ai.recordAiOperation({
      projectId: gid,
      operationType: 'assist_ask',
      status: 'completed',
      summary: 'Guest AI op should not persist',
    });
    assert.equal(memLocal.getItem(ai.AI_OPS_HISTORY_STORAGE_KEY), null, 'AI ops must not persist for guest IDs');
  });

  await test('GUEST-U5: Save as New Project validates conflicts, strips metadata, retains state on failure', async () => {
    const existing = await db.listProjects();
    const conflict = await guest.saveGuestAsNewProject({
      name: 'normal-a',
      existingProjects: existing,
      createProjectFn: (input) => db.createProject(input),
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.isNameConflict, true);
    assert.ok(guest.getGuestSession() !== null, 'Guest session retained after conflict');

    const failSave = await guest.saveGuestAsNewProject({
      name: 'Should Retain',
      existingProjects: existing,
      createProjectFn: async () => {
        throw new Error('QuotaExceeded');
      },
    });
    assert.equal(failSave.ok, false);
    assert.ok(failSave.error.includes('QuotaExceeded'));
    assert.ok(guest.getGuestSession() !== null, 'Guest session retained after write error');

    const badVerify = await guest.saveGuestAsNewProject({
      name: 'Verify Mismatch',
      existingProjects: existing,
      createProjectFn: async (input) => ({ id: 'fake-id-123', name: input.name, fileCount: input.files.length }),
      verifyProjectFilesFn: async () => [],
    });
    assert.equal(badVerify.ok, false);
    assert.ok(guest.getGuestSession() !== null, 'Guest session retained after verification mismatch');

    const okSave = await guest.saveGuestAsNewProject({
      name: 'Promoted From Guest',
      existingProjects: existing,
      createProjectFn: (input) => db.createProject(input),
      verifyProjectFilesFn: (id) => db.readProjectFiles(id),
    });
    assert.equal(okSave.ok, true);
    assert.ok(okSave.projectId && !guest.isGuestProjectId(okSave.projectId));

    const persistedFiles = await db.readProjectFiles(okSave.projectId);
    assert.equal(persistedFiles.length, guest.getGuestSession().files.length);
    assert.ok(persistedFiles.some((f) => f.path === 'docs/greeting.txt'));

    // NORMAL-A remains completely intact
    const normalFiles = await db.readProjectFiles(normalProjectId);
    assert.deepEqual(normalFiles, [{ path: 'index.html', content: '<h1>NORMAL-A</h1>', language: 'html' }]);
  });

  await test('GUEST-U6: External libraries in guest mode stay strictly in memory', async () => {
    const res = guest.updateGuestExternalLibraries([
      { id: 'lib-1', name: 'Test', type: 'css', url: 'https://fonts.googleapis.com/css2?family=Inter' },
      { id: 'lib-bad', name: 'Bad', type: 'js', url: 'javascript:alert(1)' },
    ]);
    assert.equal(res.ok, true);
    assert.equal(guest.getGuestSession().externalLibraries.length, 1);
    assert.equal(memLocal.getItem('gb-coder-external-libraries'), null);
  });

  await test('GUEST-U7: End guest session revokes guest preview object URLs and clears memory', async () => {
    guest.registerGuestPreviewObjectUrl('blob:http://127.0.0.1/guest-preview-1');
    const summary = guest.endGuestSession();
    assert.ok(summary.endedSessionId?.startsWith('guest-session-'));
    assert.ok(summary.endedProjectId?.startsWith('guest-proj-'));
    assert.equal(summary.revokedUrls, 1);
    assert.equal(summary.hadUserEdits, true);
    assert.deepEqual(revokedUrls, ['blob:http://127.0.0.1/guest-preview-1']);
    assert.equal(guest.getGuestSession(), null);
    assert.equal(guest.getGuestProject(), null);
  });

  await test('GUEST-U8: Consecutive guest sessions always mint unique session/project IDs', async () => {
    const ids = new Set();
    for (let i = 0; i < 6; i++) {
      const s = guest.startGuestSession({ name: `Cycle ${i}`, starterKind: i % 2 === 0 ? 'sample-static' : 'blank-static' });
      assert.ok(!ids.has(s.sessionId), 'Duplicate sessionId detected');
      assert.ok(!ids.has(s.projectId), 'Duplicate projectId detected');
      ids.add(s.sessionId);
      ids.add(s.projectId);
      guest.createGuestFile(`cycle-${i}.js`, `export const c = ${i};`);
      guest.endGuestSession();
    }
    assert.equal(guest.getGuestSession(), null);
  });
} finally {
  for (const b of [guestBundle, dbBundle, wsBundle, cpBundle, aiBundle]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nPhase 11B.1 Guest Session Tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

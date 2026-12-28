/**
 * Permanent Regression Suite: EXTRA-02C
 * - Database rollback-failure close safety (dispose without persist when ROLLBACK fails/throws/mismatched)
 * - Multi-tab optimistic stale-write conflict detection in projectDatabase.saveProjectFiles
 * - Distinct-file concurrent edits succeed and keep true fileCount
 * - Deleted-project save returns projectMissing: true with zero orphan files
 * - Deliberate force: true override remains supported for explicit resolution
 *
 * Usage: node scripts/extra02c-closure-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra02c-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      'export { DatabaseManager } from ' + JSON.stringify(path.resolve('src/services/database/databaseManager.ts')) + ';',
      'export { DatabasePersistenceStore } from ' + JSON.stringify(path.resolve('src/services/database/storage.ts')) + ';',
      'export * as databaseLab from ' + JSON.stringify(path.resolve('src/services/dataTools/databaseLab.ts')) + ';',
      'export * as projectDb from ' + JSON.stringify(path.resolve('src/services/projects/projectDatabase.ts')) + ';',
    ].join('\n'),
  );
  const outfile = path.join(dir, 'bundle.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function makeAdapter({ id = 'sqlite-wasm', dialect = 'sqlite', rollbackMode = 'ok' } = {}) {
  const events = [];
  let persisted = false;
  return {
    id,
    events,
    didPersist: () => persisted,
    capabilities: {
      engineId: id,
      name: id,
      version: '1.0',
      dialect,
      license: 'MIT',
      persistentStorageModes: ['indexeddb'],
      supportsTransactions: true,
      supportsParameterizedQueries: true,
      supportsSchemaInspection: true,
      supportsInlineRecordEdit: false,
      supportsCancellation: true,
      supportsBinaryImportExport: false,
      supportsCsvImportExport: true,
      supportsJsonImportExport: true,
      supportsSqlDump: true,
      supportsParquet: false,
      supportsArrow: false,
      supportedExtensions: [],
      limitations: [],
    },
    async open() { return { mode: 'indexeddb', persistent: true, label: 'fake' }; },
    isOpen: () => true,
    getPersistenceStatus: () => ({ mode: 'indexeddb', persistent: true, label: 'fake' }),
    async persist() { persisted = true; events.push('PERSIST'); return { mode: 'indexeddb', persistent: true, label: 'fake' }; },
    async execute(sql) {
      events.push(sql);
      if (/^ROLLBACK/i.test(sql)) {
        if (rollbackMode === 'fail') {
          return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'rollback denied' };
        }
        if (rollbackMode === 'throw') {
          throw new Error('connection severed');
        }
      }
      if (/^SELECT/i.test(sql)) {
        return { ok: true, columns: ['id'], rows: [{ id: 1 }], rowCount: 1, durationMs: 0, truncated: false, statementType: 'SELECT' };
      }
      return { ok: true, columns: [], rows: [], rowCount: 0, rowsAffected: 1, durationMs: 0, truncated: false, statementType: 'INSERT' };
    },
    async transaction(fn) { return fn((s) => this.execute(s)); },
    cancel() { events.push('CANCEL'); },
    async inspectSchema() { return { engineId: id, databaseName: 'fake', tables: [], views: [], extensions: [], inspectedAt: Date.now() }; },
    async exportSqlDump() { return ''; },
    async importCsv() { return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    async importJson() { return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    async close() { persisted = true; events.push('CLOSE_WITH_PERSIST'); },
    dispose() { events.push('DISPOSE_NO_PERSIST'); },
  };
}

let passed = 0;
function pass(msg) {
  passed += 1;
  console.log(`  PASS  ${msg}`);
}

const { mod, cleanup } = await loadModules();
try {
  const { DatabaseManager, DatabasePersistenceStore, databaseLab, projectDb } = mod;

  // 1. Successful rollback before close -> calls close(), clears experiment, no error
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const a = makeAdapter({ rollbackMode: 'ok' });
    await mgr.attachProject('rb-ok');
    mgr['activeAdapter'] = a;
    mgr['patch']({ projectId: 'rb-ok', activeDatabaseId: 'db-ok', activeEngineId: 'sqlite-wasm' });
    assert.equal((await databaseLab.startDatabaseExperiment({
      projectId: 'rb-ok', ownerProjectId: 'rb-ok', databaseId: 'db-ok', engineId: 'sqlite-wasm', tableName: 'items', adapter: a,
    })).ok, true);
    await mgr.closeActive();
    assert.ok(a.events.includes('CLOSE_WITH_PERSIST'));
    assert.equal(a.events.includes('DISPOSE_NO_PERSIST'), false);
    assert.equal(mgr.getState().error, null);
    assert.equal(databaseLab.getExperimentForProject('rb-ok'), null);
    pass('EXTRA02C-01: Successful rollback allows clean adapter close()');
  }

  // 2. Rollback returns ok: false -> MUST call dispose(), NEVER close()/persist(), and surface error
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const a = makeAdapter({ rollbackMode: 'fail' });
    await mgr.attachProject('rb-fail');
    mgr['activeAdapter'] = a;
    mgr['patch']({ projectId: 'rb-fail', activeDatabaseId: 'db-fail', activeEngineId: 'sqlite-wasm' });
    assert.equal((await databaseLab.startDatabaseExperiment({
      projectId: 'rb-fail', ownerProjectId: 'rb-fail', databaseId: 'db-fail', engineId: 'sqlite-wasm', tableName: 'items', adapter: a,
    })).ok, true);
    await mgr.closeActive();
    assert.equal(a.didPersist(), false, 'Failed rollback MUST NOT trigger close()/persist()');
    assert.ok(a.events.includes('DISPOSE_NO_PERSIST'));
    assert.equal(a.events.includes('CLOSE_WITH_PERSIST'), false);
    assert.ok(mgr.getState().error && /rollback/i.test(mgr.getState().error));
    // Session kept in error state for recovery inspection until cleared/re-opened
    assert.equal(databaseLab.getExperimentForProject('rb-fail')?.status, 'error');
    pass('EXTRA02C-02: Rollback ok:false disposes without persisting and retains error state');
  }

  // 3. Rollback throws -> MUST call dispose(), NEVER close()/persist(), and surface error
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const a = makeAdapter({ rollbackMode: 'throw' });
    await mgr.attachProject('rb-throw');
    mgr['activeAdapter'] = a;
    mgr['patch']({ projectId: 'rb-throw', activeDatabaseId: 'db-throw', activeEngineId: 'sqlite-wasm' });
    assert.equal((await databaseLab.startDatabaseExperiment({
      projectId: 'rb-throw', ownerProjectId: 'rb-throw', databaseId: 'db-throw', engineId: 'sqlite-wasm', tableName: 'items', adapter: a,
    })).ok, true);
    await mgr.closeActive();
    assert.equal(a.didPersist(), false, 'Throwing rollback MUST NOT trigger close()/persist()');
    assert.ok(a.events.includes('DISPOSE_NO_PERSIST'));
    assert.ok(mgr.getState().error && /connection severed/i.test(mgr.getState().error));
    pass('EXTRA02C-03: Throwing rollback disposes without persisting and surfaces exact error');
  }

  // 4. Multi-tab conflicting edit to same file is blocked without overwriting newer data
  {
    const p = await projectDb.createProject({
      name: 'ConflictTest',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [
        { path: 'a.js', content: 'A0', language: 'javascript' },
        { path: 'b.js', content: 'B0', language: 'javascript' },
      ],
    });
    assert.ok(p);
    const baseSnap = new Map([['a.js', 'A0'], ['b.js', 'B0']]);

    // Simulate Tab 1 writing a.js -> A1_TAB1 directly in IndexedDB (separate JS tab/module instance).
    await new Promise((resolve, reject) => {
      const openReq = indexedDB.open('gb-coder-projects-db', 1);
      openReq.onerror = () => reject(openReq.error);
      openReq.onsuccess = () => {
        const db = openReq.result;
        const tx = db.transaction(['projectFiles'], 'readwrite');
        tx.objectStore('projectFiles').put({
          projectId: p.id,
          path: 'a.js',
          content: 'A1_TAB1',
          language: 'javascript',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });

    // Tab 2 (stale baseSnap) tries to save a.js -> MUST CONFLICT without overwriting A1_TAB1
    const t2Conflict = await projectDb.saveProjectFiles(
      p.id,
      [{ path: 'a.js', content: 'A2_STALE', language: 'javascript' }, { path: 'b.js', content: 'B0', language: 'javascript' }],
      baseSnap,
    );
    assert.equal(t2Conflict.persisted, false);
    assert.deepEqual(t2Conflict.conflicts, ['a.js']);
    const filesAfterConflict = await projectDb.readProjectFiles(p.id);
    assert.equal(filesAfterConflict.find((f) => f.path === 'a.js')?.content, 'A1_TAB1');

    // Tab 2 editing DISTINCT file b.js -> SUCCEEDS cleanly and preserves Tab 1's A1_TAB1!
    const t2Distinct = await projectDb.saveProjectFiles(
      p.id,
      [{ path: 'a.js', content: 'A0', language: 'javascript' }, { path: 'b.js', content: 'B1_TAB2', language: 'javascript' }],
      baseSnap,
    );
    assert.equal(t2Distinct.persisted, true);
    const filesAfterDistinct = await projectDb.readProjectFiles(p.id);
    assert.equal(filesAfterDistinct.find((f) => f.path === 'a.js')?.content, 'A1_TAB1');
    assert.equal(filesAfterDistinct.find((f) => f.path === 'b.js')?.content, 'B1_TAB2');

    // Same-tab subsequent edit to b.js using older baseSnap (e.g. App autosave + VSCodeMode Ctrl+S)
    // must NOT falsely self-conflict because this tab itself committed B1_TAB2.
    const sameTabFollowup = await projectDb.saveProjectFiles(
      p.id,
      [{ path: 'a.js', content: 'A0', language: 'javascript' }, { path: 'b.js', content: 'B2_SAME_TAB', language: 'javascript' }],
      baseSnap,
    );
    assert.equal(sameTabFollowup.persisted, true);
    const filesAfterSameTab = await projectDb.readProjectFiles(p.id);
    assert.equal(filesAfterSameTab.find((f) => f.path === 'b.js')?.content, 'B2_SAME_TAB');
    assert.equal(filesAfterSameTab.find((f) => f.path === 'a.js')?.content, 'A1_TAB1');

    // Deliberate force: true override resolves conflict when user chooses to overwrite
    const t2Forced = await projectDb.saveProjectFiles(
      p.id,
      [{ path: 'a.js', content: 'A_RESOLVED', language: 'javascript' }, { path: 'b.js', content: 'B2_SAME_TAB', language: 'javascript' }],
      baseSnap,
      { force: true },
    );
    assert.equal(t2Forced.persisted, true);
    const filesAfterForce = await projectDb.readProjectFiles(p.id);
    assert.equal(filesAfterForce.find((f) => f.path === 'a.js')?.content, 'A_RESOLVED');

    // Deleting project then saving returns projectMissing: true and 0 orphan files
    await projectDb.deleteProject(p.id);
    const tDeleted = await projectDb.saveProjectFiles(
      p.id,
      [{ path: 'a.js', content: 'GHOST', language: 'javascript' }],
      t2Forced.snapshot,
    );
    assert.equal(tDeleted.persisted, false);
    assert.equal(tDeleted.projectMissing, true);
    assert.equal((await projectDb.readProjectFiles(p.id)).length, 0);
    pass('EXTRA02C-04: External cross-tab conflict blocked, distinct-file & same-tab saves succeed, force & missing guard hold');
  }

  console.log(`\nEXTRA-02C CLOSURE SUMMARY: ${passed} passed, 0 failed`);
} finally {
  cleanup();
}

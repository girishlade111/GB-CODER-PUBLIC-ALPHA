/**
 * Permanent Regression Suite: EXTRA-02B
 * - Database Lab active-experiment transaction exclusion in DatabaseManager
 * - Automatic rollback before DatabaseManager.closeActive()
 * - Multi-tab orphan file resurrection guard in projectDatabase.saveProjectFiles
 * - livePreviewChannel projectId/epoch scoping, stale-message rejection, and guest storage isolation
 *
 * Usage: node scripts/extra02b-runtime-preview-carryover-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra02b-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      'export { DatabaseManager } from ' + JSON.stringify(path.resolve('src/services/database/databaseManager.ts')) + ';',
      'export { DatabasePersistenceStore } from ' + JSON.stringify(path.resolve('src/services/database/storage.ts')) + ';',
      'export * as databaseLab from ' + JSON.stringify(path.resolve('src/services/dataTools/databaseLab.ts')) + ';',
      'export * as projectDb from ' + JSON.stringify(path.resolve('src/services/projects/projectDatabase.ts')) + ';',
      'export { livePreviewChannel, isPreviewPayloadForProject } from ' + JSON.stringify(path.resolve('src/services/preview/livePreviewChannel.ts')) + ';',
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

function makeFakeAdapter(id = 'sqlite-wasm', dialect = 'sqlite') {
  const log = [];
  let persistCalls = 0;
  return {
    id,
    log,
    getPersistCalls: () => persistCalls,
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
    async persist() { persistCalls += 1; return { mode: 'indexeddb', persistent: true, label: 'fake' }; },
    async execute(sql) {
      log.push(sql);
      if (/^SELECT/i.test(sql)) {
        return { ok: true, columns: ['id'], rows: [{ id: 1 }], rowCount: 1, durationMs: 0, truncated: false, statementType: 'SELECT' };
      }
      return { ok: true, columns: [], rows: [], rowCount: 0, rowsAffected: 1, durationMs: 0, truncated: false, statementType: 'INSERT' };
    },
    async transaction(fn) { return fn((s) => this.execute(s)); },
    cancel() {},
    async inspectSchema() { return { engineId: id, databaseName: 'fake', tables: [], views: [], extensions: [], inspectedAt: Date.now() }; },
    async exportSqlDump() { return ''; },
    async importCsv() { return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    async importJson() { return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    async close() { log.push('CLOSE'); },
    dispose() {},
  };
}

let passed = 0;
function pass(msg) {
  passed += 1;
  console.log(`  PASS  ${msg}`);
}

const { mod, cleanup } = await loadModules();
try {
  const { DatabaseManager, DatabasePersistenceStore, databaseLab, projectDb, livePreviewChannel, isPreviewPayloadForProject } = mod;

  // 1. Experiment exclusion across DatabaseManager mutating ops + auto-rollback before closeActive()
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const adapter = makeFakeAdapter('sqlite-wasm', 'sqlite');
    await mgr.attachProject('ex02b-p1');
    await store.saveMeta({
      id: 'ex02b-db1',
      projectId: 'ex02b-p1',
      name: 'main.sqlite',
      engineId: 'sqlite-wasm',
      dialect: 'sqlite',
      persistenceMode: 'indexeddb',
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1,
    });
    mgr['activeAdapter'] = adapter;
    mgr['patch']({ activeDatabaseId: 'ex02b-db1', activeEngineId: 'sqlite-wasm', projectId: 'ex02b-p1' });

    const started = await databaseLab.startDatabaseExperiment({
      projectId: 'ex02b-p1',
      ownerProjectId: 'ex02b-p1',
      databaseId: 'ex02b-db1',
      engineId: 'sqlite-wasm',
      tableName: 'items',
      adapter,
    });
    assert.equal(started.ok, true);

    const execBlocked = await mgr.execute("INSERT INTO items VALUES (2);");
    assert.equal(execBlocked.ok, false);
    assert.equal(execBlocked.errorCode, 'DB_POLICY_BLOCKED');
    assert.equal(adapter.getPersistCalls(), 0, 'Blocked ordinary op must not persist');

    await assert.rejects(() => mgr.runMigrations([]), (e) => e.code === 'DB_POLICY_BLOCKED');
    await assert.rejects(() => mgr.createSnapshot('bad'), (e) => e.code === 'DB_POLICY_BLOCKED');
    await assert.rejects(() => mgr.restoreSnapshot('s1', { confirmed: true }), (e) => e.code === 'DB_POLICY_BLOCKED');
    await assert.rejects(() => mgr.importFileData({ kind: 'csv', text: 'a\n1' }), (e) => e.code === 'DB_POLICY_BLOCKED');

    // closeActive() must ROLLBACK BEFORE CLOSE so adapter.close() cannot flush uncommitted rows
    await mgr.closeActive();
    const rbIdx = adapter.log.findIndex((s) => /^ROLLBACK;/i.test(s));
    const closeIdx = adapter.log.indexOf('CLOSE');
    assert.ok(rbIdx !== -1 && closeIdx !== -1 && rbIdx < closeIdx, `Expected ROLLBACK before CLOSE, got ${JSON.stringify(adapter.log)}`);
    assert.equal(databaseLab.getExperimentForProject('ex02b-p1'), null);
    pass('EXTRA02B-01: DatabaseManager blocks ordinary ops during active experiment and rolls back before closeActive()');
  }

  // 2. Deleted project cannot have orphan files resurrected by stale saveProjectFiles()
  {
    const created = await projectDb.createProject({
      name: 'OrphanGuardTest',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [{ path: 'index.html', content: '<h1>v0</h1>', language: 'html' }],
    });
    assert.ok(created);
    const deleted = await projectDb.deleteProject(created.id);
    assert.equal(deleted, true);

    const staleSave = await projectDb.saveProjectFiles(
      created.id,
      [{ path: 'index.html', content: '<h1>RESURRECTED</h1>', language: 'html' }],
      new Map([['index.html', '<h1>v0</h1>']]),
    );
    assert.equal(staleSave.persisted, false, 'Saving into a deleted project must report persisted: false');
    const orphanFiles = await projectDb.readProjectFiles(created.id);
    assert.equal(orphanFiles.length, 0, 'Deleted project must not retain resurrected orphan files');
    pass('EXTRA02B-02: saveProjectFiles refuses to resurrect orphan files for a deleted project');
  }

  // 3. livePreviewChannel scoping, stale epoch rejection, and guest payload isolation
  {
    const received = [];
    const unsub = livePreviewChannel.subscribe((p) => received.push(p));

    // Untrusted remote URL with spoofed high sessionEpoch must NOT poison epoch watermark
    livePreviewChannel.broadcastDevServer('https://evil.example.invalid/steal', 443, 'Evil', {
      projectId: 'proj-a',
      sessionEpoch: 99,
    });
    // Newer epoch for proj-a
    livePreviewChannel.broadcastDevServer('https://a-new.local-credentialless.webcontainer-api.io', 5173, 'A New', {
      projectId: 'proj-a',
      sessionEpoch: 5,
    });
    // Stale older epoch for proj-a must be rejected
    livePreviewChannel.broadcastDevServer('https://a-old.local-credentialless.webcontainer-api.io', 5173, 'A Old', {
      projectId: 'proj-a',
      sessionEpoch: 4,
    });
    // Reload & offline stamped with projectId
    livePreviewChannel.broadcastReload({ projectId: 'proj-a', sessionEpoch: 5 });
    livePreviewChannel.broadcastCode('<h1>Guest</h1>', '', '', { projectId: 'guest-preview-1', sessionEpoch: 1 });
    livePreviewChannel.broadcastServerOffline({ projectId: 'proj-a', sessionEpoch: 5 });

    unsub();

    assert.equal(
      received.some((p) => p.type === 'dev_server' && p.url.includes('a-old')),
      false,
      'Stale sessionEpoch dev_server payload must be rejected',
    );
    assert.equal(
      received.some((p) => p.type === 'dev_server' && p.url.includes('a-new')),
      true,
    );
    const reloadEvt = received.find((p) => p.type === 'reload');
    assert.equal(reloadEvt?.projectId, 'proj-a');
    const offlineEvt = received.find((p) => p.type === 'dev_server_offline');
    assert.equal(offlineEvt?.projectId, 'proj-a');
    assert.equal(isPreviewPayloadForProject(offlineEvt, 'proj-a'), true);
    assert.equal(isPreviewPayloadForProject(offlineEvt, 'proj-b'), false);
    const guestCodeEvt = received.find((p) => p.type === 'standalone_code');
    assert.equal(guestCodeEvt?.projectId, 'guest-preview-1');
    pass('EXTRA02B-03: livePreviewChannel scopes projectId/epoch, rejects stale epochs, and tags guest/offline/reload');
  }

  console.log(`\nEXTRA-02B REGRESSION SUMMARY: ${passed} passed, 0 failed`);
} finally {
  cleanup();
}

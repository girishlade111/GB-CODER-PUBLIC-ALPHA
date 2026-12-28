/**
 * Permanent Regression Suite: EXTRA-02A
 * Deep Data Integrity, Database Manager Concurrency/Persistence, Guest Isolation,
 * Real IndexedDB Deletion Cleanup, and Database Lab Savepoint/Policy Guards.
 *
 * Usage: node scripts/extra02a-data-db-security-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra02a-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      "export { DatabaseManager } from " + JSON.stringify(path.resolve('src/services/database/databaseManager.ts')) + ";",
      "export { DatabasePersistenceStore } from " + JSON.stringify(path.resolve('src/services/database/storage.ts')) + ";",
      "export * as databaseLab from " + JSON.stringify(path.resolve('src/services/dataTools/databaseLab.ts')) + ";",
      "export { DuckDbWasmAdapter } from " + JSON.stringify(path.resolve('src/services/database/adapters/duckdbAdapter.ts')) + ";",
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

function makeFakeAdapter({
  id = 'pglite',
  dialect = 'postgresql',
  onExecute,
  onPersist,
} = {}) {
  const calls = [];
  let persistCalls = 0;
  let inTx = false;
  let aborted = false;
  const rows = [{ id: 1, name: 'baseline' }];
  return {
    id,
    calls,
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
    async open() {
      return { mode: 'indexeddb', persistent: true, label: 'fake' };
    },
    isOpen: () => true,
    getPersistenceStatus: () => ({ mode: 'indexeddb', persistent: true, label: 'fake' }),
    async persist() {
      persistCalls += 1;
      if (onPersist) await onPersist(persistCalls);
      return { mode: 'indexeddb', persistent: true, label: 'fake' };
    },
    async execute(sql, options = {}) {
      calls.push({ sql, options });
      if (onExecute) return onExecute({ sql, options, rows, getInTx: () => inTx, setInTx: (v) => { inTx = v; }, getAborted: () => aborted, setAborted: (v) => { aborted = v; } });
      if (/^BEGIN\b/i.test(sql)) {
        inTx = true;
        aborted = false;
        return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, statementType: 'BEGIN' };
      }
      if (/^ROLLBACK\s+TO\s+SAVEPOINT/i.test(sql)) {
        aborted = false;
        return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, statementType: 'ROLLBACK' };
      }
      if (/^SAVEPOINT\b|^RELEASE\s+SAVEPOINT/i.test(sql)) {
        return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, statementType: 'SAVEPOINT' };
      }
      if (/^ROLLBACK\b/i.test(sql)) {
        inTx = false;
        aborted = false;
        return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, statementType: 'ROLLBACK' };
      }
      if (aborted) {
        return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: '25P02: current transaction is aborted' };
      }
      if (/FAIL_NOW/i.test(sql)) {
        if (inTx && id === 'pglite') aborted = true;
        return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'simulated query error' };
      }
      if (/^INSERT\b/i.test(sql)) {
        rows.push({ id: rows.length + 1, name: 'inserted' });
        return { ok: true, columns: [], rows: [], rowCount: 0, rowsAffected: 1, durationMs: 0, truncated: false, statementType: 'INSERT' };
      }
      return { ok: true, columns: ['id', 'name'], rows: [...rows], rowCount: rows.length, durationMs: 0, truncated: false, statementType: 'SELECT' };
    },
    async transaction(fn) {
      return fn((sql) => this.execute(sql, { allowDestructive: true }));
    },
    cancel() {},
    async inspectSchema() {
      return { engineId: id, databaseName: 'fake', tables: [], views: [], extensions: [], inspectedAt: Date.now() };
    },
    async exportSqlDump() { return ''; },
    async importCsv() { return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    async importJson() { return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    async close() {},
    dispose() {},
  };
}

let passed = 0;
function pass(label) {
  passed += 1;
  console.log(`  PASS  ${label}`);
}

const { mod, cleanup } = await loadModules();
try {
  const { DatabaseManager, DatabasePersistenceStore, databaseLab, DuckDbWasmAdapter } = mod;

  // 1. Guest session isolation in DatabaseManager
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const guestId = 'guest-session-abc123';
    const listed = await mgr.attachProject(guestId);
    assert.deepEqual(listed, [], 'attachProject must return empty list for guest sessions');
    await assert.rejects(
      () => mgr.createDatabase({ projectId: guestId, name: 'secret.db', engineId: 'sqlite-wasm', openAfterCreate: false }),
      (err) => err && err.code === 'DB_POLICY_BLOCKED',
      'createDatabase must reject guest project IDs',
    );
    const persisted = await store.listMetaByProject(guestId);
    assert.equal(persisted.length, 0, 'No guest database metadata may be written to IndexedDB');
    pass('EXTRA02A-01: DatabaseManager blocks persistent DB creation for guest sessions');
  }

  // 2. Real IndexedDB deleteDatabaseArtifacts removes db_history and db_migrations
  {
    const store = new DatabasePersistenceStore();
    await store.saveMeta({
      id: 'del-db-1',
      projectId: 'proj-del',
      name: 'temp.sqlite',
      engineId: 'sqlite-wasm',
      dialect: 'sqlite',
      persistenceMode: 'indexeddb',
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1,
    });
    await store.saveBinaryBlob('del-db-1', new Uint8Array([1, 2, 3]));
    await store.saveSnapshot({
      id: 'snap-del-1',
      databaseId: 'del-db-1',
      projectId: 'proj-del',
      engineId: 'sqlite-wasm',
      label: 's1',
      format: 'sqlite-binary',
      sizeBytes: 3,
      sha256: 'abc',
      createdAt: 1,
    });
    await store.appendHistory({
      id: 'qh-del-1',
      databaseId: 'del-db-1',
      projectId: 'proj-del',
      engineId: 'sqlite-wasm',
      sql: 'SELECT secret_column FROM private_table;',
      ok: true,
      rowCount: 1,
      durationMs: 1,
      executedAt: 1,
    });
    await store.recordMigration({
      key: 'del-db-1:m1',
      databaseId: 'del-db-1',
      projectId: 'proj-del',
      migrationId: 'm1',
      appliedAt: 1,
    });
    // Sibling DB in same project must survive untouched
    await store.appendHistory({
      id: 'qh-keep-1',
      databaseId: 'keep-db-2',
      projectId: 'proj-del',
      engineId: 'sqlite-wasm',
      sql: 'SELECT 1;',
      ok: true,
      rowCount: 1,
      durationMs: 1,
      executedAt: 1,
    });

    await store.deleteDatabaseArtifacts('del-db-1');
    assert.equal(await store.getMeta('del-db-1'), null);
    assert.equal(await store.loadBinaryBlob('del-db-1'), null);
    assert.equal((await store.listSnapshots('del-db-1')).length, 0);
    assert.equal((await store.listHistory('proj-del', 'del-db-1')).length, 0, 'IndexedDB db_history must be deleted');
    assert.equal((await store.listMigrations('del-db-1')).length, 0, 'IndexedDB db_migrations must be deleted');
    assert.equal((await store.listHistory('proj-del', 'keep-db-2')).length, 1, 'Sibling DB history must remain intact');
    pass('EXTRA02A-02: deleteDatabaseArtifacts removes db_history and db_migrations in real IndexedDB');
  }

  // 3. DatabaseManager honors skipPersist, surfaces persist quota errors, and discards cancelled queries
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const adapter = makeFakeAdapter({
      id: 'sqlite-wasm',
      dialect: 'sqlite',
      onPersist: async (callNum) => {
        if (callNum >= 1) throw new Error('QuotaExceededError: disk full');
      },
    });
    await mgr.attachProject('proj-mgr');
    await store.saveMeta({
      id: 'db-mgr-1',
      projectId: 'proj-mgr',
      name: 'main.sqlite',
      engineId: 'sqlite-wasm',
      dialect: 'sqlite',
      persistenceMode: 'indexeddb',
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1,
    });
    // Attach fake adapter directly through private field for deterministic unit verification
    mgr['activeAdapter'] = adapter;
    mgr['patch']({ activeDatabaseId: 'db-mgr-1', activeEngineId: 'sqlite-wasm', projectId: 'proj-mgr' });

    const skippedRes = await mgr.execute('INSERT INTO items VALUES (2);', { skipPersist: true });
    assert.equal(skippedRes.ok, true);
    assert.equal(adapter.getPersistCalls(), 0, 'skipPersist: true must NOT call adapter.persist()');

    const failPersistRes = await mgr.execute('INSERT INTO items VALUES (3);');
    assert.equal(failPersistRes.ok, false, 'Persist failure must surface ok: false');
    assert.equal(failPersistRes.errorCode, 'DB_QUOTA_EXCEEDED', 'Quota failure must map to DB_QUOTA_EXCEEDED');

    // Malformed / non-array JSON import must throw DB_CORRUPT_BACKUP
    await assert.rejects(
      () => mgr.importFileData({ kind: 'json', tableName: 't', text: '{not-json' }),
      (err) => err && err.code === 'DB_CORRUPT_BACKUP',
    );
    await assert.rejects(
      () => mgr.importFileData({ kind: 'json', tableName: 't', text: '{"a":1}' }),
      (err) => err && err.code === 'DB_CORRUPT_BACKUP',
    );
    // Export rejects null-byte table identifier
    await assert.rejects(
      () => mgr.exportDatabase('csv', 'bad\0name'),
      /Invalid SQL identifier/,
    );

    // Late-settling cancelled query must not overwrite lastResult
    let resolveDelayed;
    const delayedPromise = new Promise((r) => { resolveDelayed = r; });
    mgr['activeAdapter'] = makeFakeAdapter({
      id: 'sqlite-wasm',
      dialect: 'sqlite',
      onExecute: async () => {
        await delayedPromise;
        return { ok: true, columns: ['x'], rows: [{ x: 'STALE' }], rowCount: 1, durationMs: 50, truncated: false, statementType: 'SELECT' };
      },
    });
    const pendingExec = mgr.execute('SELECT 1;');
    await new Promise((r) => setTimeout(r, 10));
    mgr.cancelQuery();
    resolveDelayed();
    const cancelledRes = await pendingExec;
    assert.equal(cancelledRes.ok, false);
    assert.equal(cancelledRes.errorCode, 'DB_QUERY_CANCELLED');
    assert.notEqual(mgr.getState().lastResult?.rows?.[0]?.x, 'STALE');
    pass('EXTRA02A-03: DatabaseManager honors skipPersist, surfaces quota error, validates JSON/export, discards cancelled query');
  }

  // 4. DatabaseManager serializes concurrent execute() calls
  {
    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);
    const events = [];
    const adapter = makeFakeAdapter({
      id: 'sqlite-wasm',
      dialect: 'sqlite',
      onExecute: async ({ sql }) => {
        events.push(`start:${sql}`);
        await new Promise((r) => setTimeout(r, sql === 'FIRST' ? 30 : 5));
        events.push(`end:${sql}`);
        return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 5, truncated: false, statementType: 'SELECT' };
      },
    });
    await mgr.attachProject('proj-ser');
    mgr['activeAdapter'] = adapter;
    mgr['patch']({ activeDatabaseId: 'db-ser', activeEngineId: 'sqlite-wasm', projectId: 'proj-ser' });
    await Promise.all([mgr.execute('FIRST'), mgr.execute('SECOND')]);
    assert.deepEqual(events, ['start:FIRST', 'end:FIRST', 'start:SECOND', 'end:SECOND'], 'execute() calls must not interleave');
    pass('EXTRA02A-04: DatabaseManager serializes concurrent execute() calls');
  }

  // 5. Database Lab: blocks escape SQL, prevents duplicate sessions, recovers from PG 25P02 via SAVEPOINT, rolls back guest adapter
  {
    const adapter = makeFakeAdapter({ id: 'pglite', dialect: 'postgresql' });
    const start1 = await databaseLab.startDatabaseExperiment({
      projectId: 'proj-lab',
      ownerProjectId: 'proj-lab',
      databaseId: 'db-lab',
      engineId: 'pglite',
      tableName: 'items',
      adapter,
    });
    assert.equal(start1.ok, true);

    // Duplicate start must fail instead of overwriting open transaction
    const startDup = await databaseLab.startDatabaseExperiment({
      projectId: 'proj-lab',
      ownerProjectId: 'proj-lab',
      databaseId: 'db-lab',
      engineId: 'pglite',
      tableName: 'items',
      adapter,
    });
    assert.equal(startDup.ok, false);

    // Engine mismatch rejected
    const wrongEngineAdapter = makeFakeAdapter({ id: 'sqlite-wasm', dialect: 'sqlite' });
    const mismatchRes = await databaseLab.runExperimentQuery({
      projectId: 'proj-lab',
      adapter: wrongEngineAdapter,
      sql: 'SELECT 1;',
    });
    assert.equal(mismatchRes.ok, false);

    // Expanded forbidden SQL checks
    for (const badSql of [
      "COPY items TO '/tmp/x.csv';",
      'EXPORT DATABASE;',
      'CHECKPOINT;',
      'ATTACH DATABASE x AS y;',
      'PRAGMA writable_schema = ON;',
      'SET search_path = public;',
      'DO $$ BEGIN RAISE NOTICE \'hi\'; END $$;',
      'BEGIN;',
      'WITH c AS (SELECT 1) SELECT * FROM c; DROP TABLE items;',
    ]) {
      const r = await databaseLab.runExperimentQuery({ projectId: 'proj-lab', adapter, sql: badSql });
      assert.equal(r.ok, false, `Expected blocked SQL: ${badSql}`);
    }

    // Legitimate UPDATE ... SET and CASE ... END must remain allowed!
    const okUpdate = await databaseLab.runExperimentQuery({
      projectId: 'proj-lab',
      adapter,
      sql: "UPDATE items SET name = 'ok' WHERE id = 1;",
    });
    assert.equal(okUpdate.ok, true, 'UPDATE ... SET must remain allowed inside experiment');
    const okCase = await databaseLab.runExperimentQuery({
      projectId: 'proj-lab',
      adapter,
      sql: "SELECT CASE WHEN id = 1 THEN 'one' ELSE 'other' END AS lbl FROM items;",
    });
    assert.equal(okCase.ok, true, 'CASE ... END must remain allowed inside experiment');

    // Failing query inside PGlite transaction must recover via SAVEPOINT (no 25P02 poisoning!)
    const failRes = await databaseLab.runExperimentQuery({
      projectId: 'proj-lab',
      adapter,
      sql: 'SELECT FAIL_NOW FROM items;',
    });
    assert.equal(failRes.ok, false);
    assert.ok(adapter.calls.some((c) => /ROLLBACK TO SAVEPOINT/i.test(c.sql)), 'Must rollback failed query to SAVEPOINT');

    // Follow-up query must succeed cleanly in the same experiment
    const afterRes = await databaseLab.runExperimentQuery({
      projectId: 'proj-lab',
      adapter,
      sql: 'SELECT * FROM items;',
    });
    assert.equal(afterRes.ok, true, 'Transaction must stay healthy after SAVEPOINT rollback');

    const rb = await databaseLab.rollbackDatabaseExperiment({ projectId: 'proj-lab', adapter });
    assert.equal(rb.ok, true);
    assert.equal(databaseLab.getExperimentForProject('proj-lab'), null);

    // Guest experiment cleanup triggers adapter ROLLBACK
    const gAdapter = makeFakeAdapter({ id: 'sqlite-wasm', dialect: 'sqlite' });
    const gStart = await databaseLab.startDatabaseExperiment({
      projectId: 'guest-lab-1',
      ownerProjectId: 'guest-lab-1',
      databaseId: 'db-g',
      engineId: 'sqlite-wasm',
      tableName: 'items',
      adapter: gAdapter,
    });
    assert.equal(gStart.ok, true);
    databaseLab.clearGuestDatabaseExperiments('guest-lab-1', gAdapter);
    assert.equal(databaseLab.getExperimentForProject('guest-lab-1'), null);
    assert.ok(gAdapter.calls.some((c) => /^ROLLBACK;/i.test(c.sql)), 'Guest cleanup must roll back active tx');
    pass('EXTRA02A-05: DatabaseLab policy blocks, SAVEPOINT 25P02 recovery, engine match, and guest rollback verified');
  }

  // 6. DuckDB importJson escapes special CSV column headers
  {
    const duck = new DuckDbWasmAdapter();
    let capturedCsv = '';
    let droppedFiles = 0;
    duck['db'] = {
      async registerFileText(_name, text) { capturedCsv = text; },
      async dropFile() { droppedFiles += 1; },
    };
    duck['conn'] = {
      async query() {
        return { numRows: 0, schema: { fields: [] }, toArray: () => [] };
      },
    };
    await duck.importJson('special_hdr', [{ 'a,b': 'v1', 'c"d': 'v2' }], { replace: false });
    assert.ok(capturedCsv.startsWith('"a,b","c""d"\n'), `Header was not properly CSV-escaped: ${capturedCsv}`);
    assert.equal(droppedFiles, 1, 'Virtual CSV file must be dropped in finally');
    pass('EXTRA02A-06: DuckDB importJson escapes special CSV headers and cleans up virtual CSV file');
  }

  console.log(`\nEXTRA-02A REGRESSION SUMMARY: ${passed} passed, 0 failed`);
} finally {
  cleanup();
}

/**
 * Phase 09 focused unit & integration tests: Advanced Local Database Studio (#160)
 * + Phase 08 carry-over checks (#164).
 *
 * Run with: node scripts/phase09-database-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase09-'));

async function bundleAndImport(entryFile, outName) {
  const outfile = join(outdir, outName);
  await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-webcontainer',
        setup(b) {
          b.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
            path: '@webcontainer/api',
            namespace: 'stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const WebContainer = { boot: async () => { throw new Error("stub"); } };',
            loader: 'js',
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href + `?v=${Date.now()}-${Math.random()}`);
}

const dbMod = await bundleAndImport('src/services/database/index.ts', 'db.mjs');
const duckMod = await bundleAndImport('src/services/database/adapters/duckdbAdapter.ts', 'duck.mjs');
const rtMod = await bundleAndImport('src/services/runtime/runtimeCacheManager.ts', 'rtCache.mjs');
const auditHistMod = await bundleAndImport('src/services/audit/auditHistoryStore.ts', 'auditHist.mjs');

test.after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

// Helper: extractSqlErrorLine logic check mirrors DatabaseSqlEditor.tsx
import { readFileSync } from 'node:fs';
const sqlEditorSrc = readFileSync('src/components/workbench/DatabaseSqlEditor.tsx', 'utf8');
const sqlEditorUtilsSrc = readFileSync('src/services/database/sqlEditorUtils.ts', 'utf8');

test('A1: DatabaseSqlEditor isolates URIs by projectId + databaseId and avoids inventing error lines', () => {
  assert.ok(sqlEditorUtilsSrc.includes('file:///__gb_db__/${safeProj}/${safeDb}.sql'));
  assert.ok(sqlEditorSrc.includes('buildDatabaseSqlModelUri'));
  assert.ok(sqlEditorSrc.includes('registerCompletionItemProvider'));
  assert.ok(sqlEditorSrc.includes('completionDisposableRef.current?.dispose()'));
  assert.ok(sqlEditorUtilsSrc.includes('return null;'));
  assert.ok(!sqlEditorSrc.includes('execute('), 'Editor must not auto-execute SQL on change');
});

test('B1: ER Diagram derives relationships strictly from real FK metadata and never invents edges', () => {
  const schema = {
    engineId: 'sqlite-wasm',
    databaseName: 'app',
    inspectedAt: Date.now(),
    views: [],
    extensions: [],
    tables: [
      {
        schema: 'main',
        name: 'users',
        type: 'table',
        columns: [
          { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true, defaultValue: null },
          { name: 'manager_id', type: 'INTEGER', nullable: true, primaryKey: false, defaultValue: null },
        ],
        indexes: [],
        constraints: [
          { name: 'pk_users', tableName: 'users', type: 'PRIMARY KEY', detail: 'id' },
          // Self-referencing cycle FK
          { name: 'fk_mgr', tableName: 'users', type: 'FOREIGN KEY', detail: 'manager_id -> users(id)' },
        ],
      },
      {
        schema: 'main',
        name: 'orders',
        type: 'table',
        columns: [
          { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true, defaultValue: null },
          // Matching column name user_id WITHOUT FK constraint must NOT create an edge!
          { name: 'user_id', type: 'INTEGER', nullable: false, primaryKey: false, defaultValue: null },
        ],
        indexes: [],
        constraints: [
          { name: 'pk_orders', tableName: 'orders', type: 'PRIMARY KEY', detail: 'id' },
        ],
      },
    ],
  };

  const model = dbMod.buildErDiagramModel(schema);
  assert.equal(model.nodes.length, 2);
  assert.equal(model.edges.length, 1);
  assert.equal(model.edges[0].sourceTable, 'users');
  assert.equal(model.edges[0].targetTable, 'users');
  assert.equal(model.edges[0].selfReference, true);
  assert.equal(model.edges[0].inferred, false);
  assert.equal(model.hasCycles, true);
  assert.equal(model.fkMetadataAvailable, true);

  // DuckDB missing FK metadata reports unavailable notice honestly
  const duckModel = dbMod.buildErDiagramModel({
    ...schema,
    engineId: 'duckdb-wasm',
    tables: schema.tables.map((t) => ({ ...t, constraints: [] })),
  });
  assert.equal(duckModel.edges.length, 0);
  assert.equal(duckModel.fkMetadataAvailable, false);
  assert.ok(duckModel.unavailableReason);

  // Truncation cap enforced
  const manyTables = Array.from({ length: 50 }, (_, i) => ({
    schema: 'main',
    name: `t_${i}`,
    type: 'table',
    columns: [{ name: 'id', type: 'INTEGER', nullable: false, primaryKey: true, defaultValue: null }],
    indexes: [],
    constraints: [],
  }));
  const truncModel = dbMod.buildErDiagramModel({ ...schema, tables: manyTables }, { maxTables: 10 });
  assert.equal(truncModel.truncated, true);
  assert.equal(truncModel.nodes.length, 10);
  assert.equal(truncModel.totalTables, 50);

  // Search filter works on table and column names
  assert.equal(dbMod.filterErDiagramNodes(model, 'manager_id').length, 1);
  assert.equal(dbMod.filterErDiagramNodes(model, 'orders')[0].name, 'orders');
});

test('C1: Table Builder validates identifiers, quotes safely, blocks injection, and explains unsupported ALTERs', () => {
  const createRes = dbMod.generateCreateTableSql(
    {
      tableName: 'tasks',
      ifNotExists: true,
      columns: [
        { id: '1', name: 'id', type: 'INTEGER', nullable: false, primaryKey: true },
        { id: '2', name: 'title', type: 'TEXT', nullable: false, primaryKey: false, defaultValue: 'untitled' },
        { id: '3', name: 'user_id', type: 'INTEGER', nullable: false, primaryKey: false },
      ],
      foreignKeys: [{ id: 'fk1', column: 'user_id', refTable: 'users', refColumn: 'id' }],
    },
    'sqlite',
  );
  assert.equal(createRes.ok, true);
  assert.match(createRes.sql, /CREATE TABLE IF NOT EXISTS "tasks"/);
  assert.match(createRes.sql, /"id" INTEGER PRIMARY KEY/);
  assert.match(createRes.sql, /DEFAULT 'untitled'/);
  assert.match(createRes.sql, /FOREIGN KEY \("user_id"\) REFERENCES "users"\("id"\)/);
  assert.ok(createRes.warnings.some((w) => w.includes('foreign_keys')));

  // SQL injection in table name or default rejected
  const badIdent = dbMod.generateCreateTableSql(
    {
      tableName: 'users; DROP TABLE secrets',
      columns: [{ id: '1', name: 'id', type: 'INTEGER', nullable: false, primaryKey: true }],
    },
    'sqlite',
  );
  assert.equal(badIdent.ok, false);

  const badDefault = dbMod.generateCreateTableSql(
    {
      tableName: 'safe_tbl',
      columns: [{ id: '1', name: 'note', type: 'TEXT', nullable: true, primaryKey: false, defaultValue: "'x'; DROP TABLE y" }],
    },
    'sqlite',
  );
  assert.equal(badDefault.ok, false);

  // ADD COLUMN enforces DEFAULT for NOT NULL and blocks PK
  assert.equal(
    dbMod.generateAddColumnSql('tasks', { id: 'a', name: 'req', type: 'TEXT', nullable: false, primaryKey: false }, 'sqlite').ok,
    false,
  );
  assert.equal(
    dbMod.generateAddColumnSql('tasks', { id: 'a', name: 'pk2', type: 'INTEGER', nullable: false, primaryKey: true }, 'sqlite').ok,
    false,
  );
  const addOk = dbMod.generateAddColumnSql(
    'tasks',
    { id: 'a', name: 'status', type: 'TEXT', nullable: false, primaryKey: false, defaultValue: 'open' },
    'postgresql',
  );
  assert.equal(addOk.ok, true);
  assert.equal(addOk.sql, `ALTER TABLE "tasks" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'open';`);

  // RENAME COLUMN
  const renOk = dbMod.generateRenameColumnSql('tasks', 'title', 'name', 'sqlite');
  assert.equal(renOk.ok, true);
  assert.equal(renOk.sql, 'ALTER TABLE "tasks" RENAME COLUMN "title" TO "name";');

  // Unsupported ALTER explanation never drops tables
  const note = dbMod.explainUnsupportedAlterOperation('alter-column-type', 'sqlite');
  assert.match(note, /will not silently drop/i);
});

test('D1: Encrypted export roundtrips text & binary, rejects wrong passphrase/tampering, keeps legacy intact', async () => {
  const pass = 'correct-horse-battery-9';

  // Reject short passphrase
  await assert.rejects(() =>
    dbMod.encryptDatabaseExport(
      { format: 'sql-dump', filename: 'db.sql', mimeType: 'application/sql', text: 'SELECT 1;', sizeBytes: 9, sha256: 'abc' },
      'short',
    ),
  );

  // Binary SQLite export roundtrip
  const binaryBytes = new Uint8Array([83, 81, 76, 105, 116, 101, 0, 1, 2, 3, 255]);
  const encBin = await dbMod.encryptDatabaseExport(
    {
      format: 'sqlite-binary',
      filename: 'app.sqlite',
      mimeType: 'application/x-sqlite3',
      bytes: binaryBytes,
      sizeBytes: binaryBytes.byteLength,
      sha256: await dbMod.computeSha256Hex(binaryBytes),
    },
    pass,
    { engineId: 'sqlite-wasm' },
  );
  assert.equal(dbMod.isEncryptedDatabaseExportText(encBin.text), true);
  assert.ok(!encBin.text.includes(pass), 'Passphrase must never appear in exported file');

  const decBin = await dbMod.decryptDatabaseExport(encBin.text, pass);
  assert.deepEqual(Array.from(decBin.bytes), Array.from(binaryBytes));
  assert.equal(decBin.exportFormat, 'sqlite-binary');
  assert.equal(decBin.engineId, 'sqlite-wasm');

  // Wrong passphrase rejected
  await assert.rejects(() => dbMod.decryptDatabaseExport(encBin.text, 'wrong-passphrase-123'));

  // Tampered ciphertext rejected
  const parsed = JSON.parse(encBin.text);
  const chars = parsed.crypto.ciphertext.split('');
  chars[0] = chars[0] === 'A' ? 'B' : 'A';
  parsed.crypto.ciphertext = chars.join('');
  await assert.rejects(() => dbMod.decryptDatabaseExport(JSON.stringify(parsed), pass));

  // Legacy unencrypted JSON/SQL ignored by detector
  assert.equal(dbMod.isEncryptedDatabaseExportText('[{"id":1}]'), false);
  assert.equal(dbMod.isEncryptedDatabaseExportText('CREATE TABLE t (id INT);'), false);
});

test('E1: DatabaseManager isolates identically named DBs and discards stale delayed query results', async () => {
  const store = new dbMod.DatabasePersistenceStore();
  const mgr = new dbMod.DatabaseManager(store);

  const dbA = await mgr.createDatabase({ projectId: 'proj-A', name: 'main', engineId: 'sqlite-wasm', openAfterCreate: false });
  const dbB = await mgr.createDatabase({ projectId: 'proj-B', name: 'main', engineId: 'sqlite-wasm', openAfterCreate: false });
  assert.notEqual(dbA.id, dbB.id);

  await mgr.attachProject('proj-A');
  assert.equal(mgr.getState().databases.length, 1);
  assert.equal(mgr.getState().databases[0].id, dbA.id);

  // Cross-project open denied
  await assert.rejects(() => mgr.openDatabase(dbB.id));

  // Cross-project snapshot deletion denied
  await store.saveSnapshot({
    id: 'snap-B',
    databaseId: dbB.id,
    projectId: 'proj-B',
    engineId: 'sqlite-wasm',
    label: 'B snap',
    format: 'sql-dump',
    sizeBytes: 5,
    sha256: 'abc',
    createdAt: Date.now(),
    payloadText: 'SELECT 1;',
  });
  await assert.rejects(() => mgr.deleteSnapshot('snap-B'));

  // Simulate delayed query result discarded on project switch
  let resolveQuery;
  mgr.activeAdapter = {
    id: 'sqlite-wasm',
    capabilities: {},
    isOpen: () => true,
    getPersistenceStatus: () => ({ mode: 'memory-volatile', persistent: false, label: 'Test' }),
    execute: () => new Promise((res) => { resolveQuery = res; }),
    cancel: () => {},
    inspectSchema: async () => ({ engineId: 'sqlite-wasm', databaseName: 'main', tables: [], views: [], extensions: [], inspectedAt: 0 }),
    exportSqlDump: async () => '',
    importCsv: async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }),
    importJson: async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }),
    transaction: async (fn) => fn(async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false })),
    close: async () => {},
    dispose: () => {},
  };
  mgr.state = {
    ...mgr.state,
    projectId: 'proj-A',
    activeDatabaseId: dbA.id,
    activeEngineId: 'sqlite-wasm',
  };

  const pendingPromise = mgr.execute('SELECT secret FROM a_table;');
  await mgr.attachProject('proj-B');
  resolveQuery({
    ok: true,
    columns: ['secret'],
    rows: [{ secret: 'PROJECT_A_ONLY' }],
    rowCount: 1,
    durationMs: 5,
    truncated: false,
    statementType: 'SELECT',
  });
  const staleRes = await pendingPromise;
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.errorCode, 'DB_QUERY_CANCELLED');
  assert.equal(mgr.getState().lastResult, null, 'Stale Project A result must never appear in Project B');
});

test('F1: Offline readiness detects missing/cached assets, rejects bad SHA-256, and honors cancellation', async () => {
  const emptyCache = new rtMod.RuntimeCacheManager('test-empty-cache');
  const uncached = await dbMod.checkEngineOfflineReadiness('sqlite-wasm', {
    cacheManager: emptyCache,
    cacheStorage: null,
  });
  assert.equal(uncached.cachedBinaryAssets, false);
  assert.equal(uncached.onlineRequired, true);
  assert.ok(uncached.missingAssets.includes('sqlite3.wasm'));

  // Aborted prep stops immediately without fetching
  const ctrl = new AbortController();
  ctrl.abort();
  const cancelled = await dbMod.prepareEngineForOffline('sqlite-wasm', {
    signal: ctrl.signal,
    cacheManager: emptyCache,
    cacheStorage: null,
    fetchFn: async () => { throw new Error('Should not be called'); },
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);

  // Tampered bytes rejected by SHA-256 check
  const tampered = await dbMod.prepareEngineForOffline('sqlite-wasm', {
    cacheManager: emptyCache,
    cacheStorage: null,
    fetchFn: async () => new Response(new Uint8Array(16), { status: 200 }),
  });
  assert.equal(tampered.ok, false);
  assert.match(tampered.error, /mismatch/i);
});

test('G1: Phase 08 carry-over forces externalLinkCheckOptIn to false honestly', () => {
  const sanitized = auditHistMod.sanitizeAuditSettings({ externalLinkCheckOptIn: true });
  assert.equal(sanitized.externalLinkCheckOptIn, false);
});

test('H1 (GB-QA-002): Parquet import isolates filenames, escapes SQL, blocks overwrite, cleans virtual files', async () => {
  const store = new dbMod.DatabasePersistenceStore();
  const mgr = new dbMod.DatabaseManager(store);
  const db = await mgr.createDatabase({ projectId: 'pq-proj', name: 'analytics', engineId: 'duckdb-wasm', openAfterCreate: false });
  await mgr.attachProject('pq-proj');

  const registered = [];
  const dropped = [];
  const executed = [];
  let tables = ['sentinel', 'existing_tbl'];
  let failNextStage = false;

  mgr.activeAdapter = {
    id: 'duckdb-wasm',
    capabilities: { supportsParquet: true },
    isOpen: () => true,
    getPersistenceStatus: () => ({ mode: 'memory-volatile', persistent: false, label: 'MockDuck' }),
    registerFile: async (name) => { registered.push(name); },
    dropFile: async (name) => { dropped.push(name); },
    inspectSchema: async () => ({
      engineId: 'duckdb-wasm',
      databaseName: 'analytics',
      inspectedAt: Date.now(),
      views: [],
      extensions: [],
      tables: tables.map((n) => ({ schema: 'main', name: n, type: 'table', columns: [], indexes: [], constraints: [] })),
    }),
    execute: async (sql, opts) => {
      executed.push({ sql, allowDestructive: opts?.allowDestructive });
      if (failNextStage) {
        failNextStage = false;
        return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'Corrupt parquet' };
      }
      const m = /^CREATE TABLE "([^"]+)"/.exec(sql);
      if (m) tables.push(m[1]);
      return { ok: true, columns: ['id'], rows: [{ id: 1 }], rowCount: 1, durationMs: 1, truncated: false };
    },
    transaction: async (fn) => fn(async (sql) => {
      executed.push({ sql, tx: true });
      return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false };
    }),
    exportSqlDump: async () => '',
    importCsv: async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }),
    importJson: async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }),
    close: async () => {},
    dispose: () => {},
  };
  mgr.state = { ...mgr.state, projectId: 'pq-proj', activeDatabaseId: db.id, activeEngineId: 'duckdb-wasm' };

  // 1. SQL-sensitive filename never reaches registerFile or SQL; allowDestructive stays false
  const evilName = "x'); DROP TABLE sentinel; --.parquet";
  const r1 = await mgr.importFileData({ kind: 'parquet', bytes: new Uint8Array([1, 2]), filename: evilName, tableName: 'sales' });
  assert.equal(r1.ok, true);
  assert.equal(registered.length, 1);
  assert.match(registered[0], /^__gbc_import_[a-zA-Z0-9_-]+\.parquet$/);
  assert.ok(!registered[0].includes('DROP'));
  assert.ok(!executed[0].sql.includes('DROP TABLE sentinel'));
  assert.equal(executed[0].allowDestructive, false);
  assert.deepEqual(dropped, [registered[0]]);

  // 2. Null-byte filename rejected before registration
  await assert.rejects(
    () => mgr.importFileData({ kind: 'parquet', bytes: new Uint8Array([1]), filename: 'bad\0.parquet', tableName: 't2' }),
    (err) => err.code === 'DB_POLICY_BLOCKED',
  );
  assert.equal(registered.length, 1);

  // 3. Path traversal & Unicode display filenames stay isolated inside safe generated virtual name
  const r2 = await mgr.importFileData({ kind: 'parquet', bytes: new Uint8Array([3, 4]), filename: '../../मराठी.parquet', tableName: 'unicode_tbl' });
  assert.equal(r2.ok, true);
  assert.notEqual(registered[1], registered[0], 'Concurrent/sequential virtual names must never collide');
  assert.match(registered[1], /^__gbc_import_[a-zA-Z0-9_-]+\.parquet$/);
  assert.equal(dropped[1], registered[1]);

  // 4. Unsafe table identifier is double-quote escaped (never raw)
  const r3 = await mgr.importFileData({ kind: 'parquet', bytes: new Uint8Array([5]), filename: 'ok.parquet', tableName: 'bad"name' });
  assert.equal(r3.ok, true);
  assert.ok(executed.at(-1).sql.includes('"bad""name"'));

  // 5. Duplicate table blocked without explicit replace
  const rDup = await mgr.importFileData({ kind: 'parquet', bytes: new Uint8Array([6]), filename: 'new.parquet', tableName: 'existing_tbl' });
  assert.equal(rDup.ok, false);
  assert.equal(rDup.errorCode, 'DB_DESTRUCTIVE_BLOCKED');

  // 6. Failed explicit replacement does NOT drop original table and still cleans virtual file
  failNextStage = true;
  const txCountBefore = executed.filter((e) => e.tx).length;
  const rFail = await mgr.importFileData({ kind: 'parquet', bytes: new Uint8Array([7]), filename: 'corrupt.parquet', tableName: 'existing_tbl', replace: true });
  assert.equal(rFail.ok, false);
  assert.equal(executed.filter((e) => e.tx).length, txCountBefore, 'Swap transaction must NOT run if staging fails');
  assert.equal(dropped.length, 4, 'Virtual file must be cleaned up even on failed import');

  // 7. DuckDbWasmAdapter.registerFile directly rejects quotes, semicolons, backslashes, traversal, null bytes
  const adapter = new duckMod.DuckDbWasmAdapter();
  adapter.db = { registerFileBuffer: async () => { throw new Error('Should not register'); } };
  for (const bad of ["a'b.parquet", 'a"b.parquet', 'a;b.parquet', '../a.parquet', 'a\\b.parquet', 'a\0b.parquet', '']) {
    await assert.rejects(() => adapter.registerFile(bad, new Uint8Array([1])), (err) => err.code === 'DB_POLICY_BLOCKED');
  }
});

test('I1 (GB-QA-003): DatabaseManager enforces project ownership across all mutating ops and async switches', async () => {
  const store = new dbMod.DatabasePersistenceStore();
  const mgr = new dbMod.DatabaseManager(store);

  // Missing active project scope must block openDatabase / rename / duplicate / delete / restore / deleteSnapshot
  const dbA = await mgr.createDatabase({ projectId: 'own-A', name: 'mainA', engineId: 'sqlite-wasm', openAfterCreate: false });
  mgr.state = { ...mgr.state, projectId: null };
  await assert.rejects(() => mgr.openDatabase(dbA.id), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.renameDatabase(dbA.id, 'hack'), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.duplicateDatabase(dbA.id, 'dup'), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.deleteDatabase(dbA.id, { confirmed: true }), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.deleteSnapshot('any-snap'), (e) => e.code === 'DB_POLICY_BLOCKED');

  // Create Project B DB and snapshot
  const dbB = await mgr.createDatabase({ projectId: 'own-B', name: 'mainB', engineId: 'sqlite-wasm', openAfterCreate: false });
  await store.saveBinaryBlob(dbB.id, new Uint8Array([9, 8, 7]));
  const snapBSha = await dbMod.computeSha256Hex('SELECT 42;');
  await store.saveSnapshot({
    id: 'snap-own-B',
    databaseId: dbB.id,
    projectId: 'own-B',
    engineId: 'sqlite-wasm',
    label: 'B Snapshot',
    format: 'sql-dump',
    sizeBytes: 10,
    sha256: snapBSha,
    createdAt: Date.now(),
    payloadText: 'SELECT 42;',
  });
  // Also create a snapshot with missing projectId owner
  await store.saveSnapshot({
    id: 'snap-orphan',
    databaseId: dbA.id,
    projectId: '',
    engineId: 'sqlite-wasm',
    label: 'Orphan',
    format: 'sql-dump',
    sizeBytes: 10,
    sha256: snapBSha,
    createdAt: Date.now(),
    payloadText: 'SELECT 42;',
  });

  // Attach Project A with active adapter on dbA
  await mgr.attachProject('own-A');
  let closedCalled = false;
  let restoredSql = null;
  mgr.activeAdapter = {
    id: 'sqlite-wasm',
    capabilities: {},
    isOpen: () => true,
    getPersistenceStatus: () => ({ mode: 'memory-volatile', persistent: false, label: 'Test' }),
    execute: async (sql) => { restoredSql = sql; return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; },
    inspectSchema: async () => ({ engineId: 'sqlite-wasm', databaseName: 'mainA', tables: [], views: [], extensions: [], inspectedAt: 0 }),
    exportSqlDump: async () => 'SELECT 1;',
    importCsv: async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }),
    importJson: async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }),
    transaction: async (fn) => fn(async () => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false })),
    cancel: () => {},
    close: async () => { closedCalled = true; },
    dispose: () => {},
  };
  mgr.state = { ...mgr.state, projectId: 'own-A', activeDatabaseId: dbA.id, activeEngineId: 'sqlite-wasm' };

  // Foreign operations MUST all reject with DB_POLICY_BLOCKED
  await assert.rejects(() => mgr.createDatabase({ projectId: 'own-B', name: 'evil', engineId: 'sqlite-wasm', openAfterCreate: false }), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.renameDatabase(dbB.id, 'PWNED'), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.duplicateDatabase(dbB.id, 'STOLEN'), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.deleteDatabase(dbB.id, { confirmed: true }), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.restoreSnapshot('snap-own-B', { confirmed: true }), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.restoreSnapshot('snap-orphan', { confirmed: true }), (e) => e.code === 'DB_POLICY_BLOCKED');
  await assert.rejects(() => mgr.deleteSnapshot('snap-own-B'), (e) => e.code === 'DB_POLICY_BLOCKED');

  // Engine mismatch rejected even within same project
  await store.saveSnapshot({
    id: 'snap-wrong-engine',
    databaseId: dbA.id,
    projectId: 'own-A',
    engineId: 'duckdb-wasm',
    label: 'Wrong Engine',
    format: 'sql-dump',
    sizeBytes: 10,
    sha256: snapBSha,
    createdAt: Date.now(),
    payloadText: 'SELECT 42;',
  });
  await assert.rejects(() => mgr.restoreSnapshot('snap-wrong-engine', { confirmed: true }), (e) => e.code === 'DB_UNSUPPORTED_OPERATION');

  // Invalid/non-existent IDs handled safely
  await assert.rejects(() => mgr.renameDatabase('missing-db', 'x'), (e) => e.code === 'DB_NOT_OPEN');
  await assert.rejects(() => mgr.duplicateDatabase('missing-db', 'x'), (e) => e.code === 'DB_NOT_OPEN');
  await assert.rejects(() => mgr.restoreSnapshot('missing-snap', { confirmed: true }), (e) => e.code === 'DB_CORRUPT_BACKUP');

  // Verify Project B data & Project A handle stayed 100% untouched
  const dbBAfter = await store.getMeta(dbB.id);
  assert.equal(dbBAfter?.name, 'mainB');
  assert.equal(dbBAfter?.projectId, 'own-B');
  assert.equal((await store.listMetaByProject('own-B')).length, 1);
  assert.ok(await store.getSnapshot('snap-own-B'));
  assert.equal(closedCalled, false, 'Active handle must not be closed by denied foreign delete');
  assert.equal(restoredSql, null, 'Foreign snapshot must never execute on active DB');

  // Legitimate same-project operations succeed
  const renamedA = await mgr.renameDatabase(dbA.id, 'mainA_renamed');
  assert.equal(renamedA.name, 'mainA_renamed');
  const dupA = await mgr.duplicateDatabase(dbA.id, 'mainA_copy');
  assert.equal(dupA.projectId, 'own-A');
  const snapA = await mgr.createSnapshot('valid A snap');
  await mgr.restoreSnapshot(snapA.id, { confirmed: true });
  assert.equal(restoredSql, 'SELECT 1;');
  await mgr.deleteDatabase(dupA.id, { confirmed: true });
  assert.equal(await store.getMeta(dupA.id), null);

  // Async project-switch race guard on renameDatabase
  const origGetMeta = store.getMeta.bind(store);
  store.getMeta = async (id) => {
    const res = await origGetMeta(id);
    await mgr.attachProject('own-B');
    return res;
  };
  await assert.rejects(() => mgr.renameDatabase(dbA.id, 'race_write'), (e) => e.code === 'DB_POLICY_BLOCKED');
  store.getMeta = origGetMeta;
  assert.equal((await store.getMeta(dbA.id))?.name, 'mainA_renamed', 'Race-switched rename must not persist');
});

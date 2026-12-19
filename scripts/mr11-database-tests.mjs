/**
 * MR-11 Targeted Unit & Static Verification Suite:
 * Browser-Based Database Development Environment
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr11-tests-'));

async function bundleAndImport(entryRelPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    sourcemap: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-webcontainer',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
            path: '@webcontainer/api',
            namespace: 'stub',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const WebContainer = { boot: async () => { throw new Error("stub"); } };',
            loader: 'js',
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const db = await bundleAndImport('src/services/database/index.ts', 'db.mjs');
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');
  const wb = await bundleAndImport('src/services/workbench/workbenchViewRegistry.ts', 'wb.mjs');
  const layout = await bundleAndImport('src/services/workbench/workbenchLayoutStore.ts', 'layout.mjs');

  await test('T01: All 3 database engines registered with pinned versions, SHA-256, and lazy adapters', () => {
    for (const id of ['sqlite-wasm', 'pglite', 'duckdb-wasm']) {
      const desc = rt.defaultRuntimeRegistry.get(id);
      assert.ok(desc, `Missing descriptor for ${id}`);
      assert.notEqual(desc.version, 'unpinned', `${id} must be pinned`);
      assert.equal(desc.supportLevel, 'experimental');
      assert.equal(desc.assetIntegrity.hashesVerified, true, `${id} must have verified SHA-256`);
      assert.equal(rt.defaultRuntimeRegistry.hasAdapter(id), true, `${id} must have lazy adapter`);
      assert.equal(desc.license.commercialUseStatus, 'approved');
    }
  });

  await test('T02: Destructive SQL guard blocks DROP, TRUNCATE, unbounded DELETE, and ALTER DROP', () => {
    assert.equal(db.isDestructiveSql('DROP TABLE users;'), true);
    assert.equal(db.isDestructiveSql('TRUNCATE TABLE logs;'), true);
    assert.equal(db.isDestructiveSql('DELETE FROM sessions;'), true);
    assert.equal(db.isDestructiveSql('ALTER TABLE items DROP COLUMN old;'), true);
    assert.equal(db.isDestructiveSql('DELETE FROM sessions WHERE id = 1;'), false);
    assert.equal(db.isDestructiveSql("SELECT 'DROP TABLE x' AS txt;"), false);
    assert.equal(db.isDestructiveSql('SELECT * FROM users WHERE active = 1;'), false);
  });

  await test('T03: Deterministic SQL dialect detection routes SQLite, PGlite, and DuckDB accurately', () => {
    const d1 = db.detectDatabaseFromFiles([{ path: 'data.parquet', language: 'plaintext', content: '' }]);
    assert.equal(d1.engineId, 'duckdb-wasm');
    const d2 = db.detectDatabaseFromFiles([{ path: 'schema.sql', language: 'sql', content: 'CREATE TABLE t (id SERIAL PRIMARY KEY, meta JSONB);' }]);
    assert.equal(d2.engineId, 'pglite');
    const d3 = db.detectDatabaseFromFiles([{ path: 'app.sqlite', language: 'plaintext', content: '' }]);
    assert.equal(d3.engineId, 'sqlite-wasm');
    const d4 = db.detectDatabaseFromFiles([{ path: 'index.html', language: 'html', content: '<p>hi</p>' }]);
    assert.equal(d4, null);
  });

  await test('T04: SQL formatter and dialect-aware autocomplete work deterministically', () => {
    const formatted = db.formatSql('select id, name from users where active = 1 order by name limit 10;');
    assert.match(formatted, /^SELECT/);
    assert.match(formatted, /\nFROM/);
    assert.match(formatted, /\nWHERE/);
    const pgSuggestions = db.getSqlAutocompleteSuggestions('j', 'postgresql', [{ name: 'jobs', columns: [{ name: 'id' }] }]);
    assert.ok(pgSuggestions.includes('JSONB'));
    assert.ok(pgSuggestions.includes('jobs'));
    const duckSuggestions = db.getSqlAutocompleteSuggestions('sum', 'duckdb');
    assert.ok(duckSuggestions.includes('SUMMARIZE'));
  });

  await test('T05: CSV parser and serializer handle quotes, commas, and roundtrip cleanly', () => {
    const rows = [
      { name: 'Alice, Jr.', note: 'He said "hi"' },
      { name: 'Bob', note: 'Plain' },
    ];
    const csv = db.serializeRowsToCsv(['name', 'note'], rows);
    const parsed = db.parseCsvText(csv);
    assert.deepEqual(parsed.columns, ['name', 'note']);
    assert.deepEqual(parsed.rows, rows);
  });

  await test('T06: DatabaseManager enforces project isolation and destructive delete confirmation', async () => {
    const store = new db.DatabasePersistenceStore();
    const mgr = new db.DatabaseManager(store);
    const metaA = await mgr.createDatabase({
      projectId: 'proj-a',
      name: 'alpha',
      engineId: 'sqlite-wasm',
      openAfterCreate: false,
    });
    const metaB = await mgr.createDatabase({
      projectId: 'proj-b',
      name: 'beta',
      engineId: 'pglite',
      openAfterCreate: false,
    });
    await mgr.attachProject('proj-a');
    assert.equal(mgr.getState().databases.length, 1);
    assert.equal(mgr.getState().databases[0].id, metaA.id);

    await assert.rejects(
      () => mgr.openDatabase(metaB.id),
      /Cross-project database access denied/,
    );
    await assert.rejects(
      () => mgr.deleteDatabase(metaA.id, { confirmed: false }),
      /explicit confirmation/,
    );

    const renamed = await mgr.renameDatabase(metaA.id, 'alpha_renamed');
    assert.equal(renamed.name, 'alpha_renamed');
    const dup = await mgr.duplicateDatabase(metaA.id, 'alpha_copy');
    assert.equal(dup.projectId, 'proj-a');
    assert.equal((await mgr.attachProject('proj-a')).length, 2);

    await mgr.deleteDatabase(metaA.id, { confirmed: true });
    assert.equal((await mgr.attachProject('proj-a')).length, 1);
  });

  await test('T07: Terminal router infers REPL mode for all 3 database engines', () => {
    assert.equal(rt.inferTerminalModeForEngine('sqlite-wasm'), 'repl');
    assert.equal(rt.inferTerminalModeForEngine('pglite'), 'repl');
    assert.equal(rt.inferTerminalModeForEngine('duckdb-wasm'), 'repl');
  });

  await test('T08: Database view registered in workbench view registry and default layout', () => {
    assert.ok(wb.WORKBENCH_VIEWS.database, 'Missing database view in WORKBENCH_VIEWS');
    assert.equal(layout.DEFAULT_VIEW_LOCATIONS.database, 'primary_sidebar');
  });

  await test('T09: Starter templates exist for SQLite, PGlite, DuckDB, and Drizzle/Kysely ORM', () => {
    const ids = db.DATABASE_STARTER_SPECS.map((s) => s.id);
    assert.ok(ids.includes('sqlite-wasm-starter'));
    assert.ok(ids.includes('pglite-postgres-starter'));
    assert.ok(ids.includes('duckdb-analytics-starter'));
    assert.ok(ids.includes('drizzle-kysely-orm-starter'));
  });

  console.log(`\nMR-11 unit tests passed: ${passed}/${passed}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

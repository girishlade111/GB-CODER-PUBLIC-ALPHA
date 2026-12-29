/**
 * EXTRA-03G Real-Browser Integration & Performance Verification
 *
 * Tests against real SQLite WASM, PGlite, DuckDB-WASM, and IndexedDB in Chromium:
 * 1. SQLite WASM Database Lab lifecycle (baseline -> insert/update -> UNIQUE constraint error -> recovery -> rollback -> exact original)
 * 2. SQLite WASM 1,000-row & 10,000-row CSV import timing
 * 3. PGlite Database Lab SAVEPOINT recovery from UNIQUE violation (avoids PG 25P02 poisoned tx) -> rollback -> exact original
 * 4. DuckDB-WASM dispose() NEVER flushes uncommitted rows to IndexedDB (regression proof for EXTRA-03G critical bug fix)
 * 5. DuckDB-WASM 10,000-row CSV import timing
 *
 * Usage: node scripts/e2e-extra03g-browser-verify.mjs
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4399;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-extra03g-int-'));

function stopProc(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function waitForServer(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/app/`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Vite server timed out');
}

const serverProc = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { cwd: process.cwd(), stdio: 'ignore', env: { ...process.env } },
);

let context;
try {
  await waitForServer(BASE_URL);
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(180000);
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 60000 });

  const out = await page.evaluate(async () => {
    const { SqliteWasmAdapter } = await import('/app/src/services/database/adapters/sqliteAdapter.ts');
    const { PGliteAdapter } = await import('/app/src/services/database/adapters/pgliteAdapter.ts');
    const { DuckDbWasmAdapter } = await import('/app/src/services/database/adapters/duckdbAdapter.ts');
    const {
      startDatabaseExperiment,
      runExperimentQuery,
      rollbackDatabaseExperiment,
    } = await import('/app/src/services/dataTools/databaseLab.ts');

    const makeCsv = (n) => {
      const lines = ['id,label'];
      for (let i = 0; i < n; i++) lines.push(`${i},row_${i}`);
      return `${lines.join('\n')}\n`;
    };

    // 1. SQLite WASM Lab + 1k/10k CSV benchmark
    const sq = new SqliteWasmAdapter();
    await sq.open({ projectId: 'e3g-sq', databaseId: 'e3g-sq-1', databaseName: 'sq.sqlite', preferPersistent: true });
    await sq.execute('CREATE TABLE lab_t (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);');
    await sq.execute("INSERT INTO lab_t VALUES (1, 'orig');");
    const sExp = await startDatabaseExperiment({
      projectId: 'e3g-sq', ownerProjectId: 'e3g-sq', databaseId: 'e3g-sq-1',
      engineId: 'sqlite-wasm', tableName: 'lab_t', adapter: sq,
    });
    const sIns = await runExperimentQuery({
      projectId: 'e3g-sq', databaseId: 'e3g-sq-1', primaryKeyCols: ['id'], adapter: sq,
      sql: "INSERT INTO lab_t VALUES (2, 'temp');",
    });
    const sUpd = await runExperimentQuery({
      projectId: 'e3g-sq', databaseId: 'e3g-sq-1', primaryKeyCols: ['id'], adapter: sq,
      sql: "UPDATE lab_t SET name = 'mod' WHERE id = 1;",
    });
    const sErr = await runExperimentQuery({
      projectId: 'e3g-sq', databaseId: 'e3g-sq-1', primaryKeyCols: ['id'], adapter: sq,
      sql: "INSERT INTO lab_t VALUES (3, 'mod');",
    });
    const sRb = await rollbackDatabaseExperiment({
      projectId: 'e3g-sq', databaseId: 'e3g-sq-1', primaryKeyCols: ['id'], adapter: sq,
    });
    const sAfter = await sq.execute('SELECT id, name FROM lab_t ORDER BY id;', { readOnly: true });

    const t1k0 = performance.now();
    await sq.importCsv('bench_1k', makeCsv(1000), { replace: true });
    const sq1kMs = Math.round(performance.now() - t1k0);

    const t10k0 = performance.now();
    await sq.importCsv('bench_10k', makeCsv(10000), { replace: true });
    const sq10kMs = Math.round(performance.now() - t10k0);
    const sq10kCnt = await sq.execute('SELECT COUNT(*) AS c FROM bench_10k;', { readOnly: true });
    await sq.close();

    // 2. PGlite Lab SAVEPOINT recovery from UNIQUE constraint error
    const pg = new PGliteAdapter();
    await pg.open({ projectId: 'e3g-pg', databaseId: 'e3g-pg-1', databaseName: 'pg', preferPersistent: false });
    await pg.execute('CREATE TABLE pg_lab (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);');
    await pg.execute("INSERT INTO pg_lab VALUES (1, 'pg_orig');");
    const pExp = await startDatabaseExperiment({
      projectId: 'e3g-pg', ownerProjectId: 'e3g-pg', databaseId: 'e3g-pg-1',
      engineId: 'pglite', tableName: 'pg_lab', adapter: pg,
    });
    const pIns = await runExperimentQuery({
      projectId: 'e3g-pg', databaseId: 'e3g-pg-1', primaryKeyCols: ['id'], adapter: pg,
      sql: "INSERT INTO pg_lab VALUES (2, 'pg_temp');",
    });
    const pErr = await runExperimentQuery({
      projectId: 'e3g-pg', databaseId: 'e3g-pg-1', primaryKeyCols: ['id'], adapter: pg,
      sql: "INSERT INTO pg_lab VALUES (1, 'dup');",
    });
    const pAfterErr = await runExperimentQuery({
      projectId: 'e3g-pg', databaseId: 'e3g-pg-1', primaryKeyCols: ['id'], adapter: pg,
      sql: "UPDATE pg_lab SET name = 'pg_mod' WHERE id = 2;",
    });
    const pRb = await rollbackDatabaseExperiment({
      projectId: 'e3g-pg', databaseId: 'e3g-pg-1', primaryKeyCols: ['id'], adapter: pg,
    });
    const pFinal = await pg.execute('SELECT id, name FROM pg_lab ORDER BY id;', { readOnly: true });
    await pg.close();

    // 3. DuckDB dispose() must NOT persist uncommitted row + 10k CSV benchmark
    const dk = new DuckDbWasmAdapter();
    await dk.open({ projectId: 'e3g-dk', databaseId: 'e3g-dk-1', databaseName: 'dk', preferPersistent: true });
    await dk.execute('CREATE TABLE dk_base (id INTEGER, note VARCHAR);');
    await dk.execute("INSERT INTO dk_base VALUES (1, 'persisted');");
    await dk.persist();
    await dk.execute("INSERT INTO dk_base VALUES (2, 'UNCOMMITTED_MUST_NOT_PERSIST');");
    dk.dispose();
    await new Promise((r) => setTimeout(r, 250));
    const dk2 = new DuckDbWasmAdapter();
    await dk2.open({ projectId: 'e3g-dk', databaseId: 'e3g-dk-1', databaseName: 'dk', preferPersistent: true });
    const dkReload = await dk2.execute('SELECT id, note FROM dk_base ORDER BY id;', { readOnly: true });
    const tdk10k0 = performance.now();
    await dk2.importCsv('dk_10k', makeCsv(10000), { replace: true });
    const dk10kMs = Math.round(performance.now() - tdk10k0);
    const dk10kCnt = await dk2.execute('SELECT COUNT(*) AS c FROM dk_10k;', { readOnly: true });
    await dk2.close();

    return {
      sq: {
        sExpOk: sExp.ok,
        sInsAdded: sIns.diff?.addedRows.length,
        sUpdMod: sUpd.diff?.modifiedRows?.length,
        sErrOk: sErr.ok,
        sRbOk: sRb.ok,
        sFinal: sAfter.rows,
        sq1kMs,
        sq10kMs,
        sq10kCnt: sq10kCnt.rows[0]?.c,
      },
      pg: {
        pExpOk: pExp.ok,
        pInsAdded: pIns.diff?.addedRows.length,
        pErrOk: pErr.ok,
        pAfterErrOk: pAfterErr.ok,
        pRbOk: pRb.ok,
        pFinal: pFinal.rows,
      },
      dk: {
        reloadRows: dkReload.rows,
        dk10kMs,
        dk10kCnt: dk10kCnt.rows[0]?.c,
      },
    };
  });

  console.log(JSON.stringify(out, null, 2));
  assert.equal(out.sq.sExpOk, true);
  assert.equal(out.sq.sInsAdded, 1);
  assert.equal(out.sq.sUpdMod, 1);
  assert.equal(out.sq.sErrOk, false);
  assert.equal(out.sq.sRbOk, true);
  assert.deepEqual(out.sq.sFinal, [{ id: 1, name: 'orig' }]);
  assert.equal(out.sq.sq10kCnt, 10000);

  assert.equal(out.pg.pExpOk, true);
  assert.equal(out.pg.pInsAdded, 1);
  assert.equal(out.pg.pErrOk, false);
  assert.equal(out.pg.pAfterErrOk, true);
  assert.equal(out.pg.pRbOk, true);
  assert.deepEqual(out.pg.pFinal, [{ id: 1, name: 'pg_orig' }]);

  assert.deepEqual(out.dk.reloadRows, [{ id: 1, note: 'persisted' }]);
  assert.equal(out.dk.dk10kCnt, 10000);
  console.log('ALL EXTRA-03G REAL-BROWSER INTEGRATION & PERF CHECKS PASSED');
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

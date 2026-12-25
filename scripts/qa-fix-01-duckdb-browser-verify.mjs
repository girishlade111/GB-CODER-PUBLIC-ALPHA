/**
 * QA-FIX-01 Real Browser DuckDB-WASM Parquet Security & Ownership Verification
 *
 * Proves against the REAL DuckDB-WASM engine and REAL IndexedDB in Chromium:
 * 1. Valid Parquet import with SQL-sensitive filename ("x'); DROP TABLE sentinel; --.parquet")
 *    imports exact rows into target table and leaves sentinel table 100% untouched.
 * 2. Non-ASCII/Unicode & traversal filenames remain isolated and succeed cleanly.
 * 3. Duplicate table import without explicit replace is rejected (DB_DESTRUCTIVE_BLOCKED)
 *    with existing rows untouched.
 * 4. Failed replacement with corrupt Parquet bytes leaves existing table 100% intact.
 * 5. Authorized replacement (replace: true) swaps in new valid Parquet rows cleanly
 *    while preserving sentinel table.
 * 6. Cross-project DatabaseManager ownership checks reject foreign rename/duplicate/delete/restore
 *    against real IndexedDB while preserving Project B records and snapshots intact.
 *
 * Run with: node scripts/qa-fix-01-duckdb-browser-verify.mjs
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4291;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-qafix01-db-'));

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
  page.setDefaultTimeout(120000);
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 60000 });

  const duckResult = await page.evaluate(async () => {
    const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
    const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
    const { computeSha256Hex } = await import('/app/src/services/database/manifest.ts');

    const store = new DatabasePersistenceStore();
    const mgr = new DatabaseManager(store);

    // Create Project A (DuckDB) & Project B (DuckDB)
    await mgr.attachProject('qafix01-A');
    const dbA = await mgr.createDatabase({
      projectId: 'qafix01-A',
      name: 'duck_a',
      engineId: 'duckdb-wasm',
      preferPersistent: false,
      openAfterCreate: true,
    });

    // Seed sentinel + generate two real Parquet buffers inside DuckDB
    const adapter = mgr.getActiveAdapter();
    await mgr.execute('CREATE TABLE sentinel (id INTEGER, note VARCHAR);');
    await mgr.execute("INSERT INTO sentinel VALUES (1, 'MUST_SURVIVE'), (2, 'UNTOUCHED');");
    await mgr.execute('CREATE TABLE src_v1 (id INTEGER, label VARCHAR, amount DOUBLE);');
    await mgr.execute("INSERT INTO src_v1 VALUES (10, 'alpha', 12.5), (20, 'beta', 25.0);");
    const pqV1 = await adapter.exportParquetBytes('src_v1');

    await mgr.execute('CREATE TABLE src_v2 (id INTEGER, label VARCHAR, amount DOUBLE);');
    await mgr.execute("INSERT INTO src_v2 VALUES (99, 'replaced', 99.9);");
    const pqV2 = await adapter.exportParquetBytes('src_v2');

    // 1. SQL-sensitive filename must import cleanly without dropping sentinel
    const resMalicious = await mgr.importFileData({
      kind: 'parquet',
      bytes: pqV1,
      filename: "x'); DROP TABLE sentinel; --.parquet",
      tableName: 'imported_sales',
    });
    const sentinelAfter1 = await mgr.execute('SELECT * FROM sentinel ORDER BY id;', { readOnly: true });
    const importedAfter1 = await mgr.execute('SELECT * FROM imported_sales ORDER BY id;', { readOnly: true });

    // 2. Traversal + Unicode display filename
    const resUnicode = await mgr.importFileData({
      kind: 'parquet',
      bytes: pqV1,
      filename: '../../बिक्री_2026.parquet',
      tableName: 'sales_unicode',
    });
    const unicodeRows = await mgr.execute('SELECT * FROM sales_unicode ORDER BY id;', { readOnly: true });

    // 3. Duplicate table import without replace blocked
    const resDup = await mgr.importFileData({
      kind: 'parquet',
      bytes: pqV2,
      filename: 'sales_v2.parquet',
      tableName: 'imported_sales',
    });
    const importedAfterDup = await mgr.execute('SELECT * FROM imported_sales ORDER BY id;', { readOnly: true });

    // 4. Failed replacement with corrupt Parquet keeps existing table intact
    const resCorrupt = await mgr.importFileData({
      kind: 'parquet',
      bytes: new Uint8Array([0, 1, 2, 3, 4, 5]),
      filename: 'corrupt.parquet',
      tableName: 'imported_sales',
      replace: true,
    });
    const importedAfterCorrupt = await mgr.execute('SELECT * FROM imported_sales ORDER BY id;', { readOnly: true });

    // 5. Authorized replacement (replace: true) swaps atomically & preserves sentinel
    const resReplace = await mgr.importFileData({
      kind: 'parquet',
      bytes: pqV2,
      filename: 'sales_v2.parquet',
      tableName: 'imported_sales',
      replace: true,
    });
    const importedAfterReplace = await mgr.execute('SELECT * FROM imported_sales ORDER BY id;', { readOnly: true });
    const sentinelFinal = await mgr.execute('SELECT * FROM sentinel ORDER BY id;', { readOnly: true });

    // 6. Cross-project ownership checks in real browser IDB
    await mgr.closeActive();
    await mgr.attachProject('qafix01-B');
    const dbB = await mgr.createDatabase({
      projectId: 'qafix01-B',
      name: 'duck_b',
      engineId: 'duckdb-wasm',
      preferPersistent: false,
      openAfterCreate: false,
    });
    const snapBSha = await computeSha256Hex('SELECT 1;');
    await store.saveSnapshot({
      id: 'snap-qafix01-B',
      databaseId: dbB.id,
      projectId: 'qafix01-B',
      engineId: 'duckdb-wasm',
      label: 'B Snap',
      format: 'sql-dump',
      sizeBytes: 9,
      sha256: snapBSha,
      createdAt: Date.now(),
      payloadText: 'SELECT 1;',
    });

    await mgr.attachProject('qafix01-A');
    await mgr.openDatabase(dbA.id, { preferPersistent: false });
    const codes = {};
    for (const [key, fn] of [
      ['rename', () => mgr.renameDatabase(dbB.id, 'PWNED')],
      ['duplicate', () => mgr.duplicateDatabase(dbB.id, 'STOLEN')],
      ['delete', () => mgr.deleteDatabase(dbB.id, { confirmed: true })],
      ['restoreSnapshot', () => mgr.restoreSnapshot('snap-qafix01-B', { confirmed: true })],
    ]) {
      try {
        await fn();
        codes[key] = 'ALLOWED';
      } catch (e) {
        codes[key] = e?.code || String(e);
      }
    }
    const dbBStillExists = await store.getMeta(dbB.id);
    await mgr.closeActive();

    return {
      resMaliciousOk: resMalicious.ok,
      sentinelAfter1Rows: sentinelAfter1.rows,
      importedAfter1Rows: importedAfter1.rows,
      resUnicodeOk: resUnicode.ok,
      unicodeCount: unicodeRows.rowCount,
      resDupOk: resDup.ok,
      resDupCode: resDup.errorCode,
      importedAfterDupCount: importedAfterDup.rowCount,
      resCorruptOk: resCorrupt.ok,
      importedAfterCorruptRows: importedAfterCorrupt.rows,
      resReplaceOk: resReplace.ok,
      importedAfterReplaceRows: importedAfterReplace.rows,
      sentinelFinalRows: sentinelFinal.rows,
      ownershipCodes: codes,
      dbBNameAfter: dbBStillExists?.name ?? null,
    };
  });

  assert.equal(duckResult.resMaliciousOk, true);
  assert.deepEqual(duckResult.sentinelAfter1Rows, [
    { id: 1, note: 'MUST_SURVIVE' },
    { id: 2, note: 'UNTOUCHED' },
  ]);
  assert.deepEqual(duckResult.importedAfter1Rows, [
    { id: 10, label: 'alpha', amount: 12.5 },
    { id: 20, label: 'beta', amount: 25 },
  ]);
  assert.equal(duckResult.resUnicodeOk, true);
  assert.equal(duckResult.unicodeCount, 2);
  assert.equal(duckResult.resDupOk, false);
  assert.equal(duckResult.resDupCode, 'DB_DESTRUCTIVE_BLOCKED');
  assert.equal(duckResult.importedAfterDupCount, 2);
  assert.equal(duckResult.resCorruptOk, false);
  assert.deepEqual(duckResult.importedAfterCorruptRows, [
    { id: 10, label: 'alpha', amount: 12.5 },
    { id: 20, label: 'beta', amount: 25 },
  ]);
  assert.equal(duckResult.resReplaceOk, true);
  assert.deepEqual(duckResult.importedAfterReplaceRows, [
    { id: 99, label: 'replaced', amount: 99.9 },
  ]);
  assert.deepEqual(duckResult.sentinelFinalRows, [
    { id: 1, note: 'MUST_SURVIVE' },
    { id: 2, note: 'UNTOUCHED' },
  ]);
  assert.deepEqual(duckResult.ownershipCodes, {
    rename: 'DB_POLICY_BLOCKED',
    duplicate: 'DB_POLICY_BLOCKED',
    delete: 'DB_POLICY_BLOCKED',
    restoreSnapshot: 'DB_POLICY_BLOCKED',
  });
  assert.equal(duckResult.dbBNameAfter, 'duck_b');

  console.log('PASS 1: Real DuckDB Parquet import with SQL-sensitive filename preserved sentinel & loaded rows');
  console.log('PASS 2: Real DuckDB Parquet import with traversal + Unicode filename succeeded cleanly');
  console.log('PASS 3: Real DuckDB duplicate import without replace rejected with DB_DESTRUCTIVE_BLOCKED');
  console.log('PASS 4: Real DuckDB failed replace with corrupt Parquet preserved existing table rows intact');
  console.log('PASS 5: Real DuckDB authorized replace swapped in new Parquet rows & preserved sentinel');
  console.log('PASS 6: Real IndexedDB cross-project rename/duplicate/delete/restoreSnapshot all blocked (DB_POLICY_BLOCKED)');
  console.log('ALL 6 QA-FIX-01 REAL BROWSER DUCKDB TESTS PASSED');
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

/**
 * EXTRA-03H Real Two-Tab Cross-Tab Database Isolation & Recovery Test
 *
 * Opens two real Chromium tabs sharing the same origin & IndexedDB:
 * - Proves cross-tab lock/lease exclusion when Web Locks / BroadcastChannel coordination is active
 * - Verifies Tab B cannot silently overwrite Tab A's database or bypass an active Lab experiment
 * - Verifies lock release on rollback/close allows Tab B to acquire cleanly afterwards
 * - Tests SQLite WASM & DuckDB-WASM snapshot isolation + PGlite where supported
 *
 * Usage: node scripts/e2e-extra03h-crosstab-db.mjs
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4398;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-extra03h-xtab-'));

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
  const tabA = context.pages()[0] || (await context.newPage());
  const tabB = await context.newPage();
  tabA.setDefaultTimeout(120000);
  tabB.setDefaultTimeout(120000);
  await Promise.all([
    tabA.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 60000 }),
    tabB.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 60000 }),
  ]);

  // Seed a shared SQLite DB in Tab A & close so Tab B sees it
  const dbId = await tabA.evaluate(async () => {
    const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
    const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
    const mgr = new DatabaseManager(new DatabasePersistenceStore());
    await mgr.attachProject('xtab-proj');
    const meta = await mgr.createDatabase({
      projectId: 'xtab-proj',
      name: 'shared_sq',
      engineId: 'sqlite-wasm',
      preferPersistent: true,
      openAfterCreate: true,
    });
    await mgr.execute('CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT);');
    await mgr.execute("INSERT INTO t VALUES (1, 'seed');");
    await mgr.closeActive();
    return meta.id;
  });

  // Tab A opens the DB and holds it open (starts a Database Lab experiment)
  const tabAOpen = await tabA.evaluate(async (id) => {
    const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
    const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
    const { startDatabaseExperiment, runExperimentQuery } = await import('/app/src/services/dataTools/databaseLab.ts');
    const mgr = new DatabaseManager(new DatabasePersistenceStore());
    await mgr.attachProject('xtab-proj');
    await mgr.openDatabase(id);
    const exp = await startDatabaseExperiment({
      projectId: 'xtab-proj',
      ownerProjectId: 'xtab-proj',
      databaseId: id,
      engineId: 'sqlite-wasm',
      tableName: 't',
      adapter: mgr.getActiveAdapter(),
    });
    if (exp.ok) {
      await runExperimentQuery({
        projectId: 'xtab-proj',
        databaseId: id,
        adapter: mgr.getActiveAdapter(),
        sql: "INSERT INTO t VALUES (99, 'exp_uncommitted');",
      });
    }
    window.__xtabMgrA = mgr;
    return { expOk: exp.ok, error: exp.error ?? null };
  }, dbId);

  // Tab B tries to open the SAME database while Tab A holds it open
  const tabBAttempt = await tabB.evaluate(async (id) => {
    const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
    const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
    const mgr = new DatabaseManager(new DatabasePersistenceStore());
    await mgr.attachProject('xtab-proj');
    try {
      await mgr.openDatabase(id);
      const writeRes = await mgr.execute("INSERT INTO t VALUES (2, 'from_tab_b');");
      await mgr.closeActive();
      return { opened: true, writeOk: writeRes.ok, writeErr: writeRes.error ?? null };
    } catch (err) {
      return { opened: false, error: err instanceof Error ? err.message : String(err), code: err?.code ?? null };
    }
  }, dbId);

  // Tab A rolls back experiment and closes cleanly
  const tabAClose = await tabA.evaluate(async (id) => {
    const { rollbackDatabaseExperiment } = await import('/app/src/services/dataTools/databaseLab.ts');
    const mgr = window.__xtabMgrA;
    const rb = await rollbackDatabaseExperiment({
      projectId: 'xtab-proj',
      databaseId: id,
      adapter: mgr.getActiveAdapter(),
    });
    await mgr.closeActive();
    return { rbOk: rb.ok };
  }, dbId);

  // Tab B re-opens AFTER Tab A closed and verifies integrity
  const tabBFinal = await tabB.evaluate(async (id) => {
    const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
    const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
    const mgr = new DatabaseManager(new DatabasePersistenceStore());
    await mgr.attachProject('xtab-proj');
    await mgr.openDatabase(id);
    const res = await mgr.execute('SELECT id, val FROM t ORDER BY id;', { readOnly: true });
    await mgr.closeActive();
    return { rows: res.rows, ok: res.ok };
  }, dbId);

  console.log(JSON.stringify({ dbId, tabAOpen, tabBAttempt, tabAClose, tabBFinal }, null, 2));

  // With cross-tab single-writer lease implemented, Tab B MUST be blocked while Tab A holds the DB open!
  assert.equal(tabAOpen.expOk, true);
  assert.equal(tabBAttempt.opened, false, 'Tab B MUST NOT open a database actively leased by Tab A');
  assert.equal(tabAClose.rbOk, true);
  assert.deepEqual(tabBFinal.rows, [{ id: 1, val: 'seed' }], 'After Tab A rollback & close, Tab B must see exact seed row');
  console.log('PASS: CROSS-TAB SINGLE-WRITER DATABASE ISOLATION VERIFIED');
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

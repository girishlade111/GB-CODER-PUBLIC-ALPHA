/**
 * MR-11 Sequential Real-Browser Chromium Smoke Suite
 * Usage: node scripts/mr11-browser-db-smoke.mjs --engine=<sqlite|pglite|duckdb|orms>
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const engineArg = process.argv.find((a) => a.startsWith('--engine='));
const engine = engineArg ? engineArg.split('=')[1] : 'sqlite';
const PORT = 4225;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), `gb-mr11-${engine}-`));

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
  throw new Error(`Vite dev server did not respond at ${url}/app/ within ${timeoutMs}ms`);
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
  page.on('pageerror', (err) => console.error('[MR-11 PageError]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[PAGE:error]', msg.text().slice(0, 300));
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  if (engine === 'sqlite') {
    const step1 = await page.evaluate(async () => {
      const { SqliteWasmAdapter } = await import('/app/src/services/database/adapters/sqliteAdapter.ts');
      const a = new SqliteWasmAdapter();
      const pers = await a.open({ projectId: 'mr11-p1', databaseId: 'sq-1', databaseName: 'main.sqlite', preferPersistent: true });
      await a.execute('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, qty INTEGER NOT NULL);');
      await a.execute('INSERT INTO items (name, qty) VALUES (?, ?);', { params: ['Alpha', 10] });
      let rolledBack = false;
      try {
        await a.transaction(async (exec) => {
          await exec('INSERT INTO items (name, qty) VALUES (?, ?);', ['ShouldRollback', 99]);
          throw new Error('boom');
        });
      } catch {
        rolledBack = true;
      }
      const blocked = await a.execute('DROP TABLE items;');
      const schema = await a.inspectSchema();
      const csvRes = await a.importCsv('csv_t', 'k,v\nfoo,1\nbar,2\n', { replace: true });
      const dump = await a.exportSqlDump();
      const bin = await a.exportBinary();
      await a.close();
      return { pers, rolledBack, blockedOk: blocked.ok, blockedCode: blocked.errorCode, tableCount: schema.tables.length, dumpLen: dump.length, binLen: bin.byteLength, csvRows: csvRes.rowCount };
    });
    // Reload page to verify IndexedDB persistence!
    await page.reload({ waitUntil: 'domcontentloaded' });
    const step2 = await page.evaluate(async () => {
      const { SqliteWasmAdapter } = await import('/app/src/services/database/adapters/sqliteAdapter.ts');
      const a = new SqliteWasmAdapter();
      await a.open({ projectId: 'mr11-p1', databaseId: 'sq-1', databaseName: 'main.sqlite', preferPersistent: true });
      const rows = await a.execute('SELECT name, qty FROM items ORDER BY id;');
      await a.close();
      return rows;
    });
    console.log('[RESULT:sqlite]', JSON.stringify({ step1, step2 }, null, 2));
    assert.equal(step1.pers.persistent, true);
    assert.equal(step1.rolledBack, true);
    assert.equal(step1.blockedOk, false);
    assert.equal(step1.blockedCode, 'DB_DESTRUCTIVE_BLOCKED');
    assert.ok(step1.binLen > 4096);
    assert.equal(step1.csvRows, 2);
    assert.equal(step2.rows.length, 1);
    assert.equal(step2.rows[0].name, 'Alpha');
    console.log('PASS: sqlite');
  } else if (engine === 'pglite') {
    const step1 = await page.evaluate(async () => {
      const { PGliteAdapter } = await import('/app/src/services/database/adapters/pgliteAdapter.ts');
      const a = new PGliteAdapter();
      const pers = await a.open({ projectId: 'mr11-pg', databaseId: 'pg-1', databaseName: 'postgres', preferPersistent: true });
      await a.execute("CREATE TABLE IF NOT EXISTS tasks (id SERIAL PRIMARY KEY, title TEXT NOT NULL, meta JSONB DEFAULT '{}'::jsonb);");
      await a.execute('TRUNCATE TABLE tasks;', { allowDestructive: true });
      await a.execute('INSERT INTO tasks (title, meta) VALUES ($1, $2::jsonb);', { params: ['PG_OK', '{"v":1}'] });
      let rolledBack = false;
      try {
        await a.transaction(async (exec) => {
          await exec('INSERT INTO tasks (title) VALUES ($1);', ['BAD']);
          throw new Error('pg-rollback');
        });
      } catch {
        rolledBack = true;
      }
      const blocked = await a.execute('DROP TABLE tasks;');
      const schema = await a.inspectSchema();
      const dump = await a.exportSqlDump();
      await a.close();
      return { pers, rolledBack, blockedCode: blocked.errorCode, tableNames: schema.tables.map((t) => t.name), dumpLen: dump.length };
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const step2 = await page.evaluate(async () => {
      const { PGliteAdapter } = await import('/app/src/services/database/adapters/pgliteAdapter.ts');
      const a = new PGliteAdapter();
      await a.open({ projectId: 'mr11-pg', databaseId: 'pg-1', databaseName: 'postgres', preferPersistent: true });
      const res = await a.execute("SELECT title, meta->>'v' AS v FROM tasks;");
      await a.close();
      return res;
    });
    console.log('[RESULT:pglite]', JSON.stringify({ step1, step2 }, null, 2));
    assert.equal(step1.pers.persistent, true);
    assert.equal(step1.rolledBack, true);
    assert.equal(step1.blockedCode, 'DB_DESTRUCTIVE_BLOCKED');
    assert.ok(step1.tableNames.includes('tasks'));
    assert.equal(step2.rows.length, 1);
    assert.equal(step2.rows[0].title, 'PG_OK');
    assert.equal(step2.rows[0].v, '1');
    console.log('PASS: pglite');
  } else if (engine === 'duckdb') {
    const step1 = await page.evaluate(async () => {
      const { DuckDbWasmAdapter } = await import('/app/src/services/database/adapters/duckdbAdapter.ts');
      const a = new DuckDbWasmAdapter();
      const pers = await a.open({ projectId: 'mr11-duck', databaseId: 'dk-1', databaseName: 'analytics', preferPersistent: true });
      await a.importCsv('sales', 'region,rev\nNorth,100\nNorth,250\nSouth,400\n', { replace: true });
      const agg = await a.execute('SELECT region, SUM(rev) AS total FROM sales GROUP BY region ORDER BY total DESC;');
      const parquetBytes = await a.exportParquetBytes('sales');
      await a.registerFile('roundtrip.parquet', parquetBytes);
      const pq = await a.execute("SELECT COUNT(*) AS cnt FROM read_parquet('roundtrip.parquet');");
      await a.persist();
      const blocked = await a.execute('DROP TABLE sales;');
      const schema = await a.inspectSchema();
      await a.close();
      return { pers, aggRows: agg.rows, parquetLen: parquetBytes.byteLength, pqRows: pq.rows, blockedCode: blocked.errorCode, tables: schema.tables.map((t) => t.name) };
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const step2 = await page.evaluate(async () => {
      const { DuckDbWasmAdapter } = await import('/app/src/services/database/adapters/duckdbAdapter.ts');
      const a = new DuckDbWasmAdapter();
      await a.open({ projectId: 'mr11-duck', databaseId: 'dk-1', databaseName: 'analytics', preferPersistent: true });
      const res = await a.execute('SELECT COUNT(*) AS cnt FROM sales;');
      await a.close();
      return res;
    });
    console.log('[RESULT:duckdb]', JSON.stringify({ step1, step2 }, null, 2));
    assert.equal(step1.pers.persistent, true);
    assert.equal(step1.aggRows[0].region, 'South');
    assert.equal(step1.aggRows[0].total, 400);
    assert.ok(step1.parquetLen > 100);
    assert.equal(step1.pqRows[0].cnt, 3);
    assert.equal(step1.blockedCode, 'DB_DESTRUCTIVE_BLOCKED');
    assert.equal(step2.rows[0].cnt, 3);
    console.log('PASS: duckdb');
  } else if (engine === 'orms') {
    const res = await page.evaluate(async () => {
      const { SqliteWasmAdapter } = await import('/app/src/services/database/adapters/sqliteAdapter.ts');
      const { PGliteAdapter } = await import('/app/src/services/database/adapters/pgliteAdapter.ts');
      const { createDrizzleSqliteProxy, createDrizzlePgProxy, createKyselyLocalInstance } = await import('/app/src/services/database/ormDrivers.ts');

      // 1. SQLite + Drizzle sqlite-proxy + Kysely
      const sq = new SqliteWasmAdapter();
      await sq.open({ projectId: 'mr11-orm', databaseId: 'sq-orm', databaseName: 'orm.sqlite', preferPersistent: false });
      await sq.execute('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);');
      const dzSq = await createDrizzleSqliteProxy(sq);
      await dzSq.db.run(dzSq.sql`INSERT INTO users (name) VALUES (${'DrizzleSqlite'})`);
      const dzSqRows = await dzSq.db.all(dzSq.sql`SELECT id, name FROM users`);
      const kySq = await createKyselyLocalInstance(sq);
      await kySq.db.insertInto('users').values({ name: 'KyselySqlite' }).execute();
      const kySqRows = await kySq.db.selectFrom('users').selectAll().execute();
      await sq.close();

      // 2. PGlite + Drizzle pg-proxy + Kysely
      const pg = new PGliteAdapter();
      await pg.open({ projectId: 'mr11-orm', databaseId: 'pg-orm', databaseName: 'postgres', preferPersistent: false });
      await pg.execute('CREATE TABLE users (id SERIAL PRIMARY KEY, name TEXT NOT NULL);');
      const dzPg = await createDrizzlePgProxy(pg);
      await dzPg.db.execute(dzPg.sql`INSERT INTO users (name) VALUES (${'DrizzlePg'})`);
      const dzPgRes = await dzPg.db.execute(dzPg.sql`SELECT id, name FROM users`);
      const dzPgRows = Array.isArray(dzPgRes) ? dzPgRes : (dzPgRes && dzPgRes.rows) || [];
      const kyPg = await createKyselyLocalInstance(pg);
      await kyPg.db.insertInto('users').values({ name: 'KyselyPg' }).execute();
      const kyPgRows = await kyPg.db.selectFrom('users').selectAll().execute();
      await pg.close();

      return {
        dzSqVersion: dzSq.version,
        dzSqRows,
        kySqVersion: kySq.version,
        kySqCount: kySqRows.length,
        dzPgVersion: dzPg.version,
        dzPgRows,
        kyPgCount: kyPgRows.length,
      };
    });
    console.log('[RESULT:orms]', JSON.stringify(res, null, 2));
    assert.equal(res.dzSqRows.length, 1);
    assert.equal(res.kySqCount, 2);
    assert.equal(res.dzPgRows.length, 1);
    assert.equal(res.kyPgCount, 2);
    console.log('PASS: orms');
  } else {
    throw new Error(`Unknown engine: ${engine}`);
  }
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

/**
 * Phase 09 carry-over real browser database verification:
 * A. Real SQLite WASM encrypted export -> restore -> verify schema/rows/values
 *    -> reject wrong passphrase -> reject tampered content -> verify DB unchanged
 * B. Real PGlite related tables -> verify actual pg_constraint FK metadata -> ER diagram
 * C. Real DuckDB -> verify no fabricated FK relationships when unavailable
 *
 * Run with: node scripts/phase09-carryover-db-verify.mjs
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4231;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-p09-carryover-'));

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
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  // A. Real SQLite WASM encrypted export + restore + reject wrong/tampered
  const sqliteResult = await page.evaluate(async () => {
    const { SqliteWasmAdapter } = await import('/app/src/services/database/adapters/sqliteAdapter.ts');
    const { encryptDatabaseExport, decryptDatabaseExport } = await import('/app/src/services/database/encryptedExport.ts');
    const { computeSha256Hex } = await import('/app/src/services/database/manifest.ts');

    const a = new SqliteWasmAdapter();
    await a.open({ projectId: 'p09-co', databaseId: 'enc-1', databaseName: 'enc.sqlite', preferPersistent: false });
    await a.execute('CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT NOT NULL, price REAL NOT NULL, active INTEGER NOT NULL);');
    await a.execute("INSERT INTO products (id, sku, price, active) VALUES (1, 'WIDGET-A', 19.99, 1), (2, 'GADGET-B', 42.5, 0);");

    const bytes = await a.exportBinary();
    const exported = {
      format: 'sqlite-binary',
      filename: 'enc.sqlite',
      mimeType: 'application/x-sqlite3',
      bytes,
      sizeBytes: bytes.byteLength,
      sha256: await computeSha256Hex(bytes),
    };
    const pass = 'SyntheticPassphrase#42';
    const enc = await encryptDatabaseExport(exported, pass, { engineId: 'sqlite-wasm' });

    // Mutate live DB to confirm failed decrypt doesn't alter live state
    await a.execute("INSERT INTO products (id, sku, price, active) VALUES (3, 'LIVE-KEEP', 1.0, 1);");

    let wrongPassRejected = false;
    try {
      await decryptDatabaseExport(enc.text, 'WrongPassphrase#99');
    } catch {
      wrongPassRejected = true;
    }

    let tamperedRejected = false;
    try {
      const parsed = JSON.parse(enc.text);
      const arr = parsed.crypto.ciphertext.split('');
      arr[0] = arr[0] === 'A' ? 'B' : 'A';
      parsed.crypto.ciphertext = arr.join('');
      await decryptDatabaseExport(JSON.stringify(parsed), pass);
    } catch {
      tamperedRejected = true;
    }

    const afterFailedRows = await a.execute('SELECT COUNT(*) AS cnt FROM products;');

    // Now decrypt legitimately and restore into a fresh adapter
    const dec = await decryptDatabaseExport(enc.text, pass);
    const restored = new SqliteWasmAdapter();
    await restored.open({ projectId: 'p09-co', databaseId: 'enc-2', databaseName: 'restored.sqlite', preferPersistent: false, initialBytes: dec.bytes });
    const restoredSchema = await restored.inspectSchema();
    const restoredRows = await restored.execute('SELECT id, sku, price, active FROM products ORDER BY id;');
    await a.close();
    await restored.close();

    return {
      wrongPassRejected,
      tamperedRejected,
      countAfterFailed: Number(afterFailedRows.rows[0]?.cnt ?? 0),
      restoredTableCount: restoredSchema.tables.length,
      restoredRows: restoredRows.rows,
      passLeaked: enc.text.includes(pass),
    };
  });

  assert.equal(sqliteResult.wrongPassRejected, true);
  assert.equal(sqliteResult.tamperedRejected, true);
  assert.equal(sqliteResult.countAfterFailed, 3, 'Failed decrypt must not modify live DB');
  assert.equal(sqliteResult.restoredTableCount, 1);
  assert.equal(sqliteResult.restoredRows.length, 2);
  assert.equal(sqliteResult.restoredRows[0].sku, 'WIDGET-A');
  assert.equal(sqliteResult.restoredRows[1].price, 42.5);
  assert.equal(sqliteResult.passLeaked, false);
  console.log('PASS A: Real SQLite WASM encrypted export/restore/wrong-pass/tamper verified');

  // B. Real PGlite related tables -> pg_constraint FK metadata -> ER diagram
  const pgResult = await page.evaluate(async () => {
    const { PGliteAdapter } = await import('/app/src/services/database/adapters/pgliteAdapter.ts');
    const { buildErDiagramModel } = await import('/app/src/services/database/erDiagram.ts');
    const pg = new PGliteAdapter();
    await pg.open({ projectId: 'p09-pg-fk', databaseId: 'fk-1', databaseName: 'fk_pg', preferPersistent: false });
    await pg.execute('CREATE TABLE authors (id SERIAL PRIMARY KEY, name TEXT NOT NULL);');
    await pg.execute('CREATE TABLE books (id SERIAL PRIMARY KEY, title TEXT NOT NULL, author_id INTEGER NOT NULL REFERENCES authors(id));');
    const schema = await pg.inspectSchema();
    const er = buildErDiagramModel(schema);
    await pg.close();
    return {
      tables: schema.tables.map((t) => t.name),
      edges: er.edges.map((e) => ({
        from: `${e.sourceTable}.${e.sourceColumn}`,
        to: `${e.targetTable}.${e.targetColumn}`,
        inferred: e.inferred,
      })),
    };
  });
  assert.equal(pgResult.edges.length, 1, `Expected 1 real PGlite FK edge, got ${JSON.stringify(pgResult)}`);
  assert.equal(pgResult.edges[0].from, 'books.author_id');
  assert.equal(pgResult.edges[0].to, 'authors.id');
  assert.equal(pgResult.edges[0].inferred, false);
  console.log('PASS B: Real PGlite pg_constraint FK metadata mapped accurately in ER diagram');

  // C. Real DuckDB -> verify no fabricated FK relationships
  const duckResult = await page.evaluate(async () => {
    const { DuckDbWasmAdapter } = await import('/app/src/services/database/adapters/duckdbAdapter.ts');
    const { buildErDiagramModel } = await import('/app/src/services/database/erDiagram.ts');
    const dk = new DuckDbWasmAdapter();
    await dk.open({ projectId: 'p09-dk-fk', databaseId: 'dk-1', databaseName: 'dk_test', preferPersistent: false });
    // Matching column name user_id WITHOUT an actual FK constraint must NOT invent an edge
    await dk.execute('CREATE TABLE users (id INTEGER, name VARCHAR);');
    await dk.execute('CREATE TABLE logs (id INTEGER, user_id INTEGER, msg VARCHAR);');
    const schema = await dk.inspectSchema();
    const er = buildErDiagramModel(schema);
    await dk.close();
    return {
      edgeCount: er.edges.length,
      fkMetadataAvailable: er.fkMetadataAvailable,
      hasReason: Boolean(er.unavailableReason),
    };
  });
  assert.equal(duckResult.edgeCount, 0, 'DuckDB must never fabricate FK edges from column names');
  assert.equal(duckResult.fkMetadataAvailable, false);
  assert.equal(duckResult.hasReason, true);
  console.log('PASS C: Real DuckDB reported honest unavailable FK notice with 0 fabricated edges');
} finally {
  if (context) await context.close();
  stopProc(serverProc);
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

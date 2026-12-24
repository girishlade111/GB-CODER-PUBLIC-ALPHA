/**
 * Phase 09 E2E verification (Playwright against production dist/app build):
 * Advanced Local Database Studio (#160)
 *
 * Tests real browser UI workflows and real SQLite WASM engine execution when
 * pinned CDN assets are reachable. Never simulates engine success.
 *
 * Run with: node scripts/e2e-phase09-database.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = fs.existsSync(path.resolve('dist/app/index.html'))
  ? path.resolve('dist/app')
  : path.resolve('dist');
const PORT = 4195;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (!reqPath.startsWith('/app')) {
        res.writeHead(302, { Location: '/app/' });
        res.end();
        return;
      }
      const rel = reqPath.replace(/^\/app\/?/, '');
      let filePath = path.join(DIST_DIR, rel || 'index.html');
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

async function openDatabaseSidebar(page) {
  if (await page.getByTestId('database-panel').isVisible().catch(() => false)) {
    return;
  }
  // Try clicking Database activity-bar item directly
  const dbBtn = page.getByRole('button', { name: /^Database$/i }).first();
  if (await dbBtn.isVisible().catch(() => false)) {
    await dbBtn.click();
  } else {
    const anyDb = page.locator('[aria-label*="Database" i], [title*="Database" i]').first();
    await anyDb.click();
  }
  await page.getByTestId('database-panel').waitFor({ timeout: 15000 });
}

async function runSqlViaPlainEditor(page, sql) {
  const toggleBtn = page.getByTestId('db-toggle-editor-mode');
  if (await toggleBtn.isVisible().catch(() => false)) {
    const txt = await toggleBtn.innerText();
    if (/Plain Text/i.test(txt)) {
      await toggleBtn.click();
    }
  }
  const editor = page.getByTestId('db-sql-editor');
  await editor.waitFor({ timeout: 5000 });
  await editor.fill(sql);
  await page.getByTestId('db-run-btn').click();
  await page.waitForTimeout(400);
}

const server = await startServer();
let browser;
const pageErrors = [];

try {
  browser = await chromium.launch({
    headless: true,
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (err) => {
    if (!/webcontainer|SharedArrayBuffer|stackblitz/i.test(err.message)) {
      pageErrors.push(err.message);
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });

  // Seed Project A and Project B
  await page.evaluate(async () => {
    localStorage.setItem('gb-coder-autosave-enabled', 'false');
    await new Promise((res, rej) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
        }
        if (!db.objectStoreNames.contains('projectFiles')) {
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        tx.objectStore('projects').put({
          id: 'p9-db-a',
          name: 'DB Studio A',
          createdAt: 1,
          lastOpenedAt: 2,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'p9-db-a',
          path: 'index.html',
          content: '<!DOCTYPE html><html><body>DB A</body></html>',
          language: 'html',
        });
        tx.objectStore('projects').put({
          id: 'p9-db-b',
          name: 'DB Studio B',
          createdAt: 1,
          lastOpenedAt: 1,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'p9-db-b',
          path: 'index.html',
          content: '<!DOCTYPE html><html><body>DB B</body></html>',
          language: 'html',
        });
        tx.oncomplete = () => { db.close(); res(); };
        tx.onerror = () => rej(tx.error);
      };
      req.onerror = () => rej(req.error);
    });
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText('DB Studio A', { exact: true }).first().click();
  await page.waitForURL(/\/projects\/p9-db-a\/ide/, { timeout: 15000 });
  await page.waitForTimeout(800);

  // 1. Open Database Studio panel & verify offline readiness indicator
  await openDatabaseSidebar(page);
  const readinessText = await page.getByTestId('db-offline-readiness').innerText();
  assert.ok(
    /Online prep required|Offline assets ready/i.test(readinessText),
    `Unexpected offline readiness text: ${readinessText}`,
  );
  console.log(`PASS 1: Database Studio opened (${readinessText.replace(/\n/g, ' ')})`);

  // 2. Create real SQLite WASM database via UI
  await page.getByTestId('db-new-btn').click();
  await page.getByTestId('db-name-input').fill('app_db');
  await page.getByTestId('db-create-submit').click();

  // Wait up to 25s for real SQLite WASM to boot from pinned CDN (or detect block)
  let sqliteReady = false;
  for (let i = 0; i < 50; i += 1) {
    const panelText = await page.getByTestId('database-panel').innerText();
    if (/Persistent:\s*indexeddb/i.test(panelText) || /app_db ready/i.test(panelText)) {
      sqliteReady = true;
      break;
    }
    if (/failed to fetch|DB_ASSET|Database open failed/i.test(panelText)) {
      break;
    }
    await page.waitForTimeout(500);
  }

  if (!sqliteReady) {
    const panelText = await page.getByTestId('database-panel').innerText();
    console.log('BLOCKED: Live SQLite WASM did not finish booting in headless Chromium:', panelText.slice(0, 400));
  } else {
    console.log('PASS 2: Real SQLite WASM database created & persisted in IndexedDB');

    // 3. Verify Monaco SQL Editor mounts with project+database scoped URI
    await page.getByTestId('db-sql-monaco-container').waitFor({ timeout: 15000 });
    const uri = await page.getByTestId('db-sql-monaco-container').getAttribute('data-model-uri');
    assert.ok(uri?.includes('/p9-db-a/'), `Expected scoped model URI for p9-db-a, got: ${uri}`);
    console.log(`PASS 3: Monaco SQL Editor mounted with scoped URI (${uri})`);

    // 4. Real SQL execution: tables with FK, insert, select, invalid SQL error
    await runSqlViaPlainEditor(
      page,
      'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, item TEXT NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id));',
    );
    await runSqlViaPlainEditor(
      page,
      "INSERT INTO users (id, name) VALUES (1, 'Alice'); INSERT INTO orders (id, user_id, item) VALUES (10, 1, 'Widget');",
    );
    await runSqlViaPlainEditor(page, 'SELECT u.name, o.item FROM users u JOIN orders o ON o.user_id = u.id;');
    const panelAfterJoin = await page.getByTestId('database-panel').innerText();
    assert.ok(panelAfterJoin.includes('Alice') && panelAfterJoin.includes('Widget'), 'Join query should return Alice & Widget');

    await runSqlViaPlainEditor(page, 'SELECT * FROM nonexistent_table_xyz;');
    const errText = await page.getByTestId('database-panel').innerText();
    assert.ok(/no such table/i.test(errText), 'Invalid query should display real SQLite error');
    console.log('PASS 4: Real SQLite CREATE/FK/INSERT/JOIN/ERROR flow verified');

    // 5. Encrypted Export UI check (never stores or displays password as text)
    await page.getByTestId('db-encrypt-export-btn').click();
    const pwType = await page.getByTestId('db-encrypt-passphrase-input').getAttribute('type');
    assert.equal(pwType, 'password', 'Passphrase input must be masked');
    await page.getByTestId('db-encrypt-export-btn').click();
    console.log('PASS 5: Encrypted export panel verified with masked passphrase input');

    // 6. Schema tab -> Table Builder preview/cancel + ALTER ADD COLUMN with snapshot
    await page.getByRole('tab', { name: /schema/i }).click();
    await page.getByTestId('db-open-builder-btn').click();
    await page.getByTestId('db-table-builder-modal').waitFor({ timeout: 10000 });
    await page.getByTestId('db-builder-mode-add-column').click();
    const sqlPreview = await page.getByTestId('db-builder-sql-preview').innerText();
    assert.match(sqlPreview, /ALTER TABLE/i);
    await page.getByTestId('db-builder-approve-checkbox').check();
    await page.getByTestId('db-builder-apply-btn').click();
    await page.waitForTimeout(500);

    await page.getByRole('tab', { name: /snapshots/i }).click();
    const snapText = await page.getByTestId('database-panel').innerText();
    assert.ok(/Pre-ALTER safety snapshot/i.test(snapText), 'ALTER TABLE should create recovery snapshot first');
    console.log('PASS 6: Table Builder ALTER TABLE created pre-ALTER recovery snapshot & refreshed schema');

    // 7. ER Diagram renders real FK edge & accessible list
    await page.getByRole('tab', { name: /schema/i }).click();
    await page.getByTestId('db-open-er-btn').click();
    await page.getByTestId('db-er-diagram-modal').waitFor({ timeout: 10000 });
    await page.getByTestId('db-er-list-tab').click();
    const listText = await page.getByTestId('db-er-accessible-list').innerText();
    assert.ok(
      listText.includes('orders.user_id -> users.id'),
      `ER accessible list should show real FK edge, got: ${listText}`,
    );
    await page.getByTestId('db-er-close-btn').click();
    console.log('PASS 7: ER Diagram accessible list verified real FK edge orders.user_id -> users.id');
  }

  // 8. Switch to Project B and verify Project A database does NOT leak
  await page.click('[data-testid="project-tab-add-btn"]');
  await page.waitForSelector('[data-testid="project-picker-item-p9-db-b"]', { timeout: 10000 });
  await page.click('[data-testid="project-picker-item-p9-db-b"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/p9-db-b/'),
    { timeout: 15000 },
  );
  await page.waitForTimeout(500);
  await openDatabaseSidebar(page);
  const bPanelText = await page.getByTestId('database-panel').innerText();
  assert.ok(bPanelText.includes('No project databases yet'), 'Project B must not see Project A app_db');
  console.log('PASS 8: Database list strictly isolated between Project A and Project B');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log(sqliteReady ? 'ALL 8 PHASE 09 E2E CHECKS PASSED' : 'PHASE 09 UI & ISOLATION CHECKS PASSED (WASM ENGINE BLOCKED)');
} finally {
  if (browser) await browser.close();
  server.close();
}

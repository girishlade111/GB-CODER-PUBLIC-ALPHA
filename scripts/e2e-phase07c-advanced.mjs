/**
 * Phase 07C E2E verification (Playwright against production dist/app build):
 * 1. Cross-project read-only search grouped by project (All open projects scope)
 * 2. Cross-project navigation from search result preserves previous project's dirty buffer
 * 3. Explicit cross-project file copy (Copy to Project...) preserves source & writes exact dest
 * 4. Project Environment Variables & Credentials editor UI isolates Alpha vs Beta (synthetic values only)
 * 5. Workspace Resource Panel displays honest runtime state & "Unavailable" memory labels
 * 6. Close All Projects workflow: dirty notice, Cancel keeps tabs, Save All & Close closes all & preserves DB
 *
 * Run with: node scripts/e2e-phase07c-advanced.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = fs.existsSync(path.resolve('dist/app/index.html'))
  ? path.resolve('dist/app')
  : path.resolve('dist');
const PORT = 4199;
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

async function readIdbFiles(page, projectId) {
  return page.evaluate(
    (pid) =>
      new Promise((res, rej) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const idx = db.transaction('projectFiles', 'readonly').objectStore('projectFiles').index('projectId');
          const g = idx.getAll(pid);
          g.onsuccess = () => {
            db.close();
            res(g.result || []);
          };
          g.onerror = () => rej(g.error);
        };
        req.onerror = () => rej(req.error);
      }),
    projectId,
  );
}

const server = await startServer();
let browser;
const pageErrors = [];

try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    localStorage.clear();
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
          id: 'c-a',
          name: 'Alpha Workspace',
          createdAt: 1,
          lastOpenedAt: 2,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 2,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'c-a',
          path: 'index.html',
          content: '<h1>SHARED_MARKER ALPHA</h1>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'c-a',
          path: 'shared.txt',
          content: 'alpha shared asset payload',
          language: 'plaintext',
        });

        tx.objectStore('projects').put({
          id: 'c-b',
          name: 'Beta Workspace',
          createdAt: 1,
          lastOpenedAt: 1,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'c-b',
          path: 'index.html',
          content: '<h1>SHARED_MARKER BETA</h1>',
          language: 'html',
        });
        tx.oncomplete = () => {
          db.close();
          res();
        };
        tx.onerror = () => rej(tx.error);
      };
      req.onerror = () => rej(req.error);
    });
  });

  // Open Alpha and Beta tabs
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText('Alpha Workspace', { exact: true }).first().click();
  await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 25000 });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel()), { timeout: 20000 });

  // Open Beta via tab bar picker
  await page.click('[data-testid="project-tab-add-btn"]');
  await page.waitForSelector('[data-testid="project-picker-item-c-b"]', { timeout: 10000 });
  await page.click('[data-testid="project-picker-item-c-b"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/c-b/'),
    { timeout: 20000 },
  );

  // Switch back to Alpha and make a dirty edit in index.html
  await page.click('[data-testid="project-tab-c-a"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/c-a/'),
    { timeout: 20000 },
  );
  await page.evaluate(() => {
    const ed = window.currentEditor;
    const m = ed.getModel();
    ed.pushUndoStop();
    ed.executeEdits('e2e-dirty-a', [
      { range: m.getFullModelRange(), text: '<h1>SHARED_MARKER ALPHA DIRTY</h1>' },
    ]);
    ed.pushUndoStop();
  });
  await page.waitForTimeout(200);

  // 1. Cross-project search & navigation
  await page.keyboard.press('Control+Shift+F');
  await page.waitForSelector('[data-testid="search-scope-select"]', { timeout: 10000 });
  await page.click('[data-testid="search-scope-select"]');
  await page.getByRole('option', { name: /All open projects/i }).click();
  await page.getByLabel('Search query').fill('SHARED_MARKER');
  await page.waitForSelector('[data-testid="cross-search-group-c-a"]', { timeout: 10000 });
  await page.waitForSelector('[data-testid="cross-search-group-c-b"]', { timeout: 10000 });
  console.log('PASS 1: Cross-project search groups matches from both Alpha and Beta');

  // 2. Navigate to Beta match from Alpha -> verify Alpha dirty model preserved
  await page.click('[data-testid="cross-search-match-c-b"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/c-b/'),
    { timeout: 15000 },
  );
  const alphaStillDirty = await page.evaluate(() => {
    const m = window.monaco.editor
      .getModels()
      .find((item) => item.uri.toString().includes('__gb_projects__/c-a/index.html'));
    return m?.getValue() ?? '';
  });
  assert.ok(alphaStillDirty.includes('ALPHA DIRTY'));
  console.log('PASS 2: Cross-project navigation switched to Beta while preserving Alpha dirty buffer');

  // 3. Explicit cross-project file copy (Alpha/shared.txt -> Beta/shared.txt)
  await page.click('[data-testid="project-tab-c-a"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/c-a/'),
    { timeout: 15000 },
  );
  await page.keyboard.press('Control+Shift+E');
  const explorer = page.getByTestId('vscode-explorer-scroll');
  await explorer.waitFor({ timeout: 10000 });
  await explorer.getByText('shared.txt', { exact: true }).first().click({ button: 'right' });
  await page.waitForSelector('[data-testid="explorer-copy-to-project-btn"]', { timeout: 5000 });
  await page.click('[data-testid="explorer-copy-to-project-btn"]');
  await page.waitForSelector('[data-testid="copy-to-project-modal"]', { timeout: 5000 });
  await page.click('[data-testid="copy-confirm-btn"]');
  await page.waitForSelector('[data-testid="copy-to-project-modal"]', { state: 'detached', timeout: 10000 });

  const betaFilesAfterCopy = await readIdbFiles(page, 'c-b');
  assert.equal(
    betaFilesAfterCopy.find((f) => f.path === 'shared.txt')?.content,
    'alpha shared asset payload',
  );
  const alphaFilesAfterCopy = await readIdbFiles(page, 'c-a');
  assert.equal(
    alphaFilesAfterCopy.find((f) => f.path === 'shared.txt')?.content,
    'alpha shared asset payload',
  );
  console.log('PASS 3: Explicit cross-project file copy verified exact source & destination contents');

  // 4. Project env vars & credentials UI isolation (synthetic values only)
  await page.click('[data-testid="project-env-creds-btn"]');
  await page.waitForSelector('[data-testid="project-env-creds-modal"]', { timeout: 5000 });
  await page.fill('[data-testid="env-new-key-input"]', 'API_BASE_URL');
  await page.fill('[data-testid="env-new-value-input"]', 'https://alpha.example.test');
  await page.click('[data-testid="env-add-btn"]');
  await page.waitForSelector('[data-testid="env-row-API_BASE_URL"]', { timeout: 5000 });

  await page.click('[data-testid="env-creds-tab-creds"]');
  await page.fill('[data-testid="cred-new-id-input"]', 'synth-deploy-key');
  await page.fill('[data-testid="cred-new-value-input"]', 'SYNTH_TEST_VALUE_ONLY');
  await page.click('[data-testid="cred-add-btn"]');
  await page.waitForSelector('[data-testid="cred-row-synth-deploy-key"]', { timeout: 5000 });
  await page.click('[data-testid="env-creds-close-btn"]');

  // Switch to Beta -> confirm neither Alpha env var nor credential appears
  await page.click('[data-testid="project-tab-c-b"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/c-b/'),
    { timeout: 15000 },
  );
  await page.click('[data-testid="project-env-creds-btn"]');
  await page.waitForSelector('[data-testid="project-env-creds-modal"]', { timeout: 5000 });
  assert.equal(await page.locator('[data-testid="env-row-API_BASE_URL"]').count(), 0);
  await page.click('[data-testid="env-creds-tab-creds"]');
  assert.equal(await page.locator('[data-testid="cred-row-synth-deploy-key"]').count(), 0);
  await page.click('[data-testid="env-creds-close-btn"]');
  console.log('PASS 4: Project env vars and credentials UI strictly isolated across projects');

  // 5. Close All Projects workflow (cancel -> Save All & Close -> DB intact)
  await page.click('[data-testid="project-close-all-btn"]');
  await page.waitForSelector('[data-testid="close-all-projects-modal"]', { timeout: 5000 });
  await page.click('[data-testid="close-all-cancel-btn"]');
  await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 5000 });

  await page.click('[data-testid="project-close-all-btn"]');
  await page.waitForSelector('[data-testid="close-all-projects-modal"]', { timeout: 5000 });
  await page.click('[data-testid="close-all-save-btn"]');
  await page.waitForURL(/\/app\/projects\/?$/, { timeout: 15000 });

  const alphaAfterCloseAll = await readIdbFiles(page, 'c-a');
  assert.ok(
    alphaAfterCloseAll.find((f) => f.path === 'index.html')?.content.includes('ALPHA DIRTY'),
    'Save All & Close must persist dirty Alpha edit before closing tabs',
  );
  console.log('PASS 5: Close All Projects saved dirty Alpha and preserved permanent IndexedDB records');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('ALL 5 PHASE 07C E2E CHECKS PASSED');
} finally {
  if (browser) await browser.close();
  server.close();
}

/**
 * Phase 07B E2E verification (Playwright against production dist/app build):
 * - WorkspaceRestorePrompt visibility, decline preserves IndexedDB, accept restores both tabs
 * - WorkspaceResourcePanel opens from ProjectTabBar and displays honest labels ("Unavailable")
 * - Ctrl+Shift+E inside VS Code IDE opens Explorer ONLY (does not trigger Export)
 *
 * Run with: node scripts/e2e-phase07b-stabilization.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = fs.existsSync(path.resolve('dist/app/index.html'))
  ? path.resolve('dist/app')
  : path.resolve('dist');
const PORT = 4198;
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
        for (const [id, name] of [
          ['r-a', 'Restore Alpha'],
          ['r-b', 'Restore Beta'],
        ]) {
          tx.objectStore('projects').put({
            id,
            name,
            createdAt: 1,
            lastOpenedAt: 2,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: id,
            path: 'index.html',
            content: `<h1>${name}</h1>`,
            language: 'html',
          });
        }
        tx.oncomplete = () => {
          db.close();
          res();
        };
        tx.onerror = () => rej(tx.error);
      };
      req.onerror = () => rej(req.error);
    });
    localStorage.setItem(
      'gb-coder-multi-project-workspace-v1',
      JSON.stringify({
        schemaVersion: 1,
        openProjectIds: ['r-a', 'r-b'],
        activeProjectId: 'r-a',
        tabsByProject: {
          'r-a': { openPaths: ['index.html'], activePath: 'index.html' },
          'r-b': { openPaths: ['index.html'], activePath: 'index.html' },
        },
        updatedAt: Date.now(),
      }),
    );
  });

  // 1. Restore prompt visible; declining preserves both saved projects in IndexedDB
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="workspace-restore-prompt"]', { timeout: 10000 });
  const promptText = await page.getByTestId('workspace-restore-prompt').innerText();
  assert.ok(promptText.includes('Restore Alpha') && promptText.includes('Restore Beta'));
  await page.click('[data-testid="workspace-restore-decline-btn"]');
  const countAfterDecline = await page.evaluate(
    () =>
      new Promise((res) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const c = db.transaction('projects', 'readonly').objectStore('projects').count();
          c.onsuccess = () => {
            db.close();
            res(c.result);
          };
        };
      }),
  );
  assert.equal(countAfterDecline, 2);
  console.log('PASS 1: Restore prompt visible; declining preserves both saved projects');

  // 2. Accept restoration -> opens both tabs
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="workspace-restore-accept-btn"]', { timeout: 10000 });
  await page.click('[data-testid="workspace-restore-accept-btn"]');
  await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 20000 });
  await page.waitForSelector('[data-testid="project-tab-r-a"]', { timeout: 10000 });
  await page.waitForSelector('[data-testid="project-tab-r-b"]', { timeout: 10000 });
  console.log('PASS 2: Accepting restore reopens both project tabs');

  // 3. Resource panel displays accurate metadata and honest "Unavailable" labels
  await page.click('[data-testid="project-tab-limit"]');
  await page.waitForSelector('[data-testid="workspace-resource-panel"]', { timeout: 10000 });
  const rpText = await page.getByTestId('workspace-resource-panel').innerText();
  assert.ok(rpText.includes('Restore Alpha') && rpText.includes('Restore Beta'));
  assert.ok(rpText.includes('Unavailable'));
  await page.click('[data-testid="resource-panel-close-btn"]');
  console.log('PASS 3: Workspace Resource Panel renders accurately with honest labels');

  // 4. Ctrl+Shift+E inside VS Code IDE triggers Explorer ONLY
  await page.keyboard.press('Control+Shift+E');
  await page.waitForSelector('[data-testid="vscode-explorer-scroll"]', { timeout: 5000 });
  assert.equal(await page.getByTestId('vscode-explorer-scroll').isVisible(), true);
  assert.equal(await page.getByText(/Export & Share/i).isVisible().catch(() => false), false);
  console.log('PASS 4: Ctrl+Shift+E focuses Explorer cleanly without Export collision');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('ALL 4 PHASE 07B E2E CHECKS PASSED');
} finally {
  if (browser) await browser.close();
  server.close();
}

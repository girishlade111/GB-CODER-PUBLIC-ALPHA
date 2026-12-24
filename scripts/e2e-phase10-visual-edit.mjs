/**
 * Phase 10 E2E verification (Playwright against production dist/app build):
 * Visual Source Editing & Live Element Inspection (#154)
 *
 * Run with: node scripts/e2e-phase10-visual-edit.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = fs.existsSync(path.resolve('dist/app/index.html'))
  ? path.resolve('dist/app')
  : path.resolve('dist');
const PORT = 4196;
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

const SITE_A_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Visual Edit Fixture A</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main>
    <button id="cta" style="color: #ffffff; background-color: #2563eb; padding: 10px;">Buy Now</button>
    <div class="chip">Chip One</div>
    <div class="chip">Chip Two</div>
  </main>
  <script>
    const d = document.createElement('span');
    d.id = 'dyn-node';
    d.textContent = 'Dynamic JS Element';
    document.body.appendChild(d);
  </script>
</body>
</html>`;

const SITE_A_CSS = `body { font-family: sans-serif; margin: 16px; }
.chip {
  background-color: #e5e7eb;
  padding: 6px;
}
`;

async function readSavedFileContent(page, projectId, filePath) {
  return page.evaluate(
    async ({ pid, fp }) => {
      return new Promise((res, rej) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('projectFiles', 'readonly');
          const g = tx.objectStore('projectFiles').get([pid, fp]);
          g.onsuccess = () => {
            db.close();
            res(g.result ? g.result.content : null);
          };
          g.onerror = () => {
            db.close();
            rej(g.error);
          };
        };
        req.onerror = () => rej(req.error);
      });
    },
    { pid: projectId, fp: filePath },
  );
}

const server = await startServer();
let browser;
const pageErrors = [];

try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (err) => {
    if (!/webcontainer|SharedArrayBuffer|stackblitz/i.test(err.message)) {
      pageErrors.push(err.message);
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });

  // 1. Settings > Visual Source Editing (Advanced)
  await page.getByRole('button', { name: /settings/i }).first().click();
  await page.getByTestId('visual-edit-settings-card').waitFor({ timeout: 5000 });
  await page.getByTestId('ve-color-green').click();
  await page.getByTestId('ve-btn-save').click();
  await page.getByTestId('ve-btn-reset').click();
  console.log('PASS 1: Visual Source Editing (Advanced) settings save & reset cleanly');

  // Seed Project A & Project B
  await page.evaluate(
    async ({ htmlA, cssA }) => {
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
            id: 'p10-ve-a',
            name: 'Visual Site A',
            createdAt: 1,
            lastOpenedAt: 2,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 3,
          });
          tx.objectStore('projectFiles').put({ projectId: 'p10-ve-a', path: 'index.html', content: htmlA, language: 'html' });
          tx.objectStore('projectFiles').put({ projectId: 'p10-ve-a', path: 'style.css', content: cssA, language: 'css' });
          tx.objectStore('projectFiles').put({ projectId: 'p10-ve-a', path: 'notes.txt', content: 'UNTOUCHED', language: 'plaintext' });
          tx.objectStore('projects').put({
            id: 'p10-ve-b',
            name: 'Visual Site B',
            createdAt: 1,
            lastOpenedAt: 1,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: 'p10-ve-b',
            path: 'index.html',
            content: '<!DOCTYPE html><html><body><p id="b-p">Project B</p></body></html>',
            language: 'html',
          });
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => rej(tx.error);
        };
        req.onerror = () => rej(req.error);
      });
    },
    { htmlA: SITE_A_HTML, cssA: SITE_A_CSS },
  );

  // Open Project A
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText('Visual Site A', { exact: true }).first().click();
  await page.waitForURL(/\/projects\/p10-ve-a\/ide/, { timeout: 15000 });
  await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 20000 });
  await page.waitForTimeout(700);

  // 2. Enable Visual Source Editing & select #cta
  await page.click('[data-testid="btn-toggle-visual-edit"]');
  await page.waitForSelector('[data-testid="visual-inspector-panel"]', { timeout: 10000 });
  await page.waitForTimeout(500);

  const previewFrame = page.frameLocator('[data-testid="static-fallback-preview-iframe"]');
  await previewFrame.locator('#cta').click();
  await page.waitForSelector('[data-testid="ve-selected-tag"]', { timeout: 10000 });
  const tagText = await page.getByTestId('ve-selected-tag').innerText();
  assert.ok(tagText.includes('button#cta'), `Expected button#cta, got: ${tagText}`);
  const statusText = await page.getByTestId('ve-mapping-status').innerText();
  assert.ok(/VERIFIED/i.test(statusText), `Expected verified mapping, got: ${statusText}`);
  const vpText = await page.getByTestId('ve-logical-viewport').innerText();
  assert.ok(/Logical viewport:\s*\d+x\d+/.test(vpText), `Expected logical viewport, got: ${vpText}`);
  console.log(`PASS 2: Selected button#cta with verified mapping (${vpText})`);

  // 3. Stage background-color change -> verify live staged DOM preview without persisting source
  const bgInput = page.getByTestId('ve-input-background-color');
  await bgInput.fill('#10b981');
  await bgInput.press('Enter');
  await page.waitForSelector('[data-testid="ve-staged-badge"]', { timeout: 5000 });
  const stagedBg = await previewFrame.locator('#cta').evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(stagedBg, 'rgb(16, 185, 129)', 'Staged preview should reflect #10b981');
  const htmlBeforeApprove = await readSavedFileContent(page, 'p10-ve-a', 'index.html');
  assert.ok(htmlBeforeApprove.includes('#2563eb'), 'Source file must NOT change before diff approval');
  console.log('PASS 3: Live staged preview updated DOM while preserving authored source');

  // 4. Open Diff modal -> Cancel once -> verify source unchanged
  await page.getByTestId('ve-review-diff-btn').click();
  await page.waitForSelector('[data-testid="ve-diff-modal"]', { timeout: 10000 });
  await page.getByTestId('ve-diff-cancel-btn').click();
  const htmlAfterCancel = await readSavedFileContent(page, 'p10-ve-a', 'index.html');
  assert.ok(htmlAfterCancel.includes('#2563eb'), 'Cancel must leave authored source unchanged');
  console.log('PASS 4: Diff cancel left authored source unchanged');

  // 5. Re-open Diff -> Approve & Apply -> verify persisted IndexedDB + reload persistence!
  await page.getByTestId('ve-review-diff-btn').click();
  await page.waitForSelector('[data-testid="ve-diff-modal"]', { timeout: 10000 });
  await page.getByTestId('ve-diff-apply-btn').click();
  await page.waitForTimeout(800);

  const htmlAfterApply = await readSavedFileContent(page, 'p10-ve-a', 'index.html');
  assert.ok(htmlAfterApply.includes('background-color: #10b981'), `Persisted HTML must contain #10b981, got: ${htmlAfterApply}`);
  assert.ok(!htmlAfterApply.includes('data-gb-ve-id'), 'Exported/saved source must NEVER contain temporary ve markers');
  const untouchedNotes = await readSavedFileContent(page, 'p10-ve-a', 'notes.txt');
  assert.equal(untouchedNotes, 'UNTOUCHED', 'Unrelated project file must remain untouched');

  // Reload page completely & verify #10b981 survives reload in rendered DOM!
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 20000 });
  await page.waitForTimeout(700);
  const reloadedFrame = page.frameLocator('[data-testid="static-fallback-preview-iframe"]');
  const bgAfterReload = await reloadedFrame.locator('#cta').evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(bgAfterReload, 'rgb(16, 185, 129)', 'Applied visual edit must persist after full page reload');
  console.log('PASS 5: Approved visual edit persisted in IndexedDB and survived full reload');

  // 6. Inspect shared .chip class rule & ambiguous JS-created #dyn-node
  await page.click('[data-testid="btn-toggle-visual-edit"]');
  await page.waitForSelector('[data-testid="visual-inspector-panel"]', { timeout: 10000 });
  await page.waitForTimeout(500);
  await reloadedFrame.locator('.chip').first().click();
  await page.waitForSelector('[data-testid="ve-target-select"]', { timeout: 5000 });
  await page.click('[data-testid="ve-target-select"]');
  await page.getByRole('option', { name: /\.chip/i }).first().click();
  await page.waitForSelector('[data-testid="ve-shared-scope-warning"]', { timeout: 5000 });
  console.log('PASS 6: Shared CSS rule disclosed multiple affected elements');

  await reloadedFrame.locator('#dyn-node').click();
  await page.waitForTimeout(300);
  const dynStatus = await page.getByTestId('ve-mapping-status').innerText();
  assert.ok(/AMBIGUOUS/i.test(dynStatus), `Dynamic JS node must be ambiguous, got: ${dynStatus}`);
  const applyDisabled = await page.getByTestId('ve-review-diff-btn').isDisabled();
  assert.equal(applyDisabled, true, 'Ambiguous element must disable Review Diff button');
  console.log('PASS 7: Dynamic JS element flagged ambiguous and unsafe editing disabled');

  // 7. Verify checkpoint was created in gb-coder-checkpoints DB
  const cpCount = await page.evaluate(async () => {
    return new Promise((res) => {
      const req = indexedDB.open('gb-coder-checkpoints', 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('checkpoints')) { db.close(); res(0); return; }
        const tx = db.transaction('checkpoints', 'readonly');
        const g = tx.objectStore('checkpoints').getAll();
        g.onsuccess = () => {
          db.close();
          res((g.result || []).filter((c) => c.projectId === 'p10-ve-a').length);
        };
        g.onerror = () => { db.close(); res(0); };
      };
      req.onerror = () => res(0);
    });
  });
  assert.ok(cpCount >= 1, `Expected >= 1 pre-edit checkpoint for p10-ve-a, got ${cpCount}`);
  console.log(`PASS 8: Pre-edit recovery checkpoint recorded (${cpCount} checkpoint(s))`);

  // 8. Switch to Project B -> verify inspection state resets & does not leak
  await page.click('[data-testid="project-tab-add-btn"]');
  await page.waitForSelector('[data-testid="project-picker-item-p10-ve-b"]', { timeout: 10000 });
  await page.click('[data-testid="project-picker-item-p10-ve-b"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/p10-ve-b/'),
    { timeout: 15000 },
  );
  await page.waitForTimeout(400);
  // Inspector either stays closed (remounted per project) or shows empty prompt when re-opened
  const stillOpen = await page.getByTestId('visual-inspector-panel').isVisible().catch(() => false);
  if (!stillOpen) {
    await page.click('[data-testid="btn-toggle-visual-edit"]');
    await page.waitForSelector('[data-testid="visual-inspector-panel"]', { timeout: 10000 });
  }
  const bPanelText = await page.getByTestId('visual-inspector-panel').innerText();
  assert.ok(bPanelText.includes('Click an element in the preview'), 'Selection must clear on project switch');
  assert.ok(!bPanelText.includes('#cta'), 'Project A element #cta must never leak into Project B');
  console.log('PASS 9: Inspection state cleared & isolated across project switch');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('ALL 9 PHASE 10 E2E CHECKS PASSED');
} finally {
  if (browser) await browser.close();
  server.close();
}

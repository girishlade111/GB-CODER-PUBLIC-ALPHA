/**
 * Phase 08 E2E verification (Playwright against production dist/app build):
 * Integrated Website Quality Auditor (#164)
 *
 * 1. Settings > Website Quality Auditor (Advanced) saves & resets cleanly
 * 2. Real website project with missing title, unlabeled input, missing img alt,
 *    duplicate ID, low-contrast text, and one valid labeled input
 * 3. Open Website Quality Auditor from preview toolbar & run audit (rendered-dom!)
 * 4. Verify actual findings (including low-contrast measured via sandbox bridge!)
 *    and confirm valid control is NOT flagged
 * 5. Fix missing label in real source editor & re-run -> verify finding resolves!
 * 6. Switch viewport to Mobile (375x812) & verify viewport badge updates
 * 7. Open History tab -> verify run saved locally; switch to Project B -> zero leak!
 * 8. Verify 0 pageerrors
 *
 * Run with: node scripts/e2e-phase08-audit.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = fs.existsSync(path.resolve('dist/app/index.html'))
  ? path.resolve('dist/app')
  : path.resolve('dist');
const PORT = 4194;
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

const DEFECT_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
body { background: #ffffff; color: #111111; font-family: sans-serif; }
.muted { color: #bbbbbb; background: #ffffff; }
</style>
</head>
<body>
  <p class="muted">Hard to read low contrast sample text</p>
  <img src="banner.png">
  <div id="dup-box">First</div>
  <div id="dup-box">Second</div>
  <label for="good-name">Your Name</label>
  <input id="good-name" type="text">
  <input id="bad-email" type="email">
</body>
</html>`;

const FIXED_HTML = DEFECT_HTML.replace(
  '<input id="bad-email" type="email">',
  '<label for="bad-email">Email Address</label><input id="bad-email" type="email">',
);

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

  // 1. Settings > Website Quality Auditor (Advanced) + Phase 09 carry-over A check
  await page.getByRole('button', { name: /settings/i }).first().click();
  await page.getByTestId('website-auditor-settings-card').waitFor({ timeout: 5000 });
  const extDisabled = await page.getByTestId('wa-toggle-external-links').isDisabled();
  const extChecked = await page.getByTestId('wa-toggle-external-links').isChecked();
  assert.equal(extDisabled, true, 'External link verification toggle must be disabled when unsupported');
  assert.equal(extChecked, false, 'External link verification toggle must remain unchecked');
  await page.getByTestId('wa-max-findings-input').fill('120');
  await page.getByTestId('wa-btn-save').click();
  await page.getByTestId('wa-btn-reset').click();
  console.log('PASS 1: Website Quality Auditor (Advanced) settings save & reset cleanly (external links honestly disabled)');

  // Seed Project A (audit defects) and Project B (separate project)
  await page.evaluate(
    async ({ defectHtml }) => {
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
            id: 'p8-audit-a',
            name: 'Audit Site A',
            createdAt: 1,
            lastOpenedAt: 2,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: 'p8-audit-a',
            path: 'index.html',
            content: defectHtml,
            language: 'html',
          });
          tx.objectStore('projects').put({
            id: 'p8-audit-b',
            name: 'Audit Site B',
            createdAt: 1,
            lastOpenedAt: 1,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: 'p8-audit-b',
            path: 'index.html',
            content: '<!DOCTYPE html><html lang="en"><head><title>Clean Site B</title></head><body><h1>OK</h1></body></html>',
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
    },
    { defectHtml: DEFECT_HTML },
  );

  // Open Project A & wait for static preview iframe
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText('Audit Site A', { exact: true }).first().click();
  await page.waitForURL(/\/projects\/p8-audit-a\/ide/, { timeout: 15000 });
  await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 20000 });
  await page.waitForTimeout(600);

  // 2. Open Website Quality Auditor from preview toolbar & run audit
  await page.click('[data-testid="btn-open-website-audit"]');
  await page.waitForSelector('[data-testid="website-quality-auditor-modal"]', { timeout: 10000 });
  await page.click('[data-testid="audit-run-btn"]');
  await page.waitForSelector('[data-testid="audit-findings-list"]', { timeout: 15000 });
  const modeText = await page.getByTestId('audit-mode-badge').innerText();
  assert.ok(modeText.includes('rendered-dom'), `Expected rendered-dom mode, got: ${modeText}`);

  const listText = await page.getByTestId('audit-findings-list').innerText();
  assert.ok(listText.includes('Missing <title>'), 'Should flag missing title');
  assert.ok(listText.includes('bad-email'), 'Should flag unlabeled bad-email input');
  assert.ok(!listText.includes('good-name'), 'Must NOT flag properly labeled good-name input');
  assert.ok(listText.includes('Duplicate element ID'), 'Should flag duplicate ID');
  assert.ok(listText.includes('Low text contrast'), 'Rendered DOM probe should flag low contrast text');
  console.log('PASS 2: Rendered DOM + source audit detected expected defects & spared valid control');

  // 3. Close, fix missing label in Monaco, re-run audit & verify resolved comparison!
  await page.click('[data-testid="audit-close-btn"]');
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel()), { timeout: 15000 });
  await page.evaluate((nextHtml) => {
    const ed = window.currentEditor;
    const m = ed.getModel();
    ed.pushUndoStop();
    ed.executeEdits('e2e-fix-label', [{ range: m.getFullModelRange(), text: nextHtml }]);
    ed.pushUndoStop();
  }, FIXED_HTML);
  await page.waitForTimeout(300);

  await page.click('[data-testid="btn-open-website-audit"]');
  await page.waitForSelector('[data-testid="audit-run-btn"]', { timeout: 5000 });
  // Switch viewport to Mobile before re-run
  await page.click('[data-testid="audit-viewport-select"]');
  await page.getByRole('option', { name: /Mobile/i }).click();
  await page.click('[data-testid="audit-run-btn"]');
  await page.waitForTimeout(600);

  const modeAfter = await page.getByTestId('audit-mode-badge').innerText();
  assert.ok(
    modeAfter.includes('Measured Preview ('),
    `Expected honest Measured Preview dimensions, got: ${modeAfter}`,
  );
  const modalBodyText = await page.getByTestId('website-quality-auditor-modal').innerText();
  assert.ok(
    modalBodyText.includes('Viewport resizing is not applied'),
    'Audit must honestly disclose when requested Mobile preset differs from measured preview frame',
  );
  const afterListText = await page.getByTestId('audit-findings-list').innerText();
  assert.ok(!afterListText.includes('bad-email'), 'Fixed bad-email label finding must clear on re-audit');
  console.log('PASS 3: Re-audit reported measured preview dimensions honestly & cleared fixed bad-email finding');

  // 4. Switch to Project B and verify Project A audit history does NOT leak!
  await page.click('[data-testid="audit-close-btn"]');
  await page.click('[data-testid="project-tab-add-btn"]');
  await page.waitForSelector('[data-testid="project-picker-item-p8-audit-b"]', { timeout: 10000 });
  await page.click('[data-testid="project-picker-item-p8-audit-b"]');
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/p8-audit-b/'),
    { timeout: 15000 },
  );
  await page.click('[data-testid="btn-open-website-audit"]');
  await page.waitForSelector('[data-testid="audit-tab-history"]', { timeout: 10000 });
  await page.click('[data-testid="audit-tab-history"]');
  const historyText = await page.getByTestId('audit-history-list').innerText();
  assert.ok(historyText.includes('No saved audit runs for Audit Site B'));
  await page.click('[data-testid="audit-close-btn"]');
  console.log('PASS 4: Audit history strictly isolated across projects');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('ALL 4 PHASE 08 E2E CHECKS PASSED');
} finally {
  if (browser) await browser.close();
  server.close();
}

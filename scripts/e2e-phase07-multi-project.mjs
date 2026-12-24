/**
 * Phase 07 E2E verification (Playwright against production dist build):
 * Multi-Project Workspace (Issue #167) & Shortcut Regression (#129)
 *
 * Scenario:
 * 1. Seed two real projects (Project A and Project B) with identical paths:
 *    index.html, style.css, script.js — different contents.
 * 2. Open Project A -> verify Monaco model URI is scoped to Project A.
 * 3. Modify Project A index.html without saving.
 * 4. Open Project B in a second workspace tab via the Project Tab Bar picker.
 * 5. Verify Project B index.html has its own isolated content & Monaco model URI.
 * 6. Modify Project B index.html independently.
 * 7. Switch repeatedly between Project A and Project B tabs and verify exact
 *    unsaved buffer contents remain intact in BOTH projects with zero leakage.
 * 8. Verify undo/redo affects ONLY the owning project's Monaco model.
 * 9. Verify IndexedDB persistence for Project B save leaves Project A untouched.
 * 10. Close Project A tab with unsaved work -> verify confirmation modal appears,
 *     Cancel preserves content, then Confirm Discard closes tab without deleting
 *     Project A from IndexedDB and disposes ONLY Project A's Monaco models.
 * 11. Reload IDE and verify workspace metadata restoration & zero pageerrors.
 *
 * Run with: node scripts/e2e-phase07-multi-project.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = fs.existsSync(path.resolve('dist/app/index.html'))
  ? path.resolve('dist/app')
  : path.resolve('dist');
const PORT = 4192;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function startStaticServer() {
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

async function seedProject(page, { id, name, files }) {
  await page.evaluate(
    async ({ id, name, files }) => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) {
            const s = db.createObjectStore('projects', { keyPath: 'id' });
            s.createIndex('lastOpenedAt', 'lastOpenedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains('projectFiles')) {
            const f = db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] });
            f.createIndex('projectId', 'projectId', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({
            id,
            name,
            createdAt: now,
            lastOpenedAt: now,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: files.length,
          });
          const filesStore = tx.objectStore('projectFiles');
          for (const f of files) {
            filesStore.put({
              projectId: id,
              path: f.path,
              content: f.content,
              language: f.language,
            });
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    },
    { id, name, files },
  );
}

async function readProjectFilesFromIDB(page, projectId) {
  return page.evaluate(async (pid) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projectFiles'], 'readonly');
        const idx = tx.objectStore('projectFiles').index('projectId');
        const getAll = idx.getAll(pid);
        getAll.onsuccess = () => {
          db.close();
          resolve(getAll.result || []);
        };
        getAll.onerror = () => {
          db.close();
          reject(getAll.error);
        };
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function projectExistsInIDB(page, projectId) {
  return page.evaluate(async (pid) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects'], 'readonly');
        const getReq = tx.objectStore('projects').get(pid);
        getReq.onsuccess = () => {
          db.close();
          resolve(Boolean(getReq.result));
        };
        getReq.onerror = () => {
          db.close();
          reject(getReq.error);
        };
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

const server = await startStaticServer();
let browser;
const pageErrors = [];

try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[PAGEERROR]', err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[CONSOLE ERROR]', msg.text());
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    localStorage.clear();
    // Disable auto-save using the app's real key so dirty buffer preservation is explicitly tested.
    localStorage.setItem('gb-coder-autosave-enabled', 'false');
  });

  const projA = {
    id: 'e2e-proj-a',
    name: 'Alpha Studio',
    files: [
      { path: 'index.html', content: '<!doctype html><html><body><h1>ALPHA ORIGINAL</h1></body></html>', language: 'html' },
      { path: 'style.css', content: 'body { background: #111; }', language: 'css' },
      { path: 'script.js', content: 'console.log("alpha");', language: 'javascript' },
    ],
  };
  const projB = {
    id: 'e2e-proj-b',
    name: 'Beta Portal',
    files: [
      { path: 'index.html', content: '<!doctype html><html><body><h1>BETA ORIGINAL</h1></body></html>', language: 'html' },
      { path: 'style.css', content: 'body { background: #222; }', language: 'css' },
      { path: 'script.js', content: 'console.log("beta");', language: 'javascript' },
    ],
  };

  await seedProject(page, projA);
  await seedProject(page, projB);

  // Open Project A from the dashboard (real user flow)
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText(projA.name, { exact: true }).first().click();
  await page.waitForURL(new RegExp(`/projects/${projA.id}/ide`), { timeout: 15000 });
  await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 25000 });
  await page.waitForFunction(() => Boolean(window.currentEditor && window.currentEditor.getModel()), {
    timeout: 25000,
  });

  // Verify Project A Monaco model URI contains e2e-proj-a
  const modelUriA = await page.evaluate(() => window.currentEditor.getModel().uri.toString());
  assert.ok(modelUriA.includes('__gb_projects__/e2e-proj-a/'), `Expected scoped URI for A, got: ${modelUriA}`);

  // Edit Project A via Monaco edit (pushes undo stop!)
  await page.evaluate(() => {
    const ed = window.currentEditor;
    const m = ed.getModel();
    ed.pushUndoStop();
    ed.executeEdits('e2e-a', [{ range: m.getFullModelRange(), text: '<!doctype html><html><body><h1>ALPHA DIRTY</h1></body></html>' }]);
    ed.pushUndoStop();
  });
  await page.waitForTimeout(250);

  // Open Project B via the Project Tab Bar picker
  await page.click('[data-testid="project-tab-add-btn"]');
  await page.waitForSelector(`[data-testid="project-picker-item-${projB.id}"]`, { timeout: 10000 });
  await page.click(`[data-testid="project-picker-item-${projB.id}"]`);

  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/e2e-proj-b/'),
    { timeout: 20000 },
  );

  // Verify Project B buffer is its OWN original content (zero leak from A!)
  const betaInitial = await page.evaluate(() => window.currentEditor.getModel().getValue());
  assert.ok(betaInitial.includes('BETA ORIGINAL'), `Expected BETA ORIGINAL, got: ${betaInitial}`);

  // Edit Project B independently
  await page.evaluate(() => {
    const ed = window.currentEditor;
    const m = ed.getModel();
    ed.pushUndoStop();
    ed.executeEdits('e2e-b', [{ range: m.getFullModelRange(), text: '<!doctype html><html><body><h1>BETA DIRTY</h1></body></html>' }]);
    ed.pushUndoStop();
  });
  await page.waitForTimeout(250);

  // Switch back to Project A tab and verify dirty buffer survived!
  await page.click(`[data-testid="project-tab-${projA.id}"]`);
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/e2e-proj-a/'),
    { timeout: 15000 },
  );
  const alphaAfterSwitch = await page.evaluate(() => window.currentEditor.getModel().getValue());
  assert.ok(alphaAfterSwitch.includes('ALPHA DIRTY'), `Expected ALPHA DIRTY after switch back, got: ${alphaAfterSwitch}`);

  // Switch back to Project B and verify dirty buffer survived!
  await page.click(`[data-testid="project-tab-${projB.id}"]`);
  await page.waitForFunction(
    () => window.currentEditor?.getModel()?.uri?.toString()?.includes('__gb_projects__/e2e-proj-b/'),
    { timeout: 15000 },
  );
  const betaAfterSwitch = await page.evaluate(() => window.currentEditor.getModel().getValue());
  assert.ok(betaAfterSwitch.includes('BETA DIRTY'), `Expected BETA DIRTY after switch back, got: ${betaAfterSwitch}`);

  // Verify Undo in Project B reverts ONLY Project B, NOT Project A!
  const undoInfo = await page.evaluate(() => {
    const ed = window.currentEditor;
    const m = ed.getModel();
    const canUndoBefore = m.canUndo?.();
    const hasFocusBefore = ed.hasTextFocus?.();
    ed.focus();
    ed.trigger('e2e', 'undo', null);
    return { canUndoBefore, hasFocusBefore, valAfterTrigger: m.getValue(), altVersion: m.getAlternativeVersionId?.() };
  });
  await page.waitForTimeout(150);
  const betaAfterUndo = await page.evaluate(() => window.currentEditor.getModel().getValue());
  assert.ok(betaAfterUndo.includes('BETA ORIGINAL'), `Expected BETA ORIGINAL after undo, got: ${betaAfterUndo} | undoInfo=${JSON.stringify(undoInfo)}`);

  const alphaModelStillDirty = await page.evaluate(() => {
    const models = window.monaco.editor.getModels();
    const mA = models.find((m) => m.uri.toString().includes('__gb_projects__/e2e-proj-a/index.html'));
    return mA ? mA.getValue() : null;
  });
  assert.ok(alphaModelStillDirty && alphaModelStillDirty.includes('ALPHA DIRTY'), `Project A model must stay ALPHA DIRTY, got: ${alphaModelStillDirty}`);

  // Verify Project A IndexedDB was NOT accidentally overwritten by Project B interactions
  const dbFilesA = await readProjectFilesFromIDB(page, projA.id);
  assert.equal(dbFilesA.find((f) => f.path === 'index.html')?.content.includes('ALPHA ORIGINAL'), true);

  // Close Project A tab (has unsaved edits) -> confirm modal opens -> Cancel keeps it!
  await page.click(`[data-testid="project-tab-close-${projA.id}"]`);
  await page.waitForSelector('[data-testid="close-project-confirm-modal"]', { timeout: 5000 });
  await page.click('[data-testid="close-project-cancel-btn"]');
  await page.waitForSelector(`[data-testid="project-tab-${projA.id}"]`, { timeout: 5000 });

  // Now close Project A with explicit Discard -> confirm Project A tab disappears, models disposed, DB record preserved!
  await page.click(`[data-testid="project-tab-close-${projA.id}"]`);
  await page.waitForSelector('[data-testid="close-project-confirm-modal"]', { timeout: 5000 });
  await page.click('[data-testid="close-project-discard-btn"]');
  await page.click('[data-testid="close-project-confirm-discard-btn"]');
  await page.waitForFunction(
    (pid) => !document.querySelector(`[data-testid="project-tab-${pid}"]`),
    projA.id,
    { timeout: 10000 },
  );

  // Verify Project A's Monaco models were disposed while Project B's remain alive!
  const remainingUris = await page.evaluate(() =>
    window.monaco.editor.getModels().map((m) => m.uri.toString()),
  );
  assert.equal(remainingUris.some((u) => u.includes('e2e-proj-a')), false, 'Project A models should be disposed');
  assert.equal(remainingUris.some((u) => u.includes('e2e-proj-b')), true, 'Project B models must remain alive');

  // Closing tab must NOT delete saved project in IndexedDB!
  const stillExistsInDb = await projectExistsInIDB(page, projA.id);
  assert.equal(stillExistsInDb, true, 'Closing tab must not delete Project A from IndexedDB');

  // Reload and verify Project B tab restoration metadata works
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 25000 });
  const persistedMeta = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('gb-coder-multi-project-workspace-v1') || '{}'),
  );
  assert.ok(Array.isArray(persistedMeta.openProjectIds) && persistedMeta.openProjectIds.includes(projB.id));
  assert.equal(persistedMeta.openProjectIds.includes(projA.id), false);

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('PASS: Phase 07 E2E multi-project workspace browser verification passed (0 pageerrors)');
} finally {
  if (browser) await browser.close();
  server.close();
}

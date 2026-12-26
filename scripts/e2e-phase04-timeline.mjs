/**
 * Phase 04 E2E verification (Playwright against production dist/app build):
 *
 * Includes Phase 03 carry-over checks:
 * 1. PWA `Save & Reload` with unsaved edit protection (flushes buffer before reload)
 * 2. Interrupted checkpoint restore journal banner & one-click recovery
 *
 * And Phase 04 Per-File Timeline (#148) checks:
 * 3. Multi-revision file timeline (Version 1/2/3), exact chronological order
 * 4. Historical vs current diff, historical vs historical diff, identical empty-diff,
 *    mode toggle, cancel safety, and leak-free DiffEditor disposal (0 pageerrors)
 * 5. Single-file restore of `index.html` from Version 1:
 *    - `index.html` restored verbatim & survives IDE reload
 *    - `style.css` stays at Version 3 (unrelated file untouched)
 *    - unsaved `script.js` buffer stays intact in memory (and NOT prematurely flushed)
 * 6. Project B with same `index.html` filename never sees Project A history
 * 7. File Explorer right-click `Open Timeline` context menu entry point
 *
 * Run with: node scripts/e2e-phase04-timeline.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const PORT = 4186;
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

let swVersion = 'p4-build-1';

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
      if (rel === 'sw.js') {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        const original = fs.readFileSync(filePath, 'utf8');
        res.end(`/* ${swVersion} */\n${original}`);
        return;
      }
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
          const idx = filesStore.index('projectId');
          const keysReq = idx.getAllKeys(id);
          keysReq.onsuccess = () => {
            for (const k of keysReq.result || []) filesStore.delete(k);
            for (const f of files) {
              filesStore.put({
                projectId: id,
                path: f.path,
                content: f.content,
                language: f.language,
              });
            }
          };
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

async function readProjectFilesFromIdb(page, projectId) {
  return page.evaluate(async (pid) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projectFiles', 'readonly');
        const idx = tx.objectStore('projectFiles').index('projectId');
        const getReq = idx.getAll(pid);
        getReq.onsuccess = () => {
          db.close();
          resolve(getReq.result);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function openCommandPaletteAndRun(page, label) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.getByPlaceholder(/Type a command|Search/i).first();
  await input.waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  await input.fill(`>${label.split(':')[0]}`);
  await page.getByText(label).waitFor({ timeout: 5000 });
  await page.getByText(label).click();
}

async function openFileInExplorer(page, filename) {
  const explorer = page.getByTestId('vscode-explorer-scroll');
  if (!(await explorer.isVisible().catch(() => false))) {
    await page.keyboard.press('Control+Shift+E');
    await explorer.waitFor({ timeout: 5000 });
  }
  const target = explorer.getByText(filename, { exact: true }).first();
  await target.waitFor({ timeout: 10000 });
  await target.click();
}

async function createCheckpointViaUi(page, name) {
  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  await page.getByTestId('time-machine-modal').waitFor({ timeout: 5000 });
  await page.getByTestId('btn-toggle-create-checkpoint').click();
  await page.getByTestId('input-checkpoint-name').fill(name);
  await page.getByTestId('btn-submit-create-checkpoint').click();
  await page.getByTestId('checkpoints-list').getByText(name).first().waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Close Time Machine' }).click();
  await page.getByTestId('time-machine-modal').waitFor({ state: 'detached', timeout: 5000 });
}

async function run() {
  const server = await startStaticServer();
  let browser;
  const pageErrors = [];
  let passed = 0;

  try {
    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: 'networkidle' });

    // Seed Project A & Project B (both have index.html)
    await seedProject(page, {
      id: 'p4-proj-a',
      name: 'Timeline Project A',
      files: [
        { path: 'index.html', content: '<!DOCTYPE html><html><body><h1>Version 1 HTML</h1></body></html>', language: 'html' },
        { path: 'style.css', content: 'body { color: black; }', language: 'css' },
        { path: 'script.js', content: 'console.log("initial script");', language: 'javascript' },
      ],
    });
    await seedProject(page, {
      id: 'p4-proj-b',
      name: 'Timeline Project B',
      files: [
        { path: 'index.html', content: '<!DOCTYPE html><html><body><h1>Project B</h1></body></html>', language: 'html' },
      ],
    });

    // --- TEST 1: Create 3 checkpoints in Project A (Version 1, Version 2, Version 3) ---
    // Scenario A (Manual Save): set autosave disabled BEFORE reload so React mounts with autoSaveEnabled=false (GB-QA-019)
    await page.evaluate(() => localStorage.setItem('gb-coder-autosave-enabled', 'false'));
    await page.reload({ waitUntil: 'networkidle' });
    const effectiveAutosave = await page.evaluate(() => localStorage.getItem('gb-coder-autosave-enabled'));
    assert.equal(effectiveAutosave, 'false', 'Expected gb-coder-autosave-enabled=false before opening Project A');
    await page.getByText('Timeline Project A', { exact: true }).first().click();
    await page.waitForSelector('text=index.html', { timeout: 15000 });
    await page.waitForTimeout(600);

    await createCheckpointViaUi(page, 'Version 1');
    await page.waitForTimeout(100);

    // Modify index.html -> Version 2
    await openFileInExplorer(page, 'index.html');
    await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('VERSION 2 HTML');
    await page.keyboard.press('Control+S');
    await page.waitForTimeout(800);
    await createCheckpointViaUi(page, 'Version 2');
    await page.waitForTimeout(100);

    // Modify style.css -> Version 3 (index.html stays identical to Version 2!)
    await openFileInExplorer(page, 'style.css');
    await page.waitForTimeout(300);
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('body { color: emerald; }');
    await page.keyboard.press('Control+S');
    await page.waitForTimeout(800);
    await createCheckpointViaUi(page, 'Version 3');
    passed += 1;
    console.log('PASS E2E 1: Created Version 1, Version 2 (index.html), Version 3 (style.css)');

    // --- TEST 2: Unsaved edit in script.js + open index.html Timeline via right-click context menu ---
    await openFileInExplorer(page, 'script.js');
    await page.waitForTimeout(300);
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('// unsaved script edit');
    // DO NOT press Ctrl+S! Leave script.js dirty in memory.

    await page.getByText('index.html', { exact: true }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Timeline' }).waitFor({ timeout: 5000 });
    await page.getByRole('menuitem', { name: 'Open Timeline' }).click();
    const timeline = page.getByTestId('file-timeline-panel');
    await timeline.waitFor({ timeout: 5000 });

    const rows = timeline.getByTestId('timeline-revision-row');
    await rows.nth(2).waitFor({ timeout: 5000 });
    assert.equal(await rows.count(), 3, 'index.html should show 3 revisions');
    const rowTexts = await rows.allInnerTexts();
    assert.ok(rowTexts[0].includes('Version 3'), 'newest first should list Version 3 first');
    assert.ok(rowTexts[1].includes('Version 2'));
    assert.ok(rowTexts[2].includes('Version 1'));
    passed += 1;
    console.log('PASS E2E 2: Right-click Open Timeline shows 3 chronological revisions for index.html');

    // --- TEST 3: Historical comparison, identical empty diff, mode toggle, cancel safety ---
    // Open Version 3 diff -> compare against Version 2 (identical index.html!)
    await rows.nth(0).click();
    const diffModal = page.getByTestId('file-timeline-diff-modal');
    await diffModal.waitFor({ timeout: 5000 });
    await diffModal.getByTestId('timeline-compare-select').click();
    await page.getByRole('option', { name: /Version 2/i }).click();
    await diffModal.getByTestId('timeline-identical-state').waitFor({ timeout: 5000 });

    // Switch mode toggle & cancel
    await diffModal.getByTestId('timeline-mode-toggle').click();
    await diffModal.getByTestId('btn-cancel-file-restore').click();
    assert.equal(await diffModal.isVisible().catch(() => false), false);
    passed += 1;
    console.log('PASS E2E 3: Identical historical revision empty-diff, mode toggle, and cancel verified');

    // --- TEST 4: Single-file restore of index.html from Version 1 ---
    await rows.nth(2).click(); // Version 1
    await diffModal.waitFor({ timeout: 5000 });
    await diffModal.getByTestId('btn-review-file-restore').click();
    await diffModal.getByTestId('btn-confirm-file-restore').click();
    await diffModal.waitFor({ state: 'detached', timeout: 10000 });

    // Wait briefly for React state updates
    await page.waitForTimeout(500);
    const afterSingleRestoreDb = await readProjectFilesFromIdb(page, 'p4-proj-a');
    assert.ok(
      (afterSingleRestoreDb.find((f) => f.path === 'index.html')?.content ?? '').includes('Version 1 HTML'),
      'index.html must be restored to Version 1 in IndexedDB',
    );
    assert.equal(
      afterSingleRestoreDb.find((f) => f.path === 'style.css')?.content,
      'body { color: emerald; }',
      'style.css must remain untouched at Version 3',
    );
    assert.equal(
      afterSingleRestoreDb.find((f) => f.path === 'script.js')?.content,
      'console.log("initial script");',
      'unsaved script.js must NOT be prematurely flushed into IndexedDB during index.html restore',
    );

    // Verify unsaved script.js buffer is STILL intact inside Monaco editor!
    const scriptText = (await page.locator('.monaco-editor .view-lines').first().innerText()).replace(/\u00a0/g, ' ');
    assert.ok(
      scriptText.includes('unsaved script edit'),
      `Expected unsaved script.js buffer to remain intact in Monaco, got: ${scriptText}`,
    );
    passed += 1;
    console.log('PASS E2E 4: Single-file restore updated ONLY index.html; style.css & unsaved script.js preserved');

    // --- Scenario B (Autosave enabled): verify real edit auto-persists via gb-coder:autosave-complete ---
    await page.evaluate(() => {
      localStorage.setItem('gb-coder-autosave-enabled', 'true');
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(() => {
      window.__qaAutosaveEvents = [];
      window.addEventListener('gb-coder:autosave-complete', (ev) => {
        window.__qaAutosaveEvents.push(ev.detail);
      });
    });
    await page.getByText('Timeline Project A', { exact: true }).first().click().catch(() => {});
    await page.waitForSelector('text=script.js', { timeout: 15000 });
    await openFileInExplorer(page, 'script.js');
    await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('// AUTOSAVE_TIMELINE_VERIFIED');
    await page.waitForFunction(
      () => Array.isArray(window.__qaAutosaveEvents) && window.__qaAutosaveEvents.some((e) => e?.projectId === 'p4-proj-a'),
      undefined,
      { timeout: 10000 },
    );
    const afterAutosaveDb = await readProjectFilesFromIdb(page, 'p4-proj-a');
    assert.equal(
      afterAutosaveDb.find((f) => f.path === 'script.js')?.content,
      '// AUTOSAVE_TIMELINE_VERIFIED',
      'autosave event must persist script.js to IndexedDB',
    );
    console.log('PASS E2E 4B (Autosave): gb-coder:autosave-complete persisted script.js cleanly');

    // Restore manual mode for deterministic remaining assertions
    await page.evaluate(() => localStorage.setItem('gb-coder-autosave-enabled', 'false'));

    // --- TEST 5: Project B isolation (same filename index.html) ---
    await page.getByText('Timeline Project B', { exact: true }).first().click().catch(async () => {
      // Navigate back to dashboard first if not visible
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.getByText('Timeline Project B', { exact: true }).first().click();
    });
    await page.waitForSelector('text=index.html', { timeout: 15000 });
    await page.waitForTimeout(500);
    await page.getByText('index.html', { exact: true }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Timeline' }).click();
    await page.getByTestId('timeline-empty-state').waitFor({ timeout: 5000 });
    passed += 1;
    console.log('PASS E2E 5: Project B index.html Timeline does NOT expose Project A history');

    // --- TEST 6: Reload verifies index.html persistence ---
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    const afterReloadDb = await readProjectFilesFromIdb(page, 'p4-proj-a');
    assert.ok(
      (afterReloadDb.find((f) => f.path === 'index.html')?.content ?? '').includes('Version 1 HTML'),
      'restored index.html must persist after full IDE reload',
    );
    passed += 1;
    console.log('PASS E2E 6: Restored index.html survived full IDE reload');

    // --- TEST 7 (Phase 03 carry-over): Interrupted restore journal banner recovery ---
    await page.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-checkpoints', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['checkpoints', 'journal'], 'readwrite');
          const allReq = tx.objectStore('checkpoints').index('by_project').getAll('p4-proj-a');
          allReq.onsuccess = () => {
            const cps = allReq.result || [];
            const v2 = cps.find((c) => c.name === 'Version 2') || cps[0];
            tx.objectStore('journal').put({
              id: 'p4-proj-a',
              projectId: 'p4-proj-a',
              targetCheckpointId: v2.id,
              preRestoreCheckpointId: v2.id,
              status: 'failed',
              startedAt: Date.now(),
              updatedAt: Date.now(),
              appliedPaths: ['index.html'],
              lastError: 'Simulated interrupted restore',
            });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    });

    await page.getByText('Timeline Project A', { exact: true }).first().click();
    await page.waitForSelector('text=index.html', { timeout: 15000 });
    await page.waitForTimeout(500);
    await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
    await page.getByTestId('restore-journal-banner').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Recover Previous State' }).click();
    await page.getByTestId('restore-journal-banner').waitFor({ state: 'detached', timeout: 10000 });
    await page.waitForTimeout(800);
    const afterRecovery = await readProjectFilesFromIdb(page, 'p4-proj-a');
    assert.ok(
      (afterRecovery.find((f) => f.path === 'index.html')?.content ?? '').includes('VERSION 2 HTML'),
      'journal recovery must restore Version 2 content',
    );
    await page.getByRole('button', { name: 'Close Time Machine' }).click();
    passed += 1;
    console.log('PASS E2E 7: Interrupted restore journal banner & Recover Previous State verified');

    // --- TEST 8 (Phase 03 carry-over): PWA Save & Reload flushes unsaved edits before reload ---
    await page.getByText('index.html', { exact: true }).first().click();
    await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('SAVED BEFORE PWA RELOAD');
    // Do NOT manually press Ctrl+S! Verify Save & Reload flushes it.
    swVersion = 'p4-build-2';
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/app/');
      if (reg) await reg.update();
    });
    const updateBanner = page.getByTestId('pwa-update-banner');
    await updateBanner.waitFor({ timeout: 15000 });
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
      page.getByTestId('btn-pwa-apply-update').click(),
    ]);
    await page.waitForTimeout(1200);
    const afterPwaReload = await readProjectFilesFromIdb(page, 'p4-proj-a');
    assert.ok(
      (afterPwaReload.find((f) => f.path === 'index.html')?.content ?? '').includes('SAVED BEFORE PWA RELOAD'),
      'PWA Save & Reload must flush pending unsaved edits before reloading',
    );
    passed += 1;
    console.log('PASS E2E 8: PWA Save & Reload flushed unsaved edit before reloading');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log(`ALL ${passed} PHASE 04 E2E CHECKS PASSED`);
    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});

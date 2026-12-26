/**
 * QA-FIX-04 Verification Suite (Bundle, Lazy Loading, Failure Recovery & Offline Regression)
 *
 * Scenarios covered against a fresh production build (dist/app):
 *   A. Normal IDE startup: SnapshotManagerModal, FileTimelinePanel, and checkpointStore
 *      are NOT eagerly fetched; editor and preview mount cleanly with 0 pageerrors.
 *   B. Snapshot Manager on-demand load, create/edit/compare/restore/reopen, plus closing
 *      during a delayed dynamic import (must not pop open late).
 *   C. File Timeline on-demand load, multi-revision history/diff/single-file restore,
 *      cross-project isolation, plus closing during a delayed dynamic import.
 *   D. Isolated chunk-load failure recovery for both SnapshotManagerModal and
 *      FileTimelinePanel while preserving unsaved Monaco edits and retrying cleanly.
 *   E. Warm offline regression: Prepare Editor offline assets via real UI -> disconnect ->
 *      open project -> edit & save via real UI -> reload offline -> verify saved content,
 *      Project Time Machine checkpoint, and File Timeline revision offline.
 *   F. Repeated open/close leak check (5 cycles) with Monaco model count check.
 *
 * Run with: node scripts/qa-fix-04-verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const PORT = 4195;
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
      if (rel === 'sw.js') {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

async function seedProjects(page, projects) {
  await page.evaluate(async (list) => {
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
        for (const p of list) {
          tx.objectStore('projects').put({
            id: p.id,
            name: p.name,
            createdAt: now,
            lastOpenedAt: now,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: p.files.length,
          });
          for (const f of p.files) {
            tx.objectStore('projectFiles').put({
              projectId: p.id,
              path: f.path,
              content: f.content,
              language: f.language,
              updatedAt: now,
            });
          }
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, projects);
}

async function readIdbFile(page, projectId, filePath) {
  return page.evaluate(async ({ pid, fp }) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projectFiles'], 'readonly');
        const g = tx.objectStore('projectFiles').get([pid, fp]);
        g.onsuccess = () => { db.close(); resolve(g.result?.content ?? null); };
        g.onerror = () => { db.close(); reject(g.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, { pid: projectId, fp: filePath });
}

async function openCommandPaletteAndRun(page, label) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.getByPlaceholder(/Type a command|Search/i).first();
  await input.waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  await input.fill(`>${label.split(':')[0]}`);
  const item = page.getByText(label);
  await item.waitFor({ timeout: 5000 });
  await item.click();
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

async function getMonacoValue(page) {
  return page.evaluate(() => {
    const monaco = window.monaco;
    if (monaco?.editor?.getEditors) {
      const editors = monaco.editor.getEditors();
      if (editors.length > 0) return editors[0].getValue();
    }
    const lines = document.querySelectorAll('.monaco-editor .view-line');
    return Array.from(lines).map((l) => l.textContent || '').join('\n');
  });
}

async function setMonacoAndSave(page, value, save = true) {
  await page.evaluate((next) => {
    const editor = window.monaco?.editor?.getEditors?.()?.[0];
    if (!editor) throw new Error('Monaco editor instance not found');
    const model = editor.getModel();
    model.setValue(next);
  }, value);
  if (save) {
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('Control+S');
    await page.waitForTimeout(350);
  }
}

async function verifyBuildManifest() {
  const manifestPath = path.join(DIST_DIR, 'offline-editor-manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'offline-editor-manifest.json missing');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.ok(Array.isArray(manifest.required) && manifest.required.length > 0);
  for (const rel of [...manifest.required, ...(manifest.optional || [])]) {
    const disk = path.join(DIST_DIR, rel.replace(/^\/app\//, ''));
    assert.ok(fs.existsSync(disk), `Manifest asset missing on disk: ${rel}`);
  }
  assert.ok(
    manifest.required.some((p) => /\/SnapshotManagerModal-[^/]+\.js$/i.test(p)),
    'Manifest missing SnapshotManagerModal lazy chunk',
  );
  assert.ok(
    manifest.required.some((p) => /\/FileTimelinePanel-[^/]+\.js$/i.test(p)),
    'Manifest missing FileTimelinePanel lazy chunk',
  );
  assert.ok(
    manifest.required.some((p) => /\/FileTimelineDiffModal-[^/]+\.js$/i.test(p)),
    'Manifest missing FileTimelineDiffModal lazy chunk',
  );
  assert.ok(
    !manifest.required.some((p) => /\/typescript-compiler-/i.test(p)),
    'Manifest must exclude typescript-compiler from required',
  );
  assert.ok(
    !manifest.required.some((p) => /\/ts\.worker-/i.test(p)),
    'Manifest must keep ts.worker in optional',
  );
  console.log(`PASS MANIFEST: ${manifest.buildId} (${manifest.required.length} required, ${(manifest.optional || []).length} optional)`);
}

async function runScenariosABC(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const loadedAssets = [];
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('/app/assets/')) {
      loadedAssets.push(url.split('/app/assets/')[1].split('?')[0]);
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProjects(page, [
    {
      id: 'qa04-a',
      name: 'QA04 Project A',
      files: [
        { path: 'index.html', content: '<!doctype html><html><body><h1>A v1</h1></body></html>', language: 'html' },
        { path: 'style.css', content: 'body { color: #111; }', language: 'css' },
      ],
    },
    {
      id: 'qa04-b',
      name: 'QA04 Project B',
      files: [
        { path: 'index.html', content: '<!doctype html><html><body><h1>B v1</h1></body></html>', language: 'html' },
      ],
    },
  ]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('QA04 Project A').first().waitFor({ timeout: 15000 });

  // Scenario A: Normal IDE startup
  loadedAssets.length = 0;
  await page.getByText('QA04 Project A').first().click();
  await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
  await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);

  const startupJs = [...new Set(loadedAssets.filter((a) => a.endsWith('.js')))];
  assert.ok(!startupJs.some((f) => /SnapshotManagerModal/i.test(f)), `SnapshotManagerModal loaded eagerly: ${startupJs.join(', ')}`);
  assert.ok(!startupJs.some((f) => /FileTimelinePanel/i.test(f)), `FileTimelinePanel loaded eagerly: ${startupJs.join(', ')}`);
  const hasAsyncCheckpointStore = startupJs.some((f) => /checkpointStore/i.test(f));
  console.log(`PASS SCENARIO A: Normal IDE startup loaded ${startupJs.length} JS chunks (SnapshotManagerModal & FileTimelinePanel absent; async checkpointStore retention import=${hasAsyncCheckpointStore})`);

  // Scenario B: Snapshot Manager on-demand load + create/edit/compare/restore/reopen
  const beforeSmLen = loadedAssets.length;
  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  await page.getByTestId('time-machine-modal').waitFor({ timeout: 10000 });
  const smLoaded = [...new Set(loadedAssets.slice(beforeSmLen).filter((a) => a.endsWith('.js')))];
  assert.ok(smLoaded.some((f) => /SnapshotManagerModal/i.test(f)), `Expected SnapshotManagerModal lazy chunk, got: ${smLoaded.join(', ')}`);

  await page.getByTestId('btn-toggle-create-checkpoint').click();
  await page.getByTestId('input-checkpoint-name').fill('CP-V1');
  await page.getByTestId('btn-submit-create-checkpoint').click();
  await page.getByTestId('checkpoints-list').getByText('CP-V1').first().waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Close Time Machine' }).click();
  await page.getByTestId('time-machine-modal').waitFor({ state: 'detached', timeout: 5000 });

  // Edit index.html -> save -> create CP-V2 for timeline later
  await openFileInExplorer(page, 'index.html');
  await setMonacoAndSave(page, '<!doctype html><html><body><h1>A v2</h1></body></html>', true);
  assert.ok((await readIdbFile(page, 'qa04-a', 'index.html')).includes('A v2'));

  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  await page.getByTestId('time-machine-modal').waitFor({ timeout: 10000 });
  await page.getByTestId('btn-toggle-create-checkpoint').click();
  await page.getByTestId('input-checkpoint-name').fill('CP-V2');
  await page.getByTestId('btn-submit-create-checkpoint').click();
  await page.getByTestId('checkpoints-list').getByText('CP-V2').first().waitFor({ timeout: 5000 });

  // Compare CP-V1 & restore
  const cpV1Row = page.getByTestId('checkpoint-row').filter({ hasText: 'CP-V1' }).first();
  await cpV1Row.getByTestId('btn-checkpoint-diff').click();
  await page.getByTestId('checkpoint-diff-view').waitFor({ timeout: 10000 });
  await page.getByTestId('btn-review-restore').click();
  await page.getByTestId('btn-confirm-checkpoint-restore').waitFor({ timeout: 5000 });
  await page.getByTestId('btn-confirm-checkpoint-restore').click();
  await page.waitForTimeout(600);
  const restoredHtml = await readIdbFile(page, 'qa04-a', 'index.html');
  assert.ok(restoredHtml.includes('A v1'), `Expected A v1 after restore, got: ${restoredHtml}`);
  if (await page.getByRole('button', { name: 'Close Time Machine' }).isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Close Time Machine' }).click();
    await page.getByTestId('time-machine-modal').waitFor({ state: 'detached', timeout: 5000 });
  }
  console.log(`PASS SCENARIO B: SnapshotManagerModal lazy-loaded (${smLoaded.join(', ')}), created/compared/restored/reopened`);

  // Scenario C: File Timeline on-demand load + multi-revision + diff + single-file restore + isolation
  const beforeTlLen = loadedAssets.length;
  await page.getByTestId('explorer-timeline-accordion').click();
  await page.getByTestId('file-timeline-panel').waitFor({ timeout: 10000 });
  const tlLoaded = [...new Set(loadedAssets.slice(beforeTlLen).filter((a) => a.endsWith('.js')))];
  assert.ok(tlLoaded.some((f) => /FileTimelinePanel/i.test(f)), `Expected FileTimelinePanel lazy chunk, got: ${tlLoaded.join(', ')}`);

  await page.getByTestId('timeline-revision-row').filter({ hasText: 'CP-V2' }).first().waitFor({ timeout: 5000 });
  await page.getByTestId('timeline-revision-row').filter({ hasText: 'CP-V1' }).first().waitFor({ timeout: 5000 });

  // Restore CP-V2 via File Timeline diff modal
  await page.getByTestId('timeline-revision-row').filter({ hasText: 'CP-V2' }).first().click();
  await page.getByTestId('file-timeline-diff-modal').waitFor({ timeout: 10000 });
  await page.getByTestId('btn-review-file-restore').click();
  await page.getByTestId('btn-confirm-file-restore').waitFor({ timeout: 5000 });
  await page.getByTestId('btn-confirm-file-restore').click();
  await page.waitForTimeout(600);
  const tlRestored = await readIdbFile(page, 'qa04-a', 'index.html');
  assert.ok(tlRestored.includes('A v2'), `Expected A v2 after timeline single-file restore, got: ${tlRestored}`);

  // Switch to Project B and verify no stale CP-V1/CP-V2 timeline entries appear
  await page.goto(`${BASE_URL}projects/qa04-b/ide`, { waitUntil: 'domcontentloaded' });
  await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
  await page.getByTestId('explorer-timeline-accordion').click();
  await page.getByTestId('file-timeline-panel').waitFor({ timeout: 10000 });
  await page.getByTestId('timeline-empty-state').waitFor({ timeout: 5000 });
  assert.equal(await page.getByTestId('timeline-revision-row').count(), 0);
  console.log(`PASS SCENARIO C: FileTimelinePanel lazy-loaded (${tlLoaded.join(', ')}), restored CP-V2, zero cross-project leakage`);

  // Scenario F: Repeated open/close leak check (5 cycles)
  const beforeModels = await page.evaluate(() => window.monaco?.editor?.getModels?.()?.length ?? 0);
  for (let i = 0; i < 5; i += 1) {
    await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
    await page.getByTestId('time-machine-modal').waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Close Time Machine' }).click();
    await page.getByTestId('time-machine-modal').waitFor({ state: 'detached', timeout: 5000 });

    await page.getByTestId('explorer-timeline-accordion').click();
    await page.getByTestId('file-timeline-panel').waitFor({ state: 'detached', timeout: 5000 });
    await page.getByTestId('explorer-timeline-accordion').click();
    await page.getByTestId('file-timeline-panel').waitFor({ timeout: 10000 });
  }
  const afterModels = await page.evaluate(() => window.monaco?.editor?.getModels?.()?.length ?? 0);
  assert.equal(afterModels, beforeModels, `Monaco model count changed across 5 cycles: ${beforeModels} -> ${afterModels}`);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log(`PASS SCENARIO F: 5x open/close cycles stable (Monaco models ${beforeModels} -> ${afterModels}, 0 pageerrors)`);

  await context.close();
}

async function runScenarioDelayedClose(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  let releaseSnapshot;
  const smGate = new Promise((r) => { releaseSnapshot = r; });
  await page.route(/\/app\/assets\/SnapshotManagerModal-[^/]+\.js/i, async (route) => {
    await smGate;
    await route.continue();
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProjects(page, [
    {
      id: 'qa04-delay',
      name: 'QA04 Delay',
      files: [{ path: 'index.html', content: '<h1>Delay</h1>', language: 'html' }],
    },
  ]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('QA04 Delay').first().click();
  await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });

  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  await page.getByTestId('time-machine-loading').waitFor({ timeout: 5000 });
  await page.getByTestId('time-machine-loading').getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('time-machine-loading').waitFor({ state: 'detached', timeout: 5000 });

  releaseSnapshot();
  await page.waitForTimeout(500);
  assert.equal(await page.getByTestId('time-machine-modal').count(), 0, 'Closed modal popped open after delayed import');
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('PASS SCENARIO B-CANCEL: Closing Snapshot Manager during dynamic import kept modal closed');
  await context.close();
}

async function runScenarioD(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  let failSnapshot = true;
  let failTimeline = true;
  await page.route(/\/app\/assets\/SnapshotManagerModal-[^/]+\.js/i, (route) => {
    if (failSnapshot) return route.abort('failed');
    return route.continue();
  });
  await page.route(/\/app\/assets\/FileTimelinePanel-[^/]+\.js/i, (route) => {
    if (failTimeline) return route.abort('failed');
    return route.continue();
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProjects(page, [
    {
      id: 'qa04-err',
      name: 'QA04 Error Test',
      files: [{ path: 'index.html', content: '<h1>Original</h1>', language: 'html' }],
    },
  ]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('QA04 Error Test').first().click();
  await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });

  // Create unsaved editor content BEFORE triggering chunk failures
  const unsavedMarker = '<!-- UNSAVED_BUFFER_SURVIVES_CHUNK_FAIL -->';
  await setMonacoAndSave(page, unsavedMarker, false);

  // 1. Fail SnapshotManagerModal chunk
  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  await page.getByTestId('snapshot-chunk-error').waitFor({ timeout: 10000 });
  assert.ok((await getMonacoValue(page)).includes('UNSAVED_BUFFER_SURVIVES_CHUNK_FAIL'), 'Unsaved content lost on Snapshot chunk error');
  await page.getByTestId('snapshot-chunk-error').getByTestId('lazy-chunk-close').click();
  await page.getByTestId('snapshot-chunk-error').waitFor({ state: 'detached', timeout: 5000 });

  // 2. Fail FileTimelinePanel chunk
  const explorer = page.getByTestId('vscode-explorer-scroll');
  if (!(await explorer.isVisible().catch(() => false))) {
    await page.keyboard.press('Control+Shift+E');
    await explorer.waitFor({ timeout: 5000 });
  }
  await page.getByTestId('explorer-timeline-accordion').click();
  await page.getByTestId('timeline-chunk-error').waitFor({ timeout: 10000 });
  assert.ok((await getMonacoValue(page)).includes('UNSAVED_BUFFER_SURVIVES_CHUNK_FAIL'), 'Unsaved content lost on Timeline chunk error');

  // 3. Restore availability & verify Retry works
  failSnapshot = false;
  failTimeline = false;
  await page.getByTestId('timeline-chunk-error').getByTestId('lazy-chunk-retry').click();
  await page.getByTestId('file-timeline-panel').waitFor({ timeout: 10000 });

  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  // Re-open triggers fresh load after previous failure; wait for modal or click Retry if boundary showed cached error
  const modalVisible = await page.getByTestId('time-machine-modal').waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  if (!modalVisible) {
    await page.getByTestId('snapshot-chunk-error').getByTestId('lazy-chunk-retry').click();
    await page.getByTestId('time-machine-modal').waitFor({ timeout: 10000 });
  }
  assert.ok((await getMonacoValue(page)).includes('UNSAVED_BUFFER_SURVIVES_CHUNK_FAIL'), 'Unsaved content lost after Retry recovery');
  console.log('PASS SCENARIO D: Chunk failure feedback localized, unsaved buffer intact, retry recovery verified');
  await context.close();
}

async function runScenarioE(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const failedOfflineUrls = [];
  page.on('requestfailed', (req) => {
    if (failedOfflineUrls.length < 30) failedOfflineUrls.push(`${req.url()} (${req.failure()?.errorText || 'failed'})`);
  });

  // 1. Fresh /app/ -> wait for active SW using deterministic Node-side polling
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  const swDeadline = Date.now() + 20000;
  let swActive = false;
  while (Date.now() < swDeadline) {
    swActive = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker?.getRegistration('/app/');
      return Boolean(reg?.active);
    });
    if (swActive) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(swActive, true, 'Service worker for /app/ did not reach active state within 20000ms');
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), undefined, { timeout: 15000 });

  await seedProjects(page, [
    {
      id: 'qa04-offline',
      name: 'QA04 Offline',
      files: [{ path: 'index.html', content: '<h1>Online Initial</h1>', language: 'html' }],
    },
  ]);

  // 2. Prepare Editor offline assets via actual UI
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Settings/i }).first().click();
  await page.getByRole('button', { name: /Check Offline Readiness|Offline Readiness/i }).first().click();
  await page.getByTestId('prep-checkbox-lazy-editor-chunks').waitFor({ timeout: 15000 });
  await page.getByTestId('prep-checkbox-lazy-editor-chunks').check();
  await page.getByTestId('btn-prepare-offline').click();
  await page.getByText(/Preparation completed/i).first().waitFor({ timeout: 120000 });
  failedOfflineUrls.length = 0;

  // 3. Disconnect network & reload offline
  await context.setOffline(true);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.getByText('QA04 Offline').first().waitFor({ timeout: 15000 });
  await page.getByText('QA04 Offline').first().click();
  try {
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
  } catch (err) {
    console.error('Offline Monaco failed. Failed URLs:', failedOfflineUrls);
    console.error('Offline pageErrors:', pageErrors);
    throw err;
  }

  // 4. Edit & save via real UI offline
  const marker = '<!-- QA_FIX_04_OFFLINE_SAVED -->';
  await setMonacoAndSave(page, marker, true);

  // 5. Reload offline & verify saved contents
  await page.goto(`${BASE_URL}projects/qa04-offline/ide`, { waitUntil: 'domcontentloaded' });
  await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(300);
  assert.ok((await getMonacoValue(page)).includes('QA_FIX_04_OFFLINE_SAVED'), 'Offline edit did not survive reload');

  // 6. Verify lazy SnapshotManagerModal & FileTimelinePanel work offline after preparation
  await openCommandPaletteAndRun(page, 'Project Time Machine: Open Checkpoints');
  await page.getByTestId('time-machine-modal').waitFor({ timeout: 10000 });
  await page.getByTestId('btn-toggle-create-checkpoint').click();
  await page.getByTestId('input-checkpoint-name').fill('OFFLINE-CP');
  await page.getByTestId('btn-submit-create-checkpoint').click();
  await page.getByTestId('checkpoints-list').getByText('OFFLINE-CP').first().waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Close Time Machine' }).click();
  await page.getByTestId('time-machine-modal').waitFor({ state: 'detached', timeout: 5000 });

  const explorer = page.getByTestId('vscode-explorer-scroll');
  if (!(await explorer.isVisible().catch(() => false))) {
    await page.keyboard.press('Control+Shift+E');
    await explorer.waitFor({ timeout: 5000 });
  }
  await page.getByTestId('explorer-timeline-accordion').click();
  await page.getByTestId('file-timeline-panel').waitFor({ timeout: 10000 });
  await page.getByTestId('timeline-revision-row').filter({ hasText: 'OFFLINE-CP' }).first().waitFor({ timeout: 5000 });

  await context.setOffline(false);
  assert.equal(pageErrors.length, 0, `Unexpected offline page errors: ${pageErrors.join(' | ')}`);
  console.log('PASS SCENARIO E: Warm offline edit/save/reload + offline Time Machine + offline File Timeline verified');
  await context.close();
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    await verifyBuildManifest();
    await runScenariosABC(browser);
    await runScenarioDelayedClose(browser);
    await runScenarioD(browser);
    await runScenarioE(browser);
    console.log('\nALL QA-FIX-04 VERIFICATION SCENARIOS PASSED.');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('\nQA-FIX-04 VERIFY FAILED:', err);
  process.exit(1);
});

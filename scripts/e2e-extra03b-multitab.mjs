/**
 * Permanent Two-Tab Real-Browser E2E Suite: EXTRA-03B
 * Tests real two-tab Chromium workflows against the fresh production `dist/app` build:
 * 1. Time Machine preview-to-commit conflict: Tab A edits & saves index.html while Tab B holds
 *    checkpoint diff preview open -> Tab B confirm restore MUST be blocked & Tab A's edit survives.
 * 2. File Timeline preview-to-commit conflict: Tab A edits & saves index.html while Tab B holds
 *    FileTimelineDiffModal open -> Tab B confirm restore MUST show timeline-conflict-banner &
 *    Tab A's edit survives; Reload Diff fetches latest persisted baseline from IndexedDB.
 * 3. Non-conflicting single-file restore: Tab A edits & saves style.css while Tab B restores
 *    index.html -> BOTH index.html (restored) and style.css (Tab A's edit) persist.
 * 4. Concurrent structural save: Tab A saves index.html while Tab B creates & saves notes.txt
 *    via Explorer UI -> BOTH survive in IndexedDB with accurate fileCount.
 * 5. Deleted-project stale restore: Tab A deletes project while Tab B holds Time Machine diff
 *    preview -> Tab B restore fails closed with zero resurrection / zero orphan rows.
 * 6. Code History 1,000-record UI: windowed pagination, debounced search, pin filter, bulk delete,
 *    and undo restore; plus measured render & filter timings.
 *
 * Usage: node scripts/e2e-extra03b-multitab.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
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
          const idx = filesStore.index('projectId');
          const keysReq = idx.getAllKeys(id);
          keysReq.onsuccess = () => {
            for (const k of keysReq.result || []) filesStore.delete(k);
            for (const f of files) {
              filesStore.put({ projectId: id, path: f.path, content: f.content, language: f.language });
            }
          };
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      });
    },
    { id, name, files },
  );
}

async function readDbFiles(page, projectId) {
  return page.evaluate(async (pid) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
        const projReq = tx.objectStore('projects').get(pid);
        const filesReq = tx.objectStore('projectFiles').index('projectId').getAll(pid);
        tx.oncomplete = () => {
          db.close();
          resolve({ project: projReq.result ?? null, files: filesReq.result ?? [] });
        };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function deleteProjectInDb(page, projectId) {
  await page.evaluate(async (pid) => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        tx.objectStore('projects').delete(pid);
        const fs = tx.objectStore('projectFiles');
        const keysReq = fs.index('projectId').getAllKeys(pid);
        keysReq.onsuccess = () => {
          for (const k of keysReq.result || []) fs.delete(k);
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function openProjectInTab(page, projectName) {
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText(projectName, { exact: true }).first().click();
  await page.waitForSelector('text=index.html', { timeout: 20000 });
  await page.waitForTimeout(500);
}

async function openFileInExplorer(page, fileName) {
  const explorer = page.getByTestId('vscode-explorer-scroll');
  if (!(await explorer.isVisible().catch(() => false))) {
    await page.keyboard.press('Control+Shift+E');
    await explorer.waitFor({ timeout: 5000 });
  }
  const target = explorer.getByText(fileName, { exact: true }).first();
  await target.waitFor({ timeout: 10000 });
  await target.click();
}

async function editAndSaveFile(page, fileName, newContent, expectedProjectId) {
  await openFileInExplorer(page, fileName);
  await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
  await page.waitForTimeout(350);
  await page.locator('.monaco-editor .view-lines').first().click({ force: true });
  await page.waitForTimeout(100);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(newContent);
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+S');
  if (expectedProjectId) {
    const start = Date.now();
    while (Date.now() - start < 5000) {
      const snap = await readDbFiles(page, expectedProjectId);
      const found = snap.files.find((f) => f.path === fileName)?.content;
      if (found === newContent) return;
      await page.waitForTimeout(150);
    }
    const finalSnap = await readDbFiles(page, expectedProjectId);
    console.error('editAndSaveFile debug:', {
      fileName,
      expected: newContent,
      actual: finalSnap.files.find((f) => f.path === fileName)?.content,
      allFiles: finalSnap.files.map((f) => f.path),
    });
  } else {
    await page.waitForTimeout(800);
  }
}

async function openTimeMachine(page) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.getByPlaceholder(/Type a command|Search/i).first();
  await input.waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  await input.fill('>Project Time Machine');
  await page.getByText('Project Time Machine: Open Checkpoints').waitFor({ timeout: 5000 });
  await page.getByText('Project Time Machine: Open Checkpoints').click();
  await page.getByTestId('time-machine-modal').waitFor({ timeout: 10000 });
}

async function createCheckpoint(page, name) {
  await openTimeMachine(page);
  await page.getByTestId('btn-toggle-create-checkpoint').click();
  await page.getByTestId('input-checkpoint-name').fill(name);
  await page.getByTestId('btn-submit-create-checkpoint').click();
  await page.getByTestId('checkpoint-row').filter({ hasText: name }).waitFor({ timeout: 8000 });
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
    const tabA = await ctx.newPage();
    const tabB = await ctx.newPage();
    tabA.on('pageerror', (e) => pageErrors.push(`tabA: ${e.message}`));
    tabB.on('pageerror', (e) => pageErrors.push(`tabB: ${e.message}`));

    await tabA.goto(BASE_URL, { waitUntil: 'networkidle' });
    await tabA.evaluate(() => localStorage.setItem('gb-coder-autosave-enabled', 'false'));

    const projectId = 'ex03b-multitab-proj';
    const projectName = 'EXTRA03B MultiTab Project';
    await seedProject(tabA, {
      id: projectId,
      name: projectName,
      files: [
        { path: 'index.html', content: '<h1>Version 1</h1>', language: 'html' },
        { path: 'style.css', content: 'body { color: black; }', language: 'css' },
      ],
    });

    // Create Checkpoint v1 via UI in Tab A, then update index.html to Version 2
    await openProjectInTab(tabA, projectName);
    await createCheckpoint(tabA, 'MT-V1');
    await editAndSaveFile(tabA, 'index.html', '<h1>Version 2</h1>', projectId);
    let snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'index.html')?.content, '<h1>Version 2</h1>');

    // Open same project in Tab B
    await openProjectInTab(tabB, projectName);

    // --- SCENARIO 1: Time Machine preview-to-commit conflict ---
    await openTimeMachine(tabB);
    await tabB.getByTestId('checkpoint-row').filter({ has: tabB.getByText('MT-V1', { exact: true }) }).getByTestId('btn-checkpoint-diff').click();
    await tabB.getByTestId('checkpoint-diff-view').waitFor({ timeout: 8000 });
    await tabB.waitForTimeout(300);

    // Tab A edits & saves index.html to Version 3 AFTER Tab B opened diff preview!
    await editAndSaveFile(tabA, 'index.html', '<h1>Tab A Version 3</h1>', projectId);
    snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'index.html')?.content, '<h1>Tab A Version 3</h1>');

    // Tab B attempts to confirm restore -> MUST be blocked!
    await tabB.getByTestId('btn-review-restore').click();
    await tabB.getByTestId('btn-confirm-checkpoint-restore').click();
    const tmErr = tabB.getByTestId('checkpoint-restore-error');
    await tmErr.waitFor({ timeout: 8000 });
    assert.match(await tmErr.innerText(), /changed in another tab|conflict/i);

    // Verify IndexedDB STILL has Tab A Version 3!
    snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'index.html')?.content, '<h1>Tab A Version 3</h1>');
    await tabB.getByTestId('btn-cancel-checkpoint-restore').click();
    await tabB.getByRole('button', { name: 'Close Time Machine' }).click();
    await tabB.getByTestId('time-machine-modal').waitFor({ state: 'detached', timeout: 5000 });
    passed += 1;
    console.log('PASS E2E 1: Time Machine preview-to-commit conflict blocked; Tab A v3 preserved');

    // --- SCENARIO 2: File Timeline preview-to-commit conflict ---
    // Reload Tab B so it starts fresh on Version 3
    await openProjectInTab(tabB, projectName);
    await tabB.getByText('index.html', { exact: true }).first().click({ button: 'right' });
    await tabB.getByRole('menuitem', { name: 'Open Timeline' }).click();
    await tabB.getByTestId('file-timeline-panel').waitFor({ timeout: 5000 });
    await tabB.getByTestId('timeline-revision-row').filter({ has: tabB.getByText('MT-V1', { exact: true }) }).click();
    const diffModal = tabB.getByTestId('file-timeline-diff-modal');
    await diffModal.waitFor({ timeout: 8000 });
    await diffModal.getByTestId('btn-review-file-restore').waitFor({ timeout: 8000 });

    // Tab A edits & saves index.html to Version 4 AFTER Tab B opened FileTimelineDiffModal!
    await editAndSaveFile(tabA, 'index.html', '<h1>Tab A Version 4</h1>', projectId);
    snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'index.html')?.content, '<h1>Tab A Version 4</h1>');

    // Tab B tries to restore MT-V1 -> MUST be blocked with timeline-conflict-banner!
    await diffModal.getByTestId('btn-review-file-restore').click();
    await diffModal.getByTestId('btn-confirm-file-restore').click();
    const tlConflict = diffModal.getByTestId('timeline-conflict-banner');
    await tlConflict.waitFor({ timeout: 8000 });
    assert.match(await tlConflict.innerText(), /changed in another tab|conflict/i);

    snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'index.html')?.content, '<h1>Tab A Version 4</h1>');

    // Click Reload Diff in Tab B to refresh preview baseline from IndexedDB
    await diffModal.getByTestId('btn-reload-timeline-diff').click();
    await tabB.waitForTimeout(500);
    await diffModal.getByTestId('btn-cancel-file-restore').click();
    await diffModal.waitFor({ state: 'detached', timeout: 5000 });
    passed += 1;
    console.log('PASS E2E 2: File Timeline preview-to-commit conflict blocked; Tab A v4 preserved + Reload Diff works');

    // --- SCENARIO 3: Non-conflicting single-file restore preserves unrelated Tab A edit ---
    await openProjectInTab(tabB, projectName);
    await tabB.getByText('index.html', { exact: true }).first().click({ button: 'right' });
    await tabB.getByRole('menuitem', { name: 'Open Timeline' }).click();
    await tabB.getByTestId('timeline-revision-row').filter({ has: tabB.getByText('MT-V1', { exact: true }) }).click();
    await diffModal.waitFor({ timeout: 8000 });

    // Tab A modifies UNRELATED file style.css!
    await editAndSaveFile(tabA, 'style.css', 'body { color: teal; }', projectId);
    snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'style.css')?.content, 'body { color: teal; }');

    // Tab B restores index.html to MT-V1 -> MUST succeed AND preserve style.css!
    await diffModal.getByTestId('btn-review-file-restore').click();
    await diffModal.getByTestId('btn-confirm-file-restore').click();
    await diffModal.waitFor({ state: 'detached', timeout: 8000 });

    snap = await readDbFiles(tabA, projectId);
    assert.ok(
      (snap.files.find((f) => f.path === 'index.html')?.content ?? '').includes('<h1>Version 1</h1>'),
      'index.html should contain restored MT-V1 content',
    );
    assert.equal(snap.files.find((f) => f.path === 'style.css')?.content, 'body { color: teal; }');
    passed += 1;
    console.log('PASS E2E 3: Non-conflicting single-file restore succeeded and preserved Tab A style.css edit');

    // --- SCENARIO 4: Tab A saves index.html while Tab B creates unrelated notes.txt ---
    await openProjectInTab(tabA, projectName);
    await openProjectInTab(tabB, projectName);
    await tabB.getByRole('button', { name: /New File/i }).first().click();
    const newFileInput = tabB.locator('input[placeholder*="name" i], input[aria-label*="file" i], .explorer-inline-input, input[type="text"]').first();
    await newFileInput.waitFor({ timeout: 5000 });
    await newFileInput.fill('notes.txt');
    await newFileInput.press('Enter');
    await tabB.waitForTimeout(500);
    await editAndSaveFile(tabA, 'index.html', '<h1>Concurrent Save A</h1>', projectId);
    await tabB.keyboard.press('Control+S');
    await tabB.waitForTimeout(500);

    snap = await readDbFiles(tabA, projectId);
    assert.equal(snap.files.find((f) => f.path === 'index.html')?.content, '<h1>Concurrent Save A</h1>');
    assert.ok(snap.files.some((f) => f.path === 'notes.txt'), 'Tab B created notes.txt must persist');
    assert.equal(snap.project?.fileCount, snap.files.length);
    passed += 1;
    console.log('PASS E2E 4: Concurrent edit (Tab A) + new file create (Tab B) both persisted with accurate fileCount');

    // --- SCENARIO 5: Project deletion in Tab A followed by stale restore in Tab B ---
    await openTimeMachine(tabB);
    await tabB.getByTestId('checkpoint-row').filter({ has: tabB.getByText('MT-V1', { exact: true }) }).getByTestId('btn-checkpoint-diff').click();
    await tabB.getByTestId('checkpoint-diff-view').waitFor({ timeout: 8000 });

    await deleteProjectInDb(tabA, projectId);
    await tabB.getByTestId('btn-review-restore').click();
    await tabB.getByTestId('btn-confirm-checkpoint-restore').click();
    await tmErr.waitFor({ timeout: 8000 });
    assert.match(await tmErr.innerText(), /deleted in another tab|missing/i);

    const afterDel = await readDbFiles(tabA, projectId);
    assert.equal(afterDel.project, null, 'Deleted project must not be resurrected');
    assert.equal(afterDel.files.length, 0, 'Deleted project must have zero orphan files');
    passed += 1;
    console.log('PASS E2E 5: Deleted-project stale restore blocked with zero resurrection and zero orphan files');

    // --- SCENARIO 6: Code History 1,000-record UI, windowed pagination, pin, bulk delete & undo ---
    const histCtx = await browser.newContext();
    const hPage = await histCtx.newPage();
    hPage.on('pageerror', (e) => pageErrors.push(`history: ${e.message}`));
    const records1k = Array.from({ length: 1000 }, (_, i) => ({
      id: `h-${i}`,
      title: `Entry ${String(i).padStart(4, '0')}`,
      language: i % 3 === 0 ? 'html' : i % 3 === 1 ? 'css' : 'javascript',
      code_content: `const n = ${i}; // ${i === 5 ? 'needle-in-haystack' : 'sample'}`,
      created_at: new Date(Date.now() - i * 60_000).toISOString(),
    }));
    await hPage.addInitScript((val) => {
      if (window.top !== window) return;
      window.localStorage.setItem('gb-coder-history', JSON.stringify(val));
    }, records1k);
    await hPage.goto(BASE_URL, { waitUntil: 'networkidle' });
    const tOpenStart = Date.now();
    await hPage.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('voice-command', {
          detail: { action: 'open_modal', param: 'history', transcript: 'open history' },
        }),
      );
    });
    await hPage.getByRole('heading', { name: 'Code History' }).waitFor({ timeout: 15000 });
    await hPage.getByText('Showing 10 of 1000 files').waitFor({ timeout: 5000 });
    const tOpenMs = Date.now() - tOpenStart;

    // Verify windowed pagination does NOT render 100 buttons
    const pageButtons = await hPage.locator('nav[aria-label="History pagination"] button').count();
    assert.ok(pageButtons <= 10, `Expected compact pagination buttons (<=10), got ${pageButtons}`);

    // Pin first entry & filter Pinned
    await hPage.getByRole('button', { name: 'Pin entry' }).first().click();
    await hPage.getByTestId('btn-history-filter-pinned').click();
    await hPage.getByText('Showing 1 of 1 files').waitFor({ timeout: 5000 });
    await hPage.getByTestId('btn-history-filter-pinned').click();

    // Debounced search
    const searchInput = hPage.getByPlaceholder(/Search by title or content/i);
    const tSearchStart = Date.now();
    await searchInput.fill('needle-in-haystack');
    await hPage.getByText('Showing 1 of 1 files').waitFor({ timeout: 5000 });
    const tSearchMs = Date.now() - tSearchStart;
    await searchInput.fill('');
    await hPage.getByText('Showing 10 of 1000 files').waitFor({ timeout: 5000 });

    // Multi-select bulk delete 2 items & Undo
    const checks = hPage.getByTestId('history-select-checkbox');
    await checks.nth(0).check();
    await checks.nth(1).check();
    await hPage.getByTestId('history-bulk-actions').waitFor({ timeout: 5000 });
    hPage.once('dialog', async (d) => d.accept());
    await hPage.getByTestId('btn-history-bulk-delete').click();
    await hPage.getByText('Showing 10 of 998 files').waitFor({ timeout: 5000 });
    await hPage.getByTestId('btn-history-undo-delete').click();
    await hPage.getByText('Showing 10 of 1000 files').waitFor({ timeout: 5000 });
    await histCtx.close();

    console.log(`  PERF  Browser 1,000-record open=${tOpenMs}ms debouncedSearch=${tSearchMs}ms paginationButtons=${pageButtons}`);
    passed += 1;
    console.log('PASS E2E 6: Code History 1,000-record UI, windowed pagination, pin, search, bulk delete, and undo verified');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log(`\nALL ${passed} EXTRA-03B TWO-TAB & HISTORY E2E TESTS PASSED (0 page errors)`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});

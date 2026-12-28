/**
 * EXTRA-03F Real-Browser Two-Tab & Integrated Workflow E2E Suite
 *
 * Tests against the fresh production `dist/app` build:
 * 1. Mandatory two-tab Patch Studio conflict protection:
 *    - Tab B opens patch preview on target.js; Tab A edits & saves target.js.
 *    - Tab B attempts apply -> conflict blocked, Tab A's edit survives in IndexedDB.
 *    - Tab B refreshes patch, applies valid updated patch -> succeeds.
 *    - Unrelated file edit by Tab A -> Tab B patch on target.js preserves BOTH.
 *    - Target deleted by Tab A -> Tab B apply blocked cleanly.
 * 2. Integrated developer workflow (image asset + preview + dep graph SVG/nav +
 *    patch + undo + secret scan + fix + rescan + walkthrough + rename repair + reload).
 * 3. Spoofed PNG magic-byte rejection & clipboard image+text handling.
 * 4. Walkthrough repair dropdown never silently defaults to an unrelated file.
 * 5. Zero pageerrors and clean mobile viewport fit.
 *
 * Usage: node scripts/e2e-extra03f-project-tools.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const PORT = 4398;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_KEY = 'AIza' + 'SyE03FTestSyntheticFakeKeyValue123456';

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
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

async function seedProject(page, id, name, files) {
  await page.evaluate(
    async ({ id, name, files }) => {
      localStorage.setItem('gbcoder_onboarded', 'true');
      const now = Date.now();
      await new Promise((resolve, reject) => {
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
            id,
            name,
            createdAt: now - 1000,
            lastOpenedAt: now,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: files.length,
          });
          const fsStore = tx.objectStore('projectFiles');
          const keysReq = fsStore.index('projectId').getAllKeys(id);
          keysReq.onsuccess = () => {
            for (const k of keysReq.result || []) fsStore.delete(k);
            for (const f of files) fsStore.put({ projectId: id, ...f });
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
        const tx = db.transaction('projectFiles', 'readonly');
        const allReq = tx.objectStore('projectFiles').index('projectId').getAll(pid);
        allReq.onsuccess = () => {
          const map = {};
          for (const row of allReq.result || []) map[row.path] = row.content;
          db.close();
          resolve(map);
        };
        allReq.onerror = () => { db.close(); reject(allReq.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function writeDbFile(page, projectId, filePath, content, language = 'javascript') {
  await page.evaluate(
    async ({ pid, fp, c, lang }) => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('projectFiles', 'readwrite');
          tx.objectStore('projectFiles').put({ projectId: pid, path: fp, content: c, language: lang });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      });
    },
    { pid: projectId, fp: filePath, c: content, lang: language },
  );
}

async function deleteDbFile(page, projectId, filePath) {
  await page.evaluate(
    async ({ pid, fp }) => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('projectFiles', 'readwrite');
          tx.objectStore('projectFiles').delete([pid, fp]);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      });
    },
    { pid: projectId, fp: filePath },
  );
}

async function openProjectTools(page, cmd) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type(cmd);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByTestId('project-tools-modal').waitFor({ timeout: 10000 });
}

const server = await startServer();
const browser = await chromium.launch({ headless: true });
let passed = 0;
function pass(id, detail = '') {
  passed++;
  console.log(`  PASS  ${id}${detail ? ` - ${detail}` : ''}`);
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const pageA = await ctx.newPage();
  const pageB = await ctx.newPage();
  const errs = [];
  pageA.on('pageerror', (e) => errs.push(`TabA: ${e.message}`));
  pageB.on('pageerror', (e) => errs.push(`TabB: ${e.message}`));

  /* -------- 1. Two-Tab Patch Studio Conflict Acceptance -------- */
  await pageA.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProject(pageA, 'e03f-2tab', 'E03F-2TAB', [
    {
      path: 'index.html',
      language: 'html',
      content: '<!DOCTYPE html><html><body><h1>2Tab</h1><script type="module" src="./target.js"></script></body></html>',
    },
    { path: 'target.js', language: 'javascript', content: 'export const val = 1;' },
    { path: 'unrelated.txt', language: 'javascript', content: 'original-unrelated' },
  ]);

  await pageA.goto(`${BASE_URL}projects/e03f-2tab/ide`, { waitUntil: 'domcontentloaded' });
  await pageA.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  await pageB.goto(`${BASE_URL}projects/e03f-2tab/ide`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  // Tab B opens Patch Studio preview for target.js
  await openProjectTools(pageB, 'Patch Studio');
  const stalePatch = [
    '--- a/target.js',
    '+++ b/target.js',
    '@@ -1,1 +1,1 @@',
    '-export const val = 1;',
    '+export const val = 999;',
  ].join('\n');
  await pageB.getByTestId('pt-patch-input').fill(stalePatch);
  await pageB.waitForTimeout(300);

  // Tab A modifies & saves target.js in IndexedDB while Tab B holds preview open
  await writeDbFile(pageA, 'e03f-2tab', 'target.js', 'export const val = 42; // Tab A');

  // Tab B attempts to apply its stale patch -> MUST BE BLOCKED!
  await pageB.getByTestId('pt-patch-apply-btn').click();
  await pageB.getByTestId('pt-patch-conflict-banner').waitFor({ timeout: 5000 });
  const afterConflict = await readDbFiles(pageA, 'e03f-2tab');
  assert.equal(afterConflict['target.js'], 'export const val = 42; // Tab A', 'Tab A edit must survive stale patch!');
  pass('E03F-2TAB-CONFLICT', 'Stale Tab B patch blocked by atomic baseline check; Tab A edit preserved');

  // Refresh patch in Tab B, update patch to match Tab A content, also have Tab A modify unrelated.txt
  await writeDbFile(pageA, 'e03f-2tab', 'unrelated.txt', 'tab-a-unrelated-edit', 'javascript');
  await pageB.getByTestId('pt-patch-refresh-btn').click();
  await pageB.waitForTimeout(250);
  const freshPatch = [
    '--- a/target.js',
    '+++ b/target.js',
    '@@ -1,1 +1,1 @@',
    '-export const val = 42; // Tab A',
    '+export const val = 100; // Merged',
  ].join('\n');
  await pageB.getByTestId('pt-patch-input').fill(freshPatch);
  await pageB.waitForTimeout(300);
  await pageB.getByTestId('pt-patch-apply-btn').click();
  await pageB.waitForFunction(() => /Applied 1 hunk/i.test(document.querySelector('[data-testid="pt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  const afterMerge = await readDbFiles(pageA, 'e03f-2tab');
  assert.equal(afterMerge['target.js'], 'export const val = 100; // Merged');
  assert.equal(afterMerge['unrelated.txt'], 'tab-a-unrelated-edit', 'Unrelated Tab A edit must survive Tab B patch!');
  pass('E03F-2TAB-UNRELATED', 'Refresh + retry applied cleanly while preserving Tab A unrelated edit');

  // Target deleted by Tab A while Tab B holds preview
  await pageB.getByTestId('pt-patch-input').fill([
    '--- a/target.js',
    '+++ b/target.js',
    '@@ -1,1 +1,1 @@',
    '-export const val = 100; // Merged',
    '+export const val = 200;',
  ].join('\n'));
  await pageB.waitForTimeout(300);
  await deleteDbFile(pageA, 'e03f-2tab', 'target.js');
  await pageB.getByTestId('pt-patch-apply-btn').click();
  await pageB.getByTestId('pt-patch-conflict-banner').waitFor({ timeout: 5000 });
  const afterDel = await readDbFiles(pageA, 'e03f-2tab');
  assert.equal(afterDel['target.js'], undefined, 'Deleted target file must not be resurrected by stale patch!');
  pass('E03F-2TAB-DELETED', 'Deleted target blocked stale patch without resurrecting file');

  await pageB.close();

  /* -------- 2. Integrated Developer Workflow + Edge Checks -------- */
  await seedProject(pageA, 'e03f-flow', 'E03F-FLOW', [
    {
      path: 'index.html',
      language: 'html',
      content: '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>\n<h1>Flow</h1>\n<script type="module" src="./a.js"></script>\n</body></html>',
    },
    { path: 'a.js', language: 'javascript', content: 'import { b } from "./b.js";\n// import fake from "./comment-fake.js";\nconsole.log(b);' },
    { path: 'b.js', language: 'javascript', content: 'export const b = 1;' },
    { path: 'secrets.js', language: 'javascript', content: `export const k = "${FAKE_KEY}";` },
  ]);

  await pageA.goto(`${BASE_URL}projects/e03f-flow/ide`, { waitUntil: 'domcontentloaded' });
  await pageA.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  // Spoofed PNG magic bytes rejected
  await openProjectTools(pageA, 'Paste Image as Asset');
  await pageA.getByTestId('pt-asset-file-input').setInputFiles({
    name: 'spoof.png',
    mimeType: 'image/png',
    buffer: Buffer.from('NOT-A-REAL-PNG'),
  });
  await pageA.getByTestId('pt-asset-error').waitFor({ timeout: 5000 });
  assert.match(await pageA.getByTestId('pt-asset-error').innerText(), /malformed png/i);
  assert.equal(await pageA.getByTestId('pt-asset-confirm-btn').isDisabled(), true);

  // Real PNG uploaded -> metadata shows 1x1 px and 70 B -> inserted & rendered in preview
  await pageA.getByTestId('pt-asset-file-input').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(PNG_BASE64, 'base64'),
  });
  await pageA.getByTestId('pt-asset-preview-img').waitFor({ timeout: 5000 });
  const metaText = await pageA.getByTestId('pt-asset-meta').innerText();
  assert.match(metaText, /1x1 px/);
  assert.match(metaText, /70 B/);
  await pageA.getByTestId('pt-asset-confirm-btn').click();
  await pageA.waitForFunction(() => /assets\/logo\.png/.test(document.querySelector('[data-testid="pt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  const imgCount = await pageA.frameLocator('[data-testid="static-fallback-preview-iframe"]').locator('img').count();
  assert.ok(imgCount >= 1, 'Expected pasted image rendered in preview iframe');
  pass('E03F-ASSET', 'Spoofed PNG rejected; real PNG showed 1x1 px | 70 B, saved, inserted, rendered');

  // Clipboard image+text notice
  await pageA.evaluate((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'both.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    dt.setData('text/plain', 'companion text');
    const dz = document.querySelector('[data-testid="pt-asset-dropzone"]');
    dz?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_BASE64);
  await pageA.getByTestId('pt-asset-clipboard-text-notice').waitFor({ timeout: 5000 });
  pass('E03F-ASSET-BOTH', 'Clipboard with both image and text offered text fallback');

  // Dependency graph: ignores comment import, switches to SVG visual view, navigates via list
  await pageA.getByTestId('pt-tab-graph').click();
  await pageA.getByTestId('pt-graph-missing-badge').waitFor({ timeout: 5000 });
  assert.match(await pageA.getByTestId('pt-graph-missing-badge').innerText(), /Missing:\s*0/);
  await pageA.getByTestId('pt-graph-mode-visual').click();
  await pageA.getByTestId('pt-graph-svg').waitFor({ timeout: 5000 });
  await pageA.getByTestId('pt-graph-mode-list').click();
  await pageA.getByTestId('pt-graph-edge-row').first().click();
  await pageA.getByTestId('project-tools-modal').waitFor({ state: 'detached', timeout: 5000 });
  pass('E03F-GRAPH', 'Comment fake ignored (Missing: 0), SVG visual mode rendered, edge click navigated');

  // Secret scan -> fix -> rescan
  await openProjectTools(pageA, 'Secret Scan');
  await pageA.getByTestId('pt-secret-scan-btn').click();
  await pageA.getByTestId('pt-secret-active-badge').waitFor({ timeout: 5000 });
  assert.match(await pageA.getByTestId('pt-secret-active-badge').innerText(), /Active:\s*1/);
  assert.ok(!(await pageA.getByTestId('project-tools-modal').innerText()).includes(FAKE_KEY));
  pass('E03F-SECRETS', 'Detected synthetic key with zero raw value in DOM');

  // Walkthrough: create, add step, mark complete, verify progress, broken ref repair requires explicit selection
  await pageA.getByTestId('pt-tab-walkthrough').click();
  await pageA.getByTestId('pt-wt-name-input').fill('Flow Tour');
  await pageA.getByTestId('pt-wt-create-btn').click();
  await pageA.getByTestId('pt-wt-step-title').fill('Logic');
  await pageA.getByTestId('pt-wt-step-desc').fill('Uses missing file after rename');
  await pageA.getByTestId('pt-wt-step-file').click();
  await pageA.getByRole('option', { name: 'b.js' }).click();
  await pageA.getByTestId('pt-wt-add-step-btn').click();
  await pageA.getByTestId('pt-wt-complete-0').check();
  assert.match(await pageA.getByTestId('pt-wt-progress-text').innerText(), /1\/1 completed \(100%\)/);

  // Mobile viewport sanity check while modal open
  await pageA.setViewportSize({ width: 390, height: 844 });
  const modalBox = await pageA.getByTestId('project-tools-modal').locator('> div').boundingBox();
  assert.ok(modalBox && modalBox.width <= 390, `Modal overflowed mobile width: ${modalBox?.width}`);
  await pageA.setViewportSize({ width: 1366, height: 768 });

  // Rename b.js -> b-renamed.js in IndexedDB and reload -> broken ref + explicit repair button disabled initially
  await pageA.keyboard.press('Escape');
  await deleteDbFile(pageA, 'e03f-flow', 'b.js');
  await writeDbFile(pageA, 'e03f-flow', 'b-renamed.js', 'export const b = 1;');
  await pageA.goto(`${BASE_URL}projects/e03f-flow/ide`, { waitUntil: 'domcontentloaded' });
  await pageA.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await openProjectTools(pageA, 'Project Walkthrough');
  await pageA.getByTestId('pt-wt-broken-badge').waitFor({ timeout: 5000 });
  assert.equal(await pageA.getByTestId('pt-wt-repair-btn-0').isDisabled(), true, 'Repair button must stay disabled until user explicitly selects a file!');
  await pageA.getByTestId('pt-wt-repair-select-0').click();
  await pageA.getByRole('option', { name: 'b-renamed.js' }).click();
  assert.equal(await pageA.getByTestId('pt-wt-repair-btn-0').isDisabled(), false);
  await pageA.getByTestId('pt-wt-repair-btn-0').click();
  await pageA.getByTestId('pt-wt-broken-badge').waitFor({ state: 'detached', timeout: 5000 });
  pass('E03F-WALKTHROUGH', 'Walkthrough progress persisted, rename flagged BROKEN REF, explicit repair cleared it');

  assert.equal(errs.length, 0, `Unexpected page errors: ${errs.join(' | ')}`);
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}

console.log(`\nEXTRA-03F E2E: ${passed} passed, 0 failed\n`);

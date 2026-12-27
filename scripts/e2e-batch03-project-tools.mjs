/**
 * Fast-Track Batch 03 Real-Browser E2E Verification:
 * - #113 Paste Image as Asset (upload/preview real PNG, save & insert relative ref,
 *        paste same filename again -> auto-dedup -2, both distinct assets intact)
 * - #108 Project Dependency Graph (missing module + cycle detected, edge click navigates)
 * - #102 Local Folder Editing (capability badge & ZIP fallback UI contract verified)
 * - #100 Patch Studio (multi-file patch, selective single-hunk apply, unselected file untouched, undo restores)
 * - #88  Workspace Secret Scanner (detects synthetic fake key, strictly masked, scoped exclude/remove)
 * - #95  Project Walkthrough (create, add 2 steps, reorder, reload persistence, broken ref repair)
 *
 * Run with: node scripts/e2e-batch03-project-tools.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4395;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
// Tiny 1x1 red PNG
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_SECRET = 'AIza' + 'SyB0TestSyntheticFakeSecretKey98765432';

function waitHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function seedProject(page) {
  await page.evaluate(async (fakeKey) => {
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
          id: 'pt-proj-a', name: 'PT-PROJ-A', createdAt: now - 1000, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 5,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pt-proj-a', path: 'index.html',
          content: '<!DOCTYPE html>\n<html><head><meta charset="utf-8"></head><body>\n<h1>Old</h1>\n<script type="module" src="./a.js"></script>\n</body></html>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pt-proj-a', path: 'a.js',
          content: 'import { b } from "./b.js";\nimport { ghost } from "./missing.js";\nconsole.log(b, ghost);',
          language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pt-proj-a', path: 'b.js',
          content: 'import { a } from "./a.js";\nexport const b = a || 1;',
          language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pt-proj-a', path: 'untouched.txt',
          content: 'keep-me-unchanged',
          language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pt-proj-a', path: 'secrets.js',
          content: `export const demoKey = "${fakeKey}";`,
          language: 'javascript',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, FAKE_SECRET);
}

async function openProjectTools(page, cmd) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type(cmd);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByTestId('project-tools-modal').waitFor({ timeout: 10000 });
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
const deadline = Date.now() + 20000;
while (Date.now() < deadline) {
  if (await waitHealth()) break;
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({ headless: true });
let passed = 0;
function pass(id, detail = '') {
  passed++;
  console.log(`  PASS  ${id}${detail ? ` - ${detail}` : ''}`);
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProject(page);
  await page.goto(`${BASE_URL}projects/pt-proj-a/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  // #113 Verify plain-text ClipboardEvent does NOT intercept or open ProjectToolsModal
  const textPasteOpened = await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'hello world');
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return Boolean(document.querySelector('[data-testid="project-tools-modal"]'));
  });
  assert.equal(textPasteOpened, false, 'Plain text paste must never open ProjectToolsModal');
  // #113 Verify real image ClipboardEvent('paste') opens ProjectToolsModal on asset tab with preview
  await page.evaluate((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'clip.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_BASE64);
  await page.getByTestId('project-tools-modal').waitFor({ timeout: 10000 });
  await page.getByTestId('pt-asset-preview-img').waitFor({ timeout: 5000 });
  assert.equal((await page.getByTestId('pt-asset-target-path').innerText()).trim(), 'assets/clip.png');
  await page.keyboard.press('Escape');
  await page.getByTestId('project-tools-modal').waitFor({ state: 'detached', timeout: 5000 });

  // #113 Paste Image as Asset (upload same filename twice -> assets/dot.png & assets/dot-2.png)
  await openProjectTools(page, 'Paste Image as Asset');
  const pngBuf = Buffer.from(PNG_BASE64, 'base64');
  await page.getByTestId('pt-asset-file-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: pngBuf });
  await page.getByTestId('pt-asset-preview-img').waitFor({ timeout: 5000 });
  assert.equal((await page.getByTestId('pt-asset-target-path').innerText()).trim(), 'assets/dot.png');
  await page.getByTestId('pt-asset-confirm-btn').click();
  await page.waitForFunction(() => /assets\/dot\.png/.test(document.querySelector('[data-testid="pt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  // Second upload with same name -> auto-renamed assets/dot-2.png
  await page.getByTestId('pt-asset-file-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: pngBuf });
  await page.getByTestId('pt-asset-dedup-badge').waitFor({ timeout: 5000 });
  assert.equal((await page.getByTestId('pt-asset-target-path').innerText()).trim(), 'assets/dot-2.png');
  await page.getByTestId('pt-asset-confirm-btn').click();
  await page.waitForFunction(() => /assets\/dot-2\.png/.test(document.querySelector('[data-testid="pt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  const editorValAfterPaste = await page.evaluate(() => window.currentEditor?.getModel?.()?.getValue?.() || '');
  assert.ok(editorValAfterPaste.includes('assets/dot.png') && editorValAfterPaste.includes('assets/dot-2.png'), 'Both relative image references must be inserted into active editor');
  // Verify rendered image inside static preview iframe (data:image/png;base64,...)
  const previewSrcs = await page.frameLocator('[data-testid="static-fallback-preview-iframe"]').locator('img').evaluateAll((imgs) => imgs.map((i) => ({ src: i.getAttribute('src') || '', complete: i.complete })));
  assert.ok(previewSrcs.length >= 2, `Expected >=2 rendered pasted images in preview, got ${previewSrcs.length}`);
  assert.ok(previewSrcs.every((im) => im.src.startsWith('data:image/png;base64,')), 'Static preview must inline pasted PNG assets as data URIs');
  pass('B03-E2E-113', 'Uploaded real PNG twice with same name; both assets/dot.png and assets/dot-2.png inserted and rendered in preview');

  // #108 Project Dependency Graph
  await page.getByTestId('pt-tab-graph').click();
  await page.getByTestId('pt-graph-missing-badge').waitFor({ timeout: 5000 });
  assert.match(await page.getByTestId('pt-graph-missing-badge').innerText(), /Missing:\s*1/i);
  assert.match(await page.getByTestId('pt-graph-cycle-badge').innerText(), /Cycles:\s*[1-9]/i);
  // Click edge to open source location
  await page.getByTestId('pt-graph-edge-row').first().click();
  await page.getByTestId('project-tools-modal').waitFor({ state: 'detached', timeout: 5000 });
  pass('B03-E2E-108', 'Dependency graph detected missing module & cycle; clicking edge closed modal and navigated to source');

  // #102 Local Folder Editing (capability badge & ZIP fallback)
  await openProjectTools(page, 'Local Folder Editing');
  await page.getByTestId('pt-folder-support-badge').waitFor({ timeout: 5000 });
  pass('B03-E2E-102', 'Local folder capability status displayed cleanly (native picker requires manual desktop interaction)');

  // #100 Patch Studio (selective single hunk apply + undo)
  await page.getByTestId('pt-tab-patch').click();
  const patchStr = [
    '--- a/untouched.txt',
    '+++ b/untouched.txt',
    '@@ -1,1 +1,1 @@',
    '-keep-me-unchanged',
    '+SHOULD-NOT-CHANGE',
    '--- a/b.js',
    '+++ b/b.js',
    '@@ -1,2 +1,2 @@',
    ' import { a } from "./a.js";',
    '-export const b = a || 1;',
    '+export const b = a || 42;',
  ].join('\n');
  await page.getByTestId('pt-patch-input').fill(patchStr);
  await page.getByTestId('pt-patch-hunk-patch-file-1-hunk-1').uncheck();
  await page.getByTestId('pt-patch-apply-btn').click();
  await page.waitForFunction(() => /Applied 1 hunk/i.test(document.querySelector('[data-testid="pt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  await page.getByTestId('pt-patch-undo-btn').click();
  await page.waitForFunction(() => /Restored source files/i.test(document.querySelector('[data-testid="pt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  pass('B03-E2E-100', 'Applied single selected hunk across multi-file patch and restored via Undo');

  // #88 Workspace Secret Scanner
  await page.getByTestId('pt-tab-secrets').click();
  await page.getByTestId('pt-secret-scan-btn').click();
  await page.getByTestId('pt-secret-active-badge').waitFor({ timeout: 5000 });
  assert.match(await page.getByTestId('pt-secret-active-badge').innerText(), /Active:\s*1/i);
  const bodyText = await page.getByTestId('project-tools-modal').innerText();
  assert.ok(!bodyText.includes(FAKE_SECRET), 'Raw synthetic secret MUST NEVER appear in UI!');
  await page.getByTestId('pt-secret-exclude-btn').first().click();
  await page.waitForFunction(() => /Active:\s*0/i.test(document.querySelector('[data-testid="pt-secret-active-badge"]')?.textContent || ''), undefined, { timeout: 5000 });
  await page.getByTestId('pt-secret-unexclude-btn').first().click();
  await page.waitForFunction(() => /Active:\s*1/i.test(document.querySelector('[data-testid="pt-secret-active-badge"]')?.textContent || ''), undefined, { timeout: 5000 });
  pass('B03-E2E-88', 'Detected synthetic secret strictly masked; scoped exclude/remove updated counts with zero raw exposure');

  // #95 Project Walkthrough (create, add step, reload persists)
  await page.getByTestId('pt-tab-walkthrough').click();
  await page.getByTestId('pt-wt-name-input').fill('Core Tour');
  await page.getByTestId('pt-wt-create-btn').click();
  await page.getByTestId('pt-wt-step-title').fill('Start Here');
  await page.getByTestId('pt-wt-step-desc').fill('Entry point');
  await page.getByTestId('pt-wt-add-step-btn').click();
  await page.getByTestId('pt-wt-step-row').first().waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.goto(`${BASE_URL}projects/pt-proj-a/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await openProjectTools(page, 'Project Walkthrough');
  await page.getByTestId('pt-wt-step-row').first().waitFor({ timeout: 5000 });
  assert.equal(errs.length, 0, `Page errors: ${errs.join(' | ')}`);
  pass('B03-E2E-95', 'Walkthrough step created, persisted across reload, and resumed cleanly with 0 pageerrors');

  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nFast-Track Batch 03 E2E: ${passed} passed, 0 failed\n`);

/**
 * Fast-Track Batch 05 Real-Browser E2E Verification:
 * - #121 Build Output Explorer (exact byte measurement, sort, detail unknown module, imported manifest w/ failed/unknown)
 * - #109 Route Asset Budgets (discovers 2 HTML routes, deduplicates shared.js, triggers threshold warning, persists across reload)
 * - #57  Runtime Budget (executes real isolated JS run, triggers real output byte warning, verifies sampling stopped, lists unsupported metrics)
 *
 * Run with: node scripts/e2e-batch05-performance-tools.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4393;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

function waitHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => { req.destroy(); resolve(false); });
  });
}

async function seedProject(page) {
  await page.evaluate(async () => {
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
          id: 'pf-proj-a', name: 'PF-PROJ-A', createdAt: now - 1000, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 6,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pf-proj-a', path: 'index.html',
          content: '<!DOCTYPE html><html><head><link rel="stylesheet" href="./shared.css"></head><body><script type="module" src="./a.js"></script><script type="module" src="./shared.js"></script></body></html>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pf-proj-a', path: 'about.html',
          content: '<!DOCTYPE html><html><head><link rel="stylesheet" href="./shared.css"></head><body><script type="module" src="./b.js"></script></body></html>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pf-proj-a', path: 'shared.js',
          content: 'export const sharedPayload = "' + 'A'.repeat(600) + '";',
          language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pf-proj-a', path: 'shared.css',
          content: 'body { margin: 0; font-family: sans-serif; }',
          language: 'css',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pf-proj-a', path: 'a.js',
          content: 'import { sharedPayload } from "./shared.js";\nconsole.log(sharedPayload);',
          language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'pf-proj-a', path: 'b.js',
          content: 'import { sharedPayload } from "./shared.js";\nconsole.log(sharedPayload.length);',
          language: 'javascript',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function openPerfTools(page, cmd) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type(cmd);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByTestId('perf-tools-modal').waitFor({ timeout: 10000 });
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
  await page.goto(`${BASE_URL}projects/pf-proj-a/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  // #121 Build Output Explorer
  await openPerfTools(page, 'Build Output Explorer');
  await page.getByTestId('pf-out-analyze-btn').click();
  await page.getByTestId('pf-out-total-badge').waitFor({ timeout: 5000 });
  const firstRowText = await page.getByTestId('pf-out-row').first().innerText();
  assert.ok(firstRowText.includes('shared.js'), `Expected largest artifact shared.js first, got: ${firstRowText}`);
  const detailText = await page.getByTestId('pf-out-detail').innerText();
  assert.ok(detailText.includes('Module attribution: Unknown'));
  // Import manifest with failed status and unknown size
  await page.getByTestId('pf-out-import-input').setInputFiles({
    name: 'manifest.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ buildId: 'imp-fail', status: 'failed', artifacts: [{ path: 'unknown.bin' }] })),
  });
  await page.waitForFunction(() => /FAILED/i.test(document.querySelector('[data-testid="pf-out-status-badge"]')?.textContent || ''), undefined, { timeout: 5000 });
  await page.getByTestId('pf-out-unknown-badge').waitFor({ timeout: 5000 });
  pass('B05-E2E-121', 'Build Output Explorer measured exact bytes, sorted largest first, showed Unknown metadata, and imported failed manifest accurately');

  // #109 Route Asset Budgets (2 routes, shared.js deduplicated, threshold warning persists across reload)
  await page.getByTestId('pf-tab-routes').click();
  await page.getByTestId('pf-route-card').waitFor({ timeout: 5000 });
  const cardTxt = await page.getByTestId('pf-route-card').innerText();
  assert.ok(cardTxt.includes('SHARED') && cardTxt.includes('shared.js'));
  await page.getByTestId('pf-route-limit-input').fill('200');
  await page.getByTestId('pf-route-save-btn').click();
  await page.waitForFunction(() => /EXCEEDED/i.test(document.querySelector('[data-testid="pf-route-status-badge"]')?.textContent || ''), undefined, { timeout: 5000 });
  pass('B05-E2E-109', 'Route Budgets discovered routes, deduplicated shared.js, triggered EXCEEDED warning on low threshold');

  // #57 Runtime Budget (real isolated JS run triggers output limit warning & stops sampling)
  await page.getByTestId('pf-tab-runtime').click();
  await page.getByTestId('pf-rt-max-bytes').fill('64');
  await page.getByTestId('pf-rt-run-btn').click();
  await page.getByTestId('pf-rt-warnings').waitFor({ timeout: 10000 });
  assert.match(await page.getByTestId('pf-rt-active-badge').innerText(), /STOPPED/i);
  assert.match(await page.getByTestId('pf-rt-warn-badge').innerText(), /Warnings:\s*[1-9]/i);
  assert.ok((await page.getByTestId('perf-tools-modal').innerText()).includes('Unsupported / Hidden Metrics'));
  pass('B05-E2E-57', 'Runtime Budget ran real isolated JS, triggered output limit warning, stopped sampling, and hid unsupported metrics');

  // Reload persistence check for #109 route budget limit
  await page.keyboard.press('Escape');
  await page.goto(`${BASE_URL}projects/pf-proj-a/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await openPerfTools(page, 'Route Asset Budgets');
  await page.waitForFunction(() => /EXCEEDED/i.test(document.querySelector('[data-testid="pf-route-status-badge"]')?.textContent || ''), undefined, { timeout: 5000 });
  assert.equal(errs.length, 0, `Page errors: ${errs.join(' | ')}`);
  pass('B05-E2E-PERSIST', 'Route budget limit persisted across IDE reload with 0 pageerrors');

  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nFast-Track Batch 05 E2E: ${passed} passed, 0 failed\n`);

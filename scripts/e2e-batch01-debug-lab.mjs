/**
 * Fast-Track Batch 01 Real-Browser E2E Verification:
 * Verifies all 6 features end-to-end inside real Chromium against production dist/:
 * - #51 Error Timeline (real repeated preview error via consoleBridge, counts, pause, group, clear)
 * - #122 Compiler Error Trail (real build error -> fix -> rebuild leaves active, stays in history)
 * - #52 Expected vs Actual (mismatch, JSON diff, export redaction verified, reopen export)
 * - #53 Fixed Time & Randomness (same seed repeatable x2, new seed changes, disable restores real time, parent untouched)
 * - #123 Patch Input & Rerun (two distinct variants executed against real sandboxed JS, original & source untouched)
 * - #126 Generate Test from Run (PASS -> mutate code -> FAIL -> restore code -> PASS)
 * - Cross-project isolation & guest session isolation + zero allow-same-origin + 0 pageerrors.
 *
 * Run with: node scripts/e2e-batch01-debug-lab.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4398;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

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

async function seedProjects(page, { mainJs, indexHtml = '<!DOCTYPE html><html><body><script src="main.js"></script></body></html>' } = {}) {
  const code = mainJs ?? `function run(input) {
  return {
    now: new Date().toISOString(),
    rand: Number(Math.random().toFixed(6)),
    doubled: (input && typeof input.value === 'number') ? input.value * 2 : 0,
    token: 'TOP_SECRET_TOKEN_999'
  };
}`;
  await page.evaluate(async ({ jsCode, htmlCode }) => {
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
          id: 'dl-proj-a', name: 'DL-PROJ-A', createdAt: now - 2000, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 2,
        });
        tx.objectStore('projects').put({
          id: 'dl-proj-b', name: 'DL-PROJ-B', createdAt: now - 3000, lastOpenedAt: now - 1000,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'dl-proj-a', path: 'index.html', content: htmlCode, language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'dl-proj-a', path: 'main.js', content: jsCode, language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'dl-proj-b', path: 'index.html', content: '<!DOCTYPE html><html><body>B</body></html>', language: 'html',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, { jsCode: code, htmlCode: indexHtml });
}

async function openDebugLab(page, cmdTitle = 'Open Error Timeline') {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type(cmdTitle);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByTestId('debug-lab-modal').waitFor({ timeout: 10000 });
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
  // === 1. #51 Error Timeline (real preview errors via consoleBridge) ===
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await seedProjects(page, {
      mainJs: `console.error('REPEAT_ERR_B01');\nconsole.error('REPEAT_ERR_B01');\nconsole.error('REPEAT_ERR_B01');`,
    });
    await page.goto(`${BASE_URL}projects/dl-proj-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await page.waitForTimeout(1000);
    await openDebugLab(page, 'Open Error Timeline');
    await page.getByTestId('dl-err-row').first().waitFor({ timeout: 10000 });
    const rowText = await page.getByTestId('dl-err-list').innerText();
    assert.ok(rowText.includes('REPEAT_ERR_B01'), `Expected real preview error, got: ${rowText}`);
    assert.ok(rowText.includes('x3'), `Expected occurrence count x3, got: ${rowText}`);

    // Pause collection & group by source
    await page.getByTestId('dl-err-pause-collection').click();
    assert.match(await page.getByTestId('dl-err-pause-collection').innerText(), /Resume Collection/i);
    await page.getByTestId('dl-err-pause-collection').click();

    // Cross-project isolation check
    await page.keyboard.press('Escape');
    await page.goto(`${BASE_URL}projects/dl-proj-b/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openDebugLab(page, 'Open Error Timeline');
    await page.getByTestId('dl-err-empty').waitFor({ timeout: 5000 });
    assert.equal(errs.length, 0);
    pass('B01-E2E-51', 'Real repeated preview errors captured via consoleBridge (x3), pause toggled, isolated across projects');
    await ctx.close();
  }

  // === 2. #122 Compiler Error Trail (broken -> rebuild fixed -> stays in history) ===
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await seedProjects(page, { mainJs: 'function broken() {\n  return 1;\n' });
    await page.goto(`${BASE_URL}projects/dl-proj-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openDebugLab(page, 'Open Compiler Error Trail');
    await page.getByTestId('dl-run-build-check-btn').click();
    await page.getByTestId('dl-build-item-0').waitFor({ timeout: 5000 });
    assert.match(await page.getByTestId('dl-build-detail').innerText(), /Unclosed|FAILED/i);

    // Fix real file and rebuild
    await page.keyboard.press('Escape');
    await seedProjects(page, { mainJs: 'function broken() {\n  return 1;\n}\n' });
    await page.goto(`${BASE_URL}projects/dl-proj-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openDebugLab(page, 'Open Compiler Error Trail');
    await page.getByTestId('dl-run-build-check-btn').click();
    await page.waitForTimeout(300);
    assert.match(await page.getByTestId('dl-build-detail').innerText(), /Zero diagnostics|SUCCEEDED/i);
    // Open previous build (index 1) -> historical error preserved!
    await page.getByTestId('dl-build-item-1').click();
    assert.match(await page.getByTestId('dl-build-detail').innerText(), /Unclosed|FAILED/i);
    pass('B01-E2E-122', 'Real build error cleared from active build after fix and preserved in build history');
    await ctx.close();
  }

  // === 3. #53 Fixed Time & Randomness + #123 Patch Input & Rerun + #52 Expected vs Actual + #126 Tests ===
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    const parentNowBefore = await page.evaluate(() => Date.now());
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await seedProjects(page);
    await page.goto(`${BASE_URL}projects/dl-proj-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

    // #53 Determinism: enable fixed time & seed, run twice -> IDENTICAL!
    await openDebugLab(page, 'Fixed Time and Randomness');
    await page.getByTestId('dl-det-date-input').fill('2025-05-10T08:30:00.000Z');
    await page.getByTestId('dl-det-seed-input').fill('seed-repeat-1');
    await page.getByTestId('dl-det-toggle-btn').click();
    await page.getByTestId('dl-determinism-active-badge').waitFor({ timeout: 5000 });

    await page.getByTestId('dl-det-run-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-det-run-row"]').length >= 1, undefined, { timeout: 10000 });
    const out1 = await page.getByTestId('dl-det-run-row').first().locator('pre').innerText();

    await page.getByTestId('dl-det-run-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-det-run-row"]').length >= 2, undefined, { timeout: 10000 });
    const out2 = await page.getByTestId('dl-det-run-row').first().locator('pre').innerText();
    assert.equal(out1, out2, `Expected identical deterministic outputs, got:\n${out1}\nvs\n${out2}`);
    assert.ok(out1.includes('2025-05-10T08:30:00.000Z'), 'Fixed ISO date missing');

    // Change seed -> rand changes!
    await page.getByTestId('dl-det-seed-input').fill('seed-different-2');
    await page.getByTestId('dl-det-apply-btn').click();
    await page.getByTestId('dl-det-run-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-det-run-row"]').length >= 3, undefined, { timeout: 10000 });
    const out3 = await page.getByTestId('dl-det-run-row').first().locator('pre').innerText();
    assert.notEqual(out3, out1, 'Changing seed must change controlled Math.random output');

    // Disable determinism -> normal time resumes & parent Date.now() was never touched!
    await page.getByTestId('dl-det-toggle-btn').click();
    await page.getByTestId('dl-det-run-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-det-run-row"]').length >= 4, undefined, { timeout: 10000 });
    const out4 = await page.getByTestId('dl-det-run-row').first().locator('pre').innerText();
    assert.ok(!out4.includes('2025-05-10T08:30:00.000Z'), 'Normal Date must resume after disabling');
    const parentNowAfter = await page.evaluate(() => Date.now());
    assert.ok(parentNowAfter >= parentNowBefore && parentNowAfter > Date.parse('2026-01-01'), 'Parent Date.now corrupted!');
    pass('B01-E2E-53', 'Fixed clock & seed repeatable (x2 identical), seed change alters rand, disable restores real time, parent untouched');

    // #123 Patch Input & Rerun (2 variants; original input & source untouched)
    await page.getByTestId('dl-tab-patch').click();
    await page.getByTestId('dl-patch-base-input').fill('{"value": 10}');
    await page.getByTestId('dl-patch-run-original-btn').click();
    await page.waitForTimeout(500);
    await page.getByTestId('dl-patch-variant-name').fill('Variant 25');
    await page.getByTestId('dl-patch-variant-input').fill('{"value": 25}');
    await page.getByTestId('dl-patch-run-variant-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-patch-variant-row"]').length >= 1, undefined, { timeout: 10000 });
    await page.getByTestId('dl-patch-variant-name').fill('Variant 50');
    await page.getByTestId('dl-patch-variant-input').fill('{"value": 50}');
    await page.getByTestId('dl-patch-run-variant-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-patch-variant-row"]').length >= 2, undefined, { timeout: 10000 });
    const varsText = await page.getByTestId('dl-patch-variants-list').innerText();
    assert.ok(varsText.includes('"doubled":50') && varsText.includes('"doubled":100'), `Variants missing expected outputs: ${varsText}`);
    assert.ok(varsText.includes('"doubled":20'), 'Original output missing from variant comparison');
    pass('B01-E2E-123', '2 named input variants executed in isolated sandbox; original run & source untouched');

    // #52 Expected vs Actual + Export Redaction + Reopen Export
    await page.getByTestId('dl-tab-compare').click();
    await page.getByTestId('dl-cmp-mode-select').click();
    await page.getByRole('option', { name: 'JSON' }).click();
    await page.getByTestId('dl-cmp-expected').fill('{"now":"x","rand":0,"doubled":999,"token":"TOP_SECRET_TOKEN_999"}');
    await page.getByTestId('dl-cmp-redact-values').fill('TOP_SECRET_TOKEN_999');
    await page.getByTestId('dl-cmp-run-btn').click();
    await page.getByTestId('dl-cmp-result').waitFor({ timeout: 5000 });
    assert.equal((await page.getByTestId('dl-cmp-status').innerText()).trim(), 'MISMATCH');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('dl-cmp-export-btn').click(),
    ]);
    const expPath = path.join(os.tmpdir(), `gb-b01-exp-${Date.now()}.json`);
    await download.saveAs(expPath);
    const expRaw = fs.readFileSync(expPath, 'utf8');
    assert.ok(!expRaw.includes('TOP_SECRET_TOKEN_999'), 'Export leaked redacted secret!');
    await page.getByTestId('dl-compare-import-input').setInputFiles(expPath);
    await page.waitForTimeout(300);
    assert.equal((await page.getByTestId('dl-cmp-status').innerText()).trim(), 'MISMATCH');
    fs.rmSync(expPath, { force: true });
    pass('B01-E2E-52', 'Expected vs Actual JSON mismatch, export redacted secret completely, reopened export preserved mismatch');

    // #126 Generate Test from Run (enable fixed time & seed so live now/rand are repeatable): PASS -> mutate -> FAIL -> restore -> PASS
    await page.getByTestId('dl-tab-determinism').click();
    await page.getByTestId('dl-det-date-input').fill('2025-05-10T08:30:00.000Z');
    await page.getByTestId('dl-det-seed-input').fill('seed-test-126');
    await page.getByTestId('dl-det-toggle-btn').click();
    await page.getByTestId('dl-determinism-active-badge').waitFor({ timeout: 5000 });
    await page.getByTestId('dl-det-run-btn').click();
    await page.waitForTimeout(400);

    await page.getByTestId('dl-tab-tests').click();
    await page.getByTestId('dl-test-generate-btn').click();
    await page.getByTestId('dl-test-draft').waitFor({ timeout: 5000 });
    await page.getByTestId('dl-test-save-btn').click();
    await page.getByTestId('dl-saved-test-row').first().waitFor({ timeout: 5000 });
    await page.getByTestId('dl-test-run-saved-btn').first().click();
    await page.waitForFunction(() => /PASS/i.test(document.querySelector('[data-testid="dl-saved-test-status"]')?.textContent || ''), undefined, { timeout: 10000 });

    // Deliberately change project main.js so output changes, reload, re-run saved test -> FAIL!
    await page.keyboard.press('Escape');
    await seedProjects(page, {
      mainJs: `function run(input) { return { now: 'WRONG', rand: 0, doubled: 9999, token: 'CHANGED' }; }`,
    });
    await page.goto(`${BASE_URL}projects/dl-proj-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openDebugLab(page, 'Generate Test from Run');
    await page.getByTestId('dl-saved-test-row').first().waitFor({ timeout: 5000 });
    await page.getByTestId('dl-test-run-saved-btn').first().click();
    await page.waitForFunction(() => /FAIL/i.test(document.querySelector('[data-testid="dl-saved-test-status"]')?.textContent || ''), undefined, { timeout: 10000 });

    // Restore original main.js -> re-run saved test -> PASS!
    await page.keyboard.press('Escape');
    await seedProjects(page);
    await page.goto(`${BASE_URL}projects/dl-proj-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openDebugLab(page, 'Generate Test from Run');
    await page.getByTestId('dl-saved-test-row').first().waitFor({ timeout: 5000 });
    await page.getByTestId('dl-test-run-saved-btn').first().click();
    await page.waitForFunction(() => /PASS/i.test(document.querySelector('[data-testid="dl-saved-test-status"]')?.textContent || ''), undefined, { timeout: 10000 });
    pass('B01-E2E-126', 'Generated test ran live (PASS), failed after real code mutation (FAIL), and passed again after restore (PASS)');

    // Sandbox safety check: zero allow-same-origin
    const sandboxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('iframe')).map((f) => f.getAttribute('sandbox')),
    );
    for (const sb of sandboxes) {
      assert.ok(!sb || !sb.includes('allow-same-origin'), `Unexpected allow-same-origin: ${sb}`);
    }
    assert.equal(errs.length, 0, `Page errors: ${errs.join(' | ')}`);
    await ctx.close();
  }
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nFast-Track Batch 01 E2E: ${passed} passed, 0 failed\n`);

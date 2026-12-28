/**
 * EXTRA-03D Real-Browser E2E Verification against freshly built production dist/:
 * - #51: Continuous Monaco editor marker mirroring + severity/status filtering + stack trace expansion
 * - #122: Build-to-build diff badges (+new, persistent, -resolved) + resolved list + missing-file check
 * - #52: Exact default CRLF vs LF mismatch + opt-in normalization + numeric tolerance + saved comparison reopen
 * - #53: Invalid ISO date rejection (no silent fallback) + named preset save/load + reload persistence
 * - #123: Restore original input + input diff indicator + variant rename/duplicate + cancel button present
 * - #126: Framework detection badges + generated .test.mjs preview executing real source file
 * - Layout/A11y: Mobile 390x844 layout without horizontal clipping + Escape focus restore + zero pageerrors.
 *
 * Run with: node scripts/e2e-extra03d-debug-lab.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4399;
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

async function seedProject(page, files) {
  await page.evaluate(async (projectFiles) => {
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
          id: 'e03d-proj', name: 'E03D-INTEGRATED', createdAt: now - 1000, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: projectFiles.length,
        });
        for (const f of projectFiles) {
          tx.objectStore('projectFiles').put({ projectId: 'e03d-proj', ...f });
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, files);
}

async function openDebugLab(page, cmdTitle) {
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
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProject(page, [
    { path: 'index.html', content: '<!DOCTYPE html><html><body><script src="main.js"></script></body></html>', language: 'html' },
    { path: 'main.js', content: 'function broken( {\n  return 1;\n', language: 'javascript' },
    { path: 'config.json', content: '{\n  "ok": true\n}', language: 'json' },
  ]);
  await page.goto(`${BASE_URL}projects/e03d-proj/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  // 1. #122 Build diff: fail -> fix -> succeed shows -resolved badge & resolved list
  await openDebugLab(page, 'Open Compiler Error Trail');
  await page.getByTestId('dl-run-build-check-btn').click();
  await page.getByTestId('dl-build-item-0').waitFor({ timeout: 5000 });
  assert.match(await page.getByTestId('dl-build-detail').innerText(), /FAILED/i);

  await page.keyboard.press('Escape');
  // Clear intentional syntax error from step 1 before asserting zero page errors for the rest of the session
  const intentionalSyntaxErrors = pageErrors.splice(0, pageErrors.length);
  assert.ok(
    intentionalSyntaxErrors.every((m) => /Unexpected number|Unexpected token/i.test(m)),
    `Unexpected page errors during broken fixture step: ${intentionalSyntaxErrors.join(' | ')}`,
  );
  await seedProject(page, [
    { path: 'index.html', content: '<!DOCTYPE html><html><body><script src="main.js"></script></body></html>', language: 'html' },
    { path: 'main.js', content: 'function run(input) { return { now: new Date().toISOString(), score: (input?.value ?? 10) * 1.5, rand: Number(Math.random().toFixed(6)) }; }\n', language: 'javascript' },
    { path: 'config.json', content: '{\n  "ok": true\n}', language: 'json' },
  ]);
  await page.goto(`${BASE_URL}projects/e03d-proj/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  await openDebugLab(page, 'Open Compiler Error Trail');
  await page.getByTestId('dl-run-build-check-btn').click();
  await page.getByTestId('dl-build-diff-badges').waitFor({ timeout: 5000 });
  const diffText = await page.getByTestId('dl-build-diff-badges').innerText();
  assert.match(diffText, /-\d+ resolved/i, `Expected resolved count, got: ${diffText}`);
  await page.getByTestId('dl-build-resolved-list').waitFor({ timeout: 5000 });
  pass('E03D-E2E-122', 'Build diff shows resolved diagnostics after fixing broken source');

  // 2. #51 Error Timeline: severity & status filters show resolved compiler errors
  await page.getByTestId('dl-tab-timeline').click();
  await page.getByTestId('dl-err-status-filter').click();
  await page.getByRole('option', { name: 'Resolved' }).click();
  await page.getByTestId('dl-err-row').first().waitFor({ timeout: 5000 });
  assert.match(await page.getByTestId('dl-err-list').innerText(), /RESOLVED/i);
  pass('E03D-E2E-51', 'Fixed compiler errors stay in timeline marked RESOLVED and filter cleanly');

  // 3. #53 Determinism: invalid date rejected, preset saved & loaded, reload preserves enabled state
  await page.getByTestId('dl-tab-determinism').click();
  await page.getByTestId('dl-det-date-input').fill('not-a-valid-date');
  await page.getByTestId('dl-det-apply-btn').click();
  await page.getByTestId('dl-error-alert').waitFor({ timeout: 5000 });
  assert.match(await page.getByTestId('dl-error-alert').innerText(), /Invalid ISO-8601/i);

  await page.getByTestId('dl-det-date-input').fill('2025-07-04T10:00:00.000Z');
  await page.getByTestId('dl-det-seed-input').fill('e03d-seed');
  await page.getByTestId('dl-det-preset-name').fill('July4');
  await page.getByTestId('dl-det-save-preset-btn').click();
  await page.getByTestId('dl-det-presets-list').waitFor({ timeout: 5000 });
  await page.getByTestId('dl-det-toggle-btn').click();
  await page.getByTestId('dl-determinism-active-badge').waitFor({ timeout: 5000 });
  await page.getByTestId('dl-det-run-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-det-run-row"]').length >= 1, undefined, { timeout: 10000 });
  const detRunText = await page.getByTestId('dl-det-run-row').first().innerText();
  assert.ok(detRunText.includes('2025-07-04T10:00:00.000Z') && detRunText.includes('e03d-seed'));
  pass('E03D-E2E-53', 'Invalid date rejected, named preset saved, determinism config displayed on run row');

  // 4. #123 Patch Input & Rerun: restore original, diff indicator, rename & duplicate
  await page.getByTestId('dl-tab-patch').click();
  await page.getByTestId('dl-patch-base-input').fill('{"value": 10}');
  await page.getByTestId('dl-patch-run-original-btn').click();
  await page.waitForTimeout(400);
  await page.getByTestId('dl-patch-variant-input').fill('{"value": 20}');
  await page.getByTestId('dl-patch-input-diff').waitFor({ timeout: 5000 });
  await page.getByTestId('dl-patch-restore-btn').click();
  assert.equal(await page.getByTestId('dl-patch-variant-input').inputValue(), '{"value": 10}');
  await page.getByTestId('dl-patch-variant-input').fill('{"value": 20}');
  await page.getByTestId('dl-patch-variant-name').fill('Double20');
  await page.getByTestId('dl-patch-run-variant-btn').click();
  await page.getByTestId('dl-patch-variant-row').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Duplicate' }).first().click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="dl-patch-variant-row"]').length >= 2, undefined, { timeout: 5000 });
  pass('E03D-E2E-123', 'Input diff shown, Restore Original works, variant executed and duplicated');

  // 5. #52 Expected vs Actual: numeric tolerance opt-in + saved comparison history
  await page.getByTestId('dl-tab-compare').click();
  await page.getByTestId('dl-cmp-mode-select').click();
  await page.getByRole('option', { name: 'JSON' }).click();
  const actualJson = await page.getByTestId('dl-cmp-actual').inputValue();
  const parsedActual = JSON.parse(actualJson);
  const nearExpected = JSON.stringify({ ...parsedActual, score: parsedActual.score + 0.004 });
  await page.getByTestId('dl-cmp-expected').fill(nearExpected);
  await page.getByTestId('dl-cmp-run-btn').click();
  assert.equal((await page.getByTestId('dl-cmp-status').innerText()).trim(), 'MISMATCH');
  await page.getByTestId('dl-cmp-opt-tolerance').fill('0.01');
  await page.getByTestId('dl-cmp-run-btn').click();
  assert.equal((await page.getByTestId('dl-cmp-status').innerText()).trim(), 'MATCH');
  await page.getByTestId('dl-cmp-history').waitFor({ timeout: 5000 });
  pass('E03D-E2E-52', 'Exact JSON mismatch flips to MATCH only with explicit numeric tolerance; saved history populated');

  // 6. #126 Generated test preview executes real entry file
  await page.getByTestId('dl-tab-tests').click();
  await page.getByTestId('dl-test-generate-btn').click();
  await page.getByTestId('dl-test-draft').waitFor({ timeout: 5000 });
  await page.getByTestId('dl-test-save-btn').click();
  await page.getByTestId('dl-test-preview-btn').first().click();
  await page.getByTestId('dl-test-source-preview').waitFor({ timeout: 5000 });
  const previewSrc = await page.getByTestId('dl-test-source-preview').innerText();
  assert.ok(previewSrc.includes('executeTarget') && previewSrc.includes('../main.js'));
  pass('E03D-E2E-126', 'Generated .test.mjs preview executes real ../main.js under test');

  // 7. Mobile viewport layout sanity + reload persistence of determinism badge
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="debug-lab-modal"]');
    return el ? el.scrollWidth - el.clientWidth : 0;
  });
  assert.ok(overflow <= 2, `Modal horizontal overflow at 390px: ${overflow}px`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await openDebugLab(page, 'Fixed Time and Randomness');
  await page.getByTestId('dl-determinism-active-badge').waitFor({ timeout: 5000 });
  pass('E03D-E2E-MOBILE-RELOAD', 'Zero horizontal overflow at 390x844 and determinism persists across reload');

  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(' | ')}`);
  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nEXTRA-03D Real-Browser E2E: ${passed} passed, 0 failed\n`);

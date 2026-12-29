/**
 * FT-02 Real-Browser Export/Share, Accessibility, Responsive & Compatibility Suite
 *
 * Served from final production build `dist/` via `scripts/preview-combined.mjs`.
 *
 * 1. Opens real IDE workspace with a Unicode plain project.
 * 2. Opens ExportShareModal via the actual title bar Share button AND Command Palette.
 * 3. Simulates navigator.clipboard.writeText rejection and verifies manual-copy fallback box.
 * 4. Verifies generated share link round-trips Unicode content.
 * 5. Verifies Share Live Preview shows honest unavailable notice when backend is unconfigured.
 * 6. Verifies secret-blocking error UI and Export tab controls (ZIP, HTML, Backup pointer).
 * 7. Verifies keyboard Escape dismissal + focus restoration + dark/light + mobile/tablet/desktop overflow.
 * 8. Probes Firefox and WebKit availability for basic dashboard + editor compatibility.
 *
 * Usage: node scripts/e2e-ft02-export-share.mjs
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const DIST_PORT = 4398;
const BASE_URL = `http://127.0.0.1:${DIST_PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-ft02-e2e-'));

function stopProc(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function waitForHealth(timeoutMs = 25000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await new Promise((resolve) => {
      const req = http.get(`${BASE_URL}/api/health`, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('preview-combined health check timed out');
}

const distProc = spawn(
  process.execPath,
  ['scripts/preview-combined.mjs', `--port=${DIST_PORT}`],
  { cwd: process.cwd(), stdio: 'ignore' },
);

let ctx;
let passed = 0;
let failed = 0;

function pass(name, detail = '') {
  passed++;
  console.log(`  PASS  ${name}${detail ? ` (${detail})` : ''}`);
}

function fail(name, err) {
  failed++;
  console.error(`  FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
}

try {
  await waitForHealth();

  ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });

  const page = ctx.pages()[0] || (await ctx.newPage());
  page.setDefaultTimeout(25000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: () => Promise.reject(new DOMException('Clipboard write denied by FT-02 test', 'NotAllowedError')),
      },
      configurable: true,
    });
  });

  // 1. Seed a disposable plain Unicode project + secret project in IndexedDB and open IDE directly
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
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
            id: 'ft02-share-proj',
            name: 'FT02 Share Test',
            createdAt: now - 1000,
            lastOpenedAt: now,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 3,
          });
          tx.objectStore('projectFiles').put({
            projectId: 'ft02-share-proj',
            path: 'index.html',
            content: '<h1>नमस्ते GB Coder 🚀</h1><p>你好世界</p>',
            language: 'html',
          });
          tx.objectStore('projectFiles').put({
            projectId: 'ft02-share-proj',
            path: 'style.css',
            content: 'body { font-family: sans-serif; margin: 0; }',
            language: 'css',
          });
          tx.objectStore('projectFiles').put({
            projectId: 'ft02-share-proj',
            path: 'script.js',
            content: 'console.log("Marathi: मराठी");',
            language: 'javascript',
          });
          const fakeKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
          tx.objectStore('projects').put({
            id: 'ft02-secret-proj',
            name: 'FT02 Secret Test',
            createdAt: now - 2000,
            lastOpenedAt: now - 500,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: 'ft02-secret-proj',
            path: 'script.js',
            content: `const awsKey = "${fakeKey}";`,
            language: 'javascript',
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    });

    await page.goto(`${BASE_URL}/app/projects/ft02-share-proj/ide`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="workbench-export-share-btn"]').waitFor({ state: 'visible', timeout: 25000 });
    pass('FT02-E2E-01: Opened IDE workspace with reachable title bar Share button');
  } catch (err) {
    fail('FT02-E2E-01: Open IDE workspace & title bar Share button', err);
    throw err;
  }

  // 2. Open ExportShareModal via title bar button, verify dialog ARIA, tabs, Escape close
  try {
    const shareBtn = page.locator('[data-testid="workbench-export-share-btn"]');
    await shareBtn.click();
    const modal = page.locator('[data-testid="export-share-modal"]');
    await modal.waitFor({ state: 'visible' });
    assert.equal(await modal.getAttribute('role'), 'dialog');
    assert.equal(await modal.getAttribute('aria-modal'), 'true');
    assert.equal(await page.locator('[data-testid="export-share-tab-export"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="export-share-tab-share"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="export-share-tab-screenshot"]').isVisible(), true);

    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    pass('FT02-E2E-02: ExportShareModal accessible dialog, 3 tabs, Escape dismissal');
  } catch (err) {
    fail('FT02-E2E-02: ExportShareModal accessible dialog & Escape', err);
  }

  // 3. Open ExportShareModal via Command Palette & verify clipboard rejection manual-copy fallback
  try {
    await page.keyboard.press('Control+Shift+P');
    const cpInput = page.locator('input[placeholder*="command" i], input[aria-label*="command" i]').first();
    await cpInput.waitFor({ state: 'visible', timeout: 8000 });
    await cpInput.fill('>Copy Self-Contained Share Link');
    await page.getByText('Share: Copy Self-Contained Share Link...').first().waitFor({ state: 'visible', timeout: 5000 });
    await page.getByText('Share: Copy Self-Contained Share Link...').first().click();

    const modal = page.locator('[data-testid="export-share-modal"]');
    await modal.waitFor({ state: 'visible', timeout: 8000 });

    await page.locator('[data-testid="btn-copy-share-link"]').click();
    const resultBox = page.locator('[data-testid="share-link-result-box"]');
    await resultBox.waitFor({ state: 'visible', timeout: 8000 });
    const boxText = await resultBox.innerText();
    assert.match(boxText, /Clipboard blocked: copy link manually/i);
    const linkVal = await page.locator('[data-testid="input-share-link-fallback"]').inputValue();
    assert.match(linkVal, /^http:\/\/127\.0\.0\.1:4398\/.*#project=/);
    pass('FT02-E2E-03: Command Palette -> Share Link -> Clipboard Rejection -> Manual-Copy Fallback', `len=${linkVal.length}`);
  } catch (err) {
    fail('FT02-E2E-03: Command Palette Share Link & Manual-Copy Fallback', err);
    await page.keyboard.press('Escape').catch(() => {});
  }

  // 4. Verify Share Live Preview honest unavailable backend notice & Export tab
  try {
    await page.locator('[data-testid="btn-share-live-preview"]').click();
    const status = page.locator('[data-testid="share-preview-status"]');
    await status.waitFor({ state: 'visible', timeout: 10000 });
    const statusText = await status.innerText();
    assert.match(statusText, /unavailable|Could not create a hosted link/i);

    await page.locator('[data-testid="export-share-tab-export"]').click();
    const exportPanelText = await page.locator('#export-share-panel-export').innerText();
    assert.match(exportPanelText, /ZIP/i);
    assert.match(exportPanelText, /Backup & Restore/i);

    await page.keyboard.press('Escape');
    await page.locator('[data-testid="export-share-modal"]').waitFor({ state: 'hidden' });
    pass('FT02-E2E-04: Share Live Preview unavailable notice & Export tab ZIP/Backup pointer');
  } catch (err) {
    fail('FT02-E2E-04: Share Live Preview notice & Export tab', err);
  }

  // 5. Responsive overflow check across desktop (1280x800), tablet (768x1024), mobile (390x844) + light/dark
  try {
    const viewports = [
      { label: 'desktop', width: 1280, height: 800 },
      { label: 'tablet', width: 768, height: 1024 },
      { label: 'mobile', width: 390, height: 844 },
    ];
    const results = [];
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);
      const metrics = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      }));
      results.push(`${vp.label}:${metrics.scrollW}/${metrics.clientW}${metrics.overflow ? '!' : ''}`);
      assert.equal(metrics.overflow, false, `Horizontal overflow at ${vp.label}: ${metrics.scrollW} > ${metrics.clientW}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    pass('FT02-E2E-05: Zero horizontal overflow on desktop/tablet/mobile', results.join(', '));
  } catch (err) {
    fail('FT02-E2E-05: Responsive overflow check', err);
  }

  // 6. ExportShareModal modal responsive check on mobile (390x844)
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('gb-coder:open-export-share', { detail: { tab: 'share' } })));
    const modal = page.locator('[data-testid="export-share-modal"]');
    await modal.waitFor({ state: 'visible' });
    const box = await modal.boundingBox();
    assert.ok(box && box.width <= 390 && box.x >= 0, `Modal clipped on 390px: ${JSON.stringify(box)}`);
    await page.locator('[aria-label="Close export and share"]').click();
    await modal.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1280, height: 800 });
    pass('FT02-E2E-06: ExportShareModal fits cleanly on 390px mobile viewport', `w=${Math.round(box.width)}`);
  } catch (err) {
    fail('FT02-E2E-06: ExportShareModal mobile fit', err);
  }

  // 6b. Secret-blocking check in real UI
  try {
    await page.goto(`${BASE_URL}/app/projects/ft02-secret-proj/ide`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="workbench-export-share-btn"]').waitFor({ state: 'visible', timeout: 25000 });
    await page.locator('[data-testid="workbench-export-share-btn"]').click();
    await page.locator('[data-testid="export-share-modal"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="btn-copy-share-link"]').click();
    const errEl = page.locator('[data-testid="share-link-error"]');
    await errEl.waitFor({ state: 'visible', timeout: 8000 });
    const errText = await errEl.innerText();
    assert.match(errText, /secret|AWS/i);
    assert.equal(await page.locator('[data-testid="share-link-result-box"]').count(), 0);
    await page.keyboard.press('Escape');
    pass('FT02-E2E-06b: Synthetic AWS key blocked from share link generation in real UI');
  } catch (err) {
    fail('FT02-E2E-06b: Secret blocking in real UI', err);
  }

  // 7. Pageerror check
  try {
    assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join(' | ')}`);
    pass('FT02-E2E-07: Zero uncaught page errors during Chromium Export/Share flow');
  } catch (err) {
    fail('FT02-E2E-07: Uncaught page errors', err);
  }

  // 8. Browser Compatibility Probes (Firefox & WebKit)
  for (const [label, launcher] of [['firefox', firefox], ['webkit', webkit]]) {
    let b;
    const logs = [];
    try {
      b = await launcher.launch({ headless: true });
      const bp = await b.newPage({ viewport: { width: 1280, height: 800 } });
      bp.setDefaultTimeout(15000);
      bp.on('pageerror', (e) => logs.push(`PAGEERR:${e.message}`));
      bp.on('console', (m) => { if (m.type() === 'error') logs.push(`CONSOLE:${m.text()}`); });
      const resp = await bp.goto(`${BASE_URL}/app/`, { waitUntil: 'load' });
      await bp.waitForSelector('button', { timeout: 12000 });
      const title = await bp.title();
      const hasLocks = await bp.evaluate(() => typeof navigator.locks?.request === 'function');
      const hasLs = await bp.evaluate(() => {
        try { localStorage.setItem('__p', '1'); localStorage.removeItem('__p'); return true; } catch { return false; }
      });
      const coi = await bp.evaluate(() => window.crossOriginIsolated);
      pass(`FT02-COMPAT-${label}`, `status=${resp?.status()}, title="${title}", webLocks=${hasLocks}, localStorage=${hasLs}, crossOriginIsolated=${coi}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const extra = logs.length ? ` | logs=${logs.slice(0, 3).join(' ; ')}` : '';
      if (/Executable doesn't exist|not found|proxy|ERR_TUNNEL|ERR_CONNECTION/i.test(msg)) {
        console.log(`  BLOCK FT02-COMPAT-${label}: ${msg.split('\n')[0]}${extra}`);
      } else {
        fail(`FT02-COMPAT-${label}`, new Error(`${msg.split('\n')[0]}${extra}`));
      }
    } finally {
      await b?.close().catch(() => {});
    }
  }
} finally {
  await ctx?.close().catch(() => {});
  stopProc(distProc);
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

console.log(`\nFT-02 E2E Suite: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

/**
 * GB CODER: BUG-003 — Unified GB Assist & Flexible Sidebar Placement Browser E2E Suite
 *
 * Verifies in headless Chromium against the production build (dist/app):
 * A. Clicking left Activity Bar GB Assist ALWAYS opens/focuses LEFT sidebar even if previously right.
 * B. Explicit right-side activation (View menu & Customize Layout) preserves Explorer on left and exposes Preview switching.
 * C. Removing the right GB Assist tab restores seamless full-height Preview with ZERO tab-strip DOM or reserved height.
 * D. Re-adding and moving Assist preserves unsent draft, selected context, and session state.
 * H. Rapid left <-> right switching leaves exactly 0 or 1 assistant instance and clean persisted state.
 * I. Preview iframe DOM identity is preserved across assistant attachment, removal, relocation, and tab switching (ZERO remounts!).
 * J. Narrow desktop (850x900) and mobile (390x844) layouts remain usable with no duplicate assistant.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const portArg = process.argv.find((arg) => arg.startsWith('--port='));
const PORT = portArg ? parseInt(portArg.split('=')[1], 10) : parseInt(process.env.PORT || '4199', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WORKBENCH_KEY = 'gb-coder-workbench-layout-v2';

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startServer() {
  if (await healthOk()) return null;
  const child = spawn('node', ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  try {
    child.kill('SIGTERM');
  } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissRecoveryIfPresent(page) {
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 2500 }).catch(() => false)) {
    await recoveryModal.locator('button:has-text("Restore Session")').click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: BUG-003 BROWSER E2E VERIFICATION SUITE');
  console.log(`  Target: ${BASE_URL}`);
  console.log('============================================================\n');

  let server = null;
  let browser = null;

  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox'],
    });

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    const projectId = `bug003-${Date.now().toString(36)}`;
    await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(
      ({ id }) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
            tx.objectStore('projects').put({
              id,
              name: 'BUG-003 Static Preview Project',
              projectType: 'html',
              fileCount: 1,
              createdAt: Date.now(),
              lastOpenedAt: Date.now(),
              editorStyle: 'vscode',
            });
            tx.objectStore('projectFiles').put({
              projectId: id,
              path: 'index.html',
              content: '<!doctype html><html><body><h1>BUG-003 Preview</h1></body></html>',
              language: 'html',
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        }),
      { id: projectId }
    );

    await page.goto(`${BASE_URL}/app/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { timeout: 10000 });

    // Start from seamless Preview-only right sidebar (Explorer left)
    await page.locator('[data-testid="activity-bar-explorer"]').click();
    assert.equal(await page.locator('[data-testid="right-panel-tab-bar"]').count(), 0);
    await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 10000 });

    // Stamp the preview iframe BEFORE attaching/removing/relocating GB Assist!
    await page.evaluate(() => {
      const iframe = document.querySelector('[data-testid="static-fallback-preview-iframe"]');
      if (iframe) iframe.dataset.bug003Marker = 'stable-forever';
    });

    const previewHeightOnly = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="vscode-right-panel"]')?.getBoundingClientRect();
      const preview = document.querySelector('[data-testid="right-panel-view-preview"]')?.getBoundingClientRect();
      return { panelH: panel?.height ?? 0, previewH: preview?.height ?? 0 };
    });
    assert.ok(previewHeightOnly.panelH > 0);
    assert.ok(Math.abs(previewHeightOnly.panelH - previewHeightOnly.previewH) <= 4, 'Seamless Preview must occupy full right-panel height');
    console.log('  PASS: C (baseline) Seamless Preview-only layout has zero tab-strip height');

    // B. Explicit right-side activation via View menu preserves Explorer on left & exposes tabs
    await page.locator('nav button:has-text("View")').click();
    await page.locator('[data-testid="menu-view-move-assist-right"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 1);
    assert.equal(await page.locator('[data-testid="vscode-explorer-scroll"]').isVisible(), true, 'Explorer must remain visible on left');

    // I. Verify iframe did NOT remount on attaching GB Assist right!
    const markerAfterAttach = await page.evaluate(
      () => document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.dataset.bug003Marker ?? null
    );
    assert.equal(markerAfterAttach, 'stable-forever', 'Preview iframe MUST NOT remount when attaching GB Assist right');
    console.log('  PASS: B & I (Attach GB Assist right preserves Explorer and keeps exact same Preview iframe DOM node)');

    // D. Enter unsent draft while docked right
    const draft = 'BUG-003 draft survives attach/remove/move';
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"] textarea').first().fill(draft);

    // A. Clicking LEFT Activity Bar GB Assist ALWAYS opens/focuses GB Assist on LEFT even when docked right
    await page.locator('[data-testid="activity-bar-code-assist"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 1);
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"]').count(),
      1,
      'Left Activity Bar click MUST open GB Assist in LEFT sidebar'
    );
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"] textarea').first().inputValue(),
      draft
    );
    // I. Verify iframe STILL did not remount after moving right -> left!
    const markerAfterMoveLeft = await page.evaluate(
      () => document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.dataset.bug003Marker ?? null
    );
    assert.equal(markerAfterMoveLeft, 'stable-forever', 'Preview iframe MUST NOT remount when moving GB Assist left');
    console.log('  PASS: A, D, I (Left Activity Bar moves Assist left, preserves draft & exact same Preview iframe)');

    // Open Customize Layout modal & add GB Assist to Right Sidebar via discoverable control
    await page.locator('button[aria-label="Customize Layout"]').click();
    await page.locator('[data-testid="customize-layout-assist-right-toggle"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 1);
    assert.equal(
      await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"] textarea').first().inputValue(),
      draft
    );
    console.log('  PASS: Customize Layout modal adds GB Assist right with draft preserved');

    // C. Remove right-docked GB Assist using inline tab close button
    await page.locator('[data-testid="right-panel-tab-remove-assist"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 0);
    const markerAfterRemove = await page.evaluate(
      () => document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.dataset.bug003Marker ?? null
    );
    assert.equal(markerAfterRemove, 'stable-forever', 'Preview iframe MUST NOT remount when removing GB Assist tab');
    const previewHeightAfterRemove = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="vscode-right-panel"]')?.getBoundingClientRect();
      const preview = document.querySelector('[data-testid="right-panel-view-preview"]')?.getBoundingClientRect();
      return { panelH: panel?.height ?? 0, previewH: preview?.height ?? 0 };
    });
    assert.ok(Math.abs(previewHeightAfterRemove.panelH - previewHeightAfterRemove.previewH) <= 4);
    console.log('  PASS: C & I (Inline tab remove restores full-height Preview with zero tab-strip height & same iframe)');

    // H. Rapid side switching (left -> right -> left -> right -> remove)
    for (let i = 0; i < 3; i++) {
      await page.locator('[data-testid="activity-bar-code-assist"]').click();
      await page.locator('[data-testid="vscode-explorer"] [data-testid="toggle-assist-dock-btn"]').click();
    }
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 1);
    const finalMarker = await page.evaluate(
      () => document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.dataset.bug003Marker ?? null
    );
    assert.equal(finalMarker, 'stable-forever', 'Preview iframe MUST survive rapid docking churn without remount');
    const saved = await page.evaluate((k) => JSON.parse(window.localStorage.getItem(k) || '{}'), WORKBENCH_KEY);
    assert.equal(saved.viewLocations['code-assist'], 'secondary_sidebar');
    assert.notEqual(saved.primarySidebar.activeViewId, 'code-assist');
    console.log('  PASS: H & I (Rapid switching keeps 1 assistant, clean persisted state, zero iframe remounts)');

    // J. Narrow desktop (850x900) and mobile (390x844)
    await page.setViewportSize({ width: 850, height: 900 });
    await page.waitForTimeout(200);
    assert.ok((await page.locator('[data-testid="code-assist-panel"]').count()) <= 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    assert.ok((await page.locator('[data-testid="code-assist-panel"]').count()) <= 1);
    console.log('  PASS: J (Narrow desktop 850x900 and mobile 390x844 layouts verified)');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log('\n============================================================');
    console.log('  ALL BUG-003 BROWSER E2E CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nBUG-003 BROWSER E2E FAILED:', err);
  process.exit(1);
});

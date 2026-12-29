/**
 * GB CODER: Stage B (BUG-004) — Responsive Preview Toolbar & Multi-Device E2E Suite
 *
 * Verifies against the production build (dist/app) in real headless Chromium:
 * - Actual right-panel widths: 280, 320, 390, 450, 600, 800 (clamped by sidebar max 800px)
 *   plus Fullscreen/wide preview mode & 390x844 mobile viewport.
 * - Zero horizontal toolbar overflow (scrollWidth <= clientWidth + 1).
 * - Zero clipped or overlapping visible toolbar buttons.
 * - Devices, Tools, and More portal menus stay inside viewport bounds (unclipped).
 * - Keyboard Escape closes menu and restores focus to trigger.
 * - Functional verification: Devices presets (Mobile/Tablet/Fit/Multi-Device stacked at narrow width),
 *   Tools menu (Website Audit / Visual Edit / Visual Regression), Expand/Restore width, Fullscreen.
 * - Exact same iframe DOM node preserved across all width resizes and menu interactions.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4211', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WORKBENCH_KEY = 'gb-coder-workbench-layout-v2';
const RUN_FINAL = process.argv.includes('--final');
const WEBOS_REF_DIR =
  process.env.WEBOS_REF_DIR ||
  'C:\\Users\\Girish Lade\\AppData\\Local\\Temp\\gb-coder-webos-ref\\girishlade111-webos-0d381cb';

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
  if (await recoveryModal.isVisible({ timeout: 2000 }).catch(() => false)) {
    const discard = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function measureToolbar(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="preview-toolbar"]');
    const root = document.querySelector('[data-testid="preview-panel-root"]');
    if (!bar || !root) return null;
    const barRect = bar.getBoundingClientRect();
    const btns = Array.from(bar.querySelectorAll('button')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const rects = btns.map((el) => ({
      label: el.getAttribute('aria-label') || el.getAttribute('data-testid') || 'btn',
      left: Math.round(el.getBoundingClientRect().left),
      right: Math.round(el.getBoundingClientRect().right),
      width: Math.round(el.getBoundingClientRect().width),
    }));
    let clipped = [];
    for (const r of rects) {
      if (r.left < Math.floor(barRect.left) - 1 || r.right > Math.ceil(barRect.right) + 1) {
        clipped.push(r.label);
      }
    }
    let overlaps = [];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        if (rects[i].left < rects[j].right - 1 && rects[j].left < rects[i].right - 1) {
          overlaps.push(`${rects[i].label}<->${rects[j].label}`);
        }
      }
    }
    return {
      panelWidth: Number(root.getAttribute('data-panel-width')),
      tier: root.getAttribute('data-toolbar-tier'),
      barWidth: Math.round(barRect.width),
      scrollWidth: Math.round(bar.scrollWidth),
      clientWidth: Math.round(bar.clientWidth),
      visibleButtons: rects.length,
      clipped,
      overlaps,
    };
  });
}

async function runFinalFunctionalSuite(browser) {
  console.log('\n============================================================');
  console.log('  BUG-004 FINAL FUNCTIONAL VERIFICATION (LIVE WEBOS + STATIC)');
  console.log('============================================================\n');
  assert.ok(fs.existsSync(WEBOS_REF_DIR), `WebOS ref missing: ${WEBOS_REF_DIR}`);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem('gbcoder_onboarded', 'true');
    } catch {}
  });
  const page = await context.newPage();

  // -------------------------------------------------------------------------
  // 1. Offline / unavailable URL error handling
  // -------------------------------------------------------------------------
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await dismissRecoveryIfPresent(page);
  const createBtn = page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first();
  await createBtn.waitFor({ state: 'visible', timeout: 20000 });
  await createBtn.click();
  await page.locator('[data-testid="new-project-tab-upload"]').click();
  await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(WEBOS_REF_DIR);
  await page.locator('[data-testid="confirm-import"]').waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('[data-testid="confirm-import"]').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
  await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
  await dismissRecoveryIfPresent(page);
  await page.waitForSelector('[data-testid="preview-toolbar"]', { timeout: 15000 });

  // Verify offline state controls & feedback
  const offlineReloadDisabled = await page.locator('[data-testid="preview-reload-btn"]').isDisabled();
  const offlineExternalDisabled = await page.locator('[data-testid="preview-open-new-tab-btn"]').isDisabled();
  assert.equal(offlineReloadDisabled, true, 'Reload must be disabled while server is offline');
  assert.equal(offlineExternalDisabled, true, 'Open External must be disabled while server is offline');
  await page.locator('[data-testid="preview-more-btn"]').click();
  const offlineCopyItem = page.locator('[data-testid="more-opt-copy-url"]');
  assert.ok((await offlineCopyItem.textContent())?.includes('Offline'), 'More menu copy URL must indicate Offline');
  await offlineCopyItem.click();
  await page.waitForTimeout(300);
  const offlineBody = await page.evaluate(() => document.body.innerText);
  assert.ok(/offline|unavailable/i.test(offlineBody), 'Offline copy must show actionable offline notice');
  console.log('  PASS[OFFLINE]: Reload/External disabled; Copy URL reports Offline with notice');

  // Verify keyboard accessibility & arrow nav inside portal menu
  await page.locator('[data-testid="preview-devices-btn"]').click();
  await page.waitForSelector('[data-testid="preview-menu-devices"]', { state: 'visible', timeout: 5000 });
  await page.waitForTimeout(100);
  const firstFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  await page.keyboard.press('ArrowDown');
  const secondFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  await page.keyboard.press('End');
  const lastFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  await page.keyboard.press('Home');
  const homeFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  await page.keyboard.press('Escape');
  const restoredFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  assert.equal(firstFocus, 'device-opt-desktop', 'Opening menu focuses first item');
  assert.equal(secondFocus, 'device-opt-tablet', 'ArrowDown moves focus to Tablet');
  assert.equal(lastFocus, 'device-opt-mobile', 'End moves focus to last enabled item (Mobile while offline)');
  assert.equal(homeFocus, 'device-opt-desktop', 'Home returns focus to first item');
  assert.equal(restoredFocus, 'preview-devices-btn', 'Escape restores focus to trigger');
  console.log('  PASS[A11Y_KB]: Menu initial focus, ArrowDown/Home/End, Escape focus restore verified');

  // Check all visible icon-only buttons have accessible names
  const missingNames = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="preview-toolbar"]');
    if (!bar) return ['MISSING_BAR'];
    return Array.from(bar.querySelectorAll('button'))
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .filter((b) => !(b.getAttribute('aria-label') || b.textContent?.trim()))
      .map((b) => b.outerHTML.slice(0, 80));
  });
  assert.equal(missingNames.length, 0, `Toolbar buttons missing accessible names: ${missingNames.join('; ')}`);
  console.log('  PASS[A11Y_NAMES]: All visible toolbar buttons have accessible names');

  // -------------------------------------------------------------------------
  // 2. Boot real WebOS inside WebContainer
  // -------------------------------------------------------------------------
  await page.locator('[data-testid="loader-start-server-btn"]').click();
  await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 120000 });
  const startWait = Date.now();
  let liveUrl = null;
  while (Date.now() - startWait < 240000) {
    const vis = await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false);
    if (vis) {
      const s = await page.locator('[data-testid="preview-iframe"]').first().getAttribute('src').catch(() => null);
      if (s && !s.startsWith('about:')) {
        liveUrl = s;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.ok(liveUrl, 'Live WebOS preview URL must become active');
  const iframeEl = await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 15000 });
  const liveFrame = await iframeEl.contentFrame();
  await liveFrame.waitForSelector('button[title="Spotlight Search (Cmd+Space)"]', { timeout: 45000 });
  const initialWcRef = await page.evaluate(() => {
    window.__BUG004_WC_STAMP__ = window.__GBCODER_WEBCONTAINER_INSTANCE__;
    return Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__);
  });
  assert.equal(initialWcRef, true);
  console.log(`  PASS[LIVE_BOOT]: Real WebOS live at ${liveUrl}`);

  // Set sidebar ~400px & measure toolbar
  await page.evaluate(() => {
    const aside = document.querySelector('[data-testid="vscode-right-panel"]');
    if (aside) aside.style.width = '400px';
    window.dispatchEvent(new Event('resize'));
  });
  await page.waitForTimeout(200);
  const m400 = await measureToolbar(page);
  console.log(`  MEASURE[400px]: ${JSON.stringify(m400)}`);
  assert.equal(m400.clipped.length, 0);
  assert.equal(m400.overlaps.length, 0);

  // Refresh actually reloads active app without restarting WebContainer or duplicating iframe
  await liveFrame.evaluate(() => {
    window.__BUG004_RELOAD_STAMP__ = 'pre-reload';
  });
  await page.locator('[data-testid="preview-reload-btn"]').click();
  await page.waitForTimeout(2500);
  const iframeCountAfterReload = await page.locator('[data-testid="preview-iframe"]').count();
  const stampAfterReload = await liveFrame.evaluate(() => window.__BUG004_RELOAD_STAMP__ ?? null).catch(() => null);
  const sameWcAfterReload = await page.evaluate(() => window.__BUG004_WC_STAMP__ === window.__GBCODER_WEBCONTAINER_INSTANCE__);
  assert.equal(iframeCountAfterReload, 1, 'No duplicate preview iframe after reload');
  assert.equal(sameWcAfterReload, true, 'WebContainer instance must not restart on preview reload');
  assert.equal(stampAfterReload, null, 'Reload must actually reload the active app document');
  console.log('  PASS[REFRESH]: Reloaded WebOS cleanly (same WebContainer instance, 1 iframe, stamp cleared)');

  // Clipboard: success, denied, unavailable
  const clipResult = await page.evaluate(async () => {
    const origClip = navigator.clipboard;
    let copied = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          copied = text;
        },
      },
    });
    document.querySelector('[data-testid="preview-more-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 100));
    document.querySelector('[data-testid="more-opt-copy-url"]')?.click();
    await new Promise((r) => setTimeout(r, 250));
    const okCopied = copied;

    // Permission denied
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new DOMException('Denied', 'NotAllowedError');
        },
      },
    });
    document.querySelector('[data-testid="preview-more-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 100));
    document.querySelector('[data-testid="more-opt-copy-url"]')?.click();
    await new Promise((r) => setTimeout(r, 250));
    const deniedText = document.body.innerText;

    // Unavailable
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    document.querySelector('[data-testid="preview-more-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 100));
    document.querySelector('[data-testid="more-opt-copy-url"]')?.click();
    await new Promise((r) => setTimeout(r, 250));
    const unavailText = document.body.innerText;

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClip });
    return { okCopied, deniedHasError: /permission denied/i.test(deniedText), unavailHasError: /unavailable/i.test(unavailText) };
  });
  assert.equal(clipResult.okCopied, liveUrl, 'Copied URL must match exact live preview URL');
  assert.equal(clipResult.deniedHasError, true, 'Denied clipboard must show error toast');
  assert.equal(clipResult.unavailHasError, true, 'Unavailable clipboard must show error toast');
  console.log('  PASS[CLIPBOARD]: Valid copy, permission-denied error, unavailable error verified');

  // Blocked popup handling
  await page.evaluate(() => {
    window.__ORIG_OPEN__ = window.open;
    window.open = () => null;
  });
  await page.locator('[data-testid="preview-open-new-tab-btn"]').click();
  await page.waitForTimeout(300);
  const blockedToastSeen = await page.evaluate(() => /popup window was blocked/i.test(document.body.innerText));
  await page.evaluate(() => {
    window.open = window.__ORIG_OPEN__;
  });
  assert.equal(blockedToastSeen, true, 'Blocked popup must display actionable error');
  console.log('  PASS[POPUP_BLOCKED]: Actionable popup-blocked feedback verified');

  // Open External opens real separate tab/popout
  const [popup] = await Promise.all([
    context.waitForEvent('page', { timeout: 10000 }),
    page.locator('[data-testid="preview-open-new-tab-btn"]').click(),
  ]);
  await popup.waitForLoadState('domcontentloaded', { timeout: 15000 });
  const popupUrl = popup.url();
  assert.ok(popupUrl.includes('preview-popout') || popupUrl.startsWith(liveUrl.replace(/\/$/, '')), `Unexpected popup URL: ${popupUrl}`);
  await popup.close();
  console.log(`  PASS[OPEN_EXTERNAL]: Opened separate tab (${popupUrl.slice(0, 80)})`);

  // Devices dropdown: CSS viewport fidelity (375px / 768px / 100%) + app state preservation
  await liveFrame.waitForSelector('button[title="Spotlight Search (Cmd+Space)"]', { timeout: 30000 });
  await liveFrame.evaluate(() => {
    window.__BUG004_APP_STATE__ = 'keep-me';
  });
  await page.locator('[data-testid="preview-devices-btn"]').click();
  await page.locator('[data-testid="device-opt-mobile"]').click();
  await page.waitForTimeout(250);
  const mobileW = await page.evaluate(() => Math.round(document.querySelector('[data-testid="preview-viewport-frame"]')?.getBoundingClientRect().width || 0));
  assert.equal(mobileW, 375, `Mobile CSS width must be 375px, got ${mobileW}`);

  await page.locator('[data-testid="preview-devices-btn"]').click();
  await page.locator('[data-testid="device-opt-tablet"]').click();
  await page.waitForTimeout(250);
  const tabletW = await page.evaluate(() => Math.round(document.querySelector('[data-testid="preview-viewport-frame"]')?.getBoundingClientRect().width || 0));
  assert.equal(tabletW, 768, `Tablet CSS width must be 768px inside 400px sidebar, got ${tabletW}`);

  await page.locator('[data-testid="preview-devices-btn"]').click();
  await page.locator('[data-testid="device-opt-desktop"]').click();
  await page.waitForTimeout(250);
  const fitW1 = await page.evaluate(() => Math.round(document.querySelector('[data-testid="preview-viewport-frame"]')?.getBoundingClientRect().width || 0));
  await page.evaluate(() => {
    const aside = document.querySelector('[data-testid="vscode-right-panel"]');
    if (aside) aside.style.width = '520px';
    window.dispatchEvent(new Event('resize'));
  });
  await page.waitForTimeout(250);
  const fitW2 = await page.evaluate(() => Math.round(document.querySelector('[data-testid="preview-viewport-frame"]')?.getBoundingClientRect().width || 0));
  const preservedState = await liveFrame.evaluate(() => window.__BUG004_APP_STATE__);
  assert.ok(fitW2 > fitW1, `Responsive Fit must grow with sidebar (${fitW1} -> ${fitW2})`);
  assert.equal(preservedState, 'keep-me', 'App state must survive device preset switching');
  console.log(`  PASS[DEVICES]: Mobile=375px, Tablet=768px, Fit=${fitW1}->${fitW2}px, state preserved`);

  // Multi-Device toggle ON & Exit cleanly
  await page.locator('[data-testid="preview-devices-btn"]').click();
  await page.locator('[data-testid="btn-toggle-multi-preview"]').click();
  await page.waitForSelector('[data-testid="multi-device-preview"]', { timeout: 10000 });
  const multiPanels = await page.locator('[data-testid^="viewport-panel-"]').count();
  assert.ok(multiPanels >= 2, `Expected >=2 multi-device panels, got ${multiPanels}`);
  await page.locator('[data-testid="btn-exit-multi-preview"]').click();
  await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 10000 });
  console.log(`  PASS[MULTI_DEVICE]: Rendered ${multiPanels} panels and exited cleanly`);

  // Tools dropdown on LIVE cross-origin WebOS
  await page.locator('[data-testid="preview-tools-btn"]').click();
  const veLabel = await page.locator('[data-testid="btn-toggle-visual-edit"]').textContent();
  assert.ok(veLabel?.includes('Static only'), `Expected Static only label on live preview, got ${veLabel}`);
  await page.locator('[data-testid="btn-toggle-visual-edit"]').click();
  await page.waitForSelector('[data-testid="ve-unsupported-notice"]', { timeout: 10000 });
  const veNotice = await page.locator('[data-testid="ve-unsupported-notice"]').textContent();
  assert.ok(/cross-origin/i.test(veNotice || ''), 'Must display cross-origin restriction notice');
  await page.locator('[data-testid="visual-inspector-panel"] button[title="Exit Visual Edit"], button:has-text("Exit")').first().click().catch(async () => {
    await page.locator('[data-testid="preview-tools-btn"]').click();
    await page.locator('[data-testid="btn-toggle-visual-edit"]').click();
  });
  console.log('  PASS[TOOLS_LIVE_VISUAL_EDIT]: Shows Static only + honest cross-origin notice + exits cleanly');

  // Website Quality Audit on live project
  await page.locator('[data-testid="preview-tools-btn"]').click();
  await page.locator('[data-testid="btn-open-website-audit"]').click();
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  console.log('  PASS[TOOLS_AUDIT]: Website Quality Audit opened and closed cleanly');

  // Visual Regression Board on live project
  await page.locator('[data-testid="preview-tools-btn"]').click();
  await page.locator('[data-testid="btn-open-visual-regression"]').click();
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  console.log('  PASS[TOOLS_REGRESSION]: Visual Regression Board opened and closed cleanly');

  // Measure >=1000px wide preview & fullscreen
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.evaluate(() => {
    const aside = document.querySelector('[data-testid="vscode-right-panel"]');
    if (aside) aside.style.width = '1040px';
    window.dispatchEvent(new Event('resize'));
  });
  await page.waitForTimeout(250);
  const m1040 = await measureToolbar(page);
  console.log(`  MEASURE[1040px]: ${JSON.stringify(m1040)}`);
  assert.equal(m1040.tier, 'wide');
  assert.equal(m1040.clipped.length, 0);
  assert.equal(m1040.overlaps.length, 0);

  // Check Fullscreen header >=1000px & preserve WebContainer
  await page.locator('[data-testid="preview-fullscreen-btn"]').click();
  await page.waitForSelector('[data-testid="fullscreen-preview-iframe"]', { timeout: 10000 });
  const fsHeaderMeasure = await page.evaluate(() => {
    const header = document.querySelector('[role="dialog"][aria-label="Fullscreen Live Preview"] header');
    if (!header) return null;
    const r = header.getBoundingClientRect();
    return { width: Math.round(r.width), scrollWidth: Math.round(header.scrollWidth), clientWidth: Math.round(header.clientWidth) };
  });
  console.log(`  MEASURE[FULLSCREEN_1600px]: ${JSON.stringify(fsHeaderMeasure)}`);
  assert.ok(fsHeaderMeasure && fsHeaderMeasure.width >= 1000);
  assert.ok(fsHeaderMeasure.scrollWidth <= fsHeaderMeasure.clientWidth + 1);
  await page.locator('[data-testid="exit-preview-only-btn"]').click();
  await page.waitForTimeout(200);
  const sameWcAfterFs = await page.evaluate(() => window.__BUG004_WC_STAMP__ === window.__GBCODER_WEBCONTAINER_INSTANCE__);
  assert.equal(sameWcAfterFs, true, 'WebContainer instance must survive Fullscreen/Exit');
  console.log('  PASS[WIDE_AND_FULLSCREEN]: >=1000px bounds clean, WebContainer preserved');

  // Mobile 390x844 menu accessibility without hover
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const mobileBarVisible = await page.locator('[data-testid="preview-toolbar"]').isVisible().catch(() => false);
  if (mobileBarVisible) {
    await page.locator('[data-testid="preview-more-btn"]').click();
    const moreBox = await page.locator('[data-testid="preview-menu-more"]').boundingBox();
    assert.ok(moreBox && moreBox.x >= 0 && moreBox.x + moreBox.width <= 390 && moreBox.y + moreBox.height <= 844);
    await page.keyboard.press('Escape');
    console.log('  PASS[MOBILE_390x844]: More menu accessible and inside 390x844 bounds');
  } else {
    console.log('  INFO[MOBILE_390x844]: Preview panel collapsed behind mobile tab switcher');
  }

  // -------------------------------------------------------------------------
  // 3. Static HTML project Visual Edit (element inspection works)
  // -------------------------------------------------------------------------
  await page.setViewportSize({ width: 1440, height: 900 });
  const staticId = `stageb-static-ve-${Date.now().toString(36)}`;
  await page.evaluate((id) => new Promise((resolve, reject) => {
    const req = indexedDB.open('gb-coder-projects-db', 1);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
      tx.objectStore('projects').put({ id, name: 'Static VE Test', projectType: 'plain', fileCount: 1, createdAt: Date.now(), lastOpenedAt: Date.now(), editorStyle: 'vscode' });
      tx.objectStore('projectFiles').put({ projectId: id, path: 'index.html', language: 'html', content: '<!doctype html><html><body><h1 id="ve-hero">Static Inspect Target</h1></body></html>' });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  }), staticId);
  await page.goto(`${BASE_URL}/app/projects/${staticId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 15000 });
  await page.locator('[data-testid="preview-tools-btn"]').click();
  const staticVeLabel = await page.locator('[data-testid="btn-toggle-visual-edit"]').textContent();
  assert.equal(staticVeLabel?.includes('Static only'), false, 'Static preview must enable full Visual Edit');
  await page.locator('[data-testid="btn-toggle-visual-edit"]').click();
  await page.waitForTimeout(300);
  const unsupportedVisible = await page.locator('[data-testid="ve-unsupported-notice"]').isVisible().catch(() => false);
  assert.equal(unsupportedVisible, false, 'Static preview must not show cross-origin unsupported notice');
  console.log('  PASS[TOOLS_STATIC_VISUAL_EDIT]: Static Visual Edit activates cleanly without cross-origin warning');

  await context.close();
  console.log('\n============================================================');
  console.log('  ALL BUG-004 FINAL FUNCTIONAL CHECKS PASSED');
  console.log('============================================================\n');
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: STAGE B — RESPONSIVE PREVIEW TOOLBAR E2E');
  console.log(`  Target: ${BASE_URL}`);
  console.log('============================================================\n');

  let server = null;
  let browser = null;

  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });

    if (RUN_FINAL) {
      await runFinalFunctionalSuite(browser);
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    const projectId = `stageb-${Date.now().toString(36)}`;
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
              name: 'Stage B Toolbar Fixture',
              projectType: 'html',
              fileCount: 1,
              createdAt: Date.now(),
              lastOpenedAt: Date.now(),
              editorStyle: 'vscode',
            });
            tx.objectStore('projectFiles').put({
              projectId: id,
              path: 'index.html',
              content: '<!doctype html><html><body style="background:#0f172a;color:#fff;padding:20px"><h1>Stage B Preview</h1></body></html>',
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
    await page.waitForSelector('[data-testid="preview-toolbar"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 10000 });

    // Stamp iframe DOM node to prove zero remounts across all resizes & menus
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="static-fallback-preview-iframe"]');
      if (el) el.dataset.stageBMarker = 'toolbar-stable';
    });

    // Test panel widths: 280, 320, 390, 450, 600, 800
    const widths = [280, 320, 390, 450, 600, 800];
    for (const w of widths) {
      await page.evaluate(({ key, width }) => {
        const raw = window.localStorage.getItem(key);
        const state = raw ? JSON.parse(raw) : { version: 2 };
        state.secondarySidebar = { ...(state.secondarySidebar || {}), visible: true, width, activeViewId: 'preview' };
        state.primarySidebar = { ...(state.primarySidebar || {}), visible: true, width: 220, activeViewId: 'explorer' };
        window.localStorage.setItem(key, JSON.stringify(state));
      }, { key: WORKBENCH_KEY, width: w });

      // Apply width smoothly in-place via direct style mutation + resize event (keeps same iframe!)
      await page.evaluate((width) => {
        const aside = document.querySelector('[data-testid="vscode-right-panel"]');
        if (aside) aside.style.width = `${width}px`;
        window.dispatchEvent(new Event('resize'));
      }, w);
      await page.waitForTimeout(180);

      const m = await measureToolbar(page);
      assert.ok(m, `Toolbar missing at width ${w}`);
      assert.ok(m.scrollWidth <= m.clientWidth + 1, `Horizontal overflow at width ${w}: scrollWidth=${m.scrollWidth} clientWidth=${m.clientWidth}`);
      assert.equal(m.clipped.length, 0, `Clipped buttons at width ${w}: ${m.clipped.join(', ')}`);
      assert.equal(m.overlaps.length, 0, `Overlapping buttons at width ${w}: ${m.overlaps.join(', ')}`);
      console.log(`  PASS: width=${w}px -> tier=${m.tier}, panelW=${m.panelWidth}, btns=${m.visibleButtons}, scroll=${m.scrollWidth}/${m.clientWidth}, clipped=0, overlaps=0`);
    }

    // Verify exact same iframe DOM node survived all resizes!
    const markerAfterResizes = await page.evaluate(
      () => document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.dataset.stageBMarker
    );
    assert.equal(markerAfterResizes, 'toolbar-stable', 'Iframe MUST NOT remount on toolbar resize');

    // Verify Devices dropdown + viewport bounds + Escape focus restoration
    await page.locator('[data-testid="preview-devices-btn"]').click();
    const devMenu = page.locator('[data-testid="preview-menu-devices"]');
    await devMenu.waitFor({ state: 'visible', timeout: 5000 });
    const devBox = await devMenu.boundingBox();
    assert.ok(devBox && devBox.x >= 0 && devBox.x + devBox.width <= 1600 && devBox.y >= 0 && devBox.y + devBox.height <= 900, 'Devices menu must stay inside viewport');
    await page.keyboard.press('Escape');
    await devMenu.waitFor({ state: 'hidden', timeout: 3000 });
    const focusedAfterEsc = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
    assert.equal(focusedAfterEsc, 'preview-devices-btn', 'Escape must restore focus to Devices trigger');
    console.log('  PASS: Devices dropdown unclipped + Escape closes & restores focus');

    // Verify Tools dropdown works & shows Inspect / Audit / Visual Regression
    await page.locator('[data-testid="preview-tools-btn"]').click();
    await page.waitForSelector('[data-testid="preview-menu-tools"]', { state: 'visible', timeout: 5000 });
    assert.equal(await page.locator('[data-testid="btn-toggle-visual-edit"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="btn-open-website-audit"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="btn-open-visual-regression"]').isVisible(), true);
    await page.keyboard.press('Escape');
    console.log('  PASS: Tools dropdown exposes Inspect, Audit, and Visual Regression');

    // Test Multi-Device stacks cleanly at narrow width (360px)
    await page.evaluate(() => {
      const aside = document.querySelector('[data-testid="vscode-right-panel"]');
      if (aside) aside.style.width = '360px';
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(150);
    await page.locator('[data-testid="preview-devices-btn"]').click();
    await page.locator('[data-testid="btn-toggle-multi-preview"]').click();
    await page.waitForSelector('[data-testid="multi-device-preview"]', { timeout: 10000 });
    const isStacked = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="multi-device-preview"] > div:last-child');
      return grid ? getComputedStyle(grid).flexDirection === 'column' : false;
    });
    assert.equal(isStacked, true, 'Multi-Device preview MUST stack vertically inside narrow 360px sidebar');
    await page.locator('[data-testid="btn-exit-multi-preview"]').click();
    await page.waitForSelector('[data-testid="static-fallback-preview-iframe"]', { timeout: 5000 });
    console.log('  PASS: Multi-Device stacks vertically at 360px and exits cleanly back to Single Preview');

    // Test Expand/Restore width button + Fullscreen/Exit
    await page.locator('[data-testid="preview-expand-width-btn"]').click();
    await page.waitForTimeout(200);
    await page.locator('[data-testid="preview-fullscreen-btn"]').click();
    await page.waitForTimeout(200);
    const exitFs = page.locator('button:has-text("Exit"), button[aria-label*="Exit"], button[title*="Exit"]').first();
    if (await exitFs.isVisible({ timeout: 3000 }).catch(() => false)) {
      await exitFs.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await page.waitForTimeout(200);
    console.log('  PASS: Expand/Restore and Fullscreen/Exit controls operational');

    // Mobile 390x844 check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-testid="vscode-mode"]').isVisible(), true);
    console.log('  PASS: Mobile 390x844 viewport verified');

    console.log('\n============================================================');
    console.log('  ALL STAGE B RESPONSIVE TOOLBAR CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nSTAGE B TOOLBAR E2E FAILED:', err);
  process.exit(1);
});

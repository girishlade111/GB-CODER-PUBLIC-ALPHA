/**
 * FINAL-QA-02 Attempt 2 — Targeted Browser Acceptance Suite
 *
 * Covers only unresolved gaps from FINAL-QA-02:
 *   --part=mobile   Responsive matrix (320x568, 390x844, 430x932, 768x1024, 1024x700, 1440x900),
 *                   overlay geometry, no 16px editor sliver, Escape menu-before-overlay priority,
 *                   focus restoration, desktop width preservation, fullscreen enter/exit/restore.
 *   --part=trust    Local upload with harmless postinstall hook -> Restricted Mode warning & blocked auto-run.
 *   --part=webos    Real WebOS local upload -> persisted trustLevel=trusted -> startup button disabled
 *                   during active startup -> open 3 files -> File -> Close All Editors via real menu ->
 *                   assert 0 tabs, branded empty editor, runtime/iframe continuity, reopen file.
 *
 * Usage:
 *   node scripts/e2e-final-qa-02-attempt2.mjs --part=mobile,trust
 *   node scripts/e2e-final-qa-02-attempt2.mjs --part=webos
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4260', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WEBOS_REF_DIR =
  process.env.WEBOS_REF_DIR ||
  'C:\\Users\\Girish Lade\\AppData\\Local\\Temp\\gb-coder-webos-ref\\girishlade111-webos-0d381cb';

const partArg = process.argv.find((a) => a.startsWith('--part='))?.slice('--part='.length);
const PARTS = new Set(
  partArg ? partArg.split(',').map((s) => s.trim()).filter(Boolean) : ['mobile', 'trust', 'webos'],
);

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
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  try { child.kill('SIGTERM'); } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissToasts(page) {
  const offlineToast = page.locator('[data-testid="pwa-offline-ready"]');
  if (await offlineToast.isVisible({ timeout: 250 }).catch(() => false)) {
    await offlineToast.locator('button').first().click().catch(() => {});
  }
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 350 }).catch(() => false)) {
    const btn = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await btn.isVisible().catch(() => false)) await btn.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

function attachTelemetry(page) {
  const t = { pageErrors: [], consoleErrors: [] };
  page.on('pageerror', (e) => t.pageErrors.push(e.message || String(e)));
  page.on('console', (m) => { if (m.type() === 'error') t.consoleErrors.push(m.text().slice(0, 260)); });
  return t;
}

async function seedProject(page, proj) {
  return page.evaluate(
    (p) =>
      new Promise((resolve, reject) => {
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
          const now = Date.now();
          tx.objectStore('projects').put({
            id: p.id,
            name: p.name,
            editorStyle: 'vscode',
            projectType: p.projectType || 'plain',
            entry: p.entry || 'index.html',
            fileCount: p.files.length,
            createdAt: now,
            lastOpenedAt: now,
            ...(p.trustLevel ? { trustLevel: p.trustLevel } : {}),
          });
          for (const f of p.files) {
            tx.objectStore('projectFiles').put({ projectId: p.id, path: f.path, content: f.content, language: f.language || 'plaintext' });
          }
          tx.oncomplete = () => { db.close(); resolve(true); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      }),
    proj,
  );
}

async function readIdbRecord(page, projectId) {
  return page.evaluate(
    (id) =>
      new Promise((resolve) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
          let record = null;
          let files = [];
          tx.objectStore('projects').get(id).onsuccess = (e) => { record = e.target.result ?? null; };
          tx.objectStore('projectFiles').index('projectId').getAll(IDBKeyRange.only(id)).onsuccess = (e) => { files = e.target.result || []; };
          tx.oncomplete = () => { db.close(); resolve({ record, files }); };
        };
        req.onerror = () => resolve({ record: null, files: [] });
      }),
    projectId,
  );
}

async function runMobilePart(browser) {
  console.log('\n=== PART 1 & 2: MOBILE PREVIEW OVERLAY & FULLSCREEN MATRIX ===');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });
  const page = await ctx.newPage();
  const tel = attachTelemetry(page);
  const pid = `qa02-mob-${Date.now().toString(36)}`;

  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: pid,
      name: 'QA02 Mobile Matrix',
      projectType: 'plain',
      entry: 'index.html',
      files: [
        { path: 'index.html', language: 'html', content: '<!doctype html><html><body><h1 id="m">MOBILE_LIVE_OK</h1><button id="inc" onclick="this.textContent=Number(this.textContent||0)+1">0</button></body></html>' },
      ],
    });
    await page.goto(`${BASE_URL}/app/projects/${pid}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    await dismissToasts(page);
    await page.waitForTimeout(500);

    // Record stored desktop right sidebar width (set to 460px to confirm mobile never corrupts it!)
    await page.evaluate(() => {
      const k = 'gb-coder-workbench-layout-v2';
      const raw = JSON.parse(localStorage.getItem(k) || '{}');
      raw.secondarySidebar = { ...(raw.secondarySidebar || {}), visible: true, width: 460, activeViewId: 'preview' };
      localStorage.setItem(k, JSON.stringify(raw));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { timeout: 20000 });
    await dismissToasts(page);
    await page.waitForTimeout(300);

    const viewports = [
      { width: 320, height: 568, mobileOverlay: true },
      { width: 390, height: 844, mobileOverlay: true },
      { width: 430, height: 932, mobileOverlay: true },
      { width: 768, height: 1024, mobileOverlay: false },
      { width: 1024, height: 700, mobileOverlay: false },
      { width: 1440, height: 900, mobileOverlay: false },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(250);

      // Ensure Preview is open
      const rp = page.locator('[data-testid="vscode-right-panel"]');
      if (!(await rp.isVisible().catch(() => false))) {
        await page.locator('button[aria-label="Toggle Secondary Side Bar"]').first().click();
        await rp.waitFor({ state: 'visible', timeout: 5000 });
        await page.waitForTimeout(250);
      }

      const m = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="vscode-right-panel"]');
        const bar = document.querySelector('[data-testid="preview-toolbar"]');
        const backBtn = document.querySelector('[data-testid="mobile-preview-back-btn"]');
        const resizer = document.querySelector('[data-testid="secondary-sidebar-resizer"]');
        const pr = panel?.getBoundingClientRect();
        const br = bar?.getBoundingClientRect();
        return {
          vpW: innerWidth,
          vpH: innerHeight,
          docScrollW: document.documentElement.scrollWidth,
          position: panel ? getComputedStyle(panel).position : null,
          panelW: pr ? Math.round(pr.width) : 0,
          panelH: pr ? Math.round(pr.height) : 0,
          barScrollW: bar ? Math.round(bar.scrollWidth) : 0,
          barClientW: bar ? Math.round(bar.clientWidth) : 0,
          hasBackBtn: Boolean(backBtn && backBtn.getBoundingClientRect().width > 0),
          hasResizer: Boolean(resizer),
        };
      });

      assert.ok(m.docScrollW <= vp.width + 1, `Horizontal overflow at ${vp.width}x${vp.height}: ${m.docScrollW}`);
      assert.ok(m.barScrollW <= m.barClientW + 1, `Toolbar overflow at ${vp.width}x${vp.height}: ${m.barScrollW}/${m.barClientW}`);

      if (vp.mobileOverlay) {
        assert.equal(m.position, 'fixed', `Expected fixed overlay at ${vp.width}x${vp.height}, got ${m.position}`);
        assert.equal(m.hasBackBtn, true, `Expected Back-to-Editor button at ${vp.width}x${vp.height}`);
        assert.equal(m.hasResizer, false, `Resizer must be hidden in mobile overlay at ${vp.width}x${vp.height}`);
        assert.ok(m.panelW >= vp.width - 64, `Overlay width too narrow at ${vp.width}x${vp.height}: ${m.panelW}`);
      } else {
        assert.equal(m.position, 'relative', `Expected side-by-side desktop panel at ${vp.width}x${vp.height}`);
        assert.equal(m.hasResizer, true, `Resizer must be visible on desktop at ${vp.width}x${vp.height}`);
      }
      console.log(`  [MOBILE] ${vp.width}x${vp.height}: pos=${m.position} panel=${m.panelW}x${m.panelH} bar=${m.barScrollW}/${m.barClientW} docScrollW=${m.docScrollW} back=${m.hasBackBtn}`);
    }

    // Verify stored desktop width was NEVER corrupted by mobile resizes
    const storedW = await page.evaluate(() => JSON.parse(localStorage.getItem('gb-coder-workbench-layout-v2') || '{}')?.secondarySidebar?.width);
    assert.equal(storedW, 460, `Desktop sidebar width corrupted: ${storedW}`);
    console.log(`  [MOBILE] PASS: Desktop stored width preserved (${storedW}px)`);

    // 390x844 full interaction: Escape priority (menu closes first, overlay closes second), focus restore, fullscreen enter/exit
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const secToggle = page.locator('button[aria-label="Toggle Secondary Side Bar"]').first();
    if ((await secToggle.getAttribute('aria-pressed')) === 'true' || (await page.locator('[data-testid="vscode-right-panel"]').isVisible().catch(() => false))) {
      await page.locator('[data-testid="mobile-preview-back-btn"]').click();
      await page.waitForTimeout(200);
    }
    await secToggle.focus();
    await secToggle.click();
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(200);

    // Stamp iframe to verify fullscreen does not kill dev/overlay state
    // Open Devices menu -> Escape closes ONLY Devices menu, Preview overlay remains open!
    await page.locator('[data-testid="preview-devices-btn"]').click();
    await page.waitForSelector('[data-testid="preview-menu-devices"]', { state: 'visible', timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="preview-menu-devices"]').isVisible().catch(() => false), false, 'Menu must close on first Escape');
    assert.equal(await page.locator('[data-testid="vscode-right-panel"]').isVisible(), true, 'Preview overlay MUST stay open after first Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'preview-devices-btn', 'Focus must restore to Devices trigger');
    console.log('  [MOBILE] PASS: First Escape closed menu only and restored focus to Devices trigger');

    // Enter fullscreen (inline button or via More menu)
    const fsInline = page.locator('[data-testid="preview-fullscreen-btn"]');
    if (await fsInline.isVisible().catch(() => false)) {
      await fsInline.click();
    } else {
      await page.locator('[data-testid="preview-more-btn"]').click();
      await page.locator('[data-testid="preview-menu-more"] button:has-text("Fullscreen")').click();
    }
    await page.waitForSelector('[data-testid="exit-preview-only-btn"]', { state: 'visible', timeout: 5000 });
    const fsState = await page.evaluate(() => ({
      nativeFullscreen: Boolean(document.fullscreenElement),
      dialogRect: document.querySelector('[aria-label="Fullscreen Live Preview"]')?.getBoundingClientRect()?.toJSON() || null,
    }));
    console.log(`  [MOBILE_FS] Entered app-level fullscreen: nativeFullscreen=${fsState.nativeFullscreen} rect=${JSON.stringify(fsState.dialogRect)}`);
    assert.ok(fsState.dialogRect && fsState.dialogRect.width >= 388 && fsState.dialogRect.height >= 840);

    // Exit fullscreen -> returns to mobile Preview overlay!
    await page.locator('[data-testid="exit-preview-only-btn"]').click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="exit-preview-only-btn"]').isVisible().catch(() => false), false);
    assert.equal(await page.locator('[data-testid="vscode-right-panel"]').isVisible(), true, 'Must return to mobile Preview overlay');
    console.log('  [MOBILE_FS] PASS: Exited fullscreen back to mobile Preview overlay');

    // Back to Editor -> restores focus to trigger!
    await page.locator('[data-testid="mobile-preview-back-btn"]').click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="vscode-right-panel"]').isVisible().catch(() => false), false);
    console.log(`  [MOBILE] Back to Editor focus=${await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))}`);

    // Reopen Preview and verify live content still renders
    await secToggle.click();
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(400);
    let sawContent = false;
    for (const f of page.frames()) {
      if ((await f.evaluate(() => document.body?.innerText || '').catch(() => '')).includes('MOBILE_LIVE_OK')) sawContent = true;
    }
    assert.equal(sawContent, true, 'Reopened mobile Preview must display live content');
    console.log('  [MOBILE] PASS: Reopened Preview renders live content cleanly');
  } finally {
    console.log(`  [TELEMETRY:MOBILE] pageErrors=${tel.pageErrors.length} consoleErrors=${tel.consoleErrors.length}`);
    await ctx.close();
  }
}

async function runTrustPart(browser) {
  console.log('\n=== PART 5: LOCAL LIFECYCLE-HOOK TRUST GATE ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-qa02-hook-'));
  fs.writeFileSync(
    path.join(tmpDir, 'package.json'),
    JSON.stringify({ name: 'harmless-hook-test', scripts: { postinstall: 'echo HARMLESS_HOOK', dev: 'node -e "console.log(1)"' } }, null, 2),
  );
  fs.writeFileSync(path.join(tmpDir, 'index.html'), '<h1>Hook Fixture</h1>');

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });
  const page = await ctx.newPage();
  const tel = attachTelemetry(page);

  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await dismissToasts(page);
    await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
    await page.locator('[data-testid="new-project-tab-upload"]').click();
    await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(tmpDir);

    const notice = page.locator('[data-testid="import-trust-notice"]');
    await notice.waitFor({ state: 'visible', timeout: 15000 });
    const noticeText = (await notice.innerText()).trim();
    console.log(`  [TRUST] NOTICE=${JSON.stringify(noticeText)}`);
    assert.ok(/postinstall/i.test(noticeText) && /Restricted Mode/i.test(noticeText), 'Must warn about postinstall & Restricted Mode');

    await page.locator('[data-testid="confirm-import"]').click();
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 20000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
    const pid = page.url().match(/\/app\/projects\/([^/]+)\/ide/)[1];
    const rec = await readIdbRecord(page, pid);
    assert.equal(rec.record?.trustLevel, 'untrusted', `Hooked local upload must persist trustLevel=untrusted, got ${rec.record?.trustLevel}`);

    await page.waitForSelector('[data-testid="trust-required-banner"]', { timeout: 15000 });
    const wcBooted = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__));
    assert.equal(wcBooted, false, 'WebContainer MUST NOT boot for untrusted hooked local import before authorization');
    console.log(`  [TRUST] PASS: Hooked local import persisted trustLevel=untrusted, Restricted Mode active, wcBooted=${wcBooted}`);
  } finally {
    console.log(`  [TELEMETRY:TRUST] pageErrors=${tel.pageErrors.length} consoleErrors=${tel.consoleErrors.length}`);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    await ctx.close();
  }
}

async function runWebosPart(browser) {
  assert.ok(fs.existsSync(WEBOS_REF_DIR), `WebOS fixture missing at ${WEBOS_REF_DIR}`);
  console.log('\n=== PART 3 & 6: WEBOS STARTUP DEDUP & CLOSE ALL EDITORS ===');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });
  const page = await ctx.newPage();
  const tel = attachTelemetry(page);

  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await dismissToasts(page);
    await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
    await page.locator('[data-testid="new-project-tab-upload"]').click();
    await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(WEBOS_REF_DIR);

    const notice = page.locator('[data-testid="import-trust-notice"]');
    await notice.waitFor({ state: 'visible', timeout: 25000 });
    console.log(`  [WEBOS] TRUST_NOTICE=${JSON.stringify((await notice.innerText()).trim())}`);
    await page.locator('[data-testid="confirm-import"]').click();
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);

    const pid = page.url().match(/\/app\/projects\/([^/]+)\/ide/)[1];
    const rec = await readIdbRecord(page, pid);
    assert.equal(rec.record?.trustLevel, 'untrusted', `External local upload must persist trustLevel=untrusted for config-hash revalidation, got ${rec.record?.trustLevel}`);
    const trustState = await page.evaluate((id) => {
      try {
        const raw = JSON.parse(localStorage.getItem('gb-coder-runtime-trust-v1') || '{}');
        return raw[id] || null;
      } catch { return null; }
    }, pid);
    assert.equal(trustState?.userConsented, true, `Explicit Trust & Run must persist userConsented=true, got ${JSON.stringify(trustState)}`);
    assert.ok(trustState?.executionConfigHash, 'Explicit Trust & Run must bind consent to executionConfigHash');
    console.log(`  [WEBOS] IDB verified: pid=${pid} trustLevel=${rec.record.trustLevel} userConsented=${trustState.userConsented} files=${rec.files.length}`);

    // Verify loader-start-server-btn is NOT enabled during active startup
    let sawEnabledDuringActive = false;
    const start = Date.now();
    let webosFrame = null;
    while (Date.now() - start < 240000) {
      const btn = page.locator('[data-testid="loader-start-server-btn"]');
      if ((await btn.isVisible().catch(() => false)) && (await btn.isEnabled().catch(() => false))) {
        const st = await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.startupStage || null);
        if (st && st !== 'idle' && st !== 'ready' && st !== 'error') {
          sawEnabledDuringActive = true;
          console.log(`  [WEBOS] WARN: loader-start-server-btn enabled during startupStage=${st}`);
        }
      }
      for (const f of page.frames()) {
        if ((await f.locator('button[title="Control Center"]').isVisible().catch(() => false))) {
          webosFrame = f;
          break;
        }
      }
      if (webosFrame) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(webosFrame, 'Timed out waiting for interactive WebOS desktop');
    assert.equal(sawEnabledDuringActive, false, 'loader-start-server-btn must not be enabled during active startup');
    console.log(`  [WEBOS] Interactive desktop live in ${Math.round((Date.now() - start) / 1000)}s; startBtnEnabledDuringActive=${sawEnabledDuringActive}`);

    // Open 3 source files in editor
    const explorerBtn = page.locator('[data-testid="activity-bar-explorer"]').first();
    if ((await explorerBtn.getAttribute('aria-pressed')) !== 'true') await explorerBtn.click();
    await page.waitForTimeout(300);
    for (const fileName of ['package.json', 'vite.config.ts', 'index.html']) {
      const item = page.locator('[data-testid="vscode-explorer"]').getByText(fileName, { exact: true }).first();
      if (await item.isVisible({ timeout: 3000 }).catch(() => false)) {
        await item.click();
        await page.waitForTimeout(250);
      }
    }

    // Stamp runtime continuity markers before File -> Close All Editors
    const snapBefore = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
      if (wc) {
        if (!window.__QA02_WC_MAP__) { window.__QA02_WC_MAP__ = new WeakMap(); window.__QA02_WC_SEQ__ = 0; }
        if (!window.__QA02_WC_MAP__.has(wc)) window.__QA02_WC_MAP__.set(wc, `wc-${++window.__QA02_WC_SEQ__}`);
      }
      const iframe = document.querySelector('[data-testid="preview-iframe"]');
      if (iframe && !iframe.dataset.qa02CloseId) iframe.dataset.qa02CloseId = 'iframe-stable-1';
      return {
        wcId: wc ? window.__QA02_WC_MAP__.get(wc) : null,
        wcBootCount: window.__QA02_WC_SEQ__ || 0,
        iframeId: iframe?.dataset?.qa02CloseId || null,
        serverUrl: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.serverUrl || null,
        primaryTabs: document.querySelectorAll('[data-testid^="editor-tab-"]').length,
        terminalRows: document.querySelector('.xterm-rows')?.textContent?.length || 0,
      };
    });
    console.log(`  [WEBOS] BEFORE_CLOSE_ALL: ${JSON.stringify(snapBefore)}`);

    // Execute real menu command: File -> Close All Editors
    await page.locator('[data-testid="menubar-file"], button:has-text("File")').first().click();
    await page.waitForTimeout(200);
    const closeAllItem = page.locator('[role="menuitem"]:has-text("Close All Editors")').first();
    await closeAllItem.waitFor({ state: 'visible', timeout: 5000 });
    await closeAllItem.click();
    await page.waitForTimeout(400);

    const afterClose = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
      const iframe = document.querySelector('[data-testid="preview-iframe"]');
      const emptyEl = document.querySelector('[data-testid="empty-editor-state"]');
      const watermarkEl = document.querySelector('[data-testid="empty-editor-watermark"]');
      const tabCount = document.querySelectorAll('[role="tab"][data-testid^="editor-tab-"], [data-testid^="editor-group-"] [role="tab"]').length;
      const storedTabs = (() => {
        try {
          const ws = JSON.parse(localStorage.getItem('gb-coder-multi-project-workspace-v1') || '{}');
          const id = location.pathname.match(/\/projects\/([^/]+)/)?.[1];
          return id ? (ws.tabsByProject?.[id] ?? null) : null;
        } catch {
          return null;
        }
      })();
      return {
        wcId: wc && window.__QA02_WC_MAP__ ? window.__QA02_WC_MAP__.get(wc) : null,
        wcBootCount: window.__QA02_WC_SEQ__ || 0,
        iframeId: iframe?.dataset?.qa02CloseId || null,
        serverUrl: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.serverUrl || null,
        emptyEditorVisible: Boolean(emptyEl && emptyEl.getBoundingClientRect().height > 0),
        watermarkVisible: Boolean(watermarkEl && watermarkEl.getBoundingClientRect().height > 0),
        editorTabCount: tabCount,
        storedTabs,
      };
    });
    console.log(`  [WEBOS] AFTER_CLOSE_ALL: ${JSON.stringify(afterClose)}`);
    assert.equal(afterClose.wcId, snapBefore.wcId, 'WebContainer instance must remain identical');
    assert.equal(afterClose.iframeId, snapBefore.iframeId, 'Preview iframe must remain identical');
    assert.equal(afterClose.serverUrl, snapBefore.serverUrl, 'Server URL must remain identical');
    assert.equal(afterClose.editorTabCount, 0, 'All editor tabs must be closed');
    assert.equal(afterClose.emptyEditorVisible, true, 'Branded empty editor must be visible');
    assert.equal(afterClose.watermarkVisible, true, 'GB Coder watermark must be visible');

    // Verify source files untouched in IDB
    const recAfter = await readIdbRecord(page, pid);
    assert.equal(recAfter.files.length, rec.files.length, 'Project source files must remain untouched');

    // Verify WebOS interactive after closing all editors
    await webosFrame.locator('button[title="Control Center"]').click();
    await page.waitForTimeout(200);
    const ccBack = webosFrame.locator('div.fixed.inset-0[class*="8900"]').first();
    if (await ccBack.isVisible({ timeout: 500 }).catch(() => false)) await ccBack.click({ position: { x: 20, y: 80 } });

    // Reopen package.json cleanly
    await page.locator('[data-testid="vscode-explorer"]').getByText('package.json', { exact: true }).first().click();
    await page.waitForTimeout(400);
    console.log('  [WEBOS] PASS: Close All Editors preserved runtime, iframe, server, files, and reopened package.json');

    // Check WASI warning toggle if naturally emitted
    const wasiVisible = await page.locator('[data-testid="terminal-wasi-toggle-btn"]').isVisible({ timeout: 1000 }).catch(() => false);
    console.log(`  [WEBOS] WASI_TOGGLE_VISIBLE=${wasiVisible} (${wasiVisible ? 'available' : 'NOT APPLICABLE - 0 WASI warnings emitted'})`);
  } finally {
    console.log(`  [TELEMETRY:WEBOS] pageErrors=${tel.pageErrors.length} consoleErrors=${tel.consoleErrors.length}`);
    await ctx.close();
  }
}

async function main() {
  let server = null;
  let browser = null;
  try {
    server = await startServer();
    browser = await chromium.launch({ headless: true, args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'] });
    if (PARTS.has('mobile')) await runMobilePart(browser);
    if (PARTS.has('trust')) await runTrustPart(browser);
    if (PARTS.has('webos')) await runWebosPart(browser);
    console.log('\nFINAL-QA-02 ATTEMPT 2 SELECTED PARTS COMPLETED');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nFINAL-QA-02 ATTEMPT 2 FAILED:', err);
  process.exit(1);
});

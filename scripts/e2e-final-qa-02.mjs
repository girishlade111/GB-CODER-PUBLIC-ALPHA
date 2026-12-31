/**
 * FINAL-QA-02 — Cross-Feature Integration & Remaining Acceptance Gaps
 *
 * Exercises unmodified production build (dist/app) in isolated disposable
 * Chromium contexts with production-equivalent COOP/COEP headers via
 * scripts/preview-combined.mjs. Creates zero report, screenshot, or evidence
 * files. Never modifies owner browser profile or real projects.
 *
 * Usage:
 *   node scripts/e2e-final-qa-02.mjs --phase=1,2
 *   node scripts/e2e-final-qa-02.mjs --phase=3,4,5
 *   node scripts/e2e-final-qa-02.mjs            (runs all phases)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import JSZip from 'jszip';

const PORT = parseInt(process.env.PORT || '4250', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WEBOS_REF_DIR =
  process.env.WEBOS_REF_DIR ||
  'C:\\Users\\Girish Lade\\AppData\\Local\\Temp\\gb-coder-webos-ref\\girishlade111-webos-0d381cb';

const phaseArg = process.argv.find((a) => a.startsWith('--phase='))?.slice('--phase='.length);
const PHASES = new Set(
  phaseArg ? phaseArg.split(',').map((s) => s.trim()).filter(Boolean) : ['1', '2', '3', '4', '5'],
);

function sha256(strOrBuf) {
  return crypto.createHash('sha256').update(strOrBuf).digest('hex');
}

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
  try {
    child.kill('SIGTERM');
  } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissToasts(page) {
  const offlineToast = page.locator('[data-testid="pwa-offline-ready"]');
  if (await offlineToast.isVisible({ timeout: 250 }).catch(() => false)) {
    await offlineToast.locator('button').first().click().catch(() => {});
  }
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 400 }).catch(() => false)) {
    const btn = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await btn.isVisible().catch(() => false)) await btn.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

function attachTelemetry(page, label) {
  const stats = {
    label,
    pageErrors: [],
    consoleErrors: [],
    failedRequests: [],
  };
  page.on('pageerror', (err) => {
    stats.pageErrors.push(err.message || String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      stats.consoleErrors.push(msg.text().slice(0, 300));
    }
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    const reason = req.failure()?.errorText || 'failed';
    stats.failedRequests.push({ url: url.slice(0, 180), reason, method: req.method() });
  });
  return stats;
}

async function readIdbProject(page, projectId) {
  return page.evaluate(
    (id) =>
      new Promise((resolve) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
          let record = null;
          const files = [];
          const rReq = tx.objectStore('projects').get(id);
          rReq.onsuccess = () => {
            record = rReq.result ?? null;
          };
          const fReq = tx.objectStore('projectFiles').index('projectId').getAll(IDBKeyRange.only(id));
          fReq.onsuccess = () => {
            for (const f of fReq.result || []) files.push(f);
          };
          tx.oncomplete = () => {
            db.close();
            resolve({ record, files });
          };
          tx.onerror = () => {
            db.close();
            resolve({ record: null, files: [] });
          };
        };
        req.onerror = () => resolve({ record: null, files: [] });
      }),
    projectId,
  );
}

async function readAllIdbProjects(page) {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
          let projects = [];
          let files = [];
          tx.objectStore('projects').getAll().onsuccess = (e) => {
            projects = e.target.result || [];
          };
          tx.objectStore('projectFiles').getAll().onsuccess = (e) => {
            files = e.target.result || [];
          };
          tx.oncomplete = () => {
            db.close();
            resolve({ projects, files });
          };
          tx.onerror = () => {
            db.close();
            resolve({ projects: [], files: [] });
          };
        };
        req.onerror = () => resolve({ projects: [], files: [] });
      }),
  );
}

async function seedProject(page, { id, name, projectType, editorStyle = 'vscode', entry, files, folders, trustLevel }) {
  return page.evaluate(
    (proj) =>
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
          const rec = {
            id: proj.id,
            name: proj.name,
            editorStyle: proj.editorStyle,
            projectType: proj.projectType,
            createdAt: now,
            lastOpenedAt: now,
            fileCount: proj.files.length,
          };
          if (proj.entry !== undefined) rec.entry = proj.entry;
          if (proj.folders && proj.folders.length > 0) rec.folders = proj.folders;
          if (proj.trustLevel) rec.trustLevel = proj.trustLevel;
          tx.objectStore('projects').put(rec);
          const fStore = tx.objectStore('projectFiles');
          for (const f of proj.files) {
            fStore.put({
              projectId: proj.id,
              path: f.path,
              content: f.content,
              language: f.language || 'plaintext',
              ...(f.encoding ? { encoding: f.encoding } : {}),
            });
          }
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error || new Error('seedProject failed'));
          };
        };
        req.onerror = () => reject(req.error || new Error('open DB failed'));
      }),
    { id, name, projectType, editorStyle, entry, files, folders, trustLevel },
  );
}

async function readTerminalTail(page) {
  return page.evaluate(() => {
    const xterm = document.querySelector('.xterm-rows');
    if (xterm) return (xterm.textContent || '').slice(-800);
    return '';
  });
}

async function captureRuntimeSnapshot(page) {
  return page.evaluate(() => {
    const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
    if (wc && !window.__QA02_WC_IDS__) {
      window.__QA02_WC_IDS__ = new WeakMap();
      window.__QA02_WC_SEQ__ = 0;
    }
    let wcId = null;
    if (wc) {
      if (!window.__QA02_WC_IDS__.has(wc)) {
        window.__QA02_WC_SEQ__ += 1;
        window.__QA02_WC_IDS__.set(wc, `wc-${window.__QA02_WC_SEQ__}`);
      }
      wcId = window.__QA02_WC_IDS__.get(wc);
    }
    const iframe = document.querySelector('[data-testid="preview-iframe"]');
    if (iframe && !iframe.dataset.qa02IframeId) {
      window.__QA02_IFRAME_SEQ__ = (window.__QA02_IFRAME_SEQ__ || 0) + 1;
      iframe.dataset.qa02IframeId = `iframe-${window.__QA02_IFRAME_SEQ__}`;
    }
    const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
    const svcState = svc?.getState?.() ?? null;
    return {
      wcId,
      wcBootCount: window.__QA02_WC_SEQ__ || 0,
      iframeId: iframe?.dataset?.qa02IframeId || null,
      iframeSrc: iframe?.getAttribute('src') || null,
      serverUrl: svcState?.serverUrl || null,
      startupStage: svcState?.startupStage || null,
    };
  });
}

// Helper: find the real WebOS app frame inside Preview (direct or nested)
async function findWebOSFrame(page) {
  for (const frame of page.frames()) {
    const hasCC = await frame.locator('button[title="Control Center"]').count().catch(() => 0);
    if (hasCC > 0) return frame;
  }
  return null;
}

async function waitForWebOSInteractive(page, timeoutMs = 240000) {
  const start = Date.now();
  let lastLog = 0;
  let trustClicked = false;
  let manualStartClicked = false;

  while (Date.now() - start < timeoutMs) {
    // Check if trust gate is shown
    const reviewTrust = page.locator('[data-testid="review-trust-btn"]');
    if (!trustClicked && (await reviewTrust.isVisible({ timeout: 300 }).catch(() => false))) {
      trustClicked = true;
      console.log('  [P1] Trust gate visible — clicking Review & Trust Project...');
      await reviewTrust.click();
      await page.waitForTimeout(300);
      const trustConfirm = page.locator('[data-testid="repo-trust-confirm-btn"], button:has-text("Trust & Run"), button:has-text("Trust Project")').first();
      if (await trustConfirm.isVisible({ timeout: 3000 }).catch(() => false)) {
        await trustConfirm.click();
        console.log('  [P1] Authorized workspace trust via dialog');
      }
    }

    const startBtn = page.locator('[data-testid="loader-start-server-btn"]');
    if (!manualStartClicked && (await startBtn.isVisible({ timeout: 250 }).catch(() => false)) && (await startBtn.isEnabled().catch(() => false))) {
      const snapNow = await captureRuntimeSnapshot(page);
      if (!snapNow.wcId && !snapNow.serverUrl) {
        manualStartClicked = true;
        console.log('  [P1] Manual start button enabled before boot — clicking...');
        await startBtn.click().catch(() => {});
      }
    }

    const frame = await findWebOSFrame(page);
    if (frame) {
      const ccVisible = await frame.locator('button[title="Control Center"]').isVisible().catch(() => false);
      const spotVisible = await frame.locator('button[title*="Spotlight"]').isVisible().catch(() => false);
      if (ccVisible && spotVisible) {
        console.log(`  [P1] REAL WebOS desktop interactive in ${Math.round((Date.now() - start) / 1000)}s!`);
        return { frame, trustClicked, manualStartClicked };
      }
    }

    if (Date.now() - lastLog > 20000) {
      lastLog = Date.now();
      const snap = await captureRuntimeSnapshot(page);
      const tail = await readTerminalTail(page);
      console.log(`  [P1] Waiting (${Math.round((Date.now() - start) / 1000)}s) stage=${snap.startupStage} url=${snap.serverUrl} wc=${snap.wcId} tail=${JSON.stringify(tail.slice(-180))}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const tail = await readTerminalTail(page);
  throw new Error(`Timed out waiting for interactive WebOS desktop after ${timeoutMs}ms. Tail: ${tail}`);
}

async function runPhase1And2(browser) {
  assert.ok(fs.existsSync(WEBOS_REF_DIR), `WebOS fixture missing at ${WEBOS_REF_DIR}`);
  console.log('\n=== PHASE 1: REAL WEBOS LOCAL FOLDER UPLOAD & INTERACTION ===');

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem('gbcoder_onboarded', 'true');
    } catch {}
  });
  const page = await context.newPage();
  const telemetry = attachTelemetry(page, 'phase1-2-main');
  let popoutTelemetry = null;

  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissToasts(page);

    const createBtn = page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first();
    await createBtn.waitFor({ state: 'visible', timeout: 20000 });
    await createBtn.click();

    await page.locator('[data-testid="new-project-tab-upload"]').click();
    await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(WEBOS_REF_DIR);

    const confirmBtn = page.locator('[data-testid="confirm-import"]');
    await confirmBtn.waitFor({ state: 'visible', timeout: 30000 });
    await confirmBtn.click();

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);

    const projectId = page.url().match(/\/app\/projects\/([^/]+)\/ide/)[1];
    console.log(`  [P1] IMPORTED_PROJECT_ID=${projectId}`);

    const persisted = await readIdbProject(page, projectId);
    assert.equal(persisted.record?.projectType, 'react', 'Expected react projectType');
    assert.equal(persisted.record?.entry, 'src/main.tsx', 'Expected entry src/main.tsx');
    const idbPaths = new Set(persisted.files.map((f) => f.path));
    assert.equal(idbPaths.has('style.css'), false, 'No starter style.css contamination');
    assert.equal(idbPaths.has('script.js'), false, 'No starter script.js contamination');
    console.log(`  [P1] IDB verified: type=${persisted.record.projectType}, entry=${persisted.record.entry}, files=${persisted.files.length}, no starter contamination`);

    // Check trust state immediately after upload
    const trustBefore = persisted.record.trustLevel || 'unset';
    console.log(`  [P1] Initial trustLevel=${trustBefore}`);

    const { frame: webosFrame, trustClicked, manualStartClicked } = await waitForWebOSInteractive(page, 240000);
    const snap0 = await captureRuntimeSnapshot(page);
    console.log(`  [P1] SNAPSHOT_READY: ${JSON.stringify(snap0)} trustClicked=${trustClicked} manualStartClicked=${manualStartClicked}`);

    // Verify styled WebOS (check computed background / non-unstyled body inside frame)
    const styleCheck = await webosFrame.evaluate(() => {
      const root = document.querySelector('#root');
      const sheets = document.styleSheets?.length ?? 0;
      return {
        rootTextLen: (root?.textContent || '').trim().length,
        rootHtmlLen: (root?.innerHTML || '').length,
        stylesheets: sheets,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    });
    assert.ok(styleCheck.rootHtmlLen > 500, 'WebOS root must have substantial rendered DOM');
    assert.ok(styleCheck.stylesheets > 0, 'WebOS must have stylesheets loaded');
    console.log(`  [P1] STYLE_CHECK: ${JSON.stringify(styleCheck)}`);

    // 1. Open and close Control Center
    const ccBtn = webosFrame.locator('button[title="Control Center"]');
    await ccBtn.click();
    await page.waitForTimeout(300);
    const ccOpenText = await webosFrame.evaluate(() => document.body.innerText);
    const ccOpened = /Wi-Fi|Bluetooth|Sound|Display|Focus|Dark Mode|AirDrop/i.test(ccOpenText);
    assert.equal(ccOpened, true, 'Control Center panel must open with real controls');
    // Click Control Center's own backdrop (z-[8900]) to close it cleanly
    const ccBackdrop = webosFrame.locator('div.fixed.inset-0[class*="8900"]').first();
    if (await ccBackdrop.isVisible({ timeout: 500 }).catch(() => false)) {
      await ccBackdrop.click({ position: { x: 20, y: 80 } });
    } else {
      await webosFrame.press('body', 'Escape').catch(() => {});
    }
    await page.waitForTimeout(300);
    console.log('  [P1] PASS: Control Center opened and closed');

    // 2. Open Spotlight Search, enter query, verify UI response, dismiss
    const spotBtn = webosFrame.locator('button[title*="Spotlight"]');
    await spotBtn.click();
    const spotInput = webosFrame.locator('input[placeholder*="Spotlight Search"]');
    await spotInput.waitFor({ state: 'visible', timeout: 5000 });
    await spotInput.fill('2+2');
    await page.waitForTimeout(250);
    const spotTextMath = await webosFrame.evaluate(() => document.body.innerText);
    const mathResp = spotTextMath.includes('4') || /Calculator|Notes|Finder/i.test(spotTextMath);
    assert.equal(mathResp, true, 'Spotlight must respond meaningfully to query');
    await spotInput.fill('Notes');
    await page.waitForTimeout(250);
    const spotTextNotes = await webosFrame.evaluate(() => document.body.innerText);
    assert.ok(/Notes/i.test(spotTextNotes), 'Spotlight must show Notes match');
    await webosFrame.press('input[placeholder*="Spotlight Search"]', 'Escape');
    await spotInput.waitFor({ state: 'hidden', timeout: 5000 }).catch(async () => {
      await spotBtn.click();
    });
    console.log('  [P1] PASS: Spotlight opened, responded to "2+2" and "Notes", dismissed');

    // 3. Interact with a desktop app/window (open Calculator via Spotlight Enter, verify window, close it)
    await spotBtn.click();
    await spotInput.waitFor({ state: 'visible', timeout: 5000 });
    await spotInput.fill('Calculator');
    await page.waitForTimeout(250);
    await spotInput.press('Enter');
    await page.waitForTimeout(500);
    const closeWinBtns = webosFrame.locator('button[aria-label="Close window"]');
    const winCount = await closeWinBtns.count();
    assert.ok(winCount >= 1, `Expected at least 1 open window after launching Calculator, got ${winCount}`);
    await closeWinBtns.first().click();
    await page.waitForTimeout(300);
    console.log(`  [P1] PASS: Desktop window launched & interacted (windowsBeforeClose=${winCount})`);

    // 4. Toggle WASI collapsed/raw output when available
    const wasiToggle = page.locator('[data-testid="terminal-wasi-toggle-btn"]');
    const wasiVisible = await wasiToggle.isVisible({ timeout: 2000 }).catch(() => false);
    if (wasiVisible) {
      const labelBefore = await wasiToggle.textContent();
      const pressedBefore = await wasiToggle.getAttribute('aria-pressed');
      await wasiToggle.click();
      await page.waitForTimeout(200);
      const labelAfter = await wasiToggle.textContent();
      const pressedAfter = await wasiToggle.getAttribute('aria-pressed');
      assert.notEqual(pressedBefore, pressedAfter, 'WASI toggle aria-pressed must flip');
      await wasiToggle.click();
      console.log(`  [P1] PASS: WASI toggle flipped (${labelBefore?.trim()} -> ${labelAfter?.trim()})`);
    } else {
      console.log('  [P1] INFO: WASI toggle not visible (0 WASI warnings emitted in this run)');
    }

    // 5. Close all editor tabs while WebOS is running, verify empty editor & live WebOS, reopen a source file
    let closedTabs = 0;
    for (let i = 0; i < 15; i++) {
      const closeBtn = page.locator('[data-testid="editor-tab-close"], [aria-label^="Close "]').first();
      // Narrow specifically to editor tab bar close buttons so we don't close sidebar
      const tabClose = page.locator('[data-testid^="editor-tab-"] button[aria-label^="Close"], [role="tab"] button[aria-label*="Close"]').first();
      if (!(await tabClose.isVisible({ timeout: 300 }).catch(() => false))) break;
      await tabClose.click();
      closedTabs++;
      await page.waitForTimeout(100);
    }
    const emptyEditorVisible = await page.locator('[data-testid="editor-empty-state"]').isVisible({ timeout: 3000 }).catch(() => false);
    console.log(`  [P1] Closed ${closedTabs} editor tab(s), emptyEditorVisible=${emptyEditorVisible}`);

    // Reopen a source file from Explorer
    const explorerBtn = page.locator('[data-testid="activity-bar-explorer"]').first();
    if (await explorerBtn.isVisible().catch(() => false)) {
      const pressed = await explorerBtn.getAttribute('aria-pressed');
      if (pressed !== 'true') await explorerBtn.click();
      await page.waitForTimeout(300);
    }
    const pkgItem = page.locator('[data-testid="vscode-explorer"]').getByText('package.json', { exact: true }).first();
    if (await pkgItem.isVisible({ timeout: 3000 }).catch(() => false)) {
      await pkgItem.click();
      await page.waitForTimeout(400);
      console.log('  [P1] Reopened package.json in editor');
    } else {
      console.log('  [P1] INFO: package.json tree item not directly visible in explorer');
    }

    // Verify WebOS interactivity & runtime continuity after all UI ops
    const frameAfterOps = await findWebOSFrame(page);
    assert.ok(frameAfterOps, 'WebOS frame must remain mounted after tab close & reopen');
    await frameAfterOps.locator('button[title="Control Center"]').click();
    await page.waitForTimeout(200);
    const ccBackAfter = frameAfterOps.locator('div.fixed.inset-0[class*="8900"]').first();
    if (await ccBackAfter.isVisible({ timeout: 500 }).catch(() => false)) {
      await ccBackAfter.click({ position: { x: 20, y: 80 } });
    }

    const snapAfter = await captureRuntimeSnapshot(page);
    console.log(`  [P1] SNAPSHOT_AFTER_OPS: ${JSON.stringify(snapAfter)}`);
    assert.equal(snapAfter.wcId, snap0.wcId, 'WebContainer instance ID must remain unchanged');
    assert.equal(snapAfter.wcBootCount, snap0.wcBootCount, 'WebContainer boot count must remain unchanged');
    assert.equal(snapAfter.iframeId, snap0.iframeId, 'Preview iframe DOM node must NOT remount');
    assert.equal(snapAfter.serverUrl, snap0.serverUrl, 'Server URL must remain unchanged');
    console.log('  [P1] PASS: Phase 1 runtime continuity strictly preserved!');

    // =========================================================================
    // PHASE 2A: EXTERNAL PREVIEW POPOUT
    // =========================================================================
    if (PHASES.has('2')) {
      console.log('\n=== PHASE 2A: EXTERNAL PREVIEW POPOUT ===');
      const openBtn = page.locator('[data-testid="preview-open-new-tab-btn"]');
      await openBtn.waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(await openBtn.isDisabled(), false, 'Open in New Window must be enabled when server ready');

      const [popout] = await Promise.all([
        context.waitForEvent('page', { timeout: 15000 }),
        openBtn.click(),
      ]);
      popoutTelemetry = attachTelemetry(popout, 'phase2a-popout');
      await popout.waitForLoadState('domcontentloaded', { timeout: 30000 });
      const popoutUrl = popout.url();
      console.log(`  [P2A] POPOUT_URL=${popoutUrl}`);
      const provenanceMatch =
        popoutUrl.includes(projectId) ||
        (snap0.serverUrl && popoutUrl.startsWith(snap0.serverUrl));

      // Wait for real WebOS desktop inside popout
      let popoutFrame = null;
      const pStart = Date.now();
      while (Date.now() - pStart < 60000) {
        for (const f of popout.frames()) {
          if ((await f.locator('button[title="Control Center"]').count().catch(() => 0)) > 0) {
            popoutFrame = f;
            break;
          }
        }
        if (popoutFrame) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const popoutText = await popout.evaluate(() => (document.body?.innerText || '').slice(0, 300)).catch(() => '');
      console.log(`  [P2A] popoutHasWebOS=${Boolean(popoutFrame)} provenanceMatch=${provenanceMatch} bodySample=${JSON.stringify(popoutText.slice(0, 140))}`);

      if (popoutFrame) {
        const pcc = popoutFrame.locator('button[title="Control Center"]');
        await pcc.click();
        await popout.waitForTimeout(250);
        const popOpen = /Wi-Fi|Bluetooth|Sound|Display/i.test(await popoutFrame.evaluate(() => document.body.innerText));
        assert.equal(popOpen, true, 'Popout Control Center must open on click');
        const pBack = popoutFrame.locator('div.fixed.inset-0[class*="8900"]').first();
        if (await pBack.isVisible({ timeout: 500 }).catch(() => false)) {
          await pBack.click({ position: { x: 20, y: 80 } });
        }
        console.log('  [P2A] PASS: Interacted with live WebOS inside external Preview popout');
      }

      // Close external window & confirm original IDE Preview and dev server remain alive
      await popout.close();
      await page.waitForTimeout(500);
      const snapPostPopout = await captureRuntimeSnapshot(page);
      assert.equal(snapPostPopout.wcId, snap0.wcId, 'Original WebContainer must remain alive after closing popout');
      assert.equal(snapPostPopout.serverUrl, snap0.serverUrl, 'Original dev server URL must remain alive');
      const liveFrame = await findWebOSFrame(page);
      assert.ok(liveFrame, 'Original IDE Preview must remain live after closing popout');
      await liveFrame.locator('button[title="Control Center"]').click();
      await page.waitForTimeout(200);
      const liveBack = liveFrame.locator('div.fixed.inset-0[class*="8900"]').first();
      if (await liveBack.isVisible({ timeout: 500 }).catch(() => false)) {
        await liveBack.click({ position: { x: 20, y: 80 } });
      }
      console.log(`  [P2A] PASS: Original Preview survived popout close (${JSON.stringify(snapPostPopout)})`);

      // =========================================================================
      // PHASE 2B: MOBILE PREVIEW (390x844)
      // =========================================================================
      console.log('\n=== PHASE 2B: MOBILE PREVIEW (390x844) ===');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);

      const mobileMeasure = await page.evaluate(() => {
        const rightPanel = document.querySelector('[data-testid="vscode-right-panel"]');
        const bar = document.querySelector('[data-testid="preview-toolbar"]');
        const root = document.querySelector('[data-testid="preview-panel-root"]');
        const rpRect = rightPanel?.getBoundingClientRect();
        const barRect = bar?.getBoundingClientRect();
        const btns = bar ? Array.from(bar.querySelectorAll('button')).filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }) : [];
        const clippedBtns = btns.filter((b) => {
          const r = b.getBoundingClientRect();
          return barRect && (r.left < barRect.left - 1 || r.right > barRect.right + 1 || r.right > window.innerWidth + 1);
        }).map((b) => b.getAttribute('aria-label') || b.getAttribute('data-testid'));
        return {
          vpW: window.innerWidth,
          vpH: window.innerHeight,
          docScrollW: document.documentElement.scrollWidth,
          rightPanelVisible: Boolean(rightPanel && rpRect && rpRect.width > 0 && rpRect.height > 0),
          rightPanelRect: rpRect ? { x: Math.round(rpRect.x), y: Math.round(rpRect.y), w: Math.round(rpRect.width), h: Math.round(rpRect.height) } : null,
          barRect: barRect ? { x: Math.round(barRect.x), w: Math.round(barRect.width) } : null,
          barScrollW: bar ? Math.round(bar.scrollWidth) : null,
          barClientW: bar ? Math.round(bar.clientWidth) : null,
          tier: root?.getAttribute('data-toolbar-tier') || null,
          clippedBtns,
          previewIframeRect: (() => {
            const el = document.querySelector('[data-testid="preview-iframe"]');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
          })(),
        };
      });
      console.log(`  [P2B] INITIAL_MOBILE_MEASURE: ${JSON.stringify(mobileMeasure)}`);

      // Try toggling Preview off and back on using Toggle Secondary Side Bar button
      const secToggle = page.locator('button[aria-label="Toggle Secondary Side Bar"]').first();
      if (await secToggle.isVisible({ timeout: 2000 }).catch(() => false)) {
        const beforePressed = await secToggle.getAttribute('aria-pressed');
        console.log(`  [P2B] Toggle Secondary Side Bar aria-pressed=${beforePressed}`);
        if (beforePressed === 'true') {
          await secToggle.click();
          await page.waitForTimeout(300);
        }
        await secToggle.click();
        await page.waitForTimeout(400);
      }

      const afterReopen = await page.evaluate(() => {
        const rightPanel = document.querySelector('[data-testid="vscode-right-panel"]');
        const bar = document.querySelector('[data-testid="preview-toolbar"]');
        const rpRect = rightPanel?.getBoundingClientRect();
        const barRect = bar?.getBoundingClientRect();
        return {
          vpW: window.innerWidth,
          docScrollW: document.documentElement.scrollWidth,
          rightPanelRect: rpRect ? { x: Math.round(rpRect.x), y: Math.round(rpRect.y), w: Math.round(rpRect.width), h: Math.round(rpRect.height) } : null,
          barScrollW: bar ? Math.round(bar.scrollWidth) : null,
          barClientW: bar ? Math.round(bar.clientWidth) : null,
          barOffscreenRight: barRect ? Math.round(barRect.right - window.innerWidth) : null,
        };
      });
      console.log(`  [P2B] AFTER_REOPEN_MEASURE: ${JSON.stringify(afterReopen)}`);

      // Test Devices, Tools, More menus at 390x844 if visible
      for (const [btnSel, menuSel, name] of [
        ['[data-testid="preview-devices-btn"]', '[data-testid="preview-menu-devices"]', 'Devices'],
        ['[data-testid="preview-tools-btn"]', '[data-testid="preview-menu-tools"]', 'Tools'],
        ['[data-testid="preview-more-btn"]', '[data-testid="preview-menu-more"]', 'More'],
      ]) {
        const btn = page.locator(btnSel);
        if (await btn.isVisible({ timeout: 1500 }).catch(() => false)) {
          await btn.click({ timeout: 3000 }).catch((e) => console.log(`  [P2B] WARN: ${name} click failed: ${e.message}`));
          const menu = page.locator(menuSel);
          if (await menu.isVisible({ timeout: 2000 }).catch(() => false)) {
            const box = await menu.boundingBox();
            const inBounds = box && box.x >= -1 && box.x + box.width <= 391 && box.y >= -1 && box.y + box.height <= 845;
            console.log(`  [P2B] MENU ${name}: box=${JSON.stringify(box)} inBounds=${inBounds}`);
            await page.keyboard.press('Escape');
            await page.waitForTimeout(150);
            const focusBack = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
            console.log(`  [P2B] MENU ${name} Escape focusRestore=${focusBack}`);
          } else {
            console.log(`  [P2B] MENU ${name}: did not open`);
          }
        } else {
          console.log(`  [P2B] MENU ${name}: trigger not visible at 390x844`);
        }
      }
    }
  } finally {
    console.log(`  [TELEMETRY:P1-2] main pageErrors=${telemetry.pageErrors.length} consoleErrors=${telemetry.consoleErrors.length} failedReqs=${telemetry.failedRequests.length}`);
    if (telemetry.pageErrors.length) console.log('    pageErrors:', telemetry.pageErrors);
    if (telemetry.consoleErrors.length) console.log('    consoleErrors:', telemetry.consoleErrors.slice(0, 10));
    if (telemetry.failedRequests.length) console.log('    failedReqs:', telemetry.failedRequests.slice(0, 10));
    if (popoutTelemetry) {
      console.log(`  [TELEMETRY:P2A] popout pageErrors=${popoutTelemetry.pageErrors.length} consoleErrors=${popoutTelemetry.consoleErrors.length} failedReqs=${popoutTelemetry.failedRequests.length}`);
    }
    await context.close();
  }
}

async function runPhase3(browser) {
  console.log('\n=== PHASE 3: EMPTY-FOLDER BACKUP & RESTORE INTEGRITY ===');
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await ctx1.addInitScript(() => { try { window.localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });
  await ctx2.addInitScript(() => { try { window.localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });

  const page1 = await ctx1.newPage();
  const page2 = await ctx2.newPage();
  const t1 = attachTelemetry(page1, 'p3-export');
  const t2 = attachTelemetry(page2, 'p3-restore');

  // Representative tiny valid 1x1 PNG binary (base64)
  const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const expectedFolders = ['assets/icons', 'components', 'src/nested/empty', 'docs/日本語'];
  const srcProjId = `qa02-backup-src-${Date.now().toString(36)}`;

  try {
    await page1.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissToasts(page1);

    await seedProject(page1, {
      id: srcProjId,
      name: 'QA02 Folder Backup Test',
      projectType: 'plain',
      editorStyle: 'vscode',
      entry: 'src/app.ts',
      folders: expectedFolders,
      files: [
        { path: 'src/app.ts', language: 'typescript', content: 'export const ok = true;\n' },
        { path: 'components/.gitkeep', language: 'plaintext', content: '# intentional user gitkeep\n' },
        { path: 'assets/pixel.png', language: 'plaintext', content: PNG_BASE64, encoding: 'base64' },
        { path: 'docs/café-note.txt', language: 'plaintext', content: 'Unicode content: café 日本語\n' },
      ],
    });

    await page1.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page1.waitForSelector('[data-testid="dashboard-backup"]', { timeout: 20000 });

    const beforeRec = await readIdbProject(page1, srcProjId);
    console.log(`  [P3] BEFORE_EXPORT: fileCount=${beforeRec.record?.fileCount} files=${beforeRec.files.length} folders=${JSON.stringify(beforeRec.record?.folders)}`);

    // Export via actual Backup modal UI
    await page1.locator('[data-testid="dashboard-backup"]').click();
    await page1.waitForSelector('[data-testid="backup-restore-modal"]', { timeout: 5000 });
    const [download] = await Promise.all([
      page1.waitForEvent('download', { timeout: 15000 }),
      page1.locator('[data-testid="btn-export-backup"]').click(),
    ]);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    const zipBuf = Buffer.concat(chunks);
    console.log(`  [P3] EXPORTED_ZIP: ${download.suggestedFilename()} (${zipBuf.length} bytes)`);

    // Inspect ZIP entries directly
    const zip = await new JSZip().loadAsync(zipBuf);
    const dirEntries = Object.keys(zip.files).filter((k) => zip.files[k].dir && k.startsWith(`projects/${srcProjId}/files/`));
    const metaJson = JSON.parse(await zip.file(`projects/${srcProjId}/metadata.json`).async('string'));
    const manifestJson = JSON.parse(await zip.file('manifest.json').async('string'));
    console.log(`  [P3] ZIP_DIR_ENTRIES=${JSON.stringify(dirEntries)}`);
    console.log(`  [P3] META_FOLDERS=${JSON.stringify(metaJson.folders)}`);
    console.log(`  [P3] MANIFEST_FILE_COUNT=${manifestJson.exportedFileCount} META_FILE_COUNT=${metaJson.fileCount}`);

    // Restore into isolated Profile 2 via UI
    await page2.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissToasts(page2);
    await page2.locator('[data-testid="dashboard-restore"]').click();
    await page2.waitForSelector('[data-testid="backup-restore-modal"]', { timeout: 5000 });

    const fileInput = page2.locator('[data-testid="input-restore-file"]');
    const tmpZip = path.join(process.env.TEMP || '/tmp', `qa02-backup-${Date.now()}.zip`);
    fs.writeFileSync(tmpZip, zipBuf);
    try {
      await fileInput.setInputFiles(tmpZip);
      const execBtn = page2.locator('[data-testid="btn-confirm-restore"]');
      await execBtn.waitFor({ state: 'visible', timeout: 10000 });
      await execBtn.click();
      await page2.waitForSelector('text=Restore Completed Successfully!', { timeout: 10000 });
      await page2.locator('button:has-text("Done & View Projects")').click().catch(() => {});
      await page2.waitForTimeout(500);
    } finally {
      try { fs.unlinkSync(tmpZip); } catch {}
    }

    const restoredAll = await readAllIdbProjects(page2);
    const restoredProj = restoredAll.projects.find((p) => p.name === 'QA02 Folder Backup Test');
    const restoredFiles = restoredProj ? restoredAll.files.filter((f) => f.projectId === restoredProj.id) : [];
    const byPath = new Map(restoredFiles.map((f) => [f.path, f]));

    console.log(`  [P3] RESTORED_PROJECT: found=${Boolean(restoredProj)} fileCount=${restoredProj?.fileCount} actualFiles=${restoredFiles.length} folders=${JSON.stringify(restoredProj?.folders)}`);
    console.log(`  [P3] RESTORED_GITKEEP_EXACT=${byPath.get('components/.gitkeep')?.content === '# intentional user gitkeep\n'}`);
    console.log(`  [P3] RESTORED_BINARY_EXACT=${byPath.get('assets/pixel.png')?.content === PNG_BASE64 && byPath.get('assets/pixel.png')?.encoding === 'base64'}`);
    console.log(`  [P3] RESTORED_UNICODE_FILE_EXACT=${byPath.get('docs/café-note.txt')?.content === 'Unicode content: café 日本語\n'}`);

    const missingFolders = expectedFolders.filter((f) => !(restoredProj?.folders || []).includes(f));
    console.log(`  [P3] MISSING_FOLDERS_AFTER_ROUNDTRIP=${JSON.stringify(missingFolders)}`);

    // Also test legacy backup (no folders field) compatibility and unsafe path rejection
    const legacyZip = await new JSZip().loadAsync(zipBuf);
    const legacyManifest = JSON.parse(await legacyZip.file('manifest.json').async('string'));
    for (const p of legacyManifest.projects) delete p.folders;
    legacyZip.file('manifest.json', JSON.stringify(legacyManifest, null, 2));
    const legacyBuf = await legacyZip.generateAsync({ type: 'nodebuffer' });
    const legacyTmp = path.join(process.env.TEMP || '/tmp', `qa02-legacy-${Date.now()}.zip`);
    fs.writeFileSync(legacyTmp, legacyBuf);
    try {
      await page2.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
      await dismissToasts(page2);
      await page2.locator('[data-testid="dashboard-restore"]').click();
      await page2.waitForSelector('[data-testid="backup-restore-modal"]', { timeout: 5000 });
      await page2.locator('[data-testid="input-restore-file"]').setInputFiles(legacyTmp);
      await page2.waitForTimeout(800);
      const modalText = await page2.locator('[data-testid="backup-restore-modal"]').innerText();
      console.log(`  [P3] LEGACY_COMPAT_VISIBLE=${/QA02 Folder Backup Test|1 project|Restore/i.test(modalText)}`);
    } finally {
      try { fs.unlinkSync(legacyTmp); } catch {}
    }

    // Check unsafe archive path rejection (leading traversal file & directory)
    const unsafeZip = new JSZip();
    unsafeZip.folder('../escape');
    unsafeZip.file('../pwn.txt', 'bad');
    unsafeZip.file('manifest.json', JSON.stringify(legacyManifest, null, 2));
    const unsafeBuf = await unsafeZip.generateAsync({ type: 'nodebuffer' });
    const unsafeTmp = path.join(process.env.TEMP || '/tmp', `qa02-unsafe-${Date.now()}.zip`);
    fs.writeFileSync(unsafeTmp, unsafeBuf);
    try {
      await page2.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
      await dismissToasts(page2);
      await page2.locator('[data-testid="dashboard-restore"]').click();
      await page2.waitForSelector('[data-testid="backup-restore-modal"]', { timeout: 5000 });
      await page2.locator('[data-testid="input-restore-file"]').setInputFiles(unsafeTmp);
      await page2.waitForTimeout(1000);
      const errText = await page2.locator('[data-testid="backup-restore-modal"]').innerText();
      const rejected = /absolute|traversal|invalid|error|unsafe|failed|forbidden|not allowed|dangerous/i.test(errText);
      console.log(`  [P3] UNSAFE_PATH_REJECTED=${rejected} fullModal=${JSON.stringify(errText.replace(/\s+/g, ' '))}`);
      assert.equal(rejected, true, `Unsafe traversal path must be rejected in restore modal: ${errText}`);
    } finally {
      try { fs.unlinkSync(unsafeTmp); } catch {}
    }

    assert.equal(missingFolders.length, 0, `Empty folders lost in backup/restore round trip: ${JSON.stringify(missingFolders)}`);
  } finally {
    console.log(`  [TELEMETRY:P3] p1_err=${t1.pageErrors.length}/${t1.consoleErrors.length} p2_err=${t2.pageErrors.length}/${t2.consoleErrors.length}`);
    await ctx1.close();
    await ctx2.close();
  }
}

async function runPhase4(browser) {
  console.log('\n=== PHASE 4: GB ASSIST ACTUAL TOOL EXECUTION CONTINUITY ===');
  const PROVIDER_ID = 'local-qa02-test';
  const MODEL_ID = 'local-qa02-model';
  const SYNTHETIC_BASE = 'https://qa02-test.invalid/v1';

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(
    ({ providerId, modelId, baseUrl }) => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
        window.localStorage.setItem(
          'gbcoder_custom_providers_v1',
          JSON.stringify([
            {
              id: providerId,
              name: 'Local QA02 Test',
              baseUrl,
              models: [{ id: modelId, name: 'Local QA02 Model' }],
              createdAt: Date.now(),
            },
          ]),
        );
        window.localStorage.setItem('gb-assist-active-provider', providerId);
        window.sessionStorage.setItem(`gbcoder_ai_key_session_${providerId}`, 'sk-local-test-only');
        window.sessionStorage.setItem(
          `gbcoder_ai_key_session_${providerId}_origins`,
          JSON.stringify([new URL(baseUrl).origin]),
        );
      } catch {}

      const harness = {
        mode: 'write-approve',
        providerRequests: 0,
        toolCallsProposed: 0,
        toolResultsReceived: 0,
        lastToolResult: null,
        requests: [],
      };
      window.__QA02_AI__ = harness;

      const origFetch = window.fetch.bind(window);
      const enc = new TextEncoder();
      const chunkLine = (delta, finishReason = null) =>
        enc.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-qa02',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: modelId,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`,
        );

      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith(baseUrl)) return origFetch(input, init);
        if (url.includes('/models')) {
          return new Response(JSON.stringify({ data: [{ id: modelId, object: 'model' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        harness.providerRequests += 1;
        const body = init?.body ? JSON.parse(init.body) : {};
        const messages = body.messages || [];
        const lastMsg = messages[messages.length - 1];
        const hasToolMsg = lastMsg?.role === 'tool';
        if (hasToolMsg) {
          harness.toolResultsReceived += 1;
          harness.lastToolResult = lastMsg?.content ?? null;
        }
        harness.requests.push({ idx: harness.providerRequests, mode: harness.mode, hasToolMsg });

        const stream = new ReadableStream({
          start(controller) {
            if (!hasToolMsg && harness.mode === 'write-approve') {
              harness.toolCallsProposed += 1;
              controller.enqueue(chunkLine({ role: 'assistant', content: 'Updating index.html heading.' }));
              controller.enqueue(
                chunkLine({
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_qa02_edit_approve',
                      type: 'function',
                      function: {
                        name: 'propose_file_edit',
                        arguments: JSON.stringify({
                          path: 'index.html',
                          newContent: '<!doctype html><html><body><h1 id="qa02-heading">QA02_APPROVED_CONTENT</h1></body></html>',
                        }),
                      },
                    },
                  ],
                }),
              );
              controller.enqueue(chunkLine({}, 'tool_calls'));
            } else if (!hasToolMsg && harness.mode === 'write-deny') {
              harness.toolCallsProposed += 1;
              controller.enqueue(chunkLine({ role: 'assistant', content: 'Proposing rejected file.' }));
              controller.enqueue(
                chunkLine({
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_qa02_create_deny',
                      type: 'function',
                      function: {
                        name: 'create_file',
                        arguments: JSON.stringify({
                          path: 'rejected.txt',
                          content: 'MUST_NOT_EXIST',
                        }),
                      },
                    },
                  ],
                }),
              );
              controller.enqueue(chunkLine({}, 'tool_calls'));
            } else {
              controller.enqueue(chunkLine({ role: 'assistant', content: 'QA02_TURN_COMPLETE' }));
              controller.enqueue(chunkLine({}, 'stop'));
            }
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      };
    },
    { providerId: PROVIDER_ID, modelId: MODEL_ID, baseUrl: SYNTHETIC_BASE },
  );

  const page = await context.newPage();
  const telemetry = attachTelemetry(page, 'phase4');
  const projectId = `qa02-ai-${Date.now().toString(36)}`;

  try {
    await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: projectId,
      name: 'QA02 AI Tool Continuity',
      projectType: 'plain',
      editorStyle: 'vscode',
      entry: 'index.html',
      files: [
        {
          path: 'index.html',
          language: 'html',
          content: '<!doctype html><html><body><h1 id="qa02-heading">INITIAL_HEADING</h1></body></html>',
        },
      ],
    });

    await page.goto(`${BASE_URL}/app/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);

    // Ensure GB Assist is open
    const assistPanel = page.locator('[data-testid="code-assist-panel"]').first();
    if (!(await assistPanel.isVisible({ timeout: 2000 }).catch(() => false))) {
      await page.locator('[data-testid="activity-bar-code-assist"]').click();
      await assistPanel.waitFor({ state: 'visible', timeout: 8000 });
    }

    // Switch to Code mode
    const pill = page.locator('[data-testid="ai-mode-selector-pill"]').first();
    if (!(await pill.textContent().catch(() => ''))?.includes('Code')) {
      await pill.click();
      await page.locator('[data-testid="mode-option-Code"]').click();
    }

    // 1. Trigger propose_file_edit approval
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Update index.html heading');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();
    await page.waitForSelector('[data-testid="apply-single-edit-btn"]', { timeout: 10000 });

    // 2. Move GB Assist to right sidebar while approval is pending
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-testid="vscode-right-panel"] [data-testid="apply-single-edit-btn"]').count(), 1);

    // 3. Switch to Preview and back to GB Assist
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.waitForTimeout(200);
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    assert.equal(await page.locator('[data-testid="vscode-right-panel"] [data-testid="apply-single-edit-btn"]').count(), 1);

    // 4. Apply exactly once
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="apply-single-edit-btn"]').click();
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('[data-testid="apply-single-edit-btn"]').count(), 0, 'Apply button must clear after single apply');

    // 5. Verify actual IDB file mutation (wait briefly for autosave debounce if needed)
    let idbAfter = await readIdbProject(page, projectId);
    let idxContent = idbAfter.files.find((f) => f.path === 'index.html')?.content || '';
    if (!idxContent.includes('QA02_APPROVED_CONTENT')) {
      await page.waitForTimeout(1500);
      idbAfter = await readIdbProject(page, projectId);
      idxContent = idbAfter.files.find((f) => f.path === 'index.html')?.content || '';
    }
    assert.ok(idxContent.includes('QA02_APPROVED_CONTENT'), `Expected index.html to contain QA02_APPROVED_CONTENT, got: ${idxContent}`);
    console.log('  [P4] PASS: Approved propose_file_edit mutated index.html in project storage');

    // 6. Verify Preview receives updated content
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.waitForTimeout(1200);
    let previewUpdated = false;
    for (const f of page.frames()) {
      const txt = await f.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (txt.includes('QA02_APPROVED_CONTENT')) {
        previewUpdated = true;
        break;
      }
    }
    console.log(`  [P4] PREVIEW_RECEIVED_CHANGE=${previewUpdated}`);

    // 7. Close GB Assist on right and reopen on opposite (left) side
    await page.locator('[data-testid="right-panel-tab-remove-assist"]').click();
    await page.waitForTimeout(300);
    await page.locator('[data-testid="activity-bar-code-assist"]').click();
    await page.waitForSelector('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]', { timeout: 5000 });
    const leftChat = await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]').textContent();
    assert.ok(leftChat?.includes('Updating index.html heading') && leftChat?.includes('Applied'), 'Conversation & Applied status must persist on opposite sidebar');
    console.log('  [P4] PASS: Conversation & Applied state persisted after closing right and reopening left');

    // 8. Test Reject path causes zero side effects
    const statsBeforeDeny = await page.evaluate(() => ({ ...window.__QA02_AI__ }));
    await page.evaluate(() => {
      window.__QA02_AI__.mode = 'write-deny';
    });
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Try creating rejected.txt');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();
    const rejectBtn = page.locator('[data-testid="code-assist-panel"] button:has-text("Reject")').first();
    const rejectVis = await rejectBtn.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
    if (!rejectVis) {
      const chatDump = await page.locator('[data-testid="code-assist-chat-body"]').innerText().catch(() => '');
      const aiStats = await page.evaluate(() => window.__QA02_AI__);
      throw new Error(`Reject button did not appear. aiStats=${JSON.stringify(aiStats)} chat=${JSON.stringify(chatDump.slice(-400))}`);
    }
    await rejectBtn.click();
    await page.waitForTimeout(1000);
    const idbAfterDeny = await readIdbProject(page, projectId);
    assert.equal(idbAfterDeny.files.some((f) => f.path === 'rejected.txt'), false, 'Rejected create_file must NOT create file');

    const finalStats = await page.evaluate(() => window.__QA02_AI__);
    console.log(`  [P4] TOOL_STATS: providerRequests=${finalStats.providerRequests} toolCallsProposed=${finalStats.toolCallsProposed} toolResultsReceived=${finalStats.toolResultsReceived} (beforeDeny reqs=${statsBeforeDeny.providerRequests})`);
    console.log('  [P4] PASS: Reject caused zero file side effects');
  } finally {
    console.log(`  [TELEMETRY:P4] pageErrors=${telemetry.pageErrors.length} consoleErrors=${telemetry.consoleErrors.length} failedReqs=${telemetry.failedRequests.length}`);
    if (telemetry.pageErrors.length) console.log('    pageErrors:', telemetry.pageErrors);
    if (telemetry.consoleErrors.length) console.log('    consoleErrors:', telemetry.consoleErrors);
    await context.close();
  }
}

async function runPhase5(browser) {
  console.log('\n=== PHASE 5: CROSS-PROJECT ISOLATION & GUEST PERSISTENCE ===');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => { try { window.localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });
  const page = await context.newPage();
  const telemetry = attachTelemetry(page, 'phase5');

  const projA = `qa02-proj-a-${Date.now().toString(36)}`;
  const projB = `qa02-proj-b-${Date.now().toString(36)}`;

  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: projA,
      name: 'QA02 Project A',
      projectType: 'plain',
      editorStyle: 'vscode',
      entry: 'index.html',
      trustLevel: 'trusted',
      files: [
        { path: 'index.html', language: 'html', content: '<!doctype html><html><body><h1>PROJECT_A_UNIQUE_MARKER</h1></body></html>' },
        { path: 'alpha.js', language: 'javascript', content: 'export const proj = "A";\n' },
      ],
    });
    await seedProject(page, {
      id: projB,
      name: 'QA02 Project B',
      projectType: 'plain',
      editorStyle: 'vscode',
      entry: 'index.html',
      folders: ['empty-b/nested', 'assets-b'],
      files: [
        { path: 'index.html', language: 'html', content: '<!doctype html><html><body><h1>PROJECT_B_UNIQUE_MARKER</h1></body></html>' },
      ],
    });

    // Open Project A
    await page.goto(`${BASE_URL}/app/projects/${projA}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);
    await page.waitForTimeout(800);
    const previewHasA = async () => {
      for (const f of page.frames()) {
        if ((await f.evaluate(() => document.body?.innerText || '').catch(() => '')).includes('PROJECT_A_UNIQUE_MARKER')) return true;
      }
      return false;
    };
    const previewHasB = async () => {
      for (const f of page.frames()) {
        if ((await f.evaluate(() => document.body?.innerText || '').catch(() => '')).includes('PROJECT_B_UNIQUE_MARKER')) return true;
      }
      return false;
    };
    console.log(`  [P5] OPEN_A: previewHasA=${await previewHasA()}`);

    // Switch A -> B
    await page.goto(`${BASE_URL}/app/projects/${projB}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);
    await page.waitForTimeout(1000);
    const bSawA = await previewHasA();
    const bSawB = await previewHasB();
    const recB = await readIdbProject(page, projB);
    assert.equal(bSawA, false, 'Project A preview must NOT leak into Project B');
    assert.deepEqual([...(recB.record?.folders || [])].sort(), ['assets-b', 'empty-b/nested'], 'Project B folders must persist across switch');
    console.log(`  [P5] SWITCH_B: previewHasA=${bSawA} previewHasB=${bSawB} folders=${JSON.stringify(recB.record?.folders)}`);

    // Switch B -> A
    await page.goto(`${BASE_URL}/app/projects/${projA}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);
    await page.waitForTimeout(1000);
    const a2SawA = await previewHasA();
    const a2SawB = await previewHasB();
    assert.equal(a2SawB, false, 'Project B preview must NOT leak back into Project A');
    const recA = await readIdbProject(page, projA);
    assert.equal(recA.record?.folders, undefined, 'Project B folders must NOT leak into Project A');
    console.log(`  [P5] SWITCH_BACK_A: previewHasA=${a2SawA} previewHasB=${a2SawB} folders=${JSON.stringify(recA.record?.folders)}`);

    // Guest-session isolation check
    const beforeGuest = await readAllIdbProjects(page);
    const beforeCount = beforeGuest.projects.length;
    await page.goto(`${BASE_URL}/app/guest/ide`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(800);
    const afterGuest = await readAllIdbProjects(page);
    const guestLeaked = afterGuest.projects.some((p) => String(p.id).startsWith('guest-'));
    assert.equal(guestLeaked, false, 'Guest project must NOT leak into persistent IndexedDB');
    console.log(`  [P5] GUEST_ISOLATION: projectsBefore=${beforeCount} projectsAfter=${afterGuest.projects.length} guestLeaked=${guestLeaked}`);
  } finally {
    console.log(`  [TELEMETRY:P5] pageErrors=${telemetry.pageErrors.length} consoleErrors=${telemetry.consoleErrors.length} failedReqs=${telemetry.failedRequests.length}`);
    if (telemetry.pageErrors.length) console.log('    pageErrors:', telemetry.pageErrors);
    if (telemetry.consoleErrors.length) console.log('    consoleErrors:', telemetry.consoleErrors);
    if (telemetry.failedRequests.length) console.log('    failedReqs:', telemetry.failedRequests.slice(0, 10));
    await context.close();
  }
}

async function runPhase2bMobileProbe(browser) {
  console.log('\n=== PHASE 2B: MOBILE 390x844 PREVIEW PROBE ===');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { try { window.localStorage.setItem('gbcoder_onboarded', 'true'); } catch {} });
  const page = await ctx.newPage();
  const telemetry = attachTelemetry(page, 'phase2b');
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: 'qa02-mob-1',
      name: 'QA02 Mobile Preview',
      projectType: 'plain',
      editorStyle: 'vscode',
      entry: 'index.html',
      files: [{ path: 'index.html', language: 'html', content: '<!doctype html><html><body><h1>QA02_MOBILE_LIVE</h1></body></html>' }],
    });
    await page.goto(`${BASE_URL}/app/projects/qa02-mob-1/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
    await dismissToasts(page);
    await page.waitForTimeout(500);

    const toggle = page.locator('button[aria-label="Toggle Secondary Side Bar"]').first();
    console.log(`  [P2B] toggleVisible=${await toggle.isVisible()} box=${JSON.stringify(await toggle.boundingBox())}`);
    await toggle.click();
    await page.waitForTimeout(400);

    const m = await page.evaluate(() => {
      const rp = document.querySelector('[data-testid="vscode-right-panel"]');
      const bar = document.querySelector('[data-testid="preview-toolbar"]');
      const root = document.querySelector('[data-testid="preview-panel-root"]');
      const r = rp?.getBoundingClientRect();
      const br = bar?.getBoundingClientRect();
      const ed = document.querySelector('.monaco-editor')?.getBoundingClientRect();
      const pf = document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.getBoundingClientRect();
      return {
        vp: { w: innerWidth, h: innerHeight },
        docScrollW: document.documentElement.scrollWidth,
        rp: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
        bar: br ? { x: Math.round(br.x), w: Math.round(br.width), scrollW: Math.round(bar.scrollWidth), clientW: Math.round(bar.clientWidth), offscreenR: Math.round(br.right - innerWidth) } : null,
        tier: root?.getAttribute('data-toolbar-tier') || null,
        ed: ed ? { x: Math.round(ed.x), w: Math.round(ed.width) } : null,
        pf: pf ? { x: Math.round(pf.x), w: Math.round(pf.w || pf.width), h: Math.round(pf.height) } : null,
      };
    });
    console.log(`  [P2B] LAYOUT=${JSON.stringify(m)}`);

    for (const [btnSel, menuSel, name] of [
      ['[data-testid="preview-devices-btn"]', '[data-testid="preview-menu-devices"]', 'Devices'],
      ['[data-testid="preview-tools-btn"]', '[data-testid="preview-menu-tools"]', 'Tools'],
      ['[data-testid="preview-more-btn"]', '[data-testid="preview-menu-more"]', 'More'],
    ]) {
      const vis = await page.locator(btnSel).isVisible().catch(() => false);
      if (!vis) {
        console.log(`  [P2B] MENU ${name}: trigger not visible`);
        continue;
      }
      const btnBox = await page.locator(btnSel).boundingBox();
      await page.locator(btnSel).click({ timeout: 3000 }).catch((e) => console.log(`  [P2B] MENU ${name} click failed: ${e.message}`));
      const mv = await page.locator(menuSel).isVisible({ timeout: 1500 }).catch(() => false);
      const mbox = mv ? await page.locator(menuSel).boundingBox() : null;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const focusRestore = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
      console.log(`  [P2B] MENU ${name}: btnBox=${JSON.stringify(btnBox)} menuBox=${JSON.stringify(mbox)} focusRestore=${focusRestore}`);
    }
  } finally {
    console.log(`  [TELEMETRY:P2B] pageErrors=${telemetry.pageErrors.length} consoleErrors=${telemetry.consoleErrors.length}`);
    if (telemetry.pageErrors.length) console.log('    pageErrors:', telemetry.pageErrors);
    await ctx.close();
  }
}

async function main() {
  let server = null;
  let browser = null;
  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });
    if (PHASES.has('1') || PHASES.has('2')) await runPhase1And2(browser);
    if (PHASES.has('2b')) await runPhase2bMobileProbe(browser);
    if (PHASES.has('3')) await runPhase3(browser);
    if (PHASES.has('4')) await runPhase4(browser);
    if (PHASES.has('5')) await runPhase5(browser);
    console.log('\nFINAL-QA-02 SELECTED PHASES COMPLETED');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nFINAL-QA-02 FAILED:', err);
  process.exit(1);
});

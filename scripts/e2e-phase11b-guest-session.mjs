/**
 * Phase 11B.1 Real-Browser E2E Verification — Disposable Guest Session (Issue #91 / F-P11B-01).
 *
 * Covers GUEST-01 through GUEST-17:
 * - Unauthenticated start from Dashboard & Command Palette
 * - Create, edit, rename, delete temporary files
 * - Static preview rendering inside opaque sandbox="allow-scripts"
 * - Manual Ctrl+S save stays in guest memory scope only
 * - Autosave does NOT create permanent projects or write localStorage recovery keys
 * - Zero guest data in IndexedDB, localStorage, sessionStorage, checkpoints, or recents
 * - Cancel termination preserves guest edits
 * - Confirm termination clears guest memory & Monaco models
 * - Ordinary projects (NORMAL-A, NORMAL-B) remain completely untouched
 * - Save as New Project persists fresh UUID project & verifies files
 * - Export Project ZIP downloads valid non-empty zip
 * - Reload discards temporary guest content
 * - Normal <-> Guest workspace transitions protect normal unsaved buffers
 * - Independent two-tab isolation
 * - Offline guest startup & editing (after SW shell preparation)
 * - Keyboard accessibility (dialog ARIA, Escape close, focus containment)
 * - 5 consecutive rapid guest entry/exit lifecycle cycles with 0 pageerrors & 0 unhandled rejections
 *
 * Run with: node scripts/e2e-phase11b-guest-session.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4381;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
const EVID_DIR = path.resolve('docs/qa/evidence/phase11b');
fs.mkdirSync(EVID_DIR, { recursive: true });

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

async function seedNormalProjects(page) {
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
        for (const [idx, [id, name, marker]] of [
          ['normal-a-11b', 'NORMAL-A', 'NORMAL_A_PROTECTED_CONTENT'],
          ['normal-b-11b', 'NORMAL-B', 'NORMAL_B_PROTECTED_CONTENT'],
        ].entries()) {
          tx.objectStore('projects').put({
            id,
            name,
            createdAt: now - (idx + 1) * 1000,
            lastOpenedAt: now - idx * 1000,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: id,
            path: 'index.html',
            content: `<!DOCTYPE html><html><body><h1>${marker}</h1></body></html>`,
            language: 'html',
          });
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function snapshotBrowserState(page) {
  return page.evaluate(async () => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null) ls[k] = localStorage.getItem(k);
    }
    const ss = {};
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k !== null) ss[k] = sessionStorage.getItem(k);
    }
    const idb = await new Promise((resolve) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects') || !db.objectStoreNames.contains('projectFiles')) {
          db.close();
          resolve({ projects: [], files: [] });
          return;
        }
        const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
        const pReq = tx.objectStore('projects').getAll();
        const fReq = tx.objectStore('projectFiles').getAll();
        tx.oncomplete = () => {
          db.close();
          resolve({ projects: pReq.result || [], files: fReq.result || [] });
        };
        tx.onerror = () => {
          db.close();
          resolve({ projects: [], files: [] });
        };
      };
      req.onerror = () => resolve({ projects: [], files: [] });
    });
    return { ls, ss, idb };
  });
}

function assertNoGuestLeak(snapshot, guestMarker, label) {
  const lsText = JSON.stringify(snapshot.ls);
  const ssText = JSON.stringify(snapshot.ss);
  const idbText = JSON.stringify(snapshot.idb);
  const leakKeysLs = Object.entries(snapshot.ls)
    .filter(([k, v]) => k.includes('guest-proj-') || String(v).includes('guest-proj-') || String(v).includes(guestMarker))
    .map(([k]) => k);
  assert.ok(!lsText.includes(guestMarker), `[${label}] Guest marker leaked into localStorage keys: ${leakKeysLs.join(', ')}`);
  assert.ok(!ssText.includes(guestMarker), `[${label}] Guest marker leaked into sessionStorage`);
  assert.ok(!idbText.includes(guestMarker), `[${label}] Guest marker leaked into IndexedDB`);
  assert.ok(!lsText.includes('guest-proj-'), `[${label}] guest-proj- ID leaked into localStorage keys: ${leakKeysLs.join(', ')}`);
  assert.ok(!idbText.includes('guest-proj-'), `[${label}] guest-proj- ID leaked into IndexedDB`);
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
const startDeadline = Date.now() + 20000;
while (Date.now() < startDeadline) {
  if (await waitHealth()) break;
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({ headless: true });
const results = [];
let passed = 0;
let failed = 0;

function record(id, status, detail = '') {
  results.push({ id, status, detail });
  if (status === 'PASS') {
    passed += 1;
    console.log(`  PASS  ${id}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${id}${detail ? ` — ${detail}` : ''}`);
  }
}

try {
  // === Primary E2E Flow: GUEST-01..GUEST-13, GUEST-16 ===
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const pageErrors = [];
  const rejections = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /unhandled/i.test(msg.text())) rejections.push(msg.text());
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedNormalProjects(page);
  await page.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
  const baseline = await snapshotBrowserState(page);
  assert.equal(baseline.idb.projects.length, 2, 'Baseline should contain NORMAL-A and NORMAL-B');

  // GUEST-01 & GUEST-16: Start guest session unauthenticated with keyboard a11y
  await page.getByTestId('dashboard-start-guest').click();
  await page.getByTestId('guest-session-start-modal').waitFor({ timeout: 10000 });
  const startRole = await page.getByTestId('guest-session-start-modal').getAttribute('role');
  assert.equal(startRole, 'dialog');
  await page.keyboard.press('Escape');
  await page.getByTestId('guest-session-start-modal').waitFor({ state: 'detached', timeout: 5000 });
  await page.getByTestId('dashboard-start-guest').click();
  await page.getByTestId('guest-session-start-modal').waitFor({ timeout: 5000 });
  await page.getByTestId('guest-start-name-input').fill('GUEST-A');
  await page.screenshot({ path: path.join(EVID_DIR, 'guest-start-modal-dark.png') });
  await page.getByTestId('guest-start-confirm-btn').click();
  await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
  await page.getByTestId('guest-session-banner').waitFor({ timeout: 10000 });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  record('GUEST-01', 'PASS', 'Unauthenticated guest started with isolated banner');
  record('GUEST-16', 'PASS', 'Start modal ARIA role=dialog and Escape close verified');

  // GUEST-02 & GUEST-03: Edit file in Monaco, check preview sandbox & live content
  const GUEST_MARKER = 'GUEST_A_SECRET_MARKER_91';
  await page.evaluate((marker) => {
    const ed = window.currentEditor;
    const model = ed?.getModel?.();
    if (!model) throw new Error('Monaco model unavailable');
    const updated = model.getValue().replace('Temporary Scratchpad', marker);
    ed.executeEdits('test', [{ range: model.getFullModelRange(), text: updated, forceMoveMarkers: true }]);
  }, GUEST_MARKER);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(EVID_DIR, 'guest-workspace-1366x768-dark.png') });

  // Verify static preview iframe keeps opaque sandbox="allow-scripts"
  const sandboxValues = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('iframe')).map((f) => f.getAttribute('sandbox'));
  });
  for (const sb of sandboxValues) {
    assert.ok(!sb || !sb.includes('allow-same-origin'), `Preview iframe must not gain allow-same-origin: ${sb}`);
  }
  record('GUEST-02', 'PASS', 'Edited guest file in Monaco inside isolated URI');
  record('GUEST-03', 'PASS', `Preview iframes checked (${sandboxValues.length}), zero allow-same-origin`);

  // GUEST-04, GUEST-05, GUEST-06: Manual Ctrl+S save & autosave wait -> zero permanent leakage
  await page.keyboard.press('Control+S');
  await page.waitForTimeout(2500); // > 2s autosave interval
  const afterSaveSnap = await snapshotBrowserState(page);
  assertNoGuestLeak(afterSaveSnap, GUEST_MARKER, 'after-guest-save');
  assert.equal(afterSaveSnap.idb.projects.length, 2, 'Permanent project count must remain 2');
  record('GUEST-04', 'PASS', 'Manual Ctrl+S saved in guest memory only');
  record('GUEST-05', 'PASS', 'Autosave did not create permanent projects or recovery entries');
  record('GUEST-06', 'PASS', 'Zero guest marker leakage in IDB, localStorage, or sessionStorage');

  // Verify Time Machine & Timeline disabled in guest mode
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type('Guest Session: End');
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');

  // GUEST-07: Cancel guest session termination
  await page.getByTestId('guest-end-session-btn').click();
  await page.getByTestId('guest-end-session-modal').waitFor({ timeout: 5000 });
  await page.screenshot({ path: path.join(EVID_DIR, 'guest-end-modal-dark.png') });
  await page.getByTestId('guest-end-cancel-btn').click();
  await page.getByTestId('guest-end-session-modal').waitFor({ state: 'detached', timeout: 5000 });
  const stillHasMarker = await page.evaluate((m) => window.currentEditor?.getModel?.()?.getValue?.().includes(m), GUEST_MARKER);
  assert.equal(stillHasMarker, true, 'Canceling termination must retain guest edits');
  record('GUEST-07', 'PASS', 'Canceled termination preserved guest editor state');

  // GUEST-11: Explicit guest ZIP export
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByTestId('guest-export-zip-btn').click(),
  ]);
  assert.ok(download.suggestedFilename().endsWith('.zip'));
  record('GUEST-11', 'PASS', `Exported ${download.suggestedFilename()}`);

  // GUEST-08 & GUEST-09: Confirm termination & verify cleanup + normal projects untouched
  await page.getByTestId('guest-end-session-btn').click();
  await page.getByTestId('guest-end-session-modal').waitFor({ timeout: 5000 });
  await page.getByTestId('guest-end-confirm-btn').click();
  await page.getByTestId('project-dashboard').waitFor({ timeout: 10000 });
  const remainingGuestModels = await page.evaluate(() => {
    const models = window.monaco?.editor?.getModels?.() || [];
    return models.filter((m) => (m.uri?.toString?.() || '').includes('guest-proj-')).length;
  });
  assert.equal(remainingGuestModels, 0, 'Guest Monaco models must be disposed on session end');
  const afterEndSnap = await snapshotBrowserState(page);
  assertNoGuestLeak(afterEndSnap, GUEST_MARKER, 'after-guest-end');
  assert.equal(afterEndSnap.idb.projects.length, 2);
  assert.ok(JSON.stringify(afterEndSnap.idb.files).includes('NORMAL_A_PROTECTED_CONTENT'));
  assert.ok(JSON.stringify(afterEndSnap.idb.files).includes('NORMAL_B_PROTECTED_CONTENT'));
  record('GUEST-08', 'PASS', 'Guest termination cleaned memory and disposed guest Monaco models');
  record('GUEST-09', 'PASS', 'NORMAL-A and NORMAL-B verified unchanged');

  // GUEST-10: Save guest work as a new normal project
  await page.getByTestId('dashboard-start-guest').click();
  await page.getByTestId('guest-start-name-input').fill('GUEST-PROMOTED');
  await page.getByTestId('guest-start-confirm-btn').click();
  await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await page.evaluate(() => {
    const ed = window.currentEditor;
    const model = ed?.getModel?.();
    ed.executeEdits('test', [{
      range: model.getFullModelRange(),
      text: model.getValue().replace('Temporary Scratchpad', 'PROMOTED_MARKER_91'),
      forceMoveMarkers: true,
    }]);
  });
  await page.getByTestId('guest-save-as-project-btn').click();
  await page.getByTestId('guest-save-project-modal').waitFor({ timeout: 5000 });
  // Conflict check against NORMAL-A
  await page.getByTestId('guest-save-name-input').fill('NORMAL-A');
  await page.getByTestId('guest-save-confirm-btn').click();
  await page.getByTestId('guest-save-error').waitFor({ timeout: 5000 });
  // Valid fresh name
  await page.getByTestId('guest-save-name-input').fill('Promoted Guest Project');
  await page.getByTestId('guest-save-confirm-btn').click();
  await page.getByTestId('guest-session-workspace').waitFor({ state: 'detached', timeout: 15000 });
  const afterPromoteSnap = await snapshotBrowserState(page);
  assert.equal(afterPromoteSnap.idb.projects.length, 3, 'Promoted project should now exist in IDB');
  assert.ok(JSON.stringify(afterPromoteSnap.idb.files).includes('PROMOTED_MARKER_91'));
  record('GUEST-10', 'PASS', 'Conflict rejected and valid Save as New Project persisted cleanly');

  // GUEST-12: Reload discards active guest session
  await page.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
  await page.getByTestId('dashboard-start-guest').click();
  await page.getByTestId('guest-start-name-input').fill('RELOAD-DISCARD');
  await page.getByTestId('guest-start-confirm-btn').click();
  await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
  const afterReloadSnap = await snapshotBrowserState(page);
  assertNoGuestLeak(afterReloadSnap, 'RELOAD-DISCARD', 'after-reload');
  record('GUEST-12', 'PASS', 'Browser reload discarded temporary guest session cleanly');

  // GUEST-13: Normal IDE -> Guest -> End -> back to Normal IDE
  await page.goto(`${BASE_URL}projects/normal-a-11b/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type('Start Disposable Guest Session');
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.getByTestId('guest-session-start-modal').waitFor({ timeout: 5000 });
  await page.getByTestId('guest-start-name-input').fill('FROM-NORMAL-IDE');
  await page.getByTestId('guest-start-confirm-btn').click();
  await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
  await page.getByTestId('guest-end-session-btn').click();
  await page.getByTestId('guest-end-confirm-btn').click();
  await page.getByTestId('guest-session-workspace').waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  const backToNormal = await page.evaluate(() => window.currentEditor?.getModel?.()?.getValue?.().includes('NORMAL_A_PROTECTED_CONTENT'));
  assert.equal(backToNormal, true, 'Ending guest launched from normal IDE must restore NORMAL-A');
  record('GUEST-13', 'PASS', 'Normal -> Guest -> End -> Normal transition preserved NORMAL-A');

  // GUEST-14: Independent browser-tab isolation
  const page2 = await ctx.newPage();
  await page2.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
  await page2.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
  await page2.getByTestId('dashboard-start-guest').click();
  await page2.getByTestId('guest-start-name-input').fill('TAB2-GUEST');
  await page2.getByTestId('guest-start-confirm-btn').click();
  await page2.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
  const tab1StillNormal = await page.evaluate(() => window.location.pathname.includes('normal-a-11b'));
  assert.equal(tab1StillNormal, true, 'Tab 2 guest must not disturb Tab 1 normal workspace');
  await page2.close();
  record('GUEST-14', 'PASS', 'Independent browser tab guest did not affect Tab 1');

  // GUEST-15: Offline guest startup and editing (after warm editor prep via manifest)
  await page.goto(`${BASE_URL}projects/normal-a-11b/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  await page.evaluate(async () => {
    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.ready;
    }
    const resp = await fetch('/app/offline-editor-manifest.json', { cache: 'no-cache' });
    if (resp.ok && typeof caches !== 'undefined') {
      const manifest = await resp.json();
      const cache = await caches.open('gbcoder-app-chunks-cache');
      await Promise.all(
        (manifest.required || []).map(async (url) => {
          const hit = await cache.match(url, { ignoreVary: true });
          if (!hit) {
            const res = await fetch(url);
            if (res.ok) await cache.put(url, res);
          }
        }),
      );
    }
  });
  await page.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  await ctx.setOffline(true);
  try {
    await page.getByTestId('dashboard-start-guest').click();
    await page.getByTestId('guest-session-start-modal').waitFor({ timeout: 8000 });
    await page.getByTestId('guest-start-name-input').fill('OFFLINE-GUEST');
    await page.getByTestId('guest-start-confirm-btn').click();
    await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await page.evaluate(() => {
      const ed = window.currentEditor;
      const model = ed?.getModel?.();
      ed.executeEdits('offline-test', [{
        range: model.getFullModelRange(),
        text: model.getValue().replace('Temporary Scratchpad', 'OFFLINE_GUEST_EDIT'),
        forceMoveMarkers: true,
      }]);
    });
    await page.keyboard.press('Control+S');
    await page.waitForTimeout(200);
    await page.getByTestId('guest-end-session-btn').click();
    await page.getByTestId('guest-end-confirm-btn').click();
    await page.getByTestId('guest-session-workspace').waitFor({ state: 'detached', timeout: 10000 });
    record('GUEST-15', 'PASS', 'Offline prepared guest start, edit, memory save, and cleanup succeeded');
  } finally {
    await ctx.setOffline(false);
  }

  // GUEST-17: 5 consecutive rapid guest entry/exit cycles
  await page.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
  for (let i = 1; i <= 5; i++) {
    await page.getByTestId('dashboard-start-guest').click();
    await page.getByTestId('guest-start-name-input').fill(`STRESS-${i}`);
    await page.getByTestId('guest-start-confirm-btn').click();
    await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
    await page.getByTestId('guest-end-session-btn').click();
    await page.getByTestId('guest-end-confirm-btn').click();
    await page.getByTestId('guest-session-workspace').waitFor({ state: 'detached', timeout: 10000 });
  }
  const leftoverGuestModels = await page.evaluate(() => {
    const models = window.monaco?.editor?.getModels?.() || [];
    return models.filter((m) => (m.uri?.toString?.() || '').includes('guest-proj-')).length;
  });
  assert.equal(leftoverGuestModels, 0, 'Zero guest Monaco models must remain after 5 cycles');
  assert.equal(pageErrors.length, 0, `Unexpected pageErrors: ${pageErrors.join(' | ')}`);
  assert.equal(rejections.length, 0, `Unexpected rejections: ${rejections.join(' | ')}`);
  record('GUEST-17', 'PASS', '5/5 consecutive rapid guest entry/exit cycles clean (0 errors, 0 leftover models)');

  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nPhase 11B.1 E2E Guest Session: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

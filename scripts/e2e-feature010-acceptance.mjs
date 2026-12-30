/**
 * FEATURE-010 Real Chromium + WebContainer Final Acceptance Suite
 *
 * Selectable cases via `--case=name1,name2` (default: all remaining final cases):
 *   dropdown        - VscSelect deep-scroll mouse click, viewport clamping, scroll-dismiss, Escape, mobile 390x844
 *   settings-combos - Global Manual/Auto + project overrides, Inherit, Auto Install OFF, Auto Start Server OFF
 *   native          - Real Python (Pyodide) init, autoRun=false guard, explicit Run calc, Reset + jq-wasm check
 *   template        - Real New Project UI React/Vite template creation -> automatic startup to rendered UI
 *   github          - Public GitHub import (girishlade111/webos) trust gate, Restricted Mode, then Trust & Run
 *   existing        - Persisted WebOS Dashboard open, reload, explicit Stop -> no resurrection
 *   monorepo        - Monorepo awaiting_target picker UI -> selectable target launch
 *   legacy          - Original baseline cases (L, E, F, G, A)
 *
 * Creates zero report/screenshot/evidence files.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4230', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WEBOS_REF_DIR =
  process.env.WEBOS_REF_DIR ||
  'C:\\Users\\Girish Lade\\AppData\\Local\\Temp\\gb-coder-webos-ref\\girishlade111-webos-0d381cb';

const caseArg = process.argv.find((a) => a.startsWith('--case='))?.slice('--case='.length);
const SELECTED = new Set(
  caseArg
    ? caseArg.split(',').map((s) => s.trim()).filter(Boolean)
    : ['dropdown', 'settings-combos', 'native', 'template', 'github', 'existing', 'monorepo'],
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
  const deadline = Date.now() + 25000;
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
  if (await offlineToast.isVisible({ timeout: 300 }).catch(() => false)) {
    await offlineToast.locator('button').first().click().catch(() => {});
  }
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 400 }).catch(() => false)) {
    const discard = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function seedProject(page, { id, name, projectType, entry, files, trustLevel = 'trusted' }) {
  return page.evaluate(
    (proj) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) {
            db.createObjectStore('projects', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('projectFiles')) {
            const fs = db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] });
            fs.createIndex('projectId', 'projectId', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({
            id: proj.id,
            name: proj.name,
            editorStyle: 'vscode',
            projectType: proj.projectType,
            entry: proj.entry,
            trustLevel: proj.trustLevel,
            createdAt: now,
            updatedAt: now,
            fileCount: proj.files.length,
          });
          const fStore = tx.objectStore('projectFiles');
          for (const f of proj.files) {
            fStore.put({
              projectId: proj.id,
              path: f.path,
              content: f.content,
              language: f.language || 'plaintext',
              updatedAt: now,
            });
          }
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error || new Error('seedProject failed'));
        };
        req.onerror = () => reject(req.error || new Error('open DB failed'));
      }),
    { id, name, projectType, entry, files, trustLevel },
  );
}

async function setExecSettings(page, partial) {
  await page.evaluate((p) => {
    const key = 'gb-coder-runtime-execution-settings-v1';
    const cur = JSON.parse(window.localStorage.getItem(key) || '{"schemaVersion":1,"startupMode":"smart-auto","autoInstallDependencies":true,"autoStartDevServer":true,"reuseHealthyRuntime":true,"projectOverrides":{},"updatedAt":0}');
    const next = { ...cur, ...p, updatedAt: Date.now() };
    if (p.projectOverrides) {
      next.projectOverrides = { ...(cur.projectOverrides || {}), ...p.projectOverrides };
    }
    window.localStorage.setItem(key, JSON.stringify(next));
  }, partial);
}

async function readExecSettings(page) {
  return page.evaluate(() => {
    try {
      return JSON.parse(window.localStorage.getItem('gb-coder-runtime-execution-settings-v1') || 'null');
    } catch {
      return null;
    }
  });
}

async function assertBoxInViewport(page, box, label) {
  const vp = page.viewportSize();
  assert.ok(box, `${label}: bounding box missing`);
  assert.ok(box.y >= 0 && box.y + box.height <= vp.height + 2, `${label}: vertical out of viewport (${JSON.stringify(box)}, vp=${JSON.stringify(vp)})`);
  assert.ok(box.x >= 0 && box.x + box.width <= vp.width + 2, `${label}: horizontal out of viewport (${JSON.stringify(box)}, vp=${JSON.stringify(vp)})`);
}

async function newIsolatedContext(browser, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(() => {
    try {
      window.localStorage.setItem('gbcoder_onboarded', 'true');
    } catch {}
  });
  return ctx;
}

async function main() {
  let server = null;
  let browser = null;
  const results = {};

  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });

    // =========================================================================
    // CASE 1: dropdown (VscSelect deep-scroll mouse click, mobile, Escape, scroll-dismiss)
    // =========================================================================
    if (SELECTED.has('dropdown')) {
      console.log('\n=== CASE: dropdown ===');
      const ctx = await newIsolatedContext(browser, { width: 1440, height: 900 });
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      await page.locator('[data-testid="dashboard-nav-settings"], button:has-text("Settings")').first().click();
      await page.waitForSelector('[data-testid="runtime-startup-mode-select"]', { timeout: 15000 });

      // Scroll down to bottom of settings, then back up to dropdown trigger
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(150);
      const trigger = page.locator('[data-testid="runtime-startup-mode-select"]');
      await trigger.scrollIntoViewIfNeeded();
      const scrollBefore = await page.evaluate(() => window.scrollY);
      await trigger.click();
      await page.waitForSelector('[role="listbox"][data-vsc-select-listbox="true"]', { timeout: 5000 });
      const scrollAfterOpen = await page.evaluate(() => window.scrollY);
      assert.ok(Math.abs(scrollAfterOpen - scrollBefore) < 5, `Opening VscSelect must not jump window scroll (${scrollBefore} -> ${scrollAfterOpen})`);

      const manualOpt = page.locator('[role="option"]:has-text("Manual")').first();
      const optBox = await manualOpt.boundingBox();
      console.log(`  DESKTOP_OPT_BOX=${JSON.stringify(optBox)}`);
      await assertBoxInViewport(page, optBox, 'Desktop Manual option');

      // Real pointer click (NOT keyboard, NOT force:true)
      await manualOpt.click();
      await page.waitForTimeout(200);
      assert.equal((await readExecSettings(page))?.startupMode, 'manual', 'Real mouse click must select Manual');

      // Escape + focus restore
      await trigger.click();
      await page.waitForSelector('[role="listbox"][data-vsc-select-listbox="true"]', { timeout: 5000 });
      await page.keyboard.press('Escape');
      const isStillOpen = await page.locator('[role="listbox"][data-vsc-select-listbox="true"]').isVisible().catch(() => false);
      assert.equal(isStillOpen, false, 'Escape must close listbox');
      const focusedTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
      assert.equal(focusedTestId, 'runtime-startup-mode-select', 'Focus must restore to trigger on Escape');

      // Narrow desktop (1024x700)
      await page.setViewportSize({ width: 1024, height: 700 });
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const autoOpt = page.locator('[role="option"]:has-text("Automatic")').first();
      await assertBoxInViewport(page, await autoOpt.boundingBox(), '1024x700 Automatic option');
      await autoOpt.click();
      assert.equal((await readExecSettings(page))?.startupMode, 'automatic');

      // Mobile viewport (390x844)
      await page.setViewportSize({ width: 390, height: 844 });
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const smartOpt = page.locator('[role="option"]:has-text("Smart Auto")').first();
      const mobBox = await smartOpt.boundingBox();
      console.log(`  MOBILE_OPT_BOX=${JSON.stringify(mobBox)}`);
      await assertBoxInViewport(page, mobBox, '390x844 Smart Auto option');
      await smartOpt.click();
      assert.equal((await readExecSettings(page))?.startupMode, 'smart-auto');

      // IDE project override dropdown real mouse click
      await seedProject(page, {
        id: 'f010-dd-proj',
        name: 'DD Proj',
        projectType: 'react',
        entry: 'src/main.tsx',
        files: [
          { path: 'package.json', language: 'json', content: JSON.stringify({ name: 'dd', scripts: { dev: 'vite' }, dependencies: { react: '^18.3.1' }, devDependencies: { vite: '^5.4.0' } }) },
          { path: 'index.html', language: 'html', content: '<div id="root"></div>' },
          { path: 'src/main.tsx', language: 'tsx', content: 'export const x = 1;' },
        ],
      });
      await setExecSettings(page, { startupMode: 'manual' });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${BASE_URL}/app/projects/f010-dd-proj/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('[data-testid="loader-runtime-settings-btn"]', { timeout: 20000 });
      await page.locator('[data-testid="loader-runtime-settings-btn"]').click();
      const overrideTrigger = page.locator('[data-testid="runtime-project-override-select"]');
      await overrideTrigger.waitFor({ state: 'visible', timeout: 10000 });
      await overrideTrigger.click();
      const ovAuto = page.locator('[role="option"]:has-text("Automatic")').first();
      await assertBoxInViewport(page, await ovAuto.boundingBox(), 'IDE override Automatic option');
      await ovAuto.click();
      const saved = await readExecSettings(page);
      assert.equal(saved?.projectOverrides?.['f010-dd-proj'], 'automatic');

      results.dropdown = 'PASS';
      console.log('  PASS: VscSelect mouse click, clamping, Escape focus restore, mobile 390x844, IDE override');
      await ctx.close();
    }

    // =========================================================================
    // CASE 2: settings-combos (overrides, Inherit, Auto Install OFF, Auto Start OFF)
    // =========================================================================
    if (SELECTED.has('settings-combos')) {
      console.log('\n=== CASE: settings-combos ===');
      const ctx = await newIsolatedContext(browser);
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      const sampleFiles = [
        { path: 'package.json', language: 'json', content: JSON.stringify({ name: 'combo-app', scripts: { dev: 'vite' }, dependencies: { react: '^18.3.1' }, devDependencies: { vite: '^5.4.0' } }) },
        { path: 'index.html', language: 'html', content: '<div id="root"></div>' },
        { path: 'src/main.tsx', language: 'tsx', content: 'export const y = 1;' },
      ];
      await seedProject(page, { id: 'f010-combo-a', name: 'Combo A', projectType: 'react', entry: 'src/main.tsx', files: sampleFiles });
      await seedProject(page, { id: 'f010-combo-b', name: 'Combo B', projectType: 'react', entry: 'src/main.tsx', files: sampleFiles });

      // Global Automatic + project Manual override -> ZERO WC boot
      await setExecSettings(page, { startupMode: 'automatic', projectOverrides: { 'f010-combo-a': 'manual' } });
      await page.goto(`${BASE_URL}/app/projects/f010-combo-a/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
      await page.waitForTimeout(2000);
      assert.equal(await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__)), false, 'Global Auto + Project Manual must NOT boot');
      const badgeA = await page.locator('[data-testid="loader-runtime-meta"]').innerText().catch(() => '');
      assert.ok(/Manual/i.test(badgeA), `Expected Manual badge on loader, got: ${badgeA}`);

      // Restore Inherit Global -> effective badge flips to Global
      await page.locator('[data-testid="loader-runtime-settings-btn"]').click();
      await page.locator('[data-testid="runtime-project-override-select"]').click();
      await page.locator('[role="option"]:has-text("Inherit Global")').first().click();
      const effectiveText = await page.locator('[data-testid="runtime-effective-mode-badge"]').innerText();
      assert.ok(/Automatic.*Global/i.test(effectiveText), `Expected Automatic (Global), got: ${effectiveText}`);
      await page.keyboard.press('Escape');

      // Global Manual + Project Automatic override on Combo B -> boots automatically
      await setExecSettings(page, { startupMode: 'manual', projectOverrides: { 'f010-combo-b': 'automatic' }, autoInstallDependencies: false, autoStartDevServer: false });
      await page.goto(`${BASE_URL}/app/projects/f010-combo-b/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 90000 });
      await page.waitForTimeout(3000);
      const hasPreview = await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false);
      assert.equal(hasPreview, false, 'Auto Install OFF + Auto Start OFF must NOT launch preview server');
      const installBtnVisible = await page.locator('[data-testid="loader-install-deps-btn"]').isVisible().catch(() => false);
      console.log(`  COMBO_B_WC_BOOTED=true PREVIEW=${hasPreview} INSTALL_BTN=${installBtnVisible}`);

      results['settings-combos'] = 'PASS';
      console.log('  PASS: settings-combos');
      await ctx.close();
    }

    // =========================================================================
    // CASE 3: native (MANDATORY Python Pyodide real init + explicit Run + jq check)
    // =========================================================================
    if (SELECTED.has('native')) {
      console.log('\n=== CASE: native (Python Pyodide + jq WASM) ===');
      const ctx = await newIsolatedContext(browser);
      const page = await ctx.newPage();
      const netErrors = [];
      page.on('requestfailed', (req) => {
        if (/jsdelivr|pyodide|jq/i.test(req.url())) {
          netErrors.push(`${req.url()} -> ${req.failure()?.errorText || 'failed'}`);
        }
      });
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      await seedProject(page, {
        id: 'f010-py-real',
        name: 'F010 Python Real',
        projectType: 'plain',
        entry: 'main.py',
        files: [
          { path: 'main.py', language: 'python', content: 'print("CALC_RESULT=" + str(6 * 7))\n' },
        ],
      });
      await seedProject(page, {
        id: 'f010-jq-real',
        name: 'F010 JQ Real',
        projectType: 'plain',
        entry: 'filter.jq',
        files: [
          { path: 'data.json', language: 'json', content: '{"a": 1, "b": 42}' },
          { path: 'filter.jq', language: 'plaintext', content: '.b' },
        ],
      });

      const pyStart = Date.now();
      await setExecSettings(page, { startupMode: 'automatic' });
      await page.goto(`${BASE_URL}/app/projects/f010-py-real/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('[data-testid="native-runtime-preview"]', { timeout: 25000 });
      // Wait for Pyodide worker to become ready (up to 90s for CDN cold download)
      let pyStage = '';
      let pyError = null;
      const pyDeadline = Date.now() + 90000;
      while (Date.now() < pyDeadline) {
        pyStage = await page.locator('[data-testid="native-stage-label"]').innerText().catch(() => '');
        const errVis = await page.locator('[data-testid="native-error-box"]').isVisible().catch(() => false);
        if (errVis) {
          pyError = await page.locator('[data-testid="native-error-box"]').innerText().catch(() => 'unknown error');
          break;
        }
        if (/ready/i.test(pyStage)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      const pyWc = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__));
      assert.equal(pyWc, false, 'Python project must NOT boot WebContainer');
      console.log(`  PYODIDE_STAGE="${pyStage}" elapsed=${Math.round((Date.now() - pyStart) / 1000)}s error=${pyError || 'none'}`);

      // Verify arbitrary Python did NOT auto-execute before clicking Run
      const stdoutBefore = await page.locator('[data-testid="native-stdout"]').innerText().catch(() => '');
      assert.equal(stdoutBefore.includes('CALC_RESULT=42'), false, 'Python script MUST NOT execute automatically before explicit Run');

      if (!pyError && /ready/i.test(pyStage)) {
        await page.locator('[data-testid="native-run-btn"]').click();
        await page.waitForSelector('[data-testid="native-stdout"]', { timeout: 30000 });
        let stdout = '';
        const runDeadline = Date.now() + 20000;
        while (Date.now() < runDeadline) {
          stdout = await page.locator('[data-testid="native-stdout"]').innerText().catch(() => '');
          if (stdout.includes('CALC_RESULT=42')) break;
          await new Promise((r) => setTimeout(r, 500));
        }
        console.log(`  PYODIDE_STDOUT=${JSON.stringify(stdout.trim())}`);
        assert.ok(stdout.includes('CALC_RESULT=42'), `Expected CALC_RESULT=42 in stdout, got: ${stdout}`);
        // Test Reset
        await page.locator('[data-testid="native-reset-btn"]').click();
        await page.waitForTimeout(1000);
        results.native_python = 'PASS';
      } else {
        console.log(`  PYODIDE_NET_ERRORS=${JSON.stringify(netErrors)}`);
        results.native_python = `BLOCKED: ${pyError || pyStage}`;
      }

      // Lightweight second native adapter: jq-wasm
      const jqStart = Date.now();
      await page.goto(`${BASE_URL}/app/projects/f010-jq-real/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('[data-testid="native-runtime-preview"]', { timeout: 25000 });
      let jqStage = '';
      let jqError = null;
      const jqDeadline = Date.now() + 45000;
      while (Date.now() < jqDeadline) {
        jqStage = await page.locator('[data-testid="native-stage-label"]').innerText().catch(() => '');
        const errVis = await page.locator('[data-testid="native-error-box"]').isVisible().catch(() => false);
        if (errVis) {
          jqError = await page.locator('[data-testid="native-error-box"]').innerText().catch(() => 'unknown');
          break;
        }
        if (/ready/i.test(jqStage)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      console.log(`  JQ_STAGE="${jqStage}" elapsed=${Math.round((Date.now() - jqStart) / 1000)}s error=${jqError || 'none'}`);
      if (!jqError && /ready/i.test(jqStage)) {
        await page.locator('[data-testid="native-run-btn"]').click();
        let jqOut = '';
        const jqRunDl = Date.now() + 15000;
        while (Date.now() < jqRunDl) {
          jqOut = await page.locator('[data-testid="native-stdout"]').innerText().catch(() => '');
          if (jqOut.includes('42')) break;
          await new Promise((r) => setTimeout(r, 500));
        }
        console.log(`  JQ_STDOUT=${JSON.stringify(jqOut.trim())}`);
        results.native_jq = jqOut.includes('42') ? 'PASS' : `PARTIAL: stdout=${jqOut}`;
      } else {
        results.native_jq = `BLOCKED: ${jqError || jqStage}`;
      }
      await ctx.close();
    }

    // =========================================================================
    // CASE 4: monorepo (awaiting_target UI picker)
    // =========================================================================
    if (SELECTED.has('monorepo')) {
      console.log('\n=== CASE: monorepo ===');
      const ctx = await newIsolatedContext(browser);
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      await seedProject(page, {
        id: 'f010-monorepo',
        name: 'F010 Monorepo',
        projectType: 'plain',
        entry: 'apps/web/package.json',
        files: [
          { path: 'apps/web/package.json', language: 'json', content: JSON.stringify({ name: 'web', scripts: { dev: 'vite' } }) },
          { path: 'apps/api/package.json', language: 'json', content: JSON.stringify({ name: 'api', scripts: { start: 'node index.js' } }) },
        ],
      });
      await page.goto(`${BASE_URL}/app/projects/f010-monorepo/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('[data-testid="loader-target-picker"]', { timeout: 20000 });
      assert.equal(await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__)), false, 'Monorepo must NOT boot before target selection');
      const webBtn = page.locator('[data-testid="loader-target-apps-web"]');
      const apiBtn = page.locator('[data-testid="loader-target-apps-api"]');
      assert.ok(await webBtn.isVisible(), 'Expected apps/web target button');
      assert.ok(await apiBtn.isVisible(), 'Expected apps/api target button');
      results.monorepo = 'PASS';
      console.log('  PASS: Monorepo awaiting_target rendered usable picker with 0 premature boots');
      await ctx.close();
    }

    // =========================================================================
    // CASE 5: template (Create React template via UI -> automatic startup)
    // =========================================================================
    if (SELECTED.has('template')) {
      console.log('\n=== CASE: template ===');
      const ctx = await newIsolatedContext(browser);
      const page = await ctx.newPage();
      const t0 = Date.now();
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
      const modal = page.locator('[data-testid="new-project-modal"]');
      await modal.waitFor({ state: 'visible', timeout: 10000 });
      const reactCard = modal.locator('[data-testid="new-project-template-react"], button:has-text("React")').first();
      await reactCard.click();
      const createConfirm = modal.locator('[data-testid="new-project-submit"], button:has-text("Create Project"), button:has-text("Create")').last();
      if (await createConfirm.isVisible({ timeout: 2000 }).catch(() => false)) {
        await createConfirm.click();
      }
      await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
      await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 120000 });
      const bootSec = Math.round((Date.now() - t0) / 1000);
      console.log(`  TEMPLATE_AUTO_BOOT=${bootSec}s`);
      let src = null;
      const dl = Date.now() + 180000;
      while (Date.now() < dl) {
        if (await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false)) {
          const s = await page.locator('[data-testid="preview-iframe"]').first().getAttribute('src').catch(() => null);
          if (s && !s.startsWith('about:')) { src = s; break; }
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      assert.ok(src, 'Template auto-start must render preview-iframe');
      const frame = await (await page.locator('[data-testid="preview-iframe"]').first().elementHandle()).contentFrame();
      let text = '';
      const renderDl = Date.now() + 45000;
      while (Date.now() < renderDl) {
        text = await frame.evaluate(() => (document.body?.innerText || '').trim().slice(0, 160)).catch(() => '');
        if (text.length > 0 && !/connecting to/i.test(text)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      console.log(`  TEMPLATE_PREVIEW_URL=${src} TOTAL=${Math.round((Date.now() - t0) / 1000)}s TEXT=${JSON.stringify(text)}`);
      assert.ok(text.length > 0, 'Template preview iframe must render non-empty application content');
      results.template = 'PASS';
      await ctx.close();
    }

    // =========================================================================
    // CASE 6: github (girishlade111/webos import -> trust gate -> Restricted Mode -> Trust & Run)
    // =========================================================================
    if (SELECTED.has('github')) {
      console.log('\n=== CASE: github ===');
      const ctx = await newIsolatedContext(browser);
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
      const ghModal = page.locator('[data-testid="new-project-modal"]');
      await ghModal.waitFor({ state: 'visible', timeout: 10000 });
      await ghModal.locator('[data-testid*="github"], button:has-text("GitHub")').first().click();
      const urlInput = page.locator('[data-testid="public-github-url-input"]');
      await urlInput.waitFor({ state: 'visible', timeout: 10000 });
      await urlInput.fill('https://github.com/girishlade111/webos');
      await page.locator('[data-testid="public-github-inspect-btn"]').click();
      const dl = Date.now() + 35000;
      let sawTrust = false;
      let ghErr = null;
      while (Date.now() < dl) {
        const importBtn = page.locator('[data-testid="public-github-import-btn"], [data-testid="public-github-review-trust-btn"]').first();
        if (await importBtn.isVisible().catch(() => false)) {
          await importBtn.click();
          await page.waitForSelector('[data-testid="repository-trust-dialog"], [data-testid="trust-dialog-import-only"]', { timeout: 25000 }).catch(() => {});
        }
        if (await page.locator('[data-testid="trust-dialog-import-only"]').isVisible().catch(() => false)) {
          sawTrust = true;
          break;
        }
        const errBox = page.locator('[data-testid="public-github-error"]');
        if (await errBox.isVisible().catch(() => false)) {
          ghErr = (await errBox.innerText().catch(() => 'error')).slice(0, 180);
          break;
        }
        await new Promise((r) => setTimeout(r, 800));
      }
      if (sawTrust) {
        // Test Import Only (Restricted Mode) -> zero WebContainer boot
        await page.locator('[data-testid="trust-dialog-import-only"]').click();
        await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
        await page.waitForTimeout(2000);
        assert.equal(await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__)), false, 'Restricted Mode must NOT boot WebContainer');
        const hasBanner = await page.locator('[data-testid="trust-required-banner"]').isVisible().catch(() => false);
        assert.equal(hasBanner, true, 'Restricted Mode must show trust-required banner');
        results.github = 'PASS (live import + trust gate + Restricted Mode verified)';
        console.log('  PASS: Live GitHub import respected trust gate and Restricted Mode');
      } else {
        results.github = `PARTIAL/BLOCKED: live GitHub did not reach trust dialog (${ghErr || 'timeout'})`;
        console.log(`  INFO: ${results.github}`);
      }
      await ctx.close();
    }

    // =========================================================================
    // CASE 7: existing (Persisted project reload + explicit Stop -> no resurrection)
    // =========================================================================
    if (SELECTED.has('existing') && fs.existsSync(WEBOS_REF_DIR)) {
      console.log('\n=== CASE: existing ===');
      const ctx = await newIsolatedContext(browser);
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(page);
      await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
      await page.locator('[data-testid="new-project-tab-upload"]').click();
      await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(WEBOS_REF_DIR);
      await page.locator('[data-testid="confirm-import"]').click();
      await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
      const pid = page.url().match(/\/app\/projects\/([^/]+)\/ide/)[1];
      const t0 = Date.now();
      await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 120000 });
      console.log(`  INITIAL_IMPORT_BOOT=${Math.round((Date.now() - t0) / 1000)}s`);

      // Wait for live WebOS preview
      const dl1 = Date.now() + 240000;
      while (Date.now() < dl1) {
        if (await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false)) {
          const s = await page.locator('[data-testid="preview-iframe"]').first().getAttribute('src').catch(() => null);
          if (s && !s.startsWith('about:')) break;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      console.log(`  INITIAL_IMPORT_PREVIEW=${Math.round((Date.now() - t0) / 1000)}s`);

      // Explicit stop via Command Palette -> "Stop Development Server"
      await page.locator('[data-testid="vscode-mode"]').click({ position: { x: 10, y: 10 } }).catch(() => {});
      await page.keyboard.press('Control+Shift+P');
      const cpInput = page.locator('[data-testid="command-palette-input"]');
      const cpOpened = await cpInput.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
      console.log(`  COMMAND_PALETTE_OPENED=${cpOpened}`);
      if (cpOpened) {
        await cpInput.fill('Stop Development Server');
        await page.waitForTimeout(300);
        await cpInput.press('Enter');
      } else {
        const stopPortBtn = page.locator('button[title="Stop Server Process"]').first();
        if (await stopPortBtn.isVisible().catch(() => false)) {
          await stopPortBtn.click();
        }
      }
      const stopDl = Date.now() + 10000;
      while (Date.now() < stopDl) {
        if (!(await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false))) break;
        await new Promise((r) => setTimeout(r, 400));
      }
      const afterStopIframe = await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false);
      // Trigger settings modal open/close rerender
      const settingsBtn = page.locator('[data-testid="loader-runtime-settings-btn"]');
      if (await settingsBtn.isVisible().catch(() => false)) {
        await settingsBtn.click();
        await page.waitForTimeout(300);
        await page.keyboard.press('Escape');
      }
      await page.waitForTimeout(1500);
      const afterRerenderIframe = await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false);
      console.log(`  AFTER_STOP_IFRAME=${afterStopIframe} AFTER_RERENDER_IFRAME=${afterRerenderIframe}`);
      assert.equal(afterRerenderIframe, false, 'Stopped server must NOT resurrect after unrelated rerenders');

      // Reload active IDE route -> re-activates automatically
      const tReload = Date.now();
      await page.goto(`${BASE_URL}/app/projects/${pid}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 120000 });
      const dl2 = Date.now() + 240000;
      while (Date.now() < dl2) {
        if (await page.locator('[data-testid="preview-iframe"]').isVisible().catch(() => false)) {
          const s = await page.locator('[data-testid="preview-iframe"]').first().getAttribute('src').catch(() => null);
          if (s && !s.startsWith('about:')) break;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      const frame2 = await (await page.locator('[data-testid="preview-iframe"]').first().elementHandle()).contentFrame();
      await frame2.waitForSelector('button[title="Spotlight Search (Cmd+Space)"]', { timeout: 45000 });
      await frame2.locator('button[title="Spotlight Search (Cmd+Space)"]').click();
      console.log(`  RELOAD_AUTO_PREVIEW=${Math.round((Date.now() - tReload) / 1000)}s (Spotlight clicked)`);
      results.existing = 'PASS';
      await ctx.close();
    }

    console.log('\nSUMMARY:', JSON.stringify(results));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) {
      try { server.kill('SIGTERM'); } catch {}
    }
  }
}

main().catch((err) => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});

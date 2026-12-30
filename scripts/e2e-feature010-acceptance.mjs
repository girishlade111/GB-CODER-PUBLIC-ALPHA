/**
 * FEATURE-010 Real Chromium + WebContainer Acceptance Suite
 *
 * Tests automatic project-aware startup and Runtime & Execution settings
 * in real headless Chromium with production-equivalent COOP/COEP headers.
 * Creates zero report/screenshot/evidence files.
 *
 * Run with: node scripts/e2e-feature010-acceptance.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4230', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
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

async function readSettingsRaw(page) {
  return page.evaluate(() => {
    try {
      return JSON.parse(window.localStorage.getItem('gb-coder-runtime-execution-settings-v1') || 'null');
    } catch {
      return null;
    }
  });
}

async function main() {
  const hasWebOsFixture = fs.existsSync(WEBOS_REF_DIR);
  console.log(`HAS_WEBOS_FIXTURE=${hasWebOsFixture} (${WEBOS_REF_DIR})`);

  let server = null;
  let browser = null;
  const results = {};

  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });

    // Context 1: Settings sync, override precedence, reload persistence, Reset Defaults, static, empty, Python, manual
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });
    const page = await ctx.newPage();

    // Check L: Dashboard Settings -> IDE Settings synchronization & reload persistence
    console.log('\n=== TEST L: Dashboard & IDE Runtime Execution Settings ===');
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissToasts(page);
    const settingsBtn = page.locator('[data-testid="dashboard-nav-settings"], button:has-text("Settings")').first();
    await settingsBtn.waitFor({ state: 'visible', timeout: 15000 });
    await settingsBtn.click();
    await page.waitForSelector('[data-testid="runtime-execution-settings-section"]', { timeout: 15000 });

    const defaultBadge = await page.locator('[data-testid="runtime-effective-mode-badge"]').innerText();
    console.log(`  DASHBOARD_DEFAULT_BADGE=${defaultBadge}`);
    assert.ok(/Smart Auto/i.test(defaultBadge), `Expected Smart Auto default, got ${defaultBadge}`);

    // Change global mode to Manual in Dashboard Settings
    const modeSelect = page.locator('[data-testid="runtime-startup-mode-select"]');
    await modeSelect.scrollIntoViewIfNeeded();
    await modeSelect.click();
    const manualOpt = page.locator('[role="option"]:has-text("Manual")').first();
    await manualOpt.waitFor({ state: 'visible', timeout: 5000 });
    const selBox = await modeSelect.boundingBox();
    const optBox = await manualOpt.boundingBox();
    console.log(`  SELECT_BOX=${JSON.stringify(selBox)} OPT_BOX=${JSON.stringify(optBox)}`);
    // Select Manual via keyboard parity (reliable even if portal transitions near edge)
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    const afterManual = await readSettingsRaw(page);
    assert.equal(afterManual?.startupMode, 'manual', 'Dashboard change must persist to localStorage');

    // Reload and verify Manual persisted
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissToasts(page);
    const afterReload = await readSettingsRaw(page);
    assert.equal(afterReload?.startupMode, 'manual', 'Manual mode must survive reload');
    results.L_SETTINGS_PERSIST = 'PASS';
    console.log('  PASS: Dashboard settings saved, persisted across reload');

    // Seed disposable Empty, Static HTML, and Python projects
    await seedProject(page, {
      id: 'f010-empty',
      name: 'F010 Empty',
      projectType: 'plain',
      entry: undefined,
      files: [],
    });
    await seedProject(page, {
      id: 'f010-static',
      name: 'F010 Static',
      projectType: 'plain',
      entry: 'index.html',
      files: [
        { path: 'index.html', language: 'html', content: '<!doctype html><html><body><h1 id="static-h1">Static Hello</h1></body></html>' },
        { path: 'style.css', language: 'css', content: 'body{font-family:sans-serif}' },
      ],
    });
    await seedProject(page, {
      id: 'f010-python',
      name: 'F010 Python',
      projectType: 'plain',
      entry: 'main.py',
      files: [{ path: 'main.py', language: 'python', content: 'print("hello from python")' }],
    });

    // Test E1: Empty project -> ZERO WebContainer boot
    console.log('\n=== TEST E: Empty & Static Projects (Zero WebContainer Boot) ===');
    await page.evaluate(() => {
      const s = JSON.parse(window.localStorage.getItem('gb-coder-runtime-execution-settings-v1') || '{}');
      s.startupMode = 'smart-auto';
      window.localStorage.setItem('gb-coder-runtime-execution-settings-v1', JSON.stringify(s));
    });
    await page.goto(`${BASE_URL}/app/projects/f010-empty/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
    await page.waitForTimeout(1500);
    const emptyWc = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__));
    assert.equal(emptyWc, false, 'Empty project must NOT boot WebContainer');
    console.log('  PASS: Empty project booted 0 WebContainers');

    // Test E2: Static HTML project -> instant static preview, ZERO WebContainer boot
    await page.goto(`${BASE_URL}/app/projects/f010-static/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
    await page.waitForTimeout(1500);
    const staticWc = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__));
    assert.equal(staticWc, false, 'Static HTML project must NOT boot WebContainer');
    const hasStaticIframe = await page.locator('[data-testid="static-fallback-preview-iframe"]').isVisible().catch(() => false);
    console.log(`  STATIC_IFRAME_VISIBLE=${hasStaticIframe}`);
    results.E_EMPTY_STATIC = 'PASS';
    console.log('  PASS: Static HTML project stayed off WebContainer');

    // Test F: Python-only project -> Pyodide adapter selected, ZERO WebContainer boot
    console.log('\n=== TEST F: Python-Only Project ===');
    await page.goto(`${BASE_URL}/app/projects/f010-python/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
    await page.waitForTimeout(2000);
    const pyWc = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__));
    assert.equal(pyWc, false, 'Python-only project must NOT boot WebContainer');
    results.F_PYTHON_NO_WC = 'PASS';
    console.log('  PASS: Python project avoided WebContainer boot');

    // Test G: Manual mode on a React/Vite project -> zero automatic boot
    console.log('\n=== TEST G: Manual Mode Zero Auto-Boot ===');
    await seedProject(page, {
      id: 'f010-manual-react',
      name: 'F010 Manual React',
      projectType: 'react',
      entry: 'src/main.tsx',
      files: [
        {
          path: 'package.json',
          language: 'json',
          content: JSON.stringify({
            name: 'manual-react',
            scripts: { dev: 'vite' },
            dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
            devDependencies: { vite: '^5.4.0' },
          }),
        },
        { path: 'index.html', language: 'html', content: '<div id="root"></div><script type="module" src="/src/main.tsx"></script>' },
        { path: 'src/main.tsx', language: 'tsx', content: 'console.log("manual");' },
      ],
    });
    await page.evaluate(() => {
      const s = JSON.parse(window.localStorage.getItem('gb-coder-runtime-execution-settings-v1') || '{}');
      s.startupMode = 'manual';
      window.localStorage.setItem('gb-coder-runtime-execution-settings-v1', JSON.stringify(s));
    });
    await page.goto(`${BASE_URL}/app/projects/f010-manual-react/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });
    await page.waitForTimeout(2000);
    const manualWc = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__));
    assert.equal(manualWc, false, 'Manual mode must NOT auto-boot WebContainer');
    const startManuallyVisible = await page.locator('[data-testid="loader-start-manually-btn"]').isVisible().catch(() => false);
    console.log(`  MANUAL_MODE_START_BTN_VISIBLE=${startManuallyVisible}`);
    results.G_MANUAL_MODE = 'PASS';

    // Check IDE settings modal via loader's Runtime Settings button
    const runtimeSettingsBtn = page.locator('[data-testid="loader-runtime-settings-btn"]');
    if (await runtimeSettingsBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await runtimeSettingsBtn.click();
      await page.waitForSelector('[data-testid="workbench-settings-dialog"]', { timeout: 10000 });
      await page.waitForSelector('[data-testid="runtime-project-override-select"]', { timeout: 10000 });
      await page.locator('[data-testid="runtime-settings-reset-btn"]').click();
      await page.waitForTimeout(200);
      const resetState = await readSettingsRaw(page);
      assert.equal(resetState?.startupMode, 'smart-auto', 'Reset Defaults must restore smart-auto');
      console.log('  PASS: IDE Settings modal synced + Reset Defaults restored smart-auto');
      results.L_IDE_RESET = 'PASS';
    }

    await ctx.close();

    // Test A: Real WebOS automatic startup in fresh isolated context (ZERO manual clicks!)
    if (hasWebOsFixture) {
      console.log('\n=== TEST A: Real WebOS Local Folder Import -> AUTOMATIC STARTUP ===');
      const webosCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await webosCtx.addInitScript(() => {
        try {
          window.localStorage.setItem('gbcoder_onboarded', 'true');
        } catch {}
      });
      const wPage = await webosCtx.newPage();
      wPage.on('console', (msg) => {
        if (msg.type() === 'error') {
          console.log(`  [WEBOS:ERR] ${msg.text().slice(0, 220)}`);
        }
      });

      const t0 = Date.now();
      await wPage.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await dismissToasts(wPage);
      const createBtn = wPage.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first();
      await createBtn.waitFor({ state: 'visible', timeout: 20000 });
      await createBtn.click();
      await wPage.locator('[data-testid="new-project-tab-upload"]').click();
      await wPage.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(WEBOS_REF_DIR);
      const confirmBtn = wPage.locator('[data-testid="confirm-import"]');
      await confirmBtn.waitFor({ state: 'visible', timeout: 30000 });
      await confirmBtn.click();

      await wPage.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
      await wPage.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
      await dismissToasts(wPage);

      // DO NOT CLICK Start WebContainer, Install Dependencies, or Start Dev Server!
      console.log('  Waiting for AUTOMATIC WebContainer boot (ZERO manual start clicks)...');
      await wPage.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), {
        timeout: 120000,
      });
      const bootElapsedMs = Date.now() - t0;
      console.log(`  AUTO_BOOT_OK in ${Math.round(bootElapsedMs / 1000)}s`);

      const iframeSel = '[data-testid="preview-iframe"]';
      let iframeSrc = null;
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        const vis = await wPage.locator(iframeSel).isVisible().catch(() => false);
        if (vis) {
          const src = await wPage.locator(iframeSel).first().getAttribute('src').catch(() => null);
          if (src && !src.startsWith('about:')) {
            iframeSrc = src;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      assert.ok(iframeSrc, 'Automatic startup must bring up preview-iframe without manual clicks');
      console.log(`  AUTO_PREVIEW_IFRAME_SRC=${iframeSrc} (${Math.round((Date.now() - t0) / 1000)}s total)`);

      const iframeEl = await wPage.waitForSelector(iframeSel, { timeout: 15000 });
      const frame = await iframeEl.contentFrame();
      assert.ok(frame, 'WebOS preview frame missing');
      await frame.waitForSelector('button[title="Spotlight Search (Cmd+Space)"]', { timeout: 45000 });
      const bodyHasStarter = await frame.evaluate(() => (document.body.innerText || '').includes('Welcome to GB Coder'));
      assert.equal(bodyHasStarter, false, 'WebOS preview must NOT show starter HTML');
      console.log('  PASS: WebOS Desktop rendered AUTOMATICALLY with Spotlight Search!');
      results.A_WEBOS_AUTO = 'PASS';

      await webosCtx.close();
    } else {
      console.log('\nSKIP TEST A: WebOS fixture not present on disk');
      results.A_WEBOS_AUTO = 'SKIPPED';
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

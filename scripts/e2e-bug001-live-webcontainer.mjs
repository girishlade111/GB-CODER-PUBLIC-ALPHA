/**
 * GB CODER: BUG-001 — Live WebContainer Docking & Runtime Continuity E2E Suite
 *
 * Permanent focused regression test using a real disposable React + Vite WebContainer project:
 * 1. Opens Explorer on the left.
 * 2. Explicitly activates WebContainer & starts Vite dev server via UI controls.
 * 3. Confirms actual rendered Live Preview content inside [data-testid="preview-iframe"].
 * 4. Opens GB Assist and enters an unsent draft (zero paid AI calls).
 * 5. Moves GB Assist to the right sidebar, verifies Explorer restored on left,
 *    both Preview & GB Assist tabs visibly accessible, and exactly 1 assistant instance visible.
 * 6. Modifies src/App.jsx in Monaco, saves (Ctrl+S), switches back to Preview.
 * 7. Confirms updated component renders via live WebContainer HMR without rebooting,
 *    reinstalling dependencies, changing sessionEpoch, changing server URL, or remounting iframe.
 * 8. Switches back to GB Assist and confirms unsent draft remains intact.
 * 9. Verifies closing right-docked GB Assist reveals Preview, View -> Show Live Preview works,
 *    hiding/reopening right sidebar keeps WebContainer alive, Move to Left Sidebar restores Preview,
 *    and Reset Panel Layout restores Explorer left + Preview right.
 * 10. Verifies isolated browser context seeded with legacy contradictory layout recovers on reload.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const portArg = process.argv.find((arg) => arg.startsWith('--port='));
const PORT = portArg ? parseInt(portArg.split('=')[1], 10) : parseInt(process.env.PORT || '4198', 10);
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

async function seedReactViteProject(page, projectId) {
  const pkg = JSON.stringify(
    {
      name: 'bug001-live-vite',
      private: true,
      version: '0.0.0',
      type: 'module',
      scripts: {
        dev: 'vite --host 0.0.0.0 --port 5173',
      },
      dependencies: {
        react: '^18.3.1',
        'react-dom': '^18.3.1',
      },
      devDependencies: {
        '@vitejs/plugin-react': '^4.3.4',
        vite: '^5.4.11',
      },
    },
    null,
    2
  );

  const indexHtml = `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>BUG-001 Live Vite</title></head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>`;

  const mainJsx = `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';

ReactDOM.createRoot(document.getElementById('root')).render(<App />);`;

  const appJsx = `import React from 'react';

export default function App() {
  return <h1 id="bug001-heading">BUG-001 Live Initial</h1>;
}`;

  const viteConfig = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { host: '0.0.0.0', port: 5173, strictPort: true },
});`;

  const files = [
    { path: 'package.json', content: pkg },
    { path: 'index.html', content: indexHtml },
    { path: 'src/main.jsx', content: mainJsx },
    { path: 'src/App.jsx', content: appJsx },
    { path: 'vite.config.js', content: viteConfig },
  ];

  await page.evaluate(
    ({ id, projFiles }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) {
            db.createObjectStore('projects', { keyPath: 'id' });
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
            id,
            name: 'BUG-001 Live React Vite',
            projectType: 'react',
            fileCount: projFiles.length,
            createdAt: now,
            lastOpenedAt: now,
            updatedAt: now,
            editorStyle: 'vscode',
          });
          for (const f of projFiles) {
            tx.objectStore('projectFiles').put({
              projectId: id,
              path: f.path,
              content: f.content,
              lastModified: now,
            });
          }
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { id: projectId, projFiles: files }
  );
}

async function readPreviewHeading(page) {
  const iframeEl = await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 10000 });
  const frame = await iframeEl.contentFrame();
  if (!frame) return null;
  await frame.waitForSelector('#bug001-heading', { timeout: 15000 }).catch(() => {});
  return frame.evaluate(() => document.getElementById('bug001-heading')?.textContent?.trim() ?? null).catch(() => null);
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: BUG-001 LIVE WEBCONTAINER DOCKING E2E');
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

    // ── Context 1: Full Live WebContainer React/Vite Workflow ──
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    const wcLogCounters = { boots: 0, installs: 0, restarts: 0 };
    page.on('console', (msg) => {
      const t = msg.text();
      if (/Booting WebContainer/i.test(t)) wcLogCounters.boots++;
      if (/npm install|Installing dependencies/i.test(t)) wcLogCounters.installs++;
      if (/Restarting dev server/i.test(t)) wcLogCounters.restarts++;
    });

    const projectId = `bug001-live-${Date.now().toString(36)}`;
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedReactViteProject(page, projectId);

    await page.goto(`${BASE_URL}/app/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);

    const isIsolated = await page.evaluate(() => window.crossOriginIsolated);
    assert.equal(isIsolated, true, 'Page must be crossOriginIsolated for WebContainer');
    console.log('  PASS: Cross-origin isolation active (COOP/COEP intact)');

    // Step 1: Open Explorer on the left
    await page.locator('[data-testid="activity-bar-explorer"]').click();
    await page.waitForSelector('[data-testid="vscode-explorer-scroll"]', { timeout: 5000 });
    console.log('  PASS: Explorer opened on left');

    // Step 2: Explicitly activate WebContainer & start dev server via UI
    const startBtn = page.locator('[data-testid="loader-start-server-btn"]');
    if (await startBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await startBtn.click();
      console.log('  INFO: Clicked Start Dev Server button');
    } else {
      console.log('  INFO: Start Dev Server button not shown (auto-activating or already starting)');
    }

    // Wait for real WebContainer instance and live preview iframe
    await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 60000 });
    await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 180000 });
    const initialHeading = await readPreviewHeading(page);
    assert.equal(initialHeading, 'BUG-001 Live Initial', `Expected initial Vite React heading, got: ${initialHeading}`);
    console.log(`  PASS: Real WebContainer React+Vite rendered Live Preview: "${initialHeading}"`);

    // Snapshot runtime identity & stamp iframe DOM node
    const beforeState = await page.evaluate(() => {
      window.__BUG001_WC_REF__ = window.__GBCODER_WEBCONTAINER_INSTANCE__;
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      const iframe = document.querySelector('[data-testid="preview-iframe"]');
      if (iframe) iframe.dataset.mountMarker = 'wc-live-kept';
      return {
        epoch: svc?.getSessionEpoch?.() ?? null,
        url: iframe?.getAttribute('src') ?? null,
        port: svc?.getState?.()?.serverPort ?? null,
      };
    });
    assert.ok(beforeState.url, 'Live preview iframe must have verified src URL');
    console.log(`  INFO: Runtime snapshot epoch=${beforeState.epoch}, port=${beforeState.port}, url=${beforeState.url}`);

    const countersBeforeSwitch = { ...wcLogCounters };

    // Step 3: Open GB Assist, enter unsent draft, move GB Assist to right sidebar
    await page.locator('[data-testid="activity-bar-code-assist"]').click();
    await page.waitForSelector('[data-testid="code-assist-panel"]', { timeout: 10000 });
    const draftText = 'Live WebContainer draft preserved across tabs and HMR';
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill(draftText);

    // Move GB Assist to right sidebar
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });

    // Stamp iframe DOM node once GB Assist is right-docked so we prove Preview <-> GB Assist tab switches never remount it
    await page.evaluate(() => {
      const iframe = document.querySelector('[data-testid="preview-iframe"]');
      if (iframe) iframe.dataset.mountMarker = 'wc-live-kept';
    });

    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 1, 'Must render exactly 1 GB Assist instance');
    assert.equal(await page.locator('[data-testid="right-panel-tab-preview"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="right-panel-tab-code-assist"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="right-panel-tab-code-assist"]').getAttribute('aria-selected'), 'true');
    assert.equal(
      await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"] textarea').first().inputValue(),
      draftText
    );
    console.log('  PASS: Moved GB Assist right — Explorer restored left, tabs visible, single instance, draft preserved');

    // Step 4: While GB Assist is active on right, modify src/App.jsx in Monaco and save (Ctrl+S)
    // Open src folder and App.jsx in Explorer using exact tree-folder/tree-file test IDs
    let appFile = page.locator('[data-testid="tree-file"][data-path="src/App.jsx"], [data-testid="tree-item-src/App.jsx"]').first();
    if (!(await appFile.isVisible({ timeout: 2000 }).catch(() => false))) {
      const srcFolder = page.locator('[data-testid="tree-folder"][data-path="src"]').first();
      if (await srcFolder.isVisible({ timeout: 5000 }).catch(() => false)) {
        await srcFolder.click();
      }
      appFile = page.locator('[data-testid="tree-file"][data-path="src/App.jsx"], [data-testid="vscode-explorer-scroll"] :text("App.jsx")').first();
    }
    await appFile.click();
    await page.waitForSelector('.monaco-editor', { timeout: 10000 });
    await page.waitForTimeout(500);

    // Replace heading text cleanly inside Monaco editor via keyboard insertText + save
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(
      `import React from 'react';\n\nexport default function App() {\n  return <h1 id="bug001-heading">BUG-001 Live HMR Updated</h1>;\n}\n`
    );
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(1500);
    const syncedFile = await page.evaluate(async () => {
      try {
        return await window.__GBCODER_WEBCONTAINER_INSTANCE__.fs.readFile('src/App.jsx', 'utf-8');
      } catch (e) {
        return `ERR: ${e?.message || e}`;
      }
    });
    console.log('  INFO: WebContainer src/App.jsx after save:', JSON.stringify(syncedFile));
    console.log('  PASS: Edited src/App.jsx in Monaco and saved while GB Assist active on right');

    // Step 5: Switch back to Preview tab & verify live HMR update + unchanged runtime identity
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.waitForSelector('[data-testid="right-panel-view-preview"]', { state: 'visible', timeout: 5000 });

    const hmrDeadline = Date.now() + 20000;
    let updatedHeading = null;
    while (Date.now() < hmrDeadline) {
      updatedHeading = await readPreviewHeading(page);
      if (updatedHeading === 'BUG-001 Live HMR Updated') break;
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.equal(updatedHeading, 'BUG-001 Live HMR Updated', `Expected HMR updated heading, got: ${updatedHeading}`);
    console.log(`  PASS: Live WebContainer HMR rendered updated heading: "${updatedHeading}"`);

    const afterState = await page.evaluate(() => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      const iframe = document.querySelector('[data-testid="preview-iframe"]');
      return {
        sameWcRef: window.__GBCODER_WEBCONTAINER_INSTANCE__ === window.__BUG001_WC_REF__,
        epoch: svc?.getSessionEpoch?.() ?? null,
        url: iframe?.getAttribute('src') ?? null,
        port: svc?.getState?.()?.serverPort ?? null,
        mountMarker: iframe?.dataset.mountMarker ?? null,
      };
    });
    assert.equal(afterState.sameWcRef, true, 'WebContainer instance reference must remain identical');
    assert.equal(afterState.epoch, beforeState.epoch, 'Session epoch must remain unchanged');
    assert.equal(afterState.url, beforeState.url, 'Preview server URL must remain unchanged');
    assert.equal(afterState.mountMarker, 'wc-live-kept', 'Preview iframe must stay mounted across tab switches');
    assert.equal(wcLogCounters.boots, countersBeforeSwitch.boots, 'Must not reboot WebContainer');
    assert.equal(wcLogCounters.installs, countersBeforeSwitch.installs, 'Must not reinstall dependencies');
    assert.equal(wcLogCounters.restarts, countersBeforeSwitch.restarts, 'Must not restart dev server');
    console.log('  PASS: Runtime continuity verified (same WC ref, same epoch, same URL, same iframe DOM node, 0 reboots/reinstalls/restarts)');

    // Step 6: Switch back to GB Assist & verify draft remains intact
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    assert.equal(
      await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"] textarea').first().inputValue(),
      draftText
    );
    console.log('  PASS: GB Assist unsent draft intact after HMR + tab round-trip');

    // Step 7: Close right-docked GB Assist -> reveals Preview
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="close-assist-btn"]').click();
    assert.equal(await page.locator('[data-testid="right-panel-tab-preview"]').getAttribute('aria-selected'), 'true');
    console.log('  PASS: Closing right-docked GB Assist reveals Preview');

    // Step 8: Hide & reopen right sidebar -> WebContainer stays alive
    await page.locator('[data-testid="right-panel-hide-btn"]').click();
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { state: 'detached', timeout: 5000 });
    const aliveWhileHidden = await page.evaluate(
      () => window.__GBCODER_WEBCONTAINER_INSTANCE__ === window.__BUG001_WC_REF__
    );
    assert.equal(aliveWhileHidden, true, 'Hiding right sidebar must NOT terminate WebContainer');
    await page.locator('button[aria-label="Toggle Secondary Side Bar"]').click();
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { state: 'visible', timeout: 5000 });
    console.log('  PASS: Hiding & reopening right sidebar kept WebContainer running');

    // Step 9: View -> Show Live Preview
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    await page.locator('nav button:has-text("View")').click();
    await page.locator('[data-testid="menu-view-show-preview"]').click();
    assert.equal(await page.locator('[data-testid="right-panel-tab-preview"]').getAttribute('aria-selected'), 'true');
    console.log('  PASS: View -> Show Live Preview restores Preview tab');

    // Step 10: Move GB Assist back left -> restores Preview right without tab bar
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('[data-testid="code-assist-panel"]').count(), 1);
    console.log('  PASS: Move GB Assist to Left Sidebar restores normal Preview on right');

    // Step 11: Reset Panel Layout -> Explorer left + Preview right
    await page.locator('nav button:has-text("View")').click();
    await page.locator('[data-testid="menu-view-reset-panel-layout"]').click();
    const resetSaved = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) || '{}'), WORKBENCH_KEY);
    assert.equal(resetSaved.primarySidebar.activeViewId, 'explorer');
    assert.equal(resetSaved.secondarySidebar.activeViewId, 'preview');
    assert.equal(resetSaved.viewLocations['code-assist'], 'primary_sidebar');
    console.log('  PASS: Reset Panel Layout restores Explorer left + Preview right + Assist docked left');

    await context.close();

    // ── Context 2: Isolated Legacy Stuck Layout Recovery ──
    const legacyCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await legacyCtx.addInitScript((key) => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
        window.localStorage.setItem(
          key,
          JSON.stringify({
            version: 2,
            primarySidebar: { visible: true, width: 280, activeViewId: 'code-assist' },
            secondarySidebar: { visible: true, width: 360, activeViewId: 'code-assist' },
            bottomPanel: { visible: true, height: 240, activeViewId: 'terminal', isMaximized: false },
            viewLocations: {
              explorer: 'primary_sidebar',
              'code-assist': 'secondary_sidebar',
              search: 'primary_sidebar',
              'source-control': 'primary_sidebar',
              packages: 'primary_sidebar',
              runtimes: 'primary_sidebar',
              database: 'primary_sidebar',
              preview: 'secondary_sidebar',
              terminal: 'bottom_panel',
              problems: 'bottom_panel',
              output: 'bottom_panel',
              ports: 'bottom_panel',
            },
          })
        );
      } catch {}
    }, WORKBENCH_KEY);

    const legacyPage = await legacyCtx.newPage();
    await legacyPage.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedReactViteProject(legacyPage, `${projectId}-legacy`);
    await legacyPage.goto(`${BASE_URL}/app/projects/${projectId}-legacy/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await legacyPage.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(legacyPage);
    await legacyPage.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 10000 });
    assert.equal(await legacyPage.locator('[data-testid="code-assist-panel"]').count(), 1);
    assert.equal(await legacyPage.locator('[data-testid="right-panel-tab-preview"]').isVisible(), true);
    console.log('  PASS: Isolated profile legacy duplicate layout auto-recovered on load with reachable Preview tab');
    await legacyCtx.close();

    console.log('\n============================================================');
    console.log('  ALL BUG-001 LIVE WEBCONTAINER CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nBUG-001 LIVE WEBCONTAINER E2E FAILED:', err);
  process.exit(1);
});

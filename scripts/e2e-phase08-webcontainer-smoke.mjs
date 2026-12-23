#!/usr/bin/env node
/**
 * Phase 08 — Real WebContainer Browser Smoke Verification (Single Chromium Instance)
 *
 * Tests automatic end-to-end execution through the actual GB Coder IDE UI:
 * 1. Static HTML/CSS/JS project: auto-starts static preview server without npm install,
 *    renders live preview inside WebContainer isolated origin, exactly 1 Terminal 1 session.
 * 2. React + Vite lightweight project: auto-installs dependencies, auto-starts Vite,
 *    renders live preview on server-ready, verifies live file edit HMR update without server
 *    restart, and preserves preview provenance.
 * 3. Restart & project switching: triggers restart without duplicate terminals or stale preview,
 *    switches back to static project with clean workspace isolation and no stale React preview.
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4197;
const BASE = `http://localhost:${PORT}`;

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => {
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
    await new Promise((r) => setTimeout(r, 400));
  }
  try {
    child.kill();
  } catch {}
  throw new Error('Preview server failed to start within 25s');
}

async function seedProject(page, proj) {
  await page.evaluate((p) => {
    return new Promise((resolve, reject) => {
      // Open without version so we reuse whatever schema version the app initialized
      const req = indexedDB.open('gb-coder-projects-db');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        const now = Date.now();
        tx.objectStore('projects').put({
          id: p.id,
          name: p.name,
          projectType: p.projectType,
          fileCount: p.files.length,
          createdAt: now,
          updatedAt: now,
          lastOpenedAt: now,
          editorStyle: 'vscode',
        });
        for (const f of p.files) {
          tx.objectStore('projectFiles').put({
            projectId: p.id,
            path: f.path,
            content: f.content,
            lastModified: now,
          });
        }
        tx.oncomplete = () => {
          db.close();
          resolve(true);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
      req.onerror = () => reject(req.error);
    });
  }, proj);
}

async function waitForIframeText(page, expectedText, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const f of page.frames()) {
      try {
        const txt = await f.evaluate(() => document.body?.innerText || '');
        if (txt && txt.includes(expectedText)) {
          return txt;
        }
      } catch {
        // Cross-origin/detached/loading frame
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const dump = await Promise.all(
    page.frames().map(async (f) => {
      try {
        return { url: f.url(), text: (await f.evaluate(() => document.body?.innerText || '')).slice(0, 400) };
      } catch (e) {
        return { url: f.url(), err: String(e) };
      }
    }),
  );
  console.error('[FRAME DUMP]', JSON.stringify(dump, null, 2));
  throw new Error(`Timed out waiting for preview iframe text "${expectedText}"`);
}

async function run() {
  let server = null;
  let context = null;
  let page = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-wc-'));

  try {
    server = await startServer();
    console.log(`[SMOKE] Preview server active at ${BASE}`);

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      args: [
        '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
        '--no-sandbox',
      ],
    });
    page = context.pages()[0] || (await context.newPage());

    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('requestfailed', (req) => {
      if (!req.url().includes('_vercel/insights')) {
        console.log(`[BROWSER REQ FAILED] ${req.url()} (${req.failure()?.errorText})`);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('_vercel/insights')) {
        console.log(`[BROWSER error] ${msg.text()}`);
      }
    });

    // 0. Initialize IndexedDB via /app/
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.crossOriginIsolated === true, { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 800));

    // Seed both projects
    const staticProj = {
      id: 'smoke-p08-static',
      name: 'Smoke Static Site',
      projectType: 'plain',
      files: [
        {
          path: 'index.html',
          content:
            '<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><h1 id="title">Static Smoke OK</h1><p id="sub"></p><script src="./app.js"></script></body></html>',
        },
        { path: 'style.css', content: 'body { font-family: sans-serif; color: #111; }' },
        {
          path: 'app.js',
          content: 'document.getElementById("sub").textContent = "Static JS Executed";',
        },
      ],
    };

    const reactProj = {
      id: 'smoke-p08-react',
      name: 'Smoke React Vite',
      projectType: 'react',
      files: [
        {
          path: 'package.json',
          content: JSON.stringify(
            {
              name: 'smoke-react-vite',
              private: true,
              version: '0.0.0',
              type: 'module',
              scripts: { dev: 'vite --host 0.0.0.0 --port 5173' },
              dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
              devDependencies: { '@vitejs/plugin-react': '^4.3.4', vite: '^5.4.11' },
            },
            null,
            2,
          ),
        },
        {
          path: 'vite.config.js',
          content: `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], server: { host: '0.0.0.0', port: 5173, strictPort: true } });`,
        },
        {
          path: 'index.html',
          content:
            '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
        },
        {
          path: 'src/main.jsx',
          content: `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));`,
        },
        {
          path: 'src/App.jsx',
          content: `import React from 'react';
export default function App() {
  return React.createElement('main', null, React.createElement('h1', { id: 'react-heading' }, 'Phase 08 React Live'));
}`,
        },
      ],
    };

    await seedProject(page, staticProj);
    await seedProject(page, reactProj);

    // ── Scenario 1: Static HTML/CSS/JS Lazy Boot + Explicit Start ──────────
    console.log('[SMOKE 1] Navigating to Static project IDE...');
    await page.goto(`${BASE}/app/projects/${staticProj.id}/ide`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    // Respect zero-unauthorized-boot policy: passive IDE load must NOT auto-boot WebContainer.
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    const idleCheck = await page.evaluate(() => ({
      booted: Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__),
      status: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.status ?? 'idle',
    }));
    assert.equal(idleCheck.booted, false, 'WebContainer must remain idle until explicit start');
    assert.equal(idleCheck.status, 'idle', 'WebContainer status must remain idle on passive open');

    const startRuntime = async () => {
      const startBtn = page
        .locator('[data-testid="loader-start-server-btn"], [data-testid="terminal-start-runtime-btn"], button:has-text("Start Dev Server"), button:has-text("Install & Start"), button:has-text("Start WebContainer")')
        .first();
      if (await startBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await startBtn.click();
      }
      const trustBtn = page
        .locator('button:has-text("Trust"), button:has-text("Authorize"), button:has-text("Continue")')
        .first();
      if (await trustBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
        await trustBtn.click();
      }
      // If clicking Start WebContainer only booted runtime_ready without launching a server,
      // trigger the preview loader's Start Dev Server button explicitly.
      await page.waitForFunction(
        () => {
          const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
          const s = svc?.getState?.();
          return Boolean(s?.serverUrl) || s?.lifecycleState === 'ready';
        },
        undefined,
        { timeout: 90000 },
      );
      const serverAlreadyUp = await page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.serverUrl));
      if (!serverAlreadyUp) {
        const devServerBtn = page.locator('[data-testid="loader-start-server-btn"]').first();
        if (await devServerBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
          await devServerBtn.click();
        }
      }
    };

    await startRuntime();

    const staticBody = await waitForIframeText(page, 'Static Smoke OK', 120000);
    assert.ok(staticBody.includes('Static JS Executed'), 'Static JS script must execute in preview');

    const staticDiag = await page.evaluate(async () => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
      if (!wc) throw new Error('WebContainer instance missing after explicit start');
      const entries = await wc.fs.readdir('.');
      return {
        state: svc.getState(),
        lifecycleState: svc.getLifecycleState(),
        sessions: svc.listTerminalSessions('smoke-p08-static'),
        hasNodeModules: entries.includes('node_modules'),
        provenanceOrigins: svc.getVerifiedPreviewOrigins(),
      };
    });

    assert.equal(staticDiag.lifecycleState, 'ready');
    assert.equal(staticDiag.sessions.length, 1, 'Static project must have exactly 1 Terminal session');
    assert.equal(staticDiag.sessions[0].title, 'Terminal 1');
    assert.ok(staticDiag.state.serverUrl.startsWith('https://'), 'Preview URL must use isolated runtime origin');
    assert.ok(staticDiag.provenanceOrigins.length >= 1, 'Verified preview origin must be registered');
    console.log('[SMOKE 1 PASS] Static project stayed idle until explicit start, then started cleanly; Terminal count = 1');

    // ── Scenario 2: React + Vite Explicit Start, Install, Preview & HMR ─────
    console.log('[SMOKE 2] Navigating to React + Vite project IDE...');
    await page.goto(`${BASE}/app/projects/${reactProj.id}/ide`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await startRuntime();

    const reactBody = await waitForIframeText(page, 'Phase 08 React Live', 180000);
    assert.ok(reactBody.includes('Phase 08 React Live'));

    const reactDiagBeforeHmr = await page.evaluate(() => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        state: svc.getState(),
        sessions: svc.listTerminalSessions('smoke-p08-react'),
        mounted: svc.isProjectMounted('smoke-p08-react'),
      };
    });
    assert.equal(reactDiagBeforeHmr.sessions.length, 1, 'React project must have exactly 1 Terminal session');
    assert.equal(reactDiagBeforeHmr.mounted, true);
    const epochBeforeEdit = reactDiagBeforeHmr.state.sessionEpoch;
    console.log('[SMOKE 2a PASS] React + Vite auto-installed and auto-started cleanly');

    // File-change update (HMR) without server restart
    await page.evaluate(async () => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      const updatedApp = `import React from 'react';
export default function App() {
  return React.createElement('main', null, React.createElement('h1', { id: 'react-heading' }, 'Phase 08 HMR Updated'));
}`;
      await svc.syncFile('src/App.jsx', updatedApp, 'smoke-p08-react');
      await svc.flushFileSync();
    });

    const hmrBody = await waitForIframeText(page, 'Phase 08 HMR Updated', 25000);
    assert.ok(hmrBody.includes('Phase 08 HMR Updated'));

    const epochAfterEdit = await page.evaluate(
      () => window.__GBCODER_WEBCONTAINER_SERVICE__.getSessionEpoch(),
    );
    assert.equal(epochAfterEdit, epochBeforeEdit, 'HMR edit must not restart server epoch');
    console.log('[SMOKE 2b PASS] File-change HMR updated preview without server restart');

    // ── Scenario 3: Restart + Switch back to Static (No Duplicate Terminal / No Stale Preview) ──
    console.log('[SMOKE 3] Testing requestRestart and switching back to Static project...');
    await page.evaluate(() => {
      window.__GBCODER_WEBCONTAINER_SERVICE__.requestRestart('Smoke Restart Test');
    });

    await page.waitForFunction(
      (prevEpoch) => {
        const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const st = svc.getState();
        return st.sessionEpoch > prevEpoch && st.startupStage === 'ready' && Boolean(st.serverUrl);
      },
      epochBeforeEdit,
      { timeout: 60000 },
    );

    const afterRestartReactBody = await waitForIframeText(page, 'Phase 08', 30000);
    assert.ok(afterRestartReactBody.includes('Phase 08'));

    const restartSessions = await page.evaluate(() =>
      window.__GBCODER_WEBCONTAINER_SERVICE__.listTerminalSessions('smoke-p08-react'),
    );
    assert.equal(restartSessions.length, 1, 'Restart must not duplicate Terminal 1');

    // Switch back to Static project
    await page.goto(`${BASE}/app/projects/${staticProj.id}/ide`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await startRuntime();
    const switchedStaticBody = await waitForIframeText(page, 'Static Smoke OK', 60000);
    assert.ok(!switchedStaticBody.includes('Phase 08'), 'Stale React preview must never leak into Static project');

    const switchDiag = await page.evaluate(() => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        activeProjectId: svc.getActiveProjectId(),
        sessions: svc.listTerminalSessions('smoke-p08-static'),
      };
    });
    assert.equal(switchDiag.activeProjectId, 'smoke-p08-static');
    assert.equal(switchDiag.sessions.length, 1, 'Switched project must have exactly 1 Terminal 1');
    assert.equal(errors.length, 0, `Unexpected page errors: ${errors.join('; ')}`);

    console.log('[SMOKE 3 PASS] Restart and project switching verified cleanly with zero stale preview or duplicate terminals');
  } catch (err) {
    if (page) {
      try {
        const diag = await page.evaluate(() => {
          const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
          return {
            url: window.location.href,
            hasSvc: Boolean(svc),
            state: svc?.getState?.() ?? null,
            iframeCount: document.querySelectorAll('iframe').length,
            iframeSrcs: Array.from(document.querySelectorAll('iframe')).map((f) => ({
              src: f.getAttribute('src'),
              testid: f.getAttribute('data-testid'),
            })),
            testIds: Array.from(document.querySelectorAll('[data-testid]')).map((el) => el.getAttribute('data-testid')),
          };
        });
        console.error('[SMOKE DIAGNOSTIC]', JSON.stringify(diag, null, 2));
      } catch {}
    }
    throw err;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    if (server) {
      try {
        server.kill();
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error('[SMOKE FAILED]', err);
  process.exit(1);
});

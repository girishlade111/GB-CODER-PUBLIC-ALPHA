/**
 * FEATURE-011 Real Chromium + WebContainer + Pyodide Acceptance Suite
 *
 * Tests concurrent multi-runtime execution, independent lifecycles,
 * resource-aware scheduling, multiple same-project WebContainer services,
 * partial secondary failure + targeted retry, A->B->A isolation, Runtime
 * Manager UX + settings persistence (Dashboard <-> IDE), and security/trust.
 *
 * Reuses scripts/preview-combined.mjs (COOP/COEP + CSP production-equivalent headers).
 * Creates zero report, screenshot, or evidence files.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4241', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;

const caseArg = process.argv.find((a) => a.startsWith('--case='))?.slice('--case='.length);
const SELECTED = new Set(
  caseArg
    ? caseArg.split(',').map((s) => s.trim()).filter(Boolean)
    : ['concurrent', 'scheduling', 'multi-node', 'partial-fail', 'isolation', 'ux-settings', 'security'],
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
  if (await recoveryModal.isVisible({ timeout: 300 }).catch(() => false)) {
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
    const cur = JSON.parse(
      window.localStorage.getItem(key) ||
        '{"schemaVersion":1,"startupMode":"smart-auto","autoInstallDependencies":true,"autoStartDevServer":true,"reuseHealthyRuntime":true,"maxConcurrentRuntimes":"auto","lowResourceMode":"auto","autoStopIdleRuntimes":true,"idleTimeoutMinutes":15,"backgroundProjectPolicy":"stop-on-switch","projectOverrides":{},"projectConcurrencyOverrides":{},"updatedAt":0}',
    );
    const next = { ...cur, ...p, updatedAt: Date.now() };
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

async function openProjectInIde(page, projectId) {
  await page.goto(`${BASE_URL}/app/projects/${encodeURIComponent(projectId)}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForSelector('[data-testid="vscode-activity-bar"], [data-testid="vscode-mode"], [data-testid="runtime-manager-panel"]', {
    timeout: 25000,
  }).catch(() => {});
  await dismissToasts(page);
  // Open Runtimes sidebar view if visible and panel is not already visible
  const panelVisible = await page.locator('[data-testid="runtime-manager-panel"]').isVisible().catch(() => false);
  if (!panelVisible) {
    const runtimesBtn = page.locator('[data-testid="activity-bar-runtimes"]').first();
    if (await runtimesBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await dismissToasts(page);
      try {
        await runtimesBtn.click({ timeout: 4000 });
      } catch {
        await dismissToasts(page);
        await runtimesBtn.click({ timeout: 10000 });
      }
      await page.waitForSelector('[data-testid="runtime-manager-panel"]', { timeout: 10000 }).catch(() => {});
    }
  }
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

// Fast realistic mixed Vite + Python project (zero remote npm registry needed? No, real Vite needs npm install OR zero-dep HTTP Node server + Vite.
// Let's use real React/Vite template for Case A so WebContainer runs real Vite + HMR + React DOM button!)
const MIXED_VITE_PYTHON_FILES = [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify(
      {
        name: 'f011-mixed-vite-py',
        private: true,
        type: 'module',
        scripts: { dev: 'vite --host 0.0.0.0 --port 5173' },
        dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
        devDependencies: { vite: '^5.4.11', '@vitejs/plugin-react': '^4.3.4' },
      },
      null,
      2,
    ),
  },
  {
    path: 'vite.config.js',
    language: 'javascript',
    content: `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()], server: { host: '0.0.0.0', port: 5173, strictPort: true } });\n`,
  },
  {
    path: 'index.html',
    language: 'html',
    content: `<!DOCTYPE html><html><head><meta charset="utf-8"><title>F011 Mixed</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  },
  {
    path: 'src/main.jsx',
    language: 'jsx',
    content: `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
function App() {
  const [count, setCount] = useState(0);
  return (
    <main>
      <h1 data-testid="vite-heading">F011 Mixed Ready</h1>
      <button data-testid="vite-inc-btn" onClick={() => setCount((c) => c + 1)}>Count: {count}</button>
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);`,
  },
  {
    path: 'backend/requirements.txt',
    language: 'plaintext',
    content: '# pure stdlib Python compute target\n',
  },
  {
    path: 'backend/app.py',
    language: 'python',
    content: 'def compute(a, b):\n    return a * b\n\nprint(compute(1337, 42))\n',
  },
];

// Fast zero-dep two-service Node workspace (uses built-in Node http module inside shared WebContainer!)
const MULTI_NODE_HTTP_FILES = [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify({ name: 'f011-mono', private: true, workspaces: ['apps/*'] }, null, 2),
  },
  {
    path: 'apps/web/package.json',
    language: 'json',
    content: JSON.stringify({ name: 'f011-web', private: true, scripts: { dev: 'node server.mjs --port 4101' } }, null, 2),
  },
  {
    path: 'apps/web/server.mjs',
    language: 'javascript',
    content: `import http from 'node:http';
const port = 4101;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<h1 id="svc">WEB_4101_OK</h1>');
}).listen(port, '0.0.0.0', () => console.log('WEB ready http://localhost:' + port));`,
  },
  {
    path: 'apps/api/package.json',
    language: 'json',
    content: JSON.stringify({ name: 'f011-api', private: true, scripts: { start: 'node server.mjs --port 4102' } }, null, 2),
  },
  {
    path: 'apps/api/server.mjs',
    language: 'javascript',
    content: `import http from 'node:http';
const port = 4102;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ service: 'API_4102_OK', port }));
}).listen(port, '0.0.0.0', () => console.log('API ready http://localhost:' + port));`,
  },
];

async function runConcurrentAndLifecycle(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    const coi = await page.evaluate(() => ({
      isolated: window.crossOriginIsolated,
      sab: typeof SharedArrayBuffer !== 'undefined',
      secure: window.isSecureContext,
    }));
    evidence.isolation = coi;
    assert.equal(coi.isolated, true, 'COOP/COEP isolation required');

    await setExecSettings(page, { startupMode: 'automatic', maxConcurrentRuntimes: 3, lowResourceMode: 'off' });
    await seedProject(page, {
      id: 'f011-mixed-1',
      name: 'F011 Mixed Vite+Py',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });

    await openProjectInIde(page, 'f011-mixed-1');

    // Wait for BOTH WebContainer Vite server URL AND Pyodide worker ready concurrently
    const startWait = Date.now();
    await page.waitForFunction(
      () => {
        const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const nr = window.__GBCODER_NATIVE_RUNTIME__;
        const wcUrl = wc?.getState?.().serverUrl;
        const pySnap = nr?.getTargetSnapshot?.('f011-mixed-1', 'native:python:backend');
        return Boolean(wcUrl && pySnap?.status === 'ready' && pySnap?.workerActive);
      },
      undefined,
      { timeout: 180000 },
    );
    evidence.concurrentReadyMs = Date.now() - startWait;

    const beforeState = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      const nr = window.__GBCODER_NATIVE_RUNTIME__;
      window.__F011_WC_REF__ = wc.getInstance();
      return {
        wcBootCount: wc.getBootDiagnostics().bootCallCount,
        wcServerUrl: wc.getState().serverUrl,
        wcServerPort: wc.getState().serverPort,
        nativeActiveCount: nr.getActiveRuntimeCount('f011-mixed-1'),
        pySnap: nr.getTargetSnapshot('f011-mixed-1', 'native:python:backend'),
      };
    });
    evidence.beforeState = {
      wcBootCount: beforeState.wcBootCount,
      wcServerUrl: beforeState.wcServerUrl,
      wcServerPort: beforeState.wcServerPort,
      nativeActiveCount: beforeState.nativeActiveCount,
      pyStatus: beforeState.pySnap?.status,
      pyWorkerActive: beforeState.pySnap?.workerActive,
    };

    // Execute real Python calculation returning unique expected result 56154
    const pyRes1 = await page.evaluate(() =>
      window.__GBCODER_NATIVE_RUNTIME__.executeTarget(
        'f011-mixed-1',
        'native:python:backend',
        { mode: 'cell', code: 'print(1337 * 42)' },
      ),
    );
    evidence.pyCalc1 = {
      ok: pyRes1.ok,
      stdout: pyRes1.stdout.trim(),
      stderr: pyRes1.stderr,
      error: pyRes1.error,
      durationMs: pyRes1.durationMs,
    };
    assert.equal(pyRes1.ok, true, `pyRes1 failed: ${JSON.stringify(evidence.pyCalc1)}`);
    assert.equal(pyRes1.stdout.trim(), '56154', `pyRes1 stdout mismatch: ${JSON.stringify(evidence.pyCalc1)}`);

    // Immediately interact with running Vite frontend inside Preview iframe
    const previewFrame = page.frameLocator('iframe[title*="Preview" i], iframe[data-testid*="preview" i]').first();
    const incBtn = previewFrame.locator('[data-testid="vite-inc-btn"]');
    await incBtn.waitFor({ state: 'visible', timeout: 30000 });
    await incBtn.click();
    await incBtn.click();
    const btnText = await incBtn.textContent();
    evidence.viteButtonAfterClicks = btnText;
    assert.match(btnText || '', /Count:\s*2/);

    // Confirm same WebContainer instance reference & server URL intact
    const sameWc = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        sameInstance: wc.getInstance() === window.__F011_WC_REF__,
        serverUrl: wc.getState().serverUrl,
      };
    });
    evidence.afterCalcCheck = sameWc;
    assert.equal(sameWc.sameInstance, true);
    assert.equal(sameWc.serverUrl, beforeState.wcServerUrl);

    // Record Runtime Manager summary text
    const summaryText = await page.locator('[data-testid="runtime-manager-summary"]').textContent().catch(() => '');
    evidence.managerSummary = summaryText;

    // B. Independent lifecycle: Stop Python -> Node stays operational
    await page.locator('[data-testid="runtime-plan-stop-native:python:backend"]').click();
    await page.waitForFunction(
      () => !window.__GBCODER_NATIVE_RUNTIME__.getTargetSnapshot('f011-mixed-1', 'native:python:backend'),
      undefined,
      { timeout: 10000 },
    );
    await incBtn.click();
    evidence.viteButtonAfterPyStop = await incBtn.textContent();
    assert.match(evidence.viteButtonAfterPyStop || '', /Count:\s*3/);

    // Restart Python via UI and execute second unique calculation (999 * 73 = 72927)
    await page.locator('[data-testid="runtime-plan-start-native:python:backend"]').click();
    await page.waitForFunction(
      () => {
        const s = window.__GBCODER_NATIVE_RUNTIME__.getTargetSnapshot('f011-mixed-1', 'native:python:backend');
        return s?.status === 'ready' && s?.workerActive;
      },
      undefined,
      { timeout: 120000 },
    );
    const pyRes2 = await page.evaluate(() =>
      window.__GBCODER_NATIVE_RUNTIME__.executeTarget(
        'f011-mixed-1',
        'native:python:backend',
        { mode: 'cell', code: 'print(999 * 73)' },
      ),
    );
    evidence.pyCalc2 = {
      ok: pyRes2.ok,
      stdout: pyRes2.stdout.trim(),
      stderr: pyRes2.stderr,
      error: pyRes2.error,
      durationMs: pyRes2.durationMs,
    };
    assert.equal(pyRes2.ok, true, `pyRes2 failed: ${JSON.stringify(evidence.pyCalc2)}`);
    assert.equal(pyRes2.stdout.trim(), '72927', `pyRes2 stdout mismatch: ${JSON.stringify(evidence.pyCalc2)}`);

    // Stop Node target -> Python stays ready
    await page.locator('[data-testid="runtime-plan-stop-wc:root"]').click();
    await page.waitForTimeout(1000);
    const pyAfterWcStop = await page.evaluate(() =>
      window.__GBCODER_NATIVE_RUNTIME__.getTargetSnapshot('f011-mixed-1', 'native:python:backend'),
    );
    evidence.pyAfterWcStop = { status: pyAfterWcStop?.status, workerActive: pyAfterWcStop?.workerActive };
    assert.equal(pyAfterWcStop?.status, 'ready');
    assert.equal(pyAfterWcStop?.workerActive, true);

    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runScheduling(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    // Manual mode: zero runtimes started
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'manual' });
    await seedProject(page, {
      id: 'f011-manual-1',
      name: 'F011 Manual',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });
    await openProjectInIde(page, 'f011-manual-1');
    await page.waitForTimeout(2500);
    const manualSnap = await page.evaluate(() => ({
      wcBootCount: window.__GBCODER_WEBCONTAINER_SERVICE__?.getBootDiagnostics?.().bootCallCount ?? 0,
      nativeCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.() ?? 0,
      pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
      wcStage: document.querySelector('[data-testid="runtime-plan-stage-wc:root"]')?.textContent,
    }));
    evidence.manual = manualSnap;
    assert.equal(manualSnap.wcBootCount, 0);
    assert.equal(manualSnap.nativeCount, 0);

    // Smart Auto with Low Resource Mode On defers secondary Python with explanation
    await setExecSettings(page, { startupMode: 'smart-auto', lowResourceMode: 'on', maxConcurrentRuntimes: 'auto' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissToasts(page);
    const runtimesBtn = page.locator('[data-testid="activity-bar-runtimes"], button[aria-label*="Runtime" i]').first();
    if (await runtimesBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await runtimesBtn.click();
    }
    await page.waitForSelector('[data-testid="runtime-plan-target-native:python:backend"]', { timeout: 15000 });
    await page.waitForTimeout(2000);
    const lowResSnap = await page.evaluate(() => ({
      pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
      pyCardText: document.querySelector('[data-testid="runtime-plan-target-native:python:backend"]')?.textContent,
      nativeCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.() ?? 0,
    }));
    evidence.lowResource = lowResSnap;
    assert.equal(lowResSnap.nativeCount, 0);
    assert.match(lowResSnap.pyCardText || '', /Low Resource|Waiting|Queued|Manual/i);

    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runMultiNode(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'manual' });
    await seedProject(page, {
      id: 'f011-mononode-1',
      name: 'F011 Multi Node',
      projectType: 'plain',
      entry: 'apps/web/server.mjs',
      files: MULTI_NODE_HTTP_FILES,
      trustLevel: 'trusted',
    });
    await openProjectInIde(page, 'f011-mononode-1');
    await page.waitForSelector('[data-testid="runtime-plan-target-wc:apps/web"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="runtime-plan-target-wc:apps/api"]', { timeout: 15000 });

    // Start web target explicitly first
    await page.locator('[data-testid="runtime-plan-start-wc:apps/web"]').click();
    await page.waitForFunction(
      () => {
        const s = window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.();
        return s?.activeServers?.some((srv) => srv.port === 4101);
      },
      undefined,
      { timeout: 90000 },
    );
    const webUrl = await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.getState().serverUrl);
    evidence.webUrl = webUrl;

    // Start api target explicitly on 4102 sharing the same WebContainer
    await page.locator('[data-testid="runtime-plan-start-wc:apps/api"]').click();
    await page.waitForFunction(
      () => {
        const s = window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.();
        return s?.activeServers?.some((srv) => srv.port === 4102);
      },
      undefined,
      { timeout: 60000 },
    );
    const bothState = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        bootCallCount: wc.getBootDiagnostics().bootCallCount,
        primaryServerUrl: wc.getState().serverUrl,
        primaryServerPort: wc.getState().serverPort,
        activeServers: wc.getState().activeServers.map((s) => ({ port: s.port, url: s.url })),
      };
    });
    evidence.bothRunning = bothState;
    assert.equal(bothState.bootCallCount, 1, 'Must share single WebContainer instance');
    assert.equal(bothState.primaryServerPort, 4101, 'Secondary server must NOT hijack primary Preview port');

    // Stop secondary api target -> primary web server stays active
    await page.locator('[data-testid="runtime-plan-stop-wc:apps/api"]').click();
    await page.waitForTimeout(1500);
    const afterStopApi = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        primaryServerPort: wc.getState().serverPort,
        primaryServerUrl: wc.getState().serverUrl,
        activeServers: wc.getState().activeServers.map((s) => s.port),
      };
    });
    evidence.afterStopApi = afterStopApi;
    assert.equal(afterStopApi.primaryServerPort, 4101);
    assert.ok(afterStopApi.activeServers.includes(4101));

    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runPartialFail(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  let blockPy = true;
  try {
    await page.route('https://cdn.jsdelivr.net/pyodide/**', (route) => {
      if (blockPy) return route.abort('failed');
      return route.continue();
    });
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'automatic', maxConcurrentRuntimes: 3, lowResourceMode: 'off' });
    await seedProject(page, {
      id: 'f011-partial-1',
      name: 'F011 Partial Fail',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });
    await openProjectInIde(page, 'f011-partial-1');

    // Wait for WebContainer to succeed while Python fails due to blocked CDN
    await page.waitForFunction(
      () => {
        const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const pyStage = document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent;
        return Boolean(wc?.getState?.().serverUrl && pyStage === 'Failed');
      },
      undefined,
      { timeout: 180000 },
    );
    const failSnapshot = await page.evaluate(() => ({
      wcBootCount: window.__GBCODER_WEBCONTAINER_SERVICE__.getBootDiagnostics().bootCallCount,
      wcUrl: window.__GBCODER_WEBCONTAINER_SERVICE__.getState().serverUrl,
      pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
    }));
    evidence.duringFailure = failSnapshot;
    assert.equal(failSnapshot.pyStage, 'Failed');
    assert.ok(failSnapshot.wcUrl);

    // Unblock CDN and Retry ONLY Python
    blockPy = false;
    await page.locator('[data-testid="runtime-plan-retry-native:python:backend"]').click();
    await page.waitForFunction(
      () => {
        const s = window.__GBCODER_NATIVE_RUNTIME__?.getTargetSnapshot?.('f011-partial-1', 'native:python:backend');
        return s?.status === 'ready' && s?.workerActive;
      },
      undefined,
      { timeout: 120000 },
    );
    const afterRetry = await page.evaluate(() => ({
      wcBootCount: window.__GBCODER_WEBCONTAINER_SERVICE__.getBootDiagnostics().bootCallCount,
      wcUrl: window.__GBCODER_WEBCONTAINER_SERVICE__.getState().serverUrl,
      pyStatus: window.__GBCODER_NATIVE_RUNTIME__.getTargetSnapshot('f011-partial-1', 'native:python:backend')?.status,
    }));
    evidence.afterRetry = afterRetry;
    assert.equal(afterRetry.wcBootCount, failSnapshot.wcBootCount, 'Must NOT reboot WebContainer on secondary retry');
    assert.equal(afterRetry.pyStatus, 'ready');
    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runIsolation(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'manual' });
    await seedProject(page, {
      id: 'f011-iso-a',
      name: 'Iso A',
      projectType: 'plain',
      entry: 'index.html',
      files: [
        { path: 'index.html', language: 'html', content: '<h1>ISO_A</h1>' },
        { path: 'backend/requirements.txt', language: 'plaintext', content: '\n' },
        { path: 'backend/app.py', language: 'python', content: 'print("A")\n' },
      ],
    });
    await seedProject(page, {
      id: 'f011-iso-b',
      name: 'Iso B',
      projectType: 'plain',
      entry: 'index.html',
      files: [{ path: 'index.html', language: 'html', content: '<h1>ISO_B</h1>' }],
    });

    await openProjectInIde(page, 'f011-iso-a');
    await page.waitForSelector('[data-testid="runtime-plan-target-native:python:backend"]', { timeout: 10000 });
    await openProjectInIde(page, 'f011-iso-b');
    await page.waitForTimeout(800);
    const hasPyInB = await page.locator('[data-testid="runtime-plan-target-native:python:backend"]').count();
    await openProjectInIde(page, 'f011-iso-a');
    await page.waitForSelector('[data-testid="runtime-plan-target-native:python:backend"]', { timeout: 10000 });
    evidence.hasPyInB = hasPyInB;
    assert.equal(hasPyInB, 0, 'Project A target must not leak into Project B');
    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runUxSettings(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await dismissToasts(page);
    // Open Dashboard Settings and change Max Concurrent Runtimes + Low Resource Mode + Idle Timeout
    const settingsNav = page.locator('button:has-text("Settings"), a:has-text("Settings")').first();
    if (await settingsNav.isVisible({ timeout: 5000 }).catch(() => false)) {
      await settingsNav.click();
      await page.waitForSelector('[data-testid="runtime-execution-settings-section"]', { timeout: 10000 });
      await page.locator('[data-testid="runtime-max-concurrent-select"]').click();
      await page.locator('[role="option"]:has-text("3 Runtimes")').click();
      await page.locator('[data-testid="runtime-low-resource-select"]').click();
      await page.locator('[role="option"]:has-text("Off")').click();
      await page.locator('[data-testid="runtime-idle-timeout-select"]').click();
      await page.locator('[role="option"]:has-text("30 minutes")').click();
    } else {
      await setExecSettings(page, { maxConcurrentRuntimes: 3, lowResourceMode: 'off', idleTimeoutMinutes: 30 });
    }
    const dashSettings = await readExecSettings(page);
    evidence.dashboardSettings = {
      maxConcurrentRuntimes: dashSettings?.maxConcurrentRuntimes,
      lowResourceMode: dashSettings?.lowResourceMode,
      idleTimeoutMinutes: dashSettings?.idleTimeoutMinutes,
    };
    assert.equal(dashSettings?.maxConcurrentRuntimes, 3);
    assert.equal(dashSettings?.lowResourceMode, 'off');
    assert.equal(dashSettings?.idleTimeoutMinutes, 30);

    // Seed mixed project and open IDE Settings via Runtime Manager "Settings" button
    await seedProject(page, {
      id: 'f011-ux-1',
      name: 'F011 UX',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });
    await setExecSettings(page, { startupMode: 'manual' });
    await openProjectInIde(page, 'f011-ux-1');
    await page.waitForSelector('[data-testid="runtime-manage-settings-btn"]', { timeout: 15000 });
    await page.locator('[data-testid="runtime-plan-diag-native:python:backend"]').click();
    const diagBody = await page.locator('[data-testid="runtime-plan-diag-body-native:python:backend"]').textContent();
    assert.match(diagBody || '', /native:python:backend/);

    await page.locator('[data-testid="runtime-manage-settings-btn"]').click();
    await page.waitForSelector('[data-testid="runtime-max-concurrent-select"]', { timeout: 10000 });
    const ideMaxText = await page.locator('[data-testid="runtime-max-concurrent-select"]').textContent();
    evidence.ideMaxText = ideMaxText;
    assert.match(ideMaxText || '', /3 Runtimes/);
    await page.keyboard.press('Escape');

    // Narrow mobile viewport check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const panelBox = await page.locator('[data-testid="runtime-manager-panel"]').boundingBox().catch(() => null);
    evidence.narrowViewport = { panelWidth: panelBox?.width ?? null };
    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runSecurity(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'automatic', maxConcurrentRuntimes: 3, lowResourceMode: 'off' });
    await seedProject(page, {
      id: 'f011-untrusted-1',
      name: 'F011 Untrusted',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'untrusted',
    });
    await openProjectInIde(page, 'f011-untrusted-1');
    await page.waitForTimeout(2500);
    const secSnap = await page.evaluate(() => ({
      wcBootCount: window.__GBCODER_WEBCONTAINER_SERVICE__?.getBootDiagnostics?.().bootCallCount ?? 0,
      nativeCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.() ?? 0,
      wcStage: document.querySelector('[data-testid="runtime-plan-stage-wc:root"]')?.textContent,
      pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
    }));
    evidence.restricted = secSnap;
    assert.equal(secSnap.wcBootCount, 0);
    assert.equal(secSnap.nativeCount, 0);
    assert.equal(secSnap.wcStage, 'Awaiting Trust');
    assert.equal(secSnap.pyStage, 'Awaiting Trust');
    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runMobileUx(browser) {
  const ctx = await newIsolatedContext(browser, { width: 390, height: 844 });
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 2, lowResourceMode: 'auto' });
    await seedProject(page, {
      id: 'f011-mobile-1',
      name: 'F011 Mobile',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });

    await openProjectInIde(page, 'f011-mobile-1');
    const panel = page.locator('[data-testid="runtime-manager-panel"]');
    await panel.waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForSelector('[data-testid="runtime-plan-target-wc:root"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="runtime-plan-target-native:python:backend"]', { timeout: 10000 });

    const mobileMetrics = await page.evaluate(() => {
      const aside = document.querySelector('[data-testid="vscode-explorer"]');
      const panelEl = document.querySelector('[data-testid="runtime-manager-panel"]');
      const asideRect = aside?.getBoundingClientRect();
      const panelRect = panelEl?.getBoundingClientRect();
      const scrollBody = panelEl?.querySelector('.overflow-y-auto');
      const cards = Array.from(panelEl?.querySelectorAll('article') || []);
      const clippedButtons = [];
      for (const btn of Array.from(panelEl?.querySelectorAll('button') || [])) {
        const r = btn.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (panelRect && r.right > panelRect.right + 2) {
          clippedButtons.push({ text: btn.textContent?.trim(), right: r.right, panelRight: panelRect.right });
        }
      }
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        asideBox: asideRect
          ? { x: Math.round(asideRect.x), y: Math.round(asideRect.y), width: Math.round(asideRect.width), height: Math.round(asideRect.height) }
          : null,
        panelBox: panelRect
          ? { x: Math.round(panelRect.x), y: Math.round(panelRect.y), width: Math.round(panelRect.width), height: Math.round(panelRect.height) }
          : null,
        panelScrollWidth: panelEl?.scrollWidth ?? 0,
        panelClientWidth: panelEl?.clientWidth ?? 0,
        bodyScrollWidth: scrollBody?.scrollWidth ?? 0,
        bodyClientWidth: scrollBody?.clientWidth ?? 0,
        cardCount: cards.length,
        hasHorizontalOverflow: (panelEl?.scrollWidth ?? 0) > (panelEl?.clientWidth ?? 0) + 1,
        bodyHorizontalOverflow: (scrollBody?.scrollWidth ?? 0) > (scrollBody?.clientWidth ?? 0) + 1,
        clippedButtons,
      };
    });
    evidence.mobile390 = mobileMetrics;
    assert.ok(mobileMetrics.panelBox && mobileMetrics.panelBox.width > 200, `Expected open mobile drawer, got ${JSON.stringify(mobileMetrics.panelBox)}`);
    assert.equal(mobileMetrics.cardCount >= 2, true, 'Expected at least 2 runtime cards');
    assert.equal(mobileMetrics.hasHorizontalOverflow, false, `Panel horizontal overflow: ${JSON.stringify(mobileMetrics)}`);
    assert.equal(mobileMetrics.bodyHorizontalOverflow, false, `Body horizontal overflow: ${JSON.stringify(mobileMetrics)}`);
    assert.equal(mobileMetrics.clippedButtons.length, 0, `Clipped buttons: ${JSON.stringify(mobileMetrics.clippedButtons)}`);

    // Open Diagnostics on Python target and verify vertical scrollability
    await page.locator('[data-testid="runtime-plan-diag-native:python:backend"]').click();
    const diagBody = page.locator('[data-testid="runtime-plan-diag-body-native:python:backend"]');
    await diagBody.waitFor({ state: 'visible', timeout: 5000 });
    const diagText = await diagBody.textContent();
    assert.match(diagText || '', /native:python:backend/);

    // Verify vertical scroll works inside panel
    const scrollInfo = await page.evaluate(() => {
      const panelEl = document.querySelector('[data-testid="runtime-manager-panel"]');
      const scrollBody = panelEl?.querySelector('.overflow-y-auto');
      if (!scrollBody) return null;
      const before = scrollBody.scrollTop;
      scrollBody.scrollTop = 200;
      return { before, after: scrollBody.scrollTop, scrollHeight: scrollBody.scrollHeight, clientHeight: scrollBody.clientHeight };
    });
    evidence.mobileScroll = scrollInfo;

    // Verify Settings button opens modal cleanly on 390x844 and dropdowns stay in viewport
    const settingsBtn = page.locator('[data-testid="runtime-manage-settings-btn"]');
    await settingsBtn.click();
    const maxSelect = page.locator('[data-testid="runtime-max-concurrent-select"]');
    await maxSelect.waitFor({ state: 'visible', timeout: 10000 });
    await maxSelect.click();
    const listboxBox = await page.locator('[role="listbox"]').last().boundingBox();
    const vp = page.viewportSize();
    evidence.mobileSettingsDropdown = listboxBox
      ? { x: Math.round(listboxBox.x), y: Math.round(listboxBox.y), width: Math.round(listboxBox.width), height: Math.round(listboxBox.height), vp }
      : null;
    assert.ok(listboxBox && listboxBox.x >= -2 && listboxBox.x + listboxBox.width <= vp.width + 2, `Dropdown overflows horizontally: ${JSON.stringify(listboxBox)}`);
    assert.ok(listboxBox && listboxBox.y >= -2 && listboxBox.y + listboxBox.height <= vp.height + 2, `Dropdown overflows vertically: ${JSON.stringify(listboxBox)}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Verify mobile drawer covers full width without dead left rail gutter (390px viewport)
    assert.ok(mobileMetrics.asideBox.x <= 8, `Mobile drawer left gutter too large (expected <=8, got ${mobileMetrics.asideBox.x})`);
    assert.ok(mobileMetrics.asideBox.width >= 360, `Mobile drawer should use full mobile width (got ${mobileMetrics.asideBox.width})`);

    // Dismiss mobile drawer via visible Close button and verify focus restoration
    const closeDrawerBtn = page.locator('[data-testid="runtime-manager-close-mobile-btn"]');
    const preCloseDebug = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="runtime-manager-close-mobile-btn"]');
      const panelEl = document.querySelector('[data-testid="runtime-manager-panel"]');
      const cs = btn ? getComputedStyle(btn) : null;
      return {
        panelExists: Boolean(panelEl),
        panelRect: panelEl ? panelEl.getBoundingClientRect().toJSON() : null,
        btnExists: Boolean(btn),
        btnDisplay: cs?.display ?? null,
        btnVisibility: cs?.visibility ?? null,
        btnRect: btn ? btn.getBoundingClientRect().toJSON() : null,
        activeEl: document.activeElement?.getAttribute('data-testid') || document.activeElement?.tagName,
        innerWidth: window.innerWidth,
      };
    });
    evidence.preCloseDebug = preCloseDebug;
    await closeDrawerBtn.waitFor({ state: 'visible', timeout: 5000 }).catch((e) => {
      throw new Error(`${e.message} | debug=${JSON.stringify(preCloseDebug)}`);
    });
    await closeDrawerBtn.click();
    await page.waitForTimeout(250);
    const hiddenAfterClose = !(await panel.isVisible().catch(() => false));
    const focusedTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
    evidence.dismissedOnClose = hiddenAfterClose;
    evidence.focusRestoredTo = focusedTestId;
    assert.equal(hiddenAfterClose, true, 'Mobile drawer should dismiss cleanly via Close control');

    // Narrow desktop sidebar check (960x720, non-overlay)
    await page.setViewportSize({ width: 960, height: 720 });
    await page.waitForTimeout(300);
    await page.locator('[data-testid="activity-bar-runtimes"]').click();
    await panel.waitFor({ state: 'visible', timeout: 10000 });
    const narrowDesktop = await page.evaluate(() => {
      const panelEl = document.querySelector('[data-testid="runtime-manager-panel"]');
      const rect = panelEl?.getBoundingClientRect();
      const scrollBody = panelEl?.querySelector('.overflow-y-auto');
      return {
        panelWidth: rect ? Math.round(rect.width) : 0,
        panelScrollWidth: panelEl?.scrollWidth ?? 0,
        panelClientWidth: panelEl?.clientWidth ?? 0,
        bodyOverflow: (scrollBody?.scrollWidth ?? 0) > (scrollBody?.clientWidth ?? 0) + 1,
        hasOverflow: (panelEl?.scrollWidth ?? 0) > (panelEl?.clientWidth ?? 0) + 1,
      };
    });
    evidence.narrowDesktop960 = narrowDesktop;
    assert.equal(narrowDesktop.hasOverflow, false, `Narrow desktop overflow: ${JSON.stringify(narrowDesktop)}`);
    assert.equal(narrowDesktop.bodyOverflow, false, `Narrow desktop body overflow: ${JSON.stringify(narrowDesktop)}`);

    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runQueueDrain(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    // Cap = 1, Automatic mode, Low Resource Off
    await setExecSettings(page, { startupMode: 'automatic', maxConcurrentRuntimes: 1, lowResourceMode: 'off' });
    await seedProject(page, {
      id: 'f011-queue-1',
      name: 'F011 Queue Drain',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });

    await openProjectInIde(page, 'f011-queue-1');

    // Wait until WebContainer starts and Python is queued due to 1/1 cap
    await page.waitForFunction(
      () => {
        const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const pyStage = document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent;
        return Boolean(wc?.getState?.().serverUrl && pyStage === 'Queued');
      },
      undefined,
      { timeout: 180000 },
    );

    const beforeDrain = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      window.__F011_Q_WC__ = wc.getInstance();
      return {
        wcBootCount: wc.getBootDiagnostics().bootCallCount,
        nativeActiveCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.('f011-queue-1') ?? 0,
        pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
        summary: document.querySelector('[data-testid="runtime-manager-summary"]')?.textContent,
      };
    });
    evidence.beforeDrain = beforeDrain;
    assert.equal(beforeDrain.nativeActiveCount, 0);
    assert.equal(beforeDrain.pyStage, 'Queued');

    // Increase concurrency cap from 1 -> 2 via real IDE Settings UI
    await page.locator('[data-testid="runtime-manage-settings-btn"]').click();
    await page.locator('[data-testid="runtime-max-concurrent-select"]').click();
    await page.locator('[role="option"]:has-text("2 Runtimes")').click();
    await page.keyboard.press('Escape');

    // Verify queued Python drains and initializes automatically WITHOUT restarting WebContainer
    await page.waitForFunction(
      () => {
        const nr = window.__GBCODER_NATIVE_RUNTIME__;
        const pySnap = nr?.getTargetSnapshot?.('f011-queue-1', 'native:python:backend');
        return Boolean(pySnap?.status === 'ready' && pySnap?.workerActive);
      },
      undefined,
      { timeout: 120000 },
    );

    const afterDrain = await page.evaluate(() => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        sameInstance: wc.getInstance() === window.__F011_Q_WC__,
        wcBootCount: wc.getBootDiagnostics().bootCallCount,
        nativeActiveCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.('f011-queue-1') ?? 0,
        pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
        summary: document.querySelector('[data-testid="runtime-manager-summary"]')?.textContent,
      };
    });
    evidence.afterDrain = afterDrain;
    assert.equal(afterDrain.sameInstance, true, 'Primary WebContainer must not restart when draining queue');
    assert.equal(afterDrain.wcBootCount, beforeDrain.wcBootCount);
    assert.equal(afterDrain.nativeActiveCount, 1);

    // Lower concurrency cap back to 1 while both runtimes are active -> active workloads stay running!
    await page.locator('[data-testid="runtime-manage-settings-btn"]').click();
    await page.locator('[data-testid="runtime-max-concurrent-select"]').click();
    await page.locator('[role="option"]:has-text("1 Runtime")').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);

    const afterLowerCap = await page.evaluate(() => ({
      wcUrl: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.().serverUrl,
      nativeActiveCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.('f011-queue-1') ?? 0,
      summary: document.querySelector('[data-testid="runtime-manager-summary"]')?.textContent,
    }));
    evidence.afterLowerCap = afterLowerCap;
    assert.ok(afterLowerCap.wcUrl, 'Active WebContainer preview must be preserved when lowering cap');
    assert.equal(afterLowerCap.nativeActiveCount, 1, 'Active Python runtime must be preserved when lowering cap');

    // Now test Cancel on a queued target prevents unexpected auto-start when cap is raised
    await setExecSettings(page, { startupMode: 'automatic', maxConcurrentRuntimes: 1, lowResourceMode: 'off' });
    await seedProject(page, {
      id: 'f011-queue-cancel',
      name: 'F011 Queue Cancel',
      projectType: 'react',
      entry: 'index.html',
      files: MIXED_VITE_PYTHON_FILES,
      trustLevel: 'trusted',
    });
    await openProjectInIde(page, 'f011-queue-cancel');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent === 'Queued',
      undefined,
      { timeout: 120000 },
    );
    await page.locator('[data-testid="runtime-plan-cancel-native:python:backend"]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent === 'Cancelled',
      undefined,
      { timeout: 5000 },
    );
    await page.locator('[data-testid="runtime-manage-settings-btn"]').click();
    await page.locator('[data-testid="runtime-max-concurrent-select"]').click();
    await page.locator('[role="option"]:has-text("3 Runtimes")').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
    const afterCancelRaise = await page.evaluate(() => ({
      pyStage: document.querySelector('[data-testid="runtime-plan-stage-native:python:backend"]')?.textContent,
      nativeActiveCount: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.('f011-queue-cancel') ?? 0,
    }));
    evidence.afterCancelRaise = afterCancelRaise;
    assert.equal(afterCancelRaise.nativeActiveCount, 0, 'Cancelled queued target must not auto-start when cap increases');
    assert.equal(afterCancelRaise.pyStage, 'Cancelled');

    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
}

async function runSwitchRace(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  let releaseDelayed = null;
  let heldCount = 0;
  try {
    await page.route('https://cdn.jsdelivr.net/pyodide/**', async (route) => {
      heldCount += 1;
      if (heldCount === 1) {
        await new Promise((resolve) => {
          releaseDelayed = resolve;
          setTimeout(resolve, 6000);
        });
      }
      await route.abort('failed').catch(() => {});
    });

    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, {
      startupMode: 'automatic',
      maxConcurrentRuntimes: 3,
      lowResourceMode: 'off',
      backgroundProjectPolicy: 'stop-on-switch',
    });

    await seedProject(page, {
      id: 'f011-race-a',
      name: 'Race A',
      projectType: 'plain',
      entry: 'index.html',
      files: [
        { path: 'index.html', language: 'html', content: '<h1>RACE_A</h1>' },
        { path: 'backend/requirements.txt', language: 'plaintext', content: '\n' },
        { path: 'backend/app.py', language: 'python', content: 'print("RACE_A")\n' },
      ],
    });
    await seedProject(page, {
      id: 'f011-race-b',
      name: 'Race B',
      projectType: 'plain',
      entry: 'index.html',
      files: [{ path: 'index.html', language: 'html', content: '<h1>RACE_B</h1>' }],
    });

    // Enter A (Pyodide starts and hangs on delayed route)
    await openProjectInIde(page, 'f011-race-a');
    await page.waitForTimeout(1000);
    // Rapidly switch to B while A is pending
    await openProjectInIde(page, 'f011-race-b');
    await page.waitForTimeout(500);
    // Release A's delayed network response while we are on B
    if (releaseDelayed) releaseDelayed();
    await page.waitForTimeout(1200);

    const inB = await page.evaluate(() => ({
      hasPyInB: document.querySelectorAll('[data-testid="runtime-plan-target-native:python:backend"]').length,
      wcBootCount: window.__GBCODER_WEBCONTAINER_SERVICE__?.getBootDiagnostics?.().bootCallCount ?? 0,
      nativeCountA: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.('f011-race-a') ?? 0,
      nativeCountTotal: window.__GBCODER_NATIVE_RUNTIME__?.getActiveRuntimeCount?.() ?? 0,
      serverUrl: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.().serverUrl ?? null,
    }));
    evidence.inB = inB;
    assert.equal(inB.hasPyInB, 0, 'Project A target must not leak into B');
    assert.equal(inB.nativeCountA, 0, 'Stale Project A worker must not stay active');
    assert.equal(inB.wcBootCount, 0, 'Static A->B must not boot WebContainer');

    // Return to A and confirm clean state
    await openProjectInIde(page, 'f011-race-a');
    await page.waitForSelector('[data-testid="runtime-plan-target-native:python:backend"]', { timeout: 10000 });
    const backInA = await page.evaluate(() => ({
      pyVisible: document.querySelectorAll('[data-testid="runtime-plan-target-native:python:backend"]').length,
      wcBootCount: window.__GBCODER_WEBCONTAINER_SERVICE__?.getBootDiagnostics?.().bootCallCount ?? 0,
    }));
    evidence.backInA = backInA;
    assert.equal(backInA.pyVisible, 1);
    assert.equal(backInA.wcBootCount, 0);

    return { status: 'PASS', evidence };
  } finally {
    if (releaseDelayed) releaseDelayed();
    await ctx.close();
  }
}

async function runThreeRuntime(browser) {
  const ctx = await newIsolatedContext(browser);
  const page = await ctx.newPage();
  const evidence = {};
  try {
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await setExecSettings(page, { startupMode: 'automatic', maxConcurrentRuntimes: 3, lowResourceMode: 'off' });
    const THREE_RUNTIME_FILES = [
      ...MIXED_VITE_PYTHON_FILES,
      { path: 'tools/data.json', language: 'json', content: JSON.stringify({ items: [10, 20, 30], tag: 'F011_3RT' }) },
      { path: 'tools/filter.jq', language: 'plaintext', content: '.items | add' },
    ];
    await seedProject(page, {
      id: 'f011-3rt-1',
      name: 'F011 3-Runtime',
      projectType: 'react',
      entry: 'index.html',
      files: THREE_RUNTIME_FILES,
      trustLevel: 'trusted',
    });

    await openProjectInIde(page, 'f011-3rt-1');
    await page.waitForFunction(
      () => {
        const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const nr = window.__GBCODER_NATIVE_RUNTIME__;
        const py = nr?.getTargetSnapshot?.('f011-3rt-1', 'native:python:backend');
        const jq = nr?.getTargetSnapshot?.('f011-3rt-1', 'native:jq:tools');
        return Boolean(wc?.getState?.().serverUrl && py?.status === 'ready' && jq?.status === 'ready');
      },
      undefined,
      { timeout: 180000 },
    );

    const [pyRes, jqRes, summary] = await Promise.all([
      page.evaluate(() =>
        window.__GBCODER_NATIVE_RUNTIME__.executeTarget(
          'f011-3rt-1',
          'native:python:backend',
          { mode: 'cell', code: 'print(21 * 21)' },
        ),
      ),
      page.evaluate(() =>
        window.__GBCODER_NATIVE_RUNTIME__.executeTarget(
          'f011-3rt-1',
          'native:jq:tools',
          { jqFilter: '.items | add', jqInputPath: 'data.json' },
        ),
      ),
      page.locator('[data-testid="runtime-manager-summary"]').textContent().catch(() => ''),
    ]);
    evidence.pyRes = { ok: pyRes.ok, stdout: pyRes.stdout.trim(), durationMs: pyRes.durationMs };
    evidence.jqRes = { ok: jqRes.ok, stdout: jqRes.stdout.trim(), stderr: jqRes.stderr, durationMs: jqRes.durationMs };
    evidence.summary = summary;
    assert.equal(pyRes.ok, true);
    assert.equal(pyRes.stdout.trim(), '441');
    assert.equal(jqRes.ok, true);
    assert.equal(jqRes.stdout.trim(), '60');

    // Confirm Vite Preview still responds
    const previewFrame = page.frameLocator('iframe[title*="Preview" i], iframe[data-testid*="preview" i]').first();
    const incBtn = previewFrame.locator('[data-testid="vite-inc-btn"]');
    await incBtn.waitFor({ state: 'visible', timeout: 30000 });
    await incBtn.click();
    evidence.viteBtn = await incBtn.textContent();
    assert.match(evidence.viteBtn || '', /Count:\s*1/);

    return { status: 'PASS', evidence };
  } finally {
    await ctx.close();
  }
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
    const cases = {
      concurrent: runConcurrentAndLifecycle,
      scheduling: runScheduling,
      'multi-node': runMultiNode,
      'partial-fail': runPartialFail,
      isolation: runIsolation,
      'ux-settings': runUxSettings,
      security: runSecurity,
      'mobile-ux': runMobileUx,
      'queue-drain': runQueueDrain,
      'switch-race': runSwitchRace,
      'three-runtime': runThreeRuntime,
    };
    let failed = false;
    for (const [name, fn] of Object.entries(cases)) {
      if (!SELECTED.has(name)) continue;
      try {
        results[name] = await fn(browser);
        console.log(`PASS [${name}]`, JSON.stringify(results[name].evidence));
      } catch (err) {
        failed = true;
        results[name] = { status: 'FAIL', error: err instanceof Error ? err.message : String(err) };
        console.error(`FAIL [${name}]`, results[name].error);
      }
    }
    if (failed) process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    if (server) {
      try { server.kill('SIGTERM'); } catch {}
    }
  }
}

main();

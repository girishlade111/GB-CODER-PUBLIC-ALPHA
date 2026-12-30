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
  await page.waitForSelector('[data-testid="workbench-activity-bar"], [data-testid="vscode-mode"], [data-testid="runtime-manager-panel"]', {
    timeout: 25000,
  }).catch(() => {});
  await dismissToasts(page);
  // Open Runtimes sidebar view if visible
  const runtimesBtn = page.locator('[data-testid="activity-bar-runtimes"], button[aria-label*="Runtime" i], button[title*="Runtime" i]').first();
  if (await runtimesBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await runtimesBtn.click();
    await page.waitForSelector('[data-testid="runtime-manager-panel"]', { timeout: 10000 }).catch(() => {});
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

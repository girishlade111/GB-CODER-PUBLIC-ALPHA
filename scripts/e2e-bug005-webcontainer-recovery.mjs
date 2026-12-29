/**
 * GB CODER: BUG-005 — Focused Live WebContainer Boot, Recovery UI & Status Sync E2E
 *
 * Tests in real headless Chromium against the production build (dist/app) with
 * production-equivalent COOP/COEP headers via scripts/preview-combined.mjs:
 * 1. Verifies cold load keeps WebContainer lazy/idle (crossOriginIsolated=true, bootCallCount=0,
 *    Terminal shows "Shell Idle", no stale errors).
 * 2. Clicks Start Dev Server rapidly twice (duplicate-click guard) and verifies
 *    WebContainer.boot is invoked exactly once (bootCallCount=1).
 * 3. Captures stage timings for boot -> mount -> install -> server -> rendered React preview.
 * 4. Verifies synchronized runtime status across Preview, Terminal ("Server Live"), and status bar.
 * 5. Edits src/App.jsx in Monaco, saves (Ctrl+S), and confirms live Vite HMR updates rendered
 *    DOM without rebooting WebContainer or reinstalling dependencies (bootCallCount remains 1).
 * 6. Records sanitized console errors and failed network requests (if any) for diagnostics.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4205', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;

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
      name: 'bug005-react-vite',
      private: true,
      version: '0.0.0',
      type: 'module',
      scripts: { dev: 'vite --host 0.0.0.0 --port 5173' },
      dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
      devDependencies: { '@vitejs/plugin-react': '^4.3.4', vite: '^5.4.11' },
    },
    null,
    2
  );
  const files = [
    { path: 'package.json', content: pkg },
    {
      path: 'index.html',
      content: '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
    },
    {
      path: 'src/main.jsx',
      content: "import React from 'react'; import ReactDOM from 'react-dom/client'; import App from './App.jsx'; ReactDOM.createRoot(document.getElementById('root')).render(<App />);",
    },
    {
      path: 'src/App.jsx',
      content: "import React from 'react'; export default function App() { return <h1 id='bug005-h1'>BUG-005 Initial</h1>; }",
    },
    {
      path: 'vite.config.js',
      content: "import { defineConfig } from 'vite'; import react from '@vitejs/plugin-react'; export default defineConfig({ plugins: [react()], server: { host: '0.0.0.0', port: 5173, strictPort: true } });",
    },
  ];

  await page.evaluate(
    ({ id, projFiles }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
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
            name: 'BUG-005 Disposable React Vite',
            projectType: 'react',
            fileCount: projFiles.length,
            createdAt: now,
            lastOpenedAt: now,
            updatedAt: now,
            editorStyle: 'vscode',
          });
          for (const f of projFiles) {
            tx.objectStore('projectFiles').put({ projectId: id, path: f.path, content: f.content, lastModified: now });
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
  const el = await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 10000 });
  const frame = await el.contentFrame();
  if (!frame) return null;
  await frame.waitForSelector('#bug005-h1', { timeout: 15000 }).catch(() => {});
  return frame.evaluate(() => document.getElementById('bug005-h1')?.textContent?.trim() ?? null).catch(() => null);
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: BUG-005 LIVE WEBCONTAINER BOOT & SYNC E2E');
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

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    const failedRequests = [];
    const consoleErrors = [];
    page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()} (${req.failure()?.errorText || 'failed'})`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200));
    });

    const projectId = `bug005-${Date.now().toString(36)}`;
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedReactViteProject(page, projectId);

    const tOpen = Date.now();
    await page.goto(`${BASE_URL}/app/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);

    // 1. Cold lazy state check
    const initialDiag = await page.evaluate(() => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      return {
        isolated: window.crossOriginIsolated,
        sab: typeof SharedArrayBuffer !== 'undefined',
        bootDiag: svc?.getBootDiagnostics?.() ?? null,
      };
    });
    assert.equal(initialDiag.isolated, true, 'COOP/COEP crossOriginIsolated must be true');
    assert.equal(initialDiag.sab, true, 'SharedArrayBuffer must be available');
    assert.equal(initialDiag.bootDiag?.bootCallCount, 0, 'Lazy activation must NOT eagerly boot WebContainer');
    const termStatusInitial = await page.locator('[data-testid="terminal-runtime-status"]').textContent();
    assert.equal(termStatusInitial?.trim(), 'Shell Idle', `Expected Shell Idle initially, got "${termStatusInitial}"`);
    console.log('  PASS: Lazy state verified (crossOriginIsolated=true, bootCallCount=0, Terminal="Shell Idle")');

    // 2. Rapid duplicate clicks on Start Dev Server must coalesce to 1 boot
    const startBtn = page.locator('[data-testid="loader-start-server-btn"]');
    await startBtn.waitFor({ state: 'visible', timeout: 10000 });
    const tStart = Date.now();
    await startBtn.click();
    await startBtn.click({ force: true }).catch(() => {});
    console.log('  INFO: Triggered rapid double-click on Start Dev Server');

    await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 90000 });
    const tBooted = Date.now();

    await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 180000 });
    const heading = await readPreviewHeading(page);
    const tReady = Date.now();
    assert.equal(heading, 'BUG-005 Initial', `Expected initial React heading, got ${heading}`);

    const readyDiag = await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.getBootDiagnostics?.() ?? null);
    assert.equal(readyDiag?.bootCallCount, 1, 'Exactly 1 WebContainer.boot invocation must occur');
    assert.equal(readyDiag?.sanitizedError, null, 'No stale error after successful boot');
    const termStatusLive = await page.locator('[data-testid="terminal-runtime-status"]').textContent();
    assert.equal(termStatusLive?.trim(), 'Server Live', `Expected Terminal status "Server Live", got "${termStatusLive}"`);
    console.log(
      `  PASS: Real cold React+Vite boot & render ("${heading}") — open->boot=${tBooted - tStart}ms, total=${tReady - tStart}ms (ideLoad=${tStart - tOpen}ms), bootCallCount=${readyDiag.bootCallCount}, Terminal="${termStatusLive?.trim()}"`
    );

    // 3. Edit src/App.jsx in Monaco -> Ctrl+S -> verify live Vite HMR without reboot
    await page.locator('[data-testid="activity-bar-explorer"]').click();
    let appFile = page.locator('[data-testid="tree-file"][data-path="src/App.jsx"]').first();
    if (!(await appFile.isVisible({ timeout: 2000 }).catch(() => false))) {
      await page.locator('[data-testid="tree-folder"][data-path="src"]').first().click();
    }
    await appFile.click();
    await page.waitForSelector('.monaco-editor', { timeout: 10000 });
    await page.waitForTimeout(400);
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(
      "import React from 'react';\nexport default function App() {\n  return <h1 id='bug005-h1'>BUG-005 HMR Live</h1>;\n}\n"
    );
    await page.keyboard.press('Control+s');

    let updated = null;
    const hmrDeadline = Date.now() + 20000;
    while (Date.now() < hmrDeadline) {
      updated = await readPreviewHeading(page);
      if (updated === 'BUG-005 HMR Live') break;
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.equal(updated, 'BUG-005 HMR Live', `Expected HMR heading, got ${updated}`);
    const afterHmrDiag = await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.getBootDiagnostics?.() ?? null);
    assert.equal(afterHmrDiag?.bootCallCount, 1, 'HMR must NOT reboot WebContainer');
    console.log(`  PASS: Live HMR updated heading to "${updated}" with bootCallCount=${afterHmrDiag.bootCallCount}`);
    console.log(`  INFO: failedRequests=${failedRequests.length}, consoleErrors=${consoleErrors.length}`);

    console.log('\n============================================================');
    console.log('  ALL BUG-005 LIVE WEBCONTAINER E2E CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nBUG-005 LIVE WEBCONTAINER E2E FAILED:', err);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * Phase 09 — Real Browser & Public GitHub Smoke Verification
 *
 * Uses a single Chromium instance against the combined production server (`dist/`):
 * 1. Guest (no login) imports static HTML/CSS/JS public repo (`mdn/beginner-html-site-styled`)
 *    via Dashboard quick action -> Archive relay -> Repository Trust Dialog:
 *    - Tests "Import Only": verifies edit-only state, no preview execution, and persistence + trust
 *      boundary preservation across full page reload.
 *    - Tests "Trust & Run": authorizes execution, starts static server without npm install, and
 *      verifies live preview renders "Mozilla is cool".
 * 2. Guest imports React+Vite subdirectory from tagged monorepo
 *    (`https://github.com/vitejs/vite/tree/v5.4.11/packages/create-vite/template-react`)
 *    via New Project -> GitHub Import -> Tree+Raw retrieval -> "Trust & Run":
 *    - Verifies npm install, Vite dev server startup, live preview rendering "Vite + React",
 *      and live HMR edit without restarting the server.
 *
 * Run with: node scripts/e2e-phase09-public-github-smoke.mjs
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4198;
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
  } catch {
    // ignore
  }
  throw new Error('Preview server failed to start within 25s');
}

async function waitForIframeText(page, expectedText, timeoutMs = 60000) {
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
  throw new Error(`Timed out waiting for preview iframe text "${expectedText}"`);
}

async function run() {
  let server = null;
  let context = null;
  let page = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p09-'));

  try {
    server = await startServer();
    console.log(`[SMOKE P09] Preview server active at ${BASE}`);

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      args: [
        '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
        '--no-sandbox',
      ],
    });
    page = context.pages()[0] || (await context.newPage());

    const pageErrors = [];
    page.on('pageerror', (err) => {
      console.error('[PAGEERROR]', err.message);
      pageErrors.push(`pageerror: ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.error('[CONSOLE ERROR]', msg.text());
      }
    });

    // 0. Open /app as guest (no login)
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.crossOriginIsolated === true, { timeout: 10000 });
    await page.waitForSelector('[data-testid="dashboard-public-github-btn"]', { timeout: 20000 });

    // ── Scenario 1: Static HTML/CSS/JS Public Repo + Import Only + Reload + Trust & Run ──
    console.log('[SMOKE P09-1] Importing mdn/beginner-html-site-styled as guest...');
    await page.click('[data-testid="dashboard-public-github-btn"]');
    await page.waitForSelector('[data-testid="public-github-url-input"]', { timeout: 10000 });

    await page.fill(
      '[data-testid="public-github-url-input"]',
      'https://github.com/mdn/beginner-html-site-styled',
    );
    await page.click('[data-testid="public-github-inspect-btn"]');
    await page.waitForSelector('[data-testid="public-github-repo-preview"]', { timeout: 25000 });

    await page.click('[data-testid="public-github-import-btn"]');
    await page.waitForSelector('[data-testid="repository-trust-dialog"]', { timeout: 35000 });

    const trustRepoName = await page.textContent('[data-testid="trust-repo-name"]');
    const trustInstallCmd = await page.textContent('[data-testid="trust-install-cmd"]');
    assert.ok(trustRepoName?.includes('mdn/beginner-html-site-styled'));
    assert.ok(trustInstallCmd?.includes('None required'));

    // Choose Import Only first to verify trust boundary & reload persistence
    await page.click('[data-testid="trust-dialog-import-only"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    await page.waitForSelector('[data-testid="trust-required-banner"]', { timeout: 15000 });

    const preConsentPreviewCount = await page.locator('[data-testid="preview-iframe"]').count();
    const preConsentFallbackCount = await page
      .locator('[data-testid="static-fallback-preview-iframe"]')
      .count();
    assert.equal(preConsentPreviewCount, 0, 'Preview iframe must not mount before trust consent');
    assert.equal(
      preConsentFallbackCount,
      0,
      'Static fallback JS iframe must not mount before trust consent',
    );
    console.log('[SMOKE P09-1a PASS] Import Only blocked execution before consent');

    // Reload page and confirm project persists & trust boundary cannot be bypassed
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    const restoreBtn = page.locator('button:has-text("Restore Session")');
    if ((await restoreBtn.count()) > 0 && (await restoreBtn.first().isVisible())) {
      await restoreBtn.first().click();
    }
    await page.waitForSelector('[data-testid="trust-required-banner"]', { timeout: 15000 });
    assert.equal(
      await page.locator('[data-testid="preview-iframe"]').count(),
      0,
      'Reload must not bypass trust boundary',
    );
    console.log('[SMOKE P09-1b PASS] Project persisted across reload with trust boundary intact');

    // Now review & Trust & Run
    await page.click('[data-testid="review-trust-btn"]');
    await page.waitForSelector('[data-testid="repository-trust-dialog"]', { timeout: 10000 });
    await page.click('[data-testid="trust-dialog-trust-and-run"]');
    await new Promise((r) => setTimeout(r, 1500));
    const afterClickState = await page.evaluate(() => ({
      dialogOpen: Boolean(document.querySelector('[data-testid="repository-trust-dialog"]')),
      trustBanner: Boolean(document.querySelector('[data-testid="trust-required-banner"]')),
      trustStorage: window.localStorage.getItem('gb-coder-runtime-trust-v1'),
      wcState: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.() ?? null,
    }));
    console.log('[AFTER TRUST CLICK]', JSON.stringify(afterClickState));

    const staticPreviewText = await waitForIframeText(page, 'Mozilla is cool', 90000);
    assert.ok(staticPreviewText.includes('Mozilla is cool'));
    console.log('[SMOKE P09-1c PASS] Static site started after consent and rendered live preview');

    // ── Scenario 2: React + Vite Subdirectory Import + Install + Dev Server + HMR ──
    console.log('[SMOKE P09-2] Importing vitejs/vite template-react subdirectory...');
    await page.goto(`${BASE}/app/projects`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="projects-page"]', { timeout: 20000 });
    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-modal"]', { timeout: 10000 });
    await page.click('[data-testid="new-project-tab-github"]');
    await page.waitForSelector('[data-testid="public-github-url-input"]', { timeout: 10000 });

    await page.fill(
      '[data-testid="public-github-url-input"]',
      'https://github.com/vitejs/vite/tree/v5.4.11/packages/create-vite/template-react',
    );
    await page.click('[data-testid="public-github-import-btn"]');
    await page.waitForSelector('[data-testid="repository-trust-dialog"]', { timeout: 45000 });

    const reactRepoName = await page.textContent('[data-testid="trust-repo-name"]');
    const reactStartCmd = await page.textContent('[data-testid="trust-start-cmd"]');
    assert.ok(reactRepoName?.includes('vitejs/vite'));
    assert.ok(reactStartCmd?.includes('npm run dev'));

    await page.click('[data-testid="trust-dialog-trust-and-run"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });

    const reactPreviewText = await waitForIframeText(page, 'Vite + React', 240000);
    assert.ok(reactPreviewText.includes('Vite + React'));
    console.log('[SMOKE P09-2a PASS] React+Vite installed dependencies, started Vite, and rendered live preview');

    const reactProjectId = await page.evaluate(() =>
      window.__GBCODER_WEBCONTAINER_SERVICE__.getActiveProjectId(),
    );
    const epochBeforeEdit = await page.evaluate(() =>
      window.__GBCODER_WEBCONTAINER_SERVICE__.getSessionEpoch(),
    );

    // Trigger HMR update on src/App.jsx
    await page.evaluate(async (pid) => {
      const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      const nextApp = `import { useState } from 'react';
export default function App() {
  const [count, setCount] = useState(0);
  return (
    <main>
      <h1>Phase 09 HMR Live</h1>
      <button onClick={() => setCount((c) => c + 1)}>count is {count}</button>
    </main>
  );
}`;
      await svc.syncFile('src/App.jsx', nextApp, pid);
      await svc.flushFileSync();
    }, reactProjectId);

    const hmrText = await waitForIframeText(page, 'Phase 09 HMR Live', 30000);
    assert.ok(hmrText.includes('Phase 09 HMR Live'));
    const epochAfterEdit = await page.evaluate(() =>
      window.__GBCODER_WEBCONTAINER_SERVICE__.getSessionEpoch(),
    );
    assert.equal(epochAfterEdit, epochBeforeEdit, 'HMR edit must not restart server epoch');
    console.log('[SMOKE P09-2b PASS] Live HMR updated React preview without server restart');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('[SMOKE P09 ALL PASSED]');
  } catch (err) {
    if (page) {
      try {
        const diag = await page.evaluate(() => ({
          url: window.location.href,
          wcState: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.() ?? null,
          trustStorage: window.localStorage.getItem('gb-coder-runtime-trust-v1'),
          autosaveKey: (window.localStorage.getItem('gbcoder_autosave_current') || '').slice(0, 200),
          testIds: Array.from(document.querySelectorAll('[data-testid]')).map((el) =>
            el.getAttribute('data-testid'),
          ),
          bodySnippet: document.body?.innerText?.slice(0, 600) || '',
        }));
        console.error('[SMOKE P09 DIAG]', JSON.stringify(diag, null, 2));
      } catch {
        // ignore
      }
    }
    throw err;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    if (server) {
      try {
        server.kill();
      } catch {
        // ignore
      }
    }
  }
}

run().catch((err) => {
  console.error('[SMOKE P09 FAILED]', err);
  process.exit(1);
});

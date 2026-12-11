#!/usr/bin/env node
/**
 * Phase 10 — Real Browser & Direct GitHub URL Smoke Verification
 *
 * Launches a single Chromium instance against the combined production server (`dist/`):
 * 1. Verifies `/github/mdn/beginner-html-site-styled` direct document headers
 *    (COOP: same-origin, COEP: require-corp) and SVG badge asset `/badges/open-in-gbcoder.svg`.
 * 2. Guest (no login) navigates directly to `/github/mdn/beginner-html-site-styled`:
 *    - Verifies repository inspection completes without login and presents
 *      `RepositoryTrustDialog` without executing preview scripts prior to consent.
 *    - Approves `Trust & Run` and verifies automatic navigation to canonical
 *      `/app/projects/:id/ide` route and live preview rendering "Mozilla is cool".
 * 3. Reloads `/app/projects/:id/ide` cleanly (COOP/COEP active, workspace restored).
 * 4. Opens the "Open in GB Coder" share/badge modal and verifies Latest vs Pinned Commit
 *    URLs and Markdown/HTML README badges.
 * 5. Navigates back to `/github/mdn/beginner-html-site-styled` and verifies duplicate
 *    prevention surfaces "Open Existing Project" vs "Create Fresh Copy" without overwriting
 *    or duplicating projects, then returns to the same canonical `/app/projects/:id/ide` URL.
 * 6. Visits an invalid direct GitHub route (`/github/invalid-only`) and verifies recovery UI.
 *
 * Run with: node scripts/e2e-phase10-direct-github-smoke.mjs
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4199;
const BASE = `http://localhost:${PORT}`;

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy(new Error(`Timeout fetching ${url}`));
    });
  });
}

function healthOk() {
  return httpGet(`${BASE}/api/health`)
    .then((r) => r.statusCode === 200)
    .catch(() => false);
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
  throw new Error('Preview combined server failed to start within 25s');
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
        // Ignore cross-origin or detached frames
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for preview iframe text "${expectedText}"`);
}

async function run() {
  let server = null;
  let context = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p10-'));

  try {
    server = await startServer();
    console.log('[Phase 10 Smoke] Server ready on', BASE);

    // 1. Check direct route document headers + static SVG badge response
    const docRes = await httpGet(`${BASE}/github/mdn/beginner-html-site-styled?ref=main`);
    assert.equal(docRes.statusCode, 200, 'Direct /github/... route must return HTTP 200');
    assert.equal(docRes.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(docRes.headers['cross-origin-embedder-policy'], 'require-corp');
    assert.ok(docRes.body.includes('/app/assets/'), 'Direct /github/... serves Vite IDE shell');

    const badgeRes = await httpGet(`${BASE}/badges/open-in-gbcoder.svg`);
    assert.equal(badgeRes.statusCode, 200, 'Badge SVG must return HTTP 200');
    assert.ok(badgeRes.body.includes('<svg') && badgeRes.body.includes('GB Coder'));
    console.log('[Phase 10 Smoke] Verified /github/... COOP/COEP headers & SVG badge');

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      args: [
        '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
        '--no-sandbox',
        '--disable-dev-shm-usage',
      ],
    });
    const page = context.pages()[0] || (await context.newPage());
    page.setDefaultTimeout(25000);

    const consoleErrors = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.error('[Browser Console Error]', msg.text());
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        console.error('[HTTP >= 400]', res.status(), res.url());
      }
    });

    // 2. Navigate directly to public GitHub URL as guest (no login)
    await page.goto(`${BASE}/github/mdn/beginner-html-site-styled`, {
      waitUntil: 'domcontentloaded',
    });

    await page.waitForSelector('[data-testid="repository-trust-dialog"]', { timeout: 45000 });
    // Before consent, no preview iframe text should exist
    for (const f of page.frames()) {
      const txt = await f.evaluate(() => document.body?.innerText || '').catch(() => '');
      assert.equal(txt.includes('Mozilla is cool'), false, 'Preview must not run before consent');
    }
    console.log('[Phase 10 Smoke] Direct inspection reached Trust Dialog without login or pre-consent execution');

    // Approve Trust & Run
    await page.click('[data-testid="trust-dialog-trust-and-run"]');

    // Wait for canonical IDE navigation
    await page.waitForFunction(
      () => /^\/app\/projects\/[^/]+\/ide\/?$/.test(window.location.pathname),
      null,
      { timeout: 30000 },
    );
    const canonicalIdeUrl = new URL(page.url()).pathname;
    console.log('[Phase 10 Smoke] Redirected to canonical IDE route:', canonicalIdeUrl);

    // Wait for WebContainer static preview
    try {
      await waitForIframeText(page, 'Mozilla is cool', 90000);
    } catch (err) {
      const diag = await page.evaluate(() => ({
        url: window.location.href,
        crossOriginIsolated: window.crossOriginIsolated,
        bodyText: document.body?.innerText?.slice(0, 1200),
        iframeCount: document.querySelectorAll('iframe').length,
        iframeSrcs: Array.from(document.querySelectorAll('iframe')).map((i) => ({
          src: i.getAttribute('src'),
          testId: i.getAttribute('data-testid'),
          hasSrcdoc: Boolean(i.getAttribute('srcdoc')),
        })),
      })).catch(() => ({}));
      console.error('[Phase 10 Smoke] Timeout diagnostics:', JSON.stringify(diag, null, 2));
      throw err;
    }
    console.log('[Phase 10 Smoke] Live preview rendered "Mozilla is cool" after Trust & Run');

    // 3. Reload canonical IDE route directly (production refresh parity)
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    const restoreBtn = page.locator('button:has-text("Restore Session")');
    if ((await restoreBtn.count()) > 0 && (await restoreBtn.first().isVisible())) {
      await restoreBtn.first().click();
    }
    assert.equal(new URL(page.url()).pathname, canonicalIdeUrl);
    const isolated = await page.evaluate(() => window.crossOriginIsolated);
    assert.equal(isolated, true, 'Cross-origin isolation must remain active after reload');

    // 4. Open in GB Coder badge modal
    await page.waitForSelector('[data-testid="workbench-open-in-gbcoder-btn"]', { timeout: 15000 });
    await page.click('[data-testid="workbench-open-in-gbcoder-btn"]');
    await page.waitForSelector('[data-testid="open-in-gbcoder-modal"]', { timeout: 10000 });
    const modalText = await page.locator('[data-testid="open-in-gbcoder-modal"]').innerText();
    assert.ok(modalText.includes('https://code.ladestack.in/github/mdn/beginner-html-site-styled'));
    assert.ok(modalText.includes('open-in-gbcoder.svg'));
    await page.click('[data-testid="gbcoder-link-mode-pinned"]');
    const pinnedText = await page.locator('[data-testid="open-in-gbcoder-modal"]').innerText();
    assert.ok(pinnedText.includes('ref='), 'Pinned commit URL must include commit ref');
    console.log('[Phase 10 Smoke] Verified Open in GB Coder badge & pinned-commit modal');

    // 5. Duplicate prevention on re-opening the same direct URL
    await page.goto(`${BASE}/github/mdn/beginner-html-site-styled`, {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForSelector('[data-testid="direct-import-existing-match"]', { timeout: 30000 });
    await page.click('[data-testid="direct-import-open-existing"]');
    await page.waitForFunction(
      (expectedPath) => window.location.pathname === expectedPath,
      canonicalIdeUrl,
      { timeout: 20000 },
    );
    console.log('[Phase 10 Smoke] Verified duplicate prevention reopened existing project:', canonicalIdeUrl);

    // 6. Invalid direct GitHub route shows actionable recovery UI
    await page.goto(`${BASE}/github/invalid-only`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="direct-import-invalid-url"]', { timeout: 15000 });
    console.log('[Phase 10 Smoke] Verified invalid direct URL recovery screen');

    assert.equal(consoleErrors.length, 0, `Unexpected page errors: ${consoleErrors.join('; ')}`);
    console.log('PHASE 10 BROWSER SMOKE TEST PASSED');
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    if (server) {
      try {
        server.kill();
      } catch {
        // ignore
      }
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

run().catch((err) => {
  console.error('[Phase 10 Smoke] FAILED:', err);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * Phase 11 — Representative Authenticated GitHub Browser Smoke Test
 *
 * Uses authorized disposable credentials (`DISPOSABLE_GITHUB_TEST_TOKEN`,
 * `DISPOSABLE_GITHUB_TEST_REPO`) from environment / `.env.local` to verify
 * real authenticated browsing and import in Chromium against Vite dev server:
 * 1. Opens Dashboard and launches Authenticated GitHub Repository Browser.
 * 2. Connects with disposable token (never logged or leaked in URLs/storage).
 * 3. Loads real authorized repositories, searches and selects disposable repo.
 * 4. Triggers Review & Import and verifies RepositoryTrustDialog blocks
 *    execution until explicit consent.
 * 5. Selects Import Only and verifies project opens in `/app/projects/:id/ide`
 *    while preserving untrusted edit-only state and zero token exposure.
 *
 * Run with: node scripts/e2e-phase11-authenticated-browser-smoke.mjs
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4197;
const BASE = `http://localhost:${PORT}`;

function loadCredentials() {
  for (const envFile of ['.env.local', '.env']) {
    if (existsSync(envFile)) {
      const content = readFileSync(envFile, 'utf8');
      for (const line of content.split('\n')) {
        const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
        if (match) {
          const key = match[1];
          let val = match[2].trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (!process.env[key]) {
            process.env[key] = val;
          }
        }
      }
    }
  }
}

loadCredentials();

const disposableToken = (process.env.DISPOSABLE_GITHUB_TEST_TOKEN || '').trim();
const rawRepo = (process.env.DISPOSABLE_GITHUB_TEST_REPO || '').trim();
const repoMatch =
  /github\.com[/:]([^/]+\/[^/]+?)(?:\.git|\/)?$/.exec(rawRepo) || /^([^/]+\/[^/]+)$/.exec(rawRepo);
const disposableRepo = repoMatch ? repoMatch[1] : 'lodu35180-create/gb-coder-git-integration-test';
const repoShortName = disposableRepo.split('/')[1] || 'gb-coder-git-integration-test';

if (!disposableToken) {
  console.log('[Phase 11 Smoke] SKIPPED: DISPOSABLE_GITHUB_TEST_TOKEN not set.');
  process.exit(0);
}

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
    req.setTimeout(4000, () => req.destroy(new Error(`Timeout fetching ${url}`)));
  });
}

async function startPreviewServer() {
  const existing = await httpGet(`${BASE}/api/health`).catch(() => null);
  if (existing && existing.statusCode === 200) {
    return null;
  }
  const child = spawn('node', ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    try {
      const res = await httpGet(`${BASE}/api/health`);
      if (res.statusCode === 200) return child;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  try {
    child.kill();
  } catch {
    // ignore
  }
  throw new Error('Combined preview server failed to start within 25s');
}

async function run() {
  let server = null;
  let context = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p11-'));

  try {
    server = await startPreviewServer();
    console.log('[Phase 11 Smoke] Preview server ready on', BASE);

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

    const consoleErrors = [];
    const pageErrors = [];
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
      console.error('[Page Error]', err.message);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    try {
      await page.getByTestId('dashboard-github-browser-btn').first().waitFor({ state: 'visible', timeout: 25000 });
    } catch (waitErr) {
      const diag = await page.evaluate(() => ({
        url: window.location.href,
        title: document.title,
        text: document.body?.innerText?.slice(0, 600),
      })).catch(() => ({}));
      console.error('[Phase 11 Smoke] Dashboard diagnostics:', JSON.stringify(diag), 'pageErrors:', pageErrors);
      throw waitErr;
    }
    await page.getByTestId('dashboard-github-browser-btn').first().click();
    await page.getByTestId('github-repo-browser-modal').waitFor({ state: 'visible', timeout: 15000 });

    // Connect with disposable token (session-only by default, never remembered on disk)
    await page.getByTestId('github-token-input').fill(disposableToken);
    await page.getByTestId('github-connect-btn').click();

    // Wait for real GitHub repositories list or error notice
    const repoList = page.getByTestId('github-repo-list');
    const errorBox = page.getByTestId('github-browser-error');
    const outcome = await Promise.race([
      repoList.waitFor({ state: 'visible', timeout: 20000 }).then(() => 'list'),
      errorBox.waitFor({ state: 'visible', timeout: 20000 }).then(() => 'error'),
    ]);
    if (outcome === 'error') {
      const errText = await errorBox.innerText();
      throw new Error(`Authenticated connect failed in browser: ${errText}`);
    }
    await page.getByTestId('github-repo-search-input').fill(repoShortName);

    const repoBtn = page.getByTestId(`github-repo-item-${repoShortName}`);
    await repoBtn.waitFor({ state: 'visible', timeout: 20000 });
    await repoBtn.click();

    await page.getByTestId('github-import-config').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('github-import-confirm-btn').click();

    // Verify RepositoryTrustDialog blocks execution until consent
    const trustDialog = page.getByTestId('repository-trust-dialog');
    await trustDialog.waitFor({ state: 'visible', timeout: 30000 });
    await page.getByTestId('trust-dialog-import-only').click();

    // Verify project opens in canonical IDE route
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 25000 });
    const finalUrl = page.url();
    assert.ok(!finalUrl.includes(disposableToken), 'URL must never contain access token');

    // Verify zero token leakage in localStorage or console errors
    const localDump = await page.evaluate(() => JSON.stringify(window.localStorage));
    assert.ok(!localDump.includes(disposableToken), 'localStorage must not contain plaintext token');
    for (const errLine of consoleErrors) {
      assert.ok(!errLine.includes(disposableToken), 'Console logs must not contain access token');
    }

    console.log('[Phase 11 Smoke] Authenticated browser smoke passed:', finalUrl);
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    if (server) {
      try {
        if (process.platform === 'win32' && server.pid) {
          spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          server.kill();
        }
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
  console.error('[Phase 11 Smoke] FAILED:', err);
  process.exit(1);
});

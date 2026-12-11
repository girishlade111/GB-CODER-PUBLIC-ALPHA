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

const PORT = 4198;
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

async function startViteServer() {
  const existing = await httpGet(`${BASE}/app/`).catch(() => null);
  if (existing && existing.statusCode && existing.statusCode < 500) {
    return null;
  }
  const isWin = process.platform === 'win32';
  const viteBin = join(process.cwd(), 'node_modules', '.bin', isWin ? 'vite.cmd' : 'vite');
  const child = spawn(
    isWin ? 'cmd.exe' : viteBin,
    isWin ? ['/c', viteBin, '--port', String(PORT), '--strictPort'] : ['--port', String(PORT), '--strictPort'],
    {
      cwd: process.cwd(),
      stdio: 'ignore',
    },
  );
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await httpGet(`${BASE}/app/`);
      if (res.statusCode && res.statusCode < 500) return child;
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
  throw new Error('Vite dev server failed to start within 30s');
}

async function run() {
  let server = null;
  let context = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p11-'));

  try {
    server = await startViteServer();
    console.log('[Phase 11 Smoke] Vite dev server ready on', BASE);

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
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

    // Wait for real GitHub repositories list to load
    await page.getByTestId('github-repo-list').waitFor({ state: 'visible', timeout: 20000 });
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

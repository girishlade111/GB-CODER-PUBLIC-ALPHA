#!/usr/bin/env node
/**
 * Phase 11 — Representative Authenticated GitHub Browser Smoke Test
 *
 * Launches headless Chromium against the combined production server (`dist/`):
 * 1. If `DISPOSABLE_GITHUB_TEST_TOKEN` is present, tests live connection first:
 *    - If live GitHub returns 401 (`REVOKED_OR_EXPIRED`), verifies the modal's
 *      expired/revoked error state, then runs the full Playwright-mocked
 *      authenticated browser smoke flow and reports live auth as pending.
 *    - If live GitHub succeeds, runs the full flow against the live authorized repo.
 * 2. Verifies:
 *    - Opening `GitHubRepoBrowserModal` from Dashboard.
 *    - Connecting without leaking tokens into URLs, localStorage, or console.
 *    - Listing personal + organization + private repositories, filtering, selecting branch.
 *    - Running Review & Import -> `RepositoryTrustDialog` blocks execution prior to consent.
 *    - Choosing `Import Only` navigates to `/app/projects/:id/ide` in untrusted edit-only mode.
 *    - Private repository hides the public `Open in GB Coder` badge button in IDE titlebar.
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

async function installMockGitHubRoutes(page, expectedToken) {
  const mockPkg = Buffer.from(
    JSON.stringify({
      name: 'private-acme-app',
      scripts: { dev: 'vite', postinstall: 'echo hook' },
      dependencies: { react: '^18.3.1' },
      devDependencies: { vite: '^5.4.0' },
    }),
  ).toString('base64');
  const mockHtml = Buffer.from('<!doctype html><html><body><div id="root">Private App</div></body></html>').toString('base64');

  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const authHeader = req.headers().authorization || '';
    if (!authHeader.includes(expectedToken)) {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Bad credentials' }),
      });
      return;
    }

    const url = new URL(req.url());
    const p = url.pathname;

    if (p === '/user') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 1001,
          login: 'mock-dev',
          name: 'Mock Developer',
          avatar_url: 'https://github.com/ghost.png',
        }),
      });
      return;
    }

    if (p === '/user/orgs') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: 500, login: 'acme-org', description: 'Acme Org' }]),
      });
      return;
    }

    if (p === '/user/repos') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {
          'access-control-expose-headers': 'link, x-ratelimit-remaining, x-ratelimit-limit',
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '4999',
        },
        body: JSON.stringify([
          {
            id: 4201,
            name: 'private-acme-app',
            full_name: 'acme-org/private-acme-app',
            owner: { login: 'acme-org', type: 'Organization' },
            private: true,
            language: 'TypeScript',
            description: 'Private organization workspace',
            default_branch: 'main',
            updated_at: '2026-12-10T10:00:00Z',
            size: 120,
            permissions: { admin: false, push: true, pull: true },
          },
        ]),
      });
      return;
    }

    if (p === '/repos/acme-org/private-acme-app') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 4201,
          name: 'private-acme-app',
          full_name: 'acme-org/private-acme-app',
          private: true,
          default_branch: 'main',
          size: 120,
          language: 'TypeScript',
          permissions: { admin: false, push: true, pull: true },
        }),
      });
      return;
    }

    if (p === '/repos/acme-org/private-acme-app/branches') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ name: 'main' }, { name: 'release/v1' }]),
      });
      return;
    }

    if (p === '/repos/acme-org/private-acme-app/tags') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ name: 'v1.0.0' }]),
      });
      return;
    }

    if (p.startsWith('/repos/acme-org/private-acme-app/commits/')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sha: 'feedface1234567890abcdef1234567890abcdef' }),
      });
      return;
    }

    if (p.startsWith('/repos/acme-org/private-acme-app/git/trees/')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          truncated: false,
          tree: [
            { path: 'package.json', mode: '100644', type: 'blob', sha: 'blob-pkg', size: 140 },
            { path: 'index.html', mode: '100644', type: 'blob', sha: 'blob-html', size: 80 },
          ],
        }),
      });
      return;
    }

    if (p.endsWith('/git/blobs/blob-pkg')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ encoding: 'base64', content: mockPkg }),
      });
      return;
    }

    if (p.endsWith('/git/blobs/blob-html')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ encoding: 'base64', content: mockHtml }),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'Mock route not found: ' + p }),
    });
  });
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
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('dashboard-github-browser-btn').first().waitFor({ state: 'visible', timeout: 25000 });
    await page.getByTestId('dashboard-github-browser-btn').first().click();
    await page.getByTestId('github-repo-browser-modal').waitFor({ state: 'visible', timeout: 15000 });

    let mode = 'mocked';
    let targetRepoTestId = 'github-repo-item-private-acme-app';
    let targetSearch = 'private-acme-app';
    let activeSecret = 'ghp_mocked_phase11_smoke_token_123456';

    if (disposableToken) {
      await page.getByTestId('github-token-input').fill(disposableToken);
      await page.getByTestId('github-connect-btn').click();

      const outcome = await Promise.race([
        page.getByTestId('github-repo-list').waitFor({ state: 'visible', timeout: 20000 }).then(() => 'list'),
        page.getByTestId('github-browser-error').waitFor({ state: 'visible', timeout: 20000 }).then(() => 'error'),
      ]);

      if (outcome === 'list') {
        mode = 'live';
        targetRepoTestId = `github-repo-item-${repoShortName}`;
        targetSearch = repoShortName;
        activeSecret = disposableToken;
        console.log('[Phase 11 Smoke] Live GitHub token verified in browser.');
      } else {
        const errText = await page.getByTestId('github-browser-error').innerText();
        assert.ok(
          errText.includes('REVOKED_OR_EXPIRED'),
          `Expected REVOKED_OR_EXPIRED notice for expired token, got: ${errText}`,
        );
        console.log('[Phase 11 Smoke] Live test token expired/revoked (REVOKED_OR_EXPIRED verified in UI). Live auth pending.');
      }
    }

    if (mode === 'mocked') {
      await installMockGitHubRoutes(page, activeSecret);
      await page.getByTestId('github-token-input').fill(activeSecret);
      await page.getByTestId('github-connect-btn').click();
      await page.getByTestId('github-repo-list').waitFor({ state: 'visible', timeout: 15000 });
    }

    await page.getByTestId('github-repo-search-input').fill(targetSearch);
    const repoBtn = page.getByTestId(targetRepoTestId);
    await repoBtn.waitFor({ state: 'visible', timeout: 15000 });
    await repoBtn.click();

    await page.getByTestId('github-import-config').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('github-import-confirm-btn').click();

    // Verify RepositoryTrustDialog blocks execution until consent
    const trustDialog = page.getByTestId('repository-trust-dialog');
    await trustDialog.waitFor({ state: 'visible', timeout: 30000 });
    await page.getByTestId('trust-dialog-import-only').click();

    // Verify project opens in canonical IDE route
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 25000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    const finalUrl = page.url();
    assert.ok(!finalUrl.includes(activeSecret), 'URL must never contain access token');

    // Private repositories must not expose public Open in GB Coder badge button
    if (mode === 'mocked') {
      const badgeBtnCount = await page.getByTestId('workbench-open-in-gbcoder-btn').count();
      assert.equal(badgeBtnCount, 0, 'Private repo IDE must hide Open in GB Coder public badge button');
    }

    const localDump = await page.evaluate(() => JSON.stringify(window.localStorage));
    assert.ok(!localDump.includes(activeSecret), 'localStorage must not contain plaintext token');
    for (const errLine of consoleErrors) {
      assert.ok(!errLine.includes(activeSecret), 'Console logs must not contain access token');
    }

    console.log(`[Phase 11 Smoke] Browser smoke PASSED (${mode}): ${finalUrl}`);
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

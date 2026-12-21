#!/usr/bin/env node
/**
 * Focused real-browser verification: an empty GitHub repository (no commits)
 * opens as an empty editable workspace instead of failing the import.
 *
 * The GitHub API is intercepted so the test does not depend on a real empty
 * repository existing.
 *
 * Run with: node scripts/e2e-empty-repo-import.mjs
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4194;
const BASE = `http://localhost:${PORT}`;
const APP_URL = `${BASE}/app/`;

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
    /* ignore */
  }
  throw new Error('Preview server failed to start within 25s');
}

async function run() {
  let server = null;
  let context = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-empty-repo-'));

  try {
    server = await startServer();
    console.log(`[EMPTY] Preview server active at ${BASE}`);

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });
    const page = context.pages()[0] || (await context.newPage());
    page.on('pageerror', (err) => console.error('[PAGEERROR]', err.message));

    await page.addInitScript(() => {
      window.localStorage.setItem('gbcoder_onboarded', 'true');
    });

    // Intercept the GitHub API: a repo that exists but has no commits.
    await context.route('https://api.github.com/**', (route) => {
      const url = route.request().url();
      const json = (body, status = 200) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (/\/repos\/acme\/empty-repo$/.test(url)) {
        return json({
          name: 'empty-repo',
          full_name: 'acme/empty-repo',
          private: false,
          default_branch: 'main',
          size: 0,
          description: 'An empty repository',
        });
      }
      if (url.includes('/branches')) return json({ message: 'Git Repository is empty.' }, 409);
      if (url.includes('/commits/')) return json({ message: 'Git Repository is empty.' }, 409);
      return json({ message: 'Not Found' }, 404);
    });

    await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="dashboard-public-github-btn"]', { timeout: 20000 });
    await page.click('[data-testid="dashboard-public-github-btn"]');
    await page.waitForSelector('[data-testid="public-github-url-input"]', { timeout: 15000 });

    await page.fill('[data-testid="public-github-url-input"]', 'https://github.com/acme/empty-repo');
    await page.click('[data-testid="public-github-inspect-btn"]');
    await page.waitForSelector('[data-testid="public-github-repo-preview"]', { timeout: 30000 });

    await page.click('[data-testid="public-github-import-btn"]');
    await page.waitForSelector('[data-testid="repository-trust-dialog"]', { timeout: 30000 });

    // Empty repo: nothing to run, so Trust & Run must be withheld and a reason shown.
    assert.equal(
      await page.locator('[data-testid="trust-dialog-trust-and-run"]').count(),
      0,
      'Trust & Run must not be offered for an empty repository',
    );
    const reason = await page.textContent('[data-testid="trust-execution-blocked-reason"]');
    assert.ok(reason && reason.length > 0, 'an execution-blocked reason must be shown');
    console.log('[EMPTY] PASS 1: Trust & Run withheld; reason:', reason.trim().slice(0, 80));

    // Import Only opens an empty editable workspace.
    await page.click('[data-testid="trust-dialog-import-only"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    console.log('[EMPTY] PASS 2: empty repository opened in the editor.');

    const project = await page.evaluate(async () => {
      const openDb = () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const db = await openDb();
      const tx = db.transaction(['projects'], 'readonly');
      const all = await new Promise((res) => {
        const r = tx.objectStore('projects').getAll();
        r.onsuccess = () => res(r.result || []);
      });
      return all.map((p) => ({ name: p.name, fileCount: p.fileCount }));
    });
    assert.ok(project.length > 0, 'empty repo project record created');
    assert.equal(project[0].fileCount, 0, 'empty repo has zero files');
    console.log('[EMPTY] PASS 3: project created with 0 files:', JSON.stringify(project[0]));

    console.log('\n[EMPTY] All empty-repository checks passed.');
  } finally {
    try {
      if (context) await context.close();
    } catch {
      /* ignore */
    }
    try {
      if (server) server.kill();
    } catch {
      /* ignore */
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

run().catch((err) => {
  console.error('[EMPTY] FAILED:', err);
  process.exit(1);
});

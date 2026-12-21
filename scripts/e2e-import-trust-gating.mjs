#!/usr/bin/env node
/**
 * Focused real-browser verification for import trust gating.
 *
 * Drives the public GitHub import UI against the reported repository
 * (girishlade111/youtube-video-downloader) and asserts:
 *   1. It imports as an editable workspace (files present, no execution).
 *   2. Trust & Run is withheld for the unsupported Python target, and the
 *      reason is shown.
 *   3. Import Only still creates the project and opens the editor.
 *
 * Run with: node scripts/e2e-import-trust-gating.mjs
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4195;
const BASE = `http://localhost:${PORT}`;
const APP_URL = `${BASE}/app/`;
const REPO = 'https://github.com/girishlade111/youtube-video-downloader';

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
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-trust-gating-'));

  try {
    server = await startServer();
    console.log(`[TRUST] Preview server active at ${BASE}`);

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

    await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="dashboard-public-github-btn"]', { timeout: 20000 });
    await page.click('[data-testid="dashboard-public-github-btn"]');
    await page.waitForSelector('[data-testid="public-github-url-input"]', { timeout: 15000 });

    await page.fill('[data-testid="public-github-url-input"]', REPO);
    await page.click('[data-testid="public-github-inspect-btn"]');
    await page.waitForSelector('[data-testid="public-github-repo-preview"]', { timeout: 30000 });

    await page.click('[data-testid="public-github-import-btn"]');
    await page.waitForSelector('[data-testid="repository-trust-dialog"]', { timeout: 45000 });

    const repoName = await page.textContent('[data-testid="trust-repo-name"]');
    assert.ok(repoName?.includes('youtube-video-downloader'), `repo name shown (${repoName})`);

    // Unsupported Python target: Trust & Run must be withheld.
    const trustBtnCount = await page.locator('[data-testid="trust-dialog-trust-and-run"]').count();
    assert.equal(trustBtnCount, 0, 'Trust & Run must not be offered for an unsupported target');

    const reason = await page.textContent('[data-testid="trust-execution-blocked-reason"]');
    assert.ok(
      reason && reason.toLowerCase().includes('python'),
      `unsupported-runtime reason must be shown (got ${JSON.stringify(reason)})`,
    );
    console.log('[TRUST] PASS 1: Trust & Run withheld; reason:', reason.trim().slice(0, 90));

    // Import Only must still create the project and open the editor.
    await page.click('[data-testid="trust-dialog-import-only"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    console.log('[TRUST] PASS 2: Import Only created the project and opened the editor.');

    // The imported files must be present in the editor's explorer.
    const fileCount = await page.evaluate(async () => {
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
      return all.reduce((sum, p) => sum + (p.fileCount || 0), 0);
    });
    assert.ok(fileCount > 0, `imported project has files (saw ${fileCount})`);
    console.log(`[TRUST] PASS 3: imported workspace has ${fileCount} files, editable.`);

    console.log('\n[TRUST] All import trust-gating checks passed.');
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
  console.error('[TRUST] FAILED:', err);
  process.exit(1);
});

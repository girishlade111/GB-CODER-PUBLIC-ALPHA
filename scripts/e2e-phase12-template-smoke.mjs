#!/usr/bin/env node
/**
 * Phase 12 — Targeted Template Registry & IDE Navigation Browser Smoke Check
 *
 * Verifies against built dist/:
 * 1. Dashboard Home renders Quick-Start starters from unifiedTemplateRegistry.
 * 2. Templates View shows starters and ready-made website templates with empty categories hidden.
 * 3. TemplateSelectorModal loads lazily, renders VscSelect + Lucide icons, previews & creates a project.
 * 4. NewProjectModal creates a React Vite starter project and navigates to /app/projects/:id/ide.
 *
 * Run with: node scripts/e2e-phase12-template-smoke.mjs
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

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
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
  if (existing && existing.statusCode === 200) return null;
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
  throw new Error('Preview server failed to start within 25s');
}

async function run() {
  let server = null;
  let context = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p12-'));

  try {
    server = await startPreviewServer();
    console.log('[Phase 12 Smoke] Preview server ready on', BASE);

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

    const pageErrors = [];
    const unexpected404s = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() === 404 && !res.url().includes('/_vercel/')) {
        unexpected404s.push(res.url());
      }
    });

    // 1. Dashboard Home quick-start starters
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('home-starter-react').waitFor({ state: 'visible', timeout: 25000 });
    await page.getByTestId('home-starter-express-starter').waitFor({ state: 'visible', timeout: 10000 });

    // 2. Navigate to Templates View & verify current populated categories + starters
    await page.goto(`${BASE}/app/templates`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('templates-view').waitFor({ state: 'visible', timeout: 20000 });
    await page.getByTestId('starter-card-react').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('starter-card-nextjs-genuine-starter').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('website-template-card-saas-dashboard').waitFor({ state: 'visible', timeout: 15000 });

    const templatesText = await page.getByTestId('templates-view').innerText();
    assert.ok(templatesText.includes('Native Languages'), 'Populated Native Languages category must be visible');

    // 3. Open Live Preview Gallery (TemplateSelectorModal) & create project from lazy website template
    await page.getByTestId('templates-open-gallery-btn').click();
    await page.getByTestId('template-selector-modal').waitFor({ state: 'visible', timeout: 15000 });
    const nativeSelectCount = await page.getByTestId('template-selector-modal').locator('select').count();
    assert.equal(nativeSelectCount, 0, 'TemplateSelectorModal must not render native <select> elements');

    await page.getByTestId('template-card-plain-blog').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('template-card-plain-blog').click();
    await page.getByTestId('template-create-project-btn').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('template-create-project-btn').click();
    await page.getByTestId('template-project-name-input').fill('Phase 12 Static Blog');
    await page.getByTestId('template-confirm-create-btn').click();

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 25000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    console.log('[Phase 12 Smoke] Website template opened in IDE:', page.url());

    // 4. Open NewProjectModal and create a React starter project
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
    await page.getByTestId('dashboard-new-project').click();
    await page.getByTestId('new-project-modal').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('new-project-name').fill('Phase 12 React Starter');
    await page.getByTestId('new-project-template-react').click();
    await page.getByTestId('new-project-create').click();

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 25000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    console.log('[Phase 12 Smoke] React starter opened in IDE:', page.url());

    assert.equal(unexpected404s.length, 0, `Unexpected 404 URLs: ${unexpected404s.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('[Phase 12 Smoke] Browser smoke PASSED.');
  } finally {
    if (context) await context.close().catch(() => {});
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
  console.error('[Phase 12 Smoke] FAILED:', err);
  process.exit(1);
});

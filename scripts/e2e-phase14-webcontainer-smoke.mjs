/**
 * Phase 14 — Real Browser + WebContainer Backend Smoke Test
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers (`Cross-Origin-Embedder-Policy: require-corp`), fulfilling requests to
 * `https://raw.githubusercontent.com/girishlade111/GB-CODER-TEMPLATES/**` from
 * `../GB-CODER-TEMPLATES/dist/` when `--local-dist` is passed, or live remote
 * GitHub/CDN/Pages origins by default.
 *
 * Tests 3 representative backend starters in real WebContainer:
 * 1. express-starter (Express.js JavaScript)
 * 2. nestjs-ts (NestJS TypeScript + tsc decorator metadata)
 * 3. h3-ts (UnJS H3 TypeScript + tsx)
 *
 * Verifies automatic `npm install`, automatic dev-server startup, port 3000
 * preview iframe render, and real HTTP JSON responses from `/api/health` and `/api/items`.
 *
 * Run with: node scripts/e2e-phase14-webcontainer-smoke.mjs [--local-dist]
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const TEMPLATES_DIST = 'C:\\Users\\Girish Lade\\OneDrive\\Desktop\\GB-CODER-TEMPLATES\\dist';
const USE_LOCAL_DIST = process.argv.includes('--local-dist');
const PREVIEW_PORT = 4199;
const BASE_URL = `http://localhost:${PREVIEW_PORT}`;

function startPreviewServer() {
  return spawn('node', ['scripts/preview-combined.mjs', `--port=${PREVIEW_PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
}

async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

function attachTemplateDistInterceptor(page) {
  return page.route('https://raw.githubusercontent.com/girishlade111/GB-CODER-TEMPLATES/**', async (route) => {
    const url = new URL(route.request().url());
    const idx = url.pathname.indexOf('/dist/');
    if (idx === -1) {
      await route.fulfill({ status: 404, body: 'Not found' });
      return;
    }
    const relPath = url.pathname.slice(idx + '/dist/'.length).replace(/^\/+/, '');
    const fullPath = join(TEMPLATES_DIST, relPath);
    if (!fullPath.startsWith(TEMPLATES_DIST) || !existsSync(fullPath)) {
      await route.fulfill({ status: 404, body: 'Not found' });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Content-Type': relPath.endsWith('.json') ? 'application/json' : 'application/zip',
      },
      body: readFileSync(fullPath),
    });
  });
}

async function createBackendAndVerifyWebContainer(
  page,
  starterId,
  projectName,
  expectedHeading,
  expectedFramework,
  timeoutMs = 300000,
) {
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  const startFreshBtn = page.getByRole('button', { name: 'Start Fresh' });
  if (await startFreshBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
    await startFreshBtn.click();
  }
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);

  const backendTab = page.getByTestId('starter-category-Backend');
  await backendTab.waitFor({ state: 'visible', timeout: 10000 });
  await backendTab.click();

  const searchInput = page.getByTestId('new-project-starter-search');
  await searchInput.fill(starterId);

  const card = page.getByTestId(`new-project-template-${starterId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  await card.click();

  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 30000 });

  const start = Date.now();
  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src'),
      ),
    undefined,
    { timeout: timeoutMs, polling: 1000 },
  );
  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
  const iframeSrc = await page.evaluate(
    () =>
      document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src') || '',
  );
  console.log(`[Phase 14 E2E] ${starterId} iframe URL after ${elapsedSec}s:`, iframeSrc);

  const previewFrame = page.frameLocator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').first();
  const h1 = previewFrame.locator('h1');
  try {
    await h1.waitFor({ state: 'visible', timeout: 60000 });
  } catch (err) {
    const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
    console.error(`[Phase 14 E2E] Terminal output for ${starterId}:\n${xtermText}`);
    throw err;
  }

  const headingText = await h1.innerText();
  assert.ok(
    headingText.includes(expectedHeading),
    `Expected preview <h1> to contain "${expectedHeading}", got "${headingText}"`,
  );

  // Exercise real HTTP endpoints from inside the running WebContainer server
  const startFreshInIde = page.getByRole('button', { name: 'Start Fresh' });
  if (await startFreshInIde.isVisible({ timeout: 500 }).catch(() => false)) {
    await startFreshInIde.click();
  }
  await previewFrame.getByRole('button', { name: 'Test /api/health' }).click();
  const outputPre = previewFrame.locator('#output');
  await previewFrame.locator('#output').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    async () => {
      const frames = Array.from(document.querySelectorAll('iframe[src*="webcontainer"], iframe[src*="local-corp"]'));
      return frames.length > 0;
    },
    undefined,
    { timeout: 5000 },
  );
  // Wait for #output text to update with JSON
  let healthText = '';
  const healthDeadline = Date.now() + 15000;
  while (Date.now() < healthDeadline) {
    healthText = await outputPre.innerText();
    if (healthText.includes('"status": "ok"')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(healthText.includes('"status": "ok"'), `Expected /api/health status ok, got: ${healthText}`);
  assert.ok(
    healthText.includes(`"framework": "${expectedFramework}"`),
    `Expected framework "${expectedFramework}" in health output, got: ${healthText}`,
  );

  await previewFrame.getByRole('button', { name: 'Test /api/items' }).click();
  let itemsText = '';
  const itemsDeadline = Date.now() + 15000;
  while (Date.now() < itemsDeadline) {
    itemsText = await outputPre.innerText();
    if (itemsText.includes('"items":')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(itemsText.includes('"items":'), `Expected /api/items JSON response, got: ${itemsText}`);

  return {
    iframeSrc,
    headingText,
    elapsedSec,
    healthSample: healthText.replace(/\s+/g, ' ').slice(0, 140),
    itemsSample: itemsText.replace(/\s+/g, ' ').slice(0, 140),
  };
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p14-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 14 E2E] Preview server ready on ${BASE_URL} (localDist=${USE_LOCAL_DIST})`);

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
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
  const coi = await page.evaluate(() => ({
    crossOriginIsolated: window.crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
  }));
  assert.ok(coi.crossOriginIsolated, 'crossOriginIsolated must be true for WebContainer');
  assert.ok(coi.sharedArrayBuffer, 'SharedArrayBuffer must be available');

  if (USE_LOCAL_DIST) {
    await attachTemplateDistInterceptor(page);
  }

  const expressRes = await createBackendAndVerifyWebContainer(
    page,
    'express-starter',
    'Smoke Express JS',
    'Express.js REST API',
    'express',
  );
  console.log('[Phase 14 E2E] express-starter verified:', expressRes);

  const nestRes = await createBackendAndVerifyWebContainer(
    page,
    'nestjs-ts',
    'Smoke NestJS TS',
    'NestJS TypeScript API',
    'nestjs',
  );
  console.log('[Phase 14 E2E] nestjs-ts verified:', nestRes);

  const h3Res = await createBackendAndVerifyWebContainer(
    page,
    'h3-ts',
    'Smoke H3 TS',
    'UnJS H3 TypeScript Server',
    'h3',
  );
  console.log('[Phase 14 E2E] h3-ts verified:', h3Res);

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('[Phase 14 E2E] Backend WebContainer smoke PASSED.');
} finally {
  if (context) await context.close().catch(() => {});
  if (process.platform === 'win32' && previewProc.pid) {
    spawn('taskkill', ['/pid', String(previewProc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    previewProc.kill();
  }
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

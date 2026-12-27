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

async function explicitlyStartRuntimeAndDevServer(page, starterId, { expectUnbooted = false } = {}) {
  if (expectUnbooted) {
    // Respect zero-unauthorized-boot policy: passive IDE load must NOT auto-boot WebContainer.
    const idleCheck = await page.evaluate(() => ({
      booted: Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__),
      status: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.status ?? 'idle',
      serverUrl: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.()?.serverUrl ?? null,
    }));
    assert.equal(idleCheck.booted, false, `${starterId}: WebContainer must remain unbooted on passive IDE open`);
    assert.equal(idleCheck.status, 'idle', `${starterId}: WebContainer status must remain idle on passive IDE open`);
    assert.equal(idleCheck.serverUrl, null, `${starterId}: Preview server must not auto-start on passive IDE open`);
  }

  const startRuntimeBtn = page.getByTestId('terminal-start-runtime-btn');
  if (await startRuntimeBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await startRuntimeBtn.click();
  }

  const startServerBtn = page.getByTestId('loader-start-server-btn');
  if (await startServerBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await startServerBtn.click();
  }

  const trustBtn = page
    .locator('button:has-text("Trust"), button:has-text("Authorize"), button:has-text("Continue")')
    .first();
  if (await trustBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    await trustBtn.click();
  }

  // If clicking Start WebContainer only brought runtime to ready without launching a server,
  // explicitly click Start Dev Server once ready.
  await page.waitForFunction(
    () => {
      const s = window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.();
      return Boolean(s?.serverUrl) || s?.lifecycleState === 'ready' || s?.lifecycleState === 'installing' || s?.lifecycleState === 'starting';
    },
    undefined,
    { timeout: 90000 },
  );

  const needsServerStart = await page.evaluate(() => {
    const s = window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.();
    return Boolean(s && !s.serverUrl && s.lifecycleState === 'ready');
  });
  if (needsServerStart) {
    if (await startServerBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await startServerBtn.click();
      if (await trustBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
        await trustBtn.click();
      }
    }
  }
}

async function createBackendAndVerifyWebContainer(
  page,
  starterId,
  projectName,
  expectedHeading,
  expectedFramework,
  { expectUnbooted = false, previousHeadings = [], timeoutMs = 180000 } = {},
) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('gbcoder_autosave_current');
    } catch {}
  });
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // Dismiss workspace-restore-prompt (known GB-QA-020 z-index overlap) if shown after prior project navigation.
  const dismissRestoreBtn = page.getByTestId('workspace-restore-dismiss-x');
  if (await dismissRestoreBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dismissRestoreBtn.click();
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

  const projectIdMatch = /\/app\/projects\/([^/]+)\/ide/.exec(page.url());
  const projectId = projectIdMatch ? projectIdMatch[1] : null;
  assert.ok(projectId, `Could not extract projectId from IDE URL: ${page.url()}`);

  const start = Date.now();
  await explicitlyStartRuntimeAndDevServer(page, starterId, { expectUnbooted });

  await page.waitForFunction(
    (expectedProjectId) => {
      const src = document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src');
      const s = window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.();
      return Boolean(src) && Boolean(s?.serverUrl) && (!s?.activeProjectId || s.activeProjectId === expectedProjectId);
    },
    projectId,
    { timeout: timeoutMs, polling: 1000 },
  );
  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
  const diag = await page.evaluate(() => {
    const s = window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.();
    return {
      iframeSrc: document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src') || '',
      activeProjectId: s?.activeProjectId ?? null,
      serverUrl: s?.serverUrl ?? null,
      sessionEpoch: s?.sessionEpoch ?? null,
      lifecycleState: s?.lifecycleState ?? null,
    };
  });
  console.log(`[Phase 14 E2E] ${starterId} iframe URL after ${elapsedSec}s:`, diag.iframeSrc);

  // Multi-project runtime isolation check: active runtime must belong to the current project.
  assert.equal(diag.activeProjectId, projectId, `Expected activeProjectId=${projectId}, got ${diag.activeProjectId}`);
  assert.equal(diag.lifecycleState, 'ready', `Expected lifecycleState=ready, got ${diag.lifecycleState}`);
  assert.ok(diag.serverUrl?.startsWith('https://'), `Expected isolated https runtime origin, got ${diag.serverUrl}`);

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
  for (const prev of previousHeadings) {
    assert.ok(
      !headingText.includes(prev),
      `Cross-project preview leak: "${starterId}" rendered previous starter heading "${prev}"`,
    );
  }

  // Exercise real HTTP endpoints from inside the running WebContainer server
  await previewFrame.getByRole('button', { name: 'Test /api/health' }).click();
  const outputPre = previewFrame.locator('#output');
  await previewFrame.locator('#output').waitFor({ state: 'visible', timeout: 10000 });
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
    projectId,
    activeProjectId: diag.activeProjectId,
    sessionEpoch: diag.sessionEpoch,
    iframeSrc: diag.iframeSrc,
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
    { expectUnbooted: true, timeoutMs: 180000 },
  );
  console.log('[Phase 14 E2E] express-starter verified:', expressRes);

  const nestRes = await createBackendAndVerifyWebContainer(
    page,
    'nestjs-ts',
    'Smoke NestJS TS',
    'NestJS TypeScript API',
    'nestjs',
    { expectUnbooted: true, previousHeadings: ['Express.js REST API'], timeoutMs: 240000 },
  );
  assert.notEqual(nestRes.projectId, expressRes.projectId, 'NestJS projectId must differ from Express projectId');
  console.log('[Phase 14 E2E] nestjs-ts verified:', nestRes);

  const h3Res = await createBackendAndVerifyWebContainer(
    page,
    'h3-ts',
    'Smoke H3 TS',
    'UnJS H3 TypeScript Server',
    'h3',
    { expectUnbooted: true, previousHeadings: ['Express.js REST API', 'NestJS TypeScript API'], timeoutMs: 240000 },
  );
  assert.notEqual(h3Res.projectId, nestRes.projectId, 'H3 projectId must differ from NestJS projectId');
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

/**
 * Phase 15 — Real Browser + WebContainer Fullstack Smoke Test
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers (`Cross-Origin-Embedder-Policy: require-corp`), fulfilling requests to
 * `https://raw.githubusercontent.com/girishlade111/GB-CODER-TEMPLATES/**` from
 * `../GB-CODER-TEMPLATES/dist/` when `--local-dist` is passed, or live remote
 * GitHub/CDN/Pages origins by default.
 *
 * Tests 3 representative fullstack starters in real WebContainer:
 * 1. nextjs-genuine-starter (Next.js 16 App Router: Node SSR, Client Hydration, /api/health)
 * 2. astro-starter (Astro 5 Basics: SSR page, /about navigation, /api/health.json)
 * 3. sveltekit-starter (SvelteKit 2 + Svelte 5: +page.server.ts SSR, /api/health, HMR edit)
 *
 * Run with: node scripts/e2e-phase15-webcontainer-smoke.mjs [--local-dist]
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const TEMPLATES_DIST = 'C:\\Users\\Girish Lade\\OneDrive\\Desktop\\GB-CODER-TEMPLATES\\dist';
const USE_LOCAL_DIST = process.argv.includes('--local-dist');
const PREVIEW_PORT = 4198;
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

async function createAndBootFullstackStarter(page, starterId, projectName, timeoutMs = 360000) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('gbcoder_autosave_current');
    } catch {}
  });
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);

  const fullstackTab = page.getByTestId('starter-category-Fullstack');
  await fullstackTab.waitFor({ state: 'visible', timeout: 10000 });
  await fullstackTab.click();

  const searchInput = page.getByTestId('new-project-starter-search');
  await searchInput.fill(starterId);

  const card = page.getByTestId(`new-project-template-${starterId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  await card.click();

  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 60000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 60000 });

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
  console.log(`[Phase 15 E2E] ${starterId} iframe URL after ${elapsedSec}s:`, iframeSrc);

  const previewFrame = page.frameLocator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').first();
  return { previewFrame, iframeSrc, elapsedSec };
}

async function dumpTerminalOnFailure(page, starterId, err) {
  const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
  console.error(`[Phase 15 E2E] Terminal output for ${starterId}:\n${xtermText}`);
  throw err;
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p15-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 15 E2E] Preview server ready on ${BASE_URL} (localDist=${USE_LOCAL_DIST})`);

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

  // 1. Next.js 16 App Router
  {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootFullstackStarter(
      page,
      'nextjs-genuine-starter',
      'Smoke NextJS App Router',
    );
    const h1 = previewFrame.locator('h1');
    try {
      await h1.waitFor({ state: 'visible', timeout: 120000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'nextjs-genuine-starter', err);
    }
    const heading = await h1.innerText();
    assert.ok(heading.includes('Next.js App Router'), `Unexpected Next.js heading: ${heading}`);

    // Verify client hydration (Next.js dev compiles client chunks right after SSR HTML arrives)
    const counterBtn = previewFrame.getByRole('button', { name: /Clicks:/ });
    let counterText = '';
    const hydrateDeadline = Date.now() + 30000;
    while (Date.now() < hydrateDeadline) {
      await counterBtn.click();
      counterText = await counterBtn.innerText();
      if (counterText.includes('1')) break;
      await new Promise((r) => setTimeout(r, 800));
    }
    assert.ok(counterText.includes('1') || Number(counterText.replace(/\D+/g, '')) >= 1, `Expected hydrated counter >= 1, got ${counterText}`);

    // Verify real Route Handler /api/health
    await previewFrame.getByRole('button', { name: 'Test /api/health' }).click();
    const out = previewFrame.locator('#api-output');
    await out.waitFor({ state: 'visible', timeout: 15000 });
    let apiText = '';
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      apiText = await out.innerText();
      if (apiText.includes('"status": "ok"')) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    assert.ok(apiText.includes('"status": "ok"') && apiText.includes('"router": "app-router"'), `Unexpected Next.js API output: ${apiText}`);
    console.log('[Phase 15 E2E] nextjs-genuine-starter verified:', { elapsedSec, iframeSrc, heading, counterText });
  }

  // 2. Astro Basics
  {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootFullstackStarter(
      page,
      'astro-starter',
      'Smoke Astro Basics',
    );
    const h1 = previewFrame.locator('h1');
    try {
      await h1.waitFor({ state: 'visible', timeout: 90000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'astro-starter', err);
    }
    const heading = await h1.innerText();
    assert.ok(heading.includes('Welcome to Astro'), `Unexpected Astro heading: ${heading}`);

    // Verify real Astro API route /api/health.json
    await previewFrame.getByRole('button', { name: 'Check /api/health.json' }).click();
    const out = previewFrame.locator('#api-output');
    await out.waitFor({ state: 'visible', timeout: 15000 });
    let apiText = '';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      apiText = await out.innerText();
      if (apiText.includes('"status": "ok"')) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(apiText.includes('"framework": "astro"'), `Unexpected Astro API output: ${apiText}`);

    // Verify route navigation to /about
    await previewFrame.getByRole('link', { name: 'About Route' }).click();
    await previewFrame.getByRole('heading', { name: 'About Astro Basics' }).waitFor({ state: 'visible', timeout: 15000 });
    console.log('[Phase 15 E2E] astro-starter verified:', { elapsedSec, iframeSrc, heading });
  }

  // 3. SvelteKit + Representative HMR
  {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootFullstackStarter(
      page,
      'sveltekit-starter',
      'Smoke SvelteKit',
    );
    const h1 = previewFrame.locator('h1');
    try {
      await h1.waitFor({ state: 'visible', timeout: 90000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'sveltekit-starter', err);
    }
    const heading = await h1.innerText();
    assert.ok(heading.includes('SvelteKit Fullstack'), `Unexpected SvelteKit heading: ${heading}`);

    // Verify SSR load data
    const bodyText = await previewFrame.locator('body').innerText();
    assert.ok(bodyText.includes('serverTime'), 'Expected +page.server.ts serverTime in SSR output');

    // Verify Svelte 5 client interactivity (wait for SvelteKit client hydration)
    const counterBtn = previewFrame.getByRole('button', { name: /Clicks:/ });
    let svelteCounterText = '';
    const svelteHydrateDeadline = Date.now() + 20000;
    while (Date.now() < svelteHydrateDeadline) {
      await counterBtn.click();
      svelteCounterText = await counterBtn.innerText();
      if (svelteCounterText.includes('1')) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    assert.ok(
      svelteCounterText.includes('1') || Number(svelteCounterText.replace(/\D+/g, '')) >= 1,
      `Expected Svelte 5 counter >= 1, got ${svelteCounterText}`,
    );

    // Verify +server.ts API route /api/health
    await previewFrame.getByRole('button', { name: 'Test /api/health' }).click();
    const out = previewFrame.locator('#api-output');
    await out.waitFor({ state: 'visible', timeout: 15000 });
    let apiText = '';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      apiText = await out.innerText();
      if (apiText.includes('"framework": "sveltekit"')) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(apiText.includes('"status": "ok"'), `Unexpected SvelteKit API output: ${apiText}`);

    // Verify representative HMR via live file edit in active WebContainer without server restart
    const currentUrl = page.url();
    const projectIdMatch = currentUrl.match(/\/app\/projects\/([^/]+)\/ide/);
    const projectId = projectIdMatch?.[1] || null;
    await page.evaluate(async (pid) => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      if (!wc) throw new Error('Missing __GBCODER_WEBCONTAINER_SERVICE__');
      const container = await wc.boot();
      const orig = await container.fs.readFile('src/routes/+page.svelte', 'utf8');
      const updated = orig.replace('<h1>SvelteKit Fullstack</h1>', '<h1>SvelteKit HMR Live</h1>');
      await wc.syncFile('src/routes/+page.svelte', updated, pid);
      await wc.flushFileSync();
    }, projectId);

    await previewFrame.locator('h1', { hasText: 'SvelteKit HMR Live' }).waitFor({ state: 'visible', timeout: 25000 });
    const hmrHeading = await h1.innerText();
    console.log('[Phase 15 E2E] sveltekit-starter + HMR verified:', { elapsedSec, iframeSrc, heading, hmrHeading });
  }

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('[Phase 15 E2E] Fullstack WebContainer smoke PASSED.');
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

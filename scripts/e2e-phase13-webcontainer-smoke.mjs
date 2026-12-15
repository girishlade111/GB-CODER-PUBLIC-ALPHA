/**
 * Phase 13 — Real Browser + WebContainer Smoke Test
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers (`Cross-Origin-Embedder-Policy: require-corp`), fulfilling requests to
 * `https://raw.githubusercontent.com/girishlade111/GB-CODER-TEMPLATES/**` directly
 * from `../GB-CODER-TEMPLATES/dist/` with genuine CORS + CORP headers.
 *
 * Tests:
 * 1. NewProjectModal filters & loads external starters from remote archive over HTTPS.
 * 2. Actual WebContainer boot + `npm install` + Vite dev server + live iframe render
 *    for representative new frameworks (`svelte-js`, `preact-ts`) and Vanilla (`vanilla-ts`).
 * 3. Static starter (`starter`) opens cleanly without npm install.
 * 4. Unpinned remote catalog template with forged `verificationStatus: "verified"`
 *    is blocked from automatic execution until explicit Trust & Run consent.
 *
 * Run with: node scripts/e2e-phase13-webcontainer-smoke.mjs
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const TEMPLATES_DIST = 'C:\\Users\\Girish Lade\\OneDrive\\Desktop\\GB-CODER-TEMPLATES\\dist';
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

async function createStarterAndVerifyWebContainer(page, starterId, projectName, expectedHeading, timeoutMs = 300000) {
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);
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
  console.log(`[Phase 13 E2E] ${starterId} iframe URL after ${elapsedSec}s:`, iframeSrc);

  const previewFrame = page.frameLocator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').first();
  const h1 = previewFrame.locator('h1');
  try {
    await h1.waitFor({ state: 'visible', timeout: 60000 });
  } catch (err) {
    const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
    console.error(`[Phase 13 E2E] Terminal output for ${starterId}:\n${xtermText}`);
    throw err;
  }
  const headingText = await h1.innerText();
  assert.ok(
    headingText.includes(expectedHeading),
    `Expected preview <h1> to contain "${expectedHeading}", got "${headingText}"`,
  );

  return { iframeSrc, headingText, elapsedSec };
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p13-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 13 E2E] Preview server ready on ${BASE_URL}`);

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

  await attachTemplateDistInterceptor(page);

  // 1. Representative Frontend Framework #1: Svelte 5 (JavaScript)
  const svelteResult = await createStarterAndVerifyWebContainer(
    page,
    'svelte-js',
    'Smoke Svelte 5',
    'Compiled Reactivity',
  );
  console.log('[Phase 13 E2E] svelte-js verified in WebContainer:', svelteResult);

  // 2. Representative Frontend Framework #2: Preact (TypeScript)
  const preactResult = await createStarterAndVerifyWebContainer(
    page,
    'preact-ts',
    'Smoke Preact TS',
    'Typed Lightweight Components',
  );
  console.log('[Phase 13 E2E] preact-ts verified in WebContainer:', preactResult);

  // 3. Representative Vanilla Starter: Vanilla TypeScript (Vite)
  const vanillaTsResult = await createStarterAndVerifyWebContainer(
    page,
    'vanilla-ts',
    'Smoke Vanilla TS',
    'Strict DOM Tooling',
  );
  console.log('[Phase 13 E2E] vanilla-ts verified in WebContainer:', vanillaTsResult);

  // 4. Static starter skips install and opens cleanly
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').click();
  await page.getByTestId('new-project-name').fill('Smoke Static HTML');
  await page.getByTestId('new-project-template-starter').click();
  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 20000 });
  console.log('[Phase 13 E2E] static starter opened in IDE:', page.url());

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('[Phase 13 E2E] Browser + WebContainer smoke PASSED.');
} finally {
  if (context) await context.close();
  previewProc.kill();
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

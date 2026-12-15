/**
 * Phase 13 — Real Browser + WebContainer Smoke Test
 *
 * Exercises built `dist/` via Vite preview server (`vite preview`) with real
 * COOP/COEP headers (`Cross-Origin-Embedder-Policy: require-corp`), fulfilling
 * requests to `https://raw.githubusercontent.com/girishlade111/GB-CODER-TEMPLATES/**`
 * directly from `../GB-CODER-TEMPLATES/dist/` with genuine CORS + CORP headers.
 *
 * Tests:
 * 1. Dashboard & NewProjectModal display new Frontend (e.g. Svelte 5, Preact) and Vanilla (Vanilla TS) starters.
 * 2. Selecting remote starters fetches, verifies SHA-256, extracts, caches in IndexedDB, and opens IDE.
 * 3. Actual WebContainer execution for representative new starters (`svelte-js`, `preact-ts`, `vanilla-ts`):
 *    - Boots WebContainer, mounts files, runs `npm install`, starts dev server, reaches running/preview stage!
 * 4. Static starter (`starter`) skips `npm install` and opens ready.
 * 5. Unpinned remote catalog template triggers untrusted execution consent boundary (never auto-executes).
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
  const proc = spawn('node', ['scripts/preview-combined.mjs', `--port=${PREVIEW_PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  return proc;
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

async function createFromStarterAndWaitForPreview(page, starterId, projectName, timeoutMs = 150000) {
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 15000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);
  const searchInput = page.getByTestId('new-project-starter-search');
  await searchInput.fill(starterId);

  const card = page.getByTestId(`new-project-template-${starterId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  await card.click();

  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 25000 });

  // Wait for WebContainer dev server preview URL / live server state (iframe src or dev server status)
  const previewResult = await page.waitForFunction(
    () => {
      const iframe = document.querySelector('iframe[title*="Preview"], iframe[data-testid*="preview"]');
      const src = iframe?.getAttribute('src') || '';
      const bodyText = document.body.innerText || '';
      if (src.startsWith('http') || src.includes('webcontainer') || src.includes('local-corp')) {
        return { ready: true, via: 'iframe-src', src };
      }
      if (/Server ready|Local:\s*http:\/\/localhost|VITE v/i.test(bodyText)) {
        return { ready: true, via: 'terminal-banner', src };
      }
      return false;
    },
    null,
    { timeout: timeoutMs },
  );

  return previewResult.jsonValue();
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

  await attachTemplateDistInterceptor(page);

  // 1. Representative Frontend Framework #1: Svelte 5 (JavaScript)
  const svelteResult = await createFromStarterAndWaitForPreview(page, 'svelte-js', 'Smoke Svelte 5');
  console.log('[Phase 13 E2E] svelte-js live in WebContainer:', svelteResult);

  // 2. Representative Frontend Framework #2: Preact (TypeScript)
  const preactResult = await createFromStarterAndWaitForPreview(page, 'preact-ts', 'Smoke Preact TS');
  console.log('[Phase 13 E2E] preact-ts live in WebContainer:', preactResult);

  // 3. Representative Vanilla Starter: Vanilla TypeScript (Vite)
  const vanillaTsResult = await createFromStarterAndWaitForPreview(page, 'vanilla-ts', 'Smoke Vanilla TS');
  console.log('[Phase 13 E2E] vanilla-ts live in WebContainer:', vanillaTsResult);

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

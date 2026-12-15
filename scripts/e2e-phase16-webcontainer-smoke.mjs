/**
 * Phase 16 — Real Browser + WebContainer Docs/Blogs/Slides Smoke Test
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers, fulfilling GitHub raw URLs from `../GB-CODER-TEMPLATES/dist/` when
 * `--local-dist` is passed, or using real remote GitHub/CDN/Pages delivery
 * by default in a fresh isolated Chromium browser context.
 *
 * Tests 3 representative Phase 16 starters:
 * 1. docusaurus-starter (Documentation rendering, /docs/intro navigation, MDX React counter)
 * 2. slidev-starter (Slidev Markdown deck, slide navigation, Vue 3 <Counter /> slide)
 * 3. astro-starlight (Starlight docs splash, sidebar navigation, live HMR edit)
 *
 * Run with: node scripts/e2e-phase16-webcontainer-smoke.mjs [--local-dist] [--only=id1,id2]
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const TEMPLATES_DIST = 'C:\\Users\\Girish Lade\\OneDrive\\Desktop\\GB-CODER-TEMPLATES\\dist';
const USE_LOCAL_DIST = process.argv.includes('--local-dist');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY_SET = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean)) : null;
const shouldRun = (id) => !ONLY_SET || ONLY_SET.has(id);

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

async function createAndBootStarter(page, starterId, projectName, timeoutMs = 420000) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('gbcoder_autosave_current');
    } catch {}
  });
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);

  const docsTab = page.getByTestId('starter-category-Docs/Blogs/Slides');
  await docsTab.waitFor({ state: 'visible', timeout: 10000 });
  await docsTab.click();

  const searchInput = page.getByTestId('new-project-starter-search');
  await searchInput.fill(starterId);

  const card = page.getByTestId(`new-project-template-${starterId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  await card.click();

  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 90000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 60000 });

  const start = Date.now();
  try {
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src'),
        ),
      undefined,
      { timeout: timeoutMs, polling: 1000 },
    );
  } catch (err) {
    await dumpTerminalOnFailure(page, starterId, err);
  }
  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
  const iframeSrc = await page.evaluate(
    () =>
      document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src') || '',
  );
  console.log(`[Phase 16 E2E] ${starterId} iframe URL after ${elapsedSec}s:`, iframeSrc);

  const previewFrame = page.frameLocator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').first();
  return { previewFrame, iframeSrc, elapsedSec };
}

async function dumpTerminalOnFailure(page, starterId, err) {
  const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
  console.error(`[Phase 16 E2E] Terminal output for ${starterId}:\n${xtermText}`);
  throw err;
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p16-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 16 E2E] Preview server ready on ${BASE_URL} (localDist=${USE_LOCAL_DIST})`);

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

  // 1. Docusaurus
  if (shouldRun('docusaurus-starter')) {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootStarter(
      page,
      'docusaurus-starter',
      'Smoke Docusaurus Docs',
    );
    const h1 = previewFrame.locator('h1');
    try {
      await h1.waitFor({ state: 'visible', timeout: 150000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'docusaurus-starter', err);
    }
    const homeHeading = await h1.innerText();
    assert.ok(homeHeading.includes('Docusaurus Documentation'), `Unexpected Docusaurus heading: ${homeHeading}`);

    await previewFrame.getByRole('link', { name: 'Read the Docs' }).click();
    await previewFrame.getByRole('heading', { name: 'Introduction' }).waitFor({ state: 'visible', timeout: 25000 });

    // Navigate through Docusaurus doc pagination (works in both responsive split-pane and wide desktop sidebars)
    await previewFrame.locator('a.pagination-nav__link[href="/docs/guides/getting-started"]').click();
    await previewFrame.getByRole('heading', { name: 'Getting Started' }).waitFor({ state: 'visible', timeout: 25000 });
    await previewFrame.locator('a.pagination-nav__link[href="/docs/guides/mdx-components"]').click();

    const mdxBtn = previewFrame.getByRole('button', { name: 'Increment' });
    await mdxBtn.waitFor({ state: 'visible', timeout: 25000 });
    await mdxBtn.click();
    const bodyText = await previewFrame.locator('body').innerText();
    assert.ok(bodyText.includes('Interactive MDX counter state: 1'), `MDX counter failed: ${bodyText}`);

    console.log('[Phase 16 E2E] docusaurus-starter verified:', { elapsedSec, iframeSrc, homeHeading });
  }

  // 2. Slidev
  if (shouldRun('slidev-starter')) {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootStarter(
      page,
      'slidev-starter',
      'Smoke Slidev Deck',
    );
    const slide1Heading = previewFrame.getByRole('heading', { name: 'Slidev Presentation Starter' });
    try {
      await slide1Heading.waitFor({ state: 'visible', timeout: 150000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'slidev-starter', err);
    }

    // Click empty slide surface once: focuses cross-origin WebContainer iframe AND advances Slide 1 -> Slide 2
    await previewFrame.locator('#page-root, body').first().click({ position: { x: 40, y: 40 } });
    const slide2Heading = previewFrame.getByRole('heading', { name: 'Interactive Vue Inside Slides' });
    await slide2Heading.waitFor({ state: 'visible', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 900));

    const counterBtn = previewFrame.getByRole('button', { name: '+1' });
    await counterBtn.waitFor({ state: 'visible', timeout: 15000 });
    await counterBtn.click();
    const slide2Text = await previewFrame.locator('body').innerText();
    assert.ok(slide2Text.includes('Slide counter: 3'), `Expected Slidev Vue counter=3, got: ${slide2Text}`);

    // Advance Slide 2 -> Slide 3 via Slidev's accessible "Go to next slide" control
    await previewFrame.getByRole('button', { name: 'Go to next slide' }).click({ force: true });
    await previewFrame.getByRole('heading', { name: /Code Examples/ }).waitFor({ state: 'visible', timeout: 25000 });

    console.log('[Phase 16 E2E] slidev-starter verified:', { elapsedSec, iframeSrc });
  }

  // 3. Astro Starlight + HMR
  if (shouldRun('astro-starlight')) {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootStarter(
      page,
      'astro-starlight',
      'Smoke Astro Starlight',
    );
    const h1 = previewFrame.locator('h1#_top');
    try {
      await h1.waitFor({ state: 'visible', timeout: 120000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'astro-starlight', err);
    }
    const heroHeading = await h1.innerText();
    assert.ok(heroHeading.includes('Starlight Documentation'), `Unexpected Starlight heading: ${heroHeading}`);

    await previewFrame.getByRole('link', { name: 'Getting Started' }).first().click();
    await previewFrame.getByRole('heading', { name: 'Getting Started' }).waitFor({ state: 'visible', timeout: 25000 });

    // Live HMR edit on src/content/docs/guides/getting-started.md without server restart
    const currentUrl = page.url();
    const projectIdMatch = currentUrl.match(/\/app\/projects\/([^/]+)\/ide/);
    const projectId = projectIdMatch?.[1] || null;
    await page.evaluate(async (pid) => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      if (!wc) throw new Error('Missing __GBCODER_WEBCONTAINER_SERVICE__');
      const container = await wc.boot();
      const orig = await container.fs.readFile('src/content/docs/guides/getting-started.md', 'utf8');
      const updated = orig.replace('title: Getting Started', 'title: Starlight HMR Live');
      await wc.syncFile('src/content/docs/guides/getting-started.md', updated, pid);
      await wc.flushFileSync();
    }, projectId);

    await previewFrame.getByRole('heading', { name: 'Starlight HMR Live' }).waitFor({ state: 'visible', timeout: 30000 });
    console.log('[Phase 16 E2E] astro-starlight + HMR verified:', { elapsedSec, iframeSrc, heroHeading });
  }

  // Slidev requests screen WakeLock inside preview iframe; sandbox Permissions-Policy intentionally blocks WakeLock without breaking deck navigation.
  const unexpectedErrors = pageErrors.filter(
    (msg) => !msg.includes("Failed to execute 'request' on 'WakeLock'"),
  );
  assert.equal(unexpectedErrors.length, 0, `Unexpected page errors: ${unexpectedErrors.join(' | ')}`);
  if (pageErrors.length > unexpectedErrors.length) {
    console.log('[Phase 16 E2E] Ignored expected iframe sandbox WakeLock policy block.');
  }
  console.log('[Phase 16 E2E] Docs/Blogs/Slides WebContainer smoke PASSED.');
} finally {
  if (context) {
    await context.close().catch(() => {});
  }
  previewProc.kill();
  rmSync(userDataDir, { recursive: true, force: true });
}

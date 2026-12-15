/**
 * Phase 17 — Real Browser + WebContainer Creative & Animation Smoke Test
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers. Uses real remote GitHub/CDN/Pages delivery by default (fresh browser
 * remote delivery) or `--local-dist` when explicitly requested.
 *
 * Tests 3 representative Phase 17 starters in real WebContainer:
 * 1. tresjs-vue (TresJS 3D scene rendering / WebGL fallback, interactive shape toggle, live HMR edit)
 * 2. remotion-react-ts (Remotion <Player> composition, scene jumps, local SVG media asset, runtime note)
 * 3. gsap-react (GSAP timeline + stagger render, replay/reverse controls, live HMR edit)
 *
 * Run with: node scripts/e2e-phase17-webcontainer-smoke.mjs [--local-dist] [--only=id1,id2]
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
const ONLY_SET = onlyArg
  ? new Set(onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean))
  : null;
const shouldRun = (id) => !ONLY_SET || ONLY_SET.has(id);

const PREVIEW_PORT = 4201;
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

async function dumpTerminalOnFailure(page, starterId, err) {
  const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
  console.error(`[Phase 17 E2E] Terminal output for ${starterId}:\n${xtermText}`);
  try {
    const frames = page.frames();
    for (const f of frames) {
      if (f.url().includes('webcontainer') || f.url().includes('local-corp')) {
        const bodyHtml = await f.evaluate(() => document.body?.innerHTML?.slice(0, 1200) || '');
        console.error(`[Phase 17 E2E] Frame ${f.url()} body:\n${bodyHtml}`);
      }
    }
  } catch {}
  throw err;
}

async function createAndBootCreativeStarter(page, starterId, projectName, timeoutMs = 420000) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('gbcoder_autosave_current');
    } catch {}
  });
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);

  const creativeTab = page.getByTestId('starter-category-Creative');
  await creativeTab.waitFor({ state: 'visible', timeout: 10000 });
  await creativeTab.click();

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
  console.log(`[Phase 17 E2E] ${starterId} iframe URL after ${elapsedSec}s:`, iframeSrc);

  const previewFrame = page.frameLocator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').first();
  return { previewFrame, iframeSrc, elapsedSec };
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p17-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 17 E2E] Preview server ready on ${BASE_URL} (localDist=${USE_LOCAL_DIST})`);

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: 'chromium',
    args: [
      '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
      '--enable-webgl',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });
  const page = context.pages()[0] || (await context.newPage());

  const pageErrors = [];
  page.on('pageerror', (err) => {
    console.error('[Phase 17 E2E] pageerror:', err.message);
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      console.error('[Phase 17 E2E] console.error:', msg.text());
    }
  });

  const remoteZipRequests = [];
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('GB-CODER-TEMPLATES') && url.endsWith('.zip')) {
      remoteZipRequests.push({ url, status: res.status() });
    }
  });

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

  // 1. TresJS (Vue 3 + Three.js) + 3D canvas + HMR
  if (shouldRun('tresjs-vue')) {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootCreativeStarter(
      page,
      'tresjs-vue',
      'Smoke TresJS Studio',
    );
    const h1 = previewFrame.locator('h1');
    try {
      await h1.waitFor({ state: 'visible', timeout: 180000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'tresjs-vue', err);
    }
    const heading = await h1.innerText();
    assert.ok(heading.includes('Interactive 3D Scene Studio'), `Unexpected TresJS heading: ${heading}`);

    const canvasCount = await previewFrame.locator('canvas').count();
    const fallbackCount = await previewFrame.getByTestId('webgl-fallback').count();
    assert.ok(canvasCount > 0 || fallbackCount > 0, 'Expected WebGL canvas or graceful fallback');
    if (canvasCount > 0) {
      const box = await previewFrame.locator('canvas').first().boundingBox();
      assert.ok(box && box.width > 100 && box.height > 100, `Canvas dimensions invalid: ${JSON.stringify(box)}`);
    }

    await previewFrame.getByTestId('shape-icosahedron').click();
    await previewFrame.getByTestId('toggle-wireframe').click();
    const wireframeLabel = await previewFrame.getByTestId('toggle-wireframe').innerText();
    assert.ok(wireframeLabel.includes('Wireframe: On'), `Wireframe toggle failed: ${wireframeLabel}`);

    // Live HMR edit on src/App.vue
    const projectId = page.url().match(/\/app\/projects\/([^/]+)\/ide/)?.[1] || null;
    await page.evaluate(async (pid) => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      if (!wc) throw new Error('Missing __GBCODER_WEBCONTAINER_SERVICE__');
      const container = await wc.boot();
      const orig = await container.fs.readFile('src/App.vue', 'utf8');
      const updated = orig.replace('Interactive 3D Scene Studio', 'TresJS HMR Live Studio');
      await wc.syncFile('src/App.vue', updated, pid);
      await wc.flushFileSync();
    }, projectId);

    await previewFrame.getByRole('heading', { name: 'TresJS HMR Live Studio' }).waitFor({ state: 'visible', timeout: 35000 });
    console.log('[Phase 17 E2E] tresjs-vue + 3D + HMR verified:', { elapsedSec, iframeSrc, canvasCount, fallbackCount });
  }

  // 2. Remotion (React + TypeScript) + composition preview + local asset
  if (shouldRun('remotion-react-ts')) {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootCreativeStarter(
      page,
      'remotion-react-ts',
      'Smoke Remotion Studio',
    );
    const h1 = previewFrame.getByRole('heading', { name: 'Composition Timeline Studio' });
    try {
      await h1.waitFor({ state: 'visible', timeout: 180000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'remotion-react-ts', err);
    }

    const introText = await previewFrame.locator('body').innerText();
    assert.ok(introText.includes('Programmatic Motion in React'), `Missing Remotion intro text: ${introText}`);
    const badgeImg = previewFrame.locator('img[alt="Remotion composition emblem"]');
    await badgeImg.waitFor({ state: 'visible', timeout: 25000 });
    await badgeImg.evaluate(
      (el) =>
        new Promise((resolve) => {
          if (el.complete) return resolve(true);
          el.addEventListener('load', () => resolve(true), { once: true });
          el.addEventListener('error', () => resolve(false), { once: true });
          setTimeout(() => resolve(el.complete), 10000);
        }),
    );
    const imgInfo = await badgeImg.evaluate((el) => ({
      src: el.src,
      complete: el.complete,
      naturalWidth: el.naturalWidth,
      naturalHeight: el.naturalHeight,
    }));
    assert.ok(imgInfo.naturalWidth > 0, `Expected local SVG brand-badge.svg asset to load: ${JSON.stringify(imgInfo)}`);

    await previewFrame.getByTestId('scene-timeline').click();
    await previewFrame.getByText('SEQUENCE 02 : TIMELINE & STAGGER').waitFor({ state: 'visible', timeout: 20000 });

    await previewFrame.getByTestId('scene-media').click();
    await previewFrame.getByText('SEQUENCE 03 : LOCAL ASSET COMPOSITION').waitFor({ state: 'visible', timeout: 20000 });

    const noteText = await previewFrame.getByTestId('remotion-runtime-note').innerText();
    assert.ok(noteText.includes('@remotion/player'), 'Expected honest Remotion browser preview disclaimer');

    console.log('[Phase 17 E2E] remotion-react-ts verified:', { elapsedSec, iframeSrc, imgInfo });
  }

  // 3. GSAP + React + animation + HMR
  if (shouldRun('gsap-react')) {
    const { previewFrame, elapsedSec, iframeSrc } = await createAndBootCreativeStarter(
      page,
      'gsap-react',
      'Smoke GSAP React',
    );
    const h1 = previewFrame.getByRole('heading', { name: 'Motion Choreography Starter' });
    try {
      await h1.waitFor({ state: 'visible', timeout: 180000 });
    } catch (err) {
      await dumpTerminalOnFailure(page, 'gsap-react', err);
    }

    await new Promise((r) => setTimeout(r, 1200));
    await previewFrame.getByTestId('gsap-reverse').click();
    const stateText = await previewFrame.getByTestId('gsap-state').innerText();
    assert.ok(stateText.includes('State: reversed'), `Expected GSAP reversed state, got: ${stateText}`);

    await previewFrame.getByTestId('gsap-replay').click();
    const replayedText = await previewFrame.getByTestId('gsap-state').innerText();
    assert.ok(replayedText.includes('State: playing'), `Expected GSAP playing state, got: ${replayedText}`);

    // Live HMR edit on src/App.tsx
    const projectId = page.url().match(/\/app\/projects\/([^/]+)\/ide/)?.[1] || null;
    await page.evaluate(async (pid) => {
      const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
      if (!wc) throw new Error('Missing __GBCODER_WEBCONTAINER_SERVICE__');
      const container = await wc.boot();
      const orig = await container.fs.readFile('src/App.tsx', 'utf8');
      const updated = orig.replace('Motion Choreography Starter', 'GSAP HMR Live Studio');
      await wc.syncFile('src/App.tsx', updated, pid);
      await wc.flushFileSync();
    }, projectId);

    await previewFrame.getByRole('heading', { name: 'GSAP HMR Live Studio' }).waitFor({ state: 'visible', timeout: 35000 });
    console.log('[Phase 17 E2E] gsap-react + HMR verified:', { elapsedSec, iframeSrc });
  }

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('[Phase 17 E2E] Remote ZIP requests observed:', remoteZipRequests);
  console.log('[Phase 17 E2E] Creative WebContainer smoke PASSED.');
} finally {
  if (context) {
    await context.close().catch(() => {});
  }
  previewProc.kill();
  rmSync(userDataDir, { recursive: true, force: true });
}

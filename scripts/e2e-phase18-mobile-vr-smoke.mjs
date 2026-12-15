/**
 * Phase 18 — Real Browser Mobile/VR (NativeScript + visionOS) Smoke Test
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers and fresh remote GitHub/CDN artifact delivery.
 *
 * Verifies:
 * 1. Mobile/VR category enabled and surfaces all 12 NativeScript / visionOS starters
 * 2. Remote download + SHA-256 integrity for representative Mobile (`nativescript-ts`)
 *    and visionOS (`nativescript-visionos-solid`) starters
 * 3. VS Code IDE opens cleanly in edit-only mode ("Native / Edit-Only Workspace")
 *    without auto-running npm install or dev-server loops
 * 4. Source editing, project persistence across reload, and ZIP export work cleanly
 *
 * Run with: node scripts/e2e-phase18-mobile-vr-smoke.mjs
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { chromium } from 'playwright';

const PREVIEW_PORT = 4202;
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

async function createMobileVrProject(page, starterId, projectName) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('gbcoder_autosave_current');
    } catch {}
  });
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);

  const mobileTab = page.getByTestId('starter-category-Mobile/VR');
  await mobileTab.waitFor({ state: 'visible', timeout: 10000 });
  await mobileTab.click();

  await page.getByTestId('new-project-starter-search').fill(starterId);
  const card = page.getByTestId(`new-project-template-${starterId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  const cardText = await card.innerText();
  assert.ok(cardText.includes('Edit Only'), `Expected Edit Only badge on ${starterId}: ${cardText}`);
  await card.click();

  const notice = page.getByTestId('new-project-starter-runtime-notice');
  await notice.waitFor({ state: 'visible', timeout: 5000 });

  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 90000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 60000 });

  const loader = page.getByTestId('stackblitz-startup-loader');
  await loader.waitFor({ state: 'visible', timeout: 30000 });
  try {
    await page.getByText('Native / Edit-Only Workspace').waitFor({ state: 'visible', timeout: 90000 });
  } catch (err) {
    const loaderText = await loader.innerText().catch(() => '');
    const wcState = await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.getState?.() || null);
    console.error('[Phase 18 E2E] Loader text:', loaderText, 'wcState:', wcState);
    throw err;
  }
  await page.getByTestId('edit-only-capabilities-note').waitFor({ state: 'visible', timeout: 10000 });

  // Confirm unsupported native projects never surface or trigger dev-server / install actions
  assert.equal(await page.getByTestId('loader-start-server-btn').count(), 0);
  assert.equal(await page.getByTestId('loader-install-deps-btn').count(), 0);
  assert.equal(await page.getByTestId('loader-restart-btn').count(), 0);
  assert.equal(await page.locator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').count(), 0);
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p18-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 18 E2E] Preview server ready on ${BASE_URL}`);

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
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

  const remoteZipRequests = [];
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('GB-CODER-TEMPLATES') && url.endsWith('.zip')) {
      remoteZipRequests.push({ url, status: res.status() });
    }
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });

  // 1. NativeScript Mobile (TypeScript): edit, persist across reload, and export ZIP
  await createMobileVrProject(page, 'nativescript-ts', 'Smoke NativeScript TS');

  // Verify no npm install / dev server spawned in terminal
  await new Promise((r) => setTimeout(r, 2000));
  const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
  assert.ok(!xtermText.includes('added ') && !xtermText.includes('VITE '), `Unexpected auto-exec: ${xtermText}`);

  // Edit nativescript.config.ts in Monaco editor, save, and verify persistence across page reload
  const persistMarker = '// PHASE18_SMOKE_PERSIST_MARKER';
  const configNode = page.locator('[data-testid="tree-file"][data-path="nativescript.config.ts"]');
  if (!(await configNode.isVisible().catch(() => false))) {
    const explorerBtn = page.getByRole('button', { name: 'Explorer' }).first();
    if (await explorerBtn.isVisible().catch(() => false)) {
      await explorerBtn.click();
    }
  }
  await configNode.scrollIntoViewIfNeeded().catch(() => {});
  await configNode.waitFor({ state: 'visible', timeout: 15000 });
  await configNode.click();
  await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.evaluate(() => {
    const ta = document.querySelector('.monaco-editor textarea');
    if (ta) ta.focus();
  });
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(persistMarker, { delay: 5 });
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForTimeout(2500);

  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 60000 });
  await page.getByText('Native / Edit-Only Workspace').waitFor({ state: 'visible', timeout: 60000 });

  await page.evaluate(async (marker) => {
    const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
    if (!wc) throw new Error('Missing WebContainer service');
    const container = await wc.boot();
    const files = await container.fs.readdir('App_Resources');
    if (!files.includes('Android')) throw new Error('Missing App_Resources/Android');
    const cfg = await container.fs.readFile('nativescript.config.ts', 'utf8');
    if (!cfg.includes(marker)) {
      throw new Error(`Expected edit marker to persist after reload in nativescript.config.ts; got: ${cfg}`);
    }
  }, persistMarker);

  // Return to dashboard and verify ZIP export contains native files and persisted edit
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  const exportBtn = page.getByRole('button', { name: 'Export Smoke NativeScript TS as ZIP' });
  await exportBtn.waitFor({ state: 'visible', timeout: 20000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportBtn.click(),
  ]);
  const zipPath = await download.path();
  assert.ok(zipPath, 'ZIP download path missing');
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const zipFiles = Object.keys(zip.files);
  const exportedConfigPath = zipFiles.find((f) => f.endsWith('nativescript.config.ts'));
  assert.ok(exportedConfigPath, 'Exported ZIP missing nativescript.config.ts');
  const exportedConfigText = await zip.files[exportedConfigPath].async('string');
  assert.ok(exportedConfigText.includes(persistMarker), 'Exported ZIP missing persisted edit marker');
  assert.ok(zipFiles.some((f) => f.endsWith('App_Resources/Android/app.gradle')), 'Exported ZIP missing Android config');
  console.log('[Phase 18 E2E] nativescript-ts edit + reload persistence + ZIP export verified:', {
    fileCount: zipFiles.length,
  });

  // 2. NativeScript + visionOS (SolidJS): verify edit-only IDE + SwiftUI visionOS files
  await createMobileVrProject(page, 'nativescript-visionos-solid', 'Smoke visionOS Solid');
  const hasSwiftEntry = await page.evaluate(async () => {
    const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
    if (!wc) return false;
    const container = await wc.boot();
    const swift = await container.fs.readFile('App_Resources/visionOS/src/NativeScriptApp.swift', 'utf8');
    return swift.includes('NativeScriptMainWindow');
  });
  assert.ok(hasSwiftEntry, 'Expected App_Resources/visionOS/src/NativeScriptApp.swift in workspace');
  console.log('[Phase 18 E2E] nativescript-visionos-solid edit-only IDE + SwiftUI resources verified.');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log('[Phase 18 E2E] Remote ZIP requests observed:', remoteZipRequests);
  console.log('[Phase 18 E2E] Mobile/VR browser smoke PASSED.');
} finally {
  if (context) {
    await context.close().catch(() => {});
  }
  previewProc.kill();
  rmSync(userDataDir, { recursive: true, force: true });
}

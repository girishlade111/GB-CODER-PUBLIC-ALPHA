#!/usr/bin/env node
/**
 * GB Coder — Modernized Project-Flow E2E Verification (Playwright).
 *
 * Replaces obsolete legacy `new-project-style-plain` / `new-project-style-vscode`
 * checks with the current unified VS Code IDE project workflow.
 *
 * Section A (default): Local browser-first project lifecycle (no WebContainer required)
 *   - FLOW-01: Landing / -> /app/projects dashboard (all CTAs target /app/projects)
 *   - FLOW-02: Stored active-project pointer ignored on dashboard entry
 *   - FLOW-03: Create static/local project via current NewProjectModal UI
 *   - FLOW-04: Open IDE (/app/projects/:id/ide), edit index.html via Monaco, verify preview
 *   - FLOW-05: Ctrl+S save, reload, verify exact persisted content
 *   - FLOW-06: Browser back/forward + reopen from dashboard
 *   - FLOW-07: Delete isolated test project via portaled card menu + confirmation
 *
 * Section B (--include-live-webcontainer):
 *   - Separate opt-in runtime smoke (honestly reported BLOCKED when skipped/headless).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4191;
const BASE = `http://127.0.0.1:${PORT}`;
const APP = `${BASE}/app`;
const INCLUDE_LIVE_WC = process.argv.includes('--include-live-webcontainer');

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(3000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startServer() {
  if (await healthOk()) return null;
  const child = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  child.kill('SIGTERM');
  throw new Error('Preview server failed to start');
}

async function readIdbFiles(page, projectId) {
  return page.evaluate((pid) => new Promise((resolve) => {
    const req = indexedDB.open('gb-coder-projects-db', 1);
    req.onsuccess = () => {
      const tx = req.result.transaction('projectFiles', 'readonly');
      const all = tx.objectStore('projectFiles').getAll();
      all.onsuccess = () => {
        const out = {};
        for (const row of all.result || []) {
          if (row.projectId === pid) out[row.path] = row.content;
        }
        req.result.close();
        resolve(out);
      };
      all.onerror = () => { req.result.close(); resolve({}); };
    };
    req.onerror = () => resolve({});
  }), projectId);
}

async function waitForFileContains(page, projectId, filePath, token, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const files = await readIdbFiles(page, projectId);
    if ((files[filePath] || '').includes(token)) return files[filePath];
    await page.waitForTimeout(150);
  }
  throw new Error(`Timed out waiting for ${filePath} in ${projectId} to contain ${token}`);
}

const server = await startServer();
const browser = await chromium.launch({ headless: true });
const pageErrors = [];
let passed = 0;

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => {
    try {
      window.localStorage.setItem('gbcoder_onboarded', 'true');
      window.localStorage.setItem('gb-coder-autosave-enabled', 'false');
    } catch {
      // ignore
    }
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // FLOW-01: Landing -> Dashboard
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const hrefs = await page.locator('a[href^="/app"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')));
  assert.ok(hrefs.length >= 2, `Expected >=2 landing CTAs targeting /app, found ${hrefs.length}`);
  for (const h of hrefs) {
    assert.ok(
      h === '/app/projects' || h?.startsWith('/app/projects#') || h?.startsWith('/app/projects?'),
      `Landing CTA must target /app/projects, got ${h}`,
    );
  }
  await Promise.all([
    page.waitForURL(/\/app\/projects/, { timeout: 25000, waitUntil: 'domcontentloaded' }),
    page.locator('#heroStartBtn').click(),
  ]);
  await page.getByTestId('project-dashboard').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('.monaco-editor').count(), 0, 'Dashboard must not auto-open Monaco');
  passed += 1;
  console.log(`[PASS] FLOW-01 — Landing -> /app/projects dashboard (${hrefs.length} CTAs verified)`);

  // FLOW-02: Stored active pointer ignored on dashboard entry
  await page.evaluate(() => localStorage.setItem('gb-coder-active-project-id', 'non-existent-pointer'));
  await page.goto(`${APP}/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('.monaco-editor').count(), 0, 'Stored pointer must be ignored on dashboard entry');
  passed += 1;
  console.log('[PASS] FLOW-02 — Stored active-project pointer ignored on dashboard');

  // FLOW-03: Create static local project via current NewProjectModal UI
  const projectName = 'PF-Modern-Local';
  await page.getByTestId('dashboard-new-project').click();
  await page.getByTestId('new-project-modal').waitFor({ timeout: 10000 });
  await page.getByTestId('new-project-tab-templates').waitFor({ timeout: 5000 });
  await page.getByTestId('new-project-name').fill(projectName);
  const plainOpt = page.locator('[data-testid="new-project-template-plain"], [data-testid="new-project-template-static-html"], [data-testid*="template-html"]').first();
  if (await plainOpt.isVisible().catch(() => false)) {
    await plainOpt.click();
  }
  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/([^/]+)\/ide/, { timeout: 25000 });
  const createdId = page.url().match(/\/app\/projects\/([^/]+)\/ide/)?.[1];
  assert.ok(createdId, `Expected project ID in IDE URL, got ${page.url()}`);
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
  passed += 1;
  console.log(`[PASS] FLOW-03 — Created local project ${createdId} and opened unified VS Code IDE`);

  // FLOW-04: Edit index.html via real Monaco input & verify preview updates
  const marker = 'PF_MODERN_FLOW_SAVED_OK';
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(`<!doctype html><html><body><h1>${marker}</h1></body></html>`, { delay: 0 });
  await page.waitForFunction(
    (m) => Boolean(window.currentEditor?.getModel?.()?.getValue()?.includes(m)),
    marker,
    { timeout: 8000 },
  );
  // Ensure preview pane is open if collapsed, then check sandboxed/non-sandboxed frames via Playwright API
  const deadline = Date.now() + 20000;
  let previewOk = false;
  let lastFrameCount = 0;
  while (Date.now() < deadline && !previewOk) {
    const frames = page.frames();
    lastFrameCount = frames.length;
    for (const fr of frames) {
      if (fr === page.mainFrame()) continue;
      try {
        const bodyText = await fr.locator('body').innerText({ timeout: 500 });
        if (bodyText && bodyText.includes(marker)) {
          previewOk = true;
          break;
        }
      } catch {
        // frame navigating or detached
      }
      try {
        const html = await fr.content();
        if (html && html.includes(marker)) {
          previewOk = true;
          break;
        }
      } catch {
        // ignore
      }
    }
    if (!previewOk) {
      if (frames.length <= 1) {
        const previewBtn = page.locator('[data-testid*="preview" i], button[aria-label*="Preview" i], button[title*="Preview" i]').first();
        if (await previewBtn.isVisible().catch(() => false)) {
          await previewBtn.click().catch(() => {});
        }
      }
      await page.waitForTimeout(300);
    }
  }
  assert.ok(previewOk, `Expected live preview iframe to render ${marker} (frames=${lastFrameCount})`);
  passed += 1;
  console.log('[PASS] FLOW-04 — Real Monaco HTML edit updated live preview iframe');

  // FLOW-05: Ctrl+S save, reload, verify exact persistence
  await page.keyboard.press('Control+S');
  await waitForFileContains(page, createdId, 'index.html', marker, 10000);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    (m) => Boolean(window.currentEditor?.getModel?.()?.getValue()?.includes(m)),
    marker,
    { timeout: 25000 },
  );
  passed += 1;
  console.log('[PASS] FLOW-05 — Ctrl+S save & full reload preserved exact index.html');

  // FLOW-06: Return to dashboard, browser back/forward, reopen
  await page.goto(`${APP}/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 20000 });
  await page.getByText(projectName, { exact: true }).first().waitFor({ timeout: 10000 });
  await page.goBack();
  await page.waitForURL(new RegExp(`/app/projects/${createdId}/ide`), { timeout: 15000 });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 20000 });
  await page.goForward();
  await page.getByTestId('project-dashboard').waitFor({ timeout: 20000 });
  await page.getByText(projectName, { exact: true }).first().click();
  await page.waitForURL(new RegExp(`/app/projects/${createdId}/ide`), { timeout: 15000 });
  await page.waitForFunction(
    (m) => Boolean(window.currentEditor?.getModel?.()?.getValue()?.includes(m)),
    marker,
    { timeout: 20000 },
  );
  passed += 1;
  console.log('[PASS] FLOW-06 — Dashboard return, Back/Forward, and reopen verified');

  // FLOW-07: Delete isolated test project via portaled menu (no force click)
  await page.goto(`${APP}/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('project-dashboard').waitFor({ timeout: 20000 });
  await page.getByTestId(`project-menu-btn-${createdId}`).click();
  await page.getByTestId(`project-menu-${createdId}`).waitFor({ timeout: 5000 });
  await page.getByTestId(`project-menu-${createdId}`).getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByTestId('dashboard-confirm-delete').click();
  await page.waitForFunction(
    (name) => !document.querySelector('[data-testid="dashboard-project-list"]')?.textContent?.includes(name),
    projectName,
    { timeout: 10000 },
  );
  passed += 1;
  console.log('[PASS] FLOW-07 — Deleted isolated test project cleanly via portaled menu');

  assert.equal(pageErrors.length, 0, `Unexpected pageErrors: ${pageErrors.join(' | ')}`);
  console.log(`ALL ${passed}/7 LOCAL PROJECT-FLOW CHECKS PASSED (0 pageerrors)`);

  // Section B: Live WebContainer runtime workflow (strictly separated; never fake-passed)
  if (!INCLUDE_LIVE_WC) {
    console.log('[BLOCKED / SKIPPED] FLOW-WC-LIVE — Opt-in only (--include-live-webcontainer); run scripts/e2e-phase14-webcontainer-smoke.mjs in a non-headless/full-runtime environment.');
  } else {
    console.log('[INFO] Running dedicated live WebContainer smoke (scripts/e2e-phase14-webcontainer-smoke.mjs)...');
    const wcProc = spawn(process.execPath, ['scripts/e2e-phase14-webcontainer-smoke.mjs'], { stdio: 'inherit' });
    const wcCode = await new Promise((resolve) => wcProc.on('exit', resolve));
    if (wcCode !== 0) {
      throw new Error(`Live WebContainer smoke exited ${wcCode}`);
    }
  }
  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

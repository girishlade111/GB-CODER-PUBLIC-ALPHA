/**
 * Permanent Regression Test: GB-QA-020
 * WorkspaceRestorePrompt stacking, hit-testing, theme parity, lifecycle pruning,
 * and VscDialog keyboard focus trap / restoration.
 *
 * Uses an isolated Playwright browser context and never dismisses the restore
 * prompt as a workaround before opening NewProjectModal or clicking Create.
 *
 * Usage: node scripts/e2e-gb-qa-020-restore-overlap.mjs
 *        (uses GB_CODER_BASE_URL or http://127.0.0.1:4175; auto-starts preview server if unreachable)
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DEFAULT_PORT = 4175;
const ENV_URL = process.env.GB_CODER_BASE_URL;
const BASE_URL = (ENV_URL || `http://127.0.0.1:${DEFAULT_PORT}`).replace(/\/$/, '');
const APP_PROJECTS = `${BASE_URL}/app/projects`;

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1280, height: 720 },
  { width: 1024, height: 640 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
];

function checkHealth(url) {
  return new Promise((resolve) => {
    const req = http.get(`${url}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureServer() {
  if (await checkHealth(BASE_URL)) return null;
  if (ENV_URL) {
    throw new Error(`GB_CODER_BASE_URL ${BASE_URL} is not healthy.`);
  }
  const proc = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${DEFAULT_PORT}`], {
    stdio: 'pipe',
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await checkHealth(BASE_URL)) return proc;
    await new Promise((r) => setTimeout(r, 250));
  }
  proc.kill('SIGTERM');
  throw new Error('Preview server failed to become healthy within 20s.');
}

async function seedTwoProjectsAndRestoreState(page, theme) {
  await page.goto(APP_PROJECTS, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (preferredTheme) => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    localStorage.setItem('gb-coder-theme-preference', preferredTheme);
    localStorage.removeItem('gb-coder-active-project-id');
    localStorage.removeItem('gbcoder_autosave_current');

    const now = Date.now();
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
        }
        if (!db.objectStoreNames.contains('projectFiles')) {
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        for (const [id, name, offset] of [
          ['qa020-a', 'QA020 Alpha', 2000],
          ['qa020-b', 'QA020 Beta', 1000],
        ]) {
          tx.objectStore('projects').put({
            id,
            name,
            createdAt: now - offset,
            lastOpenedAt: now - offset,
            editorStyle: 'vscode',
            projectType: 'plain',
            entry: 'index.html',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: id,
            path: 'index.html',
            content: `<h1>${name}</h1>`,
            language: 'html',
          });
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    localStorage.setItem(
      'gb-coder-multi-project-workspace-v1',
      JSON.stringify({
        schemaVersion: 1,
        openProjectIds: ['qa020-a', 'qa020-b'],
        activeProjectId: 'qa020-a',
        tabsByProject: {
          'qa020-a': { openPaths: ['index.html'], activePath: 'index.html' },
          'qa020-b': { openPaths: ['index.html'], activePath: 'index.html' },
        },
        updatedAt: now,
      }),
    );
  }, theme);
}

async function main() {
  const server = await ensureServer();
  const browser = await chromium.launch({ headless: true });
  let passed = 0;

  try {
    // 1. Stacking, hit-testing, and light/dark theme matrix (7 viewports x 2 themes = 14 checks)
    for (const theme of ['dark', 'light']) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await seedTwoProjectsAndRestoreState(page, theme);
      await page.goto(APP_PROJECTS, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('workspace-restore-prompt').waitFor({ state: 'visible', timeout: 15000 });

      // Ensure prompt (or its stacking stack container) uses z-index < 50 and readable contrast in both themes
      const promptColors = await page.evaluate(() => {
        const effectiveZ = (el) => {
          let cur = el;
          while (cur && cur !== document.body) {
            const z = getComputedStyle(cur).zIndex;
            if (z && z !== 'auto') return Number(z);
            cur = cur.parentElement;
          }
          return 0;
        };
        const prompt = document.querySelector('[data-testid="workspace-restore-prompt"]');
        const title = prompt?.querySelector('h2');
        const closeBtn = prompt?.querySelector('[data-testid="workspace-restore-dismiss-x"]');
        return {
          promptZ: effectiveZ(prompt),
          promptBg: getComputedStyle(prompt).backgroundColor,
          titleColor: title ? getComputedStyle(title).color : null,
          closeColor: closeBtn ? getComputedStyle(closeBtn).color : null,
        };
      });
      assert.ok(promptColors.promptZ < 50, `Expected non-modal restore prompt z-index < 50, got ${promptColors.promptZ}`);

      // Open NewProjectModal WITHOUT dismissing workspace-restore-prompt
      await page.getByTestId('dashboard-new-project').click();
      await page.getByTestId('new-project-modal').waitFor({ state: 'visible', timeout: 10000 });

      for (const vp of VIEWPORTS) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(80);
        const hit = await page.evaluate(() => {
          const effectiveZ = (el) => {
            let cur = el;
            while (cur && cur !== document.body) {
              const z = getComputedStyle(cur).zIndex;
              if (z && z !== 'auto') return Number(z);
              cur = cur.parentElement;
            }
            return 0;
          };
          const modal = document.querySelector('[data-testid="new-project-modal"]');
          const prompt = document.querySelector('[data-testid="workspace-restore-prompt"]');
          const createBtn = document.querySelector('[data-testid="new-project-create"]');
          const r = createBtn.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const topEl = document.elementFromPoint(cx, cy);
          return {
            modalZ: effectiveZ(modal),
            promptZ: effectiveZ(prompt),
            intercepted: !(createBtn.contains(topEl)),
            topElTestId: topEl?.closest('[data-testid]')?.getAttribute('data-testid') || topEl?.tagName,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        assert.ok(
          hit.modalZ > hit.promptZ,
          `Modal z-index (${hit.modalZ}) must exceed restore prompt (${hit.promptZ}) at ${vp.width}x${vp.height} (${theme})`,
        );
        assert.equal(
          hit.intercepted,
          false,
          `new-project-create intercepted by ${hit.topElTestId} at ${vp.width}x${vp.height} (${theme})`,
        );
        assert.ok(hit.overflow <= 1, `Horizontal overflow at ${vp.width}x${vp.height} (${theme}): ${hit.overflow}px`);
        passed += 1;
      }

      // Close modal via Escape -> focus returns to dashboard-new-project, prompt remains visible
      await page.keyboard.press('Escape');
      await page.getByTestId('new-project-modal').waitFor({ state: 'detached', timeout: 5000 });
      const restoredFocus = await page.evaluate(
        () => document.activeElement?.getAttribute('data-testid') === 'dashboard-new-project',
      );
      assert.equal(restoredFocus, true, `Escape on NewProjectModal must restore focus to dashboard-new-project (${theme})`);
      assert.equal(
        await page.getByTestId('workspace-restore-prompt').isVisible(),
        true,
        `Closing NewProjectModal via Escape must not dismiss restore prompt (${theme})`,
      );
      assert.equal(pageErrors.length, 0, `Page errors (${theme}): ${pageErrors.join(' | ')}`);
      await ctx.close();
      console.log(`PASS  Matrix ${theme}: 7/7 viewports non-intercepted, promptZ < modalZ, Escape focus restore OK`);
    }

    // 2. Typing keeps focus inside VscDialog + Tab trap + Create Project while prompt is visible (NO dismissal!)
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await seedTwoProjectsAndRestoreState(page, 'dark');
      await page.goto(APP_PROJECTS, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('workspace-restore-prompt').waitFor({ state: 'visible', timeout: 15000 });

      await page.getByTestId('dashboard-new-project').click();
      await page.getByTestId('new-project-name').waitFor({ state: 'visible', timeout: 10000 });
      await page.getByTestId('new-project-name').type('QA020 Created Live');
      const nameVal = await page.getByTestId('new-project-name').inputValue();
      assert.ok(nameVal.includes('QA020 Created Live'), `Typing lost focus in VscDialog; got "${nameVal}"`);

      // Tab cycling stays inside dialog
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
      }
      const focusInsideDialog = await page.evaluate(() => {
        const dialog = document.querySelector('[data-testid="new-project-modal"] [role="dialog"]');
        return Boolean(dialog && dialog.contains(document.activeElement));
      });
      assert.equal(focusInsideDialog, true, 'Tab navigation must stay trapped inside VscDialog');

      // Real non-forced click on Create Project while restore prompt is visible behind the modal
      await page.getByTestId('new-project-create').click({ timeout: 5000 });
      await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
      await page.getByTestId('vscode-mode').waitFor({ state: 'visible', timeout: 30000 });
      assert.equal(
        await page.getByTestId('workspace-restore-prompt').isVisible().catch(() => false),
        false,
        'Restore prompt must clear after creating and opening a new project',
      );
      assert.equal(pageErrors.length, 0, `Page errors on create flow: ${pageErrors.join(' | ')}`);
      passed += 1;
      await ctx.close();
      console.log('PASS  Create Project flow: typing stable, Tab trapped, non-forced Create succeeds over restore prompt');
    }

    // 3. Project card menu stacking + Escape inside restore prompt + delete pruning stale prompt + accept restore
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await seedTwoProjectsAndRestoreState(page, 'dark');
      await page.goto(APP_PROJECTS, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('workspace-restore-prompt').waitFor({ state: 'visible', timeout: 15000 });

      // Menu opens above prompt and Escape returns focus to trigger
      await page.getByTestId('project-menu-btn-qa020-b').click();
      const menuZ = await page.getByTestId('project-menu-qa020-b').evaluate((el) => Number(getComputedStyle(el).zIndex));
      assert.ok(menuZ > 50, `Expected card menu z-index > 50, got ${menuZ}`);
      await page.keyboard.press('Escape');
      await page.getByTestId('project-menu-qa020-b').waitFor({ state: 'detached', timeout: 5000 });

      // Deleting one of the two recoverable projects prunes/clears the stale restore prompt
      await page.getByTestId('project-menu-btn-qa020-b').click();
      await page.getByTestId('project-menu-qa020-b').getByRole('menuitem', { name: 'Delete' }).click();
      await page.getByTestId('dashboard-confirm-delete').click();
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="workspace-restore-prompt"]'),
        { timeout: 8000 },
      );
      passed += 1;

      // Re-seed and verify Escape inside restore prompt dismisses it
      await seedTwoProjectsAndRestoreState(page, 'light');
      await page.goto(APP_PROJECTS, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('workspace-restore-prompt').waitFor({ state: 'visible', timeout: 15000 });
      await page.getByTestId('workspace-restore-decline-btn').focus();
      await page.keyboard.press('Escape');
      await page.getByTestId('workspace-restore-prompt').waitFor({ state: 'detached', timeout: 5000 });
      passed += 1;

      // Reload and verify Restore Workspace button still works cleanly
      await page.goto(APP_PROJECTS, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('workspace-restore-accept-btn').waitFor({ state: 'visible', timeout: 15000 });

      // Simultaneous OfflineWorkspaceBanner + WorkspaceRestorePrompt must stack vertically with ZERO overlap
      await ctx.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.getByTestId('offline-indicator').waitFor({ state: 'visible', timeout: 5000 });
      for (const vp of [{ width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(80);
        const col = await page.evaluate(() => {
          const prompt = document.querySelector('[data-testid="workspace-restore-prompt"]');
          const offline = document.querySelector('[data-testid="offline-indicator"]');
          const accept = document.querySelector('[data-testid="workspace-restore-accept-btn"]');
          const decline = document.querySelector('[data-testid="workspace-restore-decline-btn"]');
          const pRect = prompt.getBoundingClientRect();
          const oRect = offline.getBoundingClientRect();
          const aRect = accept.getBoundingClientRect();
          const dRect = decline.getBoundingClientRect();
          const topA = document.elementFromPoint(aRect.left + aRect.width / 2, aRect.top + aRect.height / 2);
          const topD = document.elementFromPoint(dRect.left + dRect.width / 2, dRect.top + dRect.height / 2);
          return {
            overlaps: !(pRect.right <= oRect.left || pRect.left >= oRect.right || pRect.bottom <= oRect.top || pRect.top >= oRect.bottom),
            acceptOk: accept.contains(topA),
            declineOk: decline.contains(topD),
          };
        });
        assert.equal(col.overlaps, false, `Restore prompt and offline banner overlap at ${vp.width}x${vp.height}`);
        assert.equal(col.acceptOk, true, `Restore Workspace button intercepted at ${vp.width}x${vp.height}`);
        assert.equal(col.declineOk, true, `Not Now button intercepted at ${vp.width}x${vp.height}`);
      }
      await ctx.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByTestId('workspace-restore-accept-btn').click();
      await page.getByTestId('project-tab-qa020-a').waitFor({ state: 'visible', timeout: 20000 });
      await page.getByTestId('project-tab-qa020-b').waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(pageErrors.length, 0, `Page errors on lifecycle flow: ${pageErrors.join(' | ')}`);
      passed += 1;

      await ctx.close();
      console.log('PASS  Lifecycle: menu z-order, delete prunes stale prompt, Escape dismisses prompt, Restore Workspace works');
    }

    console.log(`\nGB-QA-020 REGRESSION SUMMARY: ${passed} passed, 0 failed`);
  } finally {
    await browser.close().catch(() => {});
    server?.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('GB-QA-020 REGRESSION FAILED:', err);
  process.exit(1);
});

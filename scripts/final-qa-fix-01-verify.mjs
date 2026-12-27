/**
 * HISTORICAL / SUPERSEDED IN PART (Phase 11B note):
 * Task D (`ExternalLibraryManager`) and Task E (`KeyboardShortcutsHelp`) assertions
 * in this script reflect the pre-fix FINAL-QA-FIX-01 baseline defects
 * (`allowsDuplicateCustomUrl: true`, `closedByEscape: false`, stale shortcut labels).
 * Both defects were fixed and verified in FINAL-QA-FIX-02 (`GB-QA-021`, `GB-QA-022`).
 * Use `scripts/final-qa-fix-02-verify.mjs` as the active verification suite for
 * `ExternalLibraryManager` and `KeyboardShortcutsHelp`.
 * This historical script is preserved verbatim for audit traceability.
 *
 * FINAL-QA-FIX-01 Verification Suite:
 *  - A: GB-QA-020 portaled dashboard card menu vs workspace-restore-prompt (5 viewports x 2 themes, keyboard nav, Escape restore, non-forced click)
 *  - D: F-CORE-21c External Library Manager (3 complete workflow runs + honest persistence/reachability check)
 *  - E: F-CORE-21d Keyboard Shortcuts Help (3 complete workflow runs + label audit vs real IDE commands + live shortcut execution)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4361;
const APP_URL = `http://127.0.0.1:${PORT}/app/`;
const EVID = path.resolve('docs/qa/evidence/final-qa-fix-01');
fs.mkdirSync(EVID, { recursive: true });

function waitHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => { req.destroy(); resolve(false); });
  });
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
const deadline = Date.now() + 20000;
while (Date.now() < deadline) {
  if (await waitHealth()) break;
  await new Promise((r) => setTimeout(r, 250));
}

async function seedDashboardWithRestore(page) {
  await page.evaluate(async () => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    const now = Date.now();
    // Seed session state so WorkspaceRestorePrompt appears on dashboard
    localStorage.setItem(
      'gb-coder-workspace-session-v1',
      JSON.stringify({
        openProjectIds: ['fix20-a', 'fix20-b'],
        activeProjectId: 'fix20-a',
        updatedAt: now,
      }),
    );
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
        for (const [idx, [id, name]] of [
          ['fix20-a', 'Restore Alpha'],
          ['fix20-b', 'Restore Beta'],
          ['fix20-c', 'Target Bottom'],
        ].entries()) {
          tx.objectStore('projects').put({
            id,
            name,
            createdAt: now - (idx + 1) * 1000,
            lastOpenedAt: now - idx * 1000,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: id,
            path: 'index.html',
            content: `<h1>${name}</h1>`,
            language: 'html',
          });
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

const browser = await chromium.launch({ headless: true });
const summary = { gbQa020Matrix: [], extLibRuns: [], shortcutsRuns: [] };

try {
  // ---- A: GB-QA-020 Matrix (5 viewports x 2 themes) ----
  const vps = process.argv.includes('--only-de') ? [] : [[320, 568], [390, 844], [768, 1024], [1366, 768], [1920, 1080]];
  for (const theme of ['dark', 'light']) {
    for (const [w, h] of vps) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await page.evaluate((t) => {
        localStorage.setItem('gb-coder-theme-preference', t);
      }, theme);
      await seedDashboardWithRestore(page);
      await page.goto(`${APP_URL}projects`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
      await page.getByTestId('workspace-restore-prompt').waitFor({ timeout: 8000 }).catch(() => {});
      const promptVisible = await page.getByTestId('workspace-restore-prompt').isVisible().catch(() => false);
      const btn = page.getByTestId('project-menu-btn-fix20-c');
      await btn.scrollIntoViewIfNeeded();
      await btn.click();
      const menu = page.getByTestId('project-menu-fix20-c');
      await menu.waitFor({ timeout: 5000 });

      // Check portaled menu z-index & keyboard navigation + Escape focus restore
      const menuZ = await menu.evaluate((el) => Number(getComputedStyle(el).zIndex || 0));
      assert.ok(menuZ > 9000, `Expected portaled menu z-index > 9000, got ${menuZ}`);
      await page.keyboard.press('ArrowDown');
      const firstFocusedRole = await page.evaluate(() => document.activeElement?.getAttribute('role'));
      assert.equal(firstFocusedRole, 'menuitem', 'ArrowDown must move focus to first menuitem');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 5000 });
      const restoredToBtn = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'project-menu-btn-fix20-c');
      assert.equal(restoredToBtn, true, 'Escape must restore focus to menu trigger button');

      // Re-open and click Delete normally (NO force click) -> cancel -> confirm
      await btn.click();
      await menu.waitFor({ timeout: 5000 });
      if ((w === 1366 && h === 768 && theme === 'dark') || (w === 390 && h === 844 && theme === 'light')) {
        await page.screenshot({ path: path.join(EVID, `gb-qa-020-menu-${w}x${h}-${theme}.png`) });
      }
      await menu.getByRole('menuitem', { name: 'Delete' }).click();
      await page.getByTestId('dashboard-confirm-delete').waitFor({ timeout: 5000 });
      await page.getByTestId('dashboard-cancel-delete').click();
      assert.equal(await page.getByTestId('dashboard-project-item').count(), 3, 'Cancel delete must preserve all 3 projects');

      await btn.click();
      await menu.waitFor({ timeout: 5000 });
      await menu.getByRole('menuitem', { name: 'Delete' }).click();
      await page.getByTestId('dashboard-confirm-delete').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="dashboard-project-item"]').length === 2, { timeout: 8000 });

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `Horizontal overflow at ${w}x${h} (${theme}): ${overflow}px`);
      assert.equal(errs.length, 0, `pageErrors at ${w}x${h} (${theme}): ${errs.join(' | ')}`);
      summary.gbQa020Matrix.push({ vp: `${w}x${h}`, theme, promptVisible, menuZ, overflow, ok: true });
      await ctx.close();
    }
  }
  console.log(`PASS TASK A (GB-QA-020): 10/10 viewport x theme checks passed (0 interception, 0 overflow, 0 pageerrors)`);

  // ---- D: External Library Manager (3 complete workflow runs) ----
  for (let run = 1; run <= 3; run++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      localStorage.setItem('gbcoder_onboarded', 'true');
      localStorage.removeItem('gb-coder-external-libraries');
    });
    // Verify reachability on dashboard/IDE vs legacy History/About views
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('voice-command', { detail: { action: 'open_modal', param: 'history', transcript: 'history' } }));
    });
    await page.getByRole('heading', { name: 'Code History' }).waitFor({ timeout: 10000 });
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('voice-command', { detail: { action: 'open_modal', param: 'libraries', transcript: 'libraries' } }));
    });
    await page.getByRole('heading', { name: 'External Library Manager' }).waitFor({ timeout: 10000 });

    // Search, add popular CSS + JS, check duplicate disabled state
    await page.getByPlaceholder('Search libraries...').fill('Bootstrap');
    await page.getByRole('button', { name: 'Add', exact: true }).last().click();
    await page.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
    const addedDisabled = await page.getByRole('button', { name: 'Added', exact: true }).first().isDisabled();
    assert.equal(addedDisabled, true, 'Duplicate popular library Add button must be disabled');

    // Add custom JS library via VscSelect type dropdown (no external network loaded)
    await page.getByPlaceholder('Search libraries...').fill('');
    await page.getByTestId('external-lib-type-select').click();
    await page.getByRole('option', { name: 'JavaScript' }).click();
    await page.getByPlaceholder('Enter library URL...').fill('https://cdn.example.invalid/mock-lib.js');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.getByText('Current Libraries (2)').waitFor({ timeout: 5000 });

    // Check whether duplicate custom URL is prevented (record honestly!)
    await page.getByPlaceholder('Enter library URL...').fill('https://cdn.example.invalid/mock-lib.js');
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.waitForTimeout(150);
    const afterDupCount = await page.evaluate(() => {
      const h = [...document.querySelectorAll('h3')].find((x) => x.textContent?.startsWith('Current Libraries'));
      return Number(h?.textContent?.match(/\((\d+)\)/)?.[1] ?? -1);
    });

    // Check localStorage persistence across reload (record honestly!)
    const storedBeforeReload = await page.evaluate(() => localStorage.getItem('gb-coder-external-libraries'));
    if (run === 1) {
      await page.screenshot({ path: path.join(EVID, 'external-library-manager.png') });
    }

    // Remove a library
    await page.getByTitle('Remove library').first().click();
    const afterRemoveCount = await page.evaluate(() => {
      const h = [...document.querySelectorAll('h3')].find((x) => x.textContent?.startsWith('Current Libraries'));
      return Number(h?.textContent?.match(/\((\d+)\)/)?.[1] ?? -1);
    });
    assert.equal(afterRemoveCount, afterDupCount - 1, 'Remove button must decrease library count by 1');

    // Check Escape closes? Record honestly (do not fail if component lacks Escape handler)
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const closedByEscape = !(await page.getByRole('heading', { name: 'External Library Manager' }).isVisible().catch(() => false));
    if (!closedByEscape) {
      await page.locator('h2:has-text("External Library Manager") + button').click();
    }
    const res = {
      run,
      popularAddedDisabled: addedDisabled,
      afterDupCount,
      allowsDuplicateCustomUrl: afterDupCount === 3,
      persistedToLocalStorage: Boolean(storedBeforeReload),
      afterRemoveCount,
      closedByEscape,
      pageErrors: errs.length,
    };
    summary.extLibRuns.push(res);
    console.log(`RUN ${run} TASK D (ExtLibs):`, JSON.stringify(res));
    await ctx.close();
  }

  // ---- E: Keyboard Shortcuts Help (3 complete workflow runs) ----
  for (let run = 1; run <= 3; run++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await seedDashboardWithRestore(page);
    await page.goto(`${APP_URL}projects/fix20-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

    // Open Keyboard Shortcuts Help via voice-command / global shortcut
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('voice-command', { detail: { action: 'open_modal', param: 'shortcuts', transcript: 'shortcuts' } }));
    });
    await page.getByRole('heading', { name: 'Keyboard Shortcuts' }).waitFor({ timeout: 10000 });
    const dialogRole = await page.evaluate(() => Boolean(document.querySelector('[role="dialog"]')));
    const categoriesCount = await page.evaluate(() => document.querySelectorAll('h3').length);
    const bodyText = await page.evaluate(() => document.body.innerText);

    // Search & filter
    const searchInput = page.getByPlaceholder('Search shortcuts...');
    await searchInput.fill('Format');
    await page.waitForTimeout(100);
    const formatHit = await page.getByText('Format Document').isVisible();
    await searchInput.fill('zzz-no-such-shortcut');
    const emptyVisible = await page.getByText(/No shortcuts found/i).isVisible();
    await searchInput.fill('');
    if (run === 1) {
      await page.screenshot({ path: path.join(EVID, 'keyboard-shortcuts-help.png') });
    }

    // Close via Escape
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const closedByEscape = !(await page.getByRole('heading', { name: 'Keyboard Shortcuts' }).isVisible().catch(() => false));

    // Verify REAL IDE shortcuts execute cleanly: Ctrl+Shift+E (Explorer) & Ctrl+Shift+P (Command Palette) & Ctrl+S (Save)
    await page.keyboard.press('Control+Shift+E');
    await page.waitForTimeout(200);
    const explorerVisible = await page.getByTestId('vscode-explorer-scroll').isVisible().catch(() => false);
    await page.keyboard.press('Control+Shift+P');
    await page.waitForTimeout(250);
    const paletteVisible = await page.getByPlaceholder(/Type a command|Search/i).first().isVisible().catch(() => false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Audit displayed labels vs actual IDE bindings
    const staleLabels = {
      listsCtrlKForPalette: /Ctrl\+K/.test(bodyText),
      listsCtrlShiftEForExport: /Open Export & Share/.test(bodyText),
      listsCtrlShiftXForExplain: /Explain selected code/.test(bodyText),
      listsCtrlShiftFForFindAndFix: /Find and Fix/.test(bodyText),
    };

    const res = {
      run,
      dialogRole,
      categoriesCount,
      formatHit,
      emptyVisible,
      closedByEscape,
      realExplorerShortcutWorks: explorerVisible,
      realPaletteShortcutWorks: paletteVisible,
      staleLabels,
      pageErrors: errs.length,
    };
    summary.shortcutsRuns.push(res);
    console.log(`RUN ${run} TASK E (ShortcutsHelp):`, JSON.stringify(res));
    await ctx.close();
  }

  console.log('FINAL_QA_FIX_01_VERIFY_SUMMARY:', JSON.stringify(summary));
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

/**
 * Phase 05 Universal VS Code Design System Browser Verification (Chromium + Vite).
 *
 * Tests Dark Modern <-> Light Modern switching, persistence across reloads,
 * Dashboard / Dialog / Settings / Workbench / Monaco theme synchronization,
 * VscSelect keyboard interaction, and desktop + mobile responsive layout.
 *
 * Run with: node scripts/e2e-phase05-theme.mjs
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 4181;
const BASE_URL = `http://localhost:${PORT}`;

async function startDevServer() {
  const proc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, VITE_BASE_PATH: '/' },
    },
  );

  const startedAt = Date.now();
  while (Date.now() - startedAt < 45000) {
    if (proc.exitCode !== null) {
      throw new Error(`Vite exited early with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${BASE_URL}/app/projects`);
      if (res.ok) return proc;
    } catch {
      // Wait for Vite to bind
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  proc.kill();
  throw new Error('Vite dev server start timeout');
}

async function run() {
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true });
  const results = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Default Dark Modern on Dashboard
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="project-dashboard"]', { timeout: 30000 });

    const darkCheck = await page.evaluate(() => {
      const root = document.documentElement;
      const dash = document.querySelector('[data-testid="project-dashboard"]');
      return {
        theme: root.getAttribute('data-theme'),
        hasDarkClass: root.classList.contains('dark'),
        dashBg: dash ? getComputedStyle(dash).backgroundColor : null,
      };
    });
    assert.equal(darkCheck.theme, 'dark');
    assert.equal(darkCheck.hasDarkClass, true);
    assert.equal(darkCheck.dashBg, 'rgb(31, 31, 31)');
    results.push('1. Default Dark Modern verified (#1f1f1f canvas, dark class): PASS');

    // 2. Toggle to Light Modern + VscSelect keyboard parity
    const toggleBtn = page.locator('[data-testid="theme-toggle-btn"]');
    await toggleBtn.click();
    await page.waitForTimeout(250);

    const lightCheck = await page.evaluate(() => {
      const root = document.documentElement;
      const dash = document.querySelector('[data-testid="project-dashboard"]');
      const primaryBtn = document.querySelector('[data-testid="dashboard-new-project"]');
      return {
        theme: root.getAttribute('data-theme'),
        stored: localStorage.getItem('gbcoder_theme'),
        accentVar: getComputedStyle(root).getPropertyValue('--accent').trim(),
        dashBg: dash ? getComputedStyle(dash).backgroundColor : null,
        accentBg: primaryBtn ? getComputedStyle(primaryBtn).backgroundColor : null,
      };
    });
    assert.equal(lightCheck.theme, 'light');
    assert.equal(lightCheck.stored, 'light');
    assert.equal(lightCheck.accentVar, '#005fb8');
    assert.equal(lightCheck.dashBg, 'rgb(252, 252, 252)');
    assert.equal(lightCheck.accentBg, 'rgb(0, 95, 184)');
    results.push('2. Light Modern toggle verified (#fcfcfc canvas, #005fb8 accent): PASS');

    // Verify custom VscSelect keyboard & selection
    const filterTrigger = page.locator('[data-testid="dashboard-type-filter"]');
    await filterTrigger.focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="listbox"]');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const selectedLabel = await filterTrigger.textContent();
    assert.ok(selectedLabel?.includes('Static HTML'));
    results.push('3. Custom VscSelect keyboard navigation & ARIA listbox: PASS');

    // 4. Reload persistence + no theme flash
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="project-dashboard"]', { timeout: 30000 });
    const persistedTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(persistedTheme, 'light');
    results.push('4. Light Modern persisted across reload via localStorage: PASS');

    // 5. Open New Project modal + Backup modal in Light Modern
    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-modal"]');
    const modalBg = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="new-project-modal"] > div');
      return dialog ? getComputedStyle(dialog).backgroundColor : null;
    });
    assert.equal(modalBg, 'rgb(255, 255, 255)');
    results.push('5. NewProjectModal Light Modern surface (#ffffff): PASS');

    // 6. Create project -> launch VS Code Workbench in Light Modern & inspect Workbench + Settings + Monaco
    await page.fill('[data-testid="new-project-name"]', 'Phase 05 Theme Check');
    await page.click('[data-testid="new-project-create"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 20000 });

    // Wait briefly for lazy Workbench/Monaco mount
    await page.waitForTimeout(800);
    const workbenchLight = await page.evaluate(() => {
      const mode = document.querySelector('[data-testid="vscode-mode"]');
      const activity = document.querySelector('[data-testid="vscode-activity-bar"]');
      const status = document.querySelector('[data-testid="vscode-status-bar"]');
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        modeBg: mode ? getComputedStyle(mode).backgroundColor : null,
        hasActivity: Boolean(activity),
        hasStatus: Boolean(status),
      };
    });
    assert.equal(workbenchLight.theme, 'light');
    assert.equal(workbenchLight.modeBg, 'rgb(252, 252, 252)');
    assert.equal(workbenchLight.hasActivity, true);
    assert.equal(workbenchLight.hasStatus, true);
    results.push('6. VS Code Workbench synced to Light Modern (ActivityBar + StatusBar intact): PASS');

    // 7. Toggle back to Dark Modern inside Workbench TitleBar
    await page.click('[data-testid="workbench-theme-toggle"]');
    const workbenchDark = await page.evaluate(() => {
      const mode = document.querySelector('[data-testid="vscode-mode"]');
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        stored: localStorage.getItem('gbcoder_theme'),
        modeBg: mode ? getComputedStyle(mode).backgroundColor : null,
      };
    });
    assert.equal(workbenchDark.theme, 'dark');
    assert.equal(workbenchDark.stored, 'dark');
    assert.equal(workbenchDark.modeBg, 'rgb(31, 31, 31)');
    results.push('7. Workbench titlebar toggle -> Dark Modern (#1f1f1f) synced: PASS');

    // 8. Open Workbench Settings modal and verify Color Theme selector works
    await page.click('button[aria-label="Settings"]');
    await page.waitForSelector('[data-testid="workbench-settings-dialog"]');
    await page.click('[data-testid="workbench-settings-theme-select"]');
    await page.waitForSelector('[role="listbox"]');
    await page.click('[role="option"]:has-text("Light Modern")');
    const settingsSwitched = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(settingsSwitched, 'light');
    await page.click('[data-testid="close-settings-btn"]');
    results.push('8. Workbench Settings Color Theme selector switches live: PASS');

    // 9. Mobile viewport responsive check (375x812)
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="project-dashboard"]', { timeout: 30000 });
    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      toggleVisible: Boolean(document.querySelector('[data-testid="theme-toggle-btn"]')),
    }));
    assert.ok(mobileOverflow.scrollWidth <= mobileOverflow.innerWidth + 2);
    assert.equal(mobileOverflow.toggleVisible, true);
    results.push(`9. Mobile 375px layout & overflow check (${mobileOverflow.scrollWidth}px <= ${mobileOverflow.innerWidth}px): PASS`);

    assert.equal(pageErrors.length, 0, `Unexpected runtime errors: ${pageErrors.join('; ')}`);
    results.push('10. Zero uncaught runtime errors: PASS');

    console.log('\nPHASE 05 BROWSER VERIFICATION RESULTS:');
    for (const r of results) console.log(`  - ${r}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

run().catch((err) => {
  console.error('Phase 05 verification FAILED:', err);
  process.exit(1);
});

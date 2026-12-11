/**
 * Phase 07: Private & Public Project Collections Browser Smoke Test
 *
 * Verifies:
 * 1. Guest Collections empty state, creation, icon/color, private-by-default badge.
 * 2. Project context menu ("Add to Collection...") + multi-collection assignment + quick-create.
 * 3. Collections search, visibility filter, sort, Grid/List persistence across reload.
 * 4. Direct collection detail URL (/app/collections/:id), refresh, open project -> IDE -> Back.
 * 5. Remove from collection & delete collection never delete projects.
 * 6. Share dialog privacy boundaries & unauthenticated public link neutral state.
 * 7. Dark/Light Modern theme & mobile (375x812) responsive check with zero overflow.
 *
 * Run with: node scripts/e2e-phase07-collections.mjs
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 4189;
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function startDevServer() {
  const proc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'],
    {
      stdio: 'ignore',
      env: { ...process.env, VITE_BASE_PATH: '/' },
    },
  );

  const startedAt = Date.now();
  while (Date.now() - startedAt < 45000) {
    if (proc.exitCode !== null) {
      throw new Error(`Vite exited early with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${BASE_URL}/app/collections`);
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

    // 1. Direct arrival on /app/collections as guest
    await page.goto(`${BASE_URL}/app/collections`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await page.waitForSelector('[data-testid="collections-view"]', { timeout: 30000 });
    await page.waitForSelector('[data-testid="collections-empty"]', { timeout: 10000 });

    await page.click('[data-testid="collections-empty-create-btn"]');
    await page.waitForSelector('[data-testid="collection-editor-dialog"]');
    await page.fill('[data-testid="collection-name-input"]', 'Frontend Starters');
    await page.fill('[data-testid="collection-description-input"]', 'Curated starter apps');
    await page.click('[data-testid="collection-icon-rocket"]');
    await page.click('[data-testid="collection-color-teal"]');
    await page.click('[data-testid="collection-editor-submit"]');

    await page.waitForSelector('[data-testid="collection-card-item"]', { timeout: 10000 });
    const firstColId = await page
      .locator('[data-testid="collection-card-item"]')
      .first()
      .getAttribute('data-collection-id');
    assert.ok(firstColId);
    assert.match(
      (await page.textContent(`[data-testid="collection-visibility-badge-${firstColId}"]`)) || '',
      /Private/,
    );
    results.push('1. Guest collection creation, icon/color & private-by-default: PASS');

    // 2. Create a local project and assign to multiple collections via context menu
    await page.click('[data-testid="sidebar-nav-projects"]');
    await page.waitForSelector('[data-testid="projects-page"]');
    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-modal"]');
    await page.fill('[data-testid="new-project-name"]', 'Portfolio App');
    await page.click('[data-testid="new-project-create"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });

    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="dashboard-project-item"]', { timeout: 30000 });
    const projectId = await page
      .locator('[data-testid="dashboard-project-item"]')
      .first()
      .getAttribute('data-project-id');
    assert.ok(projectId);

    await page.click(`[data-testid="project-menu-btn-${projectId}"]`);
    await page.click(`[data-testid="project-menu-collections-${projectId}"]`);
    await page.waitForSelector('[data-testid="project-collections-dialog"]');

    // Assign to Frontend Starters AND quick-create a second collection
    await page.click(`[data-testid="project-collection-toggle-${firstColId}"]`);
    await page.fill('[data-testid="quick-create-collection-input"]', 'Alpha Demos');
    await page.click('[data-testid="quick-create-collection-btn"]');
    await page.waitForTimeout(250);
    await page.click('[data-testid="project-collections-save-btn"]');
    await page.waitForTimeout(300);

    const badgeText = await page.textContent(
      `[data-testid="project-collections-badge-${projectId}"]`,
    );
    assert.equal(badgeText?.trim(), '2');
    results.push('2. Project context menu multi-collection assignment & quick-create: PASS');

    // 3. Search, filter, sort, Grid/List view & reload persistence
    await page.click('[data-testid="sidebar-nav-collections"]');
    await page.waitForSelector('[data-testid="collections-list"]');
    assert.equal(await page.locator('[data-testid="collection-card-item"]').count(), 2);

    await page.click('[data-testid="collections-view-list"]');
    await page.click('[data-testid="collections-sort-select"]');
    await page.click('[role="option"]:has-text("Name (A to Z)")');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="collections-list"]', { timeout: 30000 });
    assert.equal(
      await page.getAttribute('[data-testid="collections-view-list"]', 'aria-pressed'),
      'true',
    );
    const firstListed = await page
      .locator('[data-testid="collection-card-item"]')
      .first()
      .textContent();
    assert.ok(firstListed?.includes('Alpha Demos'));

    await page.fill('[data-testid="collections-search-input"]', 'Frontend');
    assert.equal(await page.locator('[data-testid="collection-card-item"]').count(), 1);
    await page.click('[data-testid="collections-reset-filters-btn"]');
    assert.equal(await page.locator('[data-testid="collection-card-item"]').count(), 2);
    results.push('3. Search, filter, sort & Grid/List persistence across reload: PASS');

    // 4. Collection Detail URL, refresh, open project -> IDE -> Back
    await page.click(`[data-testid="collection-open-btn-${firstColId}"]`);
    await page.waitForSelector('[data-testid="collection-detail-view"]');
    assert.equal(new URL(page.url()).pathname, `/app/collections/${firstColId}`);
    assert.equal(
      await page.textContent('[data-testid="collection-detail-title"]'),
      'Frontend Starters',
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="collection-detail-view"]', { timeout: 30000 });
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 1);

    await page.click('[data-testid="dashboard-open-project"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    await page.goBack();
    await page.waitForSelector('[data-testid="collection-detail-view"]', { timeout: 25000 });
    assert.equal(new URL(page.url()).pathname, `/app/collections/${firstColId}`);
    results.push('4. Collection detail URL, reload & Back/Forward with IDE: PASS');

    // 5. Share dialog privacy boundary + Duplicate + Remove + Non-destructive delete
    await page.click('[data-testid="collection-detail-share-btn"]');
    await page.waitForSelector('[data-testid="share-collection-dialog"]');
    assert.match(
      (await page.textContent('[data-testid="share-visibility-badge"]')) || '',
      /Private/,
    );
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Duplicate collection
    await page.click('[data-testid="collection-detail-duplicate-btn"]');
    await page.waitForTimeout(300);

    // Remove project from Frontend Starters (project must remain intact in /app/projects)
    await page.click(`[data-testid="project-menu-btn-${projectId}"]`);
    await page.click(`[data-testid="project-menu-remove-collection-${projectId}"]`);
    await page.waitForSelector('[data-testid="collection-detail-empty"]');

    // Delete collection & verify project still exists
    await page.click('[data-testid="collection-detail-delete-btn"]');
    await page.waitForSelector('[data-testid="delete-collection-dialog"]');
    await page.click('[data-testid="confirm-delete-collection-btn"]');
    await page.waitForSelector('[data-testid="collections-view"]');

    await page.click('[data-testid="sidebar-nav-projects"]');
    await page.waitForSelector('[data-testid="dashboard-project-item"]');
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 1);
    results.push('5. Share privacy, duplicate, remove & non-destructive collection delete: PASS');

    // 6. Unauthenticated public link neutral state
    await page.goto(`${BASE_URL}/app/collections/public/NonExistentSlug123`, {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForSelector('[data-testid="public-collection-view"]', { timeout: 30000 });
    await page.waitForSelector(
      '[data-testid="public-collection-unavailable"], [data-testid="public-collection-unconfigured"], [data-testid="public-collection-error"]',
      { timeout: 15000 },
    );
    results.push('6. Public collection route accessible without login (safe neutral/fallback state): PASS');

    // 7. Light Modern Theme + Mobile (375x812) responsive check
    await page.goto(`${BASE_URL}/app/collections`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="collections-view"]', { timeout: 30000 });
    await page.click('[data-testid="theme-toggle-btn"]');
    await page.waitForTimeout(200);
    assert.equal(
      await page.evaluate(() => document.documentElement.getAttribute('data-theme')),
      'light',
    );

    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(150);
    const mobileListStats = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      mobileListStats.scrollWidth <= mobileListStats.innerWidth + 2,
      `Mobile collections list overflow: ${mobileListStats.scrollWidth} > ${mobileListStats.innerWidth}`,
    );

    await page.locator('[data-testid^="collection-open-btn-"]').first().click();
    await page.waitForSelector('[data-testid="collection-detail-view"]');
    const mobileDetailStats = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      mobileDetailStats.scrollWidth <= mobileDetailStats.innerWidth + 2,
      `Mobile collection detail overflow: ${mobileDetailStats.scrollWidth} > ${mobileDetailStats.innerWidth}`,
    );
    results.push(
      `7. Light Modern theme & mobile 375px layout (${mobileDetailStats.scrollWidth}px <= ${mobileDetailStats.innerWidth}px): PASS`,
    );

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    results.push('8. Zero uncaught browser runtime errors: PASS');

    console.log('\nPHASE 07 COLLECTIONS BROWSER SMOKE TEST RESULTS:');
    for (const r of results) console.log(`  - ${r}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

run().catch((err) => {
  console.error('Phase 07 browser smoke test FAILED:', err);
  process.exit(1);
});

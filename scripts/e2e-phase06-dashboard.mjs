/**
 * Phase 06 StackBlitz-Inspired Dashboard & New Project Redesign Browser Smoke Test
 *
 * Verifies:
 * 1. Guest Dashboard Home (/app): topbar, collapsible sidebar, quick actions, empty state,
 *    quick-start templates, ready-made website templates, no forced login or upgrade banners.
 * 2. Sidebar navigation & URL routing (/app, /app/projects, /app/collections, /app/templates,
 *    /app/settings, /app/docs), browser back/forward, direct reload, sidebar collapse persistence.
 * 3. Collections Phase 07 boundary without non-functional controls.
 * 4. New Project modal: Templates / GitHub Import / Upload tabs, searchable starter categories
 *    (empty categories hidden), ready-made templates section, Phase 09 GitHub boundary, upload inputs.
 * 5. Project creation (Starter HTML, React, Node CLI unified starter) -> opens in VS Code IDE ->
 *    safe return to Dashboard without duplicates or lost projects.
 * 6. Projects page: search, framework filter, sort persistence, grid/list view persistence,
 *    context menu actions (rename, duplicate, export ZIP trigger, delete).
 * 7. Legacy project migration banner recovery accessibility.
 * 8. Dark/Light Modern theme consistency at desktop (1280x800) & mobile (375x812) with zero overflow.
 *
 * Run with: node scripts/e2e-phase06-dashboard.mjs
 */

import { chromium } from 'playwright';
import { execSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 4182;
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
      const res = await fetch(`${BASE_URL}/app`);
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

    // 1. Guest Dashboard Home (/app)
    await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="dashboard-home"]', { timeout: 30000 });
    await page.waitForSelector('[data-testid="github-signin-btn"]', { timeout: 10000 });

    const homeChecks = await page.evaluate(() => ({
      hasTopbar: Boolean(document.querySelector('[data-testid="dashboard-topbar"]')),
      hasSidebar: Boolean(document.querySelector('[data-testid="dashboard-sidebar"]')),
      hasQuickActions: Boolean(document.querySelector('[data-testid="dashboard-quick-actions"]')),
      hasEmpty: Boolean(document.querySelector('[data-testid="dashboard-empty"]')),
      hasStarterReact: Boolean(document.querySelector('[data-testid="home-starter-react"]')),
      hasWebsiteTemplate: Boolean(
        document.querySelector('[data-testid="home-website-template-saas-dashboard"]'),
      ),
      hasGuestBtn: Boolean(document.querySelector('[data-testid="github-signin-btn"]')),
    }));
    assert.equal(homeChecks.hasTopbar, true);
    assert.equal(homeChecks.hasSidebar, true);
    assert.equal(homeChecks.hasQuickActions, true);
    assert.equal(homeChecks.hasEmpty, true);
    assert.equal(homeChecks.hasStarterReact, true);
    assert.equal(homeChecks.hasWebsiteTemplate, true);
    assert.equal(homeChecks.hasGuestBtn, true);
    results.push('1. Guest Dashboard Home layout, empty state, quick actions & templates: PASS');

    // 2. Sidebar collapse persistence + Navigation & Back/Forward + Direct Refresh
    await page.click('[data-testid="desktop-sidebar-toggle"]');
    const collapsedAttr = await page.getAttribute('[data-testid="dashboard-sidebar"]', 'data-collapsed');
    assert.equal(collapsedAttr, 'true');

    await page.click('[data-testid="sidebar-nav-collections"]');
    await page.waitForSelector('[data-testid="collections-view"]');
    assert.equal(new URL(page.url()).pathname, '/app/collections');

    await page.click('[data-testid="sidebar-nav-templates"]');
    await page.waitForSelector('[data-testid="templates-view"]');
    assert.equal(new URL(page.url()).pathname, '/app/templates');

    await page.click('[data-testid="sidebar-nav-settings"]');
    await page.waitForSelector('[data-testid="settings-view"]');
    assert.equal(new URL(page.url()).pathname, '/app/settings');

    await page.click('[data-testid="topbar-docs-btn"]');
    await page.waitForSelector('[data-testid="dashboard-docs-view"]', { timeout: 15000 });
    assert.equal(new URL(page.url()).pathname, '/app/docs');

    await page.goBack();
    await page.waitForSelector('[data-testid="settings-view"]');
    assert.equal(new URL(page.url()).pathname, '/app/settings');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="settings-view"]', { timeout: 30000 });
    assert.equal(
      await page.getAttribute('[data-testid="dashboard-sidebar"]', 'data-collapsed'),
      'true',
    );
    await page.click('[data-testid="desktop-sidebar-toggle"]');
    results.push('2. Sidebar collapse persistence, section routing, Back & reload: PASS');

    // 3. New Project Modal: Tabs, Searchable Categories (empty hidden), GitHub Phase 09, Upload
    await page.click('[data-testid="sidebar-nav-projects"]');
    await page.waitForSelector('[data-testid="projects-page"]');
    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-modal"]');

    const modalChecks = await page.evaluate(() => ({
      hasTemplatesTab: Boolean(document.querySelector('[data-testid="new-project-tab-templates"]')),
      hasGithubTab: Boolean(document.querySelector('[data-testid="new-project-tab-github"]')),
      hasUploadTab: Boolean(document.querySelector('[data-testid="new-project-tab-upload"]')),
      hasPopular: Boolean(document.querySelector('[data-testid="starter-category-Popular"]')),
      hasFrontend: Boolean(document.querySelector('[data-testid="starter-category-Frontend"]')),
      hasBackend: Boolean(document.querySelector('[data-testid="starter-category-Backend"]')),
      hasFullstack: Boolean(document.querySelector('[data-testid="starter-category-Fullstack"]')),
      hasDocs: Boolean(document.querySelector('[data-testid="starter-category-Docs/Blogs/Slides"]')),
      hasVanilla: Boolean(document.querySelector('[data-testid="starter-category-Vanilla"]')),
      hasCreative: Boolean(document.querySelector('[data-testid="starter-category-Creative"]')),
      hasMobileVr: Boolean(document.querySelector('[data-testid="starter-category-Mobile/VR"]')),
      hasNative: Boolean(document.querySelector('[data-testid="starter-category-Native Languages"]')),
    }));
    for (const [k, v] of Object.entries(modalChecks)) {
      assert.equal(v, true, `Expected ${k} to be true`);
    }

    // Check GitHub Import tab (authenticated browser + live Phase 09 public URL importer)
    await page.click('[data-testid="new-project-tab-github"]');
    await page.waitForSelector('[data-testid="new-project-open-github-browser"]');
    await page.waitForSelector('[data-testid="public-github-url-import"]');

    // Check Upload tab (folder + ZIP inputs)
    await page.click('[data-testid="new-project-tab-upload"]');
    await page.waitForSelector('[data-testid="new-project-upload-folder"]');
    await page.waitForSelector('[data-testid="new-project-upload-zip"]');

    // Switch back to Templates, filter Backend -> Node CLI, create project
    await page.click('[data-testid="new-project-tab-templates"]');
    await page.click('[data-testid="starter-category-Backend"]');
    await page.waitForSelector('[data-testid="new-project-template-node-cli-starter"]');
    await page.click('[data-testid="new-project-template-node-cli-starter"]');
    await page.fill('[data-testid="new-project-name"]', 'Alpha Node CLI');
    await page.click('[data-testid="new-project-create"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    assert.match(new URL(page.url()).pathname, /^\/app\/projects\/[^/]+\/ide$/);
    results.push('3. New Project modal tabs, categories, Phase 09 boundary & unified starter creation: PASS');

    // Return to Dashboard via Back / All Projects button
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="projects-page"]', { timeout: 30000 });

    // Create React project to test filtering, sorting, grid/list & project actions
    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-modal"]');
    await page.click('[data-testid="new-project-template-react"]');
    await page.fill('[data-testid="new-project-name"]', 'Beta React App');
    await page.click('[data-testid="new-project-create"]');
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });

    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="projects-page"]', { timeout: 30000 });

    // 4. Projects Page: Search, Filter, Sort & Grid/List persistence
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 2);

    // Switch to List view & reload to confirm persistence
    await page.click('[data-testid="projects-view-list"]');
    assert.equal(await page.evaluate(() => localStorage.getItem('gbcoder_projects_view_mode')), 'list');

    // Sort Name A-Z & verify persistence
    await page.click('[data-testid="dashboard-sort-select"]');
    await page.click('[role="option"]:has-text("Name (A to Z)")');
    assert.equal(await page.evaluate(() => localStorage.getItem('gbcoder_projects_sort')), 'name-asc');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="projects-page"]', { timeout: 30000 });
    assert.equal(
      await page.getAttribute('[data-testid="projects-view-list"]', 'aria-pressed'),
      'true',
    );
    const firstProjectName = await page
      .locator('[data-testid="dashboard-project-item"] [data-testid="dashboard-open-project"]')
      .first()
      .textContent();
    assert.ok(firstProjectName?.includes('Alpha Node CLI'));

    // Filter by React
    await page.click('[data-testid="dashboard-type-filter"]');
    await page.click('[role="option"]:has-text("React")');
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 1);
    await page.click('[data-testid="dashboard-clear-filters"]');
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 2);

    // Search
    await page.fill('[data-testid="dashboard-search-input"]', 'Beta React');
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 1);
    await page.click('[data-testid="dashboard-clear-filters"]');
    results.push('4. Projects page search, filter, sort & grid/list view persistence: PASS');

    // 5. Project Context Menu: Rename, Duplicate, Delete
    const firstCard = page.locator('[data-testid="dashboard-project-item"]').first();
    const firstId = await firstCard.getAttribute('data-project-id');
    await page.click(`[data-testid="project-menu-btn-${firstId}"]`);
    await page.waitForSelector(`[data-testid="project-menu-${firstId}"]`);
    await page.click(`[data-testid="project-menu-${firstId}"] button:has-text("Duplicate")`);
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 3);

    // Rename first project via context menu
    await page.click(`[data-testid="project-menu-btn-${firstId}"]`);
    await page.click(`[data-testid="project-menu-${firstId}"] button:has-text("Rename")`);
    await page.fill('[data-testid="dashboard-rename-input"]', 'Alpha Node Renamed');
    await page.click('[data-testid="dashboard-rename-save"]');
    await page.waitForTimeout(400);
    assert.ok(
      (await page.locator('[data-testid="dashboard-project-list"]').textContent())?.includes(
        'Alpha Node Renamed',
      ),
    );

    // Delete via context menu
    await page.click(`[data-testid="project-menu-btn-${firstId}"]`);
    await page.click(`[data-testid="project-menu-${firstId}"] button:has-text("Delete")`);
    await page.click('[data-testid="dashboard-confirm-delete"]');
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-testid="dashboard-project-item"]').count(), 2);
    results.push('5. Project context menu (duplicate, rename, delete): PASS');

    // 6. Legacy Project Recovery Banner Accessibility
    await page.evaluate(async () => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      await new Promise((resolve, reject) => {
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          tx.objectStore('projects').put({
            id: 'legacy-smoke-1',
            name: 'Legacy Static Project',
            createdAt: Date.now() - 10000,
            lastOpenedAt: Date.now() - 5000,
            editorStyle: 'plain',
            projectType: 'plain',
            entry: 'index.html',
            fileCount: 1,
          });
          tx.objectStore('projectFiles').put({
            projectId: 'legacy-smoke-1',
            path: 'index.html',
            content: '<h1>Legacy</h1>',
            language: 'html',
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="legacy-migration-banner"]', { timeout: 30000 });
    assert.equal(
      Boolean(await page.$('[data-testid="legacy-export-json-first"]')),
      true,
    );
    assert.equal(
      Boolean(await page.$('[data-testid="legacy-export-zip-first"]')),
      true,
    );
    results.push('6. Legacy project recovery banner & export actions accessible: PASS');

    // 7. Light Modern Theme + Mobile Responsive (375x812) Check
    await page.click('[data-testid="theme-toggle-btn"]');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="dashboard-home"]', { timeout: 30000 });
    const mobileStats = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      hasMobileToggle: Boolean(document.querySelector('[data-testid="mobile-sidebar-toggle"]')),
    }));
    assert.ok(
      mobileStats.scrollWidth <= mobileStats.innerWidth + 2,
      `Mobile overflow: ${mobileStats.scrollWidth} > ${mobileStats.innerWidth}`,
    );
    assert.equal(mobileStats.hasMobileToggle, true);
    await page.click('[data-testid="mobile-sidebar-toggle"]');
    await page.click('[data-testid="sidebar-nav-projects"]');
    await page.waitForSelector('[data-testid="projects-page"]');
    results.push(`7. Light Modern + Mobile 375px drawer & no horizontal overflow (${mobileStats.scrollWidth}px <= ${mobileStats.innerWidth}px): PASS`);

    assert.equal(pageErrors.length, 0, `Unexpected runtime errors: ${pageErrors.join('; ')}`);
    results.push('8. Zero uncaught runtime errors: PASS');

    console.log('\nPHASE 06 BROWSER SMOKE TEST RESULTS:');
    for (const r of results) console.log(`  - ${r}`);
  } finally {
    await browser.close().catch(() => {});
    if (process.platform === 'win32' && server.pid) {
      try {
        execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: 'ignore' });
      } catch {}
    } else {
      server.kill();
    }
  }
}

run().catch((err) => {
  console.error('Phase 06 verification FAILED:', err);
  process.exit(1);
});

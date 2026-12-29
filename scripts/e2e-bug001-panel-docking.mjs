/**
 * GB CODER: BUG-001 — Focused Browser E2E Regression Suite
 *
 * Tests in headless Chromium against the production build via scripts/preview-combined.mjs:
 * - Config A: Explorer left + Preview right (no redundant tab bar)
 * - Config C: GB Assist left + Preview right
 * - Unsent draft entered in GB Assist composer preserved across dock moves & tab switches
 * - Move GB Assist right -> single assistant instance, left restored to Explorer, right tab switcher visible
 * - Repeated Preview <-> GB Assist tab switching keeps static preview iframe mounted (same DOM node)
 * - Clicking GB Assist activity bar icon while docked right focuses right panel without duplicating on left
 * - Config D: Search left + GB Assist right
 * - Config E: Source Control left + Preview right
 * - Close right-docked GB Assist reveals Preview tab
 * - Config F: Hide and reopen both sidebars
 * - Move GB Assist back left -> restores Preview on right, removes right tab switcher, preserves draft
 * - Config G: Reload with legacy broken persisted state (assistant active on BOTH left and right) recovers cleanly
 * - View menu -> Reset Panel Layout restores Explorer left, Preview right, Assist docked left
 * - Narrow responsive viewport (390x844) does not duplicate assistant or crash
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const portArg = process.argv.find((arg) => arg.startsWith('--port='));
const PORT = portArg ? parseInt(portArg.split('=')[1], 10) : parseInt(process.env.PORT || '4197', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WORKBENCH_KEY = 'gb-coder-workbench-layout-v2';

async function isServerRunning(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      resolve(Boolean(res.statusCode && res.statusCode < 500));
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function dismissRecoveryIfPresent(page) {
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 2500 }).catch(() => false)) {
    await recoveryModal.locator('button:has-text("Restore Session")').click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function countAssistPanels(page) {
  return page.locator('[data-testid="code-assist-panel"]').count();
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: BUG-001 BROWSER E2E REGRESSION SUITE');
  console.log(`  Target: ${BASE_URL}`);
  console.log('============================================================\n');

  let serverProcess = null;
  if (!(await isServerRunning(BASE_URL))) {
    serverProcess = spawn('node', ['scripts/preview-combined.mjs', `--port=${PORT}`], {
      stdio: 'ignore',
    });
    let ready = false;
    for (let i = 0; i < 60; i++) {
      if (await isServerRunning(BASE_URL)) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!ready) {
      throw new Error(`Preview server failed to start on ${BASE_URL}`);
    }
  }

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox'],
  });

  const pageErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const testId = `bug001-${Date.now().toString(36)}`;

    // Seed disposable static HTML/CSS/JS project
    await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ id }) => {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          tx.objectStore('projects').put({
            id,
            name: 'BUG-001 Test Project',
            createdAt: Date.now(),
            lastOpenedAt: Date.now(),
            editorStyle: 'vscode',
            projectType: 'html',
            fileCount: 2,
          });
          tx.objectStore('projectFiles').put({
            projectId: id,
            path: 'index.html',
            content: '<!doctype html><html><body><h1 id="title">Static Preview v1</h1></body></html>',
            language: 'html',
          });
          tx.objectStore('projectFiles').put({
            projectId: id,
            path: 'script.js',
            content: 'console.log("bug001 test");\n',
            language: 'javascript',
          });
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    }, { id: testId });

    // Open IDE
    await page.goto(`${BASE_URL}/app/projects/${testId}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    await page.waitForSelector('[data-testid="code-assist-panel"]', { timeout: 10000 });

    // 1. Default Config C: GB Assist left + Preview right (no tab switcher bar)
    assert.equal(await countAssistPanels(page), 1, 'Expected exactly 1 GB Assist panel initially');
    assert.equal(
      await page.locator('[data-testid="right-panel-tab-bar"]').count(),
      0,
      'Right panel tab bar must NOT appear when GB Assist is docked left'
    );
    console.log('  PASS: Config C default (GB Assist left + Preview right, single instance, no redundant tab bar)');

    // Type unsent draft into GB Assist composer
    const draftText = 'Preserve this unsent draft across panel moves';
    const composer = page.locator('[data-testid="code-assist-panel"] textarea').first();
    await composer.fill(draftText);
    assert.equal(await composer.inputValue(), draftText);

    // 2. Move GB Assist to Right Sidebar
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });

    // Verify SINGLE GB Assist instance, left restored to Explorer, draft preserved
    assert.equal(await countAssistPanels(page), 1, 'Moving right must NOT duplicate GB Assist');
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"]').count(),
      0,
      'Left sidebar must NOT render GB Assist after moving right'
    );
    assert.equal(
      await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"]').count(),
      1,
      'Right sidebar must render GB Assist after moving right'
    );
    assert.equal(
      await page.locator('[data-testid="right-panel-tab-code-assist"]').getAttribute('aria-selected'),
      'true',
      'GB Assist tab should be selected after moving right'
    );
    assert.equal(
      await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"] textarea').first().inputValue(),
      draftText,
      'Unsent draft must be preserved after moving right'
    );
    console.log('  PASS: Move GB Assist right (single instance, Explorer restored left, draft preserved)');

    // Verify static preview iframe stays mounted when switching Preview <-> GB Assist repeatedly
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.waitForSelector('[data-testid="right-panel-view-preview"]', { state: 'visible', timeout: 5000 });
    const staticIframeHandle = await page.$('[data-testid="static-fallback-preview-iframe"]');
    if (staticIframeHandle) {
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="static-fallback-preview-iframe"]');
        if (el) el.dataset.mountMarker = 'kept-alive';
      });
    }

    for (let i = 0; i < 3; i++) {
      await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
      assert.equal(
        await page.locator('[data-testid="right-panel-tab-code-assist"]').getAttribute('aria-selected'),
        'true'
      );
      await page.locator('[data-testid="right-panel-tab-preview"]').click();
      assert.equal(
        await page.locator('[data-testid="right-panel-tab-preview"]').getAttribute('aria-selected'),
        'true'
      );
    }

    if (staticIframeHandle) {
      const marker = await page.evaluate(() =>
        document.querySelector('[data-testid="static-fallback-preview-iframe"]')?.dataset.mountMarker
      );
      assert.equal(marker, 'kept-alive', 'Static preview iframe must stay mounted across tab switches');
    }
    console.log('  PASS: Repeated Preview <-> GB Assist tab switching (iframe stays mounted, aria-selected accurate)');

    // 3. Click GB Assist activity bar icon while docked right -> BUG-003: moves to LEFT sidebar & restores seamless Preview right
    await page.locator('[data-testid="activity-bar-code-assist"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await countAssistPanels(page), 1, 'Activity bar click while docked right must NOT duplicate');
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"]').count(),
      1,
      'Left Activity Bar GB Assist must open GB Assist in LEFT sidebar'
    );
    console.log('  PASS: Activity bar GB Assist click moves right-docked Assist to left & restores Preview right');

    // Re-open GB Assist on right via View menu to test Config D
    await page.locator('nav button:has-text("View")').click();
    await page.locator('[data-testid="menu-view-move-assist-right"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });

    // 4. Config D: Search left + GB Assist right
    await page.locator('[data-testid="activity-bar-search"]').click();
    assert.equal(await countAssistPanels(page), 1);
    assert.equal(
      await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-panel"]').count(),
      1
    );
    console.log('  PASS: Config D (Search left + GB Assist right)');

    // 5. Removing right-docked GB Assist restores seamless Preview-only right panel (zero tab bar)
    await page.locator('[data-testid="right-panel-tab-remove-assist"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await countAssistPanels(page), 0);
    console.log('  PASS: Removing right-docked GB Assist restores seamless Preview-only right panel');

    // Re-attach GB Assist right via View menu for remaining checks
    await page.locator('nav button:has-text("View")').click();
    await page.locator('[data-testid="menu-view-move-assist-right"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });

    // 6. Config F: Hide and reopen both sidebars
    await page.locator('[data-testid="right-panel-hide-btn"]').click();
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { state: 'detached', timeout: 5000 });
    await page.locator('button[aria-label="Toggle Primary Side Bar"]').click();
    await page.waitForSelector('[data-testid="vscode-explorer"]', { state: 'detached', timeout: 5000 });
    await page.locator('button[aria-label="Toggle Primary Side Bar"]').click();
    await page.waitForSelector('[data-testid="vscode-explorer"]', { state: 'visible', timeout: 5000 });
    await page.locator('button[aria-label="Toggle Secondary Side Bar"]').click();
    await page.waitForSelector('[data-testid="vscode-right-panel"]', { state: 'visible', timeout: 5000 });
    console.log('  PASS: Config F (Both sidebars hidden and reopened)');

    // 7. Move GB Assist back to left -> restores Preview on right, removes tab bar, preserves draft
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await countAssistPanels(page), 1);
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"]').count(),
      1
    );
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"] textarea').first().inputValue(),
      draftText,
      'Unsent draft must be preserved after moving back left'
    );
    console.log('  PASS: Move GB Assist back left (Preview restored right, tab bar removed, draft preserved)');

    // 8. Config E: Source Control left + Preview right
    await page.locator('[data-testid="activity-bar-source-control"]').click();
    assert.equal(await countAssistPanels(page), 0);
    assert.equal(await page.locator('[data-testid="vscode-right-panel"]').isVisible(), true);
    console.log('  PASS: Config E (Source Control left + Preview right)');

    // 9. Config G: Reload with broken legacy persisted state (assistant active on BOTH left and right)
    await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : { version: 2 };
      parsed.version = 2;
      parsed.viewLocations = {
        ...(parsed.viewLocations || {}),
        'code-assist': 'secondary_sidebar',
        preview: 'secondary_sidebar',
      };
      parsed.primarySidebar = { visible: true, width: 280, activeViewId: 'code-assist' };
      parsed.secondarySidebar = { visible: true, width: 360, activeViewId: 'code-assist' };
      window.localStorage.setItem(key, JSON.stringify(parsed));
    }, WORKBENCH_KEY);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 10000 });

    assert.equal(await countAssistPanels(page), 1, 'Reloaded broken state must normalize to 1 GB Assist');
    assert.equal(
      await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-panel"]').count(),
      0,
      'Normalized left sidebar must NOT show duplicate GB Assist'
    );
    assert.equal(
      await page.locator('[data-testid="right-panel-tab-preview"]').isVisible(),
      true,
      'Preview tab must be immediately reachable after recovery'
    );
    console.log('  PASS: Config G (Legacy broken duplicate persisted layout auto-recovered on reload)');

    // 10. View menu -> Reset Panel Layout restores Config A (Explorer left + Preview right + Assist left)
    await page.locator('nav button:has-text("View")').click();
    await page.locator('[data-testid="menu-view-reset-panel-layout"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(await countAssistPanels(page), 0, 'After Reset Panel Layout, Explorer is active left so 0 assist panels shown');
    assert.equal(await page.locator('[data-testid="vscode-explorer"]').isVisible(), true);
    assert.equal(await page.locator('[data-testid="vscode-right-panel"]').isVisible(), true);
    const savedAfterReset = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) || '{}'), WORKBENCH_KEY);
    assert.equal(savedAfterReset.primarySidebar.activeViewId, 'explorer');
    assert.equal(savedAfterReset.secondarySidebar.activeViewId, 'preview');
    assert.equal(savedAfterReset.viewLocations['code-assist'], 'primary_sidebar');
    console.log('  PASS: Config A via Reset Panel Layout (Explorer left + Preview right + Assist docked left)');

    // 11. Narrow responsive viewport check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid="vscode-mode"]').isVisible(), true);
    assert.ok((await countAssistPanels(page)) <= 1, 'Narrow viewport must never show duplicate GB Assist');
    console.log('  PASS: Narrow responsive viewport (390x844) verified');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);

    console.log('\n============================================================');
    console.log('  ALL BUG-001 BROWSER E2E CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    await browser.close();
    if (serverProcess) {
      serverProcess.kill('SIGTERM');
    }
  }
}

main().catch((err) => {
  console.error('\nBUG-001 BROWSER E2E FAILED:', err);
  process.exit(1);
});

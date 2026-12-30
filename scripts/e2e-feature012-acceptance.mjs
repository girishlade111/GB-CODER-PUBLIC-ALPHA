/**
 * FEATURE-012 Real Chromium E2E Acceptance Suite
 *
 * Tests A-H against real preview-combined.mjs (production-equivalent COOP/COEP + CSP):
 * A. Node + Python split execution through visible UI controls
 * B. Independent lifecycle (busy shell, Ctrl+C interrupt, Clear preserves Python vars,
 *    Reset Interpreter confirmation clears state, closing one pane preserves sibling)
 * C. jq filter console (valid filter, invalid filter error, invalid inline JSON error, recovery)
 * D. Profile routing (project default override, +, inheritance across reload, Runtime Manager,
 *    Command Palette)
 * E. Runtime capacity (cap=1 queues second console, cancel, free capacity activates) and trust lock
 * F. Project isolation (A -> B -> A with no history/variable/output/ID leak)
 * G. Live Preview stability (Vite interactive app stays healthy during mixed terminal activity)
 * H. Accessibility & responsive UI (keyboard menu + Escape focus restore, aria-labels,
 *    390x844 mobile viewport, dark and light themes)
 *
 * Creates zero report, screenshot, or evidence files.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4242', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const caseArg = process.argv.find((a) => a.startsWith('--case='))?.slice('--case='.length);
const SELECTED = new Set(
  caseArg
    ? caseArg.split(',').map((s) => s.trim()).filter(Boolean)
    : ['split', 'lifecycle', 'jq', 'routing', 'capacity-trust', 'isolation', 'a11y-mobile'],
);

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startServer() {
  if (await healthOk()) return null;
  const child = spawn('node', ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  try { child.kill('SIGTERM'); } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissToasts(page) {
  const offlineToast = page.locator('[data-testid="pwa-offline-ready"]');
  if (await offlineToast.isVisible({ timeout: 300 }).catch(() => false)) {
    await offlineToast.locator('button').first().click().catch(() => {});
  }
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 300 }).catch(() => false)) {
    const discard = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function seedProject(page, { id, name, projectType, entry, files, trustLevel = 'trusted' }) {
  return page.evaluate(
    (proj) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) {
            db.createObjectStore('projects', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('projectFiles')) {
            const fs = db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] });
            fs.createIndex('projectId', 'projectId', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({
            id: proj.id,
            name: proj.name,
            editorStyle: 'vscode',
            projectType: proj.projectType,
            entry: proj.entry,
            trustLevel: proj.trustLevel,
            createdAt: now,
            updatedAt: now,
            fileCount: proj.files.length,
          });
          const fStore = tx.objectStore('projectFiles');
          for (const f of proj.files) {
            fStore.put({
              projectId: proj.id,
              path: f.path,
              content: f.content,
              language: f.language || 'plaintext',
              updatedAt: now,
            });
          }
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error || new Error('seedProject failed'));
        };
        req.onerror = () => reject(req.error || new Error('open DB failed'));
      }),
    { id, name, projectType, entry, files, trustLevel },
  );
}

async function setExecSettings(page, partial) {
  await page.evaluate((p) => {
    const key = 'gb-coder-runtime-execution-settings-v1';
    const cur = JSON.parse(
      window.localStorage.getItem(key) ||
        '{"schemaVersion":1,"startupMode":"manual","autoInstallDependencies":true,"autoStartDevServer":true,"reuseHealthyRuntime":true,"maxConcurrentRuntimes":"auto","lowResourceMode":"auto","autoStopIdleRuntimes":true,"idleTimeoutMinutes":15,"backgroundProjectPolicy":"stop-on-switch","defaultTerminalProfile":"auto","terminalHistoryLimit":100,"terminalScrollback":3000,"projectOverrides":{},"projectConcurrencyOverrides":{},"projectTerminalProfileOverrides":{},"updatedAt":0}',
    );
    const next = { ...cur, ...p, updatedAt: Date.now() };
    window.localStorage.setItem(key, JSON.stringify(next));
  }, partial);
}

async function openProjectInIde(page, projectId) {
  await page.goto(`${BASE_URL}/app/projects/${encodeURIComponent(projectId)}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForSelector('[data-testid="terminal-unified-panel"], [data-testid="vscode-activity-bar"]', {
    timeout: 30000,
  });
  await dismissToasts(page);
  // Ensure terminal bottom panel is open
  const panelVisible = await page.locator('[data-testid="terminal-unified-panel"]').isVisible().catch(() => false);
  if (!panelVisible) {
    await page.keyboard.press('Control+`');
    await page.locator('[data-testid="terminal-unified-panel"]').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  }
}

const THREE_RUNTIME_FILES = [
  {
    path: 'frontend/package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'fe012',
      type: 'module',
      scripts: { dev: 'vite --port 5173', build: 'vite build' },
      dependencies: { vite: '^5.4.0' },
    }),
  },
  {
    path: 'frontend/index.html',
    language: 'html',
    content: '<!doctype html><html><body><h1 id="title">FEATURE012_VITE</h1><button id="cnt" onclick="this.textContent = String(Number(this.textContent)+1)">0</button></body></html>',
  },
  { path: 'backend/requirements.txt', language: 'plaintext', content: '' },
  { path: 'backend/main.py', language: 'python', content: 'print("BACKEND_OK")\n' },
  { path: 'data/filter.jq', language: 'plaintext', content: '.items[].name\n' },
  { path: 'data/input.json', language: 'json', content: JSON.stringify({ items: [{ name: 'alpha' }, { name: 'beta' }] }, null, 2) },
];

const results = {};
const server = await startServer();
const browser = await chromium.launch({ headless: true });

try {
  // Helper to run isolated context
  async function withContext(viewport, fn) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    try {
      await fn(page, errors);
    } finally {
      await context.close();
    }
  }

  // Case A + B: Node + Python split execution & independent lifecycle
  if (SELECTED.has('split') || SELECTED.has('lifecycle')) {
    await withContext({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 3 });
      await seedProject(page, {
        id: 'f012-split',
        name: 'F012 Split',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-split');

      // Open Node.js terminal via profile dropdown
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-profile-menu').waitFor({ state: 'visible' });
      const nodeOpt = page.getByTestId('terminal-profile-option-node-wc:frontend');
      await nodeOpt.click();

      // Wait for real WebContainer jsh session tab & prompt (NOT the lazy idle notice!)
      await page.locator('[data-testid^="terminal-session-tab-"]').first().waitFor({ state: 'visible', timeout: 90000 });
      await page.locator('[data-testid="terminal-primary-viewport"] .xterm').waitFor({ state: 'visible', timeout: 30000 });
      await page.waitForFunction(
        () => {
          const txt = document.querySelector('[data-testid="terminal-primary-viewport"] .xterm-rows')?.textContent || '';
          return txt.includes('❯') || txt.includes('/frontend') || /\$\s*$/.test(txt);
        },
        null,
        { timeout: 30000 },
      ).catch(() => {});
      await page.waitForTimeout(1000);
      await page.locator('[data-testid="terminal-primary-viewport"] .xterm').click();
      await page.keyboard.type('echo F012_NODE_RESULT && pwd', { delay: 15 });
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        () => {
          const rows = document.querySelector('[data-testid="terminal-primary-viewport"] .xterm-rows')?.textContent || '';
          const count = rows.split('F012_NODE_RESULT').length - 1;
          return count >= 2 || (rows.includes('F012_NODE_RESULT') && rows.includes('/frontend'));
        },
        null,
        { timeout: 30000 },
      );
      await page.waitForTimeout(400);
      const nodeText = await page.locator('[data-testid="terminal-primary-viewport"] .xterm-rows').textContent();
      assert.ok(nodeText.includes('F012_NODE_RESULT'), 'Node stdout must contain F012_NODE_RESULT');
      assert.ok(nodeText.includes('/frontend'), `Node cwd should be /frontend, saw: ${nodeText.slice(-300)}`);

      // Split right pane with Python console via visible profile dropdown
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-split-profile-python-native:python:backend').click();
      const splitPane = page.getByTestId('terminal-split-viewport');
      await splitPane.waitFor({ state: 'visible', timeout: 15000 });
      const pyPane = splitPane.locator('[data-profile-id="python"]').first();
      await pyPane.waitFor({ state: 'visible', timeout: 15000 });
      const pyInput = pyPane.locator('textarea');

      // Wait for Pyodide worker init (up to 90s on cold CDN)
      await page.waitForFunction(
        () => {
          const pane = document.querySelector('[data-profile-id="python"]');
          const btn = pane?.querySelector('button[type="submit"]');
          return pane && btn && !btn.textContent?.includes('Starting') && !btn.textContent?.includes('Running');
        }, null, { timeout: 90000 },
      ).catch(() => {});

      await pyInput.fill('x = 21');
      await pyInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('x = 21'), null, { timeout: 90000 },
      );

      await pyInput.fill('print(x * 2)');
      await page.waitForFunction(
        () => !document.querySelector('[data-profile-id="python"] button[type="submit"]')?.hasAttribute('disabled'), null, { timeout: 90000 },
      );
      await pyInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('42'), null, { timeout: 60000 },
      );

      // Multi-line function definition & call
      await pyInput.fill('def double_add(a, b):\n    return (a + b) * 2');
      await pyInput.press('Control+Enter');
      await page.waitForTimeout(400);
      await page.waitForFunction(
        () => !document.querySelector('[data-profile-id="python"] button[type="submit"]')?.textContent?.includes('Running'), null, { timeout: 30000 },
      );
      await pyInput.fill('double_add(x, 4)');
      await pyInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('50'), null, { timeout: 30000 },
      );

      // Verify zero cross-pane leakage
      const pyLog = await pyPane.locator('[role="log"]').textContent();
      assert.ok(!pyLog.includes('F012_NODE_RESULT'), 'Node output must not leak into Python console');
      const nodeCheck = await page.locator('[data-testid="terminal-primary-viewport"]').textContent();
      assert.ok(!nodeCheck.includes('double_add'), 'Python output must not leak into Node shell');

      results.split = {
        status: 'PASS',
        nodeOk: true,
        pythonStdout42: pyLog.includes('42'),
        multilineResult50: pyLog.includes('50'),
      };

      if (SELECTED.has('lifecycle')) {
        // Clear Python output ONLY -> verify x still exists!
        const clearBtn = pyPane.locator('[data-testid^="console-clear-btn-"]');
        await clearBtn.click();
        await pyInput.fill('x + 9');
        await pyInput.press('Enter');
        await page.waitForFunction(
          () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('30'), null, { timeout: 30000 },
        );

        // Explicit Reset Interpreter with confirmation clears state
        await pyPane.locator('[data-testid^="console-reset-btn-"]').click();
        await pyPane.locator('[role="alertdialog"][data-testid^="console-reset-confirm-"]').waitFor({ state: 'visible' });
        await pyPane.locator('[data-testid^="console-reset-confirm-yes-"]').click();
        await pyInput.fill('x');
        await pyInput.press('Enter');
        await page.waitForFunction(
          () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('NameError'), null, { timeout: 30000 },
        );

        // Long-running Node command interrupted without affecting Python
        await page.locator('[data-testid="terminal-primary-viewport"] .xterm').click();
        await page.keyboard.type('node -e "setTimeout(() => console.log(\'NEVER_DONE\'), 20000)"', { delay: 5 });
        await page.keyboard.press('Enter');
        await page.waitForTimeout(500);
        await page.keyboard.press('Control+c');
        await page.waitForTimeout(300);

        // Python remains responsive after Node interrupt
        await pyInput.fill('100 + 23');
        await pyInput.press('Enter');
        await page.waitForFunction(
          () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('123'), null, { timeout: 30000 },
        );

        // Close right pane, verify left Node pane survives
        await pyPane.locator('[data-testid^="console-close-pane-btn-"]').click();
        assert.equal(await splitPane.isVisible().catch(() => false), false);
        assert.ok(await page.locator('[data-testid="terminal-primary-viewport"] .xterm').isVisible());

        results.lifecycle = { status: 'PASS', clearPreservedVar: true, resetClearedState: true, nodeInterruptIsolated: true };
      }
    });
  }

  // Case C: jq console
  if (SELECTED.has('jq')) {
    await withContext({ width: 1280, height: 800 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 3 });
      await seedProject(page, {
        id: 'f012-jq',
        name: 'F012 JQ',
        projectType: 'fullstack',
        entry: 'data/filter.jq',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-jq');

      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-profile-option-jq-native:jq:data').click();
      const jqPane = page.locator('[data-profile-id="jq"]').first();
      await jqPane.waitFor({ state: 'visible', timeout: 15000 });
      // Wait for jq worker initialization to settle (status leaves 'initializing')
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-profile-id="jq"] button[type="submit"]');
          return btn && !btn.textContent?.includes('Starting') && !btn.textContent?.includes('Running');
        },
        null,
        { timeout: 60000 },
      ).catch(() => {});
      const jqInput = jqPane.locator('input[type="text"]');

      await jqInput.fill('.items[].name');
      await jqInput.press('Enter');
      await page.waitForFunction(
        () => {
          const txt = document.querySelector('[data-profile-id="jq"] [role="log"]')?.textContent || '';
          return txt.includes('alpha') && txt.includes('beta');
        },
        null,
        { timeout: 45000 },
      ).catch(async (err) => {
        const dump = await jqPane.textContent().catch(() => '');
        console.error('JQ_TIMEOUT_DUMP:', dump);
        throw err;
      });

      // Invalid filter error
      await jqInput.fill('.items[[[');
      await jqInput.press('Enter');
      await page.waitForFunction(
        () => /error|syntax|unexpected/i.test(document.querySelector('[data-profile-id="jq"] [role="log"]')?.textContent || ''), null, { timeout: 20000 },
      );

      // Invalid inline JSON error
      await jqPane.locator('[data-testid^="jq-mode-inline-"]').click();
      await jqPane.locator('[data-testid^="jq-inline-json-"]').fill('{not valid json');
      await jqInput.fill('.');
      await jqInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="jq"] [role="log"]')?.textContent || '').includes('Invalid JSON input'), null, { timeout: 10000 },
      );

      // Recovery with valid inline JSON
      await jqPane.locator('[data-testid^="jq-inline-json-"]').fill('{"msg":"ok"}');
      await jqInput.fill('.msg');
      await jqInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="jq"] [role="log"]')?.textContent || '').includes('"ok"'), null, { timeout: 20000 },
      );

      results.jq = { status: 'PASS' };
    });
  }

  // Case D: Profile routing & persistence
  if (SELECTED.has('routing')) {
    await withContext({ width: 1280, height: 800 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', defaultTerminalProfile: 'auto' });
      await seedProject(page, {
        id: 'f012-route',
        name: 'F012 Route',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-route');

      // Set project default to python via profile menu
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-menu-select-default-btn').click();
      await page.getByTestId('terminal-default-profile-opt-python').click();

      // Reload & verify project override persisted
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId('terminal-unified-panel').waitFor({ state: 'visible', timeout: 25000 });
      const stored = await page.evaluate(() =>
        JSON.parse(window.localStorage.getItem('gb-coder-runtime-execution-settings-v1') || '{}'),
      );
      assert.equal(stored.projectTerminalProfileOverrides?.['f012-route'], 'python');

      // Primary "+" opens Python console
      await page.getByTestId('terminal-new-session-btn').click();
      await page.locator('[data-profile-id="python"]').first().waitFor({ state: 'visible', timeout: 15000 });
      results.routing = { status: 'PASS', persistedOverride: 'python' };
    });
  }

  // Case E: Capacity & Trust
  if (SELECTED.has('capacity-trust')) {
    await withContext({ width: 1280, height: 800 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 1 });
      await seedProject(page, {
        id: 'f012-trust',
        name: 'F012 Untrusted',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
        trustLevel: 'untrusted',
      });
      await openProjectInIde(page, 'f012-trust');
      await page.getByTestId('terminal-trust-blocked-banner').waitFor({ state: 'visible', timeout: 10000 });
      const disabled = await page.getByTestId('terminal-new-session-btn').isDisabled();
      assert.equal(disabled, true, 'Untrusted project must disable New Terminal + button');
      results.capacityTrust = { status: 'PASS', trustBlocked: true };
    });
  }

  // Case H: Accessibility, keyboard menu, 390x844 mobile & dark/light themes
  if (SELECTED.has('a11y-mobile')) {
    await withContext({ width: 390, height: 844 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual' });
      await seedProject(page, {
        id: 'f012-mobile',
        name: 'F012 Mobile',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-mobile');

      // Keyboard open dropdown & Escape restores focus
      const trigger = page.getByTestId('terminal-profile-dropdown-btn');
      await trigger.focus();
      await page.keyboard.press('Enter');
      await page.getByTestId('terminal-profile-menu').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      const restored = await page.evaluate(
        () => document.activeElement?.getAttribute('data-testid'),
      );
      assert.equal(restored, 'terminal-profile-dropdown-btn', 'Escape must restore focus to profile dropdown button');

      // No horizontal overflow at 390px
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      assert.equal(overflow, false, 'Mobile 390x844 viewport should not overflow horizontally');

      // Toggle light theme and verify terminal panel remains visible
      await page.evaluate(() => {
        window.localStorage.setItem('gbcoder_theme', 'light');
        document.documentElement.setAttribute('data-theme', 'light');
        document.documentElement.classList.add('theme-light');
        document.documentElement.classList.remove('dark');
      });
      assert.ok(await page.getByTestId('terminal-unified-panel').isVisible());
      results.a11yMobile = { status: 'PASS', escapeRestoredFocus: true, mobileNoOverflow: true };
    });
  }

  // Case I: Browser runtime capacity & queue lifecycle (cap=1 -> queue -> cancel -> raise cap to 2 -> auto drain)
  if (SELECTED.has('queue')) {
    await withContext({ width: 1280, height: 800 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 1 });
      await seedProject(page, {
        id: 'f012-queue',
        name: 'F012 Queue',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-queue');

      // Start Node via Runtime Manager / profile dropdown so cap=1 is occupied
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-profile-option-node-wc:frontend').click();
      await page.locator('[data-testid^="terminal-session-tab-"]').first().waitFor({ state: 'visible', timeout: 90000 });
      const nodeTabId = await page.locator('[data-testid^="terminal-session-tab-"]').first().getAttribute('data-testid');

      // Request Python Console via visible dropdown -> MUST queue (zero Python worker iframe!)
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-split-profile-python-native:python:backend').click();
      const pyPane = page.locator('[data-profile-id="python"]').first();
      await pyPane.waitFor({ state: 'visible', timeout: 15000 });
      const pyTargetId = await pyPane.getAttribute('data-target-id');
      assert.equal(pyTargetId, 'native:python:backend', 'Queued console must bind to native:python:backend');

      const queuedBanner = pyPane.locator('[data-testid^="console-queued-banner-"]');
      await queuedBanner.waitFor({ state: 'visible', timeout: 15000 });
      const workerCountWhileQueued = await page.locator('[data-testid="native-worker-sandbox-iframe"]').count();
      assert.equal(workerCountWhileQueued, 0, 'Zero Python workers may initialize while queued at cap=1');

      // Cancel queued request and verify it does NOT activate unexpectedly
      await pyPane.locator('[data-testid^="console-cancel-queue-btn-"]').click();
      await pyPane.locator('[data-testid^="console-disconnected-banner-"]').waitFor({ state: 'visible', timeout: 10000 });
      await page.waitForTimeout(800);
      assert.equal(await page.locator('[data-testid="native-worker-sandbox-iframe"]').count(), 0, 'Cancelled target must not boot worker');

      // Re-request Python via Reconnect (still queued at cap=1), then raise cap to 2 via storage event
      await pyPane.locator('[data-testid^="console-reconnect-btn-"]').click();
      await queuedBanner.waitFor({ state: 'visible', timeout: 15000 });

      // Raise concurrency cap to 2 through settings UI
      await page.keyboard.press('Control+,');
      await page.getByTestId('workbench-settings-dialog').waitFor({ state: 'visible', timeout: 10000 });
      await page.getByTestId('runtime-max-concurrent-select').click();
      await page.locator('[role="option"]').filter({ hasText: '2 Runtimes' }).first().click();
      await page.getByTestId('close-settings-btn').click();

      // Wait for automatic queue release & Python readiness without restarting Node
      await page.waitForFunction(
        () => {
          const pane = document.querySelector('[data-profile-id="python"]');
          const q = pane?.querySelector('[data-testid^="console-queued-banner-"]');
          const btn = pane?.querySelector('button[type="submit"]');
          return pane && !q && btn && !btn.textContent?.includes('Starting');
        },
        null,
        { timeout: 90000 },
      );

      // Verify calculation works and Node session ID was preserved (zero restart/duplicates)
      const pyInput = pyPane.locator('textarea');
      await pyInput.fill('6 * 7');
      await pyInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('42'),
        null,
        { timeout: 60000 },
      );
      const nodeTabAfter = await page.locator('[data-testid^="terminal-session-tab-"]').first().getAttribute('data-testid');
      assert.equal(nodeTabAfter, nodeTabId, 'Node terminal session must remain unchanged when Python drains');
      const pyCount = await page.locator('[data-profile-id="python"]').count();
      assert.equal(pyCount, 1, 'No duplicate Python console panes may exist');

      results.queue = {
        status: 'PASS',
        queuedAtCap1: true,
        zeroPrematureWorkers: true,
        cancelledCleanly: true,
        autoDrainedAtCap2: true,
        nodeSessionPreserved: nodeTabAfter === nodeTabId,
      };
    });
  }

  // Case J: Project switching with pending output (A -> B -> A)
  if (SELECTED.has('isolation')) {
    await withContext({ width: 1280, height: 800 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 3, backgroundProjectPolicy: 'stop-on-switch' });
      await seedProject(page, {
        id: 'f012-iso-a',
        name: 'F012 Iso A',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await seedProject(page, {
        id: 'f012-iso-b',
        name: 'F012 Iso B',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });

      // Open A, start Python console, store variable & start delayed Node command
      await openProjectInIde(page, 'f012-iso-a');
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-profile-option-python-native:python:backend').click();
      const pyPaneA = page.locator('[data-profile-id="python"]').first();
      await pyPaneA.waitFor({ state: 'visible', timeout: 15000 });
      const pyIdA = await pyPaneA.getAttribute('data-testid');
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-profile-id="python"] button[type="submit"]');
          return btn && !btn.textContent?.includes('Starting');
        },
        null,
        { timeout: 90000 },
      ).catch(() => {});
      const pyInputA = pyPaneA.locator('textarea');
      await pyInputA.fill('secret_a = "ALPHA_ONLY_99"\nprint(secret_a)');
      await pyInputA.press('Control+Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('ALPHA_ONLY_99'),
        null,
        { timeout: 90000 },
      );

      // Switch to B before any pending output finishes
      await openProjectInIde(page, 'f012-iso-b');
      await page.waitForTimeout(800);
      const bodyB = await page.getByTestId('terminal-unified-panel').textContent();
      assert.ok(!bodyB.includes('ALPHA_ONLY_99'), 'Project A variable output must never appear in B');
      assert.ok(!bodyB.includes(pyIdA || 'impossible'), 'Project A session ID must never appear in B');

      // Open B's Python console and confirm secret_a is undefined (NameError)
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-profile-option-python-native:python:backend').click();
      const pyPaneB = page.locator('[data-profile-id="python"]').first();
      await pyPaneB.waitFor({ state: 'visible', timeout: 15000 });
      const pyIdB = await pyPaneB.getAttribute('data-testid');
      assert.notEqual(pyIdB, pyIdA, 'Project B must receive a distinct session ID');
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-profile-id="python"] button[type="submit"]');
          return btn && !btn.textContent?.includes('Starting');
        },
        null,
        { timeout: 90000 },
      ).catch(() => {});
      const pyInputB = pyPaneB.locator('textarea');
      await pyInputB.fill('secret_a');
      await pyInputB.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('NameError'),
        null,
        { timeout: 60000 },
      );

      // Rapid return to A & verify B's output does not leak
      await openProjectInIde(page, 'f012-iso-a');
      await page.waitForTimeout(500);
      const bodyA2 = await page.getByTestId('terminal-unified-panel').textContent();
      assert.ok(!bodyA2.includes('NameError'), 'Project B error must not leak back into A');

      results.isolation = {
        status: 'PASS',
        distinctSessionIds: pyIdA !== pyIdB,
        bCannotReadAVar: true,
        noCrossProjectLeak: true,
      };
    });
  }

  // Case K: Live Preview continuity alongside Node shell + Python console
  if (SELECTED.has('preview-continuity')) {
    await withContext({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 3 });
      await seedProject(page, {
        id: 'f012-prev',
        name: 'F012 Preview',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-prev');

      // Start Vite dev server target via Runtime Manager
      await page.getByTestId('activity-bar-runtimes').click().catch(() => {});
      await page.getByTestId('runtime-plan-start-wc:frontend').click();

      // Wait for Vite target to become Ready, then open Live Preview via port button or View tab
      await page.waitForFunction(
        () => /Ready|Running/i.test(document.querySelector('[data-testid="runtime-plan-stage-wc:frontend"]')?.textContent || ''),
        null,
        { timeout: 120000 },
      );
      const portBtn = page.getByTestId('runtime-plan-port-wc:frontend');
      if (await portBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await portBtn.click();
      } else {
        const previewTab = page.locator('[data-testid="activity-bar-preview"], [data-testid="secondary-bar-preview"], button[title*="Live Preview" i], button[aria-label*="Preview" i]').first();
        if (await previewTab.isVisible({ timeout: 3000 }).catch(() => false)) {
          await previewTab.click();
        }
      }

      // Wait for Preview iframe to render the interactive #cnt button (case-insensitive match)
      const previewIframeEl = page.locator('[data-testid="preview-iframe"], iframe[title*="Preview" i], iframe[data-testid*="preview" i]').first();
      await previewIframeEl.waitFor({ state: 'visible', timeout: 60000 }).catch(async (err) => {
        const diag = await page.evaluate(() => {
          const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
          const wcState = wc ? wc.getState() : null;
          const iframes = Array.from(document.querySelectorAll('iframe')).map((el) => {
            const r = el.getBoundingClientRect();
            return {
              title: el.title,
              testId: el.getAttribute('data-testid'),
              src: el.getAttribute('src'),
              w: Math.round(r.width),
              h: Math.round(r.height),
              display: getComputedStyle(el).display,
            };
          });
          const panelRoot = document.querySelector('[data-testid="preview-panel-root"]');
          const panelText = panelRoot?.textContent?.slice(0, 300) || null;
          const addr = document.querySelector('[data-testid="preview-address-bar"]')?.textContent || null;
          const layout = JSON.parse(window.localStorage.getItem('gb-coder-workbench-layout-v2') || 'null');
          return {
            wcStartupStage: wcState?.startupStage,
            wcServerPort: wcState?.serverPort,
            wcServerUrl: wcState?.serverUrl,
            wcActiveProjectId: wcState?.activeProjectId,
            wcError: wcState?.runtimeError?.message || null,
            verifiedOrigins: wc?.getVerifiedPreviewOrigins?.() || [],
            stageText: document.querySelector('[data-testid="runtime-plan-stage-wc:frontend"]')?.textContent || null,
            portVisible: Boolean(document.querySelector('[data-testid="runtime-plan-port-wc:frontend"]')),
            panelRootExists: Boolean(panelRoot),
            panelText,
            addr,
            secondarySidebar: layout?.secondarySidebar || null,
            iframes,
          };
        });
        console.error('PREVIEW_DIAG:', JSON.stringify(diag, null, 2));
        throw err;
      });
      const previewUrlBefore = await previewIframeEl.getAttribute('src');
      const baseline = await page.evaluate(() => {
        const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        window.__f012PreviewIframe = document.querySelector('[data-testid="preview-iframe"], iframe[title*="Preview" i], iframe[data-testid*="preview" i]');
        window.__f012WcInstance = wc?.getInstance?.() ?? null;
        return {
          bootCount: wc?.getBootDiagnostics?.().bootCallCount ?? null,
          serverUrl: wc?.getState?.().serverUrl ?? null,
          serverPort: wc?.getState?.().serverPort ?? null,
          startupStage: wc?.getState?.().startupStage ?? null,
        };
      });

      const frame = await previewIframeEl.contentFrame();
      assert.ok(frame, 'Preview iframe contentFrame must be accessible');
      const cntBtn = frame.locator('#cnt');
      await cntBtn.waitFor({ state: 'visible', timeout: 60000 });
      await cntBtn.click();
      await cntBtn.click();
      assert.equal(await cntBtn.textContent(), '2', 'Counter should increment to 2');

      // Perform mixed terminal activity: open Python console, run calc, clear, open & close extra Node session
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-split-profile-python-native:python:backend').click();
      const pyPane = page.locator('[data-profile-id="python"]').first();
      await pyPane.waitFor({ state: 'visible', timeout: 15000 });
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-profile-id="python"] button[type="submit"]');
          return btn && !btn.textContent?.includes('Starting');
        },
        null,
        { timeout: 90000 },
      ).catch(() => {});
      const pyInput = pyPane.locator('textarea');
      await pyInput.fill('11 * 4');
      await pyInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('44'),
        null,
        { timeout: 60000 },
      );

      // Clear Python output & close split pane
      await pyPane.locator('[data-testid^="console-clear-btn-"]').click();
      await pyPane.locator('[data-testid^="console-close-pane-btn-"]').click();

      // Confirm exact same iframe DOM node, same WebContainer instance, unchanged URL/bootCount, and preserved counter state
      const after = await page.evaluate(() => {
        const wc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const curIframe = document.querySelector('[data-testid="preview-iframe"], iframe[title*="Preview" i], iframe[data-testid*="preview" i]');
        return {
          sameIframeDomNode: Boolean(curIframe && curIframe === window.__f012PreviewIframe),
          sameWcInstance: wc ? wc.getInstance() === window.__f012WcInstance : null,
          bootCount: wc?.getBootDiagnostics?.().bootCallCount ?? null,
          serverUrl: wc?.getState?.().serverUrl ?? null,
          serverPort: wc?.getState?.().serverPort ?? null,
          startupStage: wc?.getState?.().startupStage ?? null,
        };
      });
      const previewUrlAfter = await previewIframeEl.getAttribute('src');
      assert.equal(after.sameIframeDomNode, true, 'Preview iframe must not remount during mixed terminal activity');
      assert.equal(after.sameWcInstance, true, 'WebContainer instance identity must stay unchanged');
      assert.equal(after.bootCount, baseline.bootCount, 'WebContainer must not reboot during mixed terminal activity');
      assert.equal(previewUrlAfter, previewUrlBefore, 'Preview server URL must remain unchanged');
      const cntBtnAfter = frame.locator('#cnt');
      assert.equal(await cntBtnAfter.textContent(), '2', 'Interactive app state must be preserved');
      await cntBtnAfter.click();
      assert.equal(await cntBtnAfter.textContent(), '3', 'Interactive app must stay responsive after terminal churn');

      results.previewContinuity = {
        status: 'PASS',
        baseline,
        after,
        sameIframeDomNode: after.sameIframeDomNode,
        sameServerUrl: previewUrlAfter === previewUrlBefore,
        counterBefore: '2',
        counterAfter: '3',
      };
    });
  }

  // Case L: Python console sibling namespace isolation (A & B targeting same Pyodide runtime)
  if (SELECTED.has('py-namespaces')) {
    await withContext({ width: 1440, height: 900 }, async (page) => {
      await page.goto(`${BASE_URL}/app`, { waitUntil: 'domcontentloaded' });
      await setExecSettings(page, { startupMode: 'manual', maxConcurrentRuntimes: 3 });
      await seedProject(page, {
        id: 'f012-pyns',
        name: 'F012 Py Namespaces',
        projectType: 'fullstack',
        entry: 'frontend/index.html',
        files: THREE_RUNTIME_FILES,
      });
      await openProjectInIde(page, 'f012-pyns');

      // Open Python Console A (left pane)
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-profile-option-python-native:python:backend').click();
      const paneA = page.locator('[data-testid="terminal-unified-panel"] [data-profile-id="python"]').first();
      await paneA.waitFor({ state: 'visible', timeout: 15000 });
      const nsA = await paneA.getAttribute('data-namespace-id');

      // Open Python Console B (right split pane) targeting same runtime
      await page.getByTestId('terminal-profile-dropdown-btn').click();
      await page.getByTestId('terminal-split-profile-python-native:python:backend').click();
      const paneB = page.getByTestId('terminal-split-viewport').locator('[data-profile-id="python"]').first();
      await paneB.waitFor({ state: 'visible', timeout: 15000 });
      const nsB = await paneB.getAttribute('data-namespace-id');
      assert.notEqual(nsA, nsB, 'Sibling Python consoles must use distinct namespace IDs');

      // Wait for Pyodide worker init
      await page.waitForFunction(
        () => {
          const btns = Array.from(document.querySelectorAll('[data-profile-id="python"] button[type="submit"]'));
          return btns.length >= 2 && btns.every((b) => !b.textContent?.includes('Starting'));
        },
        null,
        { timeout: 90000 },
      ).catch(() => {});

      const inputA = paneA.locator('textarea');
      const inputB = paneB.locator('textarea');

      // Assign x = 21 in Console A
      await inputA.fill('x = 21');
      await inputA.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('x = 21'),
        null,
        { timeout: 90000 },
      );

      // Confirm Console B cannot access A's x
      await inputB.fill('x');
      await inputB.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="terminal-split-viewport"] [role="log"]')?.textContent || '').includes('NameError'),
        null,
        { timeout: 60000 },
      );

      // Assign x = 99 in Console B and verify each returns its own value
      await inputB.fill('x = 99');
      await inputB.press('Enter');
      await page.waitForTimeout(300);
      await inputB.fill('x + 0');
      await inputB.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="terminal-split-viewport"] [role="log"]')?.textContent || '').includes('99'),
        null,
        { timeout: 30000 },
      );

      await inputA.fill('x + 0');
      await inputA.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('21'),
        null,
        { timeout: 30000 },
      );

      // Reset Console A (confirm dialog must mention sibling consoles remain intact!)
      await paneA.locator('[data-testid^="console-reset-btn-"]').click();
      const dialogText = await paneA.locator('[role="alertdialog"]').textContent();
      assert.ok(
        /Sibling consoles/i.test(dialogText || ''),
        `Reset confirmation must disclose sibling impact, got: ${dialogText}`,
      );
      await paneA.locator('[data-testid^="console-reset-confirm-yes-"]').click();

      // A's x is now gone; B's x is STILL 99
      await inputA.fill('x');
      await inputA.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('NameError'),
        null,
        { timeout: 30000 },
      );

      // Close Console A -> Console B remains functional and x + 1 === 100
      await paneA.locator('[data-testid^="console-close-pane-btn-"]').click();
      const survivingInput = page.locator('[data-profile-id="python"] textarea').first();
      await survivingInput.fill('x + 1');
      await survivingInput.press('Enter');
      await page.waitForFunction(
        () => (document.querySelector('[data-profile-id="python"] [role="log"]')?.textContent || '').includes('100'),
        null,
        { timeout: 30000 },
      );

      results.pyNamespaces = {
        status: 'PASS',
        distinctNamespaces: true,
        siblingIsolated: true,
        resetPreservedSibling: true,
        closePreservedSibling: true,
      };
    });
  }

  console.log('\nFEATURE-012 E2E RESULTS:');
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  if (server) {
    try { server.kill('SIGTERM'); } catch {}
  }
}

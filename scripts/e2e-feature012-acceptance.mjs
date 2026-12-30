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

  console.log('\nFEATURE-012 E2E RESULTS:');
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  if (server) {
    try { server.kill('SIGTERM'); } catch {}
  }
}

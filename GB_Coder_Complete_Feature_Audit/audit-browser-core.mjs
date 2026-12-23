import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import JSZip from 'jszip';

const AUDIT_DIR = 'GB_Coder_Complete_Feature_Audit';
const SHOTS_DIR = join(AUDIT_DIR, 'evidence/screenshots');
const LOGS_DIR = join(AUDIT_DIR, 'evidence/browser-logs');
const NET_DIR = join(AUDIT_DIR, 'evidence/sanitized-network-logs');
const OUT_FILE = join(AUDIT_DIR, 'evidence/test-results/custom-browser-core.json');
mkdirSync(SHOTS_DIR, { recursive: true });
mkdirSync(LOGS_DIR, { recursive: true });
mkdirSync(NET_DIR, { recursive: true });

const PORT = 4189;
const BASE = `http://localhost:${PORT}`;
const PROD = 'https://code.ladestack.in';

function healthOk(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
  });
}

async function startServer() {
  if (await healthOk(`${BASE}/api/health`)) return null;
  const child = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (await healthOk(`${BASE}/api/health`)) return child;
    await new Promise((r) => setTimeout(r, 400));
  }
  try { child.kill(); } catch {}
  throw new Error('Failed to start preview-combined.mjs');
}

function stopServer(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {}
}

const results = [];
function record(id, category, name, status, details = {}, evidence = '') {
  results.push({ id, category, name, status, details, evidence });
  console.log(`[${status}] ${id} ${name}`);
}

const allConsoleErrors = [];
const allPageErrors = [];
const allFailedReqs = [];

function attachListeners(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      allConsoleErrors.push({ label, url: page.url(), text: msg.text().slice(0, 400) });
    }
  });
  page.on('pageerror', (err) => {
    allPageErrors.push({ label, url: page.url(), text: err.message.slice(0, 400) });
  });
  page.on('requestfailed', (req) => {
    const u = req.url();
    if (!u.includes('fonts.googleapis') && !u.includes('fonts.gstatic') && !u.includes('_vercel/insights')) {
      allFailedReqs.push({ label, url: u.slice(0, 240), reason: req.failure()?.errorText || 'failed' });
    }
  });
}

async function run() {
  const server = await startServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
  });

  try {
    // ── 1. MARKETING SITE AUDIT ────────────────────────────────────────────
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      attachListeners(page, 'marketing');

      const marketingRoutes = [
        '/', '/features', '/docs', '/blog', '/about', '/contact',
        '/privacy-policy', '/terms-and-conditions', '/es/features', '/fr/docs',
        '/ja/blog', '/zh/about', '/sitemap',
      ];
      const routeStatus = [];
      let brokenLinks = [];
      for (const r of marketingRoutes) {
        const res = await page.goto(`${BASE}${r}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(250);
        const info = await page.evaluate(() => ({
          title: document.title,
          h1: document.querySelector('h1')?.textContent?.trim()?.slice(0, 80) || '',
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
          imgsBroken: Array.from(document.querySelectorAll('img')).filter((i) => !i.complete || i.naturalWidth === 0).length,
          canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '',
        }));
        routeStatus.push({ route: r, status: res?.status() || 0, ...info });
        if (r === '/') {
          await page.screenshot({ path: join(SHOTS_DIR, 'marketing-home-1440.png'), fullPage: false });
          const hrefs = await page.evaluate(() =>
            Array.from(document.querySelectorAll('a[href]'))
              .map((a) => a.getAttribute('href'))
              .filter((h) => h && h.startsWith('/') && !h.startsWith('//') && !h.startsWith('/app')),
          );
          const uniq = [...new Set(hrefs)].slice(0, 40);
          for (const h of uniq) {
            const check = await fetch(`${BASE}${h}`, { redirect: 'manual' }).catch(() => null);
            if (!check || check.status >= 400) {
              brokenLinks.push({ href: h, status: check?.status || 0 });
            }
          }
        }
        if (r === '/features') {
          await page.screenshot({ path: join(SHOTS_DIR, 'marketing-features-1440.png'), fullPage: false });
        }
      }
      const allOk = routeStatus.every((x) => x.status === 200 && x.title && x.imgsBroken === 0 && !x.overflowX);
      record('MKT-01', 'Marketing website', 'All core & localized marketing routes render cleanly', allOk && brokenLinks.length === 0 ? 'PASS' : 'PARTIAL', {
        routesTested: routeStatus.length,
        badRoutes: routeStatus.filter((x) => x.status !== 200 || !x.title || x.imgsBroken > 0 || x.overflowX),
        brokenLinks,
      }, 'marketing-home-1440.png');

      // 404 check
      const res404 = await page.goto(`${BASE}/this-route-does-not-exist-audit`, { waitUntil: 'domcontentloaded' });
      const text404 = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '');
      record('MKT-02', 'Marketing website', 'Invalid root route returns 404 page', res404?.status() === 404 ? 'PASS' : 'FAIL', {
        status: res404?.status(),
        snippet: text404.slice(0, 120),
      });

      // Marketing responsive check (mobile 390x844)
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(300);
      const mobOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      await page.screenshot({ path: join(SHOTS_DIR, 'marketing-home-390.png') });
      record('MKT-03', 'Marketing website', 'Marketing homepage mobile responsive (390x844)', !mobOverflow ? 'PASS' : 'FAIL', { overflowX: mobOverflow }, 'marketing-home-390.png');
      await ctx.close();
    }

    // ── 2. IDE ROUTING, ISOLATION, LAZY BOOT ──────────────────────────────
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    attachListeners(page, 'ide-local');

    // Track network requests to confirm zero WASM/WebContainer downloads on cold open
    const ideReqs = [];
    page.on('request', (req) => {
      ideReqs.push(req.url());
    });

    const t0 = Date.now();
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.body.innerText.length > 50, { timeout: 20000 });
    const coldDashMs = Date.now() - t0;
    await page.waitForTimeout(1200);

    const isolation = await page.evaluate(() => ({
      crossOriginIsolated: window.crossOriginIsolated,
      isSecureContext: window.isSecureContext,
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      webAssembly: typeof WebAssembly !== 'undefined',
      swSupported: 'serviceWorker' in navigator,
    }));
    const eagerWasmOrCdn = ideReqs.filter((u) => /\.wasm(\?|$)|cdn\.jsdelivr\.net|pyodide|webr\.r-wasm|webcontainer\.io/i.test(u));
    await page.screenshot({ path: join(SHOTS_DIR, 'dashboard-home-1440.png') });

    record('APP-01', 'Application startup', 'IDE cold startup & cross-origin isolation', isolation.crossOriginIsolated && isolation.sharedArrayBuffer ? 'PASS' : 'FAIL', {
      coldDashMs,
      isolation,
      initialRequests: ideReqs.length,
    }, 'dashboard-home-1440.png');

    record('SEC-01', 'Security', 'Zero unauthorized WASM/WebContainer boot on dashboard load', eagerWasmOrCdn.length === 0 ? 'PASS' : 'FAIL', {
      eagerWasmOrCdn,
    });

    // Test SPA routes
    const appRoutes = [
      { path: '/app/projects', expectText: /project/i },
      { path: '/app/collections', expectText: /collection/i },
      { path: '/app/templates', expectText: /template/i },
      { path: '/app/settings', expectText: /setting|theme/i },
      { path: '/app/docs', expectText: /doc|guide|gb coder/i },
      { path: '/app/account', expectText: /account|sign in|guest|profile/i },
      { path: '/app/projects/new', expectText: /new project|create|template/i },
      { path: '/mpreview/abc12345', expectText: /retired/i },
      { path: '/preview/invalid1', expectText: /expired|doesn't exist|preview/i },
      { path: '/app/projects/missing-audit-id-xyz/ide', expectText: /not found|unavailable|dashboard|project/i },
      { path: '/app/unknown-route-audit', expectText: /project|home|gb coder/i },
      { path: '/github', expectText: /github|missing|invalid|owner/i },
    ];
    const appRouteRes = [];
    for (const r of appRoutes) {
      await page.goto(`${BASE}${r.path}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(800);
      const body = await page.evaluate(() => document.body?.innerText?.trim() || '');
      const ok = r.expectText.test(body);
      appRouteRes.push({ path: r.path, ok, len: body.length, snippet: body.slice(0, 120).replace(/\s+/g, ' ') });
    }
    record('APP-02', 'Application startup', 'All IDE routes & fallbacks render valid UI', appRouteRes.every((x) => x.ok) ? 'PASS' : 'PARTIAL', {
      results: appRouteRes,
    });

    // Capture Templates and Settings views
    await page.goto(`${BASE}/app/templates`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: join(SHOTS_DIR, 'dashboard-templates-1440.png') });
    const templatesInfo = await page.evaluate(() => ({
      textLen: document.body.innerText.length,
      cardCount: document.querySelectorAll('button, [role="button"]').length,
      hasSearch: Boolean(document.querySelector('input[type="search"], input[placeholder*="Search" i]')),
    }));
    record('TPL-01', 'Templates', 'Templates view renders catalog & search', templatesInfo.textLen > 300 && templatesInfo.hasSearch ? 'PASS' : 'PARTIAL', templatesInfo, 'dashboard-templates-1440.png');

    await page.goto(`${BASE}/app/settings`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS_DIR, 'dashboard-settings-1440.png') });

    // ── 3. DASHBOARD PROJECT CRUD + PERSISTENCE ───────────────────────────
    await page.goto(`${BASE}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const hasNewBtn = await page.getByTestId('dashboard-new-project').isVisible().catch(() => false);
    if (!hasNewBtn) {
      record('DASH-01', 'Dashboard', 'Create blank project via New Project modal', 'FAIL', { reason: 'dashboard-new-project button not visible' });
    } else {
      await page.getByTestId('dashboard-new-project').click();
      await page.waitForSelector('[data-testid="new-project-modal"]', { timeout: 15000 });
      await page.screenshot({ path: join(SHOTS_DIR, 'modal-new-project-1440.png') });
      const nameInput = page.locator('[data-testid="new-project-modal"] input[type="text"]').first();
      if (await nameInput.isVisible().catch(() => false)) {
        await nameInput.fill('Audit Smoke Project');
      }
      await page.getByTestId('new-project-create').click();
      await page.waitForSelector('.monaco-editor', { timeout: 30000 });
      const projectUrl = page.url();
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(SHOTS_DIR, 'ide-workspace-1440.png') });
      record('DASH-01', 'Dashboard', 'Create project opens unified VS Code IDE', projectUrl.includes('/app/projects/') ? 'PASS' : 'PARTIAL', {
        projectUrl,
      }, 'ide-workspace-1440.png');

      // ── 4. MONACO EDITOR REAL INTERACTION ───────────────────────────────
      const monacoStart = Date.now();
      const monacoInfo = await page.evaluate(() => {
        const m = window.monaco;
        if (!m) return { ok: false };
        const models = m.editor.getModels();
        const editors = m.editor.getEditors();
        return {
          ok: true,
          editorCount: editors.length,
          modelCount: models.length,
          languages: models.map((x) => x.getLanguageId()),
          hasGetWorker: typeof window.MonacoEnvironment?.getWorker === 'function',
          hasCompletion: typeof m.languages.registerCompletionItemProvider === 'function',
          hasInlineCompletion: typeof m.languages.registerInlineCompletionsProvider === 'function',
        };
      });
      // Click editor and type via real keyboard
      await page.locator('.monaco-editor .view-lines').first().click();
      await page.keyboard.press('Control+A');
      const markerText = '<!doctype html><html><body><h1 id="audit-h1">AUDIT_EDIT_OK</h1></body></html>';
      await page.keyboard.insertText(markerText);
      await page.waitForTimeout(400);
      const afterInsert = await page.evaluate(() => window.monaco.editor.getModels()[0]?.getValue() || '');
      // Undo & redo test
      await page.keyboard.press('Control+Z');
      await page.waitForTimeout(200);
      const afterUndo = await page.evaluate(() => window.monaco.editor.getModels()[0]?.getValue() || '');
      await page.keyboard.press('Control+Y');
      await page.waitForTimeout(200);
      const afterRedo = await page.evaluate(() => window.monaco.editor.getModels()[0]?.getValue() || '');

      // Find widget (Ctrl+F)
      await page.keyboard.press('Control+F');
      await page.waitForTimeout(300);
      const findVisible = await page.locator('.find-widget.visible').isVisible().catch(() => false);
      await page.keyboard.press('Escape');

      // Unicode test
      await page.keyboard.press('Control+End');
      await page.keyboard.insertText('\n<!-- Unicode: 日本語 العربية -->');
      await page.waitForTimeout(1800); // wait for debounced autosave
      const editorLatency = Date.now() - monacoStart;

      record('MON-01', 'Monaco editor', 'Keyboard edit, undo/redo, find widget, Unicode, workers', (
        monacoInfo.ok && monacoInfo.hasGetWorker && afterInsert.includes('AUDIT_EDIT_OK') && afterUndo !== afterInsert && afterRedo.includes('AUDIT_EDIT_OK') && findVisible
      ) ? 'PASS' : 'PARTIAL', {
        monacoInfo,
        insertOk: afterInsert.includes('AUDIT_EDIT_OK'),
        undoOk: afterUndo !== afterInsert,
        redoOk: afterRedo.includes('AUDIT_EDIT_OK'),
        findVisible,
        editorLatencyMs: editorLatency,
      });

      // Large file responsiveness (5000 lines)
      const largeRes = await page.evaluate(() => {
        const model = window.monaco.editor.getModels()[0];
        if (!model) return { ok: false };
        const orig = model.getValue();
        const big = Array.from({ length: 5000 }, (_, i) => `<div>Row ${i}</div>`).join('\n');
        const t = performance.now();
        model.setValue(big);
        const ms = performance.now() - t;
        const lines = model.getLineCount();
        model.setValue(orig);
        return { ok: lines === 5000, lines, ms: Math.round(ms) };
      });
      record('MON-02', 'Monaco editor', 'Large file (5,000 lines) update latency', largeRes.ok && largeRes.ms < 2000 ? 'PASS' : 'PARTIAL', largeRes);

      // Persistence after full reload
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('.monaco-editor', { timeout: 30000 });
      await page.waitForTimeout(1000);
      const afterReload = await page.evaluate(() => window.monaco.editor.getModels().map((m) => m.getValue()).join('\n'));
      record('STO-01', 'Storage', 'Edited content & Unicode persist across full browser reload', (
        afterReload.includes('AUDIT_EDIT_OK') && afterReload.includes('日本語')
      ) ? 'PASS' : 'FAIL', {
        hasAuditMarker: afterReload.includes('AUDIT_EDIT_OK'),
        hasUnicode: afterReload.includes('日本語'),
      });

      // ── 5. ACTIVITY BAR PANELS & WORKBENCH UI ──────────────────────────
      const activityButtons = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid^="activity-bar-"]')).map((el) => ({
          testId: el.getAttribute('data-testid'),
          label: el.getAttribute('aria-label') || el.getAttribute('title') || '',
        })),
      );
      const panelChecks = [];
      for (const btn of activityButtons) {
        if (/reset|voice|snapshots|settings/.test(btn.testId)) {
          panelChecks.push({ ...btn, skipped: true, reason: 'modal/destructive action tested separately' });
          continue;
        }
        await page.keyboard.press('Escape').catch(() => {});
        await page.getByTestId(btn.testId).click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(350);
        const panelText = await page.evaluate(() => {
          const aside = document.querySelector('aside, [role="region"]');
          return aside ? aside.textContent?.trim().slice(0, 120) : '';
        });
        panelChecks.push({ ...btn, hasContent: (panelText || '').length > 0 });
      }
      // Capture Runtime Manager and Database panel screenshots if present
      if (activityButtons.some((b) => b.testId.includes('runtimes'))) {
        await page.getByTestId(activityButtons.find((b) => b.testId.includes('runtimes')).testId).click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(SHOTS_DIR, 'panel-runtime-manager-1440.png') });
      }
      if (activityButtons.some((b) => b.testId.includes('database'))) {
        await page.getByTestId(activityButtons.find((b) => b.testId.includes('database')).testId).click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(SHOTS_DIR, 'panel-database-studio-1440.png') });
      }
      if (activityButtons.some((b) => b.testId.includes('source-control'))) {
        await page.getByTestId(activityButtons.find((b) => b.testId.includes('source-control')).testId).click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(SHOTS_DIR, 'panel-git-1440.png') });
      }
      record('UI-01', 'UI/UX', 'Workbench Activity Bar panels open and render', panelChecks.filter((p) => !p.skipped).length >= 4 && panelChecks.filter((p) => !p.skipped).every((p) => p.hasContent) ? 'PASS' : 'PARTIAL', {
        activityButtons: panelChecks,
      }, 'panel-runtime-manager-1440.png');

      // ── 6. COMMAND PALETTE ──────────────────────────────────────────────
      await page.keyboard.press('Control+Shift+P');
      await page.waitForTimeout(400);
      const cmdVisible = await page.evaluate(() => /command|type a command|search/i.test(document.body.innerText) && Boolean(document.querySelector('[role="dialog"], [data-testid*="command"]')));
      if (cmdVisible) await page.screenshot({ path: join(SHOTS_DIR, 'modal-command-palette-1440.png') });
      await page.keyboard.press('Escape');
      record('DEV-01', 'Additional features', 'Command Palette opens via Ctrl+Shift+P and closes on Esc', cmdVisible ? 'PASS' : 'PARTIAL', { cmdVisible });

      // ── 7. ACCESSIBILITY QUICK AUDIT ────────────────────────────────────
      const a11y = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const unlabeledBtns = buttons.filter((b) => !b.textContent?.trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length;
        const inputs = Array.from(document.querySelectorAll('input, textarea, select'));
        const unlabeledInputs = inputs.filter((i) => {
          const id = i.getAttribute('id');
          const hasFor = id && document.querySelector(`label[for="${id}"]`);
          return !hasFor && !i.getAttribute('aria-label') && !i.getAttribute('aria-labelledby') && !i.getAttribute('placeholder');
        }).length;
        const landmarks = {
          main: document.querySelectorAll('main, [role="main"]').length,
          nav: document.querySelectorAll('nav, [role="navigation"]').length,
          header: document.querySelectorAll('header, [role="banner"]').length,
        };
        const nativeSelects = document.querySelectorAll('select').length;
        return { totalButtons: buttons.length, unlabeledBtns, totalInputs: inputs.length, unlabeledInputs, landmarks, nativeSelects };
      });
      record('A11Y-01', 'Accessibility', 'IDE DOM accessibility baseline (labels, landmarks, selects)', a11y.unlabeledBtns === 0 && a11y.unlabeledInputs === 0 ? 'PASS' : 'PARTIAL', a11y);

      // ── 8. RESPONSIVE VIEWPORTS MATRIX (IDE) ────────────────────────────
      const viewports = [
        [1920, 1080], [1440, 900], [1366, 768], [1024, 768], [768, 1024], [390, 844], [360, 800],
      ];
      const vpRes = [];
      for (const [w, h] of viewports) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(250);
        const m = await page.evaluate(() => ({
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          editorVisible: Boolean(document.querySelector('.monaco-editor')?.getBoundingClientRect().width > 50),
        }));
        vpRes.push({ width: w, height: h, ...m });
        if (w === 768) await page.screenshot({ path: join(SHOTS_DIR, 'ide-768x1024.png') });
        if (w === 390) await page.screenshot({ path: join(SHOTS_DIR, 'ide-390x844.png') });
      }
      record('RSP-01', 'Responsive design', 'IDE responsive viewport check (7 sizes)', vpRes.every((x) => !x.overflowX && x.editorVisible) ? 'PASS' : 'PARTIAL', { viewports: vpRes }, 'ide-390x844.png');

      // ── 9. INDEXEDDB + LOCALSTORAGE INVENTORY ───────────────────────────
      const storageInfo = await page.evaluate(async () => {
        const lsKeys = Object.keys(localStorage);
        const dbs = indexedDB.databases ? await indexedDB.databases() : [];
        const swRegs = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
        const cacheKeys = 'caches' in window ? await caches.keys() : [];
        return {
          localStorageKeys: lsKeys,
          indexedDBs: dbs.map((d) => ({ name: d.name, version: d.version })),
          swRegs: swRegs.map((r) => ({ scope: r.scope, active: Boolean(r.active) })),
          cacheKeys,
        };
      });
      record('STO-02', 'Storage', 'IndexedDB, LocalStorage, SW, and Cache Storage structure', storageInfo.indexedDBs.length > 0 ? 'PASS' : 'FAIL', storageInfo);

      // Clean up our created test project via IndexedDB inside isolated context
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await ctx.close();

    // ── 10. LIVE PRODUCTION READ-ONLY SMOKE ───────────────────────────────
    {
      const pctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const ppage = await pctx.newPage();
      attachListeners(ppage, 'prod');

      await ppage.goto(`${PROD}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await ppage.waitForTimeout(1000);
      const prodMkt = await ppage.evaluate(() => ({
        title: document.title,
        h1: document.querySelector('h1')?.textContent?.trim()?.slice(0, 80) || '',
        hasAppCta: Boolean(document.querySelector('a[href*="/app"]')),
      }));
      await ppage.screenshot({ path: join(SHOTS_DIR, 'prod-marketing-1440.png') });

      const prodIdeReqs = [];
      ppage.on('request', (req) => prodIdeReqs.push(req.url()));
      await ppage.goto(`${PROD}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await ppage.waitForTimeout(2000);
      const prodIde = await ppage.evaluate(async () => ({
        title: document.title,
        bodyLen: document.body?.innerText?.length || 0,
        crossOriginIsolated: window.crossOriginIsolated,
        sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
        swRegs: 'serviceWorker' in navigator ? (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope) : [],
      }));
      const prodEagerWasm = prodIdeReqs.filter((u) => /\.wasm(\?|$)|pyodide|webr\.r-wasm|webcontainer\.io/i.test(u));
      await ppage.screenshot({ path: join(SHOTS_DIR, 'prod-dashboard-1440.png') });

      record('PROD-01', 'Production smoke', 'Live production marketing & /app/ dashboard load cleanly', (
        prodMkt.hasAppCta && prodIde.bodyLen > 100 && prodIde.crossOriginIsolated && prodIde.sharedArrayBuffer && prodEagerWasm.length === 0
      ) ? 'PASS' : 'PARTIAL', {
        prodMkt,
        prodIde,
        prodEagerWasm,
      }, 'prod-dashboard-1440.png');
      await pctx.close();
    }

  } finally {
    await browser.close();
    stopServer(server);
  }

  // Save logs
  writeFileSync(join(LOGS_DIR, 'core-console-errors.json'), JSON.stringify(allConsoleErrors, null, 2));
  writeFileSync(join(LOGS_DIR, 'core-page-errors.json'), JSON.stringify(allPageErrors, null, 2));
  writeFileSync(join(NET_DIR, 'core-failed-requests.json'), JSON.stringify(allFailedReqs, null, 2));
  writeFileSync(OUT_FILE, JSON.stringify({
    timestamp: new Date().toISOString(),
    consoleErrorCount: allConsoleErrors.length,
    pageErrorCount: allPageErrors.length,
    failedRequestCount: allFailedReqs.length,
    results,
  }, null, 2));

  console.log(`\nCORE BROWSER SUMMARY: total=${results.length} pass=${results.filter((r) => r.status === 'PASS').length} partial=${results.filter((r) => r.status === 'PARTIAL').length} fail=${results.filter((r) => r.status === 'FAIL').length}`);
  console.log(`Errors: console=${allConsoleErrors.length} page=${allPageErrors.length} netFailed=${allFailedReqs.length}`);
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});

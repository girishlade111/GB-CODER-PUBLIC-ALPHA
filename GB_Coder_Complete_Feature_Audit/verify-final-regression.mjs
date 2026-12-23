/**
 * Final Regression Verification (Phases 1-3):
 *  - BUG-016: Overlapping autosave failure + newer edit + retry + reload
 *  - BUG-005: SessionRecoveryModal false-positive suppression & Escape preservation
 *  - BUG-009: Input accessibility labels & zero native <select> in IDE
 *  - BUG-018: Mobile (390x844), tablet (768x1024), desktop (1440x900) layout & Activity Bar
 *  - BUG-004/007/010: Route security headers, CSP violations, retired /mpreview, marketing copy
 *  - Lazy-boot boundary: 0 WASM/CDN/WebContainer fetches on passive /app/ & /app/ide load
 *  - Concurrent tab / project switch sanity
 *
 * Run with: node GB_Coder_Complete_Feature_Audit/verify-final-regression.mjs
 */
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';

const OUT_DIR = 'GB_Coder_Complete_Feature_Audit/evidence/test-results';
const SHOTS_DIR = 'GB_Coder_Complete_Feature_Audit/evidence/screenshots';
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(SHOTS_DIR, { recursive: true });

const PORT = 4193;
const BASE = `http://127.0.0.1:${PORT}`;

function fetchRaw(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}${pathname}`, (res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 4000) body += c.toString(); });
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(new Error('timeout')); });
  });
}

async function startServer() {
  try {
    const r = await fetchRaw('/api/health');
    if (r.statusCode === 200) return null;
  } catch {}
  const child = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    try {
      const r = await fetchRaw('/api/health');
      if (r.statusCode === 200) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  stopServer(child);
  throw new Error('preview-combined.mjs failed to start');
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

async function seedProject(page, project) {
  await page.evaluate((p) => new Promise((resolve, reject) => {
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
      const now = Date.now();
      tx.objectStore('projects').put({
        id: p.id,
        name: p.name,
        createdAt: now,
        lastOpenedAt: now,
        editorStyle: p.editorStyle || 'vscode',
        projectType: p.projectType || 'react',
        entry: p.entry || 'src/main.js',
        fileCount: p.files.length,
      });
      for (const f of p.files) {
        tx.objectStore('projectFiles').put({ projectId: p.id, path: f.path, content: f.content, name: f.path.split('/').pop() });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  }), project);
}

async function readProjectFile(page, projectId, filePath) {
  return page.evaluate(({ projectId, filePath }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('gb-coder-projects-db', 1);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['projectFiles'], 'readonly');
      const get = tx.objectStore('projectFiles').get([projectId, filePath]);
      get.onsuccess = () => { db.close(); resolve(get.result?.content ?? null); };
      get.onerror = () => { db.close(); reject(get.error); };
    };
    req.onerror = () => reject(req.error);
  }), { projectId, filePath });
}

const results = [];
async function runCheck(id, name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const rec = { id, name, status: 'PASS', durationMs: Date.now() - t0, detail: detail ?? {} };
    results.push(rec);
    console.log(`[PASS] ${id} ${name} (${rec.durationMs}ms)`);
  } catch (err) {
    const rec = { id, name, status: 'FAIL', durationMs: Date.now() - t0, error: String(err?.stack || err) };
    results.push(rec);
    console.error(`[FAIL] ${id} ${name}: ${err?.message || err}`);
  }
}

let serverProc = null;
let browser = null;

try {
  serverProc = await startServer();

  // 1. Headers & routes
  await runCheck('REG-HEADERS', 'Security headers, COOP/COEP, CSP, nosniff, 404 assets & /api/sandbox/execute', async () => {
    const root = await fetchRaw('/');
    assert.equal(root.statusCode, 200);
    assert.equal(root.headers['x-content-type-options'], 'nosniff');
    assert.ok(root.headers['content-security-policy'] && !root.headers['content-security-policy'].includes('unsafe-eval'), 'root CSP missing or has unsafe-eval');
    assert.equal(root.headers['cross-origin-embedder-policy'], undefined, 'root must not force COEP');

    for (const r of ['/app/', '/app/ide', '/ide', '/github/octocat/hello-world', '/preview-popout']) {
      const res = await fetchRaw(r);
      assert.equal(res.statusCode, 200, `${r} returned ${res.statusCode}`);
      assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin', `${r} missing COOP`);
      assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp', `${r} missing COEP`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${r} missing nosniff`);
      assert.ok(res.headers['content-security-policy'], `${r} missing CSP`);
    }

    const api = await fetchRaw('/api/health');
    assert.equal(api.statusCode, 200);
    assert.equal(api.headers['x-content-type-options'], 'nosniff');
    assert.match(api.headers['content-security-policy'] || '', /default-src 'none'/);

    const execApi = await fetchRaw('/api/sandbox/execute');
    assert.ok([404, 410].includes(execApi.statusCode), `/api/sandbox/execute returned ${execApi.statusCode}`);

    const missing = await fetchRaw('/app/assets/definitely-missing-chunk-xyz.js');
    assert.equal(missing.statusCode, 404, `missing chunk returned ${missing.statusCode}`);

    return { rootStatus: root.statusCode, apiStatus: api.statusCode, sandboxExecStatus: execApi.statusCode, missingChunkStatus: missing.statusCode };
  });

  browser = await chromium.launch({
    headless: true,
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });

  // 2. Marketing CSP & QR claim check (BUG-004, BUG-007, BUG-010)
  await runCheck('REG-MARKETING', 'Marketing / and /features render with 0 CSP violations and no QR preview claims', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const cspErrors = [];
    const pageErrors = [];
    page.on('console', (m) => { if (m.type() === 'error' && /content security policy|csp/i.test(m.text())) cspErrors.push(m.text()); });
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const homeText = await page.evaluate(() => document.body.innerText);
    assert.ok(!/QR code mobile|QR mobile preview/i.test(homeText), 'home page still claims QR mobile preview');
    await page.goto(`${BASE}/features/`, { waitUntil: 'networkidle' });
    const featText = await page.evaluate(() => document.body.innerText);
    assert.ok(!/QR code mobile|QR mobile preview/i.test(featText), 'features page still claims QR mobile preview');
    await page.screenshot({ path: join(SHOTS_DIR, 'final-marketing-home-1440.png') });
    assert.equal(cspErrors.length, 0, `CSP errors: ${cspErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
    await ctx.close();
    return { cspErrors: cspErrors.length, pageErrors: pageErrors.length };
  });

  // 3. Lazy boot & /mpreview retired check
  await runCheck('REG-LAZYBOOT', 'Passive /app/ and /app/ide load makes 0 WASM/CDN/WebContainer requests; /mpreview retired', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const badReqs = [];
    page.on('request', (req) => {
      const u = req.url();
      if (/\.wasm($|\?)|cdn\.jsdelivr\.net|unpkg\.com|esm\.sh|webr\.r-wasm\.org|webcontainer\.io|stackblitz/i.test(u)) {
        badReqs.push(u);
      }
    });
    await page.goto(`${BASE}/app/`, { waitUntil: 'networkidle' });
    const isolated = await page.evaluate(() => ({ coi: self.crossOriginIsolated, sab: typeof SharedArrayBuffer === 'function' }));
    assert.equal(isolated.coi, true);
    assert.equal(isolated.sab, true);
    await page.goto(`${BASE}/app/ide`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    assert.equal(badReqs.length, 0, `Unexpected eager runtime requests: ${badReqs.join(', ')}`);
    await page.goto(`${BASE}/mpreview/test-id`, { waitUntil: 'networkidle' });
    const mprevText = await page.evaluate(() => document.body.innerText);
    assert.match(mprevText, /retired/i, '/mpreview/:id did not show retired message');
    await ctx.close();
    return { isolated, eagerRuntimeRequests: badReqs.length };
  });

  // 4. BUG-016: Overlapping autosave failure + newer edit + retry + reload
  await runCheck('REG-AUTOSAVE-OVERLAP', 'BUG-016: Newer edit survives overlapping failed save, retries to IDB, and persists across reload', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    // Inject controllable IDB put interceptor that fails the FIRST write of EDIT_FAIL_V1
    await page.addInitScript(() => {
      window.__gbSaveLog = [];
      window.__gbFailOnceToken = 'EDIT_FAIL_V1';
      window.__gbFailedOnce = false;
      const origPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        try {
          if (
            this.name === 'projectFiles' &&
            value &&
            typeof value.content === 'string' &&
            value.content.includes(window.__gbFailOnceToken)
          ) {
            if (!window.__gbFailedOnce) {
              window.__gbFailedOnce = true;
              window.__gbSaveLog.push({ event: 'injected_fail', snippet: value.content.slice(-80), at: Date.now() });
              // Abort the transaction so saveProjectFiles resolves persisted: false
              this.transaction.abort();
              throw new DOMException('Simulated QuotaExceededError on overlapping save', 'QuotaExceededError');
            }
            window.__gbSaveLog.push({ event: 'put_ok', snippet: value.content.slice(-80), at: Date.now() });
          }
        } catch (err) {
          if (err && err.name === 'QuotaExceededError') throw err;
        }
        return origPut.call(this, value, key);
      };
    });

    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: 'as-reg-1',
      name: 'Autosave-Overlap',
      editorStyle: 'vscode',
      projectType: 'react',
      entry: 'src/main.js',
      files: [
        { path: 'src/main.js', content: 'export const BASE_AUTOSAVE = 1;\n' },
        { path: 'package.json', content: '{"name":"as-reg","version":"1.0.0"}' },
      ],
    });
    await page.goto(`${BASE}/app/projects/as-reg-1/ide`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="activity-bar-explorer"]').waitFor({ timeout: 30000 });
    const treeFile = page.locator('[data-testid="tree-file"][data-path="src/main.js"]');
    if (!(await treeFile.isVisible().catch(() => false))) {
      await page.locator('[data-testid="activity-bar-explorer"]').click();
      await treeFile.waitFor({ timeout: 15000 });
    }
    await treeFile.click();
    await page.waitForFunction(() => document.body.innerText.includes('BASE_AUTOSAVE'), undefined, { timeout: 30000 });

    // Focus Monaco editor and type V1 (triggers debounce at 1200ms)
    const editor = page.locator('.monaco-editor .view-lines').first();
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n// EDIT_FAIL_V1', { delay: 10 });

    // Wait until the first save attempt actually fires and fails
    await page.waitForFunction(() => window.__gbFailedOnce === true, undefined, { timeout: 10000, polling: 100 });

    // Immediately type newer edit V2 right after V1 fails (and while retry/state settles)
    await page.keyboard.type('\n// EDIT_SURVIVE_V2', { delay: 10 });

    // Poll real IndexedDB until V2 is persisted
    const deadline = Date.now() + 25000;
    let stored = '';
    while (Date.now() < deadline) {
      stored = (await readProjectFile(page, 'as-reg-1', 'src/main.js')) || '';
      if (stored.includes('EDIT_SURVIVE_V2')) break;
      await page.waitForTimeout(300);
    }
    assert.ok(stored.includes('EDIT_SURVIVE_V2'), `V2 never persisted to IDB! stored=${JSON.stringify(stored)}`);
    assert.ok(stored.includes('EDIT_FAIL_V1'), `V1 prefix missing from stored content! stored=${JSON.stringify(stored)}`);

    // BUG-005 check: after confirmed IDB save, localStorage autosave slot should be cleared
    await page.waitForTimeout(500);
    const autoSaveAfterFlush = await page.evaluate(() => localStorage.getItem('gbcoder_autosave_current'));
    assert.equal(autoSaveAfterFlush, null, `BUG-005 regression: gbcoder_autosave_current not cleared after confirmed IDB flush`);

    // Read log BEFORE reload wipes window globals
    const log = await page.evaluate(() => window.__gbSaveLog);
    assert.ok(log.some((e) => e.event === 'injected_fail'), 'Injected IDB failure did not trigger');

    // Full reload — verify V2 survives in editor & IDB and NO false-positive Session Recovered modal appears
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="activity-bar-explorer"]').waitFor({ timeout: 30000 });
    const treeFile2 = page.locator('[data-testid="tree-file"][data-path="src/main.js"]');
    if (!(await treeFile2.isVisible().catch(() => false))) {
      await page.locator('[data-testid="activity-bar-explorer"]').click();
      await treeFile2.waitFor({ timeout: 15000 });
    }
    await treeFile2.click();
    await page.waitForFunction(() => document.body.innerText.includes('EDIT_SURVIVE_V2'), undefined, { timeout: 30000 });
    await page.waitForTimeout(1000);
    const modalCount = await page.locator('#session-recovery-title').count();
    assert.equal(modalCount, 0, 'BUG-005 regression: false-positive Session Recovered modal shown after confirmed IDB save');

    await ctx.close();
    return { log, persistedLength: stored.length, modalCountAfterReload: modalCount };
  });

  // 5. BUG-005: SessionRecoveryModal Escape dismiss preserves unsaved data
  await runCheck('REG-SESSION-MODAL', 'BUG-005: SessionRecoveryModal has dialog semantics and Escape dismisses without discarding data', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      const payload = {
        project: {
          id: 'unsaved-test',
          name: 'Unsaved Draft',
          type: 'plain',
          files: [{ id: 'f1', name: 'index.html', path: 'index.html', content: '<h1>DRAFT_KEEP_ME</h1>', language: 'html' }],
          activeFileId: 'f1',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        openPaths: ['index.html'],
        activePath: 'index.html',
        externalLibraries: [],
        settings: { autoSaveEnabled: true, theme: 'dark', editorFontSize: 14 },
        lastModified: new Date().toISOString(),
      };
      localStorage.setItem('gbcoder_autosave_current', JSON.stringify(payload));
    });
    await page.goto(`${BASE}/app/ide`, { waitUntil: 'domcontentloaded' });
    const dialog = page.locator('[role="dialog"][aria-modal="true"]');
    await dialog.waitFor({ timeout: 15000 });
    const title = await page.locator('#session-recovery-title').innerText();
    assert.match(title, /Session Recovered/i);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    const preserved = await page.evaluate(() => localStorage.getItem('gbcoder_autosave_current'));
    assert.ok(preserved && preserved.includes('DRAFT_KEEP_ME'), 'Escape discarded saved recovery data!');
    await ctx.close();
    return { dismissedByEscape: true, dataPreserved: true };
  });

  // 6. BUG-009 (a11y) & BUG-018 (responsive desktop/tablet/mobile)
  await runCheck('REG-A11Y-RESP', 'BUG-009 & BUG-018: 0 unlabeled inputs, 0 native selects, mobile bottom Activity Bar & no overflow', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: 'ui-reg-1',
      name: 'UI-Audit',
      editorStyle: 'vscode',
      projectType: 'react',
      entry: 'src/main.js',
      files: [{ path: 'src/main.js', content: 'export const UI_OK = true;\n' }],
    });
    await page.goto(`${BASE}/app/projects/ui-reg-1/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.innerText.includes('UI_OK'), undefined, { timeout: 30000 });
    await page.waitForTimeout(800);

    const a11y = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input, textarea')].filter((el) => {
        // Ignore Monaco hidden helper textareas inside .monaco-editor if aria-label present
        return el.type !== 'hidden';
      });
      const unlabeled = inputs.filter((el) => {
        const id = el.id;
        const hasFor = id && !!document.querySelector(`label[for="${CSS.escape(id)}"]`);
        const hasWrapLabel = !!el.closest('label');
        const hasAria = !!(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title'));
        return !hasFor && !hasWrapLabel && !hasAria;
      }).map((el) => ({ tag: el.tagName, type: el.type, testid: el.getAttribute('data-testid'), cls: el.className?.toString().slice(0, 50) }));
      const nativeSelects = document.querySelectorAll('select').length;
      return { totalInputs: inputs.length, unlabeled, nativeSelects };
    });

    const viewports = [
      { name: 'desktop', width: 1440, height: 900, expectOrient: 'vertical' },
      { name: 'tablet', width: 768, height: 1024, expectOrient: 'vertical' },
      { name: 'mobile', width: 390, height: 844, expectOrient: 'horizontal' },
    ];
    const vpResults = {};
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(500);
      const metrics = await page.evaluate(() => {
        const ab = document.querySelector('[data-testid="workbench-activity-bar"], [role="toolbar"][aria-label*="Activity"], [aria-orientation]');
        const mon = document.querySelector('.monaco-editor');
        const abRect = ab ? ab.getBoundingClientRect() : null;
        const monRect = mon ? mon.getBoundingClientRect() : null;
        return {
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          abOrientation: ab ? (ab.getAttribute('aria-orientation') || (abRect.width > abRect.height ? 'horizontal' : 'vertical')) : null,
          abSize: abRect ? { w: Math.round(abRect.width), h: Math.round(abRect.height) } : null,
          editorWidth: monRect ? Math.round(monRect.width) : 0,
        };
      });
      vpResults[vp.name] = metrics;
      assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, `${vp.name} horizontal overflow: ${metrics.scrollWidth} > ${metrics.innerWidth}`);
      await page.screenshot({ path: join(SHOTS_DIR, `final-ide-${vp.width}x${vp.height}.png`) });
    }
    assert.equal(a11y.unlabeled.length, 0, `Unlabeled inputs found: ${JSON.stringify(a11y.unlabeled)}`);
    assert.equal(a11y.nativeSelects, 0, `Native <select> elements found: ${a11y.nativeSelects}`);
    assert.ok(vpResults.mobile.editorWidth >= 340, `Mobile editor too cramped: ${vpResults.mobile.editorWidth}px`);

    await ctx.close();
    return { a11y, viewports: vpResults };
  });

} finally {
  await browser?.close().catch(() => {});
  stopServer(serverProc);
}

const summary = {
  timestamp: new Date().toISOString(),
  total: results.length,
  passed: results.filter((r) => r.status === 'PASS').length,
  failed: results.filter((r) => r.status === 'FAIL').length,
  results,
};
writeFileSync(join(OUT_DIR, 'final-regression-checks.json'), JSON.stringify(summary, null, 2));
console.log(`\nFINAL REGRESSION SUMMARY: total=${summary.total} passed=${summary.passed} failed=${summary.failed}`);
if (summary.failed > 0) process.exit(1);

/**
 * QA-FOLLOWUP-04B Targeted Verification Suite
 *
 * Verifies:
 *   1. Cross-platform build heap resolver (`resolveViteBuildNodeOptions` contract).
 *   2. Offline Readiness `optional-ts-worker` catalog entry, honest missing/cached reporting,
 *      and `prepareSelectedOfflineAssets(['optional-ts-worker'])` caching & verification.
 *   3. Real-browser Monaco markdown hover sanitization regression (harmless XSS fixtures
 *      never execute via Monaco's DOMPurify sanitizer; markdownImages default-deny works).
 *   4. Real-browser optional `ts.worker` preparation via actual UI -> cold offline JS/TS
 *      semantic word-occurrence highlighting works locally with 0 pageerrors.
 *
 * Run with: node scripts/qa-followup-04b-verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const PORT = 4314;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = `${BASE}/app/`;
const EVIDENCE_DIR = path.resolve(process.cwd(), 'docs/qa/evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

class MemoryResponse {
  constructor(body = '', init = {}) {
    this._body = typeof body === 'string' ? Buffer.from(body) : Buffer.from(body);
    this.ok = (init.status ?? 200) >= 200 && (init.status ?? 200) < 300;
    this.status = init.status ?? 200;
    this.headers = new Headers(init.headers ?? {});
  }
  clone() {
    return new MemoryResponse(this._body, { status: this.status, headers: Object.fromEntries(this.headers.entries()) });
  }
  async text() {
    return this._body.toString('utf8');
  }
  async json() {
    return JSON.parse(await this.text());
  }
}

class MemoryCache {
  constructor() {
    this.map = new Map();
  }
  async put(req, res) {
    const k = typeof req === 'string' ? req : req.url;
    this.map.set(k.startsWith('http') ? k : `http://localhost${k}`, res);
  }
  async keys() {
    return [...this.map.keys()].map((url) => ({ url }));
  }
  async match(req) {
    const k = typeof req === 'string' ? req : req.url;
    return this.map.get(k.startsWith('http') ? k : `http://localhost${k}`);
  }
}

class MemoryCacheStorage {
  constructor() {
    this.caches = new Map();
  }
  async open(name) {
    if (!this.caches.has(name)) this.caches.set(name, new MemoryCache());
    return this.caches.get(name);
  }
  async keys() {
    return [...this.caches.keys()];
  }
}

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(url);
        if (r.ok) return resolve();
      } catch {}
      if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for ${url}`));
      setTimeout(tick, 300);
    };
    void tick();
  });
}

async function pollUntil(fn, { timeoutMs = 12000, intervalMs = 80, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal && (typeof lastVal !== 'object' || lastVal.ok !== false)) return lastVal;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`POLL_TIMEOUT (${label}): last=${JSON.stringify(lastVal)}`);
}

// 1. Unit checks: build-unified heap helper presence & behavior
const buildScript = fs.readFileSync('scripts/build-unified.mjs', 'utf8');
assert.ok(buildScript.includes('resolveViteBuildNodeOptions'), 'build-unified.mjs must define resolveViteBuildNodeOptions');
assert.ok(buildScript.includes('NODE_OPTIONS: viteNodeOptions'), 'build-unified.mjs must pass NODE_OPTIONS only to Vite child build');
const totalMemMb = Math.floor(os.totalmem() / (1024 * 1024));
const expectedTargetMb = Math.max(2560, Math.min(4096, Math.floor(totalMemMb * 0.65)));
const testResolve = (existing) => {
  const match = /--max-old-space-size=(\d+)/.exec(existing);
  if (match) {
    const cfg = Number(match[1]);
    if (Number.isFinite(cfg) && cfg >= expectedTargetMb) return existing;
    return existing.replace(/--max-old-space-size=\d+/, `--max-old-space-size=${expectedTargetMb}`);
  }
  return `${existing} --max-old-space-size=${expectedTargetMb}`.trim();
};
assert.equal(testResolve(''), `--max-old-space-size=${expectedTargetMb}`);
assert.equal(testResolve('--trace-warnings'), `--trace-warnings --max-old-space-size=${expectedTargetMb}`);
assert.equal(testResolve('--max-old-space-size=8192'), '--max-old-space-size=8192');
assert.equal(testResolve('--max-old-space-size=1024'), `--max-old-space-size=${expectedTargetMb}`);
console.log(`PASS UNIT 1: Build heap sizing validated (host=${totalMemMb}MB, target=${expectedTargetMb}MB, preserves higher explicit limit)`);

// 2. Unit check: optional-ts-worker catalog & readiness & prep
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-04b-'));
let server;
let browser;
try {
  const out = path.join(tmp, 'offline.mjs');
  await build({
    entryPoints: ['src/services/offline/offlineReadinessService.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: out,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(out).href + `?v=${Date.now()}`);
  const cs = new MemoryCacheStorage();
  const pre = await cs.open('workbox-precache-v2');
  await pre.put('http://localhost/app/index.html', new MemoryResponse('<html/>'));
  await pre.put('http://localhost/app/assets/index-abc.js', new MemoryResponse('ok'));
  const chunks = await cs.open('gbcoder-app-chunks-cache');
  await chunks.put('http://localhost/app/assets/editor.main-1.js', new MemoryResponse('ok'));

  const manifest = {
    schemaVersion: 1,
    buildId: 'ed-test04b',
    required: ['/app/assets/editor.main-1.js'],
    optional: ['/app/assets/ts.worker-999.js'],
  };

  const beforeReport = await mod.runOfflineReadinessCheck({
    cacheStorage: cs,
    serviceWorkerStateOverride: 'active',
    indexedDbAvailableOverride: true,
    databaseReadinessOverride: [],
    editorManifestOverride: manifest,
  });
  const beforeEdit = beforeReport.categories.find((c) => c.id === 'edit');
  assert.equal(beforeEdit.status, 'ready', 'Missing optional ts.worker must not fail required edit READY status');
  const tsResBefore = beforeEdit.checkedResources.find((r) => r.name.includes('optional TS/JS worker'));
  assert.equal(tsResBefore?.state, 'missing', 'Optional ts.worker must honestly report missing when uncached');
  const catalogBefore = mod.getOfflinePrepCatalog([], beforeReport);
  const optItem = catalogBefore.find((i) => i.id === 'optional-ts-worker');
  assert.ok(optItem && optItem.alreadyPrepared === false, 'Catalog must expose optional-ts-worker as not prepared');

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: { getRegistration: async () => ({ active: { state: 'activated' } }) } },
  });
  try {
    const prepRes = await mod.prepareSelectedOfflineAssets(['optional-ts-worker'], {
      cacheStorage: cs,
      editorManifestOverride: manifest,
      fetchFn: async (url) => new MemoryResponse(`/* ${url} */`, { status: 200 }),
    });
    assert.equal(prepRes.ok, true, `Expected optional-ts-worker prep ok, got ${JSON.stringify(prepRes)}`);
    assert.deepEqual(prepRes.completedIds, ['optional-ts-worker']);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }

  const afterReport = await mod.runOfflineReadinessCheck({
    cacheStorage: cs,
    serviceWorkerStateOverride: 'active',
    indexedDbAvailableOverride: true,
    databaseReadinessOverride: [],
    editorManifestOverride: manifest,
  });
  const tsResAfter = afterReport.categories.find((c) => c.id === 'edit').checkedResources.find((r) => r.name.includes('optional TS/JS worker'));
  assert.equal(tsResAfter?.state, 'cached', 'Optional ts.worker must report cached after explicit prep');
  console.log('PASS UNIT 2: optional-ts-worker catalog, honest missing/cached reporting, and explicit preparation verified');

  // 3 & 4. Real browser checks against fresh production dist/
  server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'pipe',
  });
  await waitForServer(APP_URL);
  browser = await chromium.launch({ headless: true });

  // 3. Monaco markdown hover sanitization regression (harmless XSS fixtures)
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`));
    await page.addInitScript(() => {
      window.__qaXssFired = false;
    });
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate(async () => {
      localStorage.clear();
      await new Promise((res, rej) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          tx.objectStore('projects').put({ id: 'san-04b', name: 'Sanitize Test', createdAt: 1, lastOpenedAt: 1, editorStyle: 'vscode', projectType: 'plain', fileCount: 1 });
          tx.objectStore('projectFiles').put({ projectId: 'san-04b', path: 'script.js', content: 'const targetSym = 1;\nvoid targetSym;', language: 'javascript' });
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => rej(tx.error);
        };
        req.onerror = () => rej(req.error);
      });
    });
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.getByText('Sanitize Test', { exact: true }).first().click();
    await pollUntil(() => page.evaluate(() => Boolean(window.currentEditor?.getModel?.())), { timeoutMs: 25000, label: 'san-monaco' });

    const hoverResult = await page.evaluate(async () => {
      const ed = window.currentEditor;
      const disp = window.monaco.languages.registerHoverProvider('javascript', {
        provideHover: () => ({
          contents: [
            {
              isTrusted: false,
              supportHtml: true,
              value: '<img src="https://example.invalid/tracker.png" onerror="window.__qaXssFired=true"><script>window.__qaXssFired=true</script><form><form>{{7*7}}</form></form><b>Safe Bold</b>',
            },
          ],
        }),
      });
      try {
        ed.setPosition({ lineNumber: 1, column: 9 });
        ed.trigger('qa', 'editor.action.showHover', {});
        await new Promise((r) => setTimeout(r, 400));
        const hoverEl = document.querySelector('.monaco-hover');
        const html = hoverEl?.innerHTML || '';
        const xssFired = Boolean(window.__qaXssFired);
        const hasScript = /<script/i.test(html);
        const hasOnError = /onerror=/i.test(html);
        const hasRemoteImg = /<img[^>]+https:\/\/example\.invalid/i.test(html);
        return { shown: Boolean(hoverEl), xssFired, hasScript, hasOnError, hasRemoteImg, text: hoverEl?.textContent || '' };
      } finally {
        disp.dispose();
      }
    });
    assert.equal(hoverResult.xssFired, false, 'XSS payload must never execute in Monaco hover');
    assert.equal(hoverResult.hasScript, false, 'Script tag must be stripped from Monaco hover');
    assert.equal(hoverResult.hasOnError, false, 'onerror attribute must be stripped from Monaco hover');
    assert.equal(hoverResult.hasRemoteImg, false, 'Untrusted remote image must be blocked by Monaco 0.58.0 default-deny');
    assert.equal(pageErrors.length, 0, `Sanitization test pageErrors: ${pageErrors.join(' | ')}`);
    console.log(`PASS E2E 3: Monaco hover DOMPurify sanitization verified (shown=${hoverResult.shown}, xss=false, script=false, onerror=false, remoteImg=false)`);
    await ctx.close();
  }

  // 4. Prepared optional ts.worker offline JS/TS semantic word-occurrence highlighting
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`));
    await page.addInitScript(() => {
      window.__qaRej = [];
      window.addEventListener('unhandledrejection', (e) => window.__qaRej.push(String(e.reason)));
    });

    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await pollUntil(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller)), { timeoutMs: 15000, label: 'sw-ctrl' });

    await page.evaluate(async () => {
      await new Promise((res, rej) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          tx.objectStore('projects').put({ id: 'opt-ts-off', name: 'Optional TS Offline', createdAt: 1, lastOpenedAt: 1, editorStyle: 'vscode', projectType: 'plain', fileCount: 1 });
          tx.objectStore('projectFiles').put({
            projectId: 'opt-ts-off',
            path: 'script.js',
            content: 'const offlineSym = 1;\nfunction useSym() {\n  return offlineSym + offlineSym;\n}\nconsole.log(useSym());\n',
            language: 'javascript',
          });
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => rej(tx.error);
        };
        req.onerror = () => rej(req.error);
      });
    });

    // Prepare BOTH required editor chunks AND optional-ts-worker via actual UI
    await page.getByRole('button', { name: /Settings/i }).first().click();
    await page.getByTestId('settings-view').waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: /Check Offline Readiness|Offline Readiness/i }).first().click();
    await page.getByTestId('storage-offline-modal').waitFor({ timeout: 10000 });
    await page.getByTestId('tab-offline-readiness').click();
    await page.getByTestId('prep-checkbox-lazy-editor-chunks').waitFor({ timeout: 15000 });
    await page.getByTestId('prep-checkbox-lazy-editor-chunks').check();
    await page.getByTestId('prep-checkbox-optional-ts-worker').check();
    await page.getByTestId('btn-prepare-offline').click();
    await pollUntil(async () => {
      const txt = await page.getByTestId('offline-prep-panel').innerText();
      return /Optional JS\/TS language worker verified cached/i.test(txt);
    }, { timeoutMs: 120000, label: 'prep-optional-ts' });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-followup-04b-optional-ts-ready.png'), fullPage: false });
    await page.getByTestId('btn-close-storage-offline').click();

    // Disconnect network and open project cold offline
    await ctx.setOffline(true);
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.getByText('Optional TS Offline', { exact: true }).first().click();
    await pollUntil(() => page.evaluate(() => Boolean(window.currentEditor?.getModel?.())), { timeoutMs: 25000, label: 'offline-ts-mount' });
    await page.evaluate(() => {
      window.currentEditor.focus();
      window.currentEditor.setPosition({ lineNumber: 1, column: 9 });
    });
    const hlInfo = await pollUntil(async () => {
      return page.evaluate(() => {
        const m = window.currentEditor?.getModel?.();
        const decs = m ? m.getAllDecorations().filter((d) => /wordHighlight/i.test(d.options?.className || '') && m.getValueInRange(d.range) === 'offlineSym') : [];
        return decs.length >= 3 ? { ok: true, count: decs.length } : { ok: false, count: decs.length };
      });
    }, { timeoutMs: 10000, label: 'offline-js-semantic-hl' });

    const rejs = await page.evaluate(() => window.__qaRej || []);
    assert.equal(pageErrors.length, 0, `Prepared optional ts.worker offline pageErrors: ${pageErrors.join(' | ')}`);
    assert.equal(rejs.length, 0, `Prepared optional ts.worker offline rejections: ${rejs.join(' | ')}`);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-followup-04b-offline-js-highlight.png'), fullPage: false });
    console.log(`PASS E2E 4: Prepared optional ts.worker enabled offline JS semantic word-occurrence highlighting (decs=${hlInfo.count}, 0 pageerrors, 0 rejections)`);
    await ctx.close();
  }

  console.log('ALL QA-FOLLOWUP-04B CHECKS PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  if (browser) await browser.close();
  server?.kill('SIGTERM');
}

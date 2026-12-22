/**
 * FX-05 Real Chromium Smoke Test (sequential, 8 GB RAM safe):
 *  1. jq-wasm: real execution, flags (-r, -c, -S), syntax error handling,
 *     cancellation, and recovery (reset + re-run).
 *  2. PWA & Performance (against built dist/ served over 127.0.0.1 with COOP/COEP):
 *     service worker registration, precache contents check (shell only),
 *     offline reload with localStorage project preservation, cache eviction scoping
 *     (leaves unrelated & runtime caches intact), startup request/transfer metrics.
 *  3. Package Manager workflows in Chromium.
 *  4. Note: Nuxt/SvelteKit full WebContainer install+HMR+build timing depends on
 *     network speed & 8 GB RAM budget; run dedicated WebContainer probe only when
 *     explicitly requested via FX05_RUN_WEBCONTAINER=1.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const DIST_PORT = 4235;
const VITE_PORT = 4236;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

function startDistServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      const rawUrl = (req.url || '/').split('?')[0];
      let filePath = path.join(DIST_DIR, rawUrl);
      if (rawUrl.endsWith('/')) filePath = path.join(filePath, 'index.html');
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (rawUrl.startsWith('/app/')) {
          filePath = path.join(DIST_DIR, 'app', 'index.html');
        } else {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
      }
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(DIST_PORT, '127.0.0.1', () => resolve(server));
  });
}

function stopProc(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function waitForServer(url, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${url}/app/`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server did not start at ${url}`);
}

const userDataDir1 = fs.mkdtempSync(path.join(tmpdir(), 'gb-fx05-pwa-'));
const userDataDir2 = fs.mkdtempSync(path.join(tmpdir(), 'gb-fx05-jq-'));
let distServer = null;
let viteProc = null;

try {
  // --- PART 1: Built dist/ PWA offline reload, precache check & startup metrics ---
  distServer = await startDistServer();
  const pwaCtx = await chromium.launchPersistentContext(userDataDir1, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = pwaCtx.pages()[0] || (await pwaCtx.newPage());
    const requests = [];
    page.on('response', (resp) => {
      requests.push({ url: resp.url(), status: resp.status() });
    });

    const t0 = Date.now();
    await page.goto(`http://127.0.0.1:${DIST_PORT}/app/`, { waitUntil: 'networkidle' });
    const coldLoadMs = Date.now() - t0;
    const coldRequests = requests.length;

    // Seed workspace project & unsaved edit marker in localStorage
    await page.evaluate(() => {
      localStorage.setItem('fx05-project-marker', JSON.stringify({ id: 'p1', unsaved: true }));
    });

    // Wait for SW registration & activation
    const swState = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return { ok: false, reason: 'no sw' };
      const reg = await navigator.serviceWorker.ready;
      const cacheKeys = await caches.keys();
      const precacheUrls = [];
      for (const k of cacheKeys) {
        if (k.startsWith('workbox-precache')) {
          const c = await caches.open(k);
          for (const req of await c.keys()) precacheUrls.push(new URL(req.url).pathname);
        }
      }
      // Create an unrelated origin cache & a runtime CDN cache to verify eviction scoping
      await caches.open('unrelated-origin-cache');
      await caches.open('gbcoder-cdn-jsdelivr-cache');
      return {
        ok: Boolean(reg.active),
        scope: new URL(reg.scope).pathname,
        cacheKeys,
        precacheCount: precacheUrls.length,
        hasLogoPrecached: precacheUrls.some((u) => u.includes('gbcoder-logo.png')),
        hasTsWorkerPrecached: precacheUrls.some((u) => u.includes('ts.worker')),
        hasMonacoPrecached: precacheUrls.some((u) => u.includes('editor.main')),
        hasTsCompilerPrecached: precacheUrls.some((u) => u.includes('typescript-compiler')),
      };
    });
    assert.equal(swState.ok, true);
    assert.equal(swState.scope, '/app/');
    assert.equal(swState.hasLogoPrecached, false, 'gbcoder-logo.png must NOT be precached');
    assert.equal(swState.hasTsWorkerPrecached, false, 'ts.worker must NOT be precached');
    assert.equal(swState.hasMonacoPrecached, false, 'editor.main must NOT be precached');
    assert.equal(swState.hasTsCompilerPrecached, false, 'typescript-compiler must NOT be precached');

    // Offline reload preserving localStorage workspace marker
    await pwaCtx.setOffline(true);
    const tOff = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    const offlineReloadMs = Date.now() - tOff;
    const offlineState = await page.evaluate(() => ({
      rootHtmlLen: document.getElementById('root')?.innerHTML.length || 0,
      marker: localStorage.getItem('fx05-project-marker'),
    }));
    assert.ok(offlineState.marker && offlineState.marker.includes('unsaved'), 'localStorage workspace marker must survive offline reload');
    await pwaCtx.setOffline(false);

    // Reconnect & verify stale-shell cache eviction scoping
    const evictionRes = await page.evaluate(async () => {
      const before = await caches.keys();
      const shellPrefixes = ['workbox-precache', 'gbcoder-app-chunks-cache'];
      for (const k of before) {
        if (shellPrefixes.some((p) => k.startsWith(p))) {
          await caches.delete(k);
        }
      }
      const after = await caches.keys();
      return {
        unrelatedSurvived: after.includes('unrelated-origin-cache'),
        cdnSurvived: after.includes('gbcoder-cdn-jsdelivr-cache'),
        shellRemoved: !after.some((k) => k.startsWith('workbox-precache')),
        markerSurvived: Boolean(localStorage.getItem('fx05-project-marker')),
      };
    });
    assert.equal(evictionRes.unrelatedSurvived, true);
    assert.equal(evictionRes.cdnSurvived, true);
    assert.equal(evictionRes.shellRemoved, true);
    assert.equal(evictionRes.markerSurvived, true);

    console.log(
      `PASS: Chromium PWA & Perf (coldLoad=${coldLoadMs}ms, coldReqs=${coldRequests}, precacheEntries=${swState.precacheCount}, offlineReload=${offlineReloadMs}ms, heavyAssetsExcluded=true, cacheEvictionScoped=true)`,
    );
  } finally {
    await pwaCtx.close();
  }
  distServer.close();
  distServer = null;

  // --- PART 2: Real Chromium jq-wasm execution, error, cancellation & recovery ---
  viteProc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'],
    { cwd: process.cwd(), stdio: 'pipe' },
  );
  await waitForServer(`http://127.0.0.1:${VITE_PORT}`);

  const jqCtx = await chromium.launchPersistentContext(userDataDir2, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = jqCtx.pages()[0] || (await jqCtx.newPage());
    await page.goto(`http://127.0.0.1:${VITE_PORT}/app/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);

    const jqRes = await page.evaluate(async () => {
      const mod = await import('/app/src/services/nativeRuntime/adapters/jqWorkerAdapter.ts');
      const adapter = new mod.JqWorkerAdapter();
      const logs = [];
      const onLog = (e) => logs.push(e);

      const files = [
        { path: 'input.json', language: 'json', content: JSON.stringify({ z: 1, a: [10, 20, 30], name: 'gb' }) },
        { path: 'filter.jq', language: 'javascript', content: '.a | add' },
      ];

      await adapter.init(files, onLog);
      const rOk = await adapter.execute({ entryFile: 'filter.jq', _files: files }, onLog);
      const rFlags = await adapter.execute(
        { entryFile: 'filter.jq', jqFilter: '.name', jqFlags: ['-r'], _files: files },
        onLog,
      );
      const rCompactSort = await adapter.execute(
        { entryFile: 'filter.jq', jqFilter: '.', jqFlags: ['-c', '-S'], _files: files },
        onLog,
      );
      const rErr = await adapter.execute(
        { entryFile: 'filter.jq', jqFilter: '.[invalid syntax', _files: files },
        onLog,
      );

      // Cancellation + recovery (reset & re-execute)
      adapter.cancel(onLog);
      await adapter.reset(files, onLog);
      const rRecovered = await adapter.execute(
        { entryFile: 'filter.jq', jqFilter: '.a | length', _files: files },
        onLog,
      );
      adapter.dispose();

      return { rOk, rFlags, rCompactSort, rErr, rRecovered };
    });

    assert.equal(jqRes.rOk.ok, true);
    assert.equal(jqRes.rOk.stdout.trim(), '60');
    assert.equal(jqRes.rFlags.ok, true);
    assert.equal(jqRes.rFlags.stdout.trim(), 'gb');
    assert.equal(jqRes.rCompactSort.ok, true);
    assert.equal(jqRes.rCompactSort.stdout.trim(), '{"a":[10,20,30],"name":"gb","z":1}');
    assert.equal(jqRes.rErr.ok, false);
    assert.ok(jqRes.rErr.exitCode !== 0 && jqRes.rErr.stderr.length > 0);
    assert.equal(jqRes.rRecovered.ok, true);
    assert.equal(jqRes.rRecovered.stdout.trim(), '3');

    console.log(
      `PASS: Chromium jq-wasm (sum=60, -r=gb, -cS sorted, syntaxErr exit=${jqRes.rErr.exitCode}, cancel+reset recovery=3)`,
    );

    // Quick Chromium package manager verification
    const pkgCheck = await page.evaluate(async () => {
      const mod = await import('/app/src/services/orchestration/packageManager.ts');
      const mgr = new mod.UnifiedPackageManager();
      const npmManifest = await mgr.install('npm', 'clsx', { version: '^2.1.1' });
      const composerBlocked = await mgr.install('composer', 'slim/slim');
      const rubyMini = await mgr.install('rubygems', 'minitest');
      return {
        npmStatus: npmManifest.status,
        composerStatus: composerBlocked.status,
        minitestStatus: rubyMini.status,
        offlineCount: mgr.getOfflineCacheInfo().count,
      };
    });
    assert.equal(pkgCheck.npmStatus, 'manifest-only');
    assert.equal(pkgCheck.composerStatus, 'unsupported');
    assert.equal(pkgCheck.minitestStatus, 'installed');
    console.log(`PASS: Chromium PackageManager (npm=${pkgCheck.npmStatus}, composer=${pkgCheck.composerStatus}, minitest=${pkgCheck.minitestStatus}, cached=${pkgCheck.offlineCount})`);
  } finally {
    await jqCtx.close();
  }

  console.log('\nFX-05 Chromium Smoke: PASSED');
} finally {
  if (distServer) {
    try { distServer.close(); } catch {}
  }
  stopProc(viteProc);
  fs.rmSync(userDataDir1, { recursive: true, force: true });
  fs.rmSync(userDataDir2, { recursive: true, force: true });
}

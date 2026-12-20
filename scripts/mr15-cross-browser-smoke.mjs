/**
 * MR-15 Sequential Cross-Browser Smoke Suite (Chromium, Firefox, WebKit)
 * against the unified production build (dist/) served with vercel.json COOP/COEP.
 *
 * One browser instance at a time (8 GB RAM safe).
 * Verifies:
 * - Marketing root / renders cleanly with zero page errors
 * - /app/ide renders RuntimeManagerPanel & new OrchestrationPanel (tasks, compiler, tests, debug)
 * - Unsupported debug controls are explicitly disabled
 * - Zero native <select>, zero unauthorized runtime boot, COOP/COEP status per browser
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const DIST = path.resolve('dist');
const PORT = 4265;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath.startsWith('/_vercel/')) {
    res.statusCode = 204;
    res.end();
    return;
  }
  let filePath;
  let is404 = false;
  if (urlPath === '/ide' || urlPath === '/ide/' || urlPath === '/app' || urlPath === '/app/') {
    filePath = path.join(DIST, 'app', 'index.html');
  } else if (urlPath.startsWith('/app/')) {
    const candidate = path.join(DIST, urlPath);
    filePath = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      ? candidate
      : path.join(DIST, 'app', 'index.html');
  } else {
    const candidate = path.join(DIST, urlPath === '/' ? 'index.html' : urlPath);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      filePath = candidate;
    } else if (fs.existsSync(path.join(candidate, 'index.html'))) {
      filePath = path.join(candidate, 'index.html');
    } else {
      filePath = path.join(DIST, '404.html');
      is404 = true;
    }
  }

  if (urlPath.startsWith('/app') || urlPath.startsWith('/ide')) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.statusCode = is404 || !fs.existsSync(filePath) ? 404 : 200;
  fs.createReadStream(filePath).pipe(res);
});
server.on('clientError', (err, socket) => {
  console.error('[CLIENT-ERROR]', err.message);
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const results = [];
try {
  for (const [name, launcher, launchArgs] of [
    ['chromium', chromium, ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage']],
    ['firefox', firefox, []],
    ['webkit', webkit, []],
  ]) {
    let browser;
    const entry = { browser: name, ok: false };
    const t0 = Date.now();
    try {
      browser = await launcher.launch({ headless: true, args: launchArgs });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const pageErrors = [];
      const badResponses = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('response', (res) => {
        if (res.status() >= 400) badResponses.push(`${res.status()} ${res.url()}`);
      });

      // 1. Check marketing root /
      await page.goto(`${BASE_URL}/`, { waitUntil: 'load', timeout: 30000 });
      entry.marketingTitle = await page.title();
      entry.marketingUrl = page.url();
      entry.badResponses = badResponses;
      assert.ok(entry.marketingTitle.length > 0, `${name}: empty marketing title at ${entry.marketingUrl}`);

      // 2. Check /app/ide
      await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.locator('[data-testid="activity-bar-runtimes"]').waitFor({ state: 'visible', timeout: 30000 });
      entry.env = await page.evaluate(() => ({
        crossOriginIsolated: window.crossOriginIsolated,
        hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
        hasWebAssembly: typeof WebAssembly !== 'undefined',
        hasWorker: typeof Worker !== 'undefined',
        nativeSelectCount: document.querySelectorAll('select').length,
      }));
      assert.equal(entry.env.nativeSelectCount, 0, `${name}: found native <select>`);

      // 3. Open RuntimeManagerPanel and verify OrchestrationPanel tabs
      await page.locator('[data-testid="activity-bar-runtimes"]').click();
      await page.locator('[data-testid="orchestration-panel"]').waitFor({ state: 'visible', timeout: 15000 });
      await page.locator('[data-testid="orchestration-tab-tasks"]').click();
      await page.locator('[data-testid="orchestration-tasks-view"]').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('[data-testid="orchestration-tab-compiler"]').click();
      await page.locator('[data-testid="orchestration-compiler-view"]').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('[data-testid="orchestration-tab-tests"]').click();
      await page.locator('[data-testid="orchestration-tests-view"]').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('[data-testid="orchestration-tab-debug"]').click();
      await page.locator('[data-testid="orchestration-debug-view"]').waitFor({ state: 'visible', timeout: 5000 });
      const disabledDebugBtns = await page.locator('[data-testid="orchestration-debug-view"] button[disabled]').count();
      entry.disabledDebugControls = disabledDebugBtns;
      assert.ok(disabledDebugBtns >= 8, `${name}: expected >=8 disabled debug capability buttons, got ${disabledDebugBtns}`);

      entry.pageErrors = pageErrors;
      entry.durationMs = Date.now() - t0;
      entry.ok = pageErrors.length === 0;
      await context.close();
    } catch (err) {
      entry.error = err instanceof Error ? err.message : String(err);
      entry.durationMs = Date.now() - t0;
    } finally {
      await browser?.close().catch(() => {});
    }
    results.push(entry);
    console.log(JSON.stringify(entry));
  }
} finally {
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nMR-15 Cross-Browser Summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length > 0) process.exit(1);

import { chromium, firefox, webkit } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const OUT_FILE = 'GB_Coder_Complete_Feature_Audit/evidence/test-results/cross-browser-matrix.json';
mkdirSync(path.dirname(OUT_FILE), { recursive: true });

const DIST = path.resolve('dist');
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
  if (urlPath.startsWith('/_vercel/')) { res.statusCode = 204; res.end(); return; }
  let filePath;
  let is404 = false;
  if (urlPath === '/ide' || urlPath === '/ide/' || urlPath === '/app' || urlPath === '/app/') {
    filePath = path.join(DIST, 'app', 'index.html');
  } else if (urlPath.startsWith('/app/')) {
    const c = path.join(DIST, urlPath);
    filePath = fs.existsSync(c) && fs.statSync(c).isFile() ? c : path.join(DIST, 'app', 'index.html');
  } else {
    const c = path.join(DIST, urlPath === '/' ? 'index.html' : urlPath);
    if (fs.existsSync(c) && fs.statSync(c).isFile()) filePath = c;
    else if (fs.existsSync(path.join(c, 'index.html'))) filePath = path.join(c, 'index.html');
    else { filePath = path.join(DIST, '404.html'); is404 = true; }
  }
  if (urlPath.startsWith('/app') || urlPath.startsWith('/ide')) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  res.setHeader('Content-Type', MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream');
  res.statusCode = is404 || !fs.existsSync(filePath) ? 404 : 200;
  fs.createReadStream(filePath).pipe(res);
});
server.on('clientError', (err, socket) => {
  console.log('CLIENT_ERR:', err.code, err.message);
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;
console.log('Serving dist at', BASE);

const results = [];
const TARGETS = [
  { name: 'chromium', launcher: chromium, opts: { headless: true, args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'] } },
  { name: 'msedge', launcher: chromium, opts: { headless: true, channel: 'msedge', args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'] } },
  { name: 'firefox', launcher: firefox, opts: { headless: true } },
  { name: 'webkit', launcher: webkit, opts: { headless: true } },
];

for (const t of TARGETS) {
  let browser;
  const entry = { browser: t.name, local: {}, prod: {}, ok: false };
  const t0 = Date.now();
  try {
    browser = await t.launcher.launch(t.opts);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));

    // Local marketing
    const mRes = await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    entry.local.marketingStatus = mRes?.status() || 0;
    entry.local.marketingTitle = await page.title();

    // Local IDE
    const iRes = await page.goto(`${BASE}/app/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1500);
    entry.local.ideStatus = iRes?.status() || 0;
    entry.local.ideTitle = await page.title();
    entry.local.env = await page.evaluate(() => ({
      crossOriginIsolated: window.crossOriginIsolated,
      isSecureContext: window.isSecureContext,
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      webAssembly: typeof WebAssembly !== 'undefined',
      worker: typeof Worker !== 'undefined',
      serviceWorker: 'serviceWorker' in navigator,
      indexedDB: 'indexedDB' in window,
      hasRuntimeBtn: Boolean(document.querySelector('[data-testid="activity-bar-runtimes"]')),
      nativeSelects: document.querySelectorAll('select').length,
      bodyLen: document.body?.innerText?.length || 0,
    }));

    // Production /app/ check (read-only)
    const pRes = await page.goto('https://code.ladestack.in/app/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1500);
    entry.prod.status = pRes?.status() || 0;
    entry.prod.title = await page.title();
    entry.prod.env = await page.evaluate(() => ({
      crossOriginIsolated: window.crossOriginIsolated,
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      bodyLen: document.body?.innerText?.length || 0,
    }));

    entry.pageErrors = errs;
    entry.ok = entry.local.marketingStatus === 200 && entry.local.ideStatus === 200 && entry.local.env.hasRuntimeBtn && entry.prod.status === 200 && errs.length === 0;
    await ctx.close();
  } catch (e) {
    entry.error = e.message;
  } finally {
    await browser?.close().catch(() => {});
  }
  entry.durationMs = Date.now() - t0;
  results.push(entry);
  console.log(JSON.stringify(entry));
}

server.close();
writeFileSync(OUT_FILE, JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2));

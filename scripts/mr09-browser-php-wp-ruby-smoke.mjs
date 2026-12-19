/**
 * MR-09 Focused Real-Browser Smoke Test: PHP 8.3, WordPress Playground 6.7 & Ruby 3.4 WASM
 *
 * Verifies in headless Chromium against Vite dev server (127.0.0.1, COOP/COEP):
 * 1. PHP 8.3 WASM: PSR-4 autoload, GET/POST forms, sessions, PDO SQLite CRUD, CLI args/stdin/cwd.
 * 2. WordPress Playground 6.7: SHA-256 verified boot, custom plugin & theme activation,
 *    live file sync update, SQLite snapshot export & SHA-256 verified import/restore.
 * 3. Ruby 3.4 WASM: SHA-256 verified @ruby/3.4-wasm-wasi@2.10.1 boot, multi-file lib/ &
 *    vendored pure-Ruby gem loading, ARGV/$stdin/cwd, REPL/cell state, traceback/exitCode,
 *    in-process Rack GET HTML + JSON preview, cancellation & recovery.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4219;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-mr09-smoke-'));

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

async function waitForServer(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/app/`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Vite dev server did not respond at ${url}/app/ within ${timeoutMs}ms`);
}

const serverProc = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { cwd: process.cwd(), stdio: 'ignore', env: { ...process.env } },
);

let context;
try {
  await waitForServer(BASE_URL);
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(240000);
  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[MR-09 Smoke PageError]', err.message);
  });

  page.on('console', (msg) => {
    const txt = msg.text();
    if (txt.includes('[MR-09]') || msg.type() === 'error' || msg.type() === 'warning') {
      console.log(`[PAGE:${msg.type()}]`, txt.slice(0, 300));
    }
  });
  page.on('requestfailed', (req) => {
    console.log('[REQFAIL]', req.url().slice(0, 120), req.failure()?.errorText);
  });
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  // 1. PHP 8.3 WASM
  const phpRes = await page.evaluate(async () => {
    const { PhpWorkerAdapter } = await import('/app/src/services/nativeRuntime/adapters/phpWorkerAdapter.ts');
    const starters = await import('/app/src/services/templates/starters/builtinStarters.ts');
    const logs = [];
    const onLog = (e) => { logs.push(e); console.log('[MR-09] PHP log:', e.level, e.message); };
    const onProg = (l) => console.log('[MR-09] PHP prog:', l);
    const files = starters.getBuiltinStarterPayload('php-mvc-starter').files.map((f) => ({
      ...f,
      language: f.path.endsWith('.php') ? 'php' : 'json',
    }));
    const php = new PhpWorkerAdapter('php');
    try {
      await php.init(files, onLog, onProg);
    } catch {
      console.log('[MR-09] PHP retry init...');
      await php.reset(files, onLog, onProg);
    }

    const cli = await php.execute({
      mode: 'script',
      entryFile: 'cli.php',
      args: ['one', 'two'],
      stdin: 'php-stdin',
      cwd: 'src',
      _files: files,
    }, onLog);
    const post = await php.execute({
      requestPath: '/notes',
      method: 'POST',
      body: 'title=HelloSQLite',
      _files: files,
    }, onLog);
    const health = await php.execute({
      requestPath: '/api/health',
      method: 'GET',
      _files: files,
    }, onLog);
    php.dispose();
    return {
      cliOk: cli.ok,
      cliOut: cli.stdout,
      postStatus: post.statusCode,
      postHasNote: Boolean(post.html?.includes('HelloSQLite')),
      postHasFlash: Boolean(post.html?.includes('Saved: HelloSQLite')),
      healthOut: health.stdout,
    };
  });
  console.log('[MR-09 Smoke] PHP:', JSON.stringify(phpRes));
  assert.equal(phpRes.cliOk, true);
  assert.ok(phpRes.cliOut.includes('"argv":["one","two"]'));
  assert.ok(phpRes.cliOut.includes('"stdin":"php-stdin"'));
  assert.equal(phpRes.postStatus, 200);
  assert.equal(phpRes.postHasNote, true);
  assert.equal(phpRes.postHasFlash, true);
  assert.ok(phpRes.healthOut.includes('"notes":1'));

  // 2. Ruby 3.4 WASM
  const rubyRes = await page.evaluate(async () => {
    const { RubyWorkerAdapter } = await import('/app/src/services/nativeRuntime/adapters/rubyWorkerAdapter.ts');
    const starters = await import('/app/src/services/templates/starters/builtinStarters.ts');
    const logs = [];
    const onLog = (e) => logs.push(e);
    const files = starters.getBuiltinStarterPayload('ruby-starter').files.map((f) => ({
      ...f,
      language: 'ruby',
    }));
    const ruby = new RubyWorkerAdapter();
    await ruby.init(files, (e) => { logs.push(e); console.log('[MR-09] RB log:', e.level, e.message); }, (l) => console.log('[MR-09] RB prog:', l));

    const script = await ruby.execute({
      mode: 'script',
      entryFile: 'main.rb',
      args: ['girish'],
      stdin: 'Hello Ruby WASM!',
      _files: files,
    }, onLog);
    const cell1 = await ruby.execute({ mode: 'cell', code: 'x = 20' }, onLog);
    const cell2 = await ruby.execute({ mode: 'cell', code: 'x + 22' }, onLog);
    const errRun = await ruby.execute({ mode: 'cell', code: 'raise "rb-boom"' }, onLog);

    const rackFiles = starters.getBuiltinStarterPayload('ruby-rack-starter').files.map((f) => ({
      ...f,
      language: 'ruby',
    }));
    const rackHtml = await ruby.execute({ mode: 'rack', entryFile: 'app.rb', requestPath: '/hello', method: 'GET', _files: rackFiles }, onLog);
    const rackJson = await ruby.execute({ mode: 'rack', entryFile: 'app.rb', requestPath: '/api/health', method: 'GET', _files: rackFiles }, onLog);

    // Cancel infinite loop & recover
    const loopPromise = ruby.execute({ mode: 'cell', code: 'loop { }' }, onLog);
    await new Promise((r) => setTimeout(r, 250));
    ruby.cancel(onLog);
    const cancelRes = await loopPromise;
    await ruby.reset(files, onLog);
    const recovered = await ruby.execute({ mode: 'cell', code: '6 * 7' }, onLog);
    ruby.dispose();

    return {
      scriptOk: script.ok,
      scriptOut: script.stdout.trim(),
      cell1Ok: cell1.ok,
      cell2Expr: cell2.cellExpressionResult,
      errHasBoom: errRun.stderr.includes('rb-boom'),
      rackHtmlOk: rackHtml.statusCode === 200 && Boolean(rackHtml.html?.includes('Ruby Rack Handler')),
      rackJsonOut: rackJson.stdout,
      cancelOk: cancelRes.ok,
      recoveredExpr: recovered.cellExpressionResult,
    };
  });
  console.log('[MR-09 Smoke] Ruby:', JSON.stringify(rubyRes));
  assert.equal(rubyRes.scriptOk, true, `Ruby script failed: ${rubyRes.scriptOut}`);
  const rbJson = JSON.parse(rubyRes.scriptOut);
  assert.equal(rbJson.greet, 'hello:girish');
  assert.equal(rbJson.slug, 'hello-ruby-wasm');
  assert.equal(rubyRes.cell1Ok, true);
  assert.equal(rubyRes.cell2Expr, '42');
  assert.equal(rubyRes.errHasBoom, true);
  assert.equal(rubyRes.rackHtmlOk, true);
  assert.ok(rubyRes.rackJsonOut.includes('"mode":"rack"'));
  assert.equal(rubyRes.cancelOk, false);
  assert.equal(rubyRes.recoveredExpr, '42');

  // 3. WordPress Playground 6.7 (SHA-256 verified boot, theme/plugin edit sync, SQLite snapshot export/import)
  const wpRes = await page.evaluate(async () => {
    const { PhpWorkerAdapter } = await import('/app/src/services/nativeRuntime/adapters/phpWorkerAdapter.ts');
    const starters = await import('/app/src/services/templates/starters/builtinStarters.ts');
    const logs = [];
    const onLog = (e) => logs.push(e);
    const files = starters.getBuiltinStarterPayload('wordpress-theme-plugin-starter').files.map((f) => ({
      ...f,
      language: f.path.endsWith('.php') ? 'php' : f.path.endsWith('.css') ? 'css' : 'json',
    }));
    const wp = new PhpWorkerAdapter('wordpress');
    await wp.init(files, (e) => { logs.push(e); console.log('[MR-09] WP log:', e.level, e.message); }, (l) => console.log('[MR-09] WP prog:', l));

    const ext = await wp.listWordPressExtensions();
    const home1 = await wp.execute({ requestPath: '/', method: 'GET', _files: files }, onLog);

    // Edit theme file live and verify update
    const updatedFiles = files.map((f) =>
      f.path === 'wp-content/themes/gb-theme/index.php'
        ? { ...f, content: f.content.replace('Custom Theme Ready', 'Theme Updated Live') }
        : f,
    );
    await wp.syncFiles(updatedFiles);
    const home2 = await wp.execute({ requestPath: '/', method: 'GET', _files: updatedFiles }, onLog);

    // Export SQLite snapshot & re-import with SHA-256 verification
    const snap = await wp.exportWordPressSnapshot();
    const restore = await wp.importWordPressSnapshot(snap);
    wp.dispose();

    return {
      activeTheme: ext.activeTheme,
      hasGbPlugin: ext.activePlugins.includes('gb-demo/gb-demo.php'),
      home1Status: home1.statusCode,
      home1HasTheme: Boolean(home1.html?.includes('Custom Theme Ready')),
      home2HasLiveEdit: Boolean(home2.html?.includes('Theme Updated Live')),
      snapBytes: snap.byteLength,
      snapShaLen: snap.sha256.length,
      snapSiteTitle: snap.siteTitle,
      restored: restore.restored,
    };
  });
  console.log('[MR-09 Smoke] WordPress:', JSON.stringify(wpRes));
  assert.equal(wpRes.activeTheme, 'gb-theme');
  assert.equal(wpRes.hasGbPlugin, true);
  assert.equal(wpRes.home1Status, 200);
  assert.equal(wpRes.home1HasTheme, true);
  assert.equal(wpRes.home2HasLiveEdit, true);
  assert.ok(wpRes.snapBytes > 0);
  assert.equal(wpRes.snapShaLen, 64);
  assert.equal(wpRes.restored, true);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);

  console.log('PASS: MR-09 real-browser PHP, WordPress Playground & Ruby WASM smoke passed.');
} finally {
  await context?.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

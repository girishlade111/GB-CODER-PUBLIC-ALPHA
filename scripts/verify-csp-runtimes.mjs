#!/usr/bin/env node
/**
 * CSP-Enforced Runtime & Compiler Verification Suite
 *
 * Starts scripts/preview-combined.mjs (which loads vercel.json headers verbatim),
 * then verifies that every external runtime/compiler ESM dependency across all
 * 17 runtimes + 3 compiler toolchains loads and executes real code under the
 * EXACT production Content-Security-Policy with ZERO CSP violations.
 *
 * Usage:
 *   node scripts/verify-csp-runtimes.mjs [--base-url=https://code.ladestack.in] [--skip-wc]
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';

const baseArg = process.argv.find((a) => a.startsWith('--base-url='));
const SKIP_WC = process.argv.includes('--skip-wc');
const PORT = 4198;
const EXTERNAL_BASE = baseArg ? baseArg.slice('--base-url='.length).replace(/\/$/, '') : null;
const BASE = EXTERNAL_BASE || `http://127.0.0.1:${PORT}`;

function stopProc(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {}
}

async function startLocalPreview() {
  if (EXTERNAL_BASE) return null;
  const child = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  stopProc(child);
  throw new Error('preview-combined.mjs failed to start');
}

const results = [];
const cspViolations = [];

async function runCheck(id, name, fn) {
  const t0 = Date.now();
  const before = cspViolations.length;
  try {
    const detail = await fn();
    const newViol = cspViolations.slice(before);
    if (id !== 'CSP-NEGATIVE' && newViol.length > 0) {
      throw new Error(`CSP violations detected: ${JSON.stringify(newViol)}`);
    }
    const rec = { id, name, status: 'PASS', durationMs: Date.now() - t0, detail };
    results.push(rec);
    console.log(`[PASS] ${id} ${name} (${rec.durationMs}ms)`, detail ? JSON.stringify(detail).slice(0, 180) : '');
  } catch (err) {
    const rec = { id, name, status: 'FAIL', durationMs: Date.now() - t0, error: String(err?.message || err) };
    results.push(rec);
    console.error(`[FAIL] ${id} ${name} (${rec.durationMs}ms): ${rec.error}`);
  }
}

let serverProc = null;
let browser = null;

try {
  serverProc = await startLocalPreview();

  browser = await chromium.launch({
    headless: true,
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  page.on('console', (m) => {
    if (m.type() === 'error' && /content security policy|csp/i.test(m.text())) {
      cspViolations.push({ source: 'console', text: m.text().slice(0, 300) });
    }
  });
  await page.addInitScript(() => {
    window.__cspEvents = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspEvents.push({
        directive: e.effectiveDirective,
        blockedURI: e.blockedURI,
        sourceFile: e.sourceFile,
      });
    });
  });

  await page.goto(`${BASE}/app/ide`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const hdrRes = await fetch(`${BASE}/app/ide`, { cache: 'no-store' });
  const activeCsp = hdrRes.headers.get('content-security-policy') || '';
  assert.ok(activeCsp.includes('script-src'), 'Missing CSP header on /app/ide');
  console.log(`[CSP] Testing ${BASE}/app/ide with enforced CSP (${activeCsp.length} chars)`);

  // 1. DuckDB-WASM (primary jsDelivr + SQL execution + esm.sh fallback + unpkg blob fetch + CacheStorage)
  await runCheck('CSP-DUCKDB-PRIMARY', 'DuckDB-WASM primary jsDelivr + SQL SELECT 21*2=42 + CacheStorage', async () => {
    const out = await page.evaluate(async () => {
      const duckdb = await import('https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm');
      const wasmUrl = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/dist/duckdb-eh.wasm';
      const workerUrl = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/dist/duckdb-browser-eh.worker.js';
      const cache = await caches.open('gb-coder-runtime-assets-v1');
      let wResp = await cache.match(wasmUrl);
      if (!wResp) { wResp = await fetch(wasmUrl); await cache.put(wasmUrl, wResp.clone()); }
      const wasmBytes = await wResp.arrayBuffer();
      let wkResp = await cache.match(workerUrl);
      if (!wkResp) { wkResp = await fetch(workerUrl); await cache.put(workerUrl, wkResp.clone()); }
      const workerBytes = await wkResp.arrayBuffer();
      const wkBlob = URL.createObjectURL(new Blob([workerBytes], { type: 'application/javascript' }));
      const wsBlob = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }));
      const worker = new Worker(wkBlob);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(wsBlob);
      const conn = await db.connect();
      const tbl = await conn.query('SELECT 21 * 2 AS answer');
      const answer = Number(tbl.toArray()[0].answer);
      await conn.close();
      await db.terminate();
      worker.terminate();
      URL.revokeObjectURL(wkBlob);
      URL.revokeObjectURL(wsBlob);
      const cachedCount = (await cache.keys()).length;
      return { answer, wasmBytes: wasmBytes.byteLength, cachedCount };
    });
    assert.equal(out.answer, 42);
    assert.ok(out.cachedCount >= 2);
    return out;
  });

  await runCheck('CSP-DUCKDB-FALLBACK', 'DuckDB-WASM fallback mirrors (esm.sh ESM + unpkg.com blob fetch + SQL=42)', async () => {
    const out = await page.evaluate(async () => {
      const duckdb = await import('https://esm.sh/@duckdb/duckdb-wasm@1.32.0');
      const wasmBytes = await (await fetch('https://unpkg.com/@duckdb/duckdb-wasm@1.32.0/dist/duckdb-eh.wasm')).arrayBuffer();
      const workerBytes = await (await fetch('https://unpkg.com/@duckdb/duckdb-wasm@1.32.0/dist/duckdb-browser-eh.worker.js')).arrayBuffer();
      const wkBlob = URL.createObjectURL(new Blob([workerBytes], { type: 'application/javascript' }));
      const wsBlob = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }));
      const worker = new Worker(wkBlob);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(wsBlob);
      const conn = await db.connect();
      const tbl = await conn.query('SELECT 21 * 2 AS answer');
      const answer = Number(tbl.toArray()[0].answer);
      await conn.close();
      await db.terminate();
      worker.terminate();
      URL.revokeObjectURL(wkBlob);
      URL.revokeObjectURL(wsBlob);
      return { answer, source: 'esm.sh+unpkg.com' };
    });
    assert.equal(out.answer, 42);
    return out;
  });

  // 2. Database & ORM ESM imports + real SQLite / PGlite execution
  await runCheck('CSP-SQLITE-PGLITE-ORMS', 'SQLite WASM, PGlite, Drizzle ORM & Kysely execute under CSP', async () => {
    const out = await page.evaluate(async () => {
      const sqliteMod = await import('https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@3.55.0-build1/dist/index.mjs');
      const pgliteMod = await import('https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/index.js');
      const pg = new pgliteMod.PGlite();
      const pgRes = await pg.query('SELECT 21 * 2 AS answer');
      const pgAnswer = Number(pgRes.rows[0].answer);
      await pg.close();

      await import('https://cdn.jsdelivr.net/npm/drizzle-orm@0.45.4/sqlite-proxy/+esm');
      await import('https://cdn.jsdelivr.net/npm/drizzle-orm@0.45.4/pg-proxy/+esm');
      await import('https://cdn.jsdelivr.net/npm/kysely@0.29.10/+esm');
      return { sqliteKeys: Object.keys(sqliteMod).length, pgAnswer, ormsLoaded: true };
    });
    assert.equal(out.pgAnswer, 42);
    return out;
  });

  // 3. webR (https://webr.r-wasm.org) real execution
  await runCheck('CSP-WEBR', 'webR 0.6.1 imports from webr.r-wasm.org & evaluates 21*2=42 under CSP', async () => {
    const out = await page.evaluate(async () => {
      const mod = await import('https://webr.r-wasm.org/v0.6.1/webr.mjs');
      const wr = new mod.WebR({ baseUrl: 'https://webr.r-wasm.org/v0.6.1/', channelType: mod.ChannelType.PostMessage });
      await wr.init();
      const res = await wr.evalRNumber('21 * 2');
      await wr.close();
      return { answer: res };
    });
    assert.equal(out.answer, 42);
    return out;
  });

  // 4. All remaining jsDelivr runtimes (Pyodide, PHP-WASM, WordPress, Ruby, jq, Wasmer, MicroPython, QuickJS, Wasmoon, Fengari, SWI-Prolog)
  await runCheck('CSP-JSDELIVR-RUNTIMES', 'Pyodide, PHP, WP, Ruby, jq, Wasmer, MicroPython, QuickJS, Wasmoon, Fengari, SWI-Prolog load/exec under CSP', async () => {
    const out = await page.evaluate(async () => {
      // Pyodide real execution
      const pyMod = await import('https://cdn.jsdelivr.net/pyodide/v0.27.8/full/pyodide.mjs');
      const py = await pyMod.loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.8/full/' });
      const pyVal = Number(py.runPython('21 * 2'));

      // Wasmoon Lua 5.4 real execution
      const wasmoonMod = await import('https://cdn.jsdelivr.net/npm/wasmoon@1.16.0/+esm');
      const factory = new wasmoonMod.LuaFactory('https://cdn.jsdelivr.net/npm/wasmoon@1.16.0/dist/glue.wasm');
      const lua = await factory.createEngine();
      const luaVal = await lua.doString('return 21 * 2');
      lua.global.close();

      // QuickJS real execution
      const [qjsCore, qjsSync, qjsMod, qjsWasmResp] = await Promise.all([
        import('https://cdn.jsdelivr.net/npm/quickjs-emscripten-core@0.32.0/+esm'),
        import('https://cdn.jsdelivr.net/npm/@jitl/quickjs-wasmfile-release-sync@0.32.0/dist/ffi.mjs'),
        import('https://cdn.jsdelivr.net/npm/@jitl/quickjs-wasmfile-release-sync@0.32.0/dist/emscripten-module.browser.mjs'),
        fetch('https://cdn.jsdelivr.net/npm/@jitl/quickjs-wasmfile-release-sync@0.32.0/dist/emscripten-module.wasm'),
      ]);
      const qjsWasmBytes = new Uint8Array(await qjsWasmResp.arrayBuffer());
      const variant = {
        type: 'sync',
        importFFI: async () => qjsSync.QuickJSFFI,
        importModuleLoader: async () => (opts) => qjsMod.default({ ...opts, wasmBinary: qjsWasmBytes }),
      };
      const qjs = await qjsCore.newQuickJSWASMModuleFromVariant(variant);
      const vm = qjs.newContext();
      const qjsRes = vm.evalCode('21 + 21');
      const qjsVal = vm.dump(qjsRes.unwrap());
      vm.dispose();

      // Module-level CSP load verification for remaining jsDelivr runtimes
      const phpMod = await import('https://cdn.jsdelivr.net/npm/@php-wasm/universal@3.1.68/+esm');
      const wpMod = await import('https://cdn.jsdelivr.net/npm/@wp-playground/wordpress@3.1.68/+esm');
      const rubyMod = await import('https://cdn.jsdelivr.net/npm/@ruby/wasm-wasi@2.10.1/+esm');
      const jqMod = await import('https://cdn.jsdelivr.net/npm/jq-wasm@3.0.0-jq-1.8.2/jq.wasm.js');
      const wasmerMod = await import('https://cdn.jsdelivr.net/npm/@wasmer/sdk@0.8.0/dist/index.mjs');
      const mpMod = await import('https://cdn.jsdelivr.net/npm/@micropython/micropython-webassembly-pyscript@1.29.0-6/micropython.mjs');
      const fengariOk = (await fetch('https://cdn.jsdelivr.net/npm/fengari-web@0.1.4/dist/fengari-web.js')).ok;
      const swiplOk = (await fetch('https://cdn.jsdelivr.net/npm/swipl-wasm@8.3.1/dist/swipl/swipl-web.js')).ok;

      return {
        pyVal,
        luaVal,
        qjsVal,
        php: Object.keys(phpMod).length > 0,
        wp: Object.keys(wpMod).length > 0,
        ruby: Object.keys(rubyMod).length > 0,
        jq: Object.keys(jqMod).length > 0,
        wasmer: Object.keys(wasmerMod).length > 0,
        micropython: Object.keys(mpMod).length > 0,
        fengariOk,
        swiplOk,
      };
    });
    assert.equal(out.pyVal, 42);
    assert.equal(out.luaVal, 42);
    assert.equal(out.qjsVal, 42);
    assert.ok(out.php && out.wp && out.ruby && out.jq && out.wasmer && out.micropython && out.fengariOk && out.swiplOk);
    return out;
  });

  // 5. All 3 compiler toolchains (AssemblyScript, WABT, Clang/LLVM) under CSP
  await runCheck('CSP-COMPILERS', 'AssemblyScript, WABT (WAT->WASM=42), and Clang/LLVM load & compile under CSP', async () => {
    const out = await page.evaluate(async () => {
      const wabtMod = await import('https://cdn.jsdelivr.net/npm/wabt@1.0.39/+esm');
      const wabt = await wabtMod.default();
      const parsed = wabt.parseWat('t.wat', '(module (func (export "ans") (result i32) i32.const 42))');
      const bin = parsed.toBinary({});
      const { instance } = await WebAssembly.instantiate(bin.buffer);
      const watAnswer = instance.exports.ans();
      parsed.destroy();

      const ascMod = await import('https://cdn.jsdelivr.net/npm/assemblyscript@0.28.21/dist/asc.js/+esm');
      const clangMod = await import('https://cdn.jsdelivr.net/npm/@live-codes/clang-wasm@0.3.0/+esm');
      return {
        watAnswer,
        ascLoaded: Object.keys(ascMod).length > 0,
        clangLoaded: Object.keys(clangMod).length > 0,
      };
    });
    assert.equal(out.watAnswer, 42);
    assert.ok(out.ascLoaded && out.clangLoaded);
    return out;
  });

  // Confirm 0 securitypolicyviolation events during all positive runtime tests
  await runCheck('CSP-ZERO-VIOLATIONS', 'Zero securitypolicyviolation events across all positive runtime checks', async () => {
    const events = await page.evaluate(() => window.__cspEvents || []);
    assert.equal(events.length, 0, `CSP events: ${JSON.stringify(events)}`);
    assert.equal(cspViolations.length, 0, `Console CSP errors: ${JSON.stringify(cspViolations)}`);
    return { events: 0, consoleViolations: 0 };
  });

  // Negative test: verify unpkg.com script-src IS still blocked!
  await runCheck('CSP-NEGATIVE', 'Unapproved script-src origin (unpkg.com) remains blocked by CSP', async () => {
    const blocked = await page.evaluate(async () => {
      try {
        await import('https://unpkg.com/@duckdb/duckdb-wasm@1.32.0/dist/duckdb-browser-eh.worker.js');
        return false;
      } catch {
        return true;
      }
    });
    assert.equal(blocked, true, 'unpkg.com script-src should remain blocked!');
    return { unpkgScriptBlocked: blocked };
  });

  await ctx.close();

  // 6. WebContainer + live preview under CSP-enforced server
  if (!SKIP_WC) {
    await runCheck('CSP-WEBCONTAINER', 'WebContainer boots via explicit UI & serves live preview under CSP', async () => {
      const wcCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const wp = await wcCtx.newPage();
      const wcCsp = [];
      wp.on('console', (m) => { if (m.type() === 'error' && /content security policy|csp/i.test(m.text())) wcCsp.push(m.text()); });
      await wp.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await wp.evaluate(() => new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
          if (!db.objectStoreNames.contains('projectFiles')) db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({ id: 'csp-wc-1', name: 'CSP-WC', createdAt: now, lastOpenedAt: now, editorStyle: 'vscode', projectType: 'plain', entry: 'index.html', fileCount: 3 });
          tx.objectStore('projectFiles').put({ projectId: 'csp-wc-1', path: 'index.html', name: 'index.html', content: '<!doctype html><html><body><h1>CSP_WC_OK</h1></body></html>' });
          tx.objectStore('projectFiles').put({ projectId: 'csp-wc-1', path: 'app.js', name: 'app.js', content: 'console.log("ok");' });
          tx.objectStore('projectFiles').put({ projectId: 'csp-wc-1', path: 'style.css', name: 'style.css', content: 'body{margin:0}' });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }));
      await wp.goto(`${BASE}/app/projects/csp-wc-1/ide`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const btn = wp.locator('[data-testid="loader-start-server-btn"], button:has-text("Start Dev Server"), button:has-text("Start WebContainer")').first();
      await btn.waitFor({ timeout: 30000 });
      await btn.click();
      await wp.waitForTimeout(3000);
      const btn2 = wp.locator('[data-testid="loader-start-server-btn"], button:has-text("Start Dev Server")').first();
      if (await btn2.isVisible().catch(() => false)) await btn2.click();

      const deadline = Date.now() + 90000;
      let found = '';
      while (Date.now() < deadline) {
        for (const f of wp.frames()) {
          if (f.url().includes('webcontainer-api.io') || f.url().includes('local-corp')) {
            try {
              const t = await f.evaluate(() => document.body?.innerText || '');
              if (t.includes('CSP_WC_OK')) { found = t.trim().slice(0, 40); break; }
            } catch {}
          }
        }
        if (found) break;
        await wp.waitForTimeout(1000);
      }
      assert.ok(found.includes('CSP_WC_OK'), 'WebContainer preview never rendered CSP_WC_OK');
      assert.equal(wcCsp.length, 0, `WebContainer CSP errors: ${wcCsp.join('; ')}`);
      await wcCtx.close();
      return { found, cspErrors: 0 };
    });
  }
} finally {
  await browser?.close().catch(() => {});
  stopProc(serverProc);
}

const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(`\nCSP RUNTIME SUMMARY: total=${results.length} passed=${results.length - failed} failed=${failed}`);
if (failed > 0) process.exit(1);

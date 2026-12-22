/**
 * FX-02 Real Chromium Smoke Test for Genuine Published .NET 8.0 WASM & Blazor WASM Bundles.
 *
 * Expects legitimate published fixtures under %LOCALAPPDATA%\gb-dotnet-fixtures\
 * (or override via FX02_BLAZOR_WWWROOT / FX02_CONSOLE_APPBUNDLE env vars).
 *
 * Sequential, 8 GB RAM safe.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const PORT = 4230;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = fs.mkdtempSync(path.join(tmpdir(), 'gb-fx02-chrome-'));

const DEFAULT_FIX_ROOT = path.join(process.env.LOCALAPPDATA || '', 'gb-dotnet-fixtures');
const BLAZOR_WWWROOT = process.env.FX02_BLAZOR_WWWROOT || path.join(DEFAULT_FIX_ROOT, 'blazor-pub', 'wwwroot');
const CONSOLE_APPBUNDLE = process.env.FX02_CONSOLE_APPBUNDLE || path.join(DEFAULT_FIX_ROOT, 'console-pub', 'wwwroot');

function readFixtureFiles(rootDir) {
  if (!fs.existsSync(rootDir)) {
    throw new Error(`Fixture directory not found: ${rootDir}`);
  }
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (rel.endsWith('.gz') || rel.endsWith('.br') || rel.endsWith('.pdb')) continue;
      const isText = /\.(html|htm|css|js|mjs|json|svg|txt|xml)$/i.test(rel);
      if (isText) {
        files.push({
          path: rel,
          language: rel.endsWith('.json') ? 'json' : rel.endsWith('.html') ? 'html' : rel.endsWith('.css') ? 'css' : 'javascript',
          content: fs.readFileSync(full, 'utf8'),
        });
      } else {
        files.push({
          path: rel,
          language: 'javascript',
          encoding: 'base64',
          content: fs.readFileSync(full).toString('base64'),
        });
      }
    }
  };
  walk(rootDir);
  return files;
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

let serverProc;
let context;

try {
  const hasBlazor = fs.existsSync(BLAZOR_WWWROOT);
  const hasConsole = fs.existsSync(CONSOLE_APPBUNDLE);
  if (!hasBlazor && !hasConsole) {
    throw new Error(`No published .NET WASM fixtures found under ${DEFAULT_FIX_ROOT}`);
  }

  serverProc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: process.cwd(), stdio: 'ignore', env: { ...process.env } },
  );

  await waitForServer(BASE_URL);

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(90000);

  const externalRequests = [];
  page.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith(BASE_URL) && !u.startsWith('blob:') && !u.startsWith('data:') && !u.startsWith('about:')) {
      externalRequests.push(u);
    }
  });
  page.on('pageerror', (err) => console.error('[PAGEERROR]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.text().includes('[FX02]')) {
      console.log(`[CONSOLE:${msg.type()}]`, msg.text().slice(0, 400));
    }
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 60000 });

  if (hasBlazor) {
    console.log('\n--- Testing real published Blazor WebAssembly bundle ---');
    const blazorFiles = readFixtureFiles(BLAZOR_WWWROOT);
    const totalMb = (
      blazorFiles.reduce((acc, f) => acc + (f.encoding === 'base64' ? Math.floor((f.content.length * 3) / 4) : Buffer.byteLength(f.content, 'utf8')), 0) /
      (1024 * 1024)
    ).toFixed(2);
    console.log(`Loaded Blazor fixture: ${blazorFiles.length} files (${totalMb} MB)`);

    // Step 1: Verify real SHA-256 SRI + stage Blazor sandbox HTML
    const staged = await page.evaluate(async (files) => {
      const { DotNetWasmAdapter } = await import('/app/src/services/nativeRuntime/adapters/dotnetWorkerAdapter.ts');
      const logs = [];
      const onLog = (e) => {
        logs.push(e);
        console.log('[FX02]', e.level, e.message);
      };
      const adapter = new DotNetWasmAdapter();
      await adapter.init(files, onLog);
      const res = await adapter.execute({ _files: files }, onLog);
      // Also verify corrupted byte rejection on same adapter
      const tamperedFiles = files.map((f) => {
        if (/dotnet\.native.*\.wasm$/i.test(f.path) && f.encoding === 'base64') {
          const bin = atob(f.content);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          bytes[bytes.length - 1] ^= 0xff;
          let out = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          }
          return { ...f, content: btoa(out) };
        }
        return f;
      });
      const tamperedRes = await adapter.execute({ _files: tamperedFiles }, onLog);
      adapter.cancel(onLog);
      adapter.dispose();
      return {
        ok: res.ok,
        hasHtml: Boolean(res.html),
        htmlLength: res.html?.length || 0,
        html: res.html,
        metadata: res.metadata,
        tamperedOk: tamperedRes.ok,
        tamperedStatus: tamperedRes.metadata?.sriStatus,
        tamperedFailedCount: tamperedRes.metadata?.sriFailedEntries,
        tamperedErr: tamperedRes.stderr?.slice(0, 300),
      };
    }, blazorFiles);

    console.log('[BLAZOR_STAGE_META]', JSON.stringify(staged.metadata, null, 2));
    assert.equal(staged.ok, true, 'Verified Blazor bundle must succeed');
    assert.equal(staged.hasHtml, true, 'Blazor bundle must return sandbox HTML');
    assert.equal(staged.metadata.sriStatus, 'verified', 'All manifest SRI hashes must be cryptographically verified');
    assert.ok(staged.metadata.sriVerifiedEntries > 5, 'Expected multiple byte-verified SRI assets');
    assert.equal(staged.metadata.sriFailedEntries, 0);
    assert.equal(staged.metadata.sandboxPolicy, 'blazor-wasm-local');

    assert.equal(staged.tamperedOk, false, 'Corrupted wasm byte MUST be rejected');
    assert.equal(staged.tamperedStatus, 'failed');
    assert.equal(staged.tamperedFailedCount, 1);
    console.log('PASS: Blazor SHA-256 verification & single-byte corruption rejection');

    // Step 2: Mount real Blazor sandbox iframe (opaque null origin, NO allow-same-origin!)
    const blazorLogs = await page.evaluate(async (html) => {
      window.__fx02Events = [];
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.__gbDotNetEvent) {
          window.__fx02Events.push(ev.data);
          console.log('[FX02] iframe event:', ev.data.kind, JSON.stringify(ev.data.payload).slice(0, 200));
        }
      });
      const existing = document.querySelector('#fx02-blazor-iframe');
      if (existing) existing.remove();
      const iframe = document.createElement('iframe');
      iframe.id = 'fx02-blazor-iframe';
      iframe.setAttribute('sandbox', 'allow-scripts allow-forms');
      iframe.style.width = '800px';
      iframe.style.height = '600px';
      iframe.srcdoc = html;
      document.body.appendChild(iframe);
      return true;
    }, staged.html);
    assert.equal(blazorLogs, true);

    const frame = page.frameLocator('#fx02-blazor-iframe');
    await frame.locator('h1').waitFor({ state: 'visible', timeout: 60000 });
    const h1Text = await frame.locator('h1').textContent();
    const envText = await frame.locator('[data-testid="blazor-env"]').textContent();
    const initialOut = await frame.locator('[data-testid="fx02-output"]').textContent();
    console.log('[BLAZOR_RENDER]', { h1Text, envText, initialOut });
    assert.match(h1Text || '', /FX-02 Blazor WASM Verified/);
    assert.match(envText || '', /\.NET 8\./);
    assert.match(initialOut || '', /Hello Browser! Count=0 Sum=7/);

    // Dynamic input binding + real C# event click interaction
    await frame.locator('[data-testid="fx02-input"]').fill('Antigravity');
    await frame.locator('[data-testid="fx02-inc"]').click();
    await frame.locator('[data-testid="fx02-inc"]').click();
    await page.waitForTimeout(250);
    const updatedOut = await frame.locator('[data-testid="fx02-output"]').textContent();
    console.log('[BLAZOR_INTERACTION]', { updatedOut });
    assert.match(updatedOut || '', /Hello Antigravity! Count=2 Sum=31/);

    const events = await page.evaluate(() => window.__fx02Events);
    const initEvent = events.find((e) => e.kind === 'stdout' && String(e.payload?.message || '').includes('BLAZOR_INIT'));
    const clickEvents = events.filter((e) => e.kind === 'stdout' && String(e.payload?.message || '').includes('BLAZOR_CLICK'));
    const blockedFetches = events.filter((e) => e.kind === 'blocked_fetch');
    const errorEvents = events.filter((e) => e.kind === 'error');
    console.log('[BLAZOR_EVENTS]', {
      hasInit: Boolean(initEvent),
      initMsg: initEvent?.payload?.message,
      clickMsgs: clickEvents.map((e) => e.payload?.message),
      blockedFetches: blockedFetches.length,
      errors: errorEvents,
    });
    assert.ok(initEvent, 'Expected real Console.WriteLine BLAZOR_INIT from managed C# code');
    assert.equal(clickEvents.length, 2, 'Expected 2 real BLAZOR_CLICK console events');
    assert.equal(errorEvents.length, 0, 'Unexpected Blazor runtime errors');

    // Clean up iframe
    await page.evaluate(() => {
      document.querySelector('#fx02-blazor-iframe')?.remove();
    });
    console.log('PASS: Real Blazor WASM rendering, dynamic @bind input, @onclick C# execution, and stdout diagnostics');
  }

  if (hasConsole) {
    console.log('\n--- Testing real headless .NET 8.0 WASM console execution inside isolated Web Worker ---');
    const consoleFiles = readFixtureFiles(CONSOLE_APPBUNDLE);
    const res = await page.evaluate(async (files) => {
      const { DotNetWasmAdapter } = await import('/app/src/services/nativeRuntime/adapters/dotnetWorkerAdapter.ts');
      const logs = [];
      const onLog = (e) => {
        logs.push(e);
        console.log('[FX02]', e.level, e.message);
      };
      const adapter = new DotNetWasmAdapter();
      await adapter.init(files, onLog);
      const run1 = await adapter.execute(
        { _files: files, mode: 'assembly', args: ['GBCoder', '19', '23'], env: { FX02_TAG: 'WORKER_OK' } },
        onLog,
      );
      const run2 = await adapter.execute(
        { _files: files, mode: 'assembly', args: ['DynamicUser', '100', '234'], env: { FX02_TAG: 'SECOND_RUN' } },
        onLog,
      );
      adapter.cancel(onLog);
      adapter.dispose();
      return { run1, run2 };
    }, consoleFiles);

    console.log('[CONSOLE_RUN1]', JSON.stringify({ ok: res.run1.ok, exitCode: res.run1.exitCode, stdout: res.run1.stdout, stderr: res.run1.stderr, meta: res.run1.metadata }, null, 2));
    console.log('[CONSOLE_RUN2]', JSON.stringify({ ok: res.run2.ok, exitCode: res.run2.exitCode, stdout: res.run2.stdout, stderr: res.run2.stderr, meta: res.run2.metadata }, null, 2));
    assert.equal(res.run1.ok, true);
    assert.equal(res.run1.exitCode, 0);
    assert.equal(res.run1.metadata.executionTarget, 'isolated-wasm-worker');
    assert.equal(res.run1.metadata.realManagedExecution, true);
    assert.equal(res.run1.metadata.sriStatus, 'verified');
    assert.match(res.run1.stdout, /SUM=42/);
    assert.match(res.run1.stdout, /NAME=GBCoder/);
    assert.match(res.run1.stdout, /TAG=WORKER_OK/);
    assert.match(res.run2.stdout, /SUM=334/);
    assert.match(res.run2.stdout, /NAME=DynamicUser/);
    console.log('PASS: Real headless .NET 8.0 WASM worker execution with dynamic args & env');
  }

  console.log('[EXTERNAL_REQUESTS_DURING_DOTNET]', externalRequests.length, externalRequests);
  console.log('\nFX-02 Chromium Smoke PASSED!');
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

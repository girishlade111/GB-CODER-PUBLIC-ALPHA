/**
 * MR-10 Focused Real-Browser Smoke Runner (sequential per engine to minimize RAM).
 * Usage: node scripts/mr10-browser-smoke.mjs --engine=<wasmer|micropython|quickjs|wasmoon|fengari|webr|swi-prolog|dotnet>
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const engineArg = process.argv.find((a) => a.startsWith('--engine='));
const engine = engineArg ? engineArg.split('=')[1] : 'all';
const PORT = 4220;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), `gb-mr10-${engine}-`));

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

// Valid minimal WASI Preview 1 module that writes "Hello WASI\n" to fd 1 (stdout) and returns.
// Hand-assembled WebAssembly binary (imports wasi_snapshot_preview1.fd_write).
const HELLO_WASI_BASE64 = (() => {
  const uleb = (n) => {
    const out = [];
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n !== 0) b |= 0x80;
      out.push(b);
    } while (n !== 0);
    return out;
  };
  const str = (s) => {
    const bytes = [...Buffer.from(s, 'utf8')];
    return [...uleb(bytes.length), ...bytes];
  };
  const sec = (id, content) => [id, ...uleb(content.length), ...content];

  // import wasi_snapshot_preview1.fd_write : func type 0, proc_exit : (i32)->()
  const typeSec = sec(1, [
    3,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    0x60, 0, 0,
    0x60, 1, 0x7f, 0,
  ]);
  const importSec = sec(2, [
    2,
    ...str('wasi_snapshot_preview1'),
    ...str('fd_write'),
    0x00, 0,
    ...str('wasi_snapshot_preview1'),
    ...str('proc_exit'),
    0x00, 2,
  ]);
  // func 2 (_start) has type 1
  const funcSec = sec(3, [1, 1]);
  // memory: min 1 page
  const memSec = sec(5, [1, 0x00, 1]);
  // exports: memory (0), _start (func 2)
  const exportSec = sec(7, [
    2,
    ...str('memory'), 0x02, 0,
    ...str('_start'), 0x00, 2,
  ]);
  // data: offset 0 = iovec { ptr: 16, len: 11 }, offset 16 = "Hello WASI\n"
  const msg = Buffer.from('Hello WASI\n', 'utf8');
  const dataBytes = Buffer.alloc(16 + msg.length);
  dataBytes.writeUInt32LE(16, 0);
  dataBytes.writeUInt32LE(msg.length, 4);
  msg.copy(dataBytes, 16);
  const dataSec = sec(11, [
    1,
    0, 0x41, 0, 0x0b,
    ...uleb(dataBytes.length),
    ...dataBytes,
  ]);
  // code for _start: call fd_write(1, 0, 1, 8); drop; call proc_exit(7)
  const body = [
    0, // local count
    0x41, 1, // i32.const 1 (stdout fd)
    0x41, 0, // i32.const 0 (iovs ptr)
    0x41, 1, // i32.const 1 (iovs len)
    0x41, 8, // i32.const 8 (nwritten ptr)
    0x10, 0, // call 0 (fd_write) -> pushes errno
    0x1a,    // drop
    0x41, 7, // i32.const 7
    0x10, 1, // call 1 (proc_exit(7))
    0x0b,    // end
  ];
  const codeSec = sec(10, [1, ...uleb(body.length), ...body]);
  const wasm = Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec,
    ...importSec,
    ...funcSec,
    ...memSec,
    ...exportSec,
    ...codeSec,
    ...dataSec,
  ]);
  return wasm.toString('base64');
})();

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
  page.setDefaultTimeout(180000);
  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[MR-10 PageError]', err.message);
  });
  page.on('console', (msg) => {
    const txt = msg.text();
    if (txt.includes('[MR-10]') || msg.type() === 'error') {
      console.log(`[PAGE:${msg.type()}]`, txt.slice(0, 300));
    }
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  if (engine === 'wasmer' || engine === 'all') {
    const res = await page.evaluate(async (wasmBase64) => {
      const { WasmerWorkerAdapter } = await import('/app/src/services/nativeRuntime/adapters/wasmerWorkerAdapter.ts');
      const logs = [];
      const onLog = (e) => { logs.push(e); console.log('[MR-10] Wasmer:', e.level, e.message); };
      const adapter = new WasmerWorkerAdapter();
      const files = [{ path: 'data/note.txt', content: 'from-vfs', language: 'plaintext' }];
      try {
        await adapter.init(files, onLog);
        const runRes = await adapter.execute({ wasmBase64, args: ['--demo'], stdin: 'abc', _files: files }, onLog);
        const pkgBlocked = await adapter.execute({ packageRef: 'wasmer/bash', _files: files }, onLog);
        const badEntry = await adapter.execute({ entryFile: 'native.exe', _files: files }, onLog);
        adapter.cancel(onLog);
        adapter.dispose();
        return {
          ok: true,
          coi: self.crossOriginIsolated,
          sab: typeof SharedArrayBuffer !== 'undefined',
          runRes,
          pkgBlocked,
          badEntry,
        };
      } catch (err) {
        adapter.dispose();
        return {
          ok: false,
          coi: self.crossOriginIsolated,
          sab: typeof SharedArrayBuffer !== 'undefined',
          error: err && err.message ? err.message : String(err),
          stack: err && err.stack ? String(err.stack).slice(0, 600) : '',
        };
      }
    }, HELLO_WASI_BASE64);
    console.log('[MR-10 RESULT:wasmer]', JSON.stringify(res, null, 2));
    assert.equal(res.ok, true, `Wasmer failed: ${res.error}`);
    assert.equal(res.runRes.ok, true, `Wasmer run failed: ${res.runRes.stderr}`);
    assert.match(res.runRes.stdout, /Hello WASI/);
    assert.equal(res.pkgBlocked.ok, false);
    assert.equal(res.badEntry.ok, false);
    console.log('PASS: wasmer');
  }
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

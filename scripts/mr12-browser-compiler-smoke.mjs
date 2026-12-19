/**
 * MR-12 Sequential Real-Browser Compiler Fixtures
 * Verifies REAL end-to-end: source -> compile -> artifact -> execute -> expected output
 * Usage: node scripts/mr12-browser-compiler-smoke.mjs --toolchain=<assemblyscript|wabt|clang>
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const tcArg = process.argv.find((a) => a.startsWith('--toolchain='));
const toolchain = tcArg ? tcArg.split('=')[1] : 'assemblyscript';
const PORT = 4230;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), `gb-mr12-${toolchain}-`));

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
  page.on('pageerror', (err) => console.error('[MR-12 PageError]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('[PAGE:error]', msg.text().slice(0, 300));
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  if (toolchain === 'assemblyscript') {
    const res = await page.evaluate(async () => {
      const { AssemblyScriptCompilerAdapter } = await import('/app/src/services/compiler/adapters/assemblyscriptAdapter.ts');
      const a = new AssemblyScriptCompilerAdapter();
      const okRes = await a.compileAndRun({
        projectId: 'mr12-as',
        language: 'assemblyscript',
        entryFile: 'assembly/index.as',
        files: [
          { path: 'assembly/math.as', content: 'export function add(x: i32, y: i32): i32 { return x + y; }\n' },
          { path: 'assembly/index.as', content: 'import { add } from "./math";\nexport function compute(x: i32): i32 { return add(x, 21); }\n' },
        ],
        args: ['21'],
        executeAfterCompile: true,
      });
      const errRes = await a.compileAndRun({
        projectId: 'mr12-as',
        language: 'assemblyscript',
        entryFile: 'bad.as',
        files: [{ path: 'bad.as', content: 'export function broken(): i32 { return "nope"; }\n' }],
        executeAfterCompile: false,
      });
      a.dispose();
      return {
        ok: okRes.ok,
        compileMs: okRes.compileMs,
        artifactCount: okRes.artifacts.length,
        wasmSize: okRes.artifacts[0]?.sizeBytes ?? 0,
        wasmValid: okRes.artifacts[0]?.abi?.valid ?? false,
        exportedResult: okRes.execution?.exportedResult,
        stdout: okRes.stdout,
        errOk: errRes.ok,
        errDiagCount: errRes.diagnostics.length,
        errMsg: errRes.stderr.slice(0, 200),
      };
    });
    console.log('[RESULT:assemblyscript]', JSON.stringify(res, null, 2));
    assert.equal(res.ok, true);
    assert.equal(res.wasmValid, true);
    assert.ok(res.wasmSize > 8);
    assert.equal(res.exportedResult, 42);
    assert.equal(res.errOk, false);
    assert.ok(res.errDiagCount >= 1);
    console.log('PASS: assemblyscript');
  } else if (toolchain === 'wabt') {
    const res = await page.evaluate(async () => {
      const { WabtCompilerAdapter } = await import('/app/src/services/compiler/adapters/wabtAdapter.ts');
      const a = new WabtCompilerAdapter();
      const okRes = await a.compileAndRun({
        projectId: 'mr12-wat',
        language: 'wat',
        entryFile: 'main.wat',
        files: [{ path: 'main.wat', content: '(module (func (export "main") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))' }],
        args: ['19', '23'],
        executeAfterCompile: true,
      });
      const errRes = await a.compileAndRun({
        projectId: 'mr12-wat',
        language: 'wat',
        entryFile: 'bad.wat',
        files: [{ path: 'bad.wat', content: '(module (func (result i32) i32.const "bad"))' }],
        executeAfterCompile: false,
      });
      a.dispose();
      return {
        ok: okRes.ok,
        compileMs: okRes.compileMs,
        wasmSize: okRes.artifacts[0]?.sizeBytes ?? 0,
        wasmValid: okRes.artifacts[0]?.abi?.valid ?? false,
        exportedResult: okRes.execution?.exportedResult,
        errOk: errRes.ok,
        errDiagCount: errRes.diagnostics.length,
      };
    });
    console.log('[RESULT:wabt]', JSON.stringify(res, null, 2));
    assert.equal(res.ok, true);
    assert.equal(res.wasmValid, true);
    assert.equal(res.exportedResult, 42);
    assert.equal(res.errOk, false);
    assert.ok(res.errDiagCount >= 1);
    console.log('PASS: wabt');
  } else if (toolchain === 'clang') {
    const res = await page.evaluate(async () => {
      const { ClangWasmCompilerAdapter } = await import('/app/src/services/compiler/adapters/clangWasmAdapter.ts');
      const a = new ClangWasmCompilerAdapter();
      const cRes = await a.compileAndRun({
        projectId: 'mr12-c',
        language: 'c',
        entryFile: 'main.c',
        files: [
          { path: 'math.h', content: 'static inline int add_val(int x, int y) { return x + y; }\n' },
          { path: 'main.c', content: '#include <stdio.h>\n#include "math.h"\nint main(void) { printf("C_SUM=%d\\n", add_val(19, 23)); return 0; }\n' },
        ],
      });
      const cppRes = await a.compileAndRun({
        projectId: 'mr12-cpp',
        language: 'cpp',
        entryFile: 'main.cpp',
        standard: 'c++20',
        files: [
          { path: 'main.cpp', content: '#include <iostream>\n#include <vector>\nint main() { std::vector<int> v{10, 20, 12}; int s=0; for(int x:v) s+=x; std::cout << "CPP_SUM=" << s << std::endl; return 0; }\n' },
        ],
      });
      const errRes = await a.compileAndRun({
        projectId: 'mr12-err',
        language: 'c',
        entryFile: 'bad.c',
        files: [{ path: 'bad.c', content: 'int main(void) { return missing_sym }\n' }],
      });
      a.dispose();
      return {
        cOk: cRes.ok,
        cStdout: cRes.stdout,
        cCompileMs: cRes.compileMs,
        cExit: cRes.execution?.exitCode,
        cppOk: cppRes.ok,
        cppStdout: cppRes.stdout,
        cppCompileMs: cppRes.compileMs,
        errOk: errRes.ok,
        errDiagCount: errRes.diagnostics.length,
        errFirst: errRes.diagnostics[0] ?? null,
      };
    });
    console.log('[RESULT:clang]', JSON.stringify(res, null, 2));
    assert.equal(res.cOk, true, `C failed: ${JSON.stringify(res)}`);
    assert.match(res.cStdout, /C_SUM=42/);
    assert.equal(res.cppOk, true, `C++ failed: ${JSON.stringify(res)}`);
    assert.match(res.cppStdout, /CPP_SUM=42/);
    assert.equal(res.errOk, false);
    assert.ok(res.errDiagCount >= 1);
    console.log('PASS: clang');
  } else {
    throw new Error(`Unknown toolchain: ${toolchain}`);
  }
} finally {
  if (context) await context.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

/**
 * MR-12 Targeted Unit & Static Verification Suite:
 * Advanced Languages & Browser-Side Compiler Toolchains
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr12-tests-'));

async function bundleAndImport(entryRelPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    sourcemap: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-webcontainer',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
            path: '@webcontainer/api',
            namespace: 'stub',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const WebContainer = { boot: async () => { throw new Error("stub"); } };',
            loader: 'js',
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const comp = await bundleAndImport('src/services/compiler/index.ts', 'comp.mjs');

  await test('T01: Compatibility matrix covers all 18 MR-12 languages honestly', () => {
    const ids = comp.TOOLCHAIN_CAPABILITY_MATRIX.map((e) => e.languageId);
    for (const req of ['assemblyscript', 'wat', 'c', 'cpp', 'rust', 'go', 'tinygo', 'zig', 'csharp', 'fsharp', 'vbnet', 'java', 'kotlin', 'dart', 'swift', 'cobol', 'fortran']) {
      assert.ok(ids.includes(req), `Missing matrix entry for ${req}`);
    }
    const byId = new Map(comp.TOOLCHAIN_CAPABILITY_MATRIX.map((e) => [e.languageId, e]));
    assert.equal(byId.get('assemblyscript').sourceCompilation, 'verified-browser');
    assert.equal(byId.get('wat').sourceCompilation, 'verified-browser');
    assert.equal(byId.get('c').sourceCompilation, 'verified-browser');
    assert.equal(byId.get('cpp').sourceCompilation, 'verified-browser');
    assert.equal(byId.get('rust').sourceCompilation, 'unsupported');
    assert.equal(byId.get('rust').artifactExecution, 'precompiled-only');
    assert.equal(byId.get('java').commercialUseStatus, 'review-required');
    assert.match(byId.get('java').notes, /CheerpJ/);
    assert.equal(byId.get('cobol').sourceCompilation, 'unsupported');
    assert.equal(byId.get('fortran').sourceCompilation, 'unsupported');
  });

  await test('T02: Diagnostic parser extracts Clang/GCC and AssemblyScript file:line:col', () => {
    const cDiags = comp.parseCompilerDiagnostics(
      'main.c:12:5: error: expected \';\' before \'return\'\nmain.c:3:1: warning: unused variable \'x\'\n',
      'clang-wasm',
    );
    assert.equal(cDiags.length, 2);
    assert.equal(cDiags[0].file, 'main.c');
    assert.equal(cDiags[0].line, 12);
    assert.equal(cDiags[0].column, 5);
    assert.equal(cDiags[0].severity, 'error');
    assert.equal(cDiags[1].severity, 'warning');

    const asDiags = comp.parseCompilerDiagnostics(
      'ERROR TS2322: Type \'string\' is not assignable to type \'i32\'. in assembly/index.as(4,10)',
      'assemblyscript',
    );
    assert.equal(asDiags.length, 1);
    assert.equal(asDiags[0].code, 'TS2322');
    assert.equal(asDiags[0].line, 4);
    assert.equal(asDiags[0].column, 10);
  });

  await test('T03: WASM ABI inspector validates real WASI module and rejects invalid magic bytes', async () => {
    const bad = await comp.inspectWasmAbi(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    assert.equal(bad.valid, false);
    assert.equal(bad.magicOk, false);

    const short = await comp.inspectWasmAbi(new Uint8Array([0, 0x61]));
    assert.equal(short.valid, false);

    // Valid minimal WASI module exporting _start and importing wasi_snapshot_preview1.proc_exit
    const uleb = (n) => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return o; };
    const str = (s) => { const b = [...Buffer.from(s, 'utf8')]; return [...uleb(b.length), ...b]; };
    const sec = (id, c) => [id, ...uleb(c.length), ...c];
    const t = sec(1, [2, 0x60, 1, 0x7f, 0, 0x60, 0, 0]);
    const imp = sec(2, [1, ...str('wasi_snapshot_preview1'), ...str('proc_exit'), 0, 0]);
    const f = sec(3, [1, 1]);
    const m = sec(5, [1, 0, 1]);
    const e = sec(7, [2, ...str('memory'), 2, 0, ...str('_start'), 0, 1]);
    const b = [0, 0x41, 0, 0x10, 0, 0x0b];
    const c = sec(10, [1, ...uleb(b.length), ...b]);
    const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...t, ...imp, ...f, ...m, ...e, ...c]);
    const abi = await comp.inspectWasmAbi(wasm);
    assert.equal(abi.valid, true);
    assert.equal(abi.isWasiPreview1, true);
    assert.equal(abi.hasStartExport, true);
  });

  await test('T04: Deterministic toolchain detection handles compilable vs precompiled-only vs editor-only', () => {
    const as = comp.detectToolchainFromFiles([{ path: 'assembly/index.as', language: 'typescript', content: '' }]);
    assert.equal(as.toolchainId, 'assemblyscript');
    assert.equal(as.canCompileInBrowser, true);

    const wat = comp.detectToolchainFromFiles([{ path: 'main.wat', language: 'plaintext', content: '' }]);
    assert.equal(wat.toolchainId, 'wabt');
    assert.equal(wat.canCompileInBrowser, true);

    const cpp = comp.detectToolchainFromFiles([{ path: 'src/main.cpp', language: 'cpp', content: '' }]);
    assert.equal(cpp.toolchainId, 'clang-wasm');
    assert.equal(cpp.canCompileInBrowser, true);

    const rs = comp.detectToolchainFromFiles([{ path: 'src/main.rs', language: 'rust', content: '' }]);
    assert.equal(rs.canCompileInBrowser, false);
    assert.equal(rs.toolchainId, 'wasmer-wasi');

    const cob = comp.detectToolchainFromFiles([{ path: 'PROG.cbl', language: 'plaintext', content: '' }]);
    assert.equal(cob.canCompileInBrowser, false);
    assert.equal(cob.toolchainId, null);
  });

  await test('T05: ToolchainManager refuses unsupported source compilation without remote fallback', async () => {
    const res = await comp.defaultToolchainManager.build({
      projectId: 'p1',
      language: 'rust',
      files: [{ path: 'main.rs', content: 'fn main() {}' }],
    });
    assert.equal(res.ok, false);
    assert.match(res.stderr, /Zero remote compile fallback/);
    assert.ok(res.diagnostics.length >= 1);
  });

  await test('T06: Verified starter specs cover AssemblyScript, WABT, C, and C++20', () => {
    const ids = comp.COMPILER_STARTER_SPECS.map((s) => s.id);
    assert.ok(ids.includes('assemblyscript-wasm-starter'));
    assert.ok(ids.includes('wat-wabt-starter'));
    assert.ok(ids.includes('clang-c-wasi-starter'));
    assert.ok(ids.includes('clang-cpp-wasi-starter'));
  });

  console.log(`\nMR-12 unit tests passed: ${passed}/${passed}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

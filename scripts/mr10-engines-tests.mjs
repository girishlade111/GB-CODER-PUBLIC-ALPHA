/**
 * MR-10 Targeted Unit & Static Verification Suite:
 * Additional Browser Runtime Engines (8 engines)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr10-tests-'));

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
  const manifest = await bundleAndImport('src/services/nativeRuntime/mr10Manifest.ts', 'manifest.mjs');
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');
  const mgr = await bundleAndImport('src/services/nativeRuntime/nativeRuntimeManager.ts', 'mgr.mjs');
  const dotnetMod = await bundleAndImport('src/services/nativeRuntime/adapters/dotnetWorkerAdapter.ts', 'dotnet.mjs');
  const adaptersMod = {
    wasmer: await bundleAndImport('src/services/nativeRuntime/adapters/wasmerWorkerAdapter.ts', 'wasmer.mjs'),
    micropython: await bundleAndImport('src/services/nativeRuntime/adapters/micropythonWorkerAdapter.ts', 'micropython.mjs'),
    quickjs: await bundleAndImport('src/services/nativeRuntime/adapters/quickjsWorkerAdapter.ts', 'quickjs.mjs'),
    wasmoon: await bundleAndImport('src/services/nativeRuntime/adapters/wasmoonWorkerAdapter.ts', 'wasmoon.mjs'),
    fengari: await bundleAndImport('src/services/nativeRuntime/adapters/fengariWorkerAdapter.ts', 'fengari.mjs'),
    webr: await bundleAndImport('src/services/nativeRuntime/adapters/webrWorkerAdapter.ts', 'webr.mjs'),
    swipl: await bundleAndImport('src/services/nativeRuntime/adapters/swiPrologWorkerAdapter.ts', 'swipl.mjs'),
  };

  await test('T01: All 8 MR-10 runtimes registered with pinned versions and lazy adapters', () => {
    const ids = [
      'wasmer-js',
      'micropython-wasm',
      'quickjs-wasm',
      'wasmoon',
      'fengari',
      'webr',
      'swi-prolog-wasm',
      'dotnet-wasm',
    ];
    for (const id of ids) {
      const desc = rt.defaultRuntimeRegistry.get(id);
      assert.ok(desc, `Missing descriptor for ${id}`);
      assert.notEqual(desc.version, 'unpinned', `${id} must be version-pinned`);
      assert.equal(desc.supportLevel, 'experimental', `${id} must be experimental (not planned)`);
      assert.equal(rt.defaultRuntimeRegistry.hasAdapter(id), true, `${id} must have a lazy adapter factory`);
      if (id !== 'dotnet-wasm') {
        assert.equal(desc.assetIntegrity.hashesVerified, true, `${id} must have verified SHA-256 hashes`);
      }
    }
  });

  await test('T02: MicroPython vs CPython/Pyodide compatibility analysis', () => {
    const mp = manifest.analyzePythonEngineCompatibility([
      { path: 'main.py', language: 'python', content: 'import machine\nimport utime\n' },
    ]);
    assert.equal(mp.recommendedEngine, 'micropython-wasm');
    assert.deepEqual(mp.micropythonSpecificImports, ['machine', 'utime']);

    const cp = manifest.analyzePythonEngineCompatibility([
      { path: 'main.py', language: 'python', content: 'import numpy\nimport pandas\n' },
    ]);
    assert.equal(cp.recommendedEngine, 'pyodide');
    assert.deepEqual(cp.cpythonOnlyImports, ['numpy', 'pandas']);
  });

  await test('T03: Lua dialect selector separates Wasmoon (5.4), Fengari (5.3), and evaluates Love2D unsupported', () => {
    const v54 = manifest.evaluateLuaWorkspace([
      { path: 'main.lua', language: 'lua', content: 'local x <const> = 42\nprint(x)\n' },
    ]);
    assert.equal(v54.recommendedEngine, 'wasmoon');
    assert.equal(v54.dialect, '5.4');

    const v53 = manifest.evaluateLuaWorkspace([
      { path: 'main.lua', language: 'lua', content: '-- lua 5.3\nlocal js = require("js")\n' },
    ]);
    assert.equal(v53.recommendedEngine, 'fengari');
    assert.equal(v53.dialect, '5.3');

    const love = manifest.evaluateLuaWorkspace([
      { path: 'conf.lua', language: 'lua', content: 'function love.conf(t) end\n' },
      { path: 'main.lua', language: 'lua', content: 'function love.load() end\nfunction love.draw() end\n' },
    ]);
    assert.equal(love.usesLove2d, true);
    assert.equal(love.dialect, 'love2d-unsupported');
    assert.equal(love.love2dEvaluation.supported, false);
  });

  await test('T04: webR evaluator classifies curated packages and flags Shiny unsupported', () => {
    const ev = manifest.evaluateWebRWorkspace([
      {
        path: 'analysis.R',
        language: 'r',
        content: 'library(ggplot2)\nlibrary(dplyr)\nlibrary(tidyr)\nlibrary(readr)\nlibrary(shiny)\nshinyApp(ui, server)\n',
      },
    ]);
    assert.deepEqual(ev.curatedPackages.sort(), ['dplyr', 'ggplot2', 'readr', 'tidyr']);
    assert.equal(ev.usesShiny, true);
    assert.equal(ev.shinyEvaluation.supported, false);
  });

  await test('T05: Pengines evaluation is strictly local-only', () => {
    const p = manifest.evaluatePenginesLocalWorkflow();
    assert.equal(p.supportedMode, 'local-compatible-envelope');
    assert.equal(p.remoteServerSupported, false);
    assert.ok(p.supportedOperations.includes('ask'));
  });

  await test('T06: .NET workspace inspection separates precompiled Blazor from source compilation (MR-12)', () => {
    const src = manifest.inspectDotNetWorkspace([
      { path: 'App.csproj', language: 'xml', content: '<Project />' },
      { path: 'Index.razor', language: 'html', content: '<h1>Hi</h1>' },
    ]);
    assert.equal(src.mode, 'source-only-requires-mr12');
    assert.equal(src.supportsDirectExecution, false);
    assert.equal(src.requiresCompilerToolchain, true);

    const blazor = manifest.inspectDotNetWorkspace([
      { path: '_framework/blazor.webassembly.js', language: 'javascript', content: '//' },
      {
        path: '_framework/blazor.boot.json',
        language: 'json',
        content: JSON.stringify({ entryAssembly: 'App.dll' }),
      },
    ]);
    assert.equal(blazor.mode, 'precompiled-blazor');
    assert.equal(blazor.supportsDirectExecution, true);
    assert.equal(blazor.entryAssembly, 'App.dll');
  });

  await test('T07: Wasmer package ref and VFS path validators reject unsafe inputs', () => {
    assert.equal(manifest.isValidWasmerPackageRef('wasmer/python@0.1.0'), true);
    assert.equal(manifest.isValidWasmerPackageRef('../evil'), false);
    assert.equal(manifest.isValidWasmerPackageRef('https://evil.test/a.wasm'), false);
    assert.equal(manifest.isSafeAbsoluteVfsPath('/workspace/main.wasm'), true);
    assert.equal(manifest.isSafeAbsoluteVfsPath('/workspace/../etc/passwd'), false);
    assert.equal(manifest.isSafeAbsoluteVfsPath('relative/path'), false);
  });

  await test('T08: Deterministic runtime detection routes all MR-10 project types accurately', () => {
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'main.py', content: '# runtime: micropython\nprint(1)' }]), 'micropython');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'main.py', content: 'import numpy' }]), 'python');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'main.lua', content: 'print(1)' }]), 'wasmoon');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'main.lua', content: '-- lua 5.3\nprint(1)' }]), 'fengari');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'script.R', content: 'mean(1:5)' }]), 'webr');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'rules.pl', content: 'a(1).' }]), 'swi-prolog');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'App.csproj', content: '<Project/>' }]), 'dotnet');
    assert.equal(mgr.detectNativeRuntimeFromFiles([{ path: 'mod.wasm', content: '' }]), 'wasmer');
  });

  await test('T09: Terminal router infers REPL mode for interactive MR-10 engines', () => {
    for (const id of ['micropython-wasm', 'quickjs-wasm', 'wasmoon', 'fengari', 'webr', 'swi-prolog-wasm']) {
      assert.equal(rt.inferTerminalModeForEngine(id), 'repl', `${id} should infer repl`);
    }
    assert.equal(rt.inferTerminalModeForEngine('wasmer-js'), 'line-oriented');
    assert.equal(rt.inferTerminalModeForEngine('dotnet-wasm'), 'line-oriented');
  });

  await test('T10: DotNetWasmAdapter enforces MR-12 boundary and rejects unverified/malformed SRI hashes', async () => {
    const adapter = new dotnetMod.DotNetWasmAdapter();
    const logs = [];
    const onLog = (e) => logs.push(e);
    const srcFiles = [{ path: 'App.csproj', language: 'xml', content: '<Project/>' }];
    await adapter.init(srcFiles, onLog);
    const srcRes = await adapter.execute({ _files: srcFiles }, onLog);
    assert.equal(srcRes.ok, false);
    assert.match(srcRes.stderr, /MR-12/);

    const badBundleFiles = [
      { path: 'index.html', language: 'html', content: '<html></html>' },
      { path: '_framework/blazor.webassembly.js', language: 'javascript', content: '//' },
      { path: '_framework/dotnet.js', language: 'javascript', content: 'export const dotnet = {};' },
      {
        path: '_framework/blazor.boot.json',
        language: 'json',
        content: JSON.stringify({
          entryAssembly: 'App.dll',
          resources: { assembly: { 'App.dll': 'sha256-123' }, wasmNative: { 'dotnet.native.wasm': 'none' } },
        }),
      },
    ];
    const badRes = await adapter.execute({ _files: badBundleFiles }, onLog);
    assert.equal(badRes.ok, false);
    assert.match(badRes.stderr, /Invalid SRI/i);
    adapter.cancel(onLog);
    adapter.dispose();
  });

  await test('T11: All 7 worker adapters satisfy NativeRuntimeAdapter contract', () => {
    const instances = [
      new adaptersMod.wasmer.WasmerWorkerAdapter(),
      new adaptersMod.micropython.MicroPythonWorkerAdapter(),
      new adaptersMod.quickjs.QuickJsWorkerAdapter(),
      new adaptersMod.wasmoon.WasmoonWorkerAdapter(),
      new adaptersMod.fengari.FengariWorkerAdapter(),
      new adaptersMod.webr.WebRWorkerAdapter(),
      new adaptersMod.swipl.SwiPrologWorkerAdapter(),
    ];
    for (const inst of instances) {
      assert.equal(typeof inst.init, 'function');
      assert.equal(typeof inst.syncFiles, 'function');
      assert.equal(typeof inst.execute, 'function');
      assert.equal(typeof inst.cancel, 'function');
      assert.equal(typeof inst.reset, 'function');
      assert.equal(typeof inst.dispose, 'function');
      assert.ok(inst.capabilities.maxExecutionMs > 0);
      assert.ok(inst.capabilities.maxOutputBytes > 0);
      inst.dispose();
    }
  });

  console.log(`\nMR-10 unit tests passed: ${passed}/${passed}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

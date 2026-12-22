/**
 * FX-02 Targeted Unit Tests:
 * Real .NET WASM SRI Verification, Manifest Validation, Security, Trust,
 * Metadata Reconciliation (PHP-WASM, jq-wasm, Ruby WASM), and Lifecycle.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fx02-tests-'));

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
        name: 'stub-wc',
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

function sri(alg, bytes) {
  return `${alg}-${crypto.createHash(alg).update(bytes).digest('base64')}`;
}

const VALID_WASM_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const VALID_DOTNET_JS = new TextEncoder().encode('export const dotnet = {};');
const VALID_APP_DLL = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x01, 0x02, 0x03, 0x04]);

function makeBundleFiles({
  alg = 'sha256',
  wasmBytes = VALID_WASM_HEADER,
  dllBytes = VALID_APP_DLL,
  jsBytes = VALID_DOTNET_JS,
  overrideManifest,
  extraFiles = [],
  blazor = false,
} = {}) {
  const manifestName = blazor ? '_framework/blazor.boot.json' : '_framework/dotnet.boot.json';
  const manifestObj = overrideManifest ?? {
    mainAssemblyName: 'App.dll',
    resources: {
      assembly: {
        'App.dll': alg ? sri(alg, dllBytes) : '',
      },
      wasmNative: {
        'dotnet.native.wasm': alg ? sri(alg, wasmBytes) : '',
      },
    },
  };
  return [
    { path: '_framework/dotnet.js', language: 'javascript', encoding: 'base64', content: Buffer.from(jsBytes).toString('base64') },
    { path: '_framework/dotnet.native.wasm', language: 'javascript', encoding: 'base64', content: Buffer.from(wasmBytes).toString('base64') },
    { path: '_framework/App.dll', language: 'javascript', encoding: 'base64', content: Buffer.from(dllBytes).toString('base64') },
    { path: manifestName, language: 'json', content: typeof manifestObj === 'string' ? manifestObj : JSON.stringify(manifestObj) },
    ...extraFiles,
  ];
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const bundleMod = await bundleAndImport('src/services/nativeRuntime/dotnetBundle.ts', 'bundle.mjs');
  const adapterMod = await bundleAndImport('src/services/nativeRuntime/adapters/dotnetWorkerAdapter.ts', 'adapter.mjs');
  const rtMod = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');
  const cmMod = await bundleAndImport('src/services/runtime/compatibilityMatrix.ts', 'cm.mjs');
  const mgrMod = await bundleAndImport('src/services/nativeRuntime/nativeRuntimeManager.ts', 'mgr.mjs');
  const phpMod = await bundleAndImport('src/services/nativeRuntime/adapters/phpWorkerAdapter.ts', 'php.mjs');
  const jqMod = await bundleAndImport('src/services/nativeRuntime/adapters/jqWorkerAdapter.ts', 'jq.mjs');
  const rubyMod = await bundleAndImport('src/services/nativeRuntime/adapters/rubyWorkerAdapter.ts', 'ruby.mjs');

  await test('F01: Real SHA-256, SHA-384, and SHA-512 SRI byte verification succeeds on intact bytes', async () => {
    for (const alg of ['sha256', 'sha384', 'sha512']) {
      const files = makeBundleFiles({ alg });
      const res = await bundleMod.verifyDotNetBundle(files);
      assert.equal(res.ok, true, `${alg} valid bundle must pass`);
      assert.equal(res.sriStatus, 'verified');
      assert.equal(res.verifiedAssets.length, 2);
      assert.equal(res.corruptedAssets.length, 0);
      assert.equal(res.unverifiedAssets.length, 0);
      assert.equal(res.verifiedAssets[0].algorithm, alg);
    }
  });

  await test('F02: Corrupted single byte fails SHA-256, SHA-384, and SHA-512 verification', async () => {
    for (const alg of ['sha256', 'sha384', 'sha512']) {
      const original = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
      const tampered = original.slice();
      tampered[7] = 0x01;
      const digest = sri(alg, original);
      const check = await bundleMod.verifySriDigest(tampered, digest);
      assert.equal(check.ok, false, `${alg} must reject tampered bytes`);
      assert.match(check.reason, /mismatch/i);

      const files = makeBundleFiles({
        alg,
        wasmBytes: tampered,
        overrideManifest: {
          mainAssemblyName: 'App.dll',
          resources: {
            assembly: { 'App.dll': sri(alg, VALID_APP_DLL) },
            wasmNative: { 'dotnet.native.wasm': digest },
          },
        },
      });
      const bundleRes = await bundleMod.verifyDotNetBundle(files);
      assert.equal(bundleRes.ok, false);
      assert.equal(bundleRes.sriStatus, 'failed');
      assert.equal(bundleRes.corruptedAssets.length, 1);
    }
  });

  await test('F03: Malformed SRI tokens and non-SHA algorithms are rejected', async () => {
    for (const bad of ['sha256-123', 'md5-abc=', 'sha256-not!base64', 'sha1-AAAA', 'sha384-AAAA']) {
      assert.equal(bundleMod.parseSriToken(bad), null, `Should reject malformed SRI: ${bad}`);
    }
    const files = makeBundleFiles({
      overrideManifest: {
        mainAssemblyName: 'App.dll',
        resources: {
          assembly: { 'App.dll': 'sha256-123' },
          wasmNative: { 'dotnet.native.wasm': sri('sha256', VALID_WASM_HEADER) },
        },
      },
    });
    const res = await bundleMod.verifyDotNetBundle(files);
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /Invalid SRI/i);
  });

  await test('F04: Absent SRI never claims verified; requireAllSri rejects it', async () => {
    const files = makeBundleFiles({ alg: null });
    const relaxed = await bundleMod.verifyDotNetBundle(files, { requireAllSri: false });
    assert.equal(relaxed.ok, true);
    assert.equal(relaxed.sriStatus, 'partial-unverified');
    assert.equal(relaxed.verifiedAssets.length, 0);
    assert.equal(relaxed.unverifiedAssets.length, 2);

    const strict = await bundleMod.verifyDotNetBundle(files, { requireAllSri: true });
    assert.equal(strict.ok, false);
    assert.equal(strict.sriStatus, 'failed');
  });

  await test('F05: Invalid manifests (broken JSON, array root, missing resources/entry) are rejected', async () => {
    for (const badManifest of ['{not json', '[]', '"str"', '{}', JSON.stringify({ mainAssemblyName: 'App.dll' }), JSON.stringify({ resources: {} })]) {
      const res = await bundleMod.verifyDotNetBundle(makeBundleFiles({ overrideManifest: badManifest }));
      assert.equal(res.ok, false, `Should reject manifest: ${badManifest}`);
    }
  });

  await test('F06: Unsafe asset paths are rejected in manifest and workspace', async () => {
    const badPaths = [
      '../evil.dll',
      '_framework/../../secret.dll',
      '/etc/passwd',
      'C:\\windows\\system32\\a.dll',
      'https://evil.example/App.dll',
      'data:application/wasm;base64,AA==',
      'App.dll?cachebust=1',
      'App.dll#frag',
      'a\\b.dll',
    ];
    for (const p of badPaths) {
      assert.equal(bundleMod.isSafeDotNetAssetPath(p), false, `Must reject unsafe path: ${p}`);
    }
    const res = await bundleMod.verifyDotNetBundle(
      makeBundleFiles({
        overrideManifest: {
          mainAssemblyName: 'App.dll',
          resources: {
            assembly: { '../evil.dll': sri('sha256', VALID_APP_DLL) },
          },
        },
      }),
    );
    assert.equal(res.ok, false);
    assert.ok(res.unsafePaths.length >= 1);

    const wsRes = await bundleMod.verifyDotNetBundle(
      makeBundleFiles({
        extraFiles: [{ path: '../escape.dll', language: 'javascript', content: 'x' }],
      }),
    );
    assert.equal(wsRes.ok, false);
    assert.ok(wsRes.unsafePaths.includes('../escape.dll'));
  });

  await test('F07: Corrupted WASM magic header and missing declared assets are rejected', async () => {
    const badWasm = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x00, 0x00, 0x00]);
    const res = await bundleMod.verifyDotNetBundle(makeBundleFiles({ wasmBytes: badWasm }));
    assert.equal(res.ok, false);
    assert.match(res.errors.join('\n'), /magic header/i);

    const missing = await bundleMod.verifyDotNetBundle(
      makeBundleFiles({
        overrideManifest: {
          mainAssemblyName: 'App.dll',
          resources: {
            assembly: {
              'App.dll': sri('sha256', VALID_APP_DLL),
              'Missing.dll': sri('sha256', VALID_APP_DLL),
            },
            wasmNative: { 'dotnet.native.wasm': sri('sha256', VALID_WASM_HEADER) },
          },
        },
      }),
    );
    assert.equal(missing.ok, false);
    assert.equal(missing.missingAssets.length, 1);
  });

  await test('F08: WebCrypto unavailable fails closed (never skips SRI)', async () => {
    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      const check = await bundleMod.verifySriDigest(VALID_WASM_HEADER, sri('sha256', VALID_WASM_HEADER));
      assert.equal(check.ok, false);
      assert.match(check.reason, /WebCrypto/i);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: origCrypto, configurable: true });
    }
  });

  await test('F09: DotNetWasmAdapter rejects corrupted SRI, source-only MR-12, and supports cancel/reset/dispose', async () => {
    const adapter = new adapterMod.DotNetWasmAdapter();
    const logs = [];
    const onLog = (e) => logs.push(e);

    // Source-only
    const srcFiles = [{ path: 'Program.cs', language: 'javascript', content: 'Console.WriteLine("hi");' }];
    await adapter.init(srcFiles, onLog);
    const srcRes = await adapter.execute({ _files: srcFiles }, onLog);
    assert.equal(srcRes.ok, false);
    assert.equal(srcRes.metadata.realManagedExecution, false);
    assert.match(srcRes.stderr, /MR-12/);

    // Fake SRI hash must be rejected (no placeholder success!)
    const fakeFiles = makeBundleFiles({
      overrideManifest: {
        mainAssemblyName: 'App.dll',
        resources: {
          assembly: { 'App.dll': 'sha256-123' },
          wasmNative: { 'dotnet.native.wasm': sri('sha256', VALID_WASM_HEADER) },
        },
      },
    });
    const fakeRes = await adapter.execute({ _files: fakeFiles }, onLog);
    assert.equal(fakeRes.ok, false);
    assert.equal(fakeRes.metadata.realManagedExecution, false);

    // Cancel & reset & dispose
    adapter.cancel(onLog);
    const cancelledRes = await adapter.execute({ _files: srcFiles }, onLog);
    assert.equal(cancelledRes.ok, false);
    await adapter.reset(srcFiles, onLog);
    const afterReset = await adapter.execute({ _files: srcFiles }, onLog);
    assert.equal(afterReset.ok, false);
    assert.match(afterReset.stderr, /MR-12/);
    adapter.dispose();
  });

  await test('F10: Lazy registry, trust gate, and unresolved license gates preserved', async () => {
    const desc = rtMod.defaultRuntimeRegistry.get('dotnet-wasm');
    assert.ok(desc);
    assert.equal(rtMod.defaultRuntimeRegistry.hasAdapter('dotnet-wasm'), true);

    // Untrusted repo blocked
    const auth = rtMod.defaultRuntimeRegistry.authorizeRuntimeExecution('dotnet-wasm', {
      projectId: 'fx02-untrusted-proj',
      intent: 'native-run',
      trustLevel: 'untrusted',
      files: [{ path: 'App.csproj', language: 'html', content: '<Project/>' }],
    });
    assert.equal(auth.allowed, false);

    // Preserved license gates
    for (const id of ['webcontainer', 'php-wasm', 'wordpress-playground', 'webr']) {
      const gate = rtMod.defaultRuntimeRegistry.checkLicenseGate(id);
      assert.equal(gate.requiresReview, true, `${id} must preserve license review gate`);
      assert.equal(gate.commercialUseStatus, 'review-required');
    }

    // NativeRuntimeManager blocks untrusted project
    await mgrMod.nativeRuntimeManager.activateProject({
      projectId: 'fx02-untrusted-mgr',
      runtimeId: 'dotnet',
      files: [{ path: 'App.csproj', language: 'html', content: '<Project/>' }],
      trustLevel: 'untrusted',
      autoRun: true,
    });
    const snap = mgrMod.nativeRuntimeManager.getSnapshot();
    assert.equal(snap.status, 'idle');
    assert.match(snap.stageLabel, /trust/i);
    mgrMod.nativeRuntimeManager.dispose();
  });

  await test('F11: PHP-WASM, jq-wasm, and Ruby WASM metadata reconciled across catalog, matrix, adapters, and THIRD_PARTY_NOTICES.md', () => {
    const matrix = cmMod.getCompatibilityMatrix();
    const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');

    // PHP-WASM
    const phpDesc = rtMod.defaultRuntimeRegistry.get('php-wasm');
    assert.equal(phpDesc.version, '3.1.68');
    assert.equal(phpDesc.license.spdx, 'GPL-2.0-or-later AND PHP-3.01');
    assert.equal(phpDesc.license.commercialUseStatus, 'review-required');
    assert.equal(phpMod.PHP_CAPABILITIES.license, 'GPL-2.0-or-later AND PHP-3.01');
    const phpLang = matrix.languages.find((l) => l.languageId === 'php');
    assert.equal(phpLang.toolchainVersion, '3.1.68 (PHP 8.3.37)');
    assert.equal(phpLang.license, 'GPL-2.0-or-later AND PHP-3.01');
    assert.match(notices, /@php-wasm\/universal.*@php-wasm\/web-8-3.*3\.1\.68 \(PHP 8\.3\.37\).*GPL-2\.0-or-later AND PHP-3\.01.*review-required/);

    // jq-wasm
    const jqDesc = rtMod.defaultRuntimeRegistry.get('jq-wasm');
    assert.equal(jqDesc.version, '3.0.0-jq-1.8.2');
    assert.equal(jqDesc.license.spdx, 'MIT');
    assert.match(jqDesc.license.upstreamSource, /owenthereal\/jq-wasm/);
    assert.match(jqMod.JQ_CAPABILITIES.runtimeName, /3\.0\.0-jq-1\.8\.2/);
    const jqFw = matrix.additionalFrameworks.find((f) => f.id === 'wasm-jq-filter');
    assert.equal(jqFw.versionPin, '3.0.0-jq-1.8.2 (jq 1.8.2)');
    assert.match(notices, /jq-wasm.*3\.0\.0-jq-1\.8\.2 \(jq 1\.8\.2\).*MIT.*approved/);
    assert.ok(!/\| `jq-web` \|/.test(notices), 'Stale jq-web entry must be removed from THIRD_PARTY_NOTICES.md');

    // Ruby WASM
    const rubyDesc = rtMod.defaultRuntimeRegistry.get('ruby-wasm');
    assert.equal(rubyDesc.version, '2.10.1');
    assert.equal(rubyDesc.license.spdx, 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)');
    assert.equal(rubyMod.RUBY_CAPABILITIES.license, 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)');
    const rubyLang = matrix.languages.find((l) => l.languageId === 'ruby');
    assert.equal(rubyLang.toolchainVersion, '2.10.1 (Ruby 3.4)');
    assert.equal(rubyLang.license, 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)');
    assert.match(notices, /@ruby\/3\.4-wasm-wasi.*2\.10\.1 \(Ruby 3\.4; shim 0\.4\.2\).*MIT AND \(BSD-2-Clause OR Ruby\) AND \(MIT OR Apache-2\.0\)/);
  });

  await test('F12: Truthful separation of editor support, precompiled execution, and source compilation', () => {
    const matrix = cmMod.getCompatibilityMatrix();
    const cs = matrix.languages.find((l) => l.languageId === 'csharp');
    const fsLang = matrix.languages.find((l) => l.languageId === 'fsharp');
    const vb = matrix.languages.find((l) => l.languageId === 'vbnet');
    assert.equal(cs.editorSupport, 'supported');
    assert.equal(cs.sourceCompilation, 'unsupported');
    assert.equal(cs.artifactExecution, 'precompiled-only');
    assert.equal(fsLang.sourceCompilation, 'unsupported');
    assert.equal(vb.sourceCompilation, 'unsupported');
  });

  console.log(`\nFX-02 unit tests passed: ${passed}/${passed}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

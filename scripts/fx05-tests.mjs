/**
 * FX-05 Targeted Unit Tests (sequential, 8 GB RAM safe):
 *  1. Inventory preservation: exact 17 runtimes, 50 frameworks/libraries, 23 languages.
 *  2. Gatsby browser-compatible alternatives & JS/TS debugger matrix alignment.
 *  3. UnifiedPackageManager: npm/pnpm/yarn manifest-only (zero fake installs),
 *     installed/cached/unsupported/failed status distinction, cancellation, trust gate.
 *  4. chunkRecovery: cache eviction strictly scoped to GB Coder shell caches.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fx05-tests-'));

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

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

try {
  const matrixMod = await bundleAndImport('src/services/runtime/compatibilityMatrix.ts', 'matrix.mjs');
  const pkgMod = await bundleAndImport('src/services/orchestration/packageManager.ts', 'pkg.mjs');
  const trustMod = await bundleAndImport('src/services/webcontainer/runtimeTrust.ts', 'trust.mjs');
  const recoveryMod = await bundleAndImport('src/utils/chunkRecovery.ts', 'recovery.mjs');

  await test('Compatibility Matrix: preserves exact 17 runtimes, 50 frameworks, 23 languages', () => {
    const snap = matrixMod.getCompatibilityMatrix();
    assert.equal(snap.runtimes.length, 17, `Expected 17 runtimes, got ${snap.runtimes.length}`);
    assert.equal(snap.frameworks.length, 50, `Expected 50 frameworks, got ${snap.frameworks.length}`);
    assert.equal(snap.languages.length, 23, `Expected 23 languages, got ${snap.languages.length}`);

    const gatsby = snap.frameworks.find((f) => f.id === 'gatsby');
    assert.ok(gatsby);
    assert.equal(gatsby.status, 'limited');
    assert.ok(gatsby.limitations.some((l) => /Astro 5/i.test(l) && /SvelteKit/i.test(l)));

    const jsLang = snap.languages.find((l) => l.languageId === 'javascript');
    const tsLang = snap.languages.find((l) => l.languageId === 'typescript');
    assert.equal(jsLang.debuggingSupport, 'browser-local-opaque-sandbox');
    assert.equal(tsLang.debuggingSupport, 'browser-local-opaque-sandbox');

    const pytest = snap.frameworks.find((f) => f.id === 'py-pytest');
    assert.equal(pytest.status, 'supported');
  });

  await test('UnifiedPackageManager: distinguishes installed, manifest-only, cached, unsupported, failed + cancel/trust', async () => {
    const mgr = new pkgMod.UnifiedPackageManager();

    // No fake install for npm/pnpm/yarn without a real runtime installer
    for (const pm of ['npm', 'pnpm', 'yarn']) {
      const res = await mgr.install(pm, 'lodash', { version: '^4.17.21' });
      assert.equal(res.ok, true);
      assert.equal(res.status, 'manifest-only');
    }

    // Real installer marks installed, second call marks cached
    const pyFirst = await mgr.install('pyodide', 'numpy', {
      installer: async () => '2.1.3',
    });
    assert.equal(pyFirst.ok, true);
    assert.equal(pyFirst.status, 'installed');
    assert.equal(pyFirst.version, '2.1.3');

    const pyCached = await mgr.install('pyodide', 'numpy');
    assert.equal(pyCached.ok, true);
    assert.equal(pyCached.status, 'cached');
    assert.equal(pyCached.cached, true);

    // Unsupported CSP/native ecosystems
    const composer = await mgr.install('composer', 'slim/slim');
    assert.equal(composer.ok, false);
    assert.equal(composer.status, 'unsupported');
    const nokogiri = await mgr.install('rubygems', 'nokogiri');
    assert.equal(nokogiri.ok, false);
    assert.equal(nokogiri.status, 'unsupported');
    const lua = await mgr.install('lua', 'luarocks');
    assert.equal(lua.ok, false);
    assert.equal(lua.status, 'unsupported');
    const wasmer = await mgr.install('wasmer', 'wasmer/bash');
    assert.equal(wasmer.ok, false);
    assert.equal(wasmer.status, 'unsupported');

    // Minitest bundled in Ruby 3.4 WASM stdlib
    const minitest = await mgr.install('rubygems', 'minitest');
    assert.equal(minitest.ok, true);
    assert.equal(minitest.status, 'installed');

    // Failed installer returns failed status
    const failRes = await mgr.install('webr', 'dplyr', {
      installer: async () => {
        throw new Error('CDN timeout');
      },
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.status, 'failed');

    // Cancellation via AbortSignal
    const ac = new AbortController();
    ac.abort();
    const cancelRes = await mgr.install('webr', 'tidyr', { signal: ac.signal });
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.status, 'failed');

    // Trust gate blocks untrusted workspace (shared localStorage mirrors browser)
    const mem = new Map();
    globalThis.window = {
      localStorage: {
        getItem: (k) => mem.get(k) ?? null,
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      },
    };
    trustMod.runtimeTrustRegistry.setTrust('untrusted-fx05', 'untrusted');
    const trustMod2 = await bundleAndImport('src/services/orchestration/packageManager.ts', 'pkg-trust.mjs');
    const trustBlocked = await trustMod2.defaultUnifiedPackageManager.install('pyodide', 'scipy', {
      projectId: 'untrusted-fx05',
    });
    assert.equal(trustBlocked.ok, false);
    assert.equal(trustBlocked.status, 'failed');
    delete globalThis.window;
  });

  await test('chunkRecovery: scopes eviction to GB Coder shell caches only', () => {
    assert.equal(recoveryMod.isGBCoderCacheName('workbox-precache-v2-http://127.0.0.1/app/'), true);
    assert.equal(recoveryMod.isGBCoderCacheName('gbcoder-app-chunks-cache'), true);
    assert.equal(recoveryMod.isGBCoderCacheName('gbcoder-cdn-jsdelivr-cache'), true);
    assert.equal(recoveryMod.isGBCoderCacheName('other-app-cache'), false);

    assert.equal(recoveryMod.isGBCoderStaleShellCache('workbox-precache-v2-http://127.0.0.1/app/'), true);
    assert.equal(recoveryMod.isGBCoderStaleShellCache('gbcoder-app-chunks-cache'), true);
    assert.equal(recoveryMod.isGBCoderStaleShellCache('gbcoder-cdn-jsdelivr-cache'), false);
    assert.equal(recoveryMod.isGBCoderStaleShellCache('gbcoder-google-fonts-cache'), false);
    assert.equal(recoveryMod.isGBCoderStaleShellCache('gbcoder-images-cache'), false);
    assert.equal(recoveryMod.isGBCoderStaleShellCache('other-app-cache'), false);
  });

  console.log(`\nFX-05 Unit Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

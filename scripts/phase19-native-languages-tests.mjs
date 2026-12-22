/**
 * Phase 19 Unit & Remote Integrity Tests — Native Language Templates & Runtime Adapters
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import esbuild from 'esbuild';
import JSZip from 'jszip';

const ROOT = process.cwd();
const TEST_BUILD_DIR = join(tmpdir(), `gb-phase19-test-${process.pid}`);
mkdirSync(TEST_BUILD_DIR, { recursive: true });

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

const bundleOut = join(TEST_BUILD_DIR, 'phase19-bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './src/services/templates/unifiedTemplateRegistry.ts';
      export * from './src/services/templates/pinnedRemoteManifest.ts';
      export * from './src/services/import/projectDetection.ts';
      export * from './src/services/webcontainer/projectCommandDetection.ts';
      export * from './src/services/nativeRuntime/security.ts';
      export * from './src/services/nativeRuntime/nativeRuntimeManager.ts';
      export * from './src/services/nativeRuntime/adapters/pyodideWorkerAdapter.ts';
      export * from './src/services/nativeRuntime/adapters/phpWorkerAdapter.ts';
      export * from './src/services/nativeRuntime/adapters/jqWorkerAdapter.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundleOut,
  logLevel: 'silent',
});

const mod = await import(`file:///${bundleOut.replace(/\\/g, '/')}`);

const NATIVE_IDS = [
  'python-starter',
  'python-multi-file',
  'php-starter',
  'php-multi-file',
  'wordpress-playground',
  'jq-wasm-starter',
];

test('Phase 19 — Native Language Templates & Browser Runtime Adapters', async (t) => {
  t.after(() => {
    if (existsSync(TEST_BUILD_DIR)) {
      rmSync(TEST_BUILD_DIR, { recursive: true, force: true });
    }
  });

  await t.test('01: reconciles counts (150 active = 8 bundled + 78 remote + 64 websites; 0 planned) and preserves aliases', () => {
    const stats = mod.unifiedTemplateRegistry.getStats();
    assert.equal(stats.totalAll, stats.totalActive + stats.planned);
    assert.ok(stats.totalActive >= 150, `Expected >= 150 active templates, got ${stats.totalActive}`);
    assert.equal(stats.totalActive, stats.starters + stats.websites);
    assert.equal(stats.starters, stats.bundledStarters + stats.remoteStarters);
    assert.equal(stats.planned, 0);
    assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
    const bundledActual = mod.unifiedTemplateRegistry
      .listTemplates({ kind: 'starter', includePlanned: false })
      .filter((t) => t.source !== 'remote').length;
    assert.equal(stats.bundledStarters, bundledActual);
    assert.equal(stats.remoteStarters, 78);
    assert.equal(stats.websites, 64);
    assert.equal(mod.PINNED_REMOTE_TEMPLATES.length, 78);

    // Prior entries & aliases preserved
    assert.equal(mod.getUnifiedTemplate('starter').id, 'starter');
    assert.equal(mod.getUnifiedTemplate('nativescript-ts').id, 'nativescript-ts');
    assert.equal(mod.getUnifiedTemplate('remotion').id, 'remotion-react-ts');
    assert.equal(mod.getUnifiedTemplate('python-wasm').id, 'python-starter');
    assert.equal(mod.getUnifiedTemplate('wp-playground').id, 'wordpress-playground');
  });

  await t.test('02: enables Native Languages category, framework detection, capabilities, and worker security guards', () => {
    const cats = mod.getUnifiedCategoriesWithCounts({ kind: 'starter' });
    const nativeCat = cats.find((c) => c.category === 'Native Languages');
    assert.ok(nativeCat, 'Native Languages category must be enabled');
    assert.ok(nativeCat.count >= 6, `Expected >= 6 native language templates, got ${nativeCat.count}`);
    const nativeActual = mod.unifiedTemplateRegistry
      .listTemplates({ includePlanned: false, includeLegacy: true })
      .filter((t) => Array.isArray(t.categories) && t.categories.includes('Native Languages')).length;
    assert.equal(nativeCat.count, nativeActual);

    for (const id of NATIVE_IDS) {
      const tpl = mod.getUnifiedTemplate(id);
      assert.ok(tpl, `Missing ${id}`);
      assert.equal(tpl.runtimeType, 'wasm-sandbox');
      assert.equal(tpl.recommendedEditor, 'vscode');
      assert.equal(tpl.startupConfig.requiresInstall, false);
      assert.equal(
        tpl.verificationStatus,
        id === 'wordpress-playground' ? 'experimental' : 'verified',
      );
    }

    // Detection distinguishes browser-runnable WASM vs unsupported server/native projects
    const pyDet = mod.detectFramework([{ path: 'main.py', content: 'print(1)' }]);
    assert.equal(pyDet.primaryFramework, 'python');
    assert.equal(pyDet.runtimeSupport, 'verified');

    const pyDjangoDet = mod.detectFramework([
      { path: 'main.py', content: 'from django.conf import settings' },
      { path: 'requirements.txt', content: 'django==5.0\npsycopg2-binary\n' },
    ]);
    assert.equal(pyDjangoDet.primaryFramework, 'python');
    assert.equal(pyDjangoDet.runtimeSupport, 'unsupported');

    const wpDet = mod.detectFramework([
      { path: 'wp-content/plugins/my-plugin/my-plugin.php', content: '<?php' },
      { path: 'blueprint.json', content: '{}' },
    ]);
    assert.equal(wpDet.primaryFramework, 'wordpress');
    assert.equal(wpDet.runtimeSupport, 'experimental');

    const jqDet = mod.detectFramework([
      { path: 'filter.jq', content: '.items[]' },
      { path: 'input.json', content: '{"items":[1,2]}' },
    ]);
    assert.equal(jqDet.primaryFramework, 'jq');
    assert.equal(jqDet.runtimeSupport, 'verified');

    // Sanitizer and worker security preamble checks
    const safe = mod.sanitizeWorkspaceFiles([
      { path: '../etc/passwd', content: 'bad', language: 'html' },
      { path: '.git/config', content: 'bad', language: 'html' },
      { path: 'main.py', content: 'print("ok")', language: 'javascript' },
    ]);
    assert.deepEqual(safe.map((f) => f.path), ['main.py']);

    const preamble = mod.buildWorkerSecurityPreamble(['https://cdn.jsdelivr.net/pyodide/']);
    assert.ok(preamble.includes("credentials: 'omit'"));
    assert.ok(preamble.includes("'XMLHttpRequest'"));
    assert.ok(preamble.includes("'WebSocket'"));
    assert.ok(preamble.includes("'BroadcastChannel'"));
    assert.ok(preamble.includes("'caches'"));
    assert.ok(preamble.includes("'indexedDB'"));
    assert.ok(preamble.includes('configurable: false'));
  });

  await t.test('03: downloads all 6 Native Languages ZIPs from raw.githubusercontent.com, verifies SHA-256 and WebContainer bypass', async () => {
    for (const id of NATIVE_IDS) {
      const entry = mod.getPinnedOfficialManifestEntry(id);
      assert.ok(entry?.remoteMetadata, `Pinned entry missing for ${id}`);

      const url = `https://raw.githubusercontent.com/${mod.PINNED_TEMPLATE_REPO}/${mod.PINNED_TEMPLATE_COMMIT_SHA}/dist/${entry.remoteMetadata.archivePath}`;
      const res = await fetch(url);
      assert.equal(res.status, 200, `Failed to fetch ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());

      const actualSha = createHash('sha256').update(buf).digest('hex');
      assert.equal(actualSha, entry.remoteMetadata.sha256, `SHA mismatch for ${id}`);
      assert.equal(buf.length, entry.remoteMetadata.archiveSize, `Size mismatch for ${id}`);

      const zip = await JSZip.loadAsync(buf);
      const fileNames = Object.keys(zip.files).filter((k) => !zip.files[k].dir);
      assert.equal(fileNames.length, entry.remoteMetadata.fileCount, `File count mismatch for ${id}`);
      assert.ok(fileNames.includes('LICENSE'), `${id} missing LICENSE`);
      assert.ok(fileNames.includes('README.md'), `${id} missing README.md`);

      const extracted = await Promise.all(
        fileNames.map(async (p) => ({
          path: p,
          content: await zip.files[p].async('string'),
        })),
      );
      const fw = mod.detectFramework(extracted);
      assert.ok(['python', 'php', 'wordpress', 'jq'].includes(fw.primaryFramework), `Bad detection for ${id}: ${fw.primaryFramework}`);
      const cmds = mod.detectProjectCommands(extracted);
      assert.equal(cmds.executionKind, 'unsupported', `${id} must never trigger WebContainer npm/static execution`);
    }
  });

  await t.test('04: verifies jsDelivr CDN mirror serves identical SHA-256 ZIPs for native templates', async () => {
    for (const id of ['python-starter', 'wordpress-playground']) {
      const entry = mod.getPinnedOfficialManifestEntry(id);
      const cdnUrl = `https://cdn.jsdelivr.net/gh/${mod.PINNED_TEMPLATE_REPO}@${mod.PINNED_TEMPLATE_COMMIT_SHA}/dist/${entry.remoteMetadata.archivePath}`;
      const res = await fetch(cdnUrl);
      assert.equal(res.status, 200, `jsDelivr failed for ${cdnUrl}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const sha = createHash('sha256').update(buf).digest('hex');
      assert.equal(sha, entry.remoteMetadata.sha256);
    }
  });
});

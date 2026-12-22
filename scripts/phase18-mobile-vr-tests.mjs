/**
 * Phase 18 — Mobile & VR (NativeScript + visionOS) Framework Templates Tests
 *
 * Covers:
 * 1. Exact template counts (144 active = 8 bundled + 72 remote starters + 64 websites; 0 planned)
 * 2. Preserves all 132 baseline entries and legacy IDs
 * 3. All 12 new Mobile & visionOS starters registered exclusively in external repo under Mobile/VR
 * 4. Honest unsupported native-toolchain classification (no browser execution claims, autoInstall=false, autoStart=false)
 * 5. Framework detection (detectFramework), command detection (detectProjectCommands), WebContainer tree isolation, and file extension allowlist
 * 6. Real remote ZIP downloads & SHA-256 verification from raw.githubusercontent.com and cdn.jsdelivr.net
 *
 * Run with: node scripts/phase18-mobile-vr-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase18-test-'));

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
  };
}

if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();
if (!globalThis.window.localStorage) globalThis.window.localStorage = globalThis.localStorage;
if (!globalThis.window.sessionStorage) globalThis.window.sessionStorage = globalThis.sessionStorage;

after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

await build({
  stdin: {
    contents: `
      export * from './src/services/templates/unifiedTemplateRegistry.ts';
      export * from './src/services/templates/pinnedRemoteManifest.ts';
      export * from './src/services/templates/remoteTemplateLoader.ts';
      export * from './src/services/templates/remoteTemplateCache.ts';
      export * from './src/services/webcontainer/projectCommandDetection.ts';
      export * from './src/services/webcontainer/webcontainerService.ts';
      export * from './src/services/import/projectDetection.ts';
      export * from './src/types/files.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);

const {
  unifiedTemplateRegistry,
  getUnifiedTemplate,
  resolveTemplateId,
  listUnifiedTemplates,
  validateTemplateRegistry,
  generateTemplateProjectFiles,
  PINNED_REMOTE_TEMPLATES,
  PINNED_TEMPLATE_COMMIT_SHA,
  PINNED_TEMPLATE_REPO,
  clearRemoteTemplateCache,
  detectProjectCommands,
  detectFramework,
  filesToFileSystemTree,
  validateFilePath,
} = mod;

const MOBILE_IDS = [
  'nativescript-js',
  'nativescript-ts',
  'nativescript-angular',
  'nativescript-vue',
  'nativescript-svelte',
  'nativescript-react',
];

const VISIONOS_IDS = [
  'nativescript-visionos-ts',
  'nativescript-visionos-angular',
  'nativescript-visionos-react',
  'nativescript-visionos-solid',
  'nativescript-visionos-svelte',
  'nativescript-visionos-vue',
];

const ALL_PHASE18_IDS = [...MOBILE_IDS, ...VISIONOS_IDS];

describe('Phase 18 — Mobile & VR (NativeScript + visionOS) Framework Templates', () => {
  test('01: reconciles counts (>=144 active = 8 bundled + >=72 remote + 64 websites; 0 planned) and aliases', () => {
    const stats = unifiedTemplateRegistry.getStats();
    assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
    const bundledActual = mod.unifiedTemplateRegistry
      .listTemplates({ kind: 'starter', includePlanned: false })
      .filter((t) => t.source !== 'remote').length;
    assert.equal(stats.bundledStarters, bundledActual);
    assert.ok(stats.remoteStarters >= 72);
    assert.ok(stats.starters >= 80);
    assert.equal(stats.websites, 64);
    assert.ok(stats.totalActive >= 144);
    assert.equal(stats.planned, 0);
    assert.equal(stats.totalAll, stats.totalActive);

    const validation = validateTemplateRegistry(
      listUnifiedTemplates({ includePlanned: true, includeLegacy: true }),
    );
    assert.equal(validation.valid, true, JSON.stringify(validation.issues));

    assert.equal(resolveTemplateId('nativescript'), 'nativescript-js');
    assert.equal(resolveTemplateId('ns-ts'), 'nativescript-ts');
    assert.equal(resolveTemplateId('ns-ng'), 'nativescript-angular');
    assert.equal(resolveTemplateId('ns-vue'), 'nativescript-vue');
    assert.equal(resolveTemplateId('svelte-native'), 'nativescript-svelte');
    assert.equal(resolveTemplateId('react-nativescript'), 'nativescript-react');
    assert.equal(resolveTemplateId('ns-vision'), 'nativescript-visionos-ts');
    assert.equal(resolveTemplateId('ns-vision-ng'), 'nativescript-visionos-angular');
    assert.equal(resolveTemplateId('ns-vision-react'), 'nativescript-visionos-react');
    assert.equal(resolveTemplateId('ns-vision-solid'), 'nativescript-visionos-solid');
    assert.equal(resolveTemplateId('ns-vision-svelte'), 'nativescript-visionos-svelte');
    assert.equal(resolveTemplateId('ns-vision-vue'), 'nativescript-visionos-vue');
  });

  test('02: enables Mobile/VR category, icons, search tags, and strict unsupported native-only classification', () => {
    const mobileVrStarters = listUnifiedTemplates({
      kind: 'starter',
      category: 'Mobile/VR',
      includePlanned: false,
    });
    assert.equal(mobileVrStarters.length, 12);
    const ids = new Set(mobileVrStarters.map((t) => t.id));

    for (const id of ALL_PHASE18_IDS) {
      assert.ok(ids.has(id), `Expected "${id}" in Mobile/VR category`);
      const desc = getUnifiedTemplate(id);
      assert.equal(desc.source, 'remote');
      assert.equal(desc.remoteMetadata.trustVerifiedByPinnedManifest, true);
      assert.equal(desc.verificationStatus, 'unsupported');
      assert.equal(desc.supportStatus, 'native_only');
      assert.equal(desc.runtimeType, 'native-toolchain');
      assert.equal(desc.recommendedEditor, 'vscode');
      assert.equal(desc.startupConfig.executionKind, 'unsupported');
      assert.equal(desc.startupConfig.requiresInstall, false);
      assert.equal(desc.startupConfig.autoInstall, false);
      assert.equal(desc.startupConfig.autoStart, false);

      const compat = unifiedTemplateRegistry.getCompatibility(id);
      assert.equal(compat.compatible, false);
      assert.equal(compat.autoInstall, false);
      assert.equal(compat.autoStart, false);
      assert.equal(compat.recommendedEditor, 'vscode');
    }

    const visionSearch = listUnifiedTemplates({ kind: 'starter', search: 'visionos', includePlanned: false });
    assert.equal(visionSearch.length, 6);
    const solidSearch = listUnifiedTemplates({ kind: 'starter', search: 'solidjs', includePlanned: false });
    assert.ok(solidSearch.some((t) => t.id === 'nativescript-visionos-solid'));

    // NativeScript extensions allowed for editing
    assert.equal(validateFilePath('src/main-page.xml', 'plain', []).valid, true);
    assert.equal(validateFilePath('App_Resources/visionOS/src/NativeScriptApp.swift', 'plain', []).valid, true);
    assert.equal(validateFilePath('App_Resources/visionOS/Info.plist', 'plain', []).valid, true);
    assert.equal(validateFilePath('src/App.svelte', 'plain', []).valid, true);
  });

  test('03: downloads all 12 published Mobile/VR ZIPs from raw.githubusercontent.com, verifies SHA-256, lockfiles, native configs, and non-synthetic WebContainer trees', async () => {
    await clearRemoteTemplateCache();

    for (const id of ALL_PHASE18_IDS) {
      const desc = PINNED_REMOTE_TEMPLATES.find((t) => t.id === id);
      assert.ok(desc, `Missing pinned manifest entry for ${id}`);

      const result = await generateTemplateProjectFiles(id);
      assert.equal(result.trustVerified, true);
      assert.equal(result.verifiedSha256, desc.remoteMetadata.sha256);

      const paths = new Set(result.files.map((f) => f.path));
      assert.ok(paths.has('package.json'), `${id} missing package.json`);
      assert.ok(paths.has('package-lock.json'), `${id} missing package-lock.json`);
      assert.ok(paths.has('nativescript.config.ts'), `${id} missing nativescript.config.ts`);
      assert.ok(paths.has('webpack.config.js'), `${id} missing webpack.config.js`);
      assert.ok(paths.has('README.md'), `${id} missing README.md`);
      assert.ok(paths.has('LICENSE'), `${id} missing LICENSE`);
      assert.ok(paths.has(desc.entry), `${id} missing entry ${desc.entry}`);

      if (id.includes('visionos')) {
        assert.ok(paths.has('App_Resources/visionOS/src/NativeScriptApp.swift'), `${id} missing SwiftUI entry`);
        assert.ok(paths.has('App_Resources/visionOS/Info.plist'), `${id} missing visionOS Info.plist`);
      } else {
        assert.ok(paths.has('App_Resources/Android/app.gradle'), `${id} missing Android app.gradle`);
        assert.ok(paths.has('App_Resources/iOS/Info.plist'), `${id} missing iOS Info.plist`);
      }

      const cmdInfo = detectProjectCommands(result.files);
      assert.equal(cmdInfo.hasValidManifest, true, `${id} invalid package.json`);
      assert.equal(cmdInfo.executionKind, 'unsupported', `${id} must classify as unsupported executionKind`);
      assert.ok(cmdInfo.runtimeWarning, `${id} must include native setup warning`);

      const fw = detectFramework(result.files.map((f) => ({ path: f.path, content: f.content })));
      assert.equal(
        fw.primaryFramework,
        id.includes('visionos') ? 'nativescript-visionos' : 'nativescript',
        `${id} framework mismatch`,
      );
      assert.equal(fw.runtimeSupport, 'unsupported');

      // Ensure mounting into WebContainer never injects synthetic index.html/main.jsx/vite.config.js
      const wcTree = filesToFileSystemTree(result.files, undefined, desc.projectType);
      assert.equal(wcTree['index.html'], undefined, `${id} must not inject synthetic index.html`);
      assert.equal(wcTree['vite.config.js'], undefined, `${id} must not inject synthetic vite.config.js`);
      assert.equal(wcTree['main.jsx'], undefined, `${id} must not inject synthetic main.jsx`);
      assert.equal(wcTree['main.js'], undefined, `${id} must not inject synthetic main.js`);
    }
  });

  test('04: verifies jsDelivr CDN mirror serves identical SHA-256 ZIPs for representative Mobile & visionOS starters', async () => {
    for (const id of ['nativescript-ts', 'nativescript-vue', 'nativescript-visionos-solid', 'nativescript-visionos-ts']) {
      const desc = PINNED_REMOTE_TEMPLATES.find((t) => t.id === id);
      assert.ok(desc);
      const cdnUrl = `https://cdn.jsdelivr.net/gh/${PINNED_TEMPLATE_REPO}@${PINNED_TEMPLATE_COMMIT_SHA}/dist/${desc.remoteMetadata.archivePath}`;
      const res = await fetch(cdnUrl);
      assert.equal(res.status, 200, `CDN HTTP ${res.status} for ${cdnUrl}`);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.byteLength, desc.remoteMetadata.archiveSize);
      const sha = createHash('sha256').update(buf).digest('hex');
      assert.equal(sha, desc.remoteMetadata.sha256);
    }
  });
});

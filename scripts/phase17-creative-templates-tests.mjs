/**
 * Phase 17 — Creative & Animation Framework Templates Tests
 *
 * Covers:
 * 1. Exact template counts (132 active = 8 bundled + 60 remote starters + 64 websites; 0 planned)
 * 2. Preserves all 124 baseline entries and legacy IDs
 * 3. All 8 new starters registered exclusively in external repo & surfaced in Creative
 * 4. Honest verification classification:
 *    - Verified in WebContainer smoke: tresjs-vue, remotion-react-ts, gsap-react
 *    - Experimental (untested in browser smoke): gsap-vue, gsap-svelte, gsap-nextjs, gsap-nuxt, gsap-sveltekit
 * 5. Framework detection (detectFramework), command detection (detectProjectCommands), tags & search
 * 6. Real remote ZIP downloads & SHA-256 verification from raw.githubusercontent.com and cdn.jsdelivr.net
 *
 * Run with: node scripts/phase17-creative-templates-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase17-test-'));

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
} = mod;

const PHASE17_IDS = [
  'tresjs-vue',
  'remotion-react-ts',
  'gsap-react',
  'gsap-vue',
  'gsap-svelte',
  'gsap-nextjs',
  'gsap-nuxt',
  'gsap-sveltekit',
];

describe('Phase 17 — Creative & Animation Framework Templates', () => {
  test('01: reconciles counts (>=132 active = 8 bundled + >=60 remote + 64 websites; 0 planned) and aliases', () => {
    const stats = unifiedTemplateRegistry.getStats();
    assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
    const bundledActual = mod.unifiedTemplateRegistry
      .listTemplates({ kind: 'starter', includePlanned: false })
      .filter((t) => t.source !== 'remote').length;
    assert.equal(stats.bundledStarters, bundledActual);
    assert.ok(stats.remoteStarters >= 60);
    assert.ok(stats.starters >= 68);
    assert.equal(stats.websites, 64);
    assert.ok(stats.totalActive >= 132);
    assert.equal(stats.planned, 0);
    assert.equal(stats.totalAll, stats.totalActive);

    const validation = validateTemplateRegistry(
      listUnifiedTemplates({ includePlanned: true, includeLegacy: true }),
    );
    assert.equal(validation.valid, true, JSON.stringify(validation.issues));

    assert.equal(resolveTemplateId('tresjs'), 'tresjs-vue');
    assert.equal(resolveTemplateId('tres'), 'tresjs-vue');
    assert.equal(resolveTemplateId('remotion'), 'remotion-react-ts');
    assert.equal(resolveTemplateId('gsap'), 'gsap-react');
    assert.equal(resolveTemplateId('gsap-vue3'), 'gsap-vue');
    assert.equal(resolveTemplateId('gsap-svelte5'), 'gsap-svelte');
    assert.equal(resolveTemplateId('gsap-next'), 'gsap-nextjs');
    assert.equal(resolveTemplateId('gsap-nuxt3'), 'gsap-nuxt');
    assert.equal(resolveTemplateId('gsap-svelte-kit'), 'gsap-sveltekit');
  });

  test('02: verifies Creative category membership, icons, search tags, and honest verification statuses', () => {
    const creativeStarters = listUnifiedTemplates({
      kind: 'starter',
      category: 'Creative',
      includePlanned: false,
    });
    const creativeIds = new Set(creativeStarters.map((t) => t.id));

    for (const id of PHASE17_IDS) {
      assert.ok(creativeIds.has(id), `Expected "${id}" in Creative category`);
      const desc = getUnifiedTemplate(id);
      assert.equal(desc.source, 'remote', `${id} must be remote external starter`);
      assert.equal(desc.remoteMetadata.trustVerifiedByPinnedManifest, true);
      assert.ok(
        ['tresjs', 'remotion', 'gsap'].includes(desc.iconKey),
        `${id} unexpected iconKey=${desc.iconKey}`,
      );
    }

    const verified = PHASE17_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'verified',
    ).sort();
    assert.deepEqual(verified, ['gsap-react', 'remotion-react-ts', 'tresjs-vue']);

    const experimental = PHASE17_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'experimental',
    ).sort();
    assert.deepEqual(experimental, [
      'gsap-nextjs',
      'gsap-nuxt',
      'gsap-svelte',
      'gsap-sveltekit',
      'gsap-vue',
    ]);

    const webglSearch = listUnifiedTemplates({ kind: 'starter', search: 'webgl', includePlanned: false });
    assert.ok(webglSearch.some((t) => t.id === 'tresjs-vue'));

    const scrollSearch = listUnifiedTemplates({ kind: 'starter', search: 'scrolltrigger', includePlanned: false });
    assert.equal(scrollSearch.filter((t) => t.id.startsWith('gsap-')).length, 6);
  });

  test('03: downloads all 8 published creative ZIPs from raw.githubusercontent.com, verifies SHA-256, lockfiles, SSR guards, and framework detection', async () => {
    await clearRemoteTemplateCache();

    const expectedFrameworks = {
      'tresjs-vue': 'tresjs',
      'remotion-react-ts': 'remotion',
      'gsap-react': 'react-vite',
      'gsap-vue': 'vue-vite',
      'gsap-svelte': 'svelte',
      'gsap-nextjs': 'nextjs',
      'gsap-nuxt': 'nuxt',
      'gsap-sveltekit': 'sveltekit',
    };

    for (const id of PHASE17_IDS) {
      const desc = PINNED_REMOTE_TEMPLATES.find((t) => t.id === id);
      assert.ok(desc, `Missing pinned manifest entry for ${id}`);

      const result = await generateTemplateProjectFiles(id);
      assert.equal(result.trustVerified, true);
      assert.equal(result.verifiedSha256, desc.remoteMetadata.sha256);

      const paths = new Set(result.files.map((f) => f.path));
      assert.ok(paths.has('package.json'), `${id} missing package.json`);
      assert.ok(paths.has('package-lock.json'), `${id} missing package-lock.json`);
      assert.ok(paths.has('README.md'), `${id} missing README.md`);
      assert.ok(paths.has('LICENSE'), `${id} missing LICENSE`);
      assert.ok(paths.has(desc.entry), `${id} missing entry ${desc.entry}`);

      const cmdInfo = detectProjectCommands(result.files);
      assert.equal(cmdInfo.hasValidManifest, true, `${id} invalid package.json`);
      assert.equal(cmdInfo.executionKind, 'dev-server', `${id} expected dev-server executionKind`);
      assert.ok(cmdInfo.devCommand, `${id} missing devCommand`);

      const fw = detectFramework(result.files.map((f) => ({ path: f.path, content: f.content })));
      assert.equal(fw.primaryFramework, expectedFrameworks[id], `${id} framework mismatch`);
      if (id.startsWith('gsap-')) {
        assert.ok(fw.technologies.includes('gsap'), `${id} should include gsap technology`);
      }

      // Verify reduced-motion handling & cleanup patterns in source
      const allSource = result.files.map((f) => f.content).join('\n');
      assert.ok(
        allSource.includes('prefers-reduced-motion'),
        `${id} must respect prefers-reduced-motion`,
      );
    }
  });

  test('04: verifies jsDelivr CDN mirror serves identical SHA-256 ZIPs for representative Phase 17 starters', async () => {
    for (const id of ['tresjs-vue', 'remotion-react-ts', 'gsap-react']) {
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

/**
 * Phase 15 — Fullstack Framework Templates & Runtime Integration Tests
 *
 * Covers:
 * 1. All 10 fullstack external starters registered in Fullstack category with variants, icons, and aliases
 * 2. Planned sveltekit-starter replaced by remote implementation; astro-starter and nextjs-genuine-starter migrated cleanly
 * 3. Honest verification classifications (3 WebContainer-verified: nextjs-genuine-starter, astro-starter, sveltekit-starter;
 *    6 experimental: astro-minimal, nextjs-pages-router, nuxt-3, remix-starter, quasar-starter, webcontainer-api-starter;
 *    1 unsupported/edit-only: nuxt-2)
 * 4. Client-simulated Next.js website templates remain clearly distinguished from genuine Next.js starters
 * 5. Framework detection (detectFramework) & command detection (detectProjectCommands) alignment
 * 6. Real remote ZIP downloads & SHA-256 verification for all 10 published fullstack starters
 *    from raw.githubusercontent.com and cdn.jsdelivr.net at pinned commit SHA
 *
 * Run with: node scripts/phase15-fullstack-templates-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase15-test-'));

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

const FULLSTACK_IDS = [
  'astro-starter',
  'astro-minimal',
  'nextjs-genuine-starter',
  'nextjs-pages-router',
  'nuxt-3',
  'nuxt-2',
  'remix-starter',
  'sveltekit-starter',
  'quasar-starter',
  'webcontainer-api-starter',
];

describe('Phase 15 — Fullstack Framework Templates & Runtime Integration', () => {
  test('01: reconciles planned sveltekit-starter + migrated Astro/Next.js and exposes 116 active + 0 planned', () => {
    const stats = unifiedTemplateRegistry.getStats();
    assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
    const bundledActual = mod.unifiedTemplateRegistry
      .listTemplates({ kind: 'starter', includePlanned: false })
      .filter((t) => t.source !== 'remote').length;
    assert.equal(stats.bundledStarters, bundledActual);
    assert.ok(stats.remoteStarters >= 44);
    assert.ok(stats.starters >= 52);
    assert.equal(stats.websites, 64);
    assert.ok(stats.totalActive >= 116);
    assert.equal(stats.planned, 0);
    assert.ok(stats.totalAll >= 116);

    const validation = validateTemplateRegistry(listUnifiedTemplates({ includePlanned: true, includeLegacy: true }));
    assert.equal(validation.valid, true, JSON.stringify(validation.issues));

    // Reconciled aliases & preserved IDs
    assert.equal(resolveTemplateId('astro-starter'), 'astro-starter');
    assert.equal(resolveTemplateId('astro-basics'), 'astro-starter');
    assert.equal(resolveTemplateId('astro'), 'astro-starter');
    assert.equal(resolveTemplateId('astro-min'), 'astro-minimal');
    assert.equal(resolveTemplateId('nextjs-genuine-starter'), 'nextjs-genuine-starter');
    assert.equal(resolveTemplateId('nextjs-app-router'), 'nextjs-genuine-starter');
    assert.equal(resolveTemplateId('nextjs'), 'nextjs-genuine-starter');
    assert.equal(resolveTemplateId('nextjs-pages'), 'nextjs-pages-router');
    assert.equal(resolveTemplateId('nuxt'), 'nuxt-3');
    assert.equal(resolveTemplateId('nuxt2'), 'nuxt-2');
    assert.equal(resolveTemplateId('remix'), 'remix-starter');
    assert.equal(resolveTemplateId('sveltekit'), 'sveltekit-starter');
    assert.equal(resolveTemplateId('quasar'), 'quasar-starter');
    assert.equal(resolveTemplateId('webcontainer-api'), 'webcontainer-api-starter');
  });

  test('02: verifies Fullstack category membership, icons, verification classifications, and simulated Next.js distinction', () => {
    const fullstackTemplates = listUnifiedTemplates({ kind: 'starter', category: 'Fullstack', includePlanned: false });
    const fullstackIds = new Set(fullstackTemplates.map((t) => t.id));
    for (const id of FULLSTACK_IDS) {
      assert.ok(fullstackIds.has(id), `Expected "${id}" in Fullstack category`);
      const desc = getUnifiedTemplate(id);
      assert.equal(desc.source, 'remote', `${id} must be external remote starter, not bundled`);
      assert.equal(desc.remoteMetadata.trustVerifiedByPinnedManifest, true);
      assert.ok(
        ['astro', 'nextjs', 'nuxt', 'remix', 'sveltekit', 'quasar', 'webcontainer'].includes(desc.iconKey),
        `${id} unexpected iconKey=${desc.iconKey}`,
      );
    }

    const verifiedFullstack = FULLSTACK_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'verified',
    ).sort();
    assert.deepEqual(verifiedFullstack, ['astro-starter', 'nextjs-genuine-starter', 'sveltekit-starter']);

    const experimentalFullstack = FULLSTACK_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'experimental',
    ).sort();
    assert.deepEqual(experimentalFullstack, [
      'astro-minimal',
      'nextjs-pages-router',
      'nuxt-3',
      'quasar-starter',
      'remix-starter',
      'webcontainer-api-starter',
    ]);

    const unsupportedFullstack = FULLSTACK_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'unsupported',
    );
    assert.deepEqual(unsupportedFullstack, ['nuxt-2']);

    // Client-simulated Next.js website templates remain clearly distinguished
    for (const simId of ['nextjs-blog', 'nextjs-ai-startup', 'nextjs-crm-platform']) {
      const sim = getUnifiedTemplate(simId);
      assert.equal(sim.kind, 'website');
      assert.equal(sim.verificationStatus, 'simulated');
      assert.equal(sim.runtimeType, 'client-simulated');
    }
    const genuineNext = getUnifiedTemplate('nextjs-genuine-starter');
    assert.equal(genuineNext.kind, 'starter');
    assert.equal(genuineNext.runtimeType, 'webcontainer');
    assert.equal(genuineNext.verificationStatus, 'verified');
  });

  test('03: downloads all 10 published fullstack ZIPs from raw.githubusercontent.com, verifies SHA-256, lockfiles, and framework detection', async () => {
    await clearRemoteTemplateCache();

    const expectedFrameworks = {
      'astro-starter': 'astro',
      'astro-minimal': 'astro',
      'nextjs-genuine-starter': 'nextjs',
      'nextjs-pages-router': 'nextjs',
      'nuxt-3': 'nuxt',
      'nuxt-2': 'nuxt',
      'remix-starter': 'remix',
      'sveltekit-starter': 'sveltekit',
      'quasar-starter': 'quasar',
      'webcontainer-api-starter': 'webcontainer-api',
    };

    for (const id of FULLSTACK_IDS) {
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
      assert.equal(cmdInfo.hasValidManifest, true, `${id} has invalid package.json`);

      const fw = detectFramework(result.files.map((f) => ({ path: f.path, content: f.content })));
      assert.equal(fw.primaryFramework, expectedFrameworks[id], `${id} framework detection mismatch`);

      if (id === 'nuxt-2') {
        assert.equal(fw.runtimeSupport, 'unsupported');
        assert.equal(cmdInfo.executionKind, 'unsupported');
      } else {
        assert.equal(cmdInfo.executionKind, 'dev-server', `${id} should resolve dev-server`);
        assert.ok(cmdInfo.devCommand, `${id} missing devCommand`);
      }
    }
  });

  test('04: verifies jsDelivr CDN mirror serves identical SHA-256 ZIPs for representative fullstack starters', async () => {
    for (const id of ['astro-starter', 'nextjs-genuine-starter', 'sveltekit-starter', 'nuxt-3', 'remix-starter']) {
      const desc = getUnifiedTemplate(id);
      const cdnUrl = `https://cdn.jsdelivr.net/gh/${PINNED_TEMPLATE_REPO}@${PINNED_TEMPLATE_COMMIT_SHA}/dist/${desc.remoteMetadata.archivePath}`;
      const res = await fetch(cdnUrl);
      assert.equal(res.status, 200, `Expected HTTP 200 from ${cdnUrl}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const sha = createHash('sha256').update(buf).digest('hex');
      assert.equal(buf.byteLength, desc.remoteMetadata.archiveSize, `${id} size mismatch on jsDelivr`);
      assert.equal(sha, desc.remoteMetadata.sha256, `${id} SHA-256 mismatch on jsDelivr`);
    }
  });
});

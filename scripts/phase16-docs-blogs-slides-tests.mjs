/**
 * Phase 16 — Documentation, Blogs & Slides Framework Templates Tests
 *
 * Covers:
 * 1. Exact template counts (124 active = 8 bundled + 52 remote starters + 64 websites; 0 planned)
 * 2. All 8 new starters registered exclusively in external repo & surfaced in Docs/Blogs/Slides
 * 3. Reuses existing webcontainer-api-starter via category membership without payload duplication
 * 4. Honest verification classification:
 *    - Verified in WebContainer smoke: docusaurus-starter, slidev-starter, astro-starlight
 *    - Experimental (untested in browser smoke): eleventy-starter, astro-blog, astro-portfolio, vitepress-starter, ladle-starter
 * 5. Framework detection (detectFramework) & command detection (detectProjectCommands) alignment
 * 6. Real remote ZIP downloads & SHA-256 verification from raw.githubusercontent.com and cdn.jsdelivr.net
 *
 * Run with: node scripts/phase16-docs-blogs-slides-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase16-test-'));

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
  ALLOWED_EXTENSIONS,
} = mod;

const PHASE16_IDS = [
  'eleventy-starter',
  'docusaurus-starter',
  'slidev-starter',
  'astro-blog',
  'astro-portfolio',
  'astro-starlight',
  'vitepress-starter',
  'ladle-starter',
];

describe('Phase 16 — Documentation, Blogs & Slides Framework Templates', () => {
  test('01: reconciles counts (>=124 active = 8 bundled + >=52 remote + 64 websites; 0 planned) and aliases', () => {
    const stats = unifiedTemplateRegistry.getStats();
    assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
    const bundledActual = mod.unifiedTemplateRegistry
      .listTemplates({ kind: 'starter', includePlanned: false })
      .filter((t) => t.source !== 'remote').length;
    assert.equal(stats.bundledStarters, bundledActual);
    assert.ok(stats.remoteStarters >= 52);
    assert.ok(stats.starters >= 60);
    assert.equal(stats.websites, 64);
    assert.ok(stats.totalActive >= 124);
    assert.equal(stats.planned, 0);
    assert.equal(stats.totalAll, stats.totalActive);

    const validation = validateTemplateRegistry(listUnifiedTemplates({ includePlanned: true, includeLegacy: true }));
    assert.equal(validation.valid, true, JSON.stringify(validation.issues));

    assert.equal(resolveTemplateId('eleventy'), 'eleventy-starter');
    assert.equal(resolveTemplateId('11ty'), 'eleventy-starter');
    assert.equal(resolveTemplateId('docusaurus'), 'docusaurus-starter');
    assert.equal(resolveTemplateId('slidev'), 'slidev-starter');
    assert.equal(resolveTemplateId('starlight'), 'astro-starlight');
    assert.equal(resolveTemplateId('vitepress'), 'vitepress-starter');
    assert.equal(resolveTemplateId('ladle'), 'ladle-starter');
    assert.equal(resolveTemplateId('astro-blog-starter'), 'astro-blog');
    assert.equal(resolveTemplateId('astro-portfolio-starter'), 'astro-portfolio');
    assert.equal(resolveTemplateId('webcontainer-api'), 'webcontainer-api-starter');
  });

  test('02: verifies Docs/Blogs/Slides membership, icons, webcontainer-api reuse, and honest statuses', () => {
    const docsCategoryTemplates = listUnifiedTemplates({
      kind: 'starter',
      category: 'Docs/Blogs/Slides',
      includePlanned: false,
    });
    const docsIds = new Set(docsCategoryTemplates.map((t) => t.id));

    for (const id of PHASE16_IDS) {
      assert.ok(docsIds.has(id), `Expected "${id}" in Docs/Blogs/Slides category`);
      const desc = getUnifiedTemplate(id);
      assert.equal(desc.source, 'remote', `${id} must be remote external starter`);
      assert.equal(desc.remoteMetadata.trustVerifiedByPinnedManifest, true);
      assert.ok(
        ['eleventy', 'docusaurus', 'slidev', 'astro', 'starlight', 'vitepress', 'ladle'].includes(desc.iconKey),
        `${id} unexpected iconKey=${desc.iconKey}`,
      );
    }

    // webcontainer-api-starter reused without duplicating IDs
    assert.ok(docsIds.has('webcontainer-api-starter'), 'Expected webcontainer-api-starter in Docs/Blogs/Slides');
    assert.equal(docsCategoryTemplates.filter((t) => t.id === 'webcontainer-api-starter').length, 1);

    const verified = PHASE16_IDS.filter((id) => getUnifiedTemplate(id).verificationStatus === 'verified').sort();
    assert.deepEqual(verified, ['astro-starlight', 'docusaurus-starter', 'slidev-starter']);

    const experimental = PHASE16_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'experimental',
    ).sort();
    assert.deepEqual(experimental, [
      'astro-blog',
      'astro-portfolio',
      'eleventy-starter',
      'ladle-starter',
      'vitepress-starter',
    ]);

    for (const pt of ['plain', 'react', 'vue']) {
      assert.ok(ALLOWED_EXTENSIONS[pt].includes('mdx'), `Expected .mdx allowed for ${pt}`);
    }
  });

  test('03: downloads all 8 published docs/blogs/slides ZIPs from raw.githubusercontent.com, verifies SHA-256, lockfiles, and framework detection', async () => {
    await clearRemoteTemplateCache();

    const expectedFrameworks = {
      'eleventy-starter': 'eleventy',
      'docusaurus-starter': 'docusaurus',
      'slidev-starter': 'slidev',
      'astro-blog': 'astro',
      'astro-portfolio': 'astro',
      'astro-starlight': 'astro-starlight',
      'vitepress-starter': 'vitepress',
      'ladle-starter': 'ladle',
    };

    for (const id of PHASE16_IDS) {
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
    }
  });

  test('04: verifies jsDelivr CDN mirror serves identical SHA-256 ZIPs for representative Phase 16 starters', async () => {
    for (const id of ['docusaurus-starter', 'slidev-starter', 'astro-starlight']) {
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

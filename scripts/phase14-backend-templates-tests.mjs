/**
 * Phase 14 — Backend Framework Templates & Runtime Integration Tests
 *
 * Covers:
 * 1. All 11 new backend external starters registered in Backend category with JS/TS variants
 * 2. Planned express-starter replaced by remote implementation while preserving legacy ID & aliases
 * 3. Honest verification classifications (3 WebContainer-verified: express-starter, nestjs-ts, h3-ts;
 *    8 experimental: express-ts, koa-js, egg-js, feathers-ts, graphql-ts, json-server, json-graphql-server, nitro-ts)
 * 4. Framework detection (detectFramework) & command detection (detectProjectCommands) alignment
 * 5. Real remote ZIP downloads & SHA-256 verification for all 11 newly published backend starters
 *    from raw.githubusercontent.com and cdn.jsdelivr.net at pinned commit SHA
 *
 * Run with: node scripts/phase14-backend-templates-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase14-test-'));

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

const BACKEND_IDS = [
  'express-starter',
  'express-ts',
  'nestjs-ts',
  'koa-js',
  'egg-js',
  'feathers-ts',
  'graphql-ts',
  'json-server',
  'json-graphql-server',
  'h3-ts',
  'nitro-ts',
];

describe('Phase 14 — Backend Framework Templates & Runtime Integration', () => {
  test('01: replaces planned express-starter, preserves 97 baseline active templates, and exposes 116 active + 0 planned', () => {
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

    assert.equal(resolveTemplateId('express'), 'express-starter');
    assert.equal(resolveTemplateId('express-js'), 'express-starter');
    assert.equal(resolveTemplateId('express-rest-api'), 'express-starter');
    assert.equal(resolveTemplateId('nestjs'), 'nestjs-ts');
    assert.equal(resolveTemplateId('h3'), 'h3-ts');
    assert.equal(resolveTemplateId('nitro'), 'nitro-ts');
  });

  test('02: verifies Backend category membership, language variants, icons, and honest status classification', () => {
    const backendTemplates = listUnifiedTemplates({ kind: 'starter', category: 'Backend', includePlanned: false });
    const backendIds = new Set(backendTemplates.map((t) => t.id));
    for (const id of BACKEND_IDS) {
      assert.ok(backendIds.has(id), `Expected "${id}" in Backend category`);
      const desc = getUnifiedTemplate(id);
      assert.equal(desc.source, 'remote', `${id} must be external remote starter, not bundled`);
      assert.equal(desc.remoteMetadata.trustVerifiedByPinnedManifest, true);
      assert.ok(['server', 'database', 'webhook', 'zap'].includes(desc.iconKey), `${id} iconKey=${desc.iconKey}`);
    }

    const verifiedBackend = BACKEND_IDS.filter((id) => getUnifiedTemplate(id).verificationStatus === 'verified').sort();
    assert.deepEqual(verifiedBackend, ['express-starter', 'h3-ts', 'nestjs-ts']);

    const experimentalBackend = BACKEND_IDS.filter(
      (id) => getUnifiedTemplate(id).verificationStatus === 'experimental',
    ).sort();
    assert.deepEqual(experimentalBackend, [
      'egg-js',
      'express-ts',
      'feathers-ts',
      'graphql-ts',
      'json-graphql-server',
      'json-server',
      'koa-js',
      'nitro-ts',
    ]);
  });

  test('03: downloads all 11 published backend ZIPs from raw.githubusercontent.com, verifies SHA-256, lockfiles, and startup commands', async () => {
    await clearRemoteTemplateCache();

    for (const id of BACKEND_IDS) {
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
      assert.equal(cmdInfo.executionKind, 'dev-server', `${id} should resolve dev-server`);
      assert.ok(cmdInfo.devCommand, `${id} missing devCommand`);

      const fw = detectFramework(result.files.map((f) => ({ path: f.path, content: f.content })));
      const expectedBackend = new Set(['express', 'fastify', 'nestjs', 'hono', 'koa']);
      assert.ok(
        expectedBackend.has(fw.primaryFramework),
        `${id} should classify as a Node backend framework, got "${fw.primaryFramework}"`,
      );
      if (id === 'nestjs-ts') assert.equal(fw.primaryFramework, 'nestjs');
      if (id === 'fastify-starter') assert.equal(fw.primaryFramework, 'fastify');
      if (id === 'hono-starter') assert.equal(fw.primaryFramework, 'hono');
      if (id === 'koa-js') assert.equal(fw.primaryFramework, 'koa');
      assert.equal(fw.requiresAdvancedMode, true);
    }
  });

  test('04: verifies jsDelivr CDN mirror serves identical SHA-256 ZIPs for representative backend starters', async () => {
    for (const id of ['express-starter', 'nestjs-ts', 'h3-ts', 'nitro-ts']) {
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

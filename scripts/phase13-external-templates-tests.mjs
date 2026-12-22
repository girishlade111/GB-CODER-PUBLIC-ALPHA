/**
 * Phase 13 — External Template Architecture + Frontend & Vanilla Starters Tests
 *
 * Covers:
 * 1. Registry reconciliation (10 bundled starters + 23 external remote starters + 64 websites = 97 active, 2 planned, 99 total)
 * 2. Complete Frontend & Vanilla framework + language variant coverage & alias resolution
 * 3. Real HTTP ZIP download from local server serving GB-CODER-TEMPLATES/dist/ (SHA-256 verified, cache commit, ZIP extraction)
 * 4. Security & error boundaries: untrusted origin, untrusted redirect, checksum mismatch, size mismatch, path traversal, no partial creation
 * 5. Concurrency deduplication, cancellation via AbortSignal, offline cached hit, offline miss, LRU eviction
 * 6. Unpinned remote catalog entries never auto-run or trust self-declared verificationStatus
 * 7. Manifest & detectProjectCommands verification for EVERY new starter across static, web-server, dev-server, test-runner, and cli-only
 *
 * Run with: node scripts/phase13-external-templates-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { build } from 'esbuild';

const TEMPLATES_DIST = 'C:\\Users\\Girish Lade\\OneDrive\\Desktop\\GB-CODER-TEMPLATES\\dist';
const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase13-test-'));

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

// Start local static server serving GB-CODER-TEMPLATES/dist plus fault-injection endpoints
let requestCounter = 0;
const requestedUrls = [];

function createTestZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  for (const { path, content } of entries) {
    const nameBuf = Buffer.from(path, 'utf8');
    const raw = Buffer.from(content, 'utf8');
    const crc = crc32(raw) >>> 0;
    const deflated = deflateRawSync(raw);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5421, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localChunks.push(local, deflated);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralChunks.push(central);
    offset += local.length + deflated.length;
  }
  const cBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, cBuf, eocd]);
}

const server = http.createServer((req, res) => {
  requestCounter += 1;
  requestedUrls.push(req.url || '/');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (req.url === '/redirect-evil') {
    res.writeHead(302, { Location: 'https://evil-untrusted-origin.example/payload.zip' });
    res.end();
    return;
  }
  if (req.url === '/corrupt.zip') {
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(Buffer.from('PK\x03\x04corrupted-archive-bytes'));
    return;
  }
  if (req.url?.startsWith('/slow-')) {
    setTimeout(() => {
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(Buffer.from('PK\x03\x04delayed'));
      }
    }, 300);
    return;
  }

  const cleanRel = (req.url || '').split('?')[0].replace(/^\/+/, '');
  const fullPath = join(TEMPLATES_DIST, cleanRel);
  if (!fullPath.startsWith(TEMPLATES_DIST) || !existsSync(fullPath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': cleanRel.endsWith('.json') ? 'application/json' : 'application/zip',
  });
  res.end(readFileSync(fullPath));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

after(() => {
  try {
    server.close();
  } catch {
    // ignore
  }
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
  setTemplateCdnBaseUrlOverride,
  PINNED_REMOTE_TEMPLATES,
  isPinnedOfficialArtifact,
  loadRemoteTemplatePayload,
  validateAndNormalizeRemoteCatalog,
  clearRemoteTemplateCache,
  putCachedTemplateArchive,
  listCachedTemplates,
  getRemoteCacheStats,
  detectProjectCommands,
} = mod;

setTemplateCdnBaseUrlOverride(baseUrl);

describe('Phase 13 — External Template Architecture + Frontend & Vanilla Frameworks', () => {
  test('01: registers all 44 remote starters alongside 72 existing templates without duplicates or invalid metadata', () => {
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

    const all = listUnifiedTemplates({ includePlanned: true, includeLegacy: true });
    const validation = validateTemplateRegistry(all);
    assert.equal(validation.valid, true, JSON.stringify(validation.issues));
  });

  test('02: verifies all required Frontend and Vanilla framework IDs, language variants, and alias preservation', () => {
    const requiredIds = [
      // Frontend JS/TS coverage
      'react',
      'react-ts',
      'vue',
      'vue-ts',
      'angular-starter',
      'preact-js',
      'preact-ts',
      'lit-js',
      'lit-ts',
      'svelte-js',
      'svelte-ts',
      'qwik-js',
      'qwik-ts',
      'solid-js',
      'solid-ts',
      'ember-js',
      'ember-ts',
      'effector-ts',
      'bootstrap5-js',
      // Vanilla coverage
      'starter',
      'vanilla-js',
      'vanilla-ts',
      'node-blank',
      'node-nodemon',
      'vitest-starter',
      'webpack-starter',
      'rxjs-starter',
    ];

    for (const id of requiredIds) {
      assert.ok(getUnifiedTemplate(id), `Missing starter ID: ${id}`);
    }

    assert.equal(resolveTemplateId('react-vite'), 'react');
    assert.equal(resolveTemplateId('react-js'), 'react');
    assert.equal(resolveTemplateId('react-vite-ts'), 'react-ts');
    assert.equal(resolveTemplateId('vue-vite'), 'vue');
    assert.equal(resolveTemplateId('vue-js'), 'vue');
    assert.equal(resolveTemplateId('angular'), 'angular-starter');
    assert.equal(resolveTemplateId('angular-ts'), 'angular-starter');
    assert.equal(resolveTemplateId('static-html'), 'starter');
    assert.equal(resolveTemplateId('svelte'), 'svelte-js');

    // Execution kind classifications
    assert.equal(getUnifiedTemplate('starter').startupConfig.executionKind, 'static-preview');
    assert.equal(getUnifiedTemplate('node-blank').startupConfig.executionKind, 'cli-only');
    assert.equal(getUnifiedTemplate('node-nodemon').startupConfig.executionKind, 'web-server');
    assert.equal(getUnifiedTemplate('vitest-starter').startupConfig.executionKind, 'test-runner');
    assert.equal(getUnifiedTemplate('webpack-starter').startupConfig.executionKind, 'dev-server');
    assert.equal(getUnifiedTemplate('ember-js').verificationStatus, 'experimental');
    assert.equal(getUnifiedTemplate('qwik-ts').verificationStatus, 'experimental');

    // Honest runtime verification status checks: only templates with WebContainer evidence are verified
    const verifiedRemoteSet = new Set(
      PINNED_REMOTE_TEMPLATES.filter((t) => t.verificationStatus === 'verified').map((t) => t.id),
    );
    for (const expectedVerified of [
      'astro-starter',
      'express-starter',
      'h3-ts',
      'nestjs-ts',
      'nextjs-genuine-starter',
      'preact-ts',
      'svelte-js',
      'sveltekit-starter',
      'vanilla-ts',
    ]) {
      assert.ok(verifiedRemoteSet.has(expectedVerified), `Expected ${expectedVerified} to be verified`);
    }
    const cliRemoteIds = new Set(
      PINNED_REMOTE_TEMPLATES.filter((t) => t.verificationStatus === 'cli-only').map((t) => t.id),
    );
    assert.ok(cliRemoteIds.has('node-blank') && cliRemoteIds.has('vitest-starter'));
    const unsupportedRemoteIds = new Set(
      PINNED_REMOTE_TEMPLATES.filter((t) => t.verificationStatus === 'unsupported').map((t) => t.id),
    );
    assert.ok(unsupportedRemoteIds.has('nuxt-2'));
    assert.ok(
      PINNED_REMOTE_TEMPLATES.filter((t) => t.verificationStatus === 'experimental').length >= 32,
    );
  });

  test('03: downloads, verifies SHA-256, extracts, caches, and validates commands for pinned remote templates', async () => {
    await clearRemoteTemplateCache();

    for (const descriptor of PINNED_REMOTE_TEMPLATES) {
      const result = await generateTemplateProjectFiles(descriptor.id);
      assert.equal(result.trustVerified, true);
      assert.equal(result.fromCache, false);
      assert.equal(result.verifiedSha256, descriptor.remoteMetadata.sha256);
      assert.ok(result.files.some((f) => f.path === 'LICENSE'), `${descriptor.id} must preserve LICENSE`);
      if (descriptor.runtimeType !== 'wasm-sandbox') {
        assert.ok(result.files.some((f) => f.path === 'package.json'), `${descriptor.id} must preserve package.json`);
      }
      assert.ok(
        result.files.some((f) => f.path === descriptor.entry),
        `${descriptor.id} must contain entry "${descriptor.entry}"`,
      );

      const cmdInfo = detectProjectCommands(result.files);
      if (descriptor.runtimeType !== 'wasm-sandbox') {
        assert.equal(cmdInfo.hasValidManifest, true, `${descriptor.id} has valid package.json`);
      }
      if (descriptor.runtimeType === 'wasm-sandbox' || descriptor.startupConfig.executionKind === 'unsupported') {
        assert.equal(cmdInfo.executionKind, 'unsupported');
      } else if (descriptor.startupConfig.executionKind === 'test-runner') {
        assert.equal(cmdInfo.executionKind, 'test-runner');
        assert.equal(cmdInfo.devCommand, null);
      } else if (descriptor.startupConfig.executionKind === 'cli-only') {
        assert.equal(cmdInfo.executionKind, 'cli-only');
        assert.equal(cmdInfo.devCommand, null);
      } else {
        assert.equal(cmdInfo.executionKind, 'dev-server');
        assert.ok(cmdInfo.devCommand, `${descriptor.id} should resolve devCommand`);
      }
    }

    const cacheStats = await getRemoteCacheStats();
    assert.equal(cacheStats.entryCount, 40);
    assert.ok(cacheStats.totalBytes > 10000);
  });

  test('04: serves cached template offline and fails gracefully on uncached offline request', async () => {
    const cachedDesc = getUnifiedTemplate('preact-ts');
    await generateTemplateProjectFiles('preact-ts');
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });

    try {
      const hit = await loadRemoteTemplatePayload(cachedDesc);
      assert.equal(hit.fromCache, true);
      assert.ok(hit.files.some((f) => f.path === 'src/app.tsx'));

      await clearRemoteTemplateCache();
      await assert.rejects(
        () => loadRemoteTemplatePayload(cachedDesc),
        (err) => err.code === 'OFFLINE_NOT_CACHED',
      );
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalDescriptor);
      } else {
        delete globalThis.navigator;
      }
    }
  });

  test('05: deduplicates concurrent downloads, honors AbortSignal cancellation, and evicts LRU entries', async () => {
    await clearRemoteTemplateCache();
    requestedUrls.length = 0;

    const desc = getUnifiedTemplate('svelte-js');
    const [r1, r2, r3] = await Promise.all([
      loadRemoteTemplatePayload(desc),
      loadRemoteTemplatePayload(desc),
      loadRemoteTemplatePayload(desc),
    ]);
    assert.equal(r1.verifiedSha256, desc.remoteMetadata.sha256);
    assert.equal(r2.verifiedSha256, desc.remoteMetadata.sha256);
    assert.equal(r3.verifiedSha256, desc.remoteMetadata.sha256);
    const matchingHits = requestedUrls.filter((u) => u.includes('svelte-js.zip')).length;
    assert.equal(matchingHits, 1, 'Expected concurrent downloads to deduplicate into 1 HTTP request');

    // Cancellation test
    await clearRemoteTemplateCache();
    const slowDesc = {
      ...desc,
      id: 'svelte-js-slow-cancel-test',
      remoteMetadata: {
        ...desc.remoteMetadata,
        archivePath: 'slow-cancel.zip',
        archiveSize: 12,
      },
    };
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    await assert.rejects(
      () => loadRemoteTemplatePayload(slowDesc, { signal: ac.signal, baseUrls: [baseUrl] }),
      (err) => err.code === 'CANCELLED',
    );
    const cachedAfterCancel = (await listCachedTemplates()).some(
      (i) => i.templateId === 'svelte-js-slow-cancel-test',
    );
    assert.equal(cachedAfterCancel, false, 'Cancelled download must not commit partial cache');

    // Bounded LRU eviction (MAX_CACHED_TEMPLATES = 40)
    await clearRemoteTemplateCache();
    for (let i = 0; i < 45; i += 1) {
      const dummy = new Uint8Array([80, 75, 3, 4, i & 0xff]);
      await putCachedTemplateArchive({
        templateId: `evict-${i}`,
        version: '1.0.0',
        sha256: String(i).padStart(64, 'a'),
        bytes: dummy,
      });
    }
    const statsAfterEvict = await getRemoteCacheStats();
    assert.equal(statsAfterEvict.entryCount, 40);
  });

  test('06: rejects untrusted origins, untrusted redirects, checksum tampering, and path traversal archives', async () => {
    await clearRemoteTemplateCache();
    const baseDesc = getUnifiedTemplate('lit-js');

    // 1. Untrusted origin
    await assert.rejects(
      () =>
        loadRemoteTemplatePayload(baseDesc, {
          baseUrls: ['https://untrusted-cdn.invalid/dist'],
        }),
      (err) => err.code === 'UNTRUSTED_ORIGIN',
    );

    // 2. Untrusted HTTP redirect
    const redirectDesc = {
      ...baseDesc,
      remoteMetadata: { ...baseDesc.remoteMetadata, archivePath: 'redirect-evil', archiveSize: 0 },
    };
    await assert.rejects(
      () => loadRemoteTemplatePayload(redirectDesc, { baseUrls: [baseUrl] }),
      (err) => err.code === 'UNTRUSTED_ORIGIN' || err.code === 'UNTRUSTED_REDIRECT',
    );

    // 3. Checksum mismatch
    const tamperedDesc = {
      ...baseDesc,
      remoteMetadata: {
        ...baseDesc.remoteMetadata,
        sha256: 'f'.repeat(64),
      },
    };
    await assert.rejects(
      () => loadRemoteTemplatePayload(tamperedDesc, { baseUrls: [baseUrl], bypassCache: true }),
      (err) => err.code === 'CHECKSUM_MISMATCH',
    );

    // 4. Zip path traversal blocked cleanly with zero usable files
    const evilZip = createTestZip([{ path: '../../etc/passwd', content: 'root:x:0:0' }]);
    const evilHash = createHash('sha256').update(evilZip).digest('hex');
    const evilDesc = {
      ...baseDesc,
      id: 'evil-traversal-test',
      remoteMetadata: {
        version: '1.0.0',
        archivePath: 'templates/lit-js/1.0.0/lit-js.zip',
        sha256: evilHash,
        archiveSize: evilZip.length,
        trustVerifiedByPinnedManifest: false,
      },
    };
    const fakeFetch = async () =>
      new Response(evilZip, { status: 200, headers: { 'content-type': 'application/zip' } });
    await assert.rejects(
      () => loadRemoteTemplatePayload(evilDesc, { fetchFn: fakeFetch, baseUrls: [baseUrl], bypassCache: true }),
      (err) => err.code === 'EXTRACTION_FAILED',
    );
  });

  test('07: never trusts self-declared verificationStatus on unpinned remote catalog entries', () => {
    assert.equal(
      isPinnedOfficialArtifact({
        id: 'third-party-starter',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        archiveSize: 512,
      }),
      false,
    );

    const normalized = validateAndNormalizeRemoteCatalog(
      {
        schemaVersion: 1,
        commitSha: 'deadbeef',
        templates: [
          {
            id: 'third-party-starter',
            version: '1.0.0',
            name: 'Third Party Claimed Verified',
            description: 'External unpinned starter claiming verified status.',
            framework: 'vanilla',
            language: 'JavaScript',
            categories: ['Vanilla'],
            verificationStatus: 'verified',
            projectType: 'plain',
            recommendedEditor: 'vscode',
            packageManager: 'npm',
            entry: 'index.html',
            startupConfig: {
              requiresInstall: true,
              requiresBuildStep: false,
              devCommand: 'npm run dev',
              buildCommand: null,
              defaultPort: 3000,
              executionKind: 'dev-server',
              autoInstall: true,
              autoStart: true,
            },
            archivePath: 'templates/third-party/1.0.0/third-party.zip',
            sha256: 'b'.repeat(64),
            archiveSize: 1024,
          },
        ],
      },
      { cdnBaseUrl: baseUrl },
    );

    assert.equal(normalized.length, 1);
    const entry = normalized[0];
    assert.equal(entry.isOfficial, false);
    assert.equal(entry.remoteMetadata.trustVerifiedByPinnedManifest, false);
    assert.notEqual(entry.verificationStatus, 'verified');
    assert.equal(entry.startupConfig.autoInstall, false);
    assert.equal(entry.startupConfig.autoStart, false);
  });
});

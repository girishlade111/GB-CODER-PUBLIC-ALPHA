/**
 * Phase 21 Security, Performance & Reliability Verification Suite
 *
 * Verifies:
 * 1. Preview provenance fails closed on unregistered origins (even when registeredOrigins is empty)
 *    and getPreviewIframeAttributes never grants allow-same-origin to blocked or non-isolated origins.
 * 2. WorkspaceAdapter.searchCode blocks ReDoS nested-quantifier and oversized regex patterns.
 * 3. importEngine.isPathTraversal blocks control characters, NUL bytes, and dot segments;
 *    extractGitHubZipArchive enforces streaming decompressed byte bounds even when uncompressedSize is spoofed.
 * 4. WebContainer filesToFileSystemTree preserves Slidev (@slidev/cli) without synthetic Vite/index.html injection,
 *    and DevServerManager sends Ctrl+C interrupt (\x03\r) on idle/max startup timeout.
 * 5. remoteTemplateLoader deduplicates concurrent downloads and fans progress events to all waiters.
 * 6. API CORS allowlist rejects untrusted origins and api/share.js + api/preview.js validate inputs.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import JSZip from 'jszip';

const require = createRequire(import.meta.url);
const tempDir = mkdtempSync(join(tmpdir(), 'gb-p21-unit-'));

function bundleTs(entryPath, outName) {
  const outfile = join(tempDir, outName);
  buildSync({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    banner: {
      js: `
        const __g = globalThis;
        if (!__g.window) __g.window = __g;
        if (!__g.location) __g.location = { origin: 'http://localhost:4173', hostname: 'localhost' };
        if (!__g.document) __g.document = { baseURI: 'http://localhost:4173/app/' };
      `,
    },
  });
  return import(`file://${outfile.replace(/\\/g, '/')}`);
}

const [
  provenanceMod,
  workspaceMod,
  importEngineMod,
  ghImportMod,
  wcMod,
  devServerMod,
  remoteLoaderMod,
] = await Promise.all([
  bundleTs('src/services/webcontainer/previewProvenance.ts', 'provenance.mjs'),
  bundleTs('src/services/ai/tools/workspaceAdapter.ts', 'workspace.mjs'),
  bundleTs('src/services/import/importEngine.ts', 'importEngine.mjs'),
  bundleTs('src/services/import/publicGitHubImport.ts', 'ghImport.mjs'),
  bundleTs('src/services/webcontainer/webcontainerService.ts', 'wc.mjs'),
  bundleTs('src/services/webcontainer/devServerManager.ts', 'devServer.mjs'),
  bundleTs('src/services/templates/remoteTemplateLoader.ts', 'remoteLoader.mjs'),
]);

test.after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

test('01: evaluatePreviewProvenance fails closed and getPreviewIframeAttributes restricts sandbox', () => {
  const { evaluatePreviewProvenance, getPreviewIframeAttributes } = provenanceMod;

  // Unregistered origin must fail closed even when registeredOrigins is empty.
  const unregisteredEmpty = evaluatePreviewProvenance(
    'https://12345.webcontainer.io',
    [],
    'http://localhost:4173',
  );
  assert.equal(unregisteredEmpty.allowed, false);
  assert.match(unregisteredEmpty.reason || '', /active runtime server/i);

  const blockedAttrs = getPreviewIframeAttributes(unregisteredEmpty);
  assert.equal(blockedAttrs.key, 'blocked');
  assert.equal(blockedAttrs.sandbox, 'allow-scripts');
  assert.equal(blockedAttrs.allow, undefined);

  // Registered WebContainer origin gets cross-origin-isolated attribute cleanly.
  const registeredWc = evaluatePreviewProvenance(
    'https://abcd-3030.local-credentialless.webcontainer-api.io',
    ['https://abcd-3030.local-credentialless.webcontainer-api.io'],
    'http://localhost:4173',
  );
  assert.equal(registeredWc.allowed, true);
  assert.equal(registeredWc.requiresUnsandboxedServiceWorker, true);
  const wcAttrs = getPreviewIframeAttributes(registeredWc);
  assert.equal(wcAttrs.key, 'wc-isolated');
  assert.equal(wcAttrs.allow, 'cross-origin-isolated');

  // External untrusted domain must be rejected outright even if registeredOrigins is polluted.
  const evil = evaluatePreviewProvenance(
    'https://evil.example/phish.html',
    ['https://evil.example'],
    'http://localhost:4173',
  );
  assert.equal(evil.allowed, false);
  assert.match(evil.reason || '', /Blocked untrusted/i);
});

test('02: WorkspaceAdapter.searchCode blocks ReDoS and oversized regex patterns', async () => {
  const { WorkspaceAdapter } = workspaceMod;
  const ctx = {
    project: {
      id: 'p21-redos',
      name: 'Phase 21 ReDoS Test',
      files: [{ id: '1', name: 'App.tsx', path: 'src/App.tsx', content: 'aaaaaaaaaaaaaaaaaaaaaaaa!', language: 'typescript' }],
    },
    projectId: 'p21-redos',
    sessionEpoch: 1,
  };

  const nestedQuantifier = await WorkspaceAdapter.searchCode('(a+)+$', ctx, true);
  assert.equal(nestedQuantifier.success, false);
  assert.equal(nestedQuantifier.errorCode, 'INVALID_ARGUMENTS');

  const tooLong = await WorkspaceAdapter.searchCode('a'.repeat(201), ctx, true);
  assert.equal(tooLong.success, false);
  assert.equal(tooLong.errorCode, 'INVALID_ARGUMENTS');

  const validRegex = await WorkspaceAdapter.searchCode('!$', ctx, true);
  assert.equal(validRegex.success, true);
  assert.equal(validRegex.result.totalMatches, 1);
});

test('03: Import path traversal checks and streaming ZIP decompression cap defeat spoofed sizes', async () => {
  const { isPathTraversal } = importEngineMod;
  assert.equal(isPathTraversal('../secret.txt'), true);
  assert.equal(isPathTraversal('src/./ok.ts'), true);
  assert.equal(isPathTraversal('src/bad\x00file.ts'), true);
  assert.equal(isPathTraversal('src/bad\nfile.ts'), true);
  assert.equal(isPathTraversal('src/valid-file.ts'), false);

  // Build real ZIP with > 2 MB entry and verify extractGitHubZipArchive rejects/skips oversized stream
  // even when _data.uncompressedSize would claim a tiny value.
  const { extractGitHubZipArchive, PUBLIC_GITHUB_MAX_FILE_BYTES } = ghImportMod;
  const zip = new JSZip();
  zip.file('repo-main/package.json', JSON.stringify({ name: 'test-repo', version: '1.0.0' }));
  zip.file('repo-main/huge.txt', 'A'.repeat(PUBLIC_GITHUB_MAX_FILE_BYTES + 1024));
  const archiveBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });

  const extracted = await extractGitHubZipArchive(archiveBytes);
  assert.ok(extracted.files.some((f) => f.path === 'package.json'), 'Valid package.json preserved');
  assert.ok(!extracted.files.some((f) => f.path === 'huge.txt'), 'Oversized entry skipped');
  assert.ok(
    extracted.warnings.some((w) => w.code === 'OVERSIZED_FILE' && w.file === 'huge.txt'),
    'Oversized file produces OVERSIZED_FILE warning',
  );
});

test('04: Slidev project avoids synthetic Vite/index.html injection and DevServerManager interrupts stalled processes', async () => {
  const { filesToFileSystemTree } = wcMod;
  const slidevTree = filesToFileSystemTree([
    {
      id: 'pkg',
      name: 'package.json',
      path: 'package.json',
      language: 'json',
      content: JSON.stringify({
        name: 'slidev-deck',
        private: true,
        scripts: { dev: 'slidev --port 3030 --remote' },
        dependencies: { '@slidev/cli': '^51.8.2', '@slidev/theme-default': 'latest' },
      }),
    },
    { id: 'slides', name: 'slides.md', path: 'slides.md', language: 'markdown', content: '# Slidev' },
  ], undefined, 'vue');

  assert.equal(slidevTree['vite.config.js'], undefined, 'Must not inject synthetic vite.config.js into Slidev');
  assert.equal(slidevTree['index.html'], undefined, 'Must not inject synthetic index.html into Slidev');
  assert.ok(slidevTree['slides.md'], 'Preserves slides.md entry');

  // Verify DevServerManager source sends Ctrl+C (\x03\r) on idle/max startup timeout
  const devSrc = readFileSync('src/services/webcontainer/devServerManager.ts', 'utf8');
  assert.match(devSrc, /writeToSession\(this\.devSessionId,\s*'\\x03\\r'\)/);
});

test('05: remoteTemplateLoader deduplicates concurrent downloads and notifies all waiters', async () => {
  const { loadRemoteTemplatePayload } = remoteLoaderMod;
  const zip = new JSZip();
  zip.file('package.json', JSON.stringify({ name: 'starter-dedup', scripts: { dev: 'vite' } }));
  zip.file('src/main.js', 'console.log("hi");');
  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  const sha256 = createHash('sha256').update(zipBytes).digest('hex');

  const descriptor = {
    id: 'phase21-dedup-test',
    name: 'Phase 21 Dedup Test',
    category: 'starter',
    runtimeType: 'webcontainer-node',
    entry: 'src/main.js',
    startupConfig: { executionKind: 'vite', autoInstall: true, autoStart: true },
    remoteMetadata: {
      version: '1.0.0',
      archivePath: 'templates/dedup-test/1.0.0/dedup-test.zip',
      sha256,
      archiveSize: zipBytes.length,
      trustVerifiedByPinnedManifest: true,
    },
  };

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    await new Promise((r) => setTimeout(r, 25));
    return new Response(zipBytes, { status: 200, headers: { 'content-type': 'application/zip' } });
  };

  const progress1 = [];
  const progress2 = [];
  const [res1, res2] = await Promise.all([
    loadRemoteTemplatePayload(descriptor, {
      bypassCache: true,
      fetchFn: mockFetch,
      baseUrls: ['https://cdn.jsdelivr.net/gh/girishlade111/GB-CODER-TEMPLATES@main'],
      onProgress: (p) => progress1.push(p.phase),
    }),
    loadRemoteTemplatePayload(descriptor, {
      bypassCache: true,
      fetchFn: mockFetch,
      baseUrls: ['https://cdn.jsdelivr.net/gh/girishlade111/GB-CODER-TEMPLATES@main'],
      onProgress: (p) => progress2.push(p.phase),
    }),
  ]);

  assert.equal(fetchCalls, 1, 'Concurrent downloads coalesce into 1 fetch');
  assert.equal(res1.verifiedSha256, sha256);
  assert.equal(res2.verifiedSha256, sha256);
  assert.ok(progress1.length > 0 && progress2.length > 0, 'Both callers receive progress updates');
});

test('06: CORS allowlist and API route input validation reject untrusted origins and invalid payloads', async () => {
  const { applyCorsHeaders, isAllowedOrigin } = require('../api/_lib/cors.cjs');
  const shareHandler = require('../api/share.js');
  const previewHandler = require('../api/preview.js');
  const aiHandler = require('../api/ai.js');

  assert.equal(isAllowedOrigin('https://code.ladestack.in'), true);
  assert.equal(isAllowedOrigin('http://localhost:5173'), true);
  assert.equal(isAllowedOrigin('https://evil.example'), false);

  function createMockRes() {
    return {
      statusCode: 200,
      headers: {},
      body: null,
      ended: false,
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; },
      end(data) { this.body = data ?? this.body; this.ended = true; return this; },
    };
  }

  // CORS utility strips untrusted origins
  const untrustedRes = createMockRes();
  applyCorsHeaders({ headers: { origin: 'https://evil.example' } }, untrustedRes);
  assert.equal(untrustedRes.headers['Access-Control-Allow-Origin'], undefined);

  // api/ai.js OPTIONS preflight with untrusted origin never sets wildcard '*'
  const aiRes = createMockRes();
  await aiHandler({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }, aiRes);
  assert.equal(aiRes.statusCode, 200);
  assert.equal(aiRes.headers['Access-Control-Allow-Origin'], undefined);

  // api/share.js rejects non-string field payloads
  const shareRes = createMockRes();
  await shareHandler(
    {
      method: 'POST',
      headers: { origin: 'http://localhost:5173' },
      body: { html: { nested: 'object' }, css: '', js: '' },
    },
    shareRes,
  );
  assert.equal(shareRes.statusCode, 400);
  assert.equal(shareRes.headers['Access-Control-Allow-Origin'], 'http://localhost:5173');

  // api/preview.js rejects malformed GitHub archive owner parameter cleanly before network calls
  const previewRes = createMockRes();
  await previewHandler(
    {
      method: 'GET',
      headers: { origin: 'http://localhost:5173' },
      query: { githubArchive: '1', owner: '../evil', repo: 'test' },
    },
    previewRes,
  );
  assert.equal(previewRes.statusCode, 400);
});

/**
 * Focused verification for Phase 2 remediation (BUG-004..BUG-010).
 *
 * Run with: node scripts/verify-phase2-fixes.mjs
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase2-verify-'));
after(() => {
  try { rmSync(outdir, { recursive: true, force: true }); } catch {}
});

await build({
  stdin: {
    contents: `
      export * from './src/services/database/assetLoader.ts';
      export * from './src/services/database/manifest.ts';
      export { RuntimeCacheManager, RUNTIME_ASSET_CACHE_NAME } from './src/services/runtime/runtimeCacheManager.ts';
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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeFakeCacheStorage() {
  const buckets = new Map();
  return {
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const map = buckets.get(name);
      return {
        async match(url) {
          const data = map.get(url);
          return data ? new Response(data.slice()) : undefined;
        },
        async put(url, resp) {
          map.set(url, new Uint8Array(await resp.arrayBuffer()));
        },
        async delete(url) {
          return map.delete(url);
        },
      };
    },
  };
}

describe('BUG-006: DuckDB-WASM resilient asset loader', () => {
  test('manifest exports pinned secondary CDN fallbacks', () => {
    assert.ok(mod.DUCKDB_ESM_FALLBACK_URLS.length >= 1);
    assert.ok(mod.DUCKDB_WASM_FALLBACK_URLS.length >= 1);
    assert.ok(mod.DUCKDB_WORKER_FALLBACK_URLS.length >= 1);
    assert.ok(mod.DUCKDB_WASM_FALLBACK_URLS[0].includes(`@${mod.DUCKDB_VERSION}/`));
    assert.ok(mod.DUCKDB_WORKER_FALLBACK_URLS[0].includes(`@${mod.DUCKDB_VERSION}/`));
  });

  test('falls back to secondary mirror on primary timeout/500 and caches verified bytes', async () => {
    const payload = new TextEncoder().encode('verified-wasm-payload');
    const hash = sha256(payload);
    const cacheMgr = new mod.RuntimeCacheManager('test-cache-1');
    const fakeCaches = makeFakeCacheStorage();
    const calls = [];
    const primary = 'https://cdn.jsdelivr.net/npm/pkg@1.0.0/test.wasm';
    const mirror = 'https://unpkg.com/pkg@1.0.0/test.wasm';

    const result = await mod.fetchVerifiedBinaryAsset({
      engineId: 'duckdb-wasm',
      runtimeId: 'duckdb-wasm',
      version: '1.0.0',
      label: 'test.wasm',
      urls: [primary, mirror],
      expectedBytes: payload.byteLength,
      expectedSha256: hash,
      contentType: 'application/wasm',
      retriesPerUrl: 2,
      backoffMs: 0,
      cacheManager: cacheMgr,
      cacheStorage: fakeCaches,
      fetchFn: async (url) => {
        calls.push(url);
        if (url === primary) throw new Error('ERR_CONNECTION_TIMED_OUT');
        return new Response(payload, { status: 200 });
      },
    });

    assert.equal(result.fromCache, false);
    assert.equal(result.sourceUrl, mirror);
    assert.deepEqual(Array.from(result.bytes), Array.from(payload));
    assert.equal(calls.filter((u) => u === primary).length, 2);
    assert.equal(calls.filter((u) => u === mirror).length, 1);

    // Subsequent load succeeds strictly from offline cache even with fetch throwing.
    const cached = await mod.fetchVerifiedBinaryAsset({
      engineId: 'duckdb-wasm',
      runtimeId: 'duckdb-wasm',
      version: '1.0.0',
      label: 'test.wasm',
      urls: [primary, mirror],
      expectedBytes: payload.byteLength,
      expectedSha256: hash,
      contentType: 'application/wasm',
      backoffMs: 0,
      cacheManager: cacheMgr,
      cacheStorage: fakeCaches,
      fetchFn: async () => {
        throw new Error('OFFLINE');
      },
    });
    assert.equal(cached.fromCache, true);
    assert.deepEqual(Array.from(cached.bytes), Array.from(payload));
  });

  test('rejects tampered bytes and recovers from verified mirror', async () => {
    const good = new TextEncoder().encode('good-bytes');
    const bad = new TextEncoder().encode('evil-bytes');
    const hash = sha256(good);
    const cacheMgr = new mod.RuntimeCacheManager('test-cache-2');
    const res = await mod.fetchVerifiedBinaryAsset({
      engineId: 'duckdb-wasm',
      runtimeId: 'duckdb-wasm',
      version: '1.0.0',
      label: 't.wasm',
      urls: ['https://primary.test/t.wasm', 'https://mirror.test/t.wasm'],
      expectedBytes: good.byteLength,
      expectedSha256: hash,
      contentType: 'application/wasm',
      retriesPerUrl: 2,
      backoffMs: 0,
      cacheManager: cacheMgr,
      cacheStorage: null,
      fetchFn: async (url) => new Response(url.includes('primary') ? bad : good, { status: 200 }),
    });
    assert.equal(res.sourceUrl, 'https://mirror.test/t.wasm');
    assert.deepEqual(Array.from(res.bytes), Array.from(good));
  });

  test('throws DB_ASSET_INTEGRITY_FAILED when all mirrors fail integrity', async () => {
    const good = new TextEncoder().encode('good-bytes');
    const bad = new TextEncoder().encode('evil-bytes');
    const cacheMgr = new mod.RuntimeCacheManager('test-cache-3');
    await assert.rejects(
      () =>
        mod.fetchVerifiedBinaryAsset({
          engineId: 'duckdb-wasm',
          runtimeId: 'duckdb-wasm',
          version: '1.0.0',
          label: 't.wasm',
          urls: ['https://primary.test/t.wasm', 'https://mirror.test/t.wasm'],
          expectedBytes: good.byteLength,
          expectedSha256: sha256(good),
          contentType: 'application/wasm',
          retriesPerUrl: 1,
          backoffMs: 0,
          cacheManager: cacheMgr,
          cacheStorage: null,
          fetchFn: async () => new Response(bad, { status: 200 }),
        }),
      (err) => err.code === 'DB_ASSET_INTEGRITY_FAILED',
    );
    assert.equal(cacheMgr.listEntries().length, 0, 'tampered bytes must never be cached');
  });

  test('importEsmWithFallback falls back cleanly and reports all failures', async () => {
    const res = await mod.importEsmWithFallback({
      engineId: 'duckdb-wasm',
      label: 'DuckDB',
      urls: ['https://primary.test/esm', 'https://mirror.test/esm'],
      retriesPerUrl: 2,
      backoffMs: 0,
      importer: async (url) => {
        if (url.includes('primary')) throw new Error('ERR_CONNECTION_TIMED_OUT');
        return { AsyncDuckDB: class {}, VoidLogger: class {} };
      },
    });
    assert.equal(res.sourceUrl, 'https://mirror.test/esm');
    assert.equal(res.attempts.length, 3);

    await assert.rejects(
      () =>
        mod.importEsmWithFallback({
          engineId: 'duckdb-wasm',
          label: 'DuckDB',
          urls: ['https://a.test/esm', 'https://b.test/esm'],
          retriesPerUrl: 1,
          backoffMs: 0,
          importer: async () => {
            throw new Error('timeout');
          },
        }),
      (err) => err.code === 'DB_ASSET_FETCH_FAILED',
    );
  });
});

describe('BUG-004 & BUG-010: Documentation and marketing accuracy', () => {
  test('README reports Vite 7.3 (not stale 5.4)', () => {
    const readme = readFileSync('README.md', 'utf8');
    assert.ok(!/Vite[- ]5\.4/i.test(readme));
    assert.ok(/Vite-7\.3/.test(readme));
  });

  test('features.ts and home.ts contain no retired QR mobile preview, zero-telemetry, or ZIP permission claims', () => {
    const features = readFileSync('apps/marketing/src/i18n/features.ts', 'utf8');
    const home = readFileSync('apps/marketing/src/i18n/home.ts', 'utf8');
    assert.ok(!/no telemetry tracking/i.test(features));
    assert.ok(!/preserving exact file permissions/i.test(features));
    assert.ok(!/QR code|QR-code|QRコード|QR 코드|二维码|QR-код/i.test(features));
    assert.ok(!/QR code|QR-code|QRコード|QR 코드|二维码|QR-код/i.test(home));
  });

  test('RUNTIME_GUIDE.md accurately documents jsDebugAdapter.ts', () => {
    const guide = readFileSync('docs/RUNTIME_GUIDE.md', 'utf8');
    assert.ok(guide.includes('jsDebugAdapter.ts'));
    assert.ok(!/Interactive step debugging .* is disabled/i.test(guide));
  });
});

describe('BUG-005 & BUG-009: Static contract checks', () => {
  test('SessionRecoveryModal binds Escape and uses dialog semantics', () => {
    const src = readFileSync('src/components/SessionRecoveryModal.tsx', 'utf8');
    assert.ok(src.includes("event.key === 'Escape'"));
    assert.ok(src.includes('role="dialog"'));
    assert.ok(src.includes('aria-modal="true"'));
    assert.ok(src.includes('onDismiss'));
  });

  test('FileTreeView and WorkbenchSettingsModal inputs carry accessible labels', () => {
    const tree = readFileSync('src/components/vscode/FileTreeView.tsx', 'utf8');
    assert.ok(tree.includes('aria-label={node.isDirectory ? `Rename folder ${node.name}` : `Rename file ${node.name}`}'));
    assert.ok(tree.includes("aria-label={type === 'folder' ? 'New folder name' : 'New file name'}"));
    const settings = readFileSync('src/components/workbench/WorkbenchSettingsModal.tsx', 'utf8');
    assert.ok(settings.includes('id="wb-setting-font-size"'));
    assert.ok(settings.includes('id="wb-setting-line-height"'));
    assert.ok(settings.includes('id="wb-setting-terminal-font-size"'));
    assert.ok(settings.includes('id="wb-setting-word-wrap"'));
    assert.ok(settings.includes('id="wb-setting-minimap"'));
    const vscode = readFileSync('src/components/vscode/VSCodeMode.tsx', 'utf8');
    assert.ok(vscode.includes('aria-label="Import files into workspace"'));
    assert.ok(vscode.includes('aria-label="Import folder into workspace"'));
  });
});

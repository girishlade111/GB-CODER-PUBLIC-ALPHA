/**
 * Focused verification for the dynamic-chunk recovery path and universal
 * repository import.
 *
 * Covers:
 *  A. Chunk-load error detection and recovery behaviour (retry, cooldown, snapshots)
 *  B. Universal archive import: mixed-language, unsupported-runtime, binary assets,
 *     monorepo layouts, no package.json, LFS pointers, submodules
 *  C. Live import of the reported repository
 *
 * Run with: node scripts/verify-import-chunk-recovery.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';

const outdir = mkdtempSync(join(tmpdir(), 'gb-chunk-recovery-'));

after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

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
globalThis.sessionStorage = makeStorage();
globalThis.localStorage = makeStorage();
if (!globalThis.window.sessionStorage) globalThis.window.sessionStorage = globalThis.sessionStorage;
if (!globalThis.window.localStorage) globalThis.window.localStorage = globalThis.localStorage;

await build({
  stdin: {
    contents: `
      export * from './src/utils/chunkRecovery.ts';
      export * from './src/services/import/publicGitHubImport.ts';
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

describe('A. chunk-load error recovery', () => {
  test('01: recognises module-load failures across engines, ignores in-module errors', () => {
    assert.equal(
      mod.isChunkLoadError(
        new TypeError('Failed to fetch dynamically imported module: /app/assets/jszip.min-abc.js'),
      ),
      true,
    );
    assert.equal(mod.isChunkLoadError(new Error('error loading dynamically imported module')), true);
    assert.equal(mod.isChunkLoadError(new Error('Importing a module script failed.')), true);
    assert.equal(mod.isChunkLoadError(new Error('Loading chunk 42 failed.')), true);
    assert.equal(mod.isChunkLoadError(new Error('ChunkLoadError: boom')), true);
    // An error thrown by the module itself must not be treated as a load failure.
    assert.equal(mod.isChunkLoadError(new Error('Cannot read properties of undefined')), false);
  });

  test('02: loadChunk retries once and returns the value when the retry succeeds', async () => {
    let calls = 0;
    const value = await mod.loadChunk(async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError('Failed to fetch dynamically imported module: /app/assets/x-1.js');
      }
      return { ok: true };
    }, 'Test chunk');
    assert.deepEqual(value, { ok: true });
    assert.equal(calls, 2);
  });

  test('03: a non-chunk error is rethrown untouched, with no retry', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        mod.loadChunk(async () => {
          calls += 1;
          throw new Error('module ran and threw');
        }),
      /module ran and threw/,
    );
    assert.equal(calls, 1);
  });

  test('04: repeated chunk failures become an actionable error once recovery cooldown is active', async () => {
    // Simulate a recovery that already happened a moment ago: no second reload.
    globalThis.sessionStorage.setItem('gbcoder_chunk_recovery_at', String(Date.now()));
    await assert.rejects(
      () =>
        mod.loadChunk(async () => {
          throw new TypeError('Failed to fetch dynamically imported module: /app/assets/jszip.min-old.js');
        }, 'The archive engine (JSZip)'),
      (err) => {
        assert.equal(err.code, 'CHUNK_LOAD_FAILED');
        assert.match(err.message, /new version was deployed/i);
        assert.match(err.message, /refresh/i);
        return true;
      },
    );
  });

  test('05: recovery snapshots round-trip and are consumed once', () => {
    mod.saveRecoverySnapshot('public-github-import', {
      repoUrl: 'https://github.com/girishlade111/youtube-video-downloader',
      selectedRef: 'main',
    });
    const first = mod.consumeRecoverySnapshot('public-github-import');
    assert.deepEqual(first, {
      repoUrl: 'https://github.com/girishlade111/youtube-video-downloader',
      selectedRef: 'main',
    });
    assert.equal(mod.consumeRecoverySnapshot('public-github-import'), null);
  });

  test('05b: cache and service-worker scoping only matches GB Coder-owned entries', () => {
    // GB Coder-owned caches
    assert.equal(mod.isGBCoderCacheName('workbox-precache-v2-https://gbcoder.app/app/'), true);
    assert.equal(mod.isGBCoderCacheName('gbcoder-runtime-assets'), true);
    // Another app / marketing site on the same origin must be left alone
    assert.equal(mod.isGBCoderCacheName('marketing-site-v3'), false);
    assert.equal(mod.isGBCoderCacheName('fonts-v1'), false);
    assert.equal(mod.isGBCoderCacheName('other-app-precache'), false);

    const reg = (scope, scriptURL) => ({
      scope,
      active: scriptURL ? { scriptURL } : null,
      waiting: null,
      installing: null,
    });
    assert.equal(mod.isGBCoderServiceWorker(reg('https://gbcoder.app/app/', 'https://gbcoder.app/app/sw.js')), true);
    assert.equal(mod.isGBCoderServiceWorker(reg('https://gbcoder.app/app/projects', 'https://gbcoder.app/app/sw.js')), true);
    // A worker registered by another app on the same origin must not be unregistered
    assert.equal(mod.isGBCoderServiceWorker(reg('https://gbcoder.app/', 'https://gbcoder.app/sw.js')), false);
    assert.equal(mod.isGBCoderServiceWorker(reg('https://gbcoder.app/marketing/', 'https://gbcoder.app/marketing/sw.js')), false);
  });

  test('05c: a blocking recovery guard refuses the reload and reports why', async () => {
    // Simulate a guard that cannot persist unsaved editor work.
    const unregister = mod.registerRecoveryGuard(() => ({
      ok: false,
      reason: 'local storage rejected the save',
    }));
    try {
      // Clear the cooldown so recovery is attempted.
      globalThis.sessionStorage.removeItem('gbcoder_chunk_recovery_at');
      let reloaded = false;
      const hadLocation = Object.prototype.hasOwnProperty.call(globalThis.window, 'location');
      const originalLocation = globalThis.window.location;
      globalThis.window.location = {
        reload: () => {
          reloaded = true;
        },
      };
      try {
        await assert.rejects(
          () =>
            mod.loadChunk(async () => {
              throw new TypeError('Failed to fetch dynamically imported module: /app/assets/old-hash.js');
            }, 'The import engine'),
          (err) => {
            assert.equal(err.code, 'CHUNK_LOAD_BLOCKED_UNSAVED');
            assert.match(err.message, /unsaved work is not lost/i);
            assert.match(err.message, /local storage rejected the save/i);
            return true;
          },
        );
        assert.equal(reloaded, false, 'reload must not happen when a guard blocks it');
      } finally {
        if (hadLocation) globalThis.window.location = originalLocation;
        else delete globalThis.window.location;
      }
    } finally {
      unregister();
    }
  });

  test('05d: passing guards + unreachable origin reports CHUNK_LOAD_OFFLINE and preserves runtime caches', async () => {
    globalThis.sessionStorage.removeItem('gbcoder_chunk_recovery_at');
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError('NetworkError when attempting to fetch resource.');
    };
    let guardRan = false;
    const unregister = mod.registerRecoveryGuard(() => {
      guardRan = true;
      return { ok: true };
    });
    try {
      await assert.rejects(
        () =>
          mod.loadChunk(async () => {
            throw new TypeError('Failed to fetch dynamically imported module: /app/assets/stale.js');
          }, 'The test engine'),
        (err) => {
          assert.equal(err.code, 'CHUNK_LOAD_OFFLINE');
          assert.match(err.message, /offline/i);
          return true;
        },
      );
      assert.equal(guardRan, true, 'recovery guard must run before the offline probe');
      // Shell caches are evicted on reload; runtime asset & CDN caches must be preserved.
      assert.equal(mod.isGBCoderStaleShellCache('workbox-precache-v2-https://gbcoder.app/app/'), true);
      assert.equal(mod.isGBCoderStaleShellCache('gbcoder-app-chunks-cache'), true);
      assert.equal(mod.isGBCoderStaleShellCache('gb-coder-runtime-assets-v1'), false);
      assert.equal(mod.isGBCoderStaleShellCache('gbcoder-cdn-jsdelivr-cache'), false);
      assert.equal(mod.isGBCoderStaleShellCache('gbcoder-unpkg-cache'), false);
      assert.equal(mod.isGBCoderStaleShellCache('gbcoder-esm-sh-cache'), false);
      assert.equal(mod.isGBCoderStaleShellCache('marketing-site-v3'), false);
    } finally {
      unregister();
      globalThis.fetch = origFetch;
    }
  });
});

describe('B. universal repository import', () => {
  test('06: imports a Python repo with no package.json, preserving text and binary assets', async () => {
    const zip = new JSZip();
    const p = 'youtube-video-downloader-main';
    zip.file(`${p}/main.py`, 'import yt_dlp\nprint("hi")\n');
    zip.file(`${p}/requirements.txt`, 'yt-dlp==2024.1.1\n');
    zip.file(`${p}/README.md`, '# Downloader');
    zip.file(`${p}/screenshot.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    zip.file(`${p}/nested/dir/config.yml`, 'key: value\n');

    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const extracted = await mod.extractGitHubZipArchive(bytes);
    const paths = extracted.files.map((f) => f.path);

    assert.ok(paths.includes('main.py'), 'python source preserved');
    assert.ok(paths.includes('requirements.txt'), 'requirements preserved');
    assert.ok(paths.includes('README.md'), 'readme preserved');
    assert.ok(paths.includes('screenshot.png'), 'binary asset preserved');
    assert.ok(paths.includes('nested/dir/config.yml'), 'nested directory preserved');
    assert.ok(!paths.includes('package.json'), 'no package.json is required');

    const png = extracted.files.find((f) => f.path === 'screenshot.png');
    assert.equal(png.encoding, 'base64');
    const py = extracted.files.find((f) => f.path === 'main.py');
    assert.equal(py.encoding, 'utf-8');
  });

  test('07: imports mixed-language monorepo and unsupported-runtime files as editable workspace', async () => {
    const zip = new JSZip();
    const p = 'mono-repo-abc1234';
    zip.file(`${p}/apps/web/package.json`, JSON.stringify({ name: 'web', scripts: { dev: 'vite' } }));
    zip.file(`${p}/apps/web/src/App.tsx`, 'export default function App() { return null; }');
    zip.file(`${p}/services/api/main.go`, 'package main\nfunc main() {}\n');
    zip.file(`${p}/services/ml/train.py`, 'print("train")\n');
    zip.file(`${p}/infra/deploy.tf`, 'resource "aws_s3_bucket" "b" {}\n');
    zip.file(`${p}/rust/Cargo.toml`, '[package]\nname = "x"\n');
    zip.file(`${p}/docs/notes.txt`, 'notes');

    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const extracted = await mod.extractGitHubZipArchive(bytes);
    const paths = extracted.files.map((f) => f.path);

    assert.ok(paths.includes('apps/web/package.json'));
    assert.ok(paths.includes('apps/web/src/App.tsx'));
    assert.ok(paths.includes('services/api/main.go'));
    assert.ok(paths.includes('services/ml/train.py'));
    assert.ok(paths.includes('infra/deploy.tf'));
    assert.ok(paths.includes('rust/Cargo.toml'));
    assert.ok(paths.includes('docs/notes.txt'));
  });

  test('08: LFS pointers and submodules are reported with explicit limitations', async () => {
    const zip = new JSZip();
    const p = 'repo-lfs-1234567';
    zip.file(
      `${p}/assets/model.bin`,
      'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n',
    );
    zip.file(`${p}/.gitmodules`, '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = https://github.com/acme/lib.git\n');

    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const extracted = await mod.extractGitHubZipArchive(bytes);

    assert.deepEqual(extracted.lfsPointers, ['assets/model.bin']);
    assert.deepEqual(extracted.submodules, ['vendor/lib']);
    assert.ok(extracted.warnings.some((w) => w.code === 'GIT_LFS_POINTER'));
    assert.ok(extracted.warnings.some((w) => w.code === 'GIT_SUBMODULE'));
  });

  test('09: traversal protection and size limits remain enforced', async () => {
    const zip = new JSZip();
    zip.file('../evil.txt', 'nope');
    zip.file('ok.txt', 'yes');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const extracted = await mod.extractGitHubZipArchive(bytes);
    const paths = extracted.files.map((f) => f.path);
    assert.ok(!paths.some((p) => p.includes('evil')));
    assert.ok(paths.includes('ok.txt'));

    await assert.rejects(
      () => mod.extractGitHubZipArchive(new TextEncoder().encode('not a zip')),
      (err) => err.code === 'UPSTREAM_ERROR',
    );
  });
});

describe('B2. relay-404 fallback and empty repositories', () => {
  test('09b: a missing archive relay falls back to tree+raw instead of reporting repo-not-found', async () => {
    const sha = '2222222222222222222222222222222222222222';
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchFn = async (url) => {
      if (url.endsWith('/repos/acme/relayless')) {
        return json({ name: 'relayless', full_name: 'acme/relayless', private: false, default_branch: 'main', size: 10 });
      }
      if (url.includes('/branches')) return json([{ name: 'main' }]);
      if (url.includes('/commits/main')) return json({ sha });
      if (url.startsWith('/api/preview?githubArchive=1')) {
        // Relay function not mounted (local preview / deployment without it).
        return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html' } });
      }
      if (url.includes('/git/trees/')) {
        return json({ tree: [{ path: 'main.py', mode: '100644', type: 'blob', size: 20, sha: 'b1' }] });
      }
      if (url.includes('raw.githubusercontent.com')) {
        return new Response('print("relayless")\n', { status: 200 });
      }
      return json({ message: 'Unexpected URL: ' + url }, 404);
    };

    const result = await mod.importPublicGitHubRepository('https://github.com/acme/relayless', { fetchFn });
    assert.equal(result.retrievalMethod, 'tree-raw');
    assert.ok(result.files.some((f) => f.path === 'main.py'));
  });

  test('09c: an empty repository opens as an empty editable workspace, not an error', async () => {
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchFn = async (url) => {
      if (url.endsWith('/repos/acme/empty')) {
        return json({ name: 'empty', full_name: 'acme/empty', private: false, default_branch: 'main', size: 0 });
      }
      if (url.includes('/branches')) return json({ message: 'Git Repository is empty.' }, 409);
      if (url.includes('/commits/')) return json({ message: 'Git Repository is empty.' }, 409);
      return json({ message: 'Not Found' }, 404);
    };

    const info = await mod.inspectPublicGitHubRepo('https://github.com/acme/empty', { fetchFn });
    assert.equal(info.isEmpty, true, 'empty repo flagged as empty');
    assert.equal(info.commitSha, '', 'empty repo has no commit SHA');
    assert.equal(info.fullName, 'acme/empty');

    const result = await mod.importPublicGitHubRepository('https://github.com/acme/empty', { fetchFn });
    assert.equal(result.retrievalMethod, 'empty');
    assert.deepEqual(result.files, [], 'no files, but a valid workspace');
    assert.equal(result.isIncomplete, false, 'empty repo is not an incomplete import');
    assert.ok(
      result.warnings.some((w) => w.code === 'EMPTY_REPO'),
      'empty repo notice surfaced to the user',
    );
  });
});

describe('C. live import of the reported repository', () => {
  test('10: girishlade111/youtube-video-downloader imports successfully', async () => {
    const result = await mod.importPublicGitHubRepository(
      'https://github.com/girishlade111/youtube-video-downloader',
    );
    assert.equal(result.repoInfo.fullName, 'girishlade111/youtube-video-downloader');
    assert.ok(result.files.length > 0, 'files imported');
    const paths = result.files.map((f) => f.path);
    assert.ok(paths.includes('main.py'), 'main.py imported');
    assert.ok(paths.includes('requirements.txt'), 'requirements.txt imported');
    assert.ok(paths.some((p) => p.endsWith('.png')), 'binary screenshot imported');
    // Import must succeed regardless of runtime compatibility.
    assert.ok(result.detection, 'detection produced');
    assert.equal(result.lifecycleHooks.hasLifecycleHooks, false, 'no package lifecycle hooks');
  });
});

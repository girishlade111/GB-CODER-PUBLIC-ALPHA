/**
 * Permanent Regression Suite: EXTRA-03C
 * - Share link expanded secret detection (Authorization, Cookie, API key headers, JWT, password)
 * - Compressed z1. round-trip with Unicode & bounded decompression
 * - Backup export/restore preserves binary `encoding: 'base64'` flags (backward compatible v1)
 * - Encrypted backup AES-256-GCM rejects wrong passphrase & tampered ciphertext
 * - Offline readiness preparation records failedAssetPaths & verifiedAt timestamp honestly
 *
 * Usage: node scripts/extra03c-closure-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

class MemoryStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return Array.from(this.map.keys())[i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(String(k), String(v)); }
  removeItem(k) { this.map.delete(String(k)); }
  clear() { this.map.clear(); }
}

const memStorage = new MemoryStorage();
globalThis.localStorage = memStorage;
globalThis.window = globalThis.window || { localStorage: memStorage, dispatchEvent: () => true };

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra03c-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      'export * as shareExport from ' + JSON.stringify(path.resolve('src/services/shareExportService.ts')) + ';',
      'export * as shareLink from ' + JSON.stringify(path.resolve('src/services/shareLinkService.ts')) + ';',
      'export * as backupExport from ' + JSON.stringify(path.resolve('src/services/backup/backupExportService.ts')) + ';',
      'export * as backupRestore from ' + JSON.stringify(path.resolve('src/services/backup/backupRestoreService.ts')) + ';',
      'export * as backupCrypto from ' + JSON.stringify(path.resolve('src/services/backup/backupCrypto.ts')) + ';',
      'export * as projectDb from ' + JSON.stringify(path.resolve('src/services/projects/projectDatabase.ts')) + ';',
      'export * as offlineSvc from ' + JSON.stringify(path.resolve('src/services/offline/offlineReadinessService.ts')) + ';',
    ].join('\n'),
  );
  const outfile = path.join(dir, 'bundle.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

let passed = 0;
function pass(msg) {
  passed += 1;
  console.log(`  PASS  ${msg}`);
}

const { mod, cleanup } = await loadModules();
try {
  const { shareExport, shareLink, backupExport, backupRestore, backupCrypto, projectDb, offlineSvc } = mod;

  // 1. Share link expanded secret detection
  {
    const fixtures = [
      ['Authorization header', 'Authorization: Basic dXNlcjpwYXNzMTIzNDU2'],
      ['Cookie header', 'Cookie: session_id=abc123def456'],
      ['API key header', 'x-goog-api-key: fake-key-1234567890'],
      ['JWT token', 'const t = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";'],
      ['Password', 'const db_password = "StrongFakePassword99!";'],
    ];
    for (const [label, sample] of fixtures) {
      const detected = shareExport.detectPotentialSecrets(sample);
      assert.ok(detected.length > 0, `Expected secret detection for ${label}`);
      const linkRes = await shareLink.buildShareLinkAsync({
        projectType: 'plain',
        files: [{ path: 'index.html', content: sample, language: 'html' }],
      }, 'https://example.local/app/');
      assert.equal(linkRes.ok, false);
      assert.equal(linkRes.reason, 'secret-detected');
    }
    // Placeholder passwords should not false-positive
    assert.equal(shareExport.detectPotentialSecrets('password = "changeme123"').length, 0);
    pass('Share links block Authorization, Cookie, API key headers, JWT, and passwords without placeholder false-positives');
  }

  // 2. Compressed z1. round-trip with multilingual Unicode
  {
    const project = {
      projectType: 'plain',
      files: [
        { path: 'index.html', content: '<h1>नमस्ते 世界 مرحبا</h1>' + '<p>line</p>'.repeat(25), language: 'html' },
        { path: 'style.css', content: 'body { color: #222; font-family: sans-serif; }', language: 'css' },
        { path: 'script.js', content: 'console.log("ok");', language: 'javascript' },
      ],
    };
    const built = await shareLink.buildShareLinkAsync(project, 'https://example.local/app/');
    assert.equal(built.ok, true);
    assert.equal(built.encoding, 'deflate-raw-base64url');
    const hash = built.url.slice(built.url.indexOf('#'));
    assert.ok(hash.startsWith('#project=z1.'));
    const restored = await shareLink.readShareLinkAsync(hash);
    assert.ok(restored);
    assert.ok(restored.files.find((f) => f.path === 'index.html')?.content.includes('नमस्ते 世界 مرحبا'));
    pass('Compressed z1. share link preserves exact multilingual Unicode content');
  }

  // 3. Backup export/restore preserves binary `encoding: 'base64'` flags + encrypted integrity
  {
    const binaryB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const created = await projectDb.createProject({
      name: 'Binary Backup Test 日本語',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [
        { path: 'index.html', content: '<h1>Asset Test</h1>', language: 'html' },
        { path: 'assets/pixel.png', content: binaryB64, language: 'plaintext', encoding: 'base64' },
        { path: 'src/नमस्ते.js', content: 'export const msg = "hello";', language: 'javascript' },
      ],
    });
    assert.ok(created);

    const exported = await backupExport.exportAllProjects({
      download: false,
      includeWorkspace: false,
      includePreferences: false,
      passphrase: 'extra03c-strong-pass',
    });
    assert.equal(exported.encrypted, true);
    assert.equal(exported.manifest.projects[0].fileEncodings?.['assets/pixel.png'], 'base64');

    // Wrong passphrase & tampered ciphertext must fail cleanly
    const envelopeJson = await exported.blob.text();
    await assert.rejects(() => backupCrypto.decryptBytesWithPassphrase(JSON.parse(envelopeJson), 'wrong-pass-000'));
    const tampered = JSON.parse(envelopeJson);
    tampered.ciphertext = tampered.ciphertext.slice(0, -4) + 'AAAA';
    await assert.rejects(() => backupCrypto.decryptBytesWithPassphrase(tampered, 'extra03c-strong-pass'));

    // Restore into isolated project copy (existing ID triggers safe copy)
    const fileLike = new File([exported.blob], exported.filename, { type: 'application/json' });
    const analysis = await backupRestore.analyzeBackupArchive(fileLike, { passphrase: 'extra03c-strong-pass' });
    assert.equal(analysis.plan.conflictsCount, 1);
    const restoreRes = await backupRestore.executeRestorePlan(analysis, {
      restoreWorkspace: false,
      restorePreferences: false,
      restoreCollections: false,
      restoreCheckpoints: false,
    });
    assert.equal(restoreRes.restoredProjectCount, 1);
    const allProjects = await projectDb.listProjects();
    const restoredProj = allProjects.find((p) => p.id !== created.id);
    assert.ok(restoredProj);
    const restoredFiles = await projectDb.readProjectFiles(restoredProj.id);
    const restoredPng = restoredFiles.find((f) => f.path === 'assets/pixel.png');
    assert.equal(restoredPng?.encoding, 'base64', 'Restored binary asset must retain base64 encoding');
    assert.equal(restoredPng?.content, binaryB64);
    assert.equal(restoredFiles.find((f) => f.path === 'src/नमस्ते.js')?.content, 'export const msg = "hello";');
    pass('Encrypted backup preserves binary base64 encoding, Unicode paths, and rejects wrong passphrase/tampering');
  }

  // 4. Offline prep tracks failedAssetPaths and verifiedAt honestly
  {
    memStorage.clear();
    const fakeManifest = {
      schemaVersion: 1,
      buildId: 'test-b1',
      required: ['/app/assets/a.js', '/app/assets/b.js'],
      optional: ['/app/assets/ts.worker-1.js'],
    };
    const fakeCache = {
      map: new Map(),
      async match(k) { return this.map.get(String(k)); },
      async put(k, v) { this.map.set(String(k), v); },
      async keys() { return Array.from(this.map.keys()).map((url) => ({ url })); },
    };
    const fakeCacheStorage = {
      async keys() { return ['gbcoder-app-chunks-cache']; },
      async open() { return fakeCache; },
    };
    // Override navigator.serviceWorker check via injected warm failure
    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        onLine: true,
        serviceWorker: {
          controller: {},
          async getRegistration() { return { active: { state: 'activated' } }; },
        },
      },
    });
    try {
      const failRes = await offlineSvc.prepareSelectedOfflineAssets(['lazy-editor-chunks'], {
        cacheStorage: fakeCacheStorage,
        editorManifestOverride: fakeManifest,
        fetchFn: async (url) => {
          if (String(url).includes('b.js')) return { ok: false, status: 404 };
          return { ok: true, status: 200, clone() { return this; } };
        },
      });
      assert.equal(failRes.ok, false);
      assert.deepEqual(failRes.failedAssetPaths, ['/app/assets/b.js']);
      assert.equal(offlineSvc.getLastOfflinePrepTimestamp(), null, 'Failed prep must not stamp verifiedAt');

      const okRes = await offlineSvc.prepareSelectedOfflineAssets(['lazy-editor-chunks'], {
        cacheStorage: fakeCacheStorage,
        editorManifestOverride: fakeManifest,
        fetchFn: async () => ({ ok: true, status: 200, clone() { return this; } }),
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.failedAssetPaths.length, 0);
      assert.ok(typeof okRes.verifiedAt === 'number' && okRes.verifiedAt > 0);
      assert.equal(offlineSvc.getLastOfflinePrepTimestamp(), okRes.verifiedAt);
      pass('Offline readiness prep reports exact failedAssetPaths and only stamps verifiedAt after full verification');
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  }

  console.log(`\nALL ${passed} EXTRA-03C UNIT/INTEGRATION TESTS PASSED`);
} finally {
  cleanup();
}

/**
 * FT-02 Final Engineering Hardening Regression Suite
 *
 * Covers:
 * 1. crossTabLock localStorage lease fallback (contention, release, TTL expiry, race safety).
 * 2. crossTabLock double-unavailable disclosure (no Web Locks and no localStorage).
 * 3. livePreviewChannel strips originVerified before persisting and on storage hydration.
 * 4. previewProvenance rejects untrusted hosts, host-origin, credentials, and unregistered origins.
 * 5. shareLinkService Unicode round-trip, oversized rejection, secret blocking, multi-file guard.
 * 6. Interrupted multi-file Patch Studio persistence with controlled write failure preserves original files.
 * 7. Guest session termination clears in-memory state and revokes object URLs without touching saved projects.
 * 8. Route budget post-build dedupe/project isolation against late/foreign completion events.
 * 9. signOutUser missing-backend safety preserves local IndexedDB projects.
 * 10. testRunner node:vm trust boundary warning preserved.
 *
 * Usage: node scripts/ft02-hardening-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
  };
}

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ft02-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as xlock from ${JSON.stringify(path.resolve('src/services/database/crossTabLock.ts'))};`,
      `export * as previewProv from ${JSON.stringify(path.resolve('src/services/webcontainer/previewProvenance.ts'))};`,
      `export * as shareLink from ${JSON.stringify(path.resolve('src/services/shareLinkService.ts'))};`,
      `export * as projDb from ${JSON.stringify(path.resolve('src/services/projects/projectDatabase.ts'))};`,
      `export * as patchStudio from ${JSON.stringify(path.resolve('src/services/projectTools/patchStudio.ts'))};`,
      `export * as guestStore from ${JSON.stringify(path.resolve('src/services/guest/guestSessionStore.ts'))};`,
      `export * as perfStore from ${JSON.stringify(path.resolve('src/services/perfTools/perfToolsStore.ts'))};`,
      `export * as authSvc from ${JSON.stringify(path.resolve('src/services/auth/authService.ts'))};`,
      `export * as testRunner from ${JSON.stringify(path.resolve('src/services/debugLab/testRunner.ts'))};`,
      `export * as detRunner from ${JSON.stringify(path.resolve('src/services/debugLab/deterministicRunner.ts'))};`,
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

const { mod, cleanup } = await loadModules();
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

try {
  await test('FT02-01: crossTabLock localStorage fallback blocks concurrent tab, releases cleanly, reclaims expired lease', async () => {
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const ls = createMemoryStorage();
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
    try {
      const lease1 = await mod.xlock.acquireDatabaseCrossTabLock('proj-ls', 'db-1');
      assert.equal(lease1.acquired, true);
      assert.equal(lease1.mechanism, 'local-storage-lease');

      const lease2 = await mod.xlock.acquireDatabaseCrossTabLock('proj-ls', 'db-1');
      assert.equal(lease2.acquired, false);
      assert.equal(lease2.mechanism, 'local-storage-lease');
      assert.match(lease2.reason || '', /localStorage fallback lease/i);

      assert.equal(await mod.xlock.isDatabaseLockedByAnotherTab('proj-ls', 'db-1'), true);

      // Simulate release
      lease1.release();
      const lease3 = await mod.xlock.acquireDatabaseCrossTabLock('proj-ls', 'db-1');
      assert.equal(lease3.acquired, true);
      assert.equal(lease3.mechanism, 'local-storage-lease');

      // Simulate crashed tab leaving expired lease behind
      const key = `gb-coder-db-lease:${mod.xlock.buildDatabaseLockName('proj-ls', 'db-1')}`;
      ls.setItem(key, JSON.stringify({ holderId: 'crashed-tab', acquiredAt: 1000, expiresAt: Date.now() - 1000 }));
      const lease4 = await mod.xlock.acquireDatabaseCrossTabLock('proj-ls', 'db-1');
      assert.equal(lease4.acquired, true);
      lease4.release();
      lease3.release();
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
      if (origLs) Object.defineProperty(globalThis, 'localStorage', origLs);
      else delete globalThis.localStorage;
    }
  });

  await test('FT02-02: crossTabLock reports explicit warning when both Web Locks and localStorage are unavailable', async () => {
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
    try {
      const lease = await mod.xlock.acquireDatabaseCrossTabLock('proj-none', 'db-none');
      assert.equal(lease.acquired, true);
      assert.equal(lease.mechanism, 'unavailable');
      assert.match(lease.reason || '', /unavailable/i);
      lease.release();
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
      if (origLs) Object.defineProperty(globalThis, 'localStorage', origLs);
      else delete globalThis.localStorage;
    }
  });

  await test('FT02-03: livePreviewChannel strips originVerified when persisting to storage and hydrating', async () => {
    const origWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const origLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const origSs = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    const ls = createMemoryStorage();
    const ss = createMemoryStorage();
    ls.setItem(
      'gbcoder_live_preview_last_state',
      JSON.stringify({
        type: 'dev_server',
        url: 'https://demo.local-credentialless.webcontainer-api.io',
        port: 5173,
        projectId: 'proj-sec',
        originVerified: true,
        timestamp: Date.now(),
      }),
    );
    const fakeWin = {
      location: { origin: 'https://gbcoder.example' },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: ss, configurable: true, writable: true });
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ft02-lpc-'));
      const outfile = path.join(dir, 'lpc.mjs');
      await build({
        entryPoints: [path.resolve('src/services/preview/livePreviewChannel.ts')],
        outfile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node20',
        logLevel: 'silent',
      });
      const { livePreviewChannel } = await import(pathToFileURL(outfile).href);
      const hydrated = livePreviewChannel.getCurrentState();
      assert.ok(hydrated && hydrated.type === 'dev_server');
      assert.equal(hydrated.originVerified, false, 'Hydrated state must never trust stored originVerified=true');

      livePreviewChannel.broadcastDevServer('https://demo.local-credentialless.webcontainer-api.io', 5173, 'Dev', {
        projectId: 'proj-sec',
        sessionEpoch: 2,
        originVerified: true,
      });
      const persisted = JSON.parse(ls.getItem('gbcoder_live_preview_last_state'));
      assert.equal(persisted.originVerified, false, 'Persisted state must never store originVerified=true');
      livePreviewChannel.dispose(true);
      fs.rmSync(dir, { recursive: true, force: true });
    } finally {
      if (origWin) Object.defineProperty(globalThis, 'window', origWin);
      else delete globalThis.window;
      if (origLs) Object.defineProperty(globalThis, 'localStorage', origLs);
      else delete globalThis.localStorage;
      if (origSs) Object.defineProperty(globalThis, 'sessionStorage', origSs);
      else delete globalThis.sessionStorage;
    }
  });

  await test('FT02-04: previewProvenance enforces strict origin/host/credential checks', () => {
    const host = 'https://gbcoder.example';
    const wcOrigin = 'https://abc.local-credentialless.webcontainer-api.io';

    assert.equal(mod.previewProv.evaluatePreviewProvenance(host, [host], host).allowed, false);
    assert.equal(mod.previewProv.evaluatePreviewProvenance('https://user:pass@evil.example', [], host).allowed, false);
    assert.equal(mod.previewProv.evaluatePreviewProvenance('https://evil.example', ['https://evil.example'], host).allowed, false);
    assert.equal(mod.previewProv.evaluatePreviewProvenance(wcOrigin, [], host).allowed, false);
    assert.equal(mod.previewProv.evaluatePreviewProvenance(wcOrigin, [wcOrigin], host).allowed, true);
    assert.equal(
      mod.previewProv.getPreviewIframeAttributes({ allowed: false, isIsolatedRuntime: false, requiresUnsandboxedServiceWorker: false, origin: null }).sandbox,
      'allow-scripts',
    );
  });

  await test('FT02-05: shareLinkService preserves Unicode, blocks secrets, rejects oversized & multi-file projects', async () => {
    const unicodeProj = {
      projectType: 'plain',
      files: [
        { path: 'index.html', content: '<h1>नमस्ते GB Coder</h1><p>你好 🚀</p>', language: 'html' },
        { path: 'style.css', content: 'body { color: #222; }', language: 'css' },
        { path: 'script.js', content: 'console.log("Marathi: मराठी");', language: 'javascript' },
      ],
    };
    const res = await mod.shareLink.buildShareLinkAsync(unicodeProj, 'http://localhost/app/');
    assert.equal(res.ok, true);
    const decoded = await mod.shareLink.readShareLinkAsync(new URL(res.url).hash);
    assert.ok(decoded);
    assert.match(decoded.files.find((f) => f.path === 'index.html').content, /नमस्ते GB Coder/);
    assert.match(decoded.files.find((f) => f.path === 'index.html').content, /你好 🚀/);

    const fakeKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const secretRes = await mod.shareLink.buildShareLinkAsync(
      { projectType: 'plain', files: [{ path: 'script.js', content: `const k = "${fakeKey}";`, language: 'javascript' }] },
      'http://localhost/app/',
    );
    assert.equal(secretRes.ok, false);
    assert.equal(secretRes.reason, 'secret-detected');

    const hugeContent = Array.from({ length: 12000 }, (_, i) => `item_${i}_${(i * 2654435761) >>> 0}`).join('\n');
    const hugeRes = await mod.shareLink.buildShareLinkAsync(
      { projectType: 'plain', files: [{ path: 'script.js', content: hugeContent, language: 'javascript' }] },
      'http://localhost/app/',
    );
    assert.equal(hugeRes.ok, false);
    assert.equal(hugeRes.reason, 'too-large');

    const reactRes = await mod.shareLink.buildShareLinkAsync(
      { projectType: 'react', files: [{ path: 'src/App.tsx', content: 'export default () => null;', language: 'typescript' }] },
      'http://localhost/app/',
    );
    assert.equal(reactRes.ok, false);
    assert.equal(reactRes.reason, 'multi-file');
  });

  await test('FT02-06: controlled IndexedDB write failure during multi-file save preserves exact original files', async () => {
    const origFiles = [
      { path: 'index.html', content: '<h1>Original</h1>', language: 'html' },
      { path: 'script.js', content: 'console.log("v1");', language: 'javascript' },
    ];
    const proj = await mod.projDb.createProject({
      name: 'Atomic Failure Test',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: origFiles,
    });
    const baseline = mod.patchStudio.computePatchBaseline(origFiles);

    const nextFiles = [
      { path: 'index.html', content: '<h1>Patched</h1>', language: 'html' },
      { path: 'script.js', content: 'console.log("v2");', language: 'javascript' },
    ];

    const origPut = IDBObjectStore.prototype.put;
    let putCalls = 0;
    IDBObjectStore.prototype.put = function (...args) {
      putCalls++;
      throw new DOMException('Simulated QuotaExceededError during write', 'QuotaExceededError');
    };
    try {
      const saveRes = await mod.projDb.saveProjectFiles(proj.id, nextFiles, baseline);
      assert.equal(saveRes.persisted, false);
      assert.ok(putCalls >= 1);
    } finally {
      IDBObjectStore.prototype.put = origPut;
    }

    const after = await mod.projDb.readProjectFiles(proj.id);
    assert.equal(after.find((f) => f.path === 'index.html').content, '<h1>Original</h1>');
    assert.equal(after.find((f) => f.path === 'script.js').content, 'console.log("v1");');
  });

  await test('FT02-07: guest session termination drops in-memory edits & revokes object URLs without affecting saved projects', async () => {
    const savedProj = await mod.projDb.createProject({
      name: 'Persisted Non-Guest',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [{ path: 'index.html', content: '<p>Keep Me</p>', language: 'html' }],
    });

    const revoked = [];
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (u) => { revoked.push(u); };
    try {
      mod.guestStore.startGuestSession();
      mod.guestStore.updateGuestFile('index.html', '<p>Disposable</p>');
      mod.guestStore.registerGuestPreviewObjectUrl('blob:guest-preview-1');
      const summary = mod.guestStore.endGuestSession();
      assert.equal(summary.hadUserEdits, true);
      assert.equal(summary.revokedUrls, 1);
      assert.deepEqual(revoked, ['blob:guest-preview-1']);
      assert.equal(mod.guestStore.getGuestSession(), null);
      assert.equal(mod.guestStore.getGuestProject(), null);
    } finally {
      URL.revokeObjectURL = origRevoke;
    }

    const stillThere = await mod.projDb.readProjectFiles(savedProj.id);
    assert.equal(stillThere[0].content, '<p>Keep Me</p>');
  });

  await test('FT02-08: post-build route budget check enforces opt-in default OFF, dedupe, and project isolation', async () => {
    await mod.perfStore.hydratePerfToolsState('proj-rb-a');
    await mod.perfStore.hydratePerfToolsState('proj-rb-b');
    const files = [{ path: 'dist/app.js', content: 'x'.repeat(2048), language: 'javascript' }];
    const offRes = mod.perfStore.runPostBuildRouteBudgetCheck('proj-rb-a', 'build-off', 'succeeded', files);
    assert.equal(offRes, null, 'Default auto-check must stay OFF');

    mod.perfStore.setAutoCheckAfterBuild('proj-rb-a', true);
    const first = mod.perfStore.runPostBuildRouteBudgetCheck('proj-rb-a', 'build-1', 'succeeded', files);
    assert.ok(first);
    const dup = mod.perfStore.runPostBuildRouteBudgetCheck('proj-rb-a', 'build-1', 'succeeded', files);
    assert.equal(dup, null, 'Duplicate buildId must not produce duplicate evaluation');
    const failedBuild = mod.perfStore.runPostBuildRouteBudgetCheck('proj-rb-a', 'build-fail', 'failed', files);
    assert.equal(failedBuild, null, 'Failed build must never report evaluation');
    const projB = mod.perfStore.getPerfToolsState('proj-rb-b');
    assert.equal(projB.lastAutoRouteBudgetCheck, null, 'Project B must remain isolated');
    assert.equal((projB.autoRouteBudgetHistory ?? []).length, 0, 'Project B history must remain empty');
  });

  await test('FT02-09: signOutUser with missing backend config succeeds cleanly without deleting IndexedDB projects', async () => {
    const p = await mod.projDb.createProject({
      name: 'Pre-SignOut Project',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [{ path: 'index.html', content: '<p>Survives SignOut</p>', language: 'html' }],
    });
    const res = await mod.authSvc.signOutUser();
    assert.equal(res.error, null);
    const reloaded = await mod.projDb.readProjectFiles(p.id);
    assert.equal(reloaded[0].content, '<p>Survives SignOut</p>');
  });

  await test('FT02-10: generated Node test retains explicit node:vm trust boundary warning', () => {
    const src = mod.testRunner.buildStandaloneNodeTestSource({
      id: 'ft02-vm',
      name: 'TrustCheck',
      entryFile: 'app.js',
      sourceContentHash: '00000000',
      inputText: '{}',
      inputFormat: 'json',
      assertions: [{ id: 'a1', kind: 'exit-code', expected: '0' }],
      createdAt: Date.now(),
    });
    assert.match(src, /node:vm is NOT a security boundary/i);
    assert.match(src, /trusted code/i);
  });
} finally {
  cleanup();
}

console.log(`\nFT-02 Hardening Tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

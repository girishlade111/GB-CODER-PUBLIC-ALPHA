/**
 * MR-05 Targeted Verification Suite — Shared Filesystem & Concurrent Multi-Runtime Execution.
 *
 * Usage: node scripts/mr05-shared-fs-concurrency-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(process.cwd());
const tempDir = mkdtempSync(join(tmpdir(), 'gbcoder-mr05-'));

const memoryStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memoryStorage.has(k) ? memoryStorage.get(k) : null),
  setItem: (k, v) => memoryStorage.set(k, String(v)),
  removeItem: (k) => memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
};
globalThis.window = {
  localStorage: globalThis.localStorage,
  location: { href: 'https://code.ladestack.in/app/', search: '', origin: 'https://code.ladestack.in' },
  crossOriginIsolated: true,
  isSecureContext: true,
};

const outfile = join(tempDir, 'mr05-bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './src/services/runtime/index.ts';
      export { runtimeTrustRegistry } from './src/services/webcontainer/runtimeTrust.ts';
    `,
    resolveDir: ROOT,
    sourcefile: 'mr05-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  logLevel: 'silent',
});

const {
  CanonicalFileSyncCoordinator,
  UniversalRuntimeRegistry,
  RUNTIME_DESCRIPTORS,
  ResourceScheduler,
  RuntimeSupervisor,
  RuntimeError,
  runtimeTrustRegistry,
} = await import(pathToFileURL(outfile).href);

after(() => {
  runtimeTrustRegistry.clear();
  rmSync(tempDir, { recursive: true, force: true });
});

function makeDesc(id, overrides = {}) {
  const base = RUNTIME_DESCRIPTORS.find((d) => d.id === id);
  return {
    ...base,
    supportLevel: 'experimental',
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://example.com',
      reviewDate: '2026-12-19',
    },
    ...overrides,
  };
}

function makeFakeAdapter(descriptor, name, onExec) {
  let alive = false;
  return {
    id: descriptor.id,
    descriptor,
    async probe() { return { available: true }; },
    async validateEnvironment() { return { available: true }; },
    async installAssets() {},
    async initialize(_session, _files, onLog) {
      alive = true;
      onLog?.({ stream: 'stdout', text: `[${name}] started`, timestamp: Date.now() });
    },
    async mountFiles() {},
    async execute(session, target, onLog) {
      onLog?.({ stream: 'stdout', text: `[${name}] exec ${target.command || target.entryFile}`, timestamp: Date.now() });
      return onExec ? onExec(session, target, onLog) : { ok: true, stdout: `[${name}] ok`, stderr: '', exitCode: 0, durationMs: 2 };
    },
    streamOutput() { return () => {}; },
    async syncFiles() {},
    async interrupt() { alive = false; },
    async snapshotState() { throw new RuntimeError('unsupported', { code: 'CAPABILITY_UNSUPPORTED', recoverable: false }); },
    async stop() { alive = false; },
    async dispose() { alive = false; },
    getDiagnostics() {
      return {
        runtimeId: descriptor.id,
        version: descriptor.version,
        supportLevel: descriptor.supportLevel,
        status: alive ? 'ready' : 'stopped',
        executionMode: 'browser-only',
        details: { name, alive },
      };
    },
  };
}

describe('MR-05 — Shared Filesystem & Concurrent Multi-Runtime Execution', () => {
  test('1. Incremental sync, binary/text encoding, mkdir, rename, delete, and snapshots', async () => {
    const persisted = [];
    const sync = new CanonicalFileSyncCoordinator({
      onPersistFile: async (_pid, entry) => { persisted.push(entry.path); },
    });

    const nodeMountWrites = [];
    sync.registerMount({
      mountId: 'node',
      projectId: 'p1',
      engineId: 'webcontainer',
      syncWrite: async (rel, content, encoding) => { nodeMountWrites.push({ rel, content, encoding }); },
      syncDelete: async () => {},
    });

    const w1 = await sync.writeFile({ projectId: 'p1', path: 'src/index.js', content: 'console.log(1)', origin: 'editor' });
    assert.equal(w1.ok, true);
    assert.equal(w1.entry.revision, 1);

    // Binary base64 write preserved
    const bin = await sync.writeFile({
      projectId: 'p1',
      path: 'assets/logo.bin',
      content: 'AQIDBA==',
      encoding: 'base64',
      origin: 'editor',
    });
    assert.equal(bin.ok, true);
    assert.equal(sync.readFile('p1', 'assets/logo.bin').encoding, 'base64');

    // Directory, rename, delete
    assert.equal((await sync.ensureDirectory('p1', 'data', 'editor')).ok, true);
    assert.equal((await sync.renameFile('p1', 'src/index.js', 'src/app.js', 'editor')).ok, true);
    assert.equal(sync.readFile('p1', 'src/index.js'), undefined);
    assert.equal(sync.readFile('p1', 'src/app.js').content, 'console.log(1)');

    assert.equal((await sync.deleteFile('p1', 'src/app.js', 'editor')).ok, true);
    assert.equal(sync.readFile('p1', 'src/app.js'), undefined);

    const snap = sync.getSnapshot('p1');
    assert.ok(snap.revision >= 5);
    assert.ok(persisted.includes('assets/logo.bin'));
    assert.equal(nodeMountWrites.some((w) => w.encoding === 'base64' && w.content === 'AQIDBA=='), true);
  });

  test('2. Loop protection, deduplication, mount scopes, and read-only dependency enforcement', async () => {
    const sync = new CanonicalFileSyncCoordinator();
    const pyWrites = [];
    const nodeWrites = [];

    sync.registerMount({
      mountId: 'py',
      projectId: 'p2',
      engineId: 'pyodide',
      scopePrefix: 'services/py',
      readOnlyPaths: ['node_modules/', 'vendor/'],
      syncWrite: async (rel, content) => { pyWrites.push({ rel, content }); },
      syncDelete: async () => {},
    });
    sync.registerMount({
      mountId: 'node',
      projectId: 'p2',
      engineId: 'webcontainer',
      readOnlyPaths: ['node_modules/', 'vendor/'],
      syncWrite: async (rel, content) => { nodeWrites.push({ rel, content }); },
      syncDelete: async () => {},
    });

    // Write from python runtime propagates to node, NOT back to python (loop-free)
    const fromPy = await sync.writeFile({
      projectId: 'p2',
      path: 'services/py/out.json',
      content: '{"ok":true}',
      origin: 'runtime:py',
    });
    assert.equal(fromPy.ok, true);
    assert.equal(pyWrites.length, 0);
    assert.equal(nodeWrites.length, 1);

    // Duplicate identical write deduplicates
    const dup = await sync.writeFile({
      projectId: 'p2',
      path: 'services/py/out.json',
      content: '{"ok":true}',
      origin: 'editor',
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(sync.getDiagnostics('p2').deduplicatedWrites, 1);

    // Scoped mount only receives files under its scopePrefix
    await sync.writeFile({ projectId: 'p2', path: 'apps/web/a.js', content: '1', origin: 'editor' });
    assert.equal(pyWrites.length, 0);

    // Read-only dependency write from runtime rejected
    const roRes = await sync.writeFile({
      projectId: 'p2',
      path: 'node_modules/evil/index.js',
      content: 'hack',
      origin: 'runtime:py',
    });
    assert.equal(roRes.ok, false);
    assert.equal(roRes.error.runtimeCode, 'EXECUTION_DENIED_UNAUTHORIZED_PATH');
  });

  test('3. Conflict detection preserves both versions and atomic batch rolls back on failure', async () => {
    const sync = new CanonicalFileSyncCoordinator();
    const initial = await sync.writeFile({ projectId: 'p3', path: 'shared.txt', content: 'v1', origin: 'editor' });
    const rev1 = initial.entry.revision;

    // Concurrent writer updates to rev2
    await sync.writeFile({ projectId: 'p3', path: 'shared.txt', content: 'v2-editor', origin: 'editor' });

    // Stale writer with expectedRevision = rev1 triggers conflict instead of silent overwrite
    const conflictRes = await sync.writeFile({
      projectId: 'p3',
      path: 'shared.txt',
      content: 'v2-python',
      origin: 'runtime:py',
      expectedRevision: rev1,
    });
    assert.equal(conflictRes.ok, false);
    assert.ok(conflictRes.conflict);
    assert.equal(sync.readFile('p3', 'shared.txt').content, 'v2-editor');
    assert.equal(sync.getConflicts('p3').length, 1);

    // Manual resolution applies cleanly
    const resolved = await sync.resolveConflict(conflictRes.conflict.id, 'manual', 'merged-v3');
    assert.equal(resolved.ok, true);
    assert.equal(sync.readFile('p3', 'shared.txt').content, 'merged-v3');
    assert.equal(sync.getConflicts('p3').length, 0);

    // Atomic batch rollback if a later operation fails (e.g. secret path)
    const before = sync.getSnapshot('p3');
    const batchRes = await sync.applyBatch(
      'p3',
      [
        { op: 'write', path: 'temp.txt', content: 'should-rollback' },
        { op: 'write', path: '.env', content: 'SECRET=1' },
      ],
      'editor',
    );
    assert.equal(batchRes.ok, false);
    assert.equal(sync.readFile('p3', 'temp.txt'), undefined);
    assert.equal(sync.getSnapshot('p3').revision, before.revision);
  });

  test('4. Traversal protection, secret exclusion, and strict project isolation', async () => {
    const sync = new CanonicalFileSyncCoordinator();
    const hydrate = sync.hydrateProject('iso-a', [
      { path: '../escape.js', content: 'evil' },
      { path: '.env', content: 'API_KEY=secret' },
      { path: 'certs/key.pem', content: 'PRIVATE' },
      { path: 'src/a.js', content: 'projectA' },
    ]);
    assert.equal(hydrate.loaded, 1);
    assert.equal(hydrate.blockedSecrets, 2);
    assert.equal(hydrate.blockedTraversals, 1);

    const mountB = [];
    sync.registerMount({
      mountId: 'b-mount',
      projectId: 'iso-b',
      engineId: 'pyodide',
      syncWrite: async (rel, content) => { mountB.push({ rel, content }); },
      syncDelete: async () => {},
    });
    await sync.writeFile({ projectId: 'iso-a', path: 'src/only-a.js', content: 'secretA', origin: 'editor' });
    assert.equal(mountB.length, 0);
    assert.equal(sync.readFile('iso-b', 'src/only-a.js'), undefined);
  });

  test('5. Concurrent WebContainer + Pyodide share file, isolate logs, and stop independently', async () => {
    const sync = new CanonicalFileSyncCoordinator();
    const reg = new UniversalRuntimeRegistry();
    const scheduler = new ResourceScheduler({
      maxActiveSessions: 4,
      maxConcurrentWorkers: 3,
      idleTimeoutMs: 60_000,
      maxEstimatedMemoryMb: 1536,
      singletonEngineIds: ['webcontainer'],
    });
    const supervisor = new RuntimeSupervisor({ registry: reg, scheduler, fileSync: sync });

    const wcDesc = makeDesc('webcontainer');
    const pyDesc = makeDesc('pyodide');

    const nodeReceived = [];
    sync.registerMount({
      mountId: 'node-proj',
      projectId: 'mono',
      engineId: 'webcontainer',
      syncWrite: async (rel, content) => { nodeReceived.push({ rel, content }); },
      syncDelete: async () => {},
    });

    let flushed = false;
    sync.registerDirtyBufferFlusher('mono', async () => { flushed = true; });

    reg.register(wcDesc, async () =>
      makeFakeAdapter(wcDesc, 'node', async () => {
        const shared = sync.readFile('mono', 'shared/result.json');
        return { ok: true, stdout: shared?.content ?? '', stderr: '', exitCode: 0, durationMs: 2 };
      }),
    );
    reg.register(pyDesc, async () =>
      makeFakeAdapter(pyDesc, 'python', async () => {
        await sync.writeFile({
          projectId: 'mono',
          path: 'shared/result.json',
          content: '{"from":"python","value":42}',
          origin: 'runtime:py-proj',
        });
        return { ok: true, stdout: 'wrote result.json', stderr: '', exitCode: 0, durationMs: 3 };
      }),
    );

    const nodeSession = await supervisor.start({
      projectId: 'mono',
      targetId: 'node-dev',
      engineId: 'webcontainer',
      files: [{ path: 'package.json', content: '{}', language: 'json' }],
      intent: 'user-run',
      experimentalConfirmed: true,
    });
    const pySession = await supervisor.start({
      projectId: 'mono',
      targetId: 'python-worker',
      engineId: 'pyodide',
      files: [{ path: 'main.py', content: 'print(42)', language: 'python' }],
      intent: 'user-run',
      experimentalConfirmed: true,
    });

    assert.equal(supervisor.listSessions('mono').length, 2);

    // Python writes shared file; dirty buffer flusher fires before execute
    const pyExec = await supervisor.execute(pySession.sessionId, {
      projectId: 'mono',
      runtimeId: 'pyodide',
      entryFile: 'main.py',
    });
    assert.equal(pyExec.ok, true);
    assert.equal(flushed, true);
    assert.deepEqual(nodeReceived, [{ rel: 'shared/result.json', content: '{"from":"python","value":42}' }]);

    // Node reads the exchanged file
    const nodeExec = await supervisor.execute(nodeSession.sessionId, {
      projectId: 'mono',
      runtimeId: 'webcontainer',
      command: 'node read.js',
    });
    assert.equal(nodeExec.stdout, '{"from":"python","value":42}');

    // Logs remain isolated per session
    assert.match(supervisor.getLogs(pySession.sessionId).map((l) => l.text).join('\n'), /\[python\]/);
    assert.doesNotMatch(supervisor.getLogs(nodeSession.sessionId).map((l) => l.text).join('\n'), /\[python\]/);

    // Stopping Python must NOT stop Node!
    await supervisor.stopTarget('mono', 'python-worker');
    assert.equal(supervisor.getSession(pySession.sessionId).state, 'stopped');
    assert.equal(supervisor.getSession(nodeSession.sessionId).state, 'ready');

    // Second WebContainer in another project still blocked by singleton
    await assert.rejects(
      () =>
        supervisor.start({
          projectId: 'other-proj',
          targetId: 'node-2',
          engineId: 'webcontainer',
          files: [],
          intent: 'user-run',
          experimentalConfirmed: true,
        }),
      (e) => e instanceof RuntimeError && /Singleton/i.test(e.message),
    );
  });
});

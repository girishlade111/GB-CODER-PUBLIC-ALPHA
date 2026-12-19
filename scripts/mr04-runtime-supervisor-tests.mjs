/**
 * MR-04 Targeted Verification Suite — Runtime Supervisor, Cache, Installer & Scheduler.
 *
 * Usage: node scripts/mr04-runtime-supervisor-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(process.cwd());
const tempDir = mkdtempSync(join(tmpdir(), 'gbcoder-mr04-'));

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

const outfile = join(tempDir, 'mr04-bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './src/services/runtime/index.ts';
      export { runtimeTrustRegistry } from './src/services/webcontainer/runtimeTrust.ts';
    `,
    resolveDir: ROOT,
    sourcefile: 'mr04-entry.ts',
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
  UniversalRuntimeRegistry,
  RUNTIME_DESCRIPTORS,
  RuntimeError,
  RuntimeCacheManager,
  RuntimeInstaller,
  ResourceScheduler,
  RuntimeSupervisor,
  createCapabilityUnsupportedError,
  runtimeTrustRegistry,
} = await import(pathToFileURL(outfile).href);

after(() => {
  runtimeTrustRegistry.clear();
  rmSync(tempDir, { recursive: true, force: true });
});

function makeDescriptor(overrides = {}) {
  const base = RUNTIME_DESCRIPTORS.find((d) => d.id === 'pyodide');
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

function makeFakeAdapter(descriptor, hooks = {}) {
  let active = false;
  const listeners = new Set();
  return {
    id: descriptor.id,
    descriptor,
    async probe() { return { available: true }; },
    async validateEnvironment() { return { available: true }; },
    async installAssets() {},
    async initialize(_session, _files, onLog) {
      if (hooks.initDelayMs) {
        await new Promise((r) => setTimeout(r, hooks.initDelayMs));
      }
      if (hooks.onInit) await hooks.onInit();
      active = true;
      onLog?.({ stream: 'stdout', text: 'ready with ghp_123456789012345678901234567890123456', timestamp: Date.now() });
    },
    async mountFiles() {},
    async execute(_session, target, onLog) {
      if (hooks.onExecute) return hooks.onExecute(target, onLog);
      onLog?.({ stream: 'stdout', text: 'ran ok e2b_secretkey123456789', timestamp: Date.now() });
      return { ok: true, stdout: 'ok', stderr: '', exitCode: 0, durationMs: 5 };
    },
    streamOutput(_session, listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async syncFiles() {},
    async interrupt() { hooks.onInterrupt?.(); active = false; },
    async snapshotState() {
      if (hooks.supportsSnapshot) return { saved: true };
      throw createCapabilityUnsupportedError(descriptor.id, 'snapshotState');
    },
    async stop() { hooks.onStop?.(); active = false; },
    async dispose() { hooks.onDispose?.(); active = false; listeners.clear(); },
    getDiagnostics() {
      return {
        runtimeId: descriptor.id,
        version: descriptor.version,
        supportLevel: descriptor.supportLevel,
        status: active ? 'ready' : 'stopped',
        executionMode: 'browser-only',
        details: { fake: true },
      };
    },
  };
}

describe('MR-04 — Runtime Supervisor, Cache, Installer & Resource Management', () => {
  test('1. Lazy boot, duplicate-start prevention, lifecycle events, timing, and redacted logs', async () => {
    const reg = new UniversalRuntimeRegistry();
    const desc = makeDescriptor({ id: 'py-test' });
    let factoryCalls = 0;
    let initCalls = 0;
    reg.register(desc, async () => {
      factoryCalls += 1;
      return makeFakeAdapter(desc, {
        initDelayMs: 20,
        onInit: async () => { initCalls += 1; },
      });
    });

    const supervisor = new RuntimeSupervisor({
      registry: reg,
      cache: new RuntimeCacheManager('test-cache-1'),
      installer: new RuntimeInstaller(new RuntimeCacheManager('test-cache-1')),
      scheduler: new ResourceScheduler(),
    });

    // Registration alone never loads adapter
    assert.equal(factoryCalls, 0);

    const events = [];
    supervisor.subscribe((ev) => events.push(`${ev.from}->${ev.to}`));

    const req = {
      projectId: 'proj-1',
      targetId: 'main',
      engineId: 'py-test',
      files: [{ path: 'main.py', content: 'print(1)', language: 'python' }],
      intent: 'user-run',
      experimentalConfirmed: true,
    };
    const [s1, s2] = await Promise.all([supervisor.start(req), supervisor.start(req)]);
    assert.equal(s1.sessionId, s2.sessionId);
    assert.equal(factoryCalls, 1);
    assert.equal(initCalls, 1);
    assert.equal(s1.state, 'ready');
    assert.equal(typeof s1.startupMs, 'number');
    assert.ok(events.includes('stopped->resolving'));
    assert.ok(events.includes('initializing->ready'));

    const execRes = await supervisor.execute(s1.sessionId, {
      projectId: 'proj-1',
      runtimeId: 'py-test',
      entryFile: 'main.py',
    });
    assert.equal(execRes.ok, true);

    const logs = supervisor.getLogs(s1.sessionId).map((l) => l.text).join('\n');
    assert.equal(logs.includes('ghp_123456'), false);
    assert.equal(logs.includes('e2b_secretkey'), false);

    const diag = supervisor.getDiagnostics(s1.sessionId);
    assert.equal(diag.executionMode, 'browser-only');
    assert.equal(diag.resources.memoryValuesAreEstimates, true);

    await supervisor.stop(s1.sessionId);
    assert.equal(supervisor.getSession(s1.sessionId).state, 'stopped');
  });

  test('2. Trust, licensing, passive intent, and experimental confirmation gates cannot be bypassed', async () => {
    runtimeTrustRegistry.clear();
    const reg = new UniversalRuntimeRegistry();
    const restrictedDesc = makeDescriptor({
      id: 'restricted-rt',
      license: {
        spdx: 'Proprietary-Restricted',
        commercialUseStatus: 'restricted',
        redistributionStatus: 'restricted',
        upstreamSource: 'https://example.com',
        reviewDate: '2026-12-19',
      },
    });
    const expDesc = makeDescriptor({ id: 'exp-rt' });
    reg.register(restrictedDesc, async () => makeFakeAdapter(restrictedDesc));
    reg.register(expDesc, async () => makeFakeAdapter(expDesc));

    const supervisor = new RuntimeSupervisor({ registry: reg, scheduler: new ResourceScheduler() });

    // Passive auto-detect and remote-exec always rejected
    await assert.rejects(
      () => supervisor.start({ projectId: 'p1', engineId: 'exp-rt', files: [], intent: 'auto-detect' }),
      (e) => e instanceof RuntimeError,
    );
    await assert.rejects(
      () => supervisor.start({ projectId: 'p1', engineId: 'exp-rt', files: [], intent: 'remote-exec' }),
      (e) => e instanceof RuntimeError && e.runtimeCode === 'REMOTE_EXECUTION_DISABLED',
    );

    // Experimental confirmation CANNOT override restricted license
    await assert.rejects(
      () =>
        supervisor.start({
          projectId: 'p1',
          engineId: 'restricted-rt',
          files: [],
          intent: 'user-run',
          experimentalConfirmed: true,
        }),
      (e) => e instanceof RuntimeError,
    );

    // Experimental confirmation CANNOT override untrusted imported repo
    runtimeTrustRegistry.setTrust('untrusted-p', 'untrusted', { userConsented: false });
    await assert.rejects(
      () =>
        supervisor.start({
          projectId: 'untrusted-p',
          engineId: 'exp-rt',
          files: [],
          intent: 'user-run',
          trustLevel: 'untrusted',
          experimentalConfirmed: true,
        }),
      (e) => e instanceof RuntimeError,
    );

    // Explicitly unconfirmed experimental engine blocked
    await assert.rejects(
      () =>
        supervisor.start({
          projectId: 'trusted-p',
          engineId: 'exp-rt',
          files: [],
          intent: 'user-run',
          experimentalConfirmed: false,
        }),
      (e) => e instanceof RuntimeError,
    );
  });

  test('3. Bounded retries, crash recovery, cancel during init, project switch, and suspend/resume', async () => {
    const reg = new UniversalRuntimeRegistry();
    const desc = makeDescriptor({ id: 'retry-rt' });
    let initAttempt = 0;
    let disposedCount = 0;
    reg.register(desc, async () =>
      makeFakeAdapter(desc, {
        supportsSnapshot: false,
        onInit: async () => {
          initAttempt += 1;
          if (initAttempt === 1) throw new Error('transient init crash');
        },
        onDispose: () => { disposedCount += 1; },
      }),
    );

    const supervisor = new RuntimeSupervisor({ registry: reg, scheduler: new ResourceScheduler() });
    const session = await supervisor.start({
      projectId: 'proj-r',
      engineId: 'retry-rt',
      files: [],
      intent: 'user-run',
      maxRetries: 2,
      experimentalConfirmed: true,
    });
    assert.equal(session.state, 'ready');
    assert.equal(session.retryCount, 1);
    assert.equal(initAttempt, 2);

    // Unsupported suspend throws typed CAPABILITY_UNSUPPORTED (never fakes success)
    await assert.rejects(
      () => supervisor.suspend(session.sessionId),
      (e) => e instanceof RuntimeError && e.runtimeCode === 'CAPABILITY_UNSUPPORTED',
    );

    // Crash recovery resets and re-initializes cleanly
    const recovered = await supervisor.recover(session.sessionId);
    assert.equal(recovered.state, 'ready');

    // Switching projects cleans up previous project's session
    await supervisor.switchProject('other-proj');
    assert.equal(supervisor.getSession(session.sessionId).state, 'stopped');
    assert.ok(disposedCount >= 2);

    // Cancellation during initialization cleans up without orphan
    const slowDesc = makeDescriptor({ id: 'slow-rt' });
    reg.register(slowDesc, async () => makeFakeAdapter(slowDesc, { initDelayMs: 60 }));
    const controller = new AbortController();
    const slowPromise = supervisor.start({
      projectId: 'proj-c',
      engineId: 'slow-rt',
      files: [],
      intent: 'user-run',
      signal: controller.signal,
      experimentalConfirmed: true,
    });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(
      () => slowPromise,
      (e) => e instanceof RuntimeError && e.runtimeCode === 'EXECUTION_CANCELLED',
    );

    // Snapshot-capable engine supports suspend + resume
    const snapDesc = makeDescriptor({ id: 'snap-rt' });
    reg.register(snapDesc, async () => makeFakeAdapter(snapDesc, { supportsSnapshot: true }));
    const snapSess = await supervisor.start({
      projectId: 'proj-s',
      engineId: 'snap-rt',
      files: [],
      intent: 'user-run',
      experimentalConfirmed: true,
    });
    await supervisor.suspend(snapSess.sessionId);
    assert.equal(supervisor.getSession(snapSess.sessionId).state, 'suspended');
    const resumed = await supervisor.resume(snapSess.sessionId);
    assert.equal(resumed.state, 'ready');
  });

  test('4. RuntimeCacheManager & RuntimeInstaller enforce pinning, SHA-256, dedupe, offline reuse, LRU eviction', async () => {
    const cache = new RuntimeCacheManager('mr04-test-cache');
    const installer = new RuntimeInstaller(cache);
    const desc = makeDescriptor({ id: 'asset-rt', version: '1.2.3' });
    const payload = new TextEncoder().encode('hello-wasm-bytes');
    const sha256 = createHash('sha256').update(payload).digest('hex');

    // Rejects floating/insecure URLs
    await assert.rejects(
      () => installer.installAsset({ descriptor: desc, url: 'https://cdn.example.com/pkg/latest/a.wasm' }),
      (e) => e instanceof RuntimeError && e.runtimeCode === 'ENVIRONMENT_INVALID',
    );
    await assert.rejects(
      () => installer.installAsset({ descriptor: desc, url: 'http://cdn.example.com/pkg/1.2.3/a.wasm' }),
      (e) => e instanceof RuntimeError && e.runtimeCode === 'ENVIRONMENT_INVALID',
    );

    // Rejects mismatched SHA-256
    let fetchCount = 0;
    const mockFetch = async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(payload, { status: 200, headers: { 'content-type': 'application/wasm' } });
    };
    await assert.rejects(
      () =>
        installer.installAsset({
          descriptor: desc,
          url: 'https://cdn.example.com/pkg/1.2.3/bad.wasm',
          expectedSha256: '0'.repeat(64),
          fetcher: mockFetch,
        }),
      (e) => e instanceof RuntimeError && e.runtimeCode === 'ENVIRONMENT_INVALID',
    );

    // Deduplicates concurrent downloads
    fetchCount = 0;
    const url = 'https://cdn.example.com/pkg/1.2.3/good.wasm';
    const [r1, r2] = await Promise.all([
      installer.installAsset({ descriptor: desc, url, expectedSha256: sha256, fetcher: mockFetch }),
      installer.installAsset({ descriptor: desc, url, expectedSha256: sha256, fetcher: mockFetch }),
    ]);
    assert.equal(fetchCount, 1);
    assert.equal(r1.asset.integrityVerified, true);
    assert.equal(r2.asset.sha256, sha256);

    // Reuses cache on repeat install
    const r3 = await installer.installAsset({ descriptor: desc, url, expectedSha256: sha256, fetcher: mockFetch });
    assert.equal(r3.cached, true);
    assert.equal(fetchCount, 1);

    // LRU eviction preserves protected runtime
    await cache.putAsset({ runtimeId: 'other-rt', version: '1.0.0', url: 'https://cdn.example.com/o/1.0.0/o.wasm', bytes: new Uint8Array(20) });
    const evicted = await cache.evictLRU(20, new Set(['asset-rt']));
    assert.equal(evicted, 1);
    assert.equal(cache.hasCachedVersion('asset-rt', '1.2.3'), true);
    assert.equal(cache.hasCachedVersion('other-rt', '1.0.0'), false);

    // Invalidation removes target version
    assert.equal(await cache.invalidate('asset-rt', '1.2.3'), 1);
    assert.equal(cache.hasCachedVersion('asset-rt', '1.2.3'), false);
  });

  test('5. ResourceScheduler enforces singleton, concurrency, estimated memory, and safe idle-only eviction', async () => {
    const scheduler = new ResourceScheduler({
      maxActiveSessions: 2,
      maxConcurrentWorkers: 2,
      idleTimeoutMs: 1000,
      maxEstimatedMemoryMb: 500,
      singletonEngineIds: ['webcontainer'],
    });
    const wcDesc = RUNTIME_DESCRIPTORS.find((d) => d.id === 'webcontainer');
    const jqDesc = RUNTIME_DESCRIPTORS.find((d) => d.id === 'jq-wasm');

    // WebContainer singleton enforced across projects
    scheduler.acquire('s-wc-1', 'p1', wcDesc);
    assert.throws(
      () => scheduler.acquire('s-wc-2', 'p2', wcDesc),
      (e) => e instanceof RuntimeError && /Singleton/i.test(e.message),
    );

    scheduler.acquire('s-jq-1', 'p1', jqDesc);
    const snap = scheduler.getSnapshot();
    assert.equal(snap.memoryValuesAreEstimates, true);
    assert.equal(snap.activeCount, 2);

    // Active session limit enforced
    assert.throws(
      () => scheduler.acquire('s-jq-2', 'p1', jqDesc),
      (e) => e instanceof RuntimeError && /limit reached/i.test(e.message),
    );

    // Idle eviction stops ONLY idle sessions past timeout, never active sessions
    scheduler.markIdle('s-jq-1');
    const stopped = [];
    const evicted = await scheduler.evictIdleSessions(
      async (id) => { stopped.push(id); },
      Date.now() + 2000,
    );
    assert.deepEqual(evicted, ['s-jq-1']);
    assert.deepEqual(stopped, ['s-jq-1']);
    assert.equal(scheduler.getSnapshot().activeCount, 1);
  });
});

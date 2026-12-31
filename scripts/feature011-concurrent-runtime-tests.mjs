/**
 * FEATURE-011 Permanent Unit & Regression Tests
 *
 * Tests multi-runtime execution plan detection, resource-aware scheduling,
 * independent per-target lifecycles, idle timeout protection, same-project
 * WebContainer sharing, concurrent NativeRuntimeManager sessions, trust
 * invalidation on newly added executable targets, and project isolation.
 *
 * Run with: node scripts/feature011-concurrent-runtime-tests.mjs
 */

import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const storeMap = new Map();
const mockStorage = {
  getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
  setItem: (k, v) => storeMap.set(k, String(v)),
  removeItem: (k) => storeMap.delete(k),
  clear: () => storeMap.clear(),
};

globalThis.window = {
  localStorage: mockStorage,
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  isSecureContext: true,
  crossOriginIsolated: true,
};
globalThis.localStorage = mockStorage;
Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
if (typeof globalThis.Worker === 'undefined') {
  globalThis.Worker = class MockWorker {};
}

const outFile = path.join(os.tmpdir(), 'gb-feature011-tests-bundle.mjs');
buildSync({
  stdin: {
    contents: `
      export * from './src/services/runtime/executionSettings.ts';
      export * from './src/services/runtime/smartAutoPolicy.ts';
      export * from './src/services/runtime/executionPlan.ts';
      export * from './src/services/runtime/projectStartupCoordinator.ts';
      export * from './src/services/runtime/runtimeScheduler.ts';
      export * from './src/services/runtime/runtimePreferences.ts';
      export { runtimeTrustRegistry, computeExecutionConfigHash } from './src/services/webcontainer/runtimeTrust.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: outFile,
  logLevel: 'error',
});

const mod = await import(pathToFileURL(outFile).href);
const {
  RUNTIME_EXECUTION_SETTINGS_KEY,
  runtimeExecutionSettingsStore,
  sanitizeRuntimeExecutionState,
  evaluateMultiRuntimeBudget,
  buildProjectExecutionPlan,
  persistPrimaryTargetChoice,
  ProjectStartupCoordinator,
  ResourceScheduler,
  runtimePreferencesStore,
  runtimeTrustRegistry,
  computeExecutionConfigHash,
} = mod;

let passed = 0;
async function test(name, fn) {
  storeMap.clear();
  runtimeTrustRegistry.clear();
  runtimePreferencesStore.clearAll();
  runtimeExecutionSettingsStore.reloadFromStorage();
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const MIXED_REACT_PYTHON_FILES = [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'mixed-app',
      scripts: { dev: 'vite --port 5173', build: 'vite build' },
      dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
      devDependencies: { vite: '^5.4.0' },
    }),
  },
  { path: 'index.html', language: 'html', content: '<div id="root"></div>' },
  { path: 'src/main.tsx', language: 'tsx', content: 'export const x = 1;' },
  { path: 'backend/requirements.txt', language: 'plaintext', content: 'numpy\n' },
  { path: 'backend/app.py', language: 'python', content: 'print(6 * 7)\n' },
];

const MULTI_NODE_FILES = [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'mono-root',
      private: true,
      workspaces: ['apps/*'],
    }),
  },
  {
    path: 'apps/web/package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'web-app',
      scripts: { dev: 'vite --port 5173' },
      dependencies: { react: '^18.3.1' },
      devDependencies: { vite: '^5.4.0' },
    }),
  },
  {
    path: 'apps/api/package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'api-svc',
      scripts: { start: 'node server.js --port 3001' },
      dependencies: { express: '^4.19.0' },
    }),
  },
  { path: 'apps/api/server.js', language: 'javascript', content: 'console.log("api");' },
];

function makeDrivers(opts = {}) {
  const events = {
    boot: 0,
    mount: 0,
    install: 0,
    devStart: 0,
    devStop: 0,
    targetServerStarts: [],
    targetServerStops: [],
    nativeActivates: [],
    nativeStops: [],
    nativeExecs: [],
    stopOtherRuntimes: 0,
  };
  let hasInst = false;
  const mounted = new Set();
  const runningTargets = new Map();
  let primaryDevRunning = false;

  const webcontainer = {
    attachProject: () => {},
    boot: async () => {
      events.boot += 1;
      hasInst = true;
      return { mockContainer: true };
    },
    hasInstance: () => hasInst,
    isProjectMounted: (pid) => mounted.has(pid),
    mountProject: async (_f, _d, _t, pid) => {
      events.mount += 1;
      mounted.add(pid);
      return true;
    },
    flushFileSync: async () => {},
    ensureTerminalSession: async () => 'term-1',
    needsDependencyInstall: async () => ({ needsInstall: false, reason: 'ok', fingerprint: 'fp-1' }),
    installDependencies: async () => {
      events.install += 1;
      return { ok: true, exitCode: 0 };
    },
    recordInstallComplete: () => {},
    isDevServerRunning: () => primaryDevRunning,
    isDevServerStarting: () => false,
    startDevServer: async () => {
      events.devStart += 1;
      primaryDevRunning = true;
      return true;
    },
    stopDevServer: async () => {
      events.devStop += 1;
      primaryDevRunning = false;
      return true;
    },
    restartDevServer: async () => {
      events.devStart += 1;
      primaryDevRunning = true;
      return true;
    },
    hasActivePreviewUrl: () => primaryDevRunning,
    getActiveRuntimeCount: () => (primaryDevRunning || runningTargets.size > 0 ? 1 : 0),
    startTargetServer: async (sOpts) => {
      events.targetServerStarts.push(sOpts);
      if (opts.portConflict && sOpts.preferredPort === opts.portConflict && runningTargets.size > 0) {
        return { ok: false, conflictPort: sOpts.preferredPort, error: `Port ${sOpts.preferredPort} conflict.` };
      }
      runningTargets.set(sOpts.targetId, {
        port: sOpts.preferredPort ?? 5173 + runningTargets.size,
        url: `http://127.0.0.1:${sOpts.preferredPort ?? 5173 + runningTargets.size}`,
      });
      return { ok: true };
    },
    stopTargetServer: async (targetId) => {
      events.targetServerStops.push(targetId);
      runningTargets.delete(targetId);
      return true;
    },
    isTargetRunning: (tid) => runningTargets.has(tid),
    isTargetStarting: () => false,
    getTargetPort: (tid) => runningTargets.get(tid)?.port ?? null,
    getTargetPreviewUrl: (tid) => runningTargets.get(tid)?.url ?? null,
  };

  let failNativeOnce = Boolean(opts.failNativeOnce);
  const nativeRuntime = {
    hasExclusiveAccess: (id) => Boolean(opts.exclusiveRuntimeId && opts.exclusiveRuntimeId === id),
    stopOtherRuntimes: async () => {
      events.stopOtherRuntimes += 1;
    },
    activateProject: async (aOpts) => {
      events.nativeActivates.push(aOpts);
      if (opts.nativeDelayMs) await new Promise((r) => setTimeout(r, opts.nativeDelayMs));
      if (failNativeOnce) {
        failNativeOnce = false;
        return { ok: false, error: 'Simulated Pyodide init failure' };
      }
      return { ok: true };
    },
    activateTarget: async (aOpts) => {
      events.nativeActivates.push(aOpts);
      if (opts.nativeDelayMs) await new Promise((r) => setTimeout(r, opts.nativeDelayMs));
      if (failNativeOnce) {
        failNativeOnce = false;
        return { ok: false, error: 'Simulated Pyodide init failure' };
      }
      return { ok: true };
    },
    executeTarget: async (pid, tid, req) => {
      events.nativeExecs.push({ pid, tid, req });
      return { ok: true, stdout: '42\n', stderr: '', exitCode: 0, durationMs: 5 };
    },
    stopTarget: (pid, tid) => {
      events.nativeStops.push({ pid, tid });
    },
    disposeProject: (pid) => {
      events.nativeStops.push({ pid, tid: '*all*' });
    },
  };

  return { events, webcontainer, nativeRuntime };
}

// 1. Execution plan detection
await test('executionPlan detects mixed React+Python and keeps compute separate from HTTP hosting', () => {
  const plan = buildProjectExecutionPlan({
    projectId: 'p-mixed',
    generation: 1,
    files: MIXED_REACT_PYTHON_FILES,
  });
  assert.equal(plan.isMixedRuntime, true);
  assert.equal(plan.primaryTargetId, 'wc:root');
  const wc = plan.targets.find((t) => t.targetId === 'wc:root');
  const py = plan.targets.find((t) => t.targetId === 'native:python:backend');
  assert.ok(wc);
  assert.ok(py);
  assert.equal(wc.role, 'primary');
  assert.equal(wc.capabilities.httpHosting, true);
  assert.equal(py.role, 'secondary');
  assert.equal(py.capabilities.compute, true);
  assert.equal(py.capabilities.httpHosting, false);
});

await test('executionPlan ignores vendored/cache/build dirs and stray .py extensions without manifest', () => {
  const files = [
    ...MIXED_REACT_PYTHON_FILES.filter((f) => !f.path.startsWith('backend/')),
    { path: 'node_modules/pkg/package.json', language: 'json', content: '{"scripts":{"dev":"vite"}}' },
    { path: 'dist/gen.py', language: 'python', content: 'print(1)' },
    { path: 'vendor/app.py', language: 'python', content: 'print(1)' },
    { path: '__pycache__/foo.py', language: 'python', content: 'print(1)' },
    { path: 'notes/snippet.py', language: 'python', content: 'x = 1' },
  ];
  const plan = buildProjectExecutionPlan({ projectId: 'p-clean', generation: 1, files });
  assert.equal(plan.targets.length, 1);
  assert.equal(plan.targets[0].targetId, 'wc:root');
});

await test('executionPlan detects multiple Node workspaces, ambiguity, persistence, and port conflicts', () => {
  const plan1 = buildProjectExecutionPlan({
    projectId: 'p-mono',
    generation: 1,
    files: MULTI_NODE_FILES,
  });
  assert.equal(plan1.isMultiTargetSameRuntime, true);
  assert.equal(plan1.ambiguousPrimary, true);
  assert.equal(plan1.targets.length, 2);
  assert.equal(plan1.targets[0].resource.shareGroup, plan1.targets[1].resource.shareGroup);

  persistPrimaryTargetChoice('p-mono', 'wc:apps/api', MULTI_NODE_FILES);
  const plan2 = buildProjectExecutionPlan({
    projectId: 'p-mono',
    generation: 2,
    files: MULTI_NODE_FILES,
  });
  assert.equal(plan2.ambiguousPrimary, false);
  assert.equal(plan2.primaryTargetId, 'wc:apps/api');

  const conflictingFiles = MULTI_NODE_FILES.map((f) =>
    f.path === 'apps/api/package.json'
      ? { ...f, content: JSON.stringify({ name: 'api-svc', scripts: { start: 'node server.js --port 5173' } }) }
      : f,
  );
  const conflictPlan = buildProjectExecutionPlan({
    projectId: 'p-conflict',
    generation: 1,
    files: conflictingFiles,
  });
  assert.equal(conflictPlan.portConflicts.length, 1);
  assert.equal(conflictPlan.portConflicts[0].port, 5173);
});

await test('executionPlan handles static HTML with optional jq target', () => {
  const plan = buildProjectExecutionPlan({
    projectId: 'p-static-jq',
    generation: 1,
    files: [
      { path: 'index.html', language: 'html', content: '<h1>hi</h1>' },
      { path: 'data.json', language: 'json', content: '{"a":1}' },
      { path: 'query.jq', language: 'plaintext', content: '.a' },
    ],
  });
  assert.ok(plan.targets.some((t) => t.targetId === 'native:jq:root'));
});

// 2. Settings defaults, recovery, guest isolation
await test('executionSettings defaults, bounds clamping, malformed recovery, guest override isolation', () => {
  const s = runtimeExecutionSettingsStore.getGlobalSettings();
  assert.equal(s.maxConcurrentRuntimes, 'auto');
  assert.equal(s.lowResourceMode, 'auto');
  assert.equal(s.autoStopIdleRuntimes, true);
  assert.equal(s.idleTimeoutMinutes, 15);
  assert.equal(s.backgroundProjectPolicy, 'stop-on-switch');

  const sanitized = sanitizeRuntimeExecutionState({
    maxConcurrentRuntimes: 99,
    lowResourceMode: 'bogus',
    idleTimeoutMinutes: 0,
    backgroundProjectPolicy: 'unknown',
    projectConcurrencyOverrides: { 'p-real': 3, 'guest-123': 5, 'p-bad': 'nope' },
  });
  assert.equal(sanitized.maxConcurrentRuntimes, 6);
  assert.equal(sanitized.lowResourceMode, 'auto');
  assert.equal(sanitized.idleTimeoutMinutes, 1);
  assert.equal(sanitized.backgroundProjectPolicy, 'stop-on-switch');
  assert.deepEqual(sanitized.projectConcurrencyOverrides, { 'p-real': 3 });

  runtimeExecutionSettingsStore.setProjectConcurrencyOverride('guest-999', 4);
  runtimeExecutionSettingsStore.setProjectConcurrencyOverride('proj-real', 3);
  const stored = JSON.parse(mockStorage.getItem(RUNTIME_EXECUTION_SETTINGS_KEY));
  assert.equal(stored.projectConcurrencyOverrides['proj-real'], 3);
  assert.equal(stored.projectConcurrencyOverrides['guest-999'], undefined);
});

// 3. Smart Auto multi-runtime budget
await test('evaluateMultiRuntimeBudget handles Low Resource Mode and missing optional signals', () => {
  const signals = {
    isSecureContext: true,
    crossOriginIsolated: true,
    sharedArrayBufferAvailable: true,
    webAssemblyAvailable: true,
    webWorkersAvailable: true,
    deviceMemoryGb: null,
    hardwareConcurrency: null,
    storageUsageBytes: null,
    storageQuotaBytes: null,
    activeRuntimeCount: 1,
    previousStartupFailures: 0,
  };
  const autoRes = evaluateMultiRuntimeBudget({
    signals,
    lowResourceMode: 'auto',
    configuredMax: 'auto',
    activeInstanceCount: 1,
    isHeavyRuntime: true,
    isPrimary: false,
    requiresCrossOriginIsolation: false,
    runtimeId: 'native:python',
  });
  assert.equal(autoRes.allowAutoStart, true);

  const lowOn = evaluateMultiRuntimeBudget({
    signals,
    lowResourceMode: 'on',
    configuredMax: 'auto',
    activeInstanceCount: 1,
    isHeavyRuntime: true,
    isPrimary: false,
    requiresCrossOriginIsolation: false,
    runtimeId: 'native:python',
  });
  assert.equal(lowOn.allowAutoStart, false);
  assert.equal(lowOn.signalsAreEstimates, true);
});

// 4. ResourceScheduler same-project sharing and protected idle eviction
await test('ResourceScheduler shares singleton WebContainer within same project, blocks cross-project, protects active', async () => {
  const scheduler = new ResourceScheduler({
    maxActiveSessions: 2,
    maxConcurrentWorkers: 3,
    idleTimeoutMs: 15 * 60 * 1000,
    maxEstimatedMemoryMb: 1024,
    singletonEngineIds: ['webcontainer'],
  });
  const wcDesc = {
    id: 'webcontainer',
    resourceCost: { memoryTier: 'high' },
    isolation: 'cross-origin-isolated-worker',
  };
  const pyDesc = {
    id: 'pyodide',
    resourceCost: { memoryTier: 'medium' },
    isolation: 'opaque-iframe-worker',
  };

  scheduler.acquire('s-web', 'proj-A', wcDesc, { allowSameProjectShare: true, protectionReason: 'Serving Preview' });
  scheduler.acquire('s-api', 'proj-A', wcDesc, { allowSameProjectShare: true });
  const snap = scheduler.getSnapshot();
  assert.equal(snap.activeInstanceCount, 1);
  assert.equal(snap.sharedProcessCount, 1);

  assert.throws(() => scheduler.acquire('s-other', 'proj-B', wcDesc), /Singleton runtime/);

  scheduler.acquire('s-py', 'proj-A', pyDesc);
  scheduler.markIdle('s-web');
  scheduler.markIdle('s-py');

  const future = Date.now() + 20 * 60 * 1000;
  const stopped = [];
  const evicted = await scheduler.evictIdleSessions(async (id) => { stopped.push(id); }, future);
  assert.deepEqual(evicted, ['s-py']);
  assert.deepEqual(stopped, ['s-py']);
});

await test('nested Vite index with backend manifest awaits target selection instead of claiming static readiness', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic', maxConcurrentRuntimes: 3 });
  const coord = new ProjectStartupCoordinator();
  const { events, webcontainer, nativeRuntime } = makeDrivers();
  const files = [
    { path: 'frontend/package.json', language: 'json', content: JSON.stringify({ name: 'frontend', scripts: { dev: 'vite --port 5173' }, dependencies: { clsx: '2.1.0' } }) },
    { path: 'frontend/index.html', language: 'html', content: '<div id="app"></div>' },
    { path: 'frontend/src/main.js', language: 'javascript', content: 'document.querySelector("#app").textContent = "ready";' },
    { path: 'backend/package.json', language: 'json', content: JSON.stringify({ name: 'backend', scripts: { dev: 'node server.cjs' }, dependencies: { tinycolor2: '1.6.0' } }) },
    { path: 'backend/server.cjs', language: 'javascript', content: 'require("http").createServer().listen(3001);' },
  ];
  const snap = await coord.start({ projectId: 'p-nested-static', files, trustLevel: 'trusted', trigger: 'auto', webcontainer, nativeRuntime });
  assert.equal(snap.stage, 'awaiting_target');
  assert.equal(snap.staticPreview, false);
  assert.equal(events.boot, 0);
  assert.equal(coord.getProjectTargets('p-nested-static').length, 2);
  assert.ok(coord.getProjectTargets('p-nested-static').every((target) => target.stage === 'detected'));
  coord.notifyServerListening('p-nested-static', 5173, 'https://frontend.example.invalid');
  coord.notifyPreviewReady('p-nested-static', 5173, 'https://frontend.example.invalid');
  assert.ok(coord.getProjectTargets('p-nested-static').every((target) => target.stage === 'detected' && target.previewUrl === null));
  const untrusted = new ProjectStartupCoordinator();
  await untrusted.start({ projectId: 'p-nested-untrusted', files, trustLevel: 'untrusted', trigger: 'auto', webcontainer, nativeRuntime });
  assert.ok(untrusted.getProjectTargets('p-nested-untrusted').every((target) => target.stage === 'awaiting_trust'));
  assert.equal(events.boot, 0);
});

// 5. Concurrent Node + Python in Automatic mode + independent lifecycle
await test('coordinator starts Node and Python concurrently without stopOtherRuntimes and supports independent stop/restart', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic', maxConcurrentRuntimes: 3 });
  const coord = new ProjectStartupCoordinator();
  const { events, webcontainer, nativeRuntime } = makeDrivers();

  await coord.start({
    projectId: 'p-conc',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(events.stopOtherRuntimes, 0);
  assert.equal(events.boot, 1);
  assert.equal(events.nativeActivates.length, 1);
  const snap = coord.getSnapshot();
  assert.equal(snap.activeRuntimeCount, 2);
  assert.equal(snap.activeProcessCount, 2);

  // Stop Python -> Node remains active
  await coord.stopTarget('p-conc', 'native:python:backend');
  let wcState = coord.getProjectTargets('p-conc').find((t) => t.targetId === 'wc:root');
  let pyState = coord.getProjectTargets('p-conc').find((t) => t.targetId === 'native:python:backend');
  assert.equal(pyState.stage, 'stopped');
  assert.equal(pyState.explicitlyStopped, true);
  assert.equal(wcState.stage === 'running' || wcState.stage === 'ready', true);

  // Restart Python and execute calculation -> Node stays intact
  await coord.restartTarget('p-conc', 'native:python:backend');
  const execRes = await coord.executeNativeTarget('p-conc', 'native:python:backend', { code: 'print(6*7)' });
  assert.equal(execRes.stdout.trim(), '42');
  assert.equal(events.devStop, 0);

  // Stop Node -> Python remains ready
  await coord.stopTarget('p-conc', 'wc:root');
  pyState = coord.getProjectTargets('p-conc').find((t) => t.targetId === 'native:python:backend');
  assert.equal(pyState.stage, 'ready');
  assert.equal(coord.isExplicitlyStopped('p-conc'), true, 'primary stop still blocks project auto-resurrection');
  assert.equal(coord.isTargetExplicitlyStopped('p-conc', 'wc:root'), true);
  assert.equal(coord.isTargetExplicitlyStopped('p-conc', 'native:python:backend'), false,
    'stopping the primary must not block sibling dependency sync');
});

// 6. Manual mode, Smart Auto deferral, concurrency cap queue & drain
await test('Manual mode starts zero runtimes; Smart Auto defers secondary on low memory; cap drains on stop', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'manual' });
  const coord = new ProjectStartupCoordinator();
  const d1 = makeDrivers();
  await coord.start({
    projectId: 'p-manual',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer: d1.webcontainer,
    nativeRuntime: d1.nativeRuntime,
  });
  assert.equal(d1.events.boot, 0);
  assert.equal(d1.events.nativeActivates.length, 0);

  // Smart Auto with low deviceMemoryGb defers secondary Python
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'smart-auto', maxConcurrentRuntimes: 'auto' });
  const coord2 = new ProjectStartupCoordinator();
  const d2 = makeDrivers();
  await coord2.start({
    projectId: 'p-smart',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    overrideCapabilitySignals: { deviceMemoryGb: 3, hardwareConcurrency: 4 },
    webcontainer: d2.webcontainer,
    nativeRuntime: d2.nativeRuntime,
  });
  await new Promise((r) => setTimeout(r, 20));
  const pySmart = coord2.getProjectTargets('p-smart').find((t) => t.targetId === 'native:python:backend');
  assert.equal(pySmart.stage, 'waiting_resources');
  assert.ok(pySmart.resourceReason);

  // Increasing cap or switching to Low Resource Off / Automatic drains queued work
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic', maxConcurrentRuntimes: 1 });
  const coord3 = new ProjectStartupCoordinator();
  const d3 = makeDrivers();
  await coord3.start({
    projectId: 'p-cap',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer: d3.webcontainer,
    nativeRuntime: d3.nativeRuntime,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(coord3.getProjectTargets('p-cap').find((t) => t.targetId === 'native:python:backend').stage, 'queued');
  assert.equal(d3.events.nativeActivates.length, 0);

  // Raising concurrency drains queued target immediately
  runtimeExecutionSettingsStore.updateGlobalSettings({ maxConcurrentRuntimes: 2 });
  await coord3.onConcurrencySettingsChanged('p-cap');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(d3.events.nativeActivates.length, 1);
  assert.equal(coord3.getProjectTargets('p-cap').find((t) => t.targetId === 'native:python:backend').stage, 'ready');
});

// 7. Partial failure + targeted retry
await test('secondary failure leaves primary healthy and retryTarget retries only failed target', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic', maxConcurrentRuntimes: 3 });
  const coord = new ProjectStartupCoordinator();
  const { events, webcontainer, nativeRuntime } = makeDrivers({ failNativeOnce: true });
  await coord.start({
    projectId: 'p-partial',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  await new Promise((r) => setTimeout(r, 20));

  const wc = coord.getProjectTargets('p-partial').find((t) => t.targetId === 'wc:root');
  const py = coord.getProjectTargets('p-partial').find((t) => t.targetId === 'native:python:backend');
  assert.equal(wc.stage === 'running' || wc.stage === 'ready', true);
  assert.equal(py.stage, 'failed');

  await coord.retryTarget('p-partial', 'native:python:backend');
  assert.equal(coord.getProjectTargets('p-partial').find((t) => t.targetId === 'native:python:backend').stage, 'ready');
  assert.equal(events.boot, 1);
  assert.equal(events.devStart, 1);
});

// 8. Controlled-time idle timeout & protection
await test('idle sweep stops idle Python target after 15m but protects active Preview and retained target', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({
    startupMode: 'automatic',
    maxConcurrentRuntimes: 3,
    autoStopIdleRuntimes: true,
    idleTimeoutMinutes: 15,
  });
  const coord = new ProjectStartupCoordinator();
  const { events, webcontainer, nativeRuntime } = makeDrivers();
  await coord.start({
    projectId: 'p-idle',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  await new Promise((r) => setTimeout(r, 20));
  coord.notifyPreviewReady('p-idle', 5173, 'http://127.0.0.1:5173');

  const future = Date.now() + 16 * 60 * 1000;
  // Retained protects Python
  coord.setTargetRetained('p-idle', 'native:python:backend', true);
  let stopped = await coord.evaluateIdleSweep('p-idle', future);
  assert.deepEqual(stopped, []);

  // Unretain -> Python stops with honest reinitialization message; Preview stays protected
  coord.setTargetRetained('p-idle', 'native:python:backend', false);
  stopped = await coord.evaluateIdleSweep('p-idle', future);
  assert.deepEqual(stopped, ['native:python:backend']);
  assert.equal(events.devStop, 0);
  const pyAfter = coord.getProjectTargets('p-idle').find((t) => t.targetId === 'native:python:backend');
  assert.equal(pyAfter.stage, 'stopped');
  assert.match(pyAfter.idleReason || '', /reinitialization required/i);
});

// 9. Trust boundary & configHash invalidation on newly added executable target
await test('untrusted mixed project starts zero runtimes; adding requirements.txt invalidates configHash', async () => {
  const baseJs = MIXED_REACT_PYTHON_FILES.filter((f) => !f.path.startsWith('backend/'));
  const h1 = computeExecutionConfigHash(baseJs);
  const h2 = computeExecutionConfigHash(MIXED_REACT_PYTHON_FILES);
  assert.notEqual(h1, h2, 'Adding backend/requirements.txt must invalidate executionConfigHash');

  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic' });
  const coord = new ProjectStartupCoordinator();
  const d = makeDrivers();
  await coord.start({
    projectId: 'p-untrusted',
    files: MIXED_REACT_PYTHON_FILES,
    trustLevel: 'untrusted',
    trigger: 'auto',
    webcontainer: d.webcontainer,
    nativeRuntime: d.nativeRuntime,
  });
  assert.equal(coord.getSnapshot().stage, 'awaiting_trust');
  assert.equal(d.events.boot, 0);
  assert.equal(d.events.nativeActivates.length, 0);
});

// 10. A -> B -> A switching ignores stale native activation
await test('A -> B -> A switching aborts stale secondary target completion', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic', maxConcurrentRuntimes: 3 });
  const coord = new ProjectStartupCoordinator();
  const dA = makeDrivers({ nativeDelayMs: 60 });
  const dB = makeDrivers();

  const pA = coord.start({
    projectId: 'proj-A',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer: dA.webcontainer,
    nativeRuntime: dA.nativeRuntime,
  });
  coord.notifyProjectSwitch('proj-B');
  await coord.start({
    projectId: 'proj-B',
    files: MIXED_REACT_PYTHON_FILES.filter((f) => !f.path.startsWith('backend/')),
    trigger: 'auto',
    webcontainer: dB.webcontainer,
    nativeRuntime: dB.nativeRuntime,
  });
  await pA;
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(coord.getSnapshot().projectId, 'proj-B');
  assert.ok(dA.events.nativeStops.some((s) => s.pid === 'proj-A'));
});

// 11. Comprehensive idle integration: activity reset, keep-until-idle retirement, timer disposal, reinit
await test('idle integration: recent activity resets eligibility, keep-until-idle retires worker, timer disposes, reinit works', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({
    startupMode: 'automatic',
    maxConcurrentRuntimes: 3,
    autoStopIdleRuntimes: true,
    idleTimeoutMinutes: 15,
    backgroundProjectPolicy: 'keep-until-idle',
  });
  const coord = new ProjectStartupCoordinator();
  const dA = makeDrivers();
  await coord.start({
    projectId: 'idle-a',
    files: MIXED_REACT_PYTHON_FILES,
    trigger: 'auto',
    webcontainer: dA.webcontainer,
    nativeRuntime: dA.nativeRuntime,
  });
  await new Promise((r) => setTimeout(r, 20));
  coord.notifyPreviewReady('idle-a', 5173, 'http://127.0.0.1:5173');

  // Timer should exist while active targets exist
  assert.ok(coord.idleSweepTimer !== null, 'Idle sweep timer must be armed when targets are active');

  // Switch to project B with keep-until-idle: Python worker in A stays alive initially
  const dB = makeDrivers();
  coord.notifyProjectSwitch('idle-b');
  await coord.start({
    projectId: 'idle-b',
    files: MIXED_REACT_PYTHON_FILES.filter((f) => !f.path.startsWith('backend/')),
    trigger: 'auto',
    webcontainer: dB.webcontainer,
    nativeRuntime: dB.nativeRuntime,
  });
  const pyA = coord.getProjectTargets('idle-a').find((t) => t.targetId === 'native:python:backend');
  assert.equal(pyA.stage, 'ready', 'keep-until-idle should retain independent worker on switch');

  // Recent activity resets idle eligibility
  coord.recordTargetActivity('idle-a', 'native:python:backend', 'user calc');
  const soon = Date.now() + 10 * 60 * 1000;
  assert.deepEqual(await coord.evaluateIdleSweep(undefined, soon), []);

  // After 16m past activity, background idle worker retires while B's Preview stays protected
  const later = Date.now() + 16 * 60 * 1000;
  coord.notifyPreviewReady('idle-b', 5173, 'http://127.0.0.1:5173');
  const evicted = await coord.evaluateIdleSweep(undefined, later);
  assert.deepEqual(evicted, ['native:python:backend']);
  assert.equal(coord.getProjectTargets('idle-a').find((t) => t.targetId === 'native:python:backend').stage, 'stopped');

  // Stopping remaining target disposes idle sweep timer
  await coord.stopTarget('idle-b', 'wc:root');
  assert.equal(coord.idleSweepTimer, null, 'Idle sweep timer must be cleared when no active targets remain');

  // Stopped target can be intentionally reinitialized
  await coord.startTarget('idle-a', 'native:python:backend', { explicitUser: true });
  assert.equal(coord.getProjectTargets('idle-a').find((t) => t.targetId === 'native:python:backend').stage, 'ready');
  await coord.stopTarget('idle-a', 'native:python:backend');
  assert.equal(coord.idleSweepTimer, null, 'Idle sweep timer must clear again after stopping reinitialized target');
});

console.log(`\nALL ${passed} FEATURE-011 UNIT TESTS PASSED`);

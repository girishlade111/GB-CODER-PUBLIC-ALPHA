/**
 * FEATURE-010 Permanent Unit & Regression Tests
 *
 * Tests RuntimeExecutionSettingsStore, SmartAutoPolicy, and ProjectStartupCoordinator
 * in Node using esbuild bundling.
 *
 * Run with: node scripts/feature010-startup-tests.mjs
 */

import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

// Minimal localStorage + window stub for Node
const storeMap = new Map();
const eventListeners = new Map();
const mockStorage = {
  getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
  setItem: (k, v) => storeMap.set(k, String(v)),
  removeItem: (k) => storeMap.delete(k),
  clear: () => storeMap.clear(),
};
globalThis.window = {
  localStorage: mockStorage,
  addEventListener: (type, fn) => {
    const list = eventListeners.get(type) ?? [];
    list.push(fn);
    eventListeners.set(type, list);
  },
  removeEventListener: () => {},
  dispatchEvent: () => true,
  isSecureContext: true,
  crossOriginIsolated: true,
};
Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
if (typeof globalThis.Worker === 'undefined') {
  globalThis.Worker = class MockWorker {};
}

const outFile = path.join(os.tmpdir(), 'gb-feature010-tests-bundle.mjs');
buildSync({
  stdin: {
    contents: `
      export * from './src/services/runtime/executionSettings.ts';
      export * from './src/services/runtime/smartAutoPolicy.ts';
      export * from './src/services/runtime/projectStartupCoordinator.ts';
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
  evaluateSmartAutoPolicy,
  ProjectStartupCoordinator,
  runtimeTrustRegistry,
} = mod;

let passed = 0;
async function test(name, fn) {
  storeMap.clear();
  runtimeTrustRegistry.clear();
  runtimeExecutionSettingsStore.reloadFromStorage();
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function makeMockDriver(overrides = {}) {
  const calls = {
    boot: 0,
    mount: 0,
    install: 0,
    serverStart: 0,
    serverRestart: 0,
    nativeInit: 0,
    stageUpdates: [],
  };
  let hasInst = false;
  const mountedSet = new Set();
  let devRunning = false;
  let devStarting = false;
  let previewUrl = false;

  const webcontainer = {
    attachProject: () => {},
    boot: async () => {
      calls.boot += 1;
      if (overrides.bootFn) return overrides.bootFn(calls);
      hasInst = true;
      return { mock: true };
    },
    hasInstance: () => hasInst,
    isProjectMounted: (pid) => mountedSet.has(pid),
    mountProject: async (_files, _deps, _type, pid) => {
      calls.mount += 1;
      mountedSet.add(pid);
      return true;
    },
    flushFileSync: async () => {},
    ensureTerminalSession: async () => 'term-1',
    needsDependencyInstall: async () =>
      overrides.needsInstall !== undefined
        ? overrides.needsInstall
        : { needsInstall: true, reason: 'missing', fingerprint: 'fp-1' },
    installDependencies: async (opts) => {
      calls.install += 1;
      if (overrides.installFn) return overrides.installFn(opts, calls);
      return { ok: true, exitCode: 0 };
    },
    recordInstallComplete: () => {},
    isDevServerRunning: () => devRunning,
    isDevServerStarting: () => devStarting,
    startDevServer: async () => {
      calls.serverStart += 1;
      devRunning = true;
      devStarting = false;
      previewUrl = Boolean(overrides.immediatePreviewUrl);
      return overrides.serverStartOk !== false;
    },
    restartDevServer: async () => {
      calls.serverRestart += 1;
      devRunning = true;
      return true;
    },
    hasActivePreviewUrl: () => previewUrl,
    setWebContainerStage: (stage) => calls.stageUpdates.push(stage),
    getActiveRuntimeCount: () => (devRunning ? 1 : 0),
    ...overrides.webcontainer,
  };

  const nativeRuntime = {
    activateProject: async (opts) => {
      calls.nativeInit += 1;
      calls.lastNativeOpts = opts;
      return overrides.nativeOk === false ? { ok: false, error: 'native fail' } : { ok: true };
    },
    stopOtherRuntimes: async () => {},
  };

  return { calls, webcontainer, nativeRuntime };
}

const REACT_VITE_FILES = [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'demo-vite',
      scripts: { dev: 'vite', build: 'vite build' },
      dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
      devDependencies: { vite: '^5.4.0' },
    }),
  },
  { path: 'index.html', language: 'html', content: '<div id="root"></div>' },
  { path: 'src/main.tsx', language: 'tsx', content: 'export const app = 1;' },
];

// 1. Settings defaults, migration, validation, guest isolation, override precedence
await test('settings defaults and malformed JSON sanitization', () => {
  const s = runtimeExecutionSettingsStore.getGlobalSettings();
  assert.equal(s.startupMode, 'smart-auto');
  assert.equal(s.autoInstallDependencies, true);
  assert.equal(s.autoStartDevServer, true);
  assert.equal(s.reuseHealthyRuntime, true);

  mockStorage.setItem(RUNTIME_EXECUTION_SETTINGS_KEY, '{not-valid-json');
  const recovered = runtimeExecutionSettingsStore.reloadFromStorage();
  assert.equal(recovered.startupMode, 'smart-auto');

  const sanitized = sanitizeRuntimeExecutionState({
    startupMode: 'bogus',
    autoInstallDependencies: 'yes',
    projectOverrides: { 'p-1': 'manual', 'p-2': 'invalid', 'guest-abc': 'automatic' },
  });
  assert.equal(sanitized.startupMode, 'smart-auto');
  assert.equal(sanitized.autoInstallDependencies, true);
  assert.deepEqual(sanitized.projectOverrides, { 'p-1': 'manual' });
});

await test('settings migrate legacy inactiveRuntimePolicy=manual', () => {
  mockStorage.setItem('gb-coder-multi-project-settings-v1', JSON.stringify({ inactiveRuntimePolicy: 'manual' }));
  const state = runtimeExecutionSettingsStore.reloadFromStorage();
  assert.equal(state.startupMode, 'manual');
});

await test('settings override precedence, persistence, guest isolation, reset', () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'manual' });
  runtimeExecutionSettingsStore.setProjectOverride('proj-1', 'automatic');
  runtimeExecutionSettingsStore.setProjectOverride('guest-temp-1', 'smart-auto');

  const e1 = runtimeExecutionSettingsStore.resolveEffectiveStartupMode('proj-1');
  assert.equal(e1.effectiveMode, 'automatic');
  assert.equal(e1.source, 'project-override');

  const e2 = runtimeExecutionSettingsStore.resolveEffectiveStartupMode('proj-2');
  assert.equal(e2.effectiveMode, 'manual');
  assert.equal(e2.source, 'global');

  const raw = JSON.parse(mockStorage.getItem(RUNTIME_EXECUTION_SETTINGS_KEY));
  assert.equal(raw.projectOverrides['proj-1'], 'automatic');
  assert.equal(raw.projectOverrides['guest-temp-1'], undefined, 'guest override must not persist');

  runtimeExecutionSettingsStore.resetDefaults({ projectId: 'proj-1' });
  assert.equal(runtimeExecutionSettingsStore.resolveEffectiveStartupMode('proj-1').effectiveMode, 'smart-auto');
  assert.equal(runtimeExecutionSettingsStore.resolveEffectiveStartupMode('proj-1').source, 'global');
});

// 2. Smart Auto resource policy
await test('smartAutoPolicy hard blockers vs advisory risks vs missing optional signals', () => {
  const baseSignals = {
    isSecureContext: true,
    crossOriginIsolated: true,
    sharedArrayBufferAvailable: true,
    webAssemblyAvailable: true,
    webWorkersAvailable: true,
    deviceMemoryGb: null,
    hardwareConcurrency: null,
    storageUsageBytes: null,
    storageQuotaBytes: null,
    activeRuntimeCount: 0,
    previousStartupFailures: 0,
  };
  const missingOptional = evaluateSmartAutoPolicy(baseSignals, {
    runtimeId: 'webcontainer',
    requiresCrossOriginIsolation: true,
    isHeavyRuntime: true,
  });
  assert.equal(missingOptional.decision, 'auto-start');
  assert.equal(missingOptional.hardBlocked, false);

  const lowMem = evaluateSmartAutoPolicy(
    { ...baseSignals, deviceMemoryGb: 2 },
    { runtimeId: 'webcontainer', requiresCrossOriginIsolation: true, isHeavyRuntime: true },
  );
  assert.equal(lowMem.decision, 'recommend-manual');
  assert.equal(lowMem.hardBlocked, false);
  assert.ok(lowMem.advisoryRisks.length > 0);

  const noIso = evaluateSmartAutoPolicy(
    { ...baseSignals, crossOriginIsolated: false },
    { runtimeId: 'webcontainer', requiresCrossOriginIsolation: true, isHeavyRuntime: true },
  );
  assert.equal(noIso.decision, 'blocked');
  assert.equal(noIso.hardBlocked, true);
  assert.equal(noIso.hardBlockerCode, 'missing-isolation');
});

// 3. Coordinator behaviors
await test('empty project stays idle with zero boots', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  const snap = await coord.start({
    projectId: 'p-empty',
    files: [],
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(snap.stage, 'idle');
  assert.equal(calls.boot, 0);
  assert.equal(calls.install, 0);
  assert.equal(calls.serverStart, 0);
});

await test('static HTML/CSS/JS uses instant static preview with zero WebContainer boot', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  const snap = await coord.start({
    projectId: 'p-static',
    files: [
      { path: 'index.html', language: 'html', content: '<h1>Hello</h1>' },
      { path: 'style.css', language: 'css', content: 'body{color:red}' },
    ],
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(snap.stage, 'ready');
  assert.equal(snap.selectedRuntimeId, 'static-preview');
  assert.equal(calls.boot, 0);
});

await test('trusted React/Vite project auto-starts with 1 boot, 1 mount, 1 install, 1 server', async () => {
  const coord = new ProjectStartupCoordinator();
  const ownership = { revision: 3, generation: 2, epoch: 1 };
  let completion;
  const { calls, webcontainer, nativeRuntime } = makeMockDriver({
    installFn: async () => ({ ok: true, exitCode: 0, ownership }),
    webcontainer: { recordInstallComplete: (_fp, meta) => { completion = meta; } },
  });
  const snap = await coord.start({
    projectId: 'p-vite',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(snap.stage, 'starting_server');
  assert.equal(snap.selectedRuntimeId, 'webcontainer');
  assert.equal(calls.boot, 1);
  assert.equal(calls.mount, 1);
  assert.equal(calls.install, 1);
  assert.equal(calls.serverStart, 1);
  assert.deepEqual(completion.ownership, ownership, 'Startup must retain install-time ownership through completion');
  assert.ok(snap.stageHistory.includes('detecting_project'));
  assert.ok(snap.stageHistory.includes('preparing_runtime'));
  assert.ok(snap.stageHistory.includes('mounting_workspace'));
  assert.ok(snap.stageHistory.includes('installing_dependencies'));
  assert.ok(snap.stageHistory.includes('starting_server'));
});

await test('Python-only project selects Pyodide with autoRun=false and zero WebContainer boot', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  const snap = await coord.start({
    projectId: 'p-py',
    files: [{ path: 'main.py', language: 'python', content: 'print("hi")' }],
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(snap.stage, 'ready');
  assert.equal(snap.selectedRuntimeId, 'native:python');
  assert.equal(calls.boot, 0);
  assert.equal(calls.nativeInit, 1);
  assert.equal(calls.lastNativeOpts.autoRun, false);
});

await test('CLI/test project prepares env without auto-running arbitrary scripts', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  const snap = await coord.start({
    projectId: 'p-cli',
    files: [
      {
        path: 'package.json',
        language: 'json',
        content: JSON.stringify({ name: 'cli', main: 'index.js', scripts: { test: 'vitest' } }),
      },
      { path: 'index.js', language: 'javascript', content: 'console.log(1);' },
    ],
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(snap.stage, 'ready');
  assert.equal(calls.install, 1);
  assert.equal(calls.serverStart, 0);
});

await test('monorepo with nested package.json targets awaits selection without booting', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  const snap = await coord.start({
    projectId: 'p-mono',
    files: [
      { path: 'apps/web/package.json', language: 'json', content: JSON.stringify({ name: 'web', scripts: { dev: 'vite' } }) },
      { path: 'apps/api/package.json', language: 'json', content: JSON.stringify({ name: 'api', scripts: { start: 'node index.js' } }) },
    ],
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(snap.stage, 'awaiting_target');
  assert.equal(snap.candidateTargets.length, 2);
  assert.equal(calls.boot, 0);
});

await test('Manual mode prevents auto-start, preserves running server, allows manual start', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'manual' });
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();

  const s1 = await coord.start({
    projectId: 'p-man',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(s1.stage, 'awaiting_manual');
  assert.equal(calls.boot, 0);

  const s2 = await coord.start({
    projectId: 'p-man',
    files: REACT_VITE_FILES,
    trigger: 'manual-start',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(s2.stage, 'starting_server');
  assert.equal(calls.boot, 1);
  assert.equal(calls.serverStart, 1);
});

await test('Auto Install OFF and Auto Start Server OFF behave independently', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({
    startupMode: 'automatic',
    autoInstallDependencies: false,
    autoStartDevServer: true,
  });
  const coord1 = new ProjectStartupCoordinator();
  const d1 = makeMockDriver({ needsInstall: { needsInstall: true, reason: 'missing', fingerprint: 'fp-1' } });
  const s1 = await coord1.start({
    projectId: 'p-noinstall',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    webcontainer: d1.webcontainer,
    nativeRuntime: d1.nativeRuntime,
  });
  assert.equal(s1.stage, 'ready');
  assert.equal(s1.missingDependencies, true);
  assert.equal(d1.calls.install, 0);
  assert.equal(d1.calls.serverStart, 0);

  runtimeExecutionSettingsStore.updateGlobalSettings({
    autoInstallDependencies: true,
    autoStartDevServer: false,
  });
  const coord2 = new ProjectStartupCoordinator();
  const d2 = makeMockDriver({ needsInstall: { needsInstall: true, reason: 'missing', fingerprint: 'fp-2' } });
  const s2 = await coord2.start({
    projectId: 'p-noserver',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    webcontainer: d2.webcontainer,
    nativeRuntime: d2.nativeRuntime,
  });
  assert.equal(s2.stage, 'ready');
  assert.equal(d2.calls.install, 1);
  assert.equal(d2.calls.serverStart, 0);
});

await test('untrusted project blocks auto execution until consented', async () => {
  runtimeTrustRegistry.setTrust('p-untrusted', 'untrusted', { userConsented: false });
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();

  const s1 = await coord.start({
    projectId: 'p-untrusted',
    files: REACT_VITE_FILES,
    trustLevel: 'untrusted',
    trigger: 'auto',
    webcontainer,
    nativeRuntime,
  });
  assert.equal(s1.stage, 'awaiting_trust');
  assert.equal(s1.trustRequired, true);
  assert.equal(calls.boot, 0);
  assert.equal(calls.install, 0);
  assert.equal(calls.serverStart, 0);
});

await test('Smart Auto defers on low memory estimate while Automatic overrides advisory only', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  const s1 = await coord.start({
    projectId: 'p-lowmem',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    overrideCapabilitySignals: { deviceMemoryGb: 2 },
    webcontainer,
    nativeRuntime,
  });
  assert.equal(s1.stage, 'awaiting_manual');
  assert.equal(s1.resourceEvaluation.decision, 'recommend-manual');
  assert.equal(calls.boot, 0);

  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic' });
  const s2 = await coord.start({
    projectId: 'p-lowmem',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    activationKey: 'p-lowmem::automatic',
    overrideCapabilitySignals: { deviceMemoryGb: 2 },
    webcontainer,
    nativeRuntime,
  });
  assert.equal(s2.stage, 'starting_server');
  assert.equal(calls.boot, 1);

  const s3 = await coord.start({
    projectId: 'p-noiso',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    overrideCapabilitySignals: { crossOriginIsolated: false },
    webcontainer,
    nativeRuntime,
  });
  assert.equal(s3.stage, 'error');
  assert.equal(s3.error.recoverable, false);
});

await test('StrictMode duplicate auto activation coalesces to one boot/install/server', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver({
    bootFn: async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { mock: true };
    },
  });
  await Promise.all([
    coord.start({ projectId: 'p-dup', files: REACT_VITE_FILES, trigger: 'auto', activationKey: 'k1', webcontainer, nativeRuntime }),
    coord.start({ projectId: 'p-dup', files: REACT_VITE_FILES, trigger: 'auto', activationKey: 'k1', webcontainer, nativeRuntime }),
  ]);
  assert.equal(calls.boot, 1);
  assert.equal(calls.mount, 1);
  assert.equal(calls.install, 1);
  assert.equal(calls.serverStart, 1);
});

await test('explicit stop prevents automatic resurrection until intentional restart', async () => {
  const coord = new ProjectStartupCoordinator();
  const { calls, webcontainer, nativeRuntime } = makeMockDriver();
  await coord.start({ projectId: 'p-stop', files: REACT_VITE_FILES, trigger: 'auto', activationKey: 's1', webcontainer, nativeRuntime });
  assert.equal(calls.serverStart, 1);

  coord.markStopped('p-stop');
  const afterAuto = await coord.start({ projectId: 'p-stop', files: REACT_VITE_FILES, trigger: 'auto', activationKey: 's2', webcontainer, nativeRuntime });
  assert.equal(afterAuto.explicitlyStopped, true);
  assert.equal(calls.serverStart, 1);

  const afterManual = await coord.start({ projectId: 'p-stop', files: REACT_VITE_FILES, trigger: 'manual-start', webcontainer, nativeRuntime });
  assert.ok(afterManual.stage === 'starting_server' || afterManual.stage === 'opening_preview');
  assert.equal(afterManual.explicitlyStopped, false);
  assert.equal(calls.serverStart, 1, 'reuses already-running mock server when healthy');

  const afterRestart = await coord.start({ projectId: 'p-stop', files: REACT_VITE_FILES, trigger: 'restart', webcontainer, nativeRuntime });
  assert.equal(afterRestart.stage, 'starting_server');
  assert.equal(calls.serverRestart, 1);
});

await test('rapid A -> B -> A switching ignores stale completions', async () => {
  const coord = new ProjectStartupCoordinator();
  let resolveBootA1;
  const dA1 = makeMockDriver({
    bootFn: () => new Promise((r) => { resolveBootA1 = r; }),
  });
  const dB = makeMockDriver();
  const pA1 = coord.start({ projectId: 'p-A', files: REACT_VITE_FILES, trigger: 'auto', activationKey: 'a1', webcontainer: dA1.webcontainer, nativeRuntime: dA1.nativeRuntime });
  await new Promise((r) => setTimeout(r, 5));
  const pB = coord.start({ projectId: 'p-B', files: REACT_VITE_FILES, trigger: 'auto', activationKey: 'b1', webcontainer: dB.webcontainer, nativeRuntime: dB.nativeRuntime });
  await pB;
  resolveBootA1({ stale: true });
  await pA1;

  assert.equal(coord.getSnapshot().projectId, 'p-B');
  assert.equal(dA1.calls.serverStart, 0);
  assert.equal(dB.calls.serverStart, 1);
});

await test('controlled install failure retries cleanly from failed stage', async () => {
  const coord = new ProjectStartupCoordinator();
  let failOnce = true;
  const d = makeMockDriver({
    installFn: async () => {
      if (failOnce) {
        failOnce = false;
        return { ok: false, exitCode: 1, error: 'network glitch' };
      }
      return { ok: true, exitCode: 0 };
    },
  });
  const s1 = await coord.start({ projectId: 'p-retry', files: REACT_VITE_FILES, trigger: 'auto', webcontainer: d.webcontainer, nativeRuntime: d.nativeRuntime });
  assert.equal(s1.stage, 'error');
  assert.equal(s1.failedStage, 'installing_dependencies');
  assert.equal(d.calls.boot, 1);
  assert.equal(d.calls.install, 1);

  const s2 = await coord.retry('p-retry', { webcontainer: d.webcontainer, nativeRuntime: d.nativeRuntime });
  assert.equal(s2.stage, 'starting_server');
  assert.equal(d.calls.install, 2);
  assert.equal(d.calls.serverStart, 1);
});

await test('Auto Install OFF proceeds to dev server when valid deps already installed', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({
    startupMode: 'automatic',
    autoInstallDependencies: false,
    autoStartDevServer: true,
  });
  const coord = new ProjectStartupCoordinator();
  const d = makeMockDriver({ needsInstall: { needsInstall: false, reason: 'cached', fingerprint: 'fp-ok' } });
  const snap = await coord.start({
    projectId: 'p-cached-deps',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    webcontainer: d.webcontainer,
    nativeRuntime: d.nativeRuntime,
  });
  assert.equal(snap.stage, 'starting_server');
  assert.equal(d.calls.install, 0);
  assert.equal(d.calls.serverStart, 1);
});

await test('mid-flight switch to Manual blocks downstream install and dev server', async () => {
  const coord = new ProjectStartupCoordinator();
  const d = makeMockDriver({
    bootFn: async () => {
      runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'manual' });
      return { mock: true };
    },
  });
  const snap = await coord.start({
    projectId: 'p-mid-manual',
    files: REACT_VITE_FILES,
    trigger: 'auto',
    webcontainer: d.webcontainer,
    nativeRuntime: d.nativeRuntime,
  });
  assert.equal(snap.stage, 'awaiting_manual');
  assert.equal(d.calls.install, 0);
  assert.equal(d.calls.serverStart, 0);
});

await test('stale executionConfigHash trust invalidation blocks even in Automatic mode', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic' });
  runtimeTrustRegistry.setTrust('p-stale-trust', 'untrusted', {
    executionConfigHash: 'old-hash-123',
    userConsented: true,
  });
  const coord = new ProjectStartupCoordinator();
  const d = makeMockDriver();
  const snap = await coord.start({
    projectId: 'p-stale-trust',
    files: REACT_VITE_FILES,
    trustLevel: 'untrusted',
    trigger: 'auto',
    webcontainer: d.webcontainer,
    nativeRuntime: d.nativeRuntime,
  });
  assert.equal(snap.stage, 'awaiting_trust');
  assert.equal(snap.trustRequired, true);
  assert.equal(d.calls.boot, 0);
  assert.equal(d.calls.install, 0);
  assert.equal(d.calls.serverStart, 0);
});

await test('monorepo targetId selection proceeds cleanly with scoped prefix', async () => {
  const coord = new ProjectStartupCoordinator();
  let lastCmd = null;
  const d = makeMockDriver({
    webcontainer: {
      startDevServer: async (cmd) => {
        lastCmd = cmd;
        return true;
      },
    },
  });
  const snap = await coord.start({
    projectId: 'p-mono-run',
    files: [
      { path: 'apps/web/package.json', language: 'json', content: JSON.stringify({ name: 'web', scripts: { dev: 'vite' } }) },
      { path: 'apps/api/package.json', language: 'json', content: JSON.stringify({ name: 'api', scripts: { start: 'node index.js' } }) },
    ],
    targetId: 'webcontainer:apps/web',
    trigger: 'manual-start',
    webcontainer: d.webcontainer,
    nativeRuntime: d.nativeRuntime,
  });
  assert.equal(snap.stage, 'starting_server');
  assert.equal(lastCmd, 'npm run dev --prefix apps/web');
});

console.log(`\nALL ${passed} FEATURE-010 UNIT TESTS PASSED`);

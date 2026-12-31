/**
 * FINAL-QA-02 Attempt 2 — Deterministic Unit & Race Regression Suite
 *
 * Tests actual production modules bundled via esbuild:
 * 1. ProjectStartupCoordinator authoritative deduplication across auto, manual-start, install-only.
 * 2. Explicit restart/retry still work after active startup.
 * 3. Delayed Project A completion cannot overwrite active Project B state on A -> B switch.
 * 4. Trust policy: lifecycle hook detection, config-hash invalidation, explicit revocation.
 *
 * Usage: node scripts/final-qa02-attempt2-unit-tests.mjs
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
Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
if (typeof globalThis.Worker === 'undefined') {
  globalThis.Worker = class MockWorker {};
}

const outFile = path.join(os.tmpdir(), 'gb-final-qa02-attempt2-bundle.mjs');
buildSync({
  stdin: {
    contents: `
      export { ProjectStartupCoordinator } from './src/services/runtime/projectStartupCoordinator.ts';
      export { runtimeExecutionSettingsStore } from './src/services/runtime/executionSettings.ts';
      export {
        runtimeTrustRegistry,
        inspectPackageLifecycleHooks,
        computeExecutionConfigHash,
        evaluateAutoExecutionPolicy,
      } from './src/services/webcontainer/runtimeTrust.ts';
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

const {
  ProjectStartupCoordinator,
  runtimeExecutionSettingsStore,
  runtimeTrustRegistry,
  inspectPackageLifecycleHooks,
  computeExecutionConfigHash,
  evaluateAutoExecutionPolicy,
} = await import(pathToFileURL(outFile).href);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const VITE_FILES = [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'qa02-vite-app',
      scripts: { dev: 'vite' },
      dependencies: { react: '^18.3.1' },
      devDependencies: { vite: '^5.4.0' },
    }),
  },
  { path: 'index.html', language: 'html', content: '<div id="root"></div>' },
];

function makeDriver(gates = {}) {
  const counts = { boot: 0, mount: 0, install: 0, start: 0, restart: 0 };
  let mountedPid = null;
  let runningPid = null;
  const stages = [];
  const driver = {
    counts,
    stages,
    attachProject: () => {},
    hasInstance: () => counts.boot > 0,
    isProjectMounted: (pid) => mountedPid === pid,
    boot: async () => {
      counts.boot += 1;
      if (gates.boot) await gates.boot.promise;
      return { id: 'mock-wc' };
    },
    mountProject: async (_files, _deps, _type, pid) => {
      counts.mount += 1;
      if (gates.mount) await gates.mount.promise;
      mountedPid = pid;
      return true;
    },
    flushFileSync: async () => {},
    ensureTerminalSession: async () => 'term-1',
    needsDependencyInstall: async () => ({ needsInstall: true, reason: 'missing', fingerprint: 'fp-1' }),
    installDependencies: async () => {
      counts.install += 1;
      if (gates.install) await gates.install.promise;
      return { ok: true, exitCode: 0 };
    },
    recordInstallComplete: () => {},
    isDevServerRunning: (pid) => runningPid === pid,
    isDevServerStarting: () => false,
    startDevServer: async (_cmd, pid) => {
      counts.start += 1;
      if (gates.start) await gates.start.promise;
      runningPid = pid;
      return true;
    },
    restartDevServer: async (_cmd, pid) => {
      counts.restart += 1;
      runningPid = pid;
      return true;
    },
    hasActivePreviewUrl: () => false,
    setWebContainerStage: (s) => stages.push(s),
  };
  return driver;
}

let passed = 0;
async function test(name, fn) {
  storeMap.clear();
  runtimeTrustRegistry.clear();
  runtimeExecutionSettingsStore.reloadFromStorage();
  runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: 'automatic' });
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test('Rapid concurrent auto + manual-start + install-only join single startup pipeline', async () => {
  const bootGate = deferred();
  const installGate = deferred();
  const driver = makeDriver({ boot: bootGate, install: installGate });
  const coord = new ProjectStartupCoordinator();
  const baseReq = {
    projectId: 'proj-dedup',
    files: VITE_FILES,
    projectType: 'react',
    trustLevel: 'trusted',
    webcontainer: driver,
    overrideCapabilitySignals: { crossOriginIsolated: true, isSecureContext: true, supportsWebContainer: true, deviceMemoryGb: 8, hardwareConcurrency: 8, isMobile: false },
  };

  // Fire auto, second auto with different activationKey, manual-start, and install-only while booting
  const p1 = coord.start({ ...baseReq, trigger: 'auto', activationKey: 'proj-dedup::auto:1' });
  const p2 = coord.start({ ...baseReq, trigger: 'auto', activationKey: 'proj-dedup::auto:2' });
  const p3 = coord.start({ ...baseReq, trigger: 'manual-start' });
  const p4 = coord.start({ ...baseReq, trigger: 'install-only' });

  bootGate.resolve();
  // Fire another manual-start while installing
  await new Promise((r) => setTimeout(r, 20));
  const p5 = coord.start({ ...baseReq, trigger: 'manual-start' });
  installGate.resolve();

  const [r1, r2, r3, r4, r5] = await Promise.all([p1, p2, p3, p4, p5]);
  assert.equal(driver.counts.boot, 1, `Expected boot=1, got ${driver.counts.boot}`);
  assert.equal(driver.counts.mount, 1, `Expected mount=1, got ${driver.counts.mount}`);
  assert.equal(driver.counts.install, 1, `Expected install=1, got ${driver.counts.install}`);
  assert.equal(driver.counts.start, 1, `Expected start=1, got ${driver.counts.start}`);
  assert.equal(r1.generation, r2.generation);
  assert.equal(r1.generation, r3.generation);
  assert.equal(r1.generation, r4.generation);
  assert.equal(r1.generation, r5.generation);
  console.log(`  COUNTS=${JSON.stringify(driver.counts)}`);
});

await test('Explicit restart still executes after active startup completes', async () => {
  const driver = makeDriver();
  const coord = new ProjectStartupCoordinator();
  const baseReq = {
    projectId: 'proj-restart',
    files: VITE_FILES,
    projectType: 'react',
    trustLevel: 'trusted',
    webcontainer: driver,
    overrideCapabilitySignals: { crossOriginIsolated: true, isSecureContext: true, supportsWebContainer: true, deviceMemoryGb: 8, hardwareConcurrency: 8, isMobile: false },
  };
  await coord.start({ ...baseReq, trigger: 'auto' });
  await coord.start({ ...baseReq, trigger: 'restart' });
  assert.equal(driver.counts.restart, 1, 'Explicit restart must invoke restartDevServer once');
});

await test('Delayed Project A startup completion cannot overwrite active Project B state', async () => {
  const installGateA = deferred();
  const driverA = makeDriver({ install: installGateA });
  const coord = new ProjectStartupCoordinator();

  const pA = coord.start({
    projectId: 'proj-A',
    files: VITE_FILES,
    projectType: 'react',
    trustLevel: 'trusted',
    trigger: 'auto',
    webcontainer: driverA,
    overrideCapabilitySignals: { crossOriginIsolated: true, isSecureContext: true, supportsWebContainer: true, deviceMemoryGb: 8, hardwareConcurrency: 8, isMobile: false },
  });

  // Wait until A is blocked in install
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(driverA.counts.install, 1, 'Project A should be installing');

  // Switch A -> B and start static Project B (matches actual IDE switch lifecycle)
  coord.notifyProjectSwitch('proj-B');
  const driverB = makeDriver();
  await coord.start({
    projectId: 'proj-B',
    files: [{ path: 'index.html', language: 'html', content: '<h1>Project B</h1>' }],
    projectType: 'plain',
    trustLevel: 'trusted',
    trigger: 'auto',
    webcontainer: driverB,
    overrideCapabilitySignals: { crossOriginIsolated: true, isSecureContext: true, supportsWebContainer: true, deviceMemoryGb: 8, hardwareConcurrency: 8, isMobile: false },
  });
  assert.equal(coord.getSnapshot().projectId, 'proj-B');
  const snapBBefore = coord.getSnapshot();

  // Release delayed Project A install completion AFTER switch to B
  installGateA.resolve();
  await pA;

  // Verify B was never overwritten or started A's server
  const snapBAfter = coord.getSnapshot();
  assert.equal(snapBAfter.projectId, 'proj-B', 'Active project must remain proj-B');
  assert.equal(snapBAfter.stage, snapBBefore.stage, 'Stale A completion must not mutate B stage');
  assert.equal(driverA.counts.start, 0, 'Obsolete Project A must NEVER start dev server after switch to B');
  assert.equal(driverB.counts.boot, 0, 'Static Project B must never boot WebContainer');

  // Switch back B -> A cleanly
  coord.notifyProjectSwitch('proj-A');
  await coord.start({
    projectId: 'proj-A',
    files: VITE_FILES,
    projectType: 'react',
    trustLevel: 'trusted',
    trigger: 'auto',
    webcontainer: makeDriver(),
    overrideCapabilitySignals: { crossOriginIsolated: true, isSecureContext: true, supportsWebContainer: true, deviceMemoryGb: 8, hardwareConcurrency: 8, isMobile: false },
  });
  assert.equal(coord.getSnapshot().projectId, 'proj-A');
  console.log('  RACE_GUARD: A serverStarts after switch=0, B stage unchanged, static B boots=0');
});

await test('Trust policy detects lifecycle hooks, blocks untrusted execution, honors revocation, and scopes consent to config hash', () => {
  const hookFiles = [
    {
      path: 'package.json',
      language: 'json',
      content: JSON.stringify({ name: 'hooked', scripts: { postinstall: 'echo HARMLESS' } }),
    },
  ];
  const hooks = inspectPackageLifecycleHooks(hookFiles);
  assert.equal(hooks.hasLifecycleHooks, true);
  assert.equal(hooks.hooks[0].scriptName, 'postinstall');

  const h1 = computeExecutionConfigHash(hookFiles);
  runtimeTrustRegistry.setTrust('proj-hook', 'untrusted', {
    source: 'local',
    executionConfigHash: h1,
    userConsented: false,
  });
  const blocked = evaluateAutoExecutionPolicy({
    files: hookFiles,
    trustLevel: 'untrusted',
    userConsented: false,
  });
  assert.equal(blocked.canAutoInstall, false);
  assert.equal(blocked.canAutoStart, false);
  assert.equal(blocked.useIgnoreScripts, true);
  assert.equal(blocked.requiresConsent, true);

  // Explicit consent allows execution for matching hash
  runtimeTrustRegistry.grantConsent('proj-hook', { executionConfigHash: h1 });
  const allowed = evaluateAutoExecutionPolicy({
    files: hookFiles,
    trustLevel: 'untrusted',
    userConsented: true,
    expectedExecutionConfigHash: h1,
    consentedExecutionConfigHash: h1,
  });
  assert.equal(allowed.canAutoStart, true);

  // Modifying execution config invalidates prior consent
  const modifiedFiles = [
    {
      path: 'package.json',
      language: 'json',
      content: JSON.stringify({ name: 'hooked', scripts: { postinstall: 'echo CHANGED' } }),
    },
  ];
  const h2 = computeExecutionConfigHash(modifiedFiles);
  assert.notEqual(h1, h2);
  const invalidated = evaluateAutoExecutionPolicy({
    files: modifiedFiles,
    trustLevel: 'untrusted',
    userConsented: true,
    expectedExecutionConfigHash: h2,
    consentedExecutionConfigHash: h1,
  });
  assert.equal(invalidated.canAutoStart, false);
  assert.equal(invalidated.requiresConsent, true);

  // Explicit revocation locks a previously trusted project
  runtimeTrustRegistry.setTrust('proj-clean', 'trusted', { userConsented: true });
  assert.equal(runtimeTrustRegistry.canExecute('proj-clean').allowed, true);
  runtimeTrustRegistry.revokeConsent('proj-clean');
  assert.equal(runtimeTrustRegistry.canExecute('proj-clean').allowed, false);
});

console.log(`\nFINAL-QA-02 Attempt 2 unit & race tests: ${passed}/4 passed`);

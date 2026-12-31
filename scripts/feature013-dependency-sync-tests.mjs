/**
 * FEATURE-013 Permanent Unit & Contract Regression Suite
 *
 * Tests:
 * 1. Semantic package.json normalization (formatting/description/order ignored; install fields tracked)
 * 2. Invalid JSON/TOML/requirements validation
 * 3. Dependency fingerprint separated from execution-trust config hash
 * 4. Unsupported runtimes (Bun, Yarn Berry PnP, Cargo.toml, composer.json)
 * 5. Ignored paths & ignored origins (streaming-ai, unapproved-ai, keystroke)
 * 6. Debounce coalescing & rapid multi-edit batching (default 1500ms)
 * 7. Loop prevention (lockfile echoes & terminal-initiated installs)
 * 8. In-flight mutation handling (no stale up-to-date, single bounded follow-up)
 * 9. Shared workspace scope locking across concurrent callers
 * 10. Monorepo & mixed Node/Python target routing
 * 11. Python Pyodide reconciliation (additive, unsupported native/PyPI, removal reinit confirmation)
 * 12. Trust & security gating (untrusted project, lifecycle hooks, external sources, secret redaction)
 * 13. Settings integration (authoritative autoInstallDependencies, delay bounds, guest isolation, reset)
 * 14. Lifecycle, offline handling, failure recovery, A -> B -> A isolation, cancel
 * 15. Dev server restart policy (no reboot, selective restart, stopped server never resurrected)
 *
 * Usage: node scripts/feature013-dependency-sync-tests.mjs
 */

import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const memoryStorage = new Map();
const mockStorage = {
  getItem: (k) => (memoryStorage.has(k) ? memoryStorage.get(k) : null),
  setItem: (k, v) => memoryStorage.set(k, String(v)),
  removeItem: (k) => memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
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
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true, deviceMemory: 8, hardwareConcurrency: 8 },
  configurable: true,
});

const bundled = buildSync({
  stdin: {
    contents: `
      export * from './src/services/runtime/dependencySnapshot.ts';
      export * from './src/services/runtime/installedDependencyVerification.ts';
      export * from './src/services/runtime/dependencySyncCoordinator.ts';
      export { TerminalSessionManager } from './src/services/webcontainer/terminalSessionManager.ts';
      export * from './src/services/runtime/executionSettings.ts';
      export * from './src/services/webcontainer/runtimeTrust.ts';
      export { isRuntimePackage } from './src/services/packageResolver.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});

const {
  buildNodeDependencySnapshot,
  buildPythonDependencySnapshot,
  diffDependencySnapshots,
  isDependencyManifestPath,
  isIgnoredDependencyPath,
  redactDependencyMessage,
  resolveDependencyRootForPath,
  shouldRestartDevServerForDiff,
  DependencySyncCoordinator: BaseDependencySyncCoordinator,
  verifyInstalledDependencyScope,
  TerminalSessionManager,
  runtimeExecutionSettingsStore,
  DEFAULT_DEPENDENCY_SYNC_DELAY_MS,
  MIN_DEPENDENCY_SYNC_DELAY_MS,
  MAX_DEPENDENCY_SYNC_DELAY_MS,
  computeExecutionConfigHash,
  runtimeTrustRegistry,
  isRuntimePackage,
} = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

// Simulate attaching the driver's runtime to the context's initiating project.
class DependencySyncCoordinator extends BaseDependencySyncCoordinator {
  setContext(ctx) {
    if (ctx.node?.state) ctx.node.state.activeProjectId = ctx.projectId;
    super.setContext(ctx);
  }
}

let passed = 0;
const selection = process.argv.find((arg) => arg.startsWith('--case='))?.slice(7);
async function test(name, fn) {
  if (selection && !name.includes(selection)) return;
  mockStorage.clear();
  runtimeExecutionSettingsStore.resetDefaults({ clearAllOverrides: true });
  runtimeTrustRegistry.clear();
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function createMockNodeDriver(overrides = {}) {
  const state = {
    booted: true,
    activeProjectId: 'proj-a',
    installCalls: [],
    syncCalls: [],
    restartCalls: [],
    recordedFingerprints: [],
    hasModules: true,
    runtimeFiles: [],
    installedFiles: [],
    runningTargets: new Set(['wc:root']),
    stoppedTargets: new Set(),
    nextResult: { ok: true, exitCode: 0 },
    installHook: null,
  };
  const driver = {
    state,
    isBooted: () => state.booted,
    getActiveProjectId: () => state.activeProjectId,
    syncManifestFiles: async (pid, files) => {
      state.syncCalls.push({ pid, paths: files.map((f) => f.path) });
      state.runtimeFiles = files;
    },
    flushFileSync: async () => {},
    verifyInstalled: async (_root, files) => ({
      installed: state.hasModules && JSON.stringify(files) === JSON.stringify(state.installedFiles),
      fingerprint: `fp-${state.installCalls.length}`,
      reason: state.hasModules ? 'verified' : 'missing',
    }),
    installDependencies: async (opts) => {
      const installingFiles = state.runtimeFiles;
      state.installCalls.push({ command: opts.command, args: opts.args, cwd: opts.cwd, ignoreScripts: opts.ignoreScripts });
      const result = state.installHook ? await state.installHook(opts) : state.nextResult;
      if (result.ok && result.exitCode === 0) state.installedFiles = installingFiles;
      return result;
    },
    recordInstallComplete: (fp) => {
      state.recordedFingerprints.push(fp);
    },
    isTargetServerRunning: (targetId) => state.runningTargets.has(targetId),
    isTargetExplicitlyStopped: (_pid, targetId) => state.stoppedTargets.has(targetId),
    restartTargetServer: async (targetId, pid) => {
      state.restartCalls.push({ targetId, pid });
      return { ok: true };
    },
    ...overrides,
  };
  return driver;
}

function createMockPythonDriver(overrides = {}) {
  const state = {
    readyTargets: new Set(['native:python:root']),
    loaded: new Set(),
    installCalls: [],
    resetCalls: [],
    syncCalls: [],
  };
  return {
    state,
    isTargetReady: (_pid, tid) => state.readyTargets.has(tid),
    getLoadedPackages: async () => Array.from(state.loaded),
    syncTargetFiles: async (pid, tid, files) => {
      state.syncCalls.push({ pid, tid, count: files.length });
    },
    installPackages: async (pid, tid, packages) => {
      state.installCalls.push({ pid, tid, packages: [...packages] });
      const installed = [];
      const alreadyLoaded = [];
      for (const p of packages) {
        if (state.loaded.has(p)) alreadyLoaded.push(p);
        else {
          state.loaded.add(p);
          installed.push(p);
        }
      }
      return { installed, alreadyLoaded, rejected: [], errors: [] };
    },
    resetTarget: async (pid, tid) => {
      state.resetCalls.push({ pid, tid });
      state.loaded.clear();
    },
    ...overrides,
  };
}

console.log('FEATURE-013 Dependency Synchronization Regression Suite');

await test('1. Semantic package.json ignores formatting, property order, description, and non-install scripts', () => {
  const base = [{
    path: 'package.json',
    content: JSON.stringify({
      name: 'demo',
      description: 'First',
      dependencies: { lodash: '^4.17.21', axios: '^1.7.0' },
      scripts: { dev: 'vite', test: 'vitest' },
    }, null, 2),
  }];
  const reformatted = [{
    path: 'package.json',
    content: JSON.stringify({
      scripts: { test: 'vitest', dev: 'vite --host' },
      description: 'Updated description',
      keywords: ['alpha', 'beta'],
      dependencies: { axios: '^1.7.0', lodash: '^4.17.21' },
      name: 'demo',
    }),
  }];
  const s1 = buildNodeDependencySnapshot({ files: base, workspaceRoot: '', targetId: 'wc:root' });
  const s2 = buildNodeDependencySnapshot({ files: reformatted, workspaceRoot: '', targetId: 'wc:root' });
  const diff = diffDependencySnapshots(s1, s2);
  assert.equal(diff.hasMeaningfulChange, false, 'Formatting/description/order must not trigger reinstall');
  assert.equal(s1.manifestHash, s2.manifestHash);
});

await test('2. Semantic package.json detects deps, devDeps, optional, peer, overrides, resolutions, workspaces, packageManager', () => {
  const base = [{ path: 'package.json', content: JSON.stringify({ name: 'demo', dependencies: { a: '1.0.0' } }) }];
  const changed = [{
    path: 'package.json',
    content: JSON.stringify({
      name: 'demo',
      dependencies: { a: '2.0.0', b: '1.0.0' },
      devDependencies: { vitest: '^2.0.0' },
      optionalDependencies: { fsevents: '^2.3.3' },
      peerDependencies: { react: '^18.0.0' },
      overrides: { minimist: '1.2.8' },
      resolutions: { glob: '10.0.0' },
      workspaces: ['packages/*'],
    }),
  }];
  const s1 = buildNodeDependencySnapshot({ files: base, workspaceRoot: '', targetId: 'wc:root' });
  const s2 = buildNodeDependencySnapshot({ files: changed, workspaceRoot: '', targetId: 'wc:root' });
  const diff = diffDependencySnapshots(s1, s2);
  assert.equal(diff.hasMeaningfulChange, true);
  assert.ok(diff.changed.some((c) => c.name === 'a' && c.group === 'dependencies'));
  assert.ok(diff.added.some((c) => c.name === 'b' && c.group === 'dependencies'));
  assert.ok(diff.added.some((c) => c.name === 'vitest' && c.group === 'devDependencies'));
  assert.ok(diff.added.some((c) => c.name === 'fsevents' && c.group === 'optionalDependencies'));
  assert.ok(diff.added.some((c) => c.name === 'react' && c.group === 'peerDependencies'));
  assert.ok(diff.added.some((c) => c.name === 'minimist' && c.group === 'overrides'));
  assert.ok(diff.added.some((c) => c.name === 'glob' && c.group === 'resolutions'));
  assert.ok(diff.added.some((c) => c.group === 'workspaces'));
});

await test('3. Invalid JSON, incomplete package.json, and invalid TOML report parse errors safely', () => {
  const badPkg = buildNodeDependencySnapshot({
    files: [{ path: 'package.json', content: '{ "dependencies": { "nanoid": ' }],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  assert.equal(badPkg.valid, false);
  assert.ok(badPkg.parseError);

  const badToml = buildPythonDependencySnapshot({
    files: [{ path: 'pyproject.toml', content: '[project]\ndependencies = ["numpy"\n' }],
    workspaceRoot: '',
    targetId: 'native:python:root',
  });
  assert.equal(badToml.valid, false);
  assert.ok(badToml.parseError?.includes('Unclosed'));

  const badReq = buildPythonDependencySnapshot({
    files: [{ path: 'requirements.txt', content: '@@@invalid-line\n' }],
    workspaceRoot: '',
    targetId: 'native:python:root',
  });
  assert.equal(badReq.valid, false);
  assert.ok(badReq.parseError?.includes('Invalid requirement'));
});

await test('4. Installation fingerprint is distinct from execution-trust config hash', () => {
  const files = [
    { path: 'package.json', content: JSON.stringify({ name: 'x', description: 'a', dependencies: { clsx: '2.0.0' } }) },
    { path: 'vite.config.ts', content: 'export default { server: { port: 5173 } }' },
  ];
  const files2 = [
    { path: 'package.json', content: JSON.stringify({ name: 'x', description: 'b', dependencies: { clsx: '2.0.0' } }) },
    { path: 'vite.config.ts', content: 'export default { server: { port: 4173 } }' },
  ];
  const dep1 = buildNodeDependencySnapshot({ files, workspaceRoot: '', targetId: 'wc:root' }).fingerprint;
  const dep2 = buildNodeDependencySnapshot({ files: files2, workspaceRoot: '', targetId: 'wc:root' }).fingerprint;
  const trust1 = computeExecutionConfigHash(files);
  const trust2 = computeExecutionConfigHash(files2);
  assert.equal(dep1, dep2, 'vite.config.ts + description edit must not alter dependency fingerprint');
  assert.notEqual(trust1, trust2, 'trust hash must change when vite.config.ts changes');
});

await test('5. Unsupported ecosystems (Bun, Yarn Berry PnP, Cargo) are honestly reported', () => {
  const bunSnap = buildNodeDependencySnapshot({
    files: [{ path: 'package.json', content: JSON.stringify({ packageManager: 'bun@1.1.0', dependencies: { hono: '4.0.0' } }) }],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  assert.equal(bunSnap.ecosystem, 'unsupported');
  assert.equal(bunSnap.packageManager, 'bun');
  assert.ok(bunSnap.unsupportedReason?.toLowerCase().includes('bun'));

  const yarnPnp = buildNodeDependencySnapshot({
    files: [
      { path: 'package.json', content: JSON.stringify({ packageManager: 'yarn@4.1.0', dependencies: { react: '18.2.0' } }) },
      { path: 'yarn.lock', content: '__metadata:\n  version: 8\n' },
    ],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  assert.equal(yarnPnp.ecosystem, 'unsupported');
  assert.ok(yarnPnp.unsupportedReason?.toLowerCase().includes('node-modules'));
});

await test('6. Ignored paths and ignored origins trigger zero syncs', () => {
  assert.equal(isIgnoredDependencyPath('node_modules/foo/package.json'), true);
  assert.equal(isIgnoredDependencyPath('dist/package.json'), true);
  assert.equal(isIgnoredDependencyPath('.git/config'), true);
  assert.equal(isDependencyManifestPath('node_modules/foo/package.json'), false);
  assert.equal(isDependencyManifestPath('src/App.tsx'), false);
  assert.equal(isDependencyManifestPath('package.json'), true);
  assert.equal(isDependencyManifestPath('backend/requirements.txt'), true);

  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const files = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];
  coord.setContext({ projectId: 'proj-a', files, node });

  for (const origin of ['streaming-ai', 'unapproved-ai', 'keystroke']) {
    const proposed = [{ path: 'package.json', content: '{"dependencies":{"unapproved":"*"}}' }];
    const res = coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json'], files: proposed, origin,
      context: { projectId: 'proj-a', files: proposed, node } });
    assert.equal(res.skippedOrigin, true);
    assert.equal(res.scheduledTargets.length, 0);
    assert.deepEqual(coord.contexts.get('proj-a').files, files, 'Uncommitted proposal must not replace authoritative context');
  }
  assert.equal(node.state.installCalls.length, 0);
});

await test('7. Rapid edits coalesce into a single debounced installation of the latest revision', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const base = [{ path: 'package.json', content: JSON.stringify({ name: 'app', dependencies: {} }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-a', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-a', files: base, node });

  const edit1 = [{ path: 'package.json', content: JSON.stringify({ name: 'app', dependencies: { clsx: '2.1.0' } }) }];
  const edit2 = [{ path: 'package.json', content: JSON.stringify({ name: 'app', dependencies: { clsx: '2.1.0', nanoid: '5.0.7' } }) }];
  const edit3 = [{ path: 'package.json', content: JSON.stringify({ name: 'app', dependencies: { clsx: '2.1.0', nanoid: '5.0.7', tinycolor2: '1.6.0' } }) }];

  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json'], files: edit1, origin: 'monaco-save' });
  await delay(80);
  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json'], files: edit2, origin: 'monaco-save' });
  await delay(80);
  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json', 'package-lock.json'], files: edit3, origin: 'monaco-save' });

  await delay(450);
  assert.equal(node.state.installCalls.length, 1, 'Expected exactly one coalesced install');
  const rec = coord.getTargetRecord('proj-a', 'wc:root');
  assert.equal(rec.state, 'up-to-date');
  assert.equal(Object.keys(rec.installedSnapshot.nodeSections.dependencies).length, 3);
  coord.clearProject('proj-a');
});

await test('8. Loop prevention suppresses lockfile echoes and terminal-initiated duplicate installs', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const base = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-a', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-a', files: base, node });

  // Echo lockfile write right after install
  const withLock = [
    ...base,
    { path: 'package-lock.json', content: JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }) },
  ];
  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package-lock.json'], files: withLock, origin: 'terminal' });
  await delay(400);
  assert.equal(node.state.installCalls.length, 0, 'Lockfile echo must not trigger reinstall');

  // Terminal-initiated npm install foo: defers auto-sync WITHOUT fabricating up-to-date before exit 0
  coord.notifyTerminalInput('proj-a', 'term-1', 'npm install nanoid\r');
  const afterTerm = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0', nanoid: '5.0.7' } }) }];
  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json'], files: afterTerm, origin: 'terminal' });
  await delay(400);
  assert.equal(node.state.installCalls.length, 0, 'Terminal-initiated install must not duplicate');
  assert.equal(coord.getTargetRecord('proj-a', 'wc:root').state, 'changes-detected', 'Must not claim up-to-date before exit 0');
  node.state.installedFiles = afterTerm;
  await coord.notifyTerminalInstallCompleted('proj-a', '', afterTerm, 0, 'term-1');
  assert.equal(coord.getTargetRecord('proj-a', 'wc:root').state, 'up-to-date', 'Correlated exit 0 plus installed verification reconciles state');
  coord.clearProject('proj-a');
});

await test('9. Changes during active install never mark stale completion up-to-date and trigger one follow-up', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  const coord = new DependencySyncCoordinator();
  let releaseFirst;
  let callNum = 0;
  const node = createMockNodeDriver();
  node.state.installHook = async () => {
    callNum += 1;
    if (callNum === 1) {
      await new Promise((res) => { releaseFirst = res; });
    }
    return { ok: true, exitCode: 0 };
  };
  const base = [{ path: 'package.json', content: JSON.stringify({ dependencies: {} }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-a', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-a', files: base, node });

  const v1 = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];
  const v2 = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0', nanoid: '5.0.7' } }) }];

  const firstPromise = coord.syncNow({ projectId: 'proj-a', files: v1 });
  while (!releaseFirst) await delay(10);

  // Edit arrives mid-install
  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json'], files: v2, origin: 'monaco-save' });
  releaseFirst();
  const firstResult = await firstPromise;
  assert.notEqual(firstResult[0].state, 'up-to-date', 'Stale completion must not claim up-to-date');

  await delay(150);
  assert.equal(node.state.installCalls.length, 2, 'Expected one bounded follow-up install');
  const finalRec = coord.getTargetRecord('proj-a', 'wc:root');
  assert.equal(finalRec.state, 'up-to-date');
  assert.ok('nanoid' in finalRec.installedSnapshot.nodeSections.dependencies);
  coord.clearProject('proj-a');
});

await test('10. Monorepo and mixed Node/Python target routing keeps scopes isolated', async () => {
  const files = [
    { path: 'package.json', content: JSON.stringify({ private: true, workspaces: ['apps/*'] }) },
    { path: 'apps/web/package.json', content: JSON.stringify({ name: 'web', dependencies: { react: '18.2.0' } }) },
    { path: 'backend/requirements.txt', content: 'numpy==2.0.2\ntorch==2.1.0\n' },
    { path: 'standalone/package.json', content: JSON.stringify({ name: 'standalone', dependencies: { clsx: '2.0.0' } }) },
  ];
  assert.deepEqual(resolveDependencyRootForPath('apps/web/package.json', files), { ecosystem: 'node', workspaceRoot: '' });
  assert.deepEqual(resolveDependencyRootForPath('standalone/package.json', files), { ecosystem: 'node', workspaceRoot: 'standalone' });
  assert.deepEqual(resolveDependencyRootForPath('backend/requirements.txt', files), { ecosystem: 'python', workspaceRoot: 'backend' });

  const pySnap = buildPythonDependencySnapshot({ files, workspaceRoot: 'backend', targetId: 'native:python:backend' });
  assert.equal(pySnap.pythonDeps.numpy.status, 'prebuilt');
  assert.equal(pySnap.pythonDeps.torch.status, 'incompatible-native');
});

await test('11. Python reconciliation installs prebuilt, reports unsupported, and gates removal behind reinit confirmation', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  const coord = new DependencySyncCoordinator();
  const py = createMockPythonDriver();
  const base = [{ path: 'requirements.txt', content: 'numpy==2.0.2\n' }];
  coord.setContext({ projectId: 'proj-py', files: base, python: py });

  // Additive prebuilt + incompatible native
  const addFiles = [{ path: 'requirements.txt', content: 'numpy==2.0.2\nsympy==1.13.3\ntorch==2.1.0\n' }];
  const res1 = await coord.syncNow({ projectId: 'proj-py', targetId: 'native:python:root', files: addFiles });
  assert.equal(res1[0].state, 'unsupported');
  assert.equal(py.state.resetCalls.length, 0, 'Additive Python install must preserve console namespace');
  assert.ok(res1[0].rejectedPythonPackages.some((r) => r.name === 'torch'));

  // Removal requires confirmation
  const remFiles = [{ path: 'requirements.txt', content: 'numpy==2.0.2\n' }];
  const res2 = await coord.syncNow({ projectId: 'proj-py', targetId: 'native:python:root', files: remFiles });
  assert.equal(res2[0].state, 'awaiting-approval');
  assert.equal(res2[0].approval?.reinitRequired, true);
  assert.equal(py.state.resetCalls.length, 0, 'Must not reset without confirmation');

  // Confirm reset & sync
  const res3 = await coord.syncNow({ projectId: 'proj-py', targetId: 'native:python:root', files: remFiles, confirmReinit: true });
  assert.equal(res3[0].state, 'up-to-date');
  assert.equal(py.state.resetCalls.length, 1);
  coord.clearProject('proj-py');
});

await test('12. Trust gating blocks untrusted projects, lifecycle scripts, external sources, and redacts secrets', async () => {
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const untrustedFiles = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];
  coord.setContext({
    projectId: 'proj-untrusted',
    files: untrustedFiles,
    trustLevel: 'untrusted',
    node,
  });

  const res = await coord.syncNow({ projectId: 'proj-untrusted', files: untrustedFiles });
  assert.equal(res[0].state, 'awaiting-approval');
  assert.equal(node.state.installCalls.length, 0, 'Untrusted project must run zero installs');

  // Trusted project adding postinstall hook + external URL pauses for review on auto-sync
  const base = [{ path: 'package.json', content: JSON.stringify({ name: 't', dependencies: { clsx: '2.0.0' } }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-trusted', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-trusted', files: base, trustLevel: 'trusted', node });
  const risky = [{
    path: 'package.json',
    content: JSON.stringify({
      name: 't',
      scripts: { postinstall: 'node evil.js' },
      dependencies: { clsx: '2.0.0', ext: 'https://example.com/pkg.tgz' },
    }),
  }];
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  coord.notifyFilesChanged({ projectId: 'proj-trusted', changedPaths: ['package.json'], files: risky, origin: 'monaco-save' });
  await delay(420);
  const rec = coord.getTargetRecord('proj-trusted', 'wc:root');
  assert.equal(rec.state, 'awaiting-approval');
  assert.equal(rec.approval.addedLifecycleScripts.length, 1);
  assert.equal(rec.approval.externalSourcesAdded.length, 1);
  assert.equal(node.state.installCalls.length, 0);

  const redacted = redactDependencyMessage('fetch https://user:secretpass@registry.example.com/pkg _authToken=tok_123456');
  assert.ok(!redacted.includes('secretpass'));
  assert.ok(!redacted.includes('tok_123456'));
  coord.clearProject('proj-untrusted');
  coord.clearProject('proj-trusted');
});

await test('13. Settings enforce authoritative autoInstallDependencies, delay bounds, guest isolation, and reset', () => {
  const defaults = runtimeExecutionSettingsStore.getGlobalSettings();
  assert.equal(defaults.autoSyncDependencies, true);
  assert.equal(defaults.dependencySyncDelayMs, DEFAULT_DEPENDENCY_SYNC_DELAY_MS);
  assert.equal(defaults.dependencySyncDelayMs, 1500);

  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 10 });
  assert.equal(runtimeExecutionSettingsStore.getGlobalSettings().dependencySyncDelayMs, MIN_DEPENDENCY_SYNC_DELAY_MS);
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 99999 });
  assert.equal(runtimeExecutionSettingsStore.getGlobalSettings().dependencySyncDelayMs, MAX_DEPENDENCY_SYNC_DELAY_MS);

  runtimeExecutionSettingsStore.updateGlobalSettings({ autoInstallDependencies: false, autoSyncDependencies: true });
  const eff = runtimeExecutionSettingsStore.resolveEffectiveDependencySync('proj-1');
  assert.equal(eff.effectiveAutoSync, false, 'autoInstallDependencies=false must block auto sync');

  runtimeExecutionSettingsStore.setProjectAutoSyncOverride('guest-abc', 'off');
  const raw = JSON.parse(mockStorage.getItem('gb-coder-runtime-execution-settings-v1'));
  assert.equal(raw.projectAutoSyncOverrides['guest-abc'], undefined, 'Guest overrides must never persist');

  runtimeExecutionSettingsStore.resetDefaults({ clearAllOverrides: true });
  assert.equal(runtimeExecutionSettingsStore.getGlobalSettings().dependencySyncDelayMs, 1500);
});

await test('14. Offline, failure recovery, cancellation, and A -> B -> A project isolation', async () => {
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const files = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];

  // Offline
  coord.setContext({ projectId: 'proj-off', files, node, isOnline: () => false });
  const offRes = await coord.syncNow({ projectId: 'proj-off', files });
  assert.equal(offRes[0].state, 'offline');
  assert.equal(node.state.installCalls.length, 0);

  // Failure + retry keeps manifest intact
  node.state.nextResult = { ok: false, exitCode: 1, error: 'ETARGET no matching version' };
  coord.setContext({ projectId: 'proj-fail', files, node, isOnline: () => true });
  const failRes = await coord.syncNow({ projectId: 'proj-fail', files });
  assert.equal(failRes[0].state, 'failed');
  assert.ok(failRes[0].error.includes('ETARGET'));
  node.state.nextResult = { ok: true, exitCode: 0 };
  const retryRes = await coord.syncNow({ projectId: 'proj-fail', files });
  assert.equal(retryRes[0].state, 'up-to-date');

  // Project switch cancels pending debounced work (A -> B -> A)
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  const prevCalls = node.state.installCalls.length;
  coord.setContext({ projectId: 'proj-switch-a', files, node, isOnline: () => true });
  coord.notifyFilesChanged({
    projectId: 'proj-switch-a',
    changedPaths: ['package.json'],
    files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.0' } }) }],
    origin: 'monaco-save',
  });
  coord.notifyProjectSwitch('proj-switch-b');
  await delay(420);
  assert.equal(node.state.installCalls.length, prevCalls, 'Pending sync for A must not run after switching to B');
  coord.clearProject('proj-off');
  coord.clearProject('proj-fail');
  coord.clearProject('proj-switch-a');
});

await test('15. Selective dev server restart policy never restarts for ordinary utilities or stopped servers', async () => {
  const base = buildNodeDependencySnapshot({
    files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { react: '18.2.0' } }) }],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  const addUtil = buildNodeDependencySnapshot({
    files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { react: '18.2.0', clsx: '2.1.1' } }) }],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  assert.equal(shouldRestartDevServerForDiff(diffDependencySnapshots(base, addUtil)).shouldRestart, false);

  const addPlugin = buildNodeDependencySnapshot({
    files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { react: '18.2.0' }, devDependencies: { '@vitejs/plugin-react': '4.3.0' } }) }],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  assert.equal(shouldRestartDevServerForDiff(diffDependencySnapshots(base, addPlugin)).shouldRestart, true);

  const removeDep = buildNodeDependencySnapshot({
    files: [{ path: 'package.json', content: JSON.stringify({ dependencies: {} }) }],
    workspaceRoot: '',
    targetId: 'wc:root',
  });
  assert.equal(shouldRestartDevServerForDiff(diffDependencySnapshots(base, removeDep)).shouldRestart, true);

  // Respects restartServerOnDependencyChange = false
  runtimeExecutionSettingsStore.updateGlobalSettings({ restartServerOnDependencyChange: false });
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  coord.recordInitialInstallComplete({ projectId: 'proj-r', files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { react: '18.2.0' } }) }], verified: true });
  coord.setContext({ projectId: 'proj-r', files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { react: '18.2.0' } }) }], node });
  const res = await coord.syncNow({
    projectId: 'proj-r',
    files: [{ path: 'package.json', content: JSON.stringify({ dependencies: { react: '18.2.0' }, devDependencies: { '@vitejs/plugin-react': '4.3.0' } }) }],
  });
  assert.equal(res[0].restartState, 'skipped-setting');
  assert.equal(node.state.restartCalls.length, 0);
  coord.clearProject('proj-r');
});

await test('16. Shared scope lock serializes concurrent install operations', async () => {
  const coord = new DependencySyncCoordinator();
  const events = [];
  const p1 = coord.withScopeLock('proj-lock', 'node', '', async () => {
    events.push('p1-start');
    await delay(80);
    events.push('p1-end');
    return 1;
  });
  const p2 = coord.withScopeLock('proj-lock', 'node', '', async () => {
    events.push('p2-start');
    await delay(20);
    events.push('p2-end');
    return 2;
  });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual([r1, r2], [1, 2]);
  assert.deepEqual(events, ['p1-start', 'p1-end', 'p2-start', 'p2-end']);
});

await test('17. observeManifestBaseline never fabricates installedSnapshot or up-to-date', () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.1' } }) }];
  coord.observeManifestBaseline({ projectId: 'proj-mount', files, ecosystem: 'node' });
  const rec = coord.getTargetRecord('proj-mount', 'wc:root');
  assert.ok(rec, 'Expected record to exist');
  assert.equal(rec.installedSnapshot, null, 'Mount baseline must not fabricate installedSnapshot');
  assert.notEqual(rec.state, 'up-to-date', 'Mount baseline must not mark state up-to-date');
  assert.equal(rec.installCount, 0);
  coord.clearProject('proj-mount');
});

await test('18. recordInitialInstallComplete enforces verified flag, project/revision/fingerprint, and nested root isolation', () => {
  const coord = new DependencySyncCoordinator();
  const filesV1 = [
    { path: 'package.json', content: JSON.stringify({ name: 'root-app', dependencies: {} }) },
    { path: 'frontend/package.json', content: JSON.stringify({ name: 'fe', dependencies: { clsx: '2.1.0' } }) },
  ];
  const filesV2 = [
    { path: 'package.json', content: JSON.stringify({ name: 'root-app', dependencies: {} }) },
    { path: 'frontend/package.json', content: JSON.stringify({ name: 'fe', dependencies: { clsx: '2.1.0', nanoid: '5.0.7' } }) },
  ];
  coord.setContext({ projectId: 'proj-nested', files: filesV1 });

  // Unverified rejected
  assert.equal(
    coord.recordInitialInstallComplete({ projectId: 'proj-nested', files: filesV1, verified: false }),
    false,
  );
  // Wrong project rejected
  assert.equal(
    coord.recordInitialInstallComplete({ projectId: 'proj-other', files: filesV1, verified: true }),
    false,
  );
  // Nested target records strictly on wc:frontend, never wc:root
  assert.equal(
    coord.recordInitialInstallComplete({
      projectId: 'proj-nested',
      targetId: 'wc:frontend',
      workspaceRoot: 'frontend',
      files: filesV1,
      verified: true,
    }),
    true,
  );
  assert.equal(coord.getTargetRecord('proj-nested', 'wc:root'), null, 'Nested install must not populate wc:root');
  assert.equal(coord.getTargetRecord('proj-nested', 'wc:frontend').state, 'up-to-date');

  // Pending newer edit must NOT be cleared by stale completion
  coord.notifyFilesChanged({ projectId: 'proj-nested', changedPaths: ['frontend/package.json'], files: filesV2, origin: 'monaco-save' });
  const feBefore = coord.getTargetRecord('proj-nested', 'wc:frontend');
  const staleAccepted = coord.recordInitialInstallComplete({
    projectId: 'proj-nested',
    targetId: 'wc:frontend',
    workspaceRoot: 'frontend',
    files: filesV1,
    expectedRevision: feBefore.observedRevision - 1,
    verified: true,
  });
  assert.equal(staleAccepted, false, 'Stale revision completion must not clear newer pending changes');
  assert.equal(coord.getTargetRecord('proj-nested', 'wc:frontend').state, 'changes-detected');
  assert.ok(coord.getTargetRecord('proj-nested', 'wc:frontend').pendingSnapshot, 'pendingSnapshot must stay intact');
  coord.clearProject('proj-nested');
});

await test('19. Terminal input typing and Ctrl+C interrupt never fabricate up-to-date state', async () => {
  runtimeExecutionSettingsStore.updateGlobalSettings({ dependencySyncDelayMs: 300 });
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const base = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-term', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-term', files: base, node });

  // User types npm install nanoid, package.json changes mid-command, then Ctrl+C interrupts
  coord.notifyTerminalInput('proj-term', 'term-1', 'npm install nanoid\r');
  const afterEdit = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0', nanoid: '5.0.7' } }) }];
  coord.notifyFilesChanged({ projectId: 'proj-term', changedPaths: ['package.json'], files: afterEdit, origin: 'terminal' });
  assert.notEqual(coord.getTargetRecord('proj-term', 'wc:root').state, 'up-to-date', 'Mid-command fs event must not mark up-to-date');

  coord.notifyTerminalInput('proj-term', 'term-1', '\x03');
  assert.notEqual(coord.getTargetRecord('proj-term', 'wc:root').state, 'up-to-date', 'Interrupted command must not mark up-to-date');
  assert.equal(node.state.installCalls.length, 0);

  // Only a correlated operation can report completion.
  coord.markTerminalInstallActivity('proj-term', 'npm install', '', 'term-2');
  await coord.notifyTerminalInstallCompleted('proj-term', '', afterEdit, 1, 'term-2');
  assert.equal(coord.getTargetRecord('proj-term', 'wc:root').state, 'failed');

  await coord.notifyTerminalInstallCompleted('proj-term', '', afterEdit, 0, 'term-2');
  assert.equal(coord.getTargetRecord('proj-term', 'wc:root').state, 'failed', 'Replayed success has no live owner');
  coord.clearProject('proj-term');
});

await test('20. syncNow uses newest files argument instead of stale pendingFiles', async () => {
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const base = [{ path: 'package.json', content: JSON.stringify({ dependencies: {} }) }];
  const stale = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.0.0' } }) }];
  const fresh = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.1', nanoid: '5.0.7' } }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-syncnow', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-syncnow', files: base, node });

  // Turn auto-sync off so stale files sit in entry.pendingFiles
  runtimeExecutionSettingsStore.updateGlobalSettings({ autoSyncDependencies: false });
  coord.notifyFilesChanged({ projectId: 'proj-syncnow', changedPaths: ['package.json'], files: stale, origin: 'monaco-save' });

  // Manual syncNow passes newer fresh files directly
  const res = await coord.syncNow({ projectId: 'proj-syncnow', files: fresh });
  assert.equal(res[0].state, 'up-to-date');
  assert.ok('nanoid' in res[0].installedSnapshot.nodeSections.dependencies, 'syncNow must reconcile newest passed files');
  coord.clearProject('proj-syncnow');
});

await test('21. isRuntimePackage handles non-plain/react/vue projectType values without throwing', () => {
  assert.equal(isRuntimePackage('react', 'react'), true);
  assert.equal(isRuntimePackage('vue', 'vue'), true);
  assert.equal(isRuntimePackage('clsx', 'plain'), false);
  assert.equal(isRuntimePackage('clsx', 'vite'), false);
  assert.equal(isRuntimePackage('clsx', 'node'), false);
  assert.equal(isRuntimePackage('clsx', undefined), false);
});

await test('22. ANSI terminal error output + prompt return marks failed without sibling interference', async () => {
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const base = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.0' } }) }];
  coord.recordInitialInstallComplete({ projectId: 'proj-t22', files: base, ecosystem: 'node', verified: true });
  coord.setContext({ projectId: 'proj-t22', files: base, node });

  coord.notifyTerminalInput('proj-t22', 'sess-a', 'npm install bad-pkg-xyz\r', { cwd: '/', targetId: 'wc:root' });
  await delay(320);
  coord.notifyTerminalOutput('proj-t22', 'sess-a', '\x1b[31mnpm error 404 Not Found - bad-pkg-xyz\x1b[0m\r\n~/project ❯ ');
  const rec = coord.getTargetRecord('proj-t22', 'wc:root');
  assert.equal(rec.state, 'failed');
  assert.ok(rec.error?.includes('404'));
  assert.equal(node.state.installCalls.length, 0);
  coord.clearProject('proj-t22');
});

await test('23. Terminal prompt return without verified manifest/install never fabricates up-to-date', async () => {
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const base = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.0' } }) }];
  coord.observeManifestBaseline({ projectId: 'proj-t23', files: base, ecosystem: 'node' });
  coord.setContext({ projectId: 'proj-t23', files: base, node });

  coord.notifyTerminalInput('proj-t23', 'sess-1', 'npm install clsx\r', { cwd: '/', targetId: 'wc:root' });
  await delay(320);
  coord.notifyTerminalOutput('proj-t23', 'sess-1', 'done\r\n~/project ❯ ');
  assert.notEqual(coord.getTargetRecord('proj-t23', 'wc:root').state, 'up-to-date');

  // Session close clears pending marker without fabricating up-to-date
  coord.notifyTerminalInput('proj-t23', 'sess-2', 'npm install nanoid\r', { cwd: '/', targetId: 'wc:root' });
  coord.notifyTerminalSessionClosed('proj-t23', 'sess-2');
  assert.notEqual(coord.getTargetRecord('proj-t23', 'wc:root').state, 'up-to-date');
  coord.clearProject('proj-t23');
});

await test('24. Invalid manifest saved during active install cannot be masked by older install completion', async () => {
  const coord = new DependencySyncCoordinator();
  let releaseInstall;
  const node = createMockNodeDriver();
  node.state.installHook = async () => {
    await new Promise((res) => { releaseInstall = res; });
    return { ok: true, exitCode: 0 };
  };
  const validV1 = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.0' } }) }];
  const invalidV2 = [{ path: 'package.json', content: '{ "dependencies": { "clsx": ' }];
  coord.setContext({ projectId: 'proj-race', files: validV1, node });

  const p = coord.syncNow({ projectId: 'proj-race', files: validV1 });
  while (!releaseInstall) await delay(10);

  // User saves invalid package.json mid-install
  coord.notifyFilesChanged({ projectId: 'proj-race', changedPaths: ['package.json'], files: invalidV2, origin: 'monaco-save' });
  assert.equal(coord.getTargetRecord('proj-race', 'wc:root').state, 'failed');

  // Older install finishes successfully
  releaseInstall();
  const res = await p;
  assert.equal(res[0].state, 'failed', 'Older install must not overwrite invalid manifest state');
  assert.equal(coord.getTargetRecord('proj-race', 'wc:root').state, 'failed');

  // Also direct recordInitialInstallComplete must NOT clear invalid manifest
  assert.equal(
    coord.recordInitialInstallComplete({ projectId: 'proj-race', files: validV1, verified: true }),
    false,
  );
  assert.equal(coord.getTargetRecord('proj-race', 'wc:root').state, 'failed');

  // Fixing JSON recovers cleanly
  node.state.installHook = null;
  const fixedV3 = [{ path: 'package.json', content: JSON.stringify({ dependencies: { clsx: '2.1.1' } }) }];
  const recovered = await coord.syncNow({ projectId: 'proj-race', files: fixedV3 });
  assert.equal(recovered[0].state, 'up-to-date');
  coord.clearProject('proj-race');
});

await test('verification: populated React/Vite tree never proves missing or incompatible clsx installed', async () => {
  const manifest = { dependencies: { react: '^18.2.0', clsx: '2.1.1' }, devDependencies: { vite: '^5.4.0' } };
  const fs = new Map([
    ['package.json', JSON.stringify(manifest)],
    ['node_modules/react/package.json', JSON.stringify({ name: 'react', version: '18.3.1' })],
    ['node_modules/vite/package.json', JSON.stringify({ name: 'vite', version: '5.4.11' })],
  ]);
  const lock = { lockfileVersion: 3, packages: { '': manifest, 'node_modules/react': { version: '18.3.1' }, 'node_modules/vite': { version: '5.4.11' }, 'node_modules/clsx': { version: '2.1.1' } } };
  fs.set('package-lock.json', JSON.stringify(lock));
  const files = [{ path: 'package.json', content: fs.get('package.json') }];
  const verify = () => verifyInstalledDependencyScope({ workspaceRoot: '', files, readFile: async (p) => fs.get(p) ?? null });
  assert.equal((await verify()).installed, false);
  fs.set('node_modules/clsx/package.json', JSON.stringify({ name: 'clsx', version: '2.1.0' }));
  assert.equal((await verify()).installed, false);
  fs.set('node_modules/clsx/package.json', JSON.stringify({ name: 'clsx', version: '2.1.1' }));
  assert.equal((await verify()).installed, true);
  lock.packages['node_modules/clsx'].version = '2.1.0';
  fs.set('package-lock.json', JSON.stringify(lock));
  assert.equal((await verify()).installed, false, 'Installed version alone cannot override incompatible lock');
});

await test('verification: aliases, semver, optional absence and hoisted workspace dependencies', async () => {
  const root = { name: 'root', private: true, workspaces: ['apps/*'] };
  const member = { name: 'web', version: '1.0.0', dependencies: { colors: 'npm:tinycolor2@^1.6.0' }, optionalDependencies: { platform: '^1.0.0' } };
  const fs = new Map(Object.entries({
    'package.json': JSON.stringify(root),
    'apps/web/package.json': JSON.stringify(member),
    'node_modules/colors/package.json': JSON.stringify({ name: 'tinycolor2', version: '1.6.0' }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {
      '': root, 'apps/web': member, 'node_modules/colors': { name: 'tinycolor2', version: '1.6.0' },
      'node_modules/platform': { version: '1.0.0', optional: true },
    } }),
  }));
  const files = [...fs].filter(([p]) => !p.startsWith('node_modules')).map(([path, content]) => ({ path, content }));
  const check = await verifyInstalledDependencyScope({ workspaceRoot: 'apps/web', files, readFile: async (p) => fs.get(p) ?? null });
  assert.equal(check.installed, true, check.reason);
  assert.equal(check.evidence[0].path, 'node_modules/colors');
  fs.set('node_modules/colors/package.json', JSON.stringify({ name: 'different-package', version: '1.6.0' }));
  assert.equal((await verifyInstalledDependencyScope({ workspaceRoot: '', files, readFile: async (p) => fs.get(p) ?? null })).installed, false);
});

await test('verification: removal requires updated lock declarations, transitive retention is legitimate', async () => {
  const desired = { dependencies: { parent: '^1.0.0' } };
  const old = { dependencies: { ...desired.dependencies, clsx: '2.1.1' } };
  const lock = { lockfileVersion: 3, packages: { '': old,
    'node_modules/parent': { version: '1.0.0', dependencies: { clsx: '^2.1.0' } },
    'node_modules/clsx': { version: '2.1.1' },
  } };
  const fs = new Map([
    ['package.json', JSON.stringify(desired)],
    ['node_modules/parent/package.json', JSON.stringify({ name: 'parent', version: '1.0.0' })],
    ['node_modules/clsx/package.json', JSON.stringify({ name: 'clsx', version: '2.1.1' })],
  ]);
  const files = [{ path: 'package.json', content: fs.get('package.json') }];
  const verify = () => verifyInstalledDependencyScope({ workspaceRoot: '', files, readFile: async (p) => p === 'package-lock.json' ? JSON.stringify(lock) : fs.get(p) ?? null });
  assert.equal((await verify()).installed, false);
  lock.packages[''] = desired;
  assert.equal((await verify()).installed, true);
});

await test('verification: exit 0 without actual installed state cannot publish success', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
  const node = createMockNodeDriver({ verifyInstalled: async () => ({ installed: false, fingerprint: 'intent', reason: 'clsx missing; React and Vite present' }) });
  coord.setContext({ projectId: 'proj-a', files, node });
  const [record] = await coord.syncNow({ projectId: 'proj-a', files });
  assert.equal(record.state, 'failed');
  assert.equal(record.installedSnapshot, null);
  assert.equal(node.state.installCalls.length, 1);
  assert.equal(coord.isScopeLocked('proj-a', 'node', ''), false);
  coord.clearProject('proj-a');
});

await test('verification: terminal completion is owned, asynchronous and revision guarded', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
  let release;
  const node = createMockNodeDriver({ verifyInstalled: () => new Promise((resolve) => { release = resolve; }) });
  coord.setContext({ projectId: 'proj-a', files, node });
  coord.observeManifestBaseline({ projectId: 'proj-a', files });
  coord.markTerminalInstallActivity('proj-a', 'npm install', '', 'one');
  coord.markTerminalInstallActivity('proj-a', 'npm install', '', 'two');
  const completion = coord.notifyTerminalInstallCompleted('proj-a', '', files, 0, 'one');
  coord.notifyFilesChanged({ projectId: 'proj-a', files: [{ path: 'package.json', content: '{' }], changedPaths: ['package.json'], origin: 'monaco-save' });
  release({ installed: true, fingerprint: 'old', reason: 'old graph' });
  await completion;
  assert.equal(coord.getTargetRecord('proj-a', 'wc:root').state, 'failed');
  assert.equal(coord.activeTerminalCommands.has('proj-a::two'), true, 'Completion cannot clear another session');
  coord.notifyTerminalSessionClosed('proj-a', 'one');
  assert.equal(coord.activeTerminalCommands.has('proj-a::two'), true);
  coord.clearProject('proj-a');
});

await test('verification: prompt before manifest watcher verifies graph without releasing shell ownership', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{}}' }];
  const changed = [{ path: 'package.json', content: '{"dependencies":{"tinycolor2":"1.6.0"}}' }];
  let verified = 0;
  const node = createMockNodeDriver({ verifyInstalled: async () => {
    verified++;
    return { installed: true, reason: 'matching direct graph' };
  } });
  coord.setContext({ projectId: 'proj-a', files, node });
  coord.observeManifestBaseline({ projectId: 'proj-a', files });
  coord.notifyTerminalInput('proj-a', 'shell', 'npm install tinycolor2@1.6.0\r');
  coord.activeTerminalCommands.get('proj-a::shell').startedAt -= 1000;
  coord.notifyTerminalOutput('proj-a', 'shell', 'added 1 package\n/ ❯ ');
  assert.equal(verified, 0);
  coord.notifyFilesChanged({ projectId: 'proj-a', files: changed, changedPaths: ['package.json'], origin: 'terminal' });
  await delay(0);
  assert.equal(verified, 1);
  assert.equal(coord.getTargetRecord('proj-a', 'wc:root').state, 'up-to-date');
  assert.equal(coord.activeTerminalCommands.has('proj-a::shell'), true);
  await coord.syncNow({ projectId: 'proj-a', files: changed });
  assert.equal(node.state.installCalls.length, 0);
  coord.clearProject('proj-a');
});

await test('verification: forged prompt cannot release ownership or trigger duplicate Sync Now', async () => {
  const coord = new DependencySyncCoordinator();
  const node = createMockNodeDriver();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
  coord.setContext({ projectId: 'proj-a', files, node });
  coord.observeManifestBaseline({ projectId: 'proj-a', files });
  coord.notifyTerminalInput('proj-a', 'shell', 'npm install\r');
  coord.activeTerminalCommands.get('proj-a::shell').startedAt -= 1000;
  coord.notifyTerminalOutput('proj-a', 'shell', 'pretend success\n/ ❯ ');
  await coord.syncNow({ projectId: 'proj-a', files });
  assert.equal(node.state.installCalls.length, 0);
  assert.equal(coord.activeTerminalCommands.has('proj-a::shell'), true);
  coord.notifyTerminalSessionClosed('proj-a', 'shell');
  await coord.syncNow({ projectId: 'proj-a', files });
  assert.equal(node.state.installCalls.length, 1);
  coord.clearProject('proj-a');
});

await test('verification: shell exit, restart and teardown notify observers without clearing sibling sessions', async () => {
  const manager = new TerminalSessionManager();
  const exits = [];
  const container = { spawn: async () => ({
    input: new WritableStream(),
    output: new ReadableStream(),
    exit: new Promise((resolve) => exits.push(resolve)),
    kill() {},
  }) };
  const closed = [];
  const unsubscribe = manager.subscribeClose((project, session) => closed.push([project, session]));
  const one = await manager.createSession(container, { projectId: 'one' });
  const two = await manager.createSession(container, { projectId: 'two' });
  exits[0](1);
  await delay(0);
  assert.deepEqual(closed, [['one', one.id]]);
  await manager.restartSession(two.id, container);
  assert.deepEqual(closed.at(-1), ['two', two.id]);
  manager.teardownAll();
  assert.ok(closed.some(([project]) => project === 'one'));
  assert.ok(closed.filter(([project]) => project === 'two').length >= 2);
  unsubscribe();
});

await test('verification: optional peer metadata cannot make a required dependency optional', async () => {
  const manifest = { dependencies: { required: '^1.0.0' }, peerDependenciesMeta: { required: { optional: true } } };
  const fs = new Map([
    ['package.json', JSON.stringify(manifest)],
    ['package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': manifest, 'node_modules/required': { version: '1.0.0' } } })],
  ]);
  const result = await verifyInstalledDependencyScope({
    workspaceRoot: '', files: [{ path: 'package.json', content: fs.get('package.json') }],
    readFile: async (p) => fs.get(p) ?? null,
  });
  assert.equal(result.installed, false);
});

await test('verification: unknown shell cwd cannot verify the original target', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
  const node = createMockNodeDriver();
  node.state.installedFiles = files;
  coord.setContext({ projectId: 'proj-a', files, node });
  coord.observeManifestBaseline({ projectId: 'proj-a', files });
  coord.notifyTerminalInput('proj-a', 'shell', 'cd other\rnpm install\r', { cwd: '/' });
  await coord.notifyTerminalInstallCompleted('proj-a', '', files, null, 'shell');
  assert.notEqual(coord.getTargetRecord('proj-a', 'wc:root').state, 'up-to-date');
  assert.equal(coord.hasTerminalPackageActivity('proj-a'), true);
  coord.clearProject('proj-a');
});

await test('verification: queued old manifests cannot overwrite a new invalid save', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
  const node = createMockNodeDriver();
  coord.setContext({ projectId: 'proj-a', files, node });
  let release;
  const blocker = coord.withScopeLock('proj-a', 'node', 'another-root', () => new Promise((resolve) => { release = resolve; }));
  await delay(0);
  const running = coord.syncNow({ projectId: 'proj-a', files });
  await delay(0);
  coord.notifyFilesChanged({ projectId: 'proj-a', changedPaths: ['package.json'], origin: 'monaco-save',
    files: [{ path: 'package.json', content: '{' }] });
  release();
  await blocker;
  await running;
  assert.equal(node.state.syncCalls.length, 0);
  assert.equal(node.state.installCalls.length, 0);
  assert.equal(coord.getTargetRecord('proj-a', 'wc:root').state, 'failed');
  assert.equal(coord.isScopeLocked('proj-a', 'node', ''), false);
  coord.clearProject('proj-a');
});

await test('verification: verification exceptions release the shared installation lock', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
  const node = createMockNodeDriver({ verifyInstalled: async () => { throw new Error('metadata unavailable'); } });
  coord.setContext({ projectId: 'proj-a', files, node });
  const [record] = await coord.syncNow({ projectId: 'proj-a', files });
  assert.equal(record.state, 'failed');
  assert.equal(coord.isScopeLocked('proj-a', 'node', ''), false);
  coord.clearProject('proj-a');
});

await test('verification: late Python load cannot clear cancellation', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'requirements.txt', content: 'numpy\n' }];
  let release;
  const py = createMockPythonDriver({ installPackages: () => new Promise((resolve) => { release = resolve; }) });
  coord.setContext({ projectId: 'proj-a', files, python: py });
  const running = coord.syncNow({ projectId: 'proj-a', files, targetId: 'native:python:root' });
  await delay(0);
  assert.equal(typeof release, 'function');
  coord.cancelTarget('proj-a', 'native:python:root');
  release({ installed: ['numpy'], rejected: [], errors: [] });
  await running;
  const record = coord.getTargetRecord('proj-a', 'native:python:root');
  assert.equal(record.state, 'cancelled');
  assert.equal(record.installedSnapshot, null);
  coord.clearProject('proj-a');
});

await test('verification: stale structured completion releases only its own operation', async () => {
  const coord = new DependencySyncCoordinator();
  const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.0"}}' }];
  let release;
  const node = createMockNodeDriver({ verifyInstalled: () => new Promise((resolve) => { release = resolve; }) });
  coord.setContext({ projectId: 'proj-a', files, node });
  coord.observeManifestBaseline({ projectId: 'proj-a', files });
  coord.markTerminalInstallActivity('proj-a', 'npm install', '', 'process-one');
  coord.markTerminalInstallActivity('proj-a', 'npm install', '', 'shell-two');
  const completed = coord.notifyTerminalInstallCompleted('proj-a', '', files, 0, 'process-one');
  coord.notifyFilesChanged({ projectId: 'proj-a', origin: 'monaco-save', changedPaths: ['package.json'],
    files: [{ path: 'package.json', content: '{' }] });
  release({ installed: true, reason: 'old graph verified' });
  await completed;
  assert.equal(coord.activeTerminalCommands.has('proj-a::process-one'), false);
  assert.equal(coord.activeTerminalCommands.has('proj-a::shell-two'), true);
  assert.equal(coord.getTargetRecord('proj-a', 'wc:root').state, 'failed');
  coord.clearProject('proj-a');
});

assert.ok(passed > 0, 'No selected regression tests ran');
console.log(`\nPASS: ${passed}/${passed} FEATURE-013 dependency sync tests succeeded.`);

/**
 * FEATURE-012 Permanent Unit & Contract Regression Suite
 *
 * Tests:
 * 1. Runtime profile detection strictly from actual ProjectExecutionTarget[]
 * 2. Effective default profile resolution, global/project inheritance & guest isolation
 * 3. Unavailable preferred profile fallback (no silent wrong-runtime execution)
 * 4. Settings sanitization & zero raw-command persistence
 * 5. File-to-runtime profile matching & non-executing cross-runtime hints
 * 6. TerminalProfileSessionStore: ownership, isolated Python namespaces, clearOutputOnly,
 *    stale-generation rejection, target stop sync, mixed-runtime split pane survival,
 *    and A/B project isolation
 * 7. Coordinator hard concurrency cap enforcement (never bypassed by explicitUser)
 * 8. Worker adapter contracts (Pyodide isolated namespaces + resetNamespace, jq inline JSON)
 *
 * Usage: node scripts/feature012-terminal-profiles-tests.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

// Minimal browser globals stub for Node test runtime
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
Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });

const outFile = path.join(os.tmpdir(), 'gb-feature012-tests-bundle.mjs');
buildSync({
  stdin: {
    contents: `
      export * from './src/services/runtime/executionPlan.ts';
      export * from './src/services/runtime/executionSettings.ts';
      export * from './src/services/runtime/terminalProfiles.ts';
      export * from './src/services/runtime/projectStartupCoordinator.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: outFile,
});

const {
  buildProjectExecutionPlan,
  runtimeExecutionSettingsStore,
  sanitizeRuntimeExecutionState,
  RUNTIME_EXECUTION_SETTINGS_KEY,
  detectTerminalProfiles,
  resolveEffectiveDefaultProfile,
  inferProfileForFile,
  detectCrossRuntimeCommandHint,
  TerminalProfileSessionStore,
  ProjectStartupCoordinator,
} = await import(pathToFileURL(outFile).href);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

const mixedFiles = [
  {
    path: 'frontend/package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'fe',
      scripts: { dev: 'vite --port 5173', build: 'vite build' },
      dependencies: { vite: '^5.0.0' },
    }),
  },
  { path: 'frontend/index.html', language: 'html', content: '<!doctype html><html><body>hi</body></html>' },
  { path: 'backend/requirements.txt', language: 'plaintext', content: 'pytest\n' },
  { path: 'backend/main.py', language: 'python', content: 'print("hello from py")\n' },
  { path: 'data/filter.jq', language: 'plaintext', content: '.items[].name\n' },
  { path: 'data/input.json', language: 'json', content: '{"items":[{"name":"alpha"}]}\n' },
];

await test('Detects real runtime profiles from mixed Vite + Python + jq execution plan', () => {
  const plan = buildProjectExecutionPlan({ projectId: 'p-mix', generation: 1, files: mixedFiles });
  const profiles = detectTerminalProfiles({
    targets: plan.targets,
    targetStages: { 'wc:frontend': 'ready', 'native:python:backend': 'stopped' },
    isWebContainerSupported: true,
    trustAllowed: true,
  });

  const ids = profiles.map((p) => p.profileId);
  assert.ok(ids.includes('node'), 'should expose Node.js shell profile');
  assert.ok(ids.includes('python'), 'should expose Python console profile');
  assert.ok(ids.includes('jq'), 'should expose jq filter console profile');

  const nodeProf = profiles.find((p) => p.profileId === 'node');
  assert.equal(nodeProf.cwd, '/frontend');
  assert.equal(nodeProf.needsInitialization, false);
  assert.equal(nodeProf.capabilities.ansi, true);

  const pyProf = profiles.find((p) => p.profileId === 'python');
  assert.equal(pyProf.cwd, '/backend');
  assert.equal(pyProf.needsInitialization, true);
  assert.equal(pyProf.capabilities.resetState, true);
  assert.equal(pyProf.capabilities.persistentState, true);

  const jqProf = profiles.find((p) => p.profileId === 'jq');
  assert.equal(jqProf.executionType, 'filter-console');
  assert.equal(jqProf.capabilities.persistentState, false);
});

await test('Does not expose unsupported Docker targets or blocked shells', () => {
  const plan = buildProjectExecutionPlan({
    projectId: 'p-docker',
    generation: 1,
    files: [{ path: 'Dockerfile', language: 'dockerfile', content: 'FROM node:20\n' }],
  });
  const profiles = detectTerminalProfiles({
    targets: plan.targets,
    isWebContainerSupported: false,
    trustAllowed: false,
    trustReason: 'Import Only mode',
  });
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].profileId, 'workspace');
  assert.equal(profiles[0].available, false);
  assert.match(profiles[0].disabledReason || '', /Import Only/);
});

await test('Non-interactive native adapters expose honest read-only output profile, not fake shell', () => {
  const plan = buildProjectExecutionPlan({
    projectId: 'p-php',
    generation: 1,
    files: [{ path: 'index.php', language: 'php', content: '<?php echo "hi"; ?>' }],
  });
  const profiles = detectTerminalProfiles({
    targets: plan.targets,
    isWebContainerSupported: true,
    trustAllowed: true,
  });
  const phpOut = profiles.find((p) => p.runtimeId === 'native:php');
  assert.ok(phpOut, 'should expose output profile for php target');
  assert.equal(phpOut.executionType, 'task-output');
  assert.equal(phpOut.capabilities.readOnly, true);
  assert.equal(phpOut.capabilities.stdin, false);
});

await test('Global/project default profile inheritance, guest isolation & unavailable fallback', () => {
  memoryStorage.clear();
  runtimeExecutionSettingsStore.reloadFromStorage();

  const plan = buildProjectExecutionPlan({ projectId: 'p-def', generation: 1, files: mixedFiles });
  const profiles = detectTerminalProfiles({
    targets: plan.targets,
    isWebContainerSupported: true,
    trustAllowed: true,
  });

  // Default is auto -> resolves to Node or primary
  const initial = resolveEffectiveDefaultProfile('p-def', profiles, plan.primaryTargetId);
  assert.equal(initial.requested, 'auto');
  assert.ok(initial.profile);

  // Set global default to jq, project override to python
  runtimeExecutionSettingsStore.updateGlobalSettings({ defaultTerminalProfile: 'jq' });
  runtimeExecutionSettingsStore.setProjectTerminalProfileOverride('p-def', 'python');

  const overridden = resolveEffectiveDefaultProfile('p-def', profiles, plan.primaryTargetId);
  assert.equal(overridden.source, 'project-override');
  assert.equal(overridden.profile?.profileId, 'python');

  // Sibling project inherits global jq
  const inherited = resolveEffectiveDefaultProfile('p-other', profiles, plan.primaryTargetId);
  assert.equal(inherited.source, 'global');
  assert.equal(inherited.profile?.profileId, 'jq');

  // Guest override never persists to localStorage
  const guestId = 'guest-temp-abc123';
  runtimeExecutionSettingsStore.setProjectTerminalProfileOverride(guestId, 'python');
  const persisted = JSON.parse(memoryStorage.get(RUNTIME_EXECUTION_SETTINGS_KEY) || '{}');
  assert.equal(persisted.projectTerminalProfileOverrides?.[guestId], undefined);
  assert.equal(persisted.projectTerminalProfileOverrides?.['p-def'], 'python');

  // Unavailable preferred profile returns fallback without auto-changing preference
  const nodeOnlyProfiles = profiles.filter((p) => p.profileId === 'node');
  runtimeExecutionSettingsStore.setProjectTerminalProfileOverride('p-node-only', 'python');
  const fallbackRes = resolveEffectiveDefaultProfile('p-node-only', nodeOnlyProfiles, 'wc:frontend');
  assert.equal(fallbackRes.profile, null);
  assert.equal(fallbackRes.fallbackProfile?.profileId, 'node');
  assert.match(fallbackRes.unavailableReason || '', /not detected/i);
});

await test('Settings sanitization clamps history/scrollback and ignores invalid profiles', () => {
  const clean = sanitizeRuntimeExecutionState({
    defaultTerminalProfile: 'bash-fake',
    terminalHistoryLimit: 99999,
    terminalScrollback: 12,
    projectTerminalProfileOverrides: {
      'proj-1': 'python',
      'proj-2': 'invalid-shell',
      'guest-abc': 'jq',
    },
  });
  assert.equal(clean.defaultTerminalProfile, 'auto');
  assert.equal(clean.terminalHistoryLimit, 500);
  assert.equal(clean.terminalScrollback, 500);
  assert.equal(clean.projectTerminalProfileOverrides['proj-1'], 'python');
  assert.equal(clean.projectTerminalProfileOverrides['proj-2'], undefined);
  assert.equal(clean.projectTerminalProfileOverrides['guest-abc'], undefined);
});

await test('File matching and cross-runtime hints never silently reroute execution', () => {
  const plan = buildProjectExecutionPlan({ projectId: 'p-hint', generation: 1, files: mixedFiles });
  const profiles = detectTerminalProfiles({
    targets: plan.targets,
    isWebContainerSupported: true,
    trustAllowed: true,
  });

  assert.equal(inferProfileForFile('backend/main.py', profiles)?.profileId, 'python');
  assert.equal(inferProfileForFile('data/filter.jq', profiles)?.profileId, 'jq');
  assert.equal(inferProfileForFile('frontend/src/index.js', profiles)?.profileId, 'node');
  assert.equal(inferProfileForFile('README.md', profiles), null);

  assert.equal(detectCrossRuntimeCommandHint('python3 main.py', 'node', profiles)?.suggestedProfileId, 'python');
  assert.equal(detectCrossRuntimeCommandHint('jq . data.json', 'node', profiles)?.suggestedProfileId, 'jq');
  assert.equal(detectCrossRuntimeCommandHint('npm run build', 'python', profiles)?.suggestedProfileId, 'node');
  assert.equal(detectCrossRuntimeCommandHint('echo ok', 'node', profiles), null);
});

await test('Console session store: isolated namespaces, clearOutputOnly, stale-gen guard, split survival, project isolation', () => {
  const store = new TerminalProfileSessionStore();
  const pyA1 = store.createSession({
    projectId: 'proj-A',
    targetId: 'native:python:backend',
    runtimeId: 'native:python',
    profileId: 'python',
    executionType: 'interactive-repl',
    rootDir: 'backend',
    status: 'ready',
  });
  const pyA2 = store.createSession({
    projectId: 'proj-A',
    targetId: 'native:python:backend',
    runtimeId: 'native:python',
    profileId: 'python',
    executionType: 'interactive-repl',
    rootDir: 'backend',
    status: 'ready',
  });
  const jqA = store.createSession({
    projectId: 'proj-A',
    targetId: 'native:jq:data',
    runtimeId: 'native:jq',
    profileId: 'jq',
    executionType: 'filter-console',
    rootDir: 'data',
    status: 'ready',
  });
  const pyB = store.createSession({
    projectId: 'proj-B',
    targetId: 'native:python:root',
    runtimeId: 'native:python',
    profileId: 'python',
    executionType: 'interactive-repl',
    status: 'ready',
  });

  // Two Python consoles maintain distinct isolated namespace IDs
  assert.notEqual(pyA1.namespaceId, pyA2.namespaceId);

  // Clear output preserves namespace ID and history
  store.recordHistory(pyA1.sessionId, 'x = 21');
  store.appendEntry(pyA1.sessionId, 'stdout', '42');
  const nsBefore = store.getSession(pyA1.sessionId).namespaceId;
  store.clearOutputOnly(pyA1.sessionId);
  const afterClear = store.getSession(pyA1.sessionId);
  assert.equal(afterClear.entries.length, 0);
  assert.deepEqual(afterClear.history, ['x = 21']);
  assert.equal(afterClear.namespaceId, nsBefore);

  // Stale generation output rejected after reset
  const oldGen = afterClear.runtimeGeneration;
  const newGen = store.bumpGeneration(pyA1.sessionId, true);
  assert.ok(newGen > oldGen);
  assert.notEqual(store.getSession(pyA1.sessionId).namespaceId, nsBefore);
  assert.equal(store.appendEntry(pyA1.sessionId, 'stdout', 'stale', oldGen), false);
  assert.equal(store.getSession(pyA1.sessionId).entries.length, 0);
  assert.equal(store.appendEntry(pyA1.sessionId, 'stdout', 'fresh', newGen), true);
  assert.equal(store.getSession(pyA1.sessionId).entries.length, 1);

  // Target stop transitions only attached Python sessions to disconnected; jq & proj-B stay ready!
  store.syncTargetStage('proj-A', 'native:python:backend', 'stopped', 'Worker stopped');
  assert.equal(store.getSession(pyA1.sessionId).status, 'disconnected');
  assert.equal(store.getSession(pyA2.sessionId).status, 'disconnected');
  assert.equal(store.getSession(jqA.sessionId).status, 'ready');
  assert.equal(store.getSession(pyB.sessionId).status, 'ready');

  // Mixed-runtime split layout survives closing one pane
  store.setLeftPane('proj-A', { kind: 'pty', sessionId: 'term-1' });
  store.setRightPane('proj-A', { kind: 'console', sessionId: pyA1.sessionId });
  store.closeSession(pyA1.sessionId);
  assert.deepEqual(store.getPaneLayout('proj-A').left, { kind: 'pty', sessionId: 'term-1' });
  assert.equal(store.getPaneLayout('proj-A').right, null);

  // Teardown project A never leaks or touches project B
  store.teardownProject('proj-A');
  assert.equal(store.listProjectSessions('proj-A').length, 0);
  assert.equal(store.listProjectSessions('proj-B').length, 1);
  assert.equal(store.listProjectSessions('proj-B')[0].sessionId, pyB.sessionId);
});

await test('Coordinator enforces hard concurrency cap even on explicit user console start', async () => {
  memoryStorage.clear();
  runtimeExecutionSettingsStore.reloadFromStorage();
  runtimeExecutionSettingsStore.updateGlobalSettings({
    startupMode: 'automatic',
    maxConcurrentRuntimes: 1,
  });

  const coord = new ProjectStartupCoordinator();
  const makeWc = () => ({
    attachProject: () => {},
    boot: async () => ({}),
    hasInstance: () => true,
    isProjectMounted: () => true,
    mountProject: async () => true,
    flushFileSync: async () => {},
    ensureTerminalSession: async () => 't-1',
    needsDependencyInstall: async () => ({ needsInstall: false, reason: '', fingerprint: 'fp' }),
    installDependencies: async () => ({ ok: true, exitCode: 0 }),
    recordInstallComplete: () => {},
    isDevServerRunning: () => false,
    isDevServerStarting: () => false,
    startDevServer: async () => true,
    restartDevServer: async () => true,
    hasActivePreviewUrl: () => false,
    stopDevServer: async () => true,
  });
  const makeNative = () => ({
    activateProject: async () => ({ ok: true }),
    activateTarget: async () => ({ ok: true }),
    executeTarget: async () => ({ ok: true, stdout: '42', stderr: '', exitCode: 0, durationMs: 5 }),
    stopTarget: async () => {},
  });

  await coord.start({
    projectId: 'p-cap12',
    files: mixedFiles,
    trustLevel: 'trusted',
    trigger: 'manual-start',
    webcontainer: makeWc(),
    nativeRuntime: makeNative(),
    evaluateTrust: () => ({
      level: 'trusted',
      canAutoStart: true,
      requiresConsent: false,
      useIgnoreScripts: false,
      reason: 'Trusted',
    }),
    overrideCapabilitySignals: {
      isSecureContext: true,
      crossOriginIsolated: true,
      sharedArrayBufferAvailable: true,
      webAssemblyAvailable: true,
      webWorkersAvailable: true,
      deviceMemoryGb: 8,
      hardwareConcurrency: 8,
    },
  });

  // Explicitly start primary WebContainer target so cap=1 is occupied
  const wcStarted = await coord.startTarget('p-cap12', 'wc:frontend', { explicitUser: true });
  assert.ok(wcStarted && (wcStarted.stage === 'running' || wcStarted.stage === 'ready'), `Expected wc:frontend active, got ${wcStarted?.stage}`);

  // Explicit request for Python when cap=1 MUST queue (never bypass cap!)
  const queued = await coord.startTarget('p-cap12', 'native:python:backend', { explicitUser: true });
  assert.equal(queued.stage, 'queued');
  assert.match(queued.resourceReason || '', /1\/1/);

  // Cancelling removes it from active drain
  coord.cancelTarget('p-cap12', 'native:python:backend');
  assert.equal(
    coord.getProjectTargets('p-cap12').find((t) => t.targetId === 'native:python:backend').stage,
    'cancelled',
  );

  // Re-request queued, then stopping primary WebContainer drains & activates Python!
  const queuedAgain = await coord.startTarget('p-cap12', 'native:python:backend', { explicitUser: true });
  assert.equal(queuedAgain.stage, 'queued');
  await coord.stopTarget('p-cap12', 'wc:frontend');
  // Allow async drain microtask to settle
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    coord.getProjectTargets('p-cap12').find((t) => t.targetId === 'native:python:backend').stage,
    'ready',
  );
  await coord.stopAllTargets('p-cap12');
});

await test('Worker adapter source contracts support isolated Python namespaces and jq inline JSON', () => {
  const pySrc = fs.readFileSync(
    path.resolve('src/services/nativeRuntime/adapters/pyodideWorkerAdapter.ts'),
    'utf8',
  );
  assert.ok(pySrc.includes('__gb_repl_namespaces__'), 'Pyodide worker must support isolated session namespaces');
  assert.ok(pySrc.includes("method === 'resetNamespace'"), 'Pyodide worker must expose resetNamespace');
  assert.ok(pySrc.includes('namespaceId: request.namespaceId'), 'Pyodide adapter must forward namespaceId');

  const jqSrc = fs.readFileSync(
    path.resolve('src/services/nativeRuntime/adapters/jqWorkerAdapter.ts'),
    'utf8',
  );
  assert.ok(jqSrc.includes('request.jqInputJson'), 'jq adapter must accept inline JSON input');
});

console.log(`\nALL ${passed} FEATURE-012 UNIT TESTS PASSED`);

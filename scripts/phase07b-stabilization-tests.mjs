/**
 * Phase 07B focused stabilization tests:
 * - Credential & environment variable isolation (synthetic values only, never printed)
 * - AI ContextBuilder & WorkspaceAdapter isolation + sensitive file blocking
 * - FileSyncCoordinator cross-project write guard
 * - LivePreviewChannel project scoping
 * - TerminalSessionManager bounded per-project history & stopped/restarted flags
 * - Mobile default limit (1 open project) & resource bounds
 * - Ctrl+Shift+E shortcut collision resolution + #129 listener hygiene
 *
 * Run with: node scripts/phase07b-stabilization-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';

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
    key: (i) => Array.from(map.keys())[i] ?? null,
  };
}

const localStorageMock = makeStorage();
globalThis.localStorage = localStorageMock;
globalThis.sessionStorage = makeStorage();
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}
if (typeof globalThis.window.dispatchEvent !== 'function') {
  globalThis.window.dispatchEvent = () => true;
}
if (typeof globalThis.window.addEventListener !== 'function') {
  globalThis.window.addEventListener = () => {};
}
if (typeof globalThis.window.removeEventListener !== 'function') {
  globalThis.window.removeEventListener = () => {};
}

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase07b-'));

async function bundleAndImport(entryFile, outName) {
  const outfile = join(outdir, outName);
  await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    external: ['monaco-editor', '@webcontainer/api'],
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + `?v=${Date.now()}-${Math.random()}`);
}

const credMod = await bundleAndImport('src/services/credentialStore.ts', 'credentialStore.mjs');
const envMod = await bundleAndImport(
  'src/services/workspace/projectEnvironmentStore.ts',
  'projectEnvironmentStore.mjs',
);
const contextMod = await bundleAndImport('src/services/ai/contextBuilder.ts', 'contextBuilder.mjs');
const adapterMod = await bundleAndImport(
  'src/services/ai/tools/workspaceAdapter.ts',
  'workspaceAdapter.mjs',
);
const syncMod = await bundleAndImport(
  'src/services/webcontainer/fileSyncCoordinator.ts',
  'fileSyncCoordinator.mjs',
);
const previewMod = await bundleAndImport(
  'src/services/preview/livePreviewChannel.ts',
  'livePreviewChannel.mjs',
);
const termMod = await bundleAndImport(
  'src/services/webcontainer/terminalSessionManager.ts',
  'terminalSessionManager.mjs',
);
const wsMod = await bundleAndImport(
  'src/services/workspace/multiProjectWorkspaceStore.ts',
  'multiProjectWorkspaceStore.mjs',
);

test.after(() => {
  try {
    previewMod.livePreviewChannel?.dispose?.(true);
  } catch {
    // ignore cleanup error
  }
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

test('S1: Project-scoped credentials strictly isolate Project A from Project B and global keys', async () => {
  localStorageMock.clear();
  await credMod.saveCredential('deploy_token', 'SYNTH_GLOBAL_VAL', false);
  await credMod.saveProjectCredential('proj-A', 'deploy_token', 'SYNTH_A_VAL', true);
  await credMod.saveProjectCredential('proj-B', 'deploy_token', 'SYNTH_B_VAL', false);

  assert.equal(await credMod.readProjectCredential('proj-A', 'deploy_token'), 'SYNTH_A_VAL');
  assert.equal(await credMod.readProjectCredential('proj-B', 'deploy_token'), 'SYNTH_B_VAL');
  // Unconfigured Project C must NOT inherit global or Project A/B credentials.
  assert.equal(await credMod.readProjectCredential('proj-C', 'deploy_token'), null);

  credMod.clearProjectCredentials('proj-A');
  assert.equal(await credMod.readProjectCredential('proj-A', 'deploy_token'), null);
  assert.equal(await credMod.readProjectCredential('proj-B', 'deploy_token'), 'SYNTH_B_VAL');
  assert.equal(await credMod.readCredential('deploy_token'), 'SYNTH_GLOBAL_VAL');
});

test('S2: Project environment store isolates env vars, masks metadata, and rejects invalid names', () => {
  envMod.setProjectEnvVar('proj-A', 'API_BASE', 'https://alpha.local');
  envMod.setProjectEnvVar('proj-A', 'SERVICE_TOKEN', 'SYNTH_TOKEN_A');
  envMod.setProjectEnvVar('proj-B', 'API_BASE', 'https://beta.local');

  assert.equal(envMod.getProjectEnvVar('proj-A', 'API_BASE'), 'https://alpha.local');
  assert.equal(envMod.getProjectEnvVar('proj-B', 'API_BASE'), 'https://beta.local');
  assert.equal(envMod.getProjectEnvVar('proj-B', 'SERVICE_TOKEN'), null);

  const metaA = envMod.listProjectEnvKeys('proj-A');
  assert.equal(metaA.length, 2);
  assert.equal(metaA.find((e) => e.key === 'SERVICE_TOKEN')?.isSecretLike, true);
  assert.equal('value' in metaA[0], false);

  assert.throws(() => envMod.setProjectEnvVar('proj-A', '123-BAD', 'x'), /Invalid environment variable/);

  const cleared = envMod.clearProjectEnv('proj-A');
  assert.equal(cleared, 2);
  assert.equal(envMod.getProjectEnvVar('proj-A', 'API_BASE'), null);
  assert.equal(envMod.getProjectEnvVar('proj-B', 'API_BASE'), 'https://beta.local');
});

test('S3: ContextBuilder and WorkspaceAdapter exclude sensitive files and isolate project trees', async () => {
  const projectA = {
    projectType: 'plain',
    files: [
      { path: 'index.html', content: '<h1>Alpha</h1>', language: 'html' },
      { path: '.env', content: 'SECRET_KEY=SYNTH_SECRET', language: 'shell' },
      { path: 'app.js', content: 'console.log("alpha");', language: 'javascript' },
    ],
  };
  const assembled = contextMod.ContextBuilder.assembleContext(
    projectA,
    'app.js',
    ['.env'],
    'inspect @.env and @index.html',
  );
  assert.ok(assembled.excludedSensitiveFiles.includes('.env'));
  assert.ok(!assembled.files.some((f) => f.path === '.env'));
  assert.ok(!assembled.files.some((f) => f.content.includes('beta')));

  const envRead = await adapterMod.WorkspaceAdapter.readFile('.env', { project: projectA });
  assert.equal(envRead.success, false);
  assert.equal(envRead.errorCode, 'SENSITIVE_FILE');

  const travRead = await adapterMod.WorkspaceAdapter.readFile('../proj-B/index.html', { project: projectA });
  assert.equal(travRead.success, false);
  assert.equal(travRead.errorCode, 'PATH_TRAVERSAL');
});

test('S4: FileSyncCoordinator drops cross-project writes after scope switch', async () => {
  const writes = [];
  const coord = new syncMod.FileSyncCoordinator({
    debounceMs: 25,
    rawWrite: async (path, content) => {
      writes.push({ path, content });
    },
    rawDelete: async () => {},
  });

  coord.setScope('proj-A');
  coord.queueSync('index.html', '<h1>Alpha</h1>', 'proj-A');
  // Switch scope to Project B before debounce fires -> Project A write must be canceled.
  coord.setScope('proj-B');
  coord.queueSync('index.html', '<h1>Alpha stale</h1>', 'proj-A');
  coord.queueSync('index.html', '<h1>Beta</h1>', 'proj-B');
  await new Promise((r) => setTimeout(r, 80));

  assert.deepEqual(writes, [{ path: 'index.html', content: '<h1>Beta</h1>' }]);
});

test('S5: LivePreviewChannel rejects stale cross-project and untagged payloads', () => {
  assert.equal(
    previewMod.isPreviewPayloadForProject({ type: 'reload', projectId: 'proj-A', timestamp: 1 }, 'proj-A'),
    true,
  );
  assert.equal(
    previewMod.isPreviewPayloadForProject({ type: 'reload', projectId: 'proj-A', timestamp: 1 }, 'proj-B'),
    false,
  );
  assert.equal(
    previewMod.isPreviewPayloadForProject({ type: 'reload', timestamp: 1 }, 'proj-B'),
    false,
  );
  assert.equal(
    previewMod.isPreviewPayloadForProject(
      { type: 'dev_server_offline', projectId: 'proj-A', timestamp: 1 },
      'proj-B',
    ),
    false,
  );
});

test('T1: TerminalSessionManager bounds per-project history, isolates output, and marks stopped state', () => {
  const mgr = new termMod.TerminalSessionManager();
  mgr.recordProjectHistory('proj-A', 's1', 'alpha-line-1\n', 'live');
  mgr.recordProjectHistory('proj-B', 's2', 'beta-line-1\n', 'live');

  assert.deepEqual(mgr.getProjectHistory('proj-A').map((h) => h.chunk), ['alpha-line-1\n']);
  assert.deepEqual(mgr.getProjectHistory('proj-B').map((h) => h.chunk), ['beta-line-1\n']);

  mgr.markProjectHistoryStopped('proj-A');
  assert.equal(mgr.getProjectHistory('proj-A')[0].isHistorical, true);
  assert.equal(mgr.getProjectHistory('proj-A')[0].processState, 'stopped');
  assert.equal(mgr.getProjectHistory('proj-B')[0].processState, 'live');

  // Verify bounded chunk cap
  for (let i = 0; i < termMod.MAX_PROJECT_HISTORY_CHUNKS + 40; i += 1) {
    mgr.recordProjectHistory('proj-A', 's1', `chunk-${i}\n`, 'live');
  }
  assert.ok(mgr.getProjectHistory('proj-A').length <= termMod.MAX_PROJECT_HISTORY_CHUNKS);

  // Clearing A must not affect B
  mgr.clearProjectHistory('proj-A');
  assert.equal(mgr.getProjectHistory('proj-A').length, 0);
  assert.equal(mgr.getProjectHistory('proj-B').length, 1);
});

test('M1: Mobile limit supports 1 open project without throwing or auto-closing dirty tabs', () => {
  assert.equal(wsMod.MOBILE_DEFAULT_MAX_OPEN_PROJECTS, 1);
  assert.equal(wsMod.MIN_OPEN_PROJECTS_LIMIT, 1);
  const res = wsMod.saveMultiProjectSettings({ maxOpenProjects: 1 });
  assert.equal(res.settings.maxOpenProjects, 1);

  const attemptSecond = wsMod.addOrFocusOpenProject(['p1'], 'p2', 1);
  assert.equal(attemptSecond.limitReached, true);
  assert.deepEqual(attemptSecond.openProjectIds, ['p1']);
});

test('K1: Ctrl+Shift+E collision resolved between App.tsx Export and VSCodeMode Explorer', () => {
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  assert.match(appSrc, /onOpenExport:\s*isVSCodeRoute\s*\?\s*undefined/);

  const vscSrc = readFileSync('src/components/vscode/VSCodeMode.tsx', 'utf8');
  assert.match(
    vscSrc,
    /Ctrl\/Cmd \+ Shift \+ E: Focus Explorer[\s\S]{0,200}e\.stopPropagation\(\)/,
  );
});

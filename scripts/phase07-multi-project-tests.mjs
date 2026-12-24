/**
 * Phase 07 focused automated tests: Multi-Project Workspace (Issue #167) + Shortcut Regression (#129).
 *
 * Run with: node scripts/phase07-multi-project-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';

function makeStorage(options = {}) {
  const map = new Map();
  let failQuota = Boolean(options.failQuota);
  return {
    setFailQuota(flag) {
      failQuota = Boolean(flag);
    },
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failQuota) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      map.set(k, String(v));
    },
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

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase07-'));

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

const modelUriMod = await bundleAndImport('src/utils/monacoModelUri.ts', 'monacoModelUri.mjs');
const wsMod = await bundleAndImport(
  'src/services/workspace/multiProjectWorkspaceStore.ts',
  'multiProjectWorkspaceStore.mjs',
);
const diagMod = await bundleAndImport(
  'src/services/diagnostics/diagnosticsService.ts',
  'diagnosticsService.mjs',
);
const schedMod = await bundleAndImport(
  'src/services/runtime/runtimeScheduler.ts',
  'runtimeScheduler.mjs',
);
const termMod = await bundleAndImport(
  'src/services/webcontainer/terminalSessionManager.ts',
  'terminalSessionManager.mjs',
);
const projectDbMod = await bundleAndImport(
  'src/services/projects/projectDatabase.ts',
  'projectDatabase.mjs',
);

test.after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

// A. Workspace state
test('A1: addOrFocusOpenProject prevents duplicates and enforces maxOpenProjects', () => {
  const r1 = wsMod.addOrFocusOpenProject(['p1'], 'p2', 3);
  assert.deepEqual(r1.openProjectIds, ['p1', 'p2']);
  assert.equal(r1.activeProjectId, 'p2');
  assert.equal(r1.alreadyOpen, false);
  assert.equal(r1.limitReached, false);

  const rDup = wsMod.addOrFocusOpenProject(['p1', 'p2'], 'p1', 3);
  assert.deepEqual(rDup.openProjectIds, ['p1', 'p2']);
  assert.equal(rDup.activeProjectId, 'p1');
  assert.equal(rDup.alreadyOpen, true);

  const r3 = wsMod.addOrFocusOpenProject(['p1', 'p2'], 'p3', 3);
  assert.deepEqual(r3.openProjectIds, ['p1', 'p2', 'p3']);

  const rLimit = wsMod.addOrFocusOpenProject(['p1', 'p2', 'p3'], 'p4', 3);
  assert.equal(rLimit.limitReached, true);
  assert.deepEqual(rLimit.openProjectIds, ['p1', 'p2', 'p3']);
});

test('A2: removeOpenProject handles closing active and inactive projects safely', () => {
  const closeInactive = wsMod.removeOpenProject(['p1', 'p2', 'p3'], 'p2', 'p3');
  assert.deepEqual(closeInactive.openProjectIds, ['p1', 'p2']);
  assert.equal(closeInactive.activeProjectId, 'p2');

  const closeActiveMid = wsMod.removeOpenProject(['p1', 'p2', 'p3'], 'p2', 'p2');
  assert.deepEqual(closeActiveMid.openProjectIds, ['p1', 'p3']);
  assert.equal(closeActiveMid.activeProjectId, 'p3');

  const closeLast = wsMod.removeOpenProject(['p1'], 'p1', 'p1');
  assert.deepEqual(closeLast.openProjectIds, []);
  assert.equal(closeLast.activeProjectId, null);
});

test('A3: reconcileOpenProjects drops deleted/missing projects without losing survivors', () => {
  const persisted = {
    schemaVersion: 1,
    openProjectIds: ['p1', 'deleted-p', 'p2'],
    activeProjectId: 'deleted-p',
    tabsByProject: {
      p1: { openPaths: ['index.html'], activePath: 'index.html' },
      'deleted-p': { openPaths: ['old.js'], activePath: 'old.js' },
      p2: { openPaths: ['app.ts'], activePath: 'app.ts' },
    },
    updatedAt: Date.now(),
  };
  const { workspace, missingProjectIds } = wsMod.reconcileOpenProjects(persisted, ['p1', 'p2']);
  assert.deepEqual(missingProjectIds, ['deleted-p']);
  assert.deepEqual(workspace.openProjectIds, ['p1', 'p2']);
  assert.equal(workspace.activeProjectId, 'p1');
  assert.equal(workspace.tabsByProject['deleted-p'], undefined);
  assert.deepEqual(workspace.tabsByProject.p2.openPaths, ['app.ts']);
});

// B. Editor & Monaco model URI isolation
test('B1: identical relative paths across different projects produce distinct URIs', () => {
  const uriA = modelUriMod.buildProjectModelUriPath('proj-A', 'index.html');
  const uriB = modelUriMod.buildProjectModelUriPath('proj-B', 'index.html');
  assert.notEqual(uriA, uriB);
  assert.equal(modelUriMod.isModelOwnedByProject(uriA, 'proj-A'), true);
  assert.equal(modelUriMod.isModelOwnedByProject(uriA, 'proj-B'), false);
  assert.equal(modelUriMod.isModelOwnedByProject(uriB, 'proj-B'), true);
  assert.equal(modelUriMod.getRelativePathForProjectModel(uriA, 'proj-A'), 'index.html');
  assert.equal(modelUriMod.getRelativePathForProjectModel(uriA, 'proj-B'), null);
});

test('B2: traversal segments and special chars in projectId cannot escape namespace', () => {
  const safe = modelUriMod.buildProjectModelUriPath('proj/1?x=2', '../escape/index.html');
  assert.equal(modelUriMod.isModelOwnedByProject(safe, 'proj/1?x=2'), true);
  assert.equal(modelUriMod.isModelOwnedByProject(safe, 'proj'), false);
  assert.ok(!safe.includes('/../'));
});

test('B3: disposeProjectMonacoModels disposes ONLY the closing project models', () => {
  const disposed = [];
  const models = [
    {
      uri: { toString: () => modelUriMod.buildProjectModelUriPath('proj-A', 'index.html') },
      isDisposed: () => false,
      dispose: () => disposed.push('A:index.html'),
    },
    {
      uri: { toString: () => modelUriMod.buildProjectModelUriPath('proj-A', 'style.css') },
      isDisposed: () => false,
      dispose: () => disposed.push('A:style.css'),
    },
    {
      uri: { toString: () => modelUriMod.buildProjectModelUriPath('proj-B', 'index.html') },
      isDisposed: () => false,
      dispose: () => disposed.push('B:index.html'),
    },
  ];
  const count = modelUriMod.disposeProjectMonacoModels({ editor: { getModels: () => models } }, 'proj-A');
  assert.equal(count, 2);
  assert.deepEqual(disposed, ['A:index.html', 'A:style.css']);
});

test('B4: workspaceSessionRegistry isolates view state, cursor, and generation per project', () => {
  wsMod.workspaceSessionRegistry.saveEditorViewState('proj-A', 'index.html', { scrollTop: 120 });
  wsMod.workspaceSessionRegistry.saveEditorViewState('proj-B', 'index.html', { scrollTop: 480 });
  wsMod.workspaceSessionRegistry.saveCursor('proj-A', 'index.html', { line: 4, column: 2 });
  wsMod.workspaceSessionRegistry.saveCursor('proj-B', 'index.html', { line: 12, column: 8 });

  assert.deepEqual(wsMod.workspaceSessionRegistry.getEditorViewState('proj-A', 'index.html'), { scrollTop: 120 });
  assert.deepEqual(wsMod.workspaceSessionRegistry.getEditorViewState('proj-B', 'index.html'), { scrollTop: 480 });
  assert.deepEqual(wsMod.workspaceSessionRegistry.getCursor('proj-A', 'index.html'), { line: 4, column: 2 });

  const genA = wsMod.workspaceSessionRegistry.getGeneration('proj-A');
  wsMod.workspaceSessionRegistry.clearProject('proj-A');
  assert.equal(wsMod.workspaceSessionRegistry.getEditorViewState('proj-A', 'index.html'), null);
  assert.equal(wsMod.workspaceSessionRegistry.isCurrentGeneration('proj-A', genA), false);
  // Project B must remain intact!
  assert.deepEqual(wsMod.workspaceSessionRegistry.getEditorViewState('proj-B', 'index.html'), { scrollTop: 480 });
  assert.deepEqual(wsMod.workspaceSessionRegistry.getCursor('proj-B', 'index.html'), { line: 12, column: 8 });
});

// C. Diagnostics & async isolation
test('C1: diagnosticsService preserves historical per-project diagnostics and rejects stale updates', () => {
  const ds = diagMod.diagnosticsService;
  ds.setProjectId('proj-A');
  ds.setEditorMarkers(
    [
      {
        resource: { toString: () => modelUriMod.buildProjectModelUriPath('proj-A', 'script.js') },
        severity: 8,
        message: 'Error in A',
        startLineNumber: 3,
        startColumn: 1,
      },
    ],
    'proj-A',
  );
  assert.equal(ds.getState().errorCount, 1);
  assert.equal(ds.getState().items[0].path, 'script.js');

  ds.setProjectId('proj-B');
  assert.equal(ds.getState().errorCount, 0);

  // Stale update from proj-A must NOT pollute proj-B!
  ds.setEditorMarkers(
    [{ resource: { path: '/stale.js' }, severity: 8, message: 'Stale error from A' }],
    'proj-A',
  );
  assert.equal(ds.getState().errorCount, 0);

  // Switching back to proj-A preserves its historical diagnostic.
  ds.setProjectId('proj-A');
  assert.equal(ds.getState().errorCount, 1);
  assert.equal(ds.getState().items[0].message, 'Error in A');

  ds.clearProjectDiagnostics('proj-A');
  assert.equal(ds.getState().errorCount, 0);
});

// D. Runtime & terminal isolation
test('D1: ResourceScheduler enforces WebContainer singleton across projects', () => {
  const scheduler = new schedMod.ResourceScheduler({ maxActiveSessions: 4 });
  const wcDescriptor = {
    id: 'webcontainer',
    isolation: 'cross-origin-isolated-worker',
    resourceCost: { memoryTier: 'very-high' },
  };
  scheduler.acquire('sess-a', 'proj-A', wcDescriptor);
  assert.throws(
    () => scheduler.acquire('sess-b', 'proj-B', wcDescriptor),
    /Singleton runtime "webcontainer" is already held/,
  );
  scheduler.release('sess-a');
  const acquiredB = scheduler.acquire('sess-b', 'proj-B', wcDescriptor);
  assert.equal(acquiredB.projectId, 'proj-B');
});

test('D2: terminalSessionManager.listSessions(projectId) strictly isolates sessions', () => {
  const mgr = new termMod.TerminalSessionManager();
  mgr.cachedSummaries = [
    { id: 't-untagged', title: 'Untagged', createdAt: 1, isPromptReady: true, projectId: null, status: 'running', exitCode: null },
    { id: 't-a', title: 'Term A', createdAt: 2, isPromptReady: true, projectId: 'proj-A', status: 'running', exitCode: null },
    { id: 't-b', title: 'Term B', createdAt: 3, isPromptReady: true, projectId: 'proj-B', status: 'running', exitCode: null },
  ];
  assert.deepEqual(mgr.listSessions('proj-A').map((s) => s.id), ['t-a']);
  assert.deepEqual(mgr.listSessions('proj-B').map((s) => s.id), ['t-b']);
  assert.equal(mgr.listSessions().length, 3);
});

// E. Persistence, legacy compatibility, quota failures, and IndexedDB isolation
test('E1: multiProjectWorkspaceStore falls back non-destructively to legacy keys', () => {
  localStorageMock.clear();
  localStorageMock.setItem(wsMod.LEGACY_ACTIVE_PROJECT_KEY, 'legacy-proj-1');
  localStorageMock.setItem(
    wsMod.LEGACY_VIEW_STATE_KEY,
    JSON.stringify({ openPaths: ['index.html', 'app.js'], activePath: 'app.js' }),
  );
  const loaded = wsMod.loadMultiProjectWorkspace();
  assert.deepEqual(loaded.openProjectIds, ['legacy-proj-1']);
  assert.equal(loaded.activeProjectId, 'legacy-proj-1');
  assert.deepEqual(loaded.tabsByProject['legacy-proj-1'].openPaths, ['index.html', 'app.js']);
  // Legacy keys must remain intact!
  assert.equal(localStorageMock.getItem(wsMod.LEGACY_ACTIVE_PROJECT_KEY), 'legacy-proj-1');
});

test('E2: saveMultiProjectWorkspace reports quota failure without throwing', () => {
  localStorageMock.clear();
  localStorageMock.setFailQuota(true);
  const res = wsMod.saveMultiProjectWorkspace({
    openProjectIds: ['p1', 'p2'],
    activeProjectId: 'p2',
    tabsByProject: { p1: { openPaths: ['index.html'], activePath: 'index.html' } },
  });
  localStorageMock.setFailQuota(false);
  assert.equal(res.ok, false);
  assert.equal(res.quotaExceeded, true);
});

test('E3: settings clamp maxOpenProjects to safe bounds and reset cleanly', () => {
  localStorageMock.clear();
  const tooHigh = wsMod.saveMultiProjectSettings({ maxOpenProjects: 99, inactiveRuntimePolicy: 'manual' });
  assert.equal(tooHigh.settings.maxOpenProjects, wsMod.MAX_OPEN_PROJECTS_LIMIT);
  assert.equal(tooHigh.settings.inactiveRuntimePolicy, 'manual');

  const tooLow = wsMod.saveMultiProjectSettings({ maxOpenProjects: 0 });
  assert.equal(tooLow.settings.maxOpenProjects, wsMod.MIN_OPEN_PROJECTS_LIMIT);

  const reset = wsMod.resetMultiProjectSettings();
  assert.equal(reset.enabled, true);
  assert.equal(reset.inactiveRuntimePolicy, 'stop-and-restart');
});

test('E4: IndexedDB saves isolate Project A and Project B files with identical paths', async () => {
  const projA = await projectDbMod.createProject({
    name: 'Project A',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [{ path: 'index.html', content: '<h1>Project A</h1>', language: 'html' }],
  });
  const projB = await projectDbMod.createProject({
    name: 'Project B',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [{ path: 'index.html', content: '<h1>Project B</h1>', language: 'html' }],
  });
  assert.ok(projA && projB);

  const saveB = await projectDbMod.saveProjectFiles(
    projB.id,
    [{ path: 'index.html', content: '<h1>Project B Saved</h1>', language: 'html' }],
    projectDbMod.snapshotOf([{ path: 'index.html', content: '<h1>Project B</h1>', language: 'html' }]),
  );
  assert.equal(saveB.persisted, true);

  const filesA = await projectDbMod.readProjectFiles(projA.id);
  const filesB = await projectDbMod.readProjectFiles(projB.id);
  assert.equal(filesA[0].content, '<h1>Project A</h1>');
  assert.equal(filesB[0].content, '<h1>Project B Saved</h1>');
});

// F. Issue #129 shortcut regression verification
test('F1: useAppShortcuts retains all callbacks in dependency array and cleans up listener', () => {
  const src = readFileSync('src/hooks/useAppShortcuts.ts', 'utf8');
  assert.match(src, /return\s*\(\)\s*=>\s*window\.removeEventListener\('keydown',\s*handler\)/);
  assert.match(
    src,
    /\},\s*\[onOpenExport,\s*onOpenImport,\s*onQuickScreenshot,\s*onSave,\s*onOpenCommandPalette,\s*onOpenShortcutsHelp\]\)/,
  );
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  assert.match(appSrc, /flushProjectSave\(activeProjectIdRef\.current\s*\?\?\s*undefined\)/);
});

test('F2: WorkbenchEditorArea uses project-scoped Monaco URI and keepCurrentModel', () => {
  const src = readFileSync('src/components/workbench/WorkbenchEditorArea.tsx', 'utf8');
  assert.match(src, /path=\{buildProjectModelUriPath\(projectId,\s*activeFile\.path\)\}/);
  assert.match(src, /keepCurrentModel=\{true\}/);
  assert.match(src, /isModelOwnedByProject/);
});

test('F3: VSCodeMode rejects stale syntax rewrite results across project switches', () => {
  const src = readFileSync('src/components/vscode/VSCodeMode.tsx', 'utf8');
  assert.match(src, /if\s*\(targetProjectId\s*!==\s*effectiveProjectId\)/);
  assert.match(src, /isModelOwnedByProject\(uriStr,\s*effectiveProjectId\)/);
  assert.match(src, /key=\{effectiveProjectId\}/);
});

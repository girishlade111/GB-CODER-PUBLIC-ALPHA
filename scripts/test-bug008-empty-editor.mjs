import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Minimal in-memory localStorage mock for pure store tests.
const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => { storageMap.set(k, String(v)); },
  removeItem: (k) => { storageMap.delete(k); },
  clear: () => { storageMap.clear(); },
  key: (i) => Array.from(storageMap.keys())[i] ?? null,
  get length() { return storageMap.size; },
};

const {
  MULTI_PROJECT_WORKSPACE_KEY,
  readProjectTabViewState,
  writeProjectTabViewState,
  reconcileProjectTabViewState,
  saveMultiProjectWorkspace,
} = await import('../src/services/workspace/multiProjectWorkspaceStore.ts');

const { buildWorkbenchCommands } = await import('../src/services/workbench/buildWorkbenchCommands.ts');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('Distinguishes missing historical state (null) from explicit empty tab array', () => {
  localStorage.clear();
  assert.equal(readProjectTabViewState('proj-missing'), null);

  const writeRes = writeProjectTabViewState('proj-empty', {
    openPaths: [],
    activePath: null,
    splitOpenPaths: [],
    splitActivePath: null,
  });
  assert.equal(writeRes.ok, true);

  const readBack = readProjectTabViewState('proj-empty');
  assert.ok(readBack !== null, 'Expected non-null object for explicit empty state');
  assert.deepEqual(readBack.openPaths, []);
  assert.equal(readBack.activePath, null);
  assert.deepEqual(readBack.splitOpenPaths, []);
  assert.equal(readBack.splitActivePath, null);
});

test('Multi-project isolation: closing all tabs in A keeps A empty and preserves B tabs', () => {
  localStorage.clear();
  saveMultiProjectWorkspace({
    openProjectIds: ['proj-a', 'proj-b'],
    activeProjectId: 'proj-a',
    tabsByProject: {
      'proj-a': { openPaths: ['index.html', 'main.js'], activePath: 'index.html' },
      'proj-b': { openPaths: ['app.tsx', 'style.css'], activePath: 'app.tsx' },
    },
  });

  // Close all tabs in proj-a
  writeProjectTabViewState('proj-a', {
    openPaths: [],
    activePath: null,
    splitOpenPaths: [],
    splitActivePath: null,
  });

  const raw = JSON.parse(localStorage.getItem(MULTI_PROJECT_WORKSPACE_KEY));
  assert.deepEqual(raw.tabsByProject['proj-a'].openPaths, []);
  assert.equal(raw.tabsByProject['proj-a'].activePath, null);

  const stateA = readProjectTabViewState('proj-a');
  const stateB = readProjectTabViewState('proj-b');
  assert.deepEqual(stateA.openPaths, []);
  assert.equal(stateA.activePath, null);
  assert.deepEqual(stateB.openPaths, ['app.tsx', 'style.css']);
  assert.equal(stateB.activePath, 'app.tsx');
});

test('reconcileProjectTabViewState never reopens files from an explicit empty array', () => {
  const projectFiles = [
    { path: 'README.md', content: '# Hi' },
    { path: 'index.html', content: '<h1>Hello</h1>' },
  ];
  const reconciled = reconcileProjectTabViewState(
    { openPaths: [], activePath: null, splitOpenPaths: [], splitActivePath: null },
    projectFiles,
  );
  assert.deepEqual(reconciled.openPaths, []);
  assert.equal(reconciled.activePath, null);
  assert.deepEqual(reconciled.splitOpenPaths, []);
  assert.equal(reconciled.splitActivePath, null);
});

test('Guest session tab state never persists to localStorage', () => {
  localStorage.clear();
  const res = writeProjectTabViewState('guest-ephemeral-session', {
    openPaths: [],
    activePath: null,
  });
  assert.equal(res.ok, true);
  assert.equal(localStorage.getItem(MULTI_PROJECT_WORKSPACE_KEY), null);
});

test('Command registry disables editor-specific commands with no active editor while keeping workspace commands usable', () => {
  const noop = () => {};
  const baseInput = {
    projectName: 'TestProj',
    effectiveProjectId: 'proj-test',
    isGuestSession: false,
    hasFiles: true,
    activePath: null,
    activeLanguage: null,
    openPaths: [],
    dirtyCount: 0,
    isSplitActive: false,
    autoSaveEnabled: false,
    layout: {
      primarySidebar: { visible: true, width: 240, activeViewId: 'explorer' },
      secondarySidebar: { visible: false, width: 300, activeViewId: 'code-assist' },
      bottomPanel: { visible: false, height: 220, isMaximized: false, activeViewId: 'terminal' },
      activityBar: { visible: true },
      statusBar: { visible: true },
      panelAlignment: 'center',
      editorLayout: { mode: 'single', splitDirection: 'vertical', splitRatio: 50, groups: [], activeGroupId: 'group-1' },
      settings: { wordWrap: true, minimap: false },
      modes: { zenMode: false, centeredLayout: false },
      currentPreset: 'DEFAULT',
    },
    assistDockLocation: 'right',
    isDark: true,
    isFullscreen: false,
    isPreviewOnly: false,
    columnSelectionEnabled: false,
    hasPreviewUrl: false,
    hasRepoBadge: false,
    canAddImport: true,
    canNavigateBack: false,
    canNavigateForward: false,
    hasLastEdit: false,
    problemCount: 0,
    activeTerminalCount: 0,
    activeTerminalId: null,
    detectedScripts: {},
    hasDevServerRunning: false,
    openProjectTabs: [],
    canOpenEnvCredentials: false,
    canCloseAllProjects: false,
    canOpenAdditionalProject: false,
    canCloseActiveProjectTab: false,
    canStartGuestSession: false,
    canSaveGuestAsProject: false,
    canExportGuestZip: false,
    canEndGuestSession: false,
    getActiveEditor: () => null,
    onFocusEditor: noop,
    notify: { info: noop, success: noop, error: noop },
    onNewFile: noop,
    onNewFolder: noop,
    onNewProject: noop,
    onOpenQuickOpen: noop,
    onOpenLocalFiles: noop,
    onOpenLocalFolder: noop,
    onSave: noop,
    onSaveAs: noop,
    onSaveAll: noop,
    onToggleAutoSave: noop,
    onRenameActiveFile: noop,
    onDuplicateActiveFile: noop,
    onOpenExportShare: noop,
    onOpenShareBadge: noop,
    onOpenRecovery: noop,
    onCloseEditor: noop,
    onCloseAllEditors: noop,
    onCloseWorkspace: noop,
    onOpenSettings: noop,
    onOpenCommandPalette: noop,
    onOpenLinePalette: noop,
    onOpenSymbolPalette: noop,
    onOpenWorkspaceSymbolPalette: noop,
    onNavigateBack: noop,
    onNavigateForward: noop,
    onPreviousEditor: noop,
    onNextEditor: noop,
    onJumpToLastEdit: noop,
    onJumpToNextProblem: noop,
    onJumpToPrevProblem: noop,
    onUpdateLayout: noop,
    onFocusSidebarView: noop,
    onFocusBottomView: noop,
    onToggleSplitEditor: noop,
    onApplyPreset: noop,
    onShowLivePreview: noop,
    onTogglePreviewOnly: noop,
    onShowCodeAssist: noop,
    onMoveAssistLeft: noop,
    onMoveAssistRight: noop,
    onRemoveAssistFromRight: noop,
    onResetLayout: noop,
    onCustomizeLayout: noop,
    onToggleTheme: noop,
    onToggleWordWrap: noop,
    onToggleMinimap: noop,
    onZoomIn: noop,
    onZoomOut: noop,
    onResetZoom: noop,
    onToggleZenMode: noop,
    onToggleCenteredLayout: noop,
    onToggleFullScreen: noop,
    onRefreshPreview: noop,
    onOpenPreviewInNewTab: noop,
    onToggleMultiDevicePreview: noop,
    onToggleColumnSelection: noop,
    onRunActiveTarget: noop,
    onStartDevServer: noop,
    onRestartDevServer: noop,
    onStopDevServer: noop,
    onInstallDependencies: noop,
    onRunScriptTask: noop,
    onChooseScriptTask: noop,
    onOpenRuntimes: noop,
    onScanRuntimes: noop,
    onStopIdleRuntimes: noop,
    onStopAllRuntimes: noop,
    onClearRuntimeCache: noop,
    onOpenDebugLab: noop,
    onNewTerminal: noop,
    onSplitTerminal: noop,
    onFocusTerminal: noop,
    onRenameTerminal: noop,
    onClearTerminal: noop,
    onKillTerminal: noop,
    onCloseTerminalPanel: noop,
    onOpenKeyboardShortcuts: noop,
    onOpenWalkthrough: noop,
    onOpenDocumentation: noop,
    onReportIssue: noop,
    onOpenAbout: noop,
    onOpenStorageExplorer: noop,
    onOpenOfflineReadiness: noop,
    onOpenStorageLab: noop,
    onOpenVisualRegression: noop,
    onOpenDesignLab: noop,
    onOpenProjectTools: noop,
    onOpenDataTools: noop,
    onOpenPerfTools: noop,
    onOpenSnippetManager: noop,
    onOpenExternalLibraries: noop,
    onOpenTimeMachine: noop,
    onOpenFileTimeline: noop,
    onToggleVisualSourceEdit: noop,
    onOpenWebsiteAudit: noop,
    onOpenSyntaxRewrite: noop,
    onCloudSync: noop,
  };

  const emptyCmds = buildWorkbenchCommands(baseInput);
  const byId = new Map(emptyCmds.map((c) => [c.id, c]));

  assert.equal(byId.get('workbench.action.closeActiveEditor')?.enabled, false);
  assert.ok(byId.get('workbench.action.closeActiveEditor')?.disabledReason);
  assert.equal(byId.get('workbench.action.closeAllEditors')?.enabled, false);
  assert.ok(byId.get('workbench.action.closeAllEditors')?.disabledReason);

  // Workspace commands stay usable
  assert.notEqual(byId.get('workbench.action.files.newFile')?.enabled, false);
  assert.notEqual(byId.get('workbench.action.quickOpen')?.enabled, false);
  assert.notEqual(byId.get('workbench.action.showCommands')?.enabled, false);
  assert.notEqual(byId.get('workbench.action.terminal.toggleTerminal')?.enabled, false);

  // Split-only active state enables close commands
  const splitCmds = buildWorkbenchCommands({ ...baseInput, isSplitActive: true });
  const splitById = new Map(splitCmds.map((c) => [c.id, c]));
  assert.equal(splitById.get('workbench.action.closeActiveEditor')?.enabled, true);
  assert.equal(splitById.get('workbench.action.closeAllEditors')?.enabled, true);
});

test('Static invariants: no VS Code watermark, authentic GB Coder logo, no auto-reopen, empty persistence, status bar gating', () => {
  const editorArea = fs.readFileSync(path.join(rootDir, 'src/components/workbench/WorkbenchEditorArea.tsx'), 'utf8');
  const vscodeMode = fs.readFileSync(path.join(rootDir, 'src/components/vscode/VSCodeMode.tsx'), 'utf8');
  const statusBar = fs.readFileSync(path.join(rootDir, 'src/components/workbench/WorkbenchStatusBar.tsx'), 'utf8');
  const modal = fs.readFileSync(path.join(rootDir, 'src/components/workbench/WorkbenchActionModal.tsx'), 'utf8');

  // VS Code SVG path removed
  assert.ok(!editorArea.includes('M185.3 252.7'), 'VS Code watermark SVG must be removed');
  assert.ok(editorArea.includes('gbcoder-watermark.png'), 'Must import authentic GB Coder watermark asset');
  assert.ok(editorArea.includes('aria-hidden="true"'), 'Watermark must be hidden from assistive tech');
  assert.ok(editorArea.includes('onAuxClick'), 'Middle-click tab close must be supported');
  assert.ok(editorArea.includes('onExecuteEmptyAction'), 'Empty editor actions must invoke command registry');
  assert.ok(editorArea.includes('empty-editor-action-assist'), 'Must show Open GB Assist action');
  assert.ok(!editorArea.includes('Open Chat'), 'Should not retain generic VS Code "Open Chat" label');

  // Persistence no longer skips empty openPaths
  assert.ok(!vscodeMode.includes('if (isGuestSession || !hasHydratedViewRef.current || openPaths.length === 0) return;'));
  assert.ok(vscodeMode.includes('if (hasHydratedViewRef.current) return;'));
  assert.ok(vscodeMode.includes('onCloseOtherTabs: closeOtherTabs'));
  assert.ok(vscodeMode.includes("kind: 'save-discard-cancel'"));

  // Status bar hides cursor / indentation / encoding when no active language
  assert.ok(statusBar.includes('activeLanguage && cursor'));
  assert.ok(statusBar.includes('data-testid="status-indentation"'));
  assert.ok(statusBar.includes('data-testid="status-encoding"'));

  // Modal supports save-discard-cancel
  assert.ok(modal.includes("request.kind === 'save-discard-cancel'"));
  assert.ok(modal.includes('workbench-action-save'));
  assert.ok(modal.includes('workbench-action-discard'));
  assert.ok(modal.includes('workbench-action-cancel'));
});

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`PASS: ${t.name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${t.name}`);
    console.error(err);
  }
}

console.log(`\nBUG-008 regression tests: ${tests.length - failed}/${tests.length} passed`);
process.exit(failed > 0 ? 1 : 0);

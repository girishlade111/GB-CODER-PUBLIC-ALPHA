import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const { validateFilePath } = await import('../src/types/files.ts');
const { buildWorkbenchCommands } = await import('../src/services/workbench/buildWorkbenchCommands.ts');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('Empty Project tab & metadata in NewProjectModal', () => {
  const modal = fs.readFileSync(path.join(rootDir, 'src/components/projects/NewProjectModal.tsx'), 'utf8');
  assert.ok(modal.includes("NewProjectCreationTab = 'templates' | 'empty' | 'github' | 'upload'"));
  assert.ok(modal.includes('data-testid="new-project-tab-empty"'));
  assert.ok(modal.includes('data-testid="new-project-empty-panel"'));
  assert.ok(modal.includes('Start from scratch with no files or dependencies.'));
  assert.ok(modal.includes("activeTab === 'templates' || activeTab === 'empty'"));
  assert.ok(modal.includes("setTemplate('empty')"));
});

test('Zero-file initialization, explicit empty tab persistence & toast guard in App.tsx', () => {
  const app = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  assert.ok(app.includes("} else if (template === 'empty') {"));
  assert.ok(app.includes('entry = undefined;'));
  assert.ok(app.includes('writeProjectTabViewState(record.id, {'));
  assert.ok(app.includes('if (recoveredEmpty && opened.fileCount > 0) {'));
  assert.ok(app.includes("window.addEventListener('gb-coder:open-new-empty-project', onOpenEmpty)"));
  assert.ok(app.includes("if (projectType === 'plain' && files.length > 0) {"));
});

test('Explorer and Empty Editor show applicable actions when zero files exist', () => {
  const tree = fs.readFileSync(path.join(rootDir, 'src/components/vscode/FileTreeView.tsx'), 'utf8');
  const editorArea = fs.readFileSync(path.join(rootDir, 'src/components/workbench/WorkbenchEditorArea.tsx'), 'utf8');
  const vscodeMode = fs.readFileSync(path.join(rootDir, 'src/components/vscode/VSCodeMode.tsx'), 'utf8');

  assert.ok(tree.includes('data-testid="explorer-empty-state"'));
  assert.ok(tree.includes('data-testid="explorer-empty-new-file"'));
  assert.ok(tree.includes('data-testid="explorer-empty-new-folder"'));
  assert.ok(editorArea.includes("testId: 'empty-editor-action-new-folder'"));
  assert.ok(editorArea.includes('workbench.action.files.newFolder'));
  assert.ok(vscodeMode.includes('currentFiles.length === 0 || !trustState.userConsented'));
});

test('Command registry exposes discoverable New Empty Project command', () => {
  const noop = () => {};
  let called = false;
  const cmds = buildWorkbenchCommands({
    projectName: 'Empty',
    effectiveProjectId: 'proj-empty',
    isGuestSession: false,
    hasFiles: false,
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
    canOpenAdditionalProject: true,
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
    onNewEmptyProject: () => { called = true; },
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
  });

  const cmd = cmds.find((c) => c.id === 'workbench.action.files.newEmptyProject');
  assert.ok(cmd, 'Expected workbench.action.files.newEmptyProject command');
  assert.equal(cmd.title, 'File: New Empty Project');
  assert.notEqual(cmd.enabled, false);
  cmd.perform();
  assert.equal(called, true);
});

test('Representative first-file paths validate cleanly in neutral empty project', () => {
  const candidates = [
    'index.html',
    'styles.css',
    'app.js',
    'main.py',
    'src/main.ts',
    'package.json',
  ];
  for (const filePath of candidates) {
    const res = validateFilePath(filePath, 'plain', []);
    assert.equal(res.valid, true, `Expected ${filePath} to be valid: ${res.error}`);
  }
});

test('Zero-file project detection & persistence invariants', () => {
  const detectionSrc = fs.readFileSync(path.join(rootDir, 'src/services/import/projectDetection.ts'), 'utf8');
  assert.ok(detectionSrc.includes('export function detectFramework') || detectionSrc.includes('export const detectFramework'));
  const dbSrc = fs.readFileSync(path.join(rootDir, 'src/services/projects/projectDatabase.ts'), 'utf8');
  assert.ok(dbSrc.includes('fileCount: input.files.length'));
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

console.log(`\nFEATURE-009 regression tests: ${tests.length - failed}/${tests.length} passed`);
process.exit(failed > 0 ? 1 : 0);

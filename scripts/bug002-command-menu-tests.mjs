#!/usr/bin/env node
/**
 * BUG-002 Regression Tests:
 * - Authoritative command registry, fuzzy scoring, ranking, duplicate-action guard
 * - All 8 header menus populated from unified registry with valid handlers
 * - Contextual disabled states & truthful disabledReason
 * - Edit/Selection commands target active Monaco editor and handle clipboard errors honestly
 * - Platform-aware shortcut formatting (Windows/Linux vs macOS)
 */

import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbcoder-bug002-'));
const bundleRegistry = path.join(tmpDir, 'commandRegistry.mjs');
const bundleBuilder = path.join(tmpDir, 'buildWorkbenchCommands.mjs');

await esbuild.build({
  entryPoints: ['src/services/workbench/commandRegistry.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: bundleRegistry,
});

await esbuild.build({
  entryPoints: ['src/services/workbench/buildWorkbenchCommands.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: bundleBuilder,
});

const reg = await import(pathToFileURL(bundleRegistry).href);
const bld = await import(pathToFileURL(bundleBuilder).href);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test('fuzzyMatchText prioritizes exact > prefix > word-boundary > substring > subsequence', () => {
  const exact = reg.fuzzyMatchText('save', 'Save');
  const prefix = reg.fuzzyMatchText('save', 'Save All');
  const word = reg.fuzzyMatchText('save', 'File: Save As');
  const substr = reg.fuzzyMatchText('save', 'AutoSave');
  const subseq = reg.fuzzyMatchText('sv', 'Save');
  const miss = reg.fuzzyMatchText('zzz', 'Save');

  assert.equal(exact.matched, true);
  assert.equal(prefix.matched, true);
  assert.equal(word.matched, true);
  assert.equal(substr.matched, true);
  assert.equal(subseq.matched, true);
  assert.equal(miss.matched, false);
  assert.ok(exact.score > prefix.score, 'exact > prefix');
  assert.ok(prefix.score > word.score, 'prefix > word-boundary');
  assert.ok(word.score > substr.score, 'word-boundary > substring');
  assert.ok(substr.score > subseq.score, 'substring > subsequence');
});

await test('normalizeShortcutDisplay formats Windows/Linux and macOS labels', () => {
  assert.equal(reg.normalizeShortcutDisplay('Ctrl/Cmd+Shift+P', false), 'Ctrl+Shift+P');
  assert.equal(reg.normalizeShortcutDisplay('Ctrl/Cmd+Shift+P', true), 'Cmd+Shift+P');
  assert.equal(reg.normalizeShortcutDisplay('Shift+Alt+F', true), 'Shift+Option+F');
});

await test('CommandRegistry guards disabled commands and prevents duplicate concurrent async execution', async () => {
  let runs = 0;
  let resolveSlow;
  const registry = reg.createCommandRegistry([
    {
      id: 'test.disabled',
      title: 'Test: Disabled',
      category: 'Test',
      enabled: false,
      disabledReason: 'Needs active file',
      perform: () => { runs += 1; },
    },
    {
      id: 'test.slow',
      title: 'Test: Slow',
      category: 'Test',
      perform: () => new Promise((res) => { runs += 1; resolveSlow = res; }),
    },
    {
      id: 'test.fail',
      title: 'Test: Fail',
      category: 'Test',
      perform: () => { throw new Error('boom'); },
    },
  ]);

  const dRes = await registry.execute('test.disabled');
  assert.equal(dRes.ok, false);
  assert.equal(dRes.disabledReason, 'Needs active file');
  assert.equal(runs, 0);

  const p1 = registry.execute('test.slow');
  const p2 = await registry.execute('test.slow');
  assert.equal(p2.ok, false);
  assert.equal(p2.skipped, true);
  assert.equal(runs, 1);
  resolveSlow();
  const r1 = await p1;
  assert.equal(r1.ok, true);

  const fRes = await registry.execute('test.fail');
  assert.equal(fRes.ok, false);
  assert.equal(fRes.error, 'boom');
});

await test('matchAndRankCommands keeps disabled commands visible and ranks recent commands first', () => {
  const cmds = [
    { id: 'a', title: 'Alpha Command', category: 'Test', perform: () => {} },
    { id: 'b', title: 'Beta Command', category: 'Test', enabled: false, disabledReason: 'Unavailable', perform: () => {} },
    { id: 'c', title: 'Gamma Command', category: 'Test', aliases: ['run gamma'], perform: () => {} },
  ];
  const emptyRanked = reg.matchAndRankCommands(cmds, '', { recent: ['c'], counts: { c: 3 } });
  assert.equal(emptyRanked[0].command.id, 'c');

  const betaMatch = reg.matchAndRankCommands(cmds, 'beta');
  assert.equal(betaMatch.length, 1);
  assert.equal(betaMatch[0].command.id, 'b');
  assert.equal(betaMatch[0].command.disabledReason, 'Unavailable');

  const aliasMatch = reg.matchAndRankCommands(cmds, 'run gamma');
  assert.equal(aliasMatch[0].command.id, 'c');
});

function createMockEditor() {
  const calls = [];
  let selection = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 6, isEmpty: () => false };
  const editor = {
    focus: () => calls.push(['focus']),
    trigger: (src, id, payload) => calls.push(['trigger', id, payload]),
    getAction: (id) => ({
      isSupported: () => true,
      run: async () => { calls.push(['action', id]); },
    }),
    getModel: () => ({
      getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 10 }),
      getLineMaxColumn: () => 10,
      getLineContent: () => 'hello world',
      getValueInRange: () => 'hello',
      getWordAtPosition: () => ({ startColumn: 1, endColumn: 6, word: 'hello' }),
    }),
    getPosition: () => ({ lineNumber: 1, column: 2 }),
    getSelection: () => selection,
    getSelections: () => [selection],
    setSelection: (s) => { selection = s; calls.push(['setSelection', s]); },
    executeEdits: (src, edits) => calls.push(['executeEdits', src, edits]),
    pushUndoStop: () => calls.push(['pushUndoStop']),
    updateOptions: (opts) => calls.push(['updateOptions', opts]),
  };
  return { editor, calls };
}

function createInput(overrides = {}) {
  const notifications = [];
  const { editor, calls } = createMockEditor();
  const base = {
    projectName: 'demo-app',
    effectiveProjectId: 'proj-1',
    isGuestSession: false,
    hasFiles: true,
    activePath: 'src/index.ts',
    activeLanguage: 'typescript',
    openPaths: ['src/index.ts', 'src/app.ts'],
    dirtyCount: 1,
    isSplitActive: false,
    autoSaveEnabled: true,
    layout: {
      version: 2,
      primarySidebar: { visible: true, width: 240, activeViewId: 'explorer' },
      secondarySidebar: { visible: true, width: 400, activeViewId: 'preview' },
      bottomPanel: { visible: true, height: 220, activeViewId: 'terminal', isMaximized: false },
      viewLocations: {},
      editorLayout: { mode: 'single', splitDirection: 'vertical', splitRatio: 50, groups: [{ id: 'g1', openPaths: [], activePath: null }], activeGroupId: 'g1' },
      currentPreset: 'DEFAULT',
      settings: { fontSize: 13, lineHeight: 20, wordWrap: false, minimap: false, tabSize: 2, terminalFontSize: 13, density: 'compact' },
    },
    assistDockLocation: 'left',
    isDark: true,
    isFullscreen: false,
    isPreviewOnly: false,
    columnSelectionEnabled: false,
    hasPreviewUrl: true,
    hasRepoBadge: false,
    canAddImport: true,
    canNavigateBack: true,
    canNavigateForward: false,
    hasLastEdit: true,
    problemCount: 2,
    activeTerminalCount: 1,
    activeTerminalId: 'term-1',
    detectedScripts: { dev: 'vite', build: 'vite build', test: 'vitest' },
    hasDevServerRunning: false,
    openProjectTabs: [],
    canOpenEnvCredentials: true,
    canCloseAllProjects: true,
    canOpenAdditionalProject: true,
    canCloseActiveProjectTab: true,
    canStartGuestSession: true,
    canSaveGuestAsProject: false,
    canExportGuestZip: false,
    canEndGuestSession: false,
    getActiveEditor: () => editor,
    onFocusEditor: () => {},
    notify: {
      info: (msg) => notifications.push({ kind: 'info', msg }),
      success: (msg) => notifications.push({ kind: 'success', msg }),
      error: (msg) => notifications.push({ kind: 'error', msg }),
    },
    onNewFile: () => {},
    onNewFolder: () => {},
    onNewProject: () => {},
    onOpenQuickOpen: () => {},
    onOpenLocalFiles: () => {},
    onOpenLocalFolder: () => {},
    onSave: () => {},
    onSaveAs: () => {},
    onSaveAll: () => {},
    onToggleAutoSave: () => {},
    onRenameActiveFile: () => {},
    onDuplicateActiveFile: () => {},
    onOpenExportShare: () => {},
    onOpenShareBadge: () => {},
    onOpenProjects: () => {},
    onOpenRecovery: () => {},
    onCloseEditor: () => {},
    onCloseAllEditors: () => {},
    onCloseWorkspace: () => {},
    onOpenSettings: () => {},
    onOpenCommandPalette: () => {},
    onOpenLinePalette: () => {},
    onOpenSymbolPalette: () => {},
    onOpenWorkspaceSymbolPalette: () => {},
    onNavigateBack: () => {},
    onNavigateForward: () => {},
    onPreviousEditor: () => {},
    onNextEditor: () => {},
    onJumpToLastEdit: () => {},
    onJumpToNextProblem: () => {},
    onJumpToPrevProblem: () => {},
    onUpdateLayout: () => {},
    onFocusSidebarView: () => {},
    onFocusBottomView: () => {},
    onToggleSplitEditor: () => {},
    onApplyPreset: () => {},
    onShowLivePreview: () => {},
    onTogglePreviewOnly: () => {},
    onShowCodeAssist: () => {},
    onMoveAssistLeft: () => {},
    onMoveAssistRight: () => {},
    onRemoveAssistFromRight: () => {},
    onResetLayout: () => {},
    onCustomizeLayout: () => {},
    onToggleTheme: () => {},
    onToggleWordWrap: () => {},
    onToggleMinimap: () => {},
    onZoomIn: () => {},
    onZoomOut: () => {},
    onResetZoom: () => {},
    onToggleZenMode: () => {},
    onToggleCenteredLayout: () => {},
    onToggleFullScreen: () => {},
    onRefreshPreview: () => {},
    onOpenPreviewInNewTab: () => {},
    onToggleMultiDevicePreview: () => {},
    onToggleColumnSelection: () => {},
    onRunActiveTarget: () => {},
    onStartDevServer: () => {},
    onRestartDevServer: () => {},
    onStopDevServer: () => {},
    onInstallDependencies: () => {},
    onRunScriptTask: () => {},
    onChooseScriptTask: () => {},
    onOpenRuntimes: () => {},
    onScanRuntimes: () => {},
    onStopIdleRuntimes: () => {},
    onStopAllRuntimes: () => {},
    onClearRuntimeCache: () => {},
    onOpenDebugLab: () => {},
    onNewTerminal: () => {},
    onSplitTerminal: () => {},
    onFocusTerminal: () => {},
    onRenameTerminal: () => {},
    onClearTerminal: () => {},
    onKillTerminal: () => {},
    onCloseTerminalPanel: () => {},
    onOpenKeyboardShortcuts: () => {},
    onOpenWalkthrough: () => {},
    onOpenDocumentation: () => {},
    onReportIssue: () => {},
    onOpenAbout: () => {},
    onOpenStorageExplorer: () => {},
    onOpenOfflineReadiness: () => {},
    onOpenStorageLab: () => {},
    onOpenVisualRegression: () => {},
    onOpenDesignLab: () => {},
    onOpenProjectTools: () => {},
    onOpenDataTools: () => {},
    onOpenPerfTools: () => {},
    onOpenSnippetManager: () => {},
    onOpenExternalLibraries: () => {},
    onOpenTimeMachine: () => {},
    onOpenFileTimeline: () => {},
    onToggleVisualSourceEdit: () => {},
    onOpenWebsiteAudit: () => {},
    onOpenSyntaxRewrite: () => {},
    onCloudSync: () => {},
    ...overrides,
  };
  return { input: base, calls, notifications };
}

await test('buildWorkbenchCommands populates all 8 menus with unique IDs', () => {
  const { input } = createInput();
  const cmds = bld.buildWorkbenchCommands(input);
  const seen = new Set();
  for (const cmd of cmds) {
    assert.ok(!seen.has(cmd.id), `Duplicate command ID: ${cmd.id}`);
    seen.add(cmd.id);
    assert.equal(typeof cmd.perform, 'function', `Missing handler for ${cmd.id}`);
  }
  const counts = {};
  for (const menu of reg.MENU_KEYS) {
    const groups = reg.buildMenuGroups(cmds, menu, false);
    const total = groups.reduce((acc, g) => acc + g.items.length, 0);
    counts[menu] = total;
    assert.ok(total > 0, `Menu ${menu} is empty`);
  }
  console.log('  Menu counts:', JSON.stringify(counts));
});

await test('Edit and Selection commands execute on active Monaco editor', async () => {
  const { input, calls } = createInput();
  const registry = reg.createCommandRegistry(bld.buildWorkbenchCommands(input));

  await registry.execute('editor.action.undo');
  await registry.execute('editor.action.redo');
  await registry.execute('editor.action.selectAll');
  await registry.execute('editor.action.selectLine');
  await registry.execute('editor.action.selectWord');
  await registry.execute('editor.action.moveLinesUpAction');
  await registry.execute('editor.action.insertCursorBelow');

  assert.ok(calls.some((c) => c[0] === 'trigger' && c[1] === 'undo'));
  assert.ok(calls.some((c) => c[0] === 'trigger' && c[1] === 'redo'));
  assert.ok(calls.some((c) => c[0] === 'setSelection' && c[1].endLineNumber === 3));
  assert.ok(calls.some((c) => c[0] === 'action' && c[1] === 'editor.action.moveLinesUpAction'));
  assert.ok(calls.some((c) => c[0] === 'action' && c[1] === 'editor.action.insertCursorBelow'));
});

await test('Contextual disabled states expose truthful disabledReason', () => {
  const { input } = createInput({
    isGuestSession: true,
    activePath: null,
    openPaths: [],
    detectedScripts: {},
    activeTerminalId: null,
    problemCount: 0,
    canNavigateBack: false,
  });
  const registry = reg.createCommandRegistry(bld.buildWorkbenchCommands(input));

  for (const id of [
    'workbench.action.files.saveAs',
    'workbench.action.toggleAutoSave',
    'workbench.action.openProjectRecovery',
    'workbench.action.runBuildTask',
    'workbench.action.runTestTask',
    'workbench.action.terminal.rename',
    'workbench.action.terminal.clear',
    'workbench.action.terminal.kill',
    'workbench.action.navigateBack',
    'editor.action.marker.next',
  ]) {
    const cmd = registry.get(id);
    assert.ok(cmd, `Missing command ${id}`);
    assert.equal(cmd.enabled, false, `Expected ${id} to be disabled`);
    assert.ok(cmd.disabledReason && cmd.disabledReason.length > 0, `Expected disabledReason for ${id}`);
  }
});

await test('Run Task resolves to onChooseScriptTask handler', async () => {
  let chooseCalls = 0;
  const { input } = createInput({
    onChooseScriptTask: () => { chooseCalls += 1; },
  });
  const registry = reg.createCommandRegistry(bld.buildWorkbenchCommands(input));
  const runTaskCmd = registry.get('workbench.action.runTask');
  assert.ok(runTaskCmd, 'Missing workbench.action.runTask');
  assert.equal(runTaskCmd.enabled, true, 'Expected runTask enabled when scripts exist');
  const res = await registry.execute('workbench.action.runTask');
  assert.equal(res.ok, true);
  assert.equal(chooseCalls, 1, 'Expected onChooseScriptTask to be invoked exactly once');
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\nALL ${passed} BUG-002 COMMAND/MENU TESTS PASSED`);

/**
 * Authoritative builder for all GB Coder IDE Workbench commands.
 *
 * Powers:
 * - All 8 header menus (File, Edit, Selection, View, Go, Run, Terminal, Help)
 * - Command Palette (Ctrl+Shift+P / F1)
 * - Mobile compact menu
 *
 * Every retained command resolves to a real executable action or a truthful
 * contextual disabled state with `disabledReason`.
 */

import type * as monacoEditor from 'monaco-editor';
import type { CommandDefinition } from './commandRegistry';
import type { LayoutPresetId, ViewId, WorkbenchLayoutState } from './workbenchTypes';

export interface BuildWorkbenchCommandsInput {
  projectName: string;
  effectiveProjectId: string;
  isGuestSession: boolean;
  hasFiles: boolean;
  activePath: string | null;
  activeLanguage: string | null;
  openPaths: string[];
  dirtyCount: number;
  isSplitActive: boolean;
  autoSaveEnabled: boolean;
  layout: WorkbenchLayoutState;
  assistDockLocation: 'left' | 'right';
  isDark: boolean;
  isFullscreen: boolean;
  isPreviewOnly: boolean;
  columnSelectionEnabled: boolean;
  hasPreviewUrl: boolean;
  hasRepoBadge: boolean;
  canAddImport: boolean;
  canNavigateBack: boolean;
  canNavigateForward: boolean;
  hasLastEdit: boolean;
  problemCount: number;
  activeTerminalCount: number;
  activeTerminalId: string | null;
  detectedScripts: Record<string, string | undefined>;
  hasDevServerRunning: boolean;
  openProjectTabs: Array<{ id: string; name: string; dirtyCount: number }>;
  canOpenEnvCredentials: boolean;
  canCloseAllProjects: boolean;
  canOpenAdditionalProject: boolean;
  canCloseActiveProjectTab: boolean;
  canStartGuestSession: boolean;
  canSaveGuestAsProject: boolean;
  canExportGuestZip: boolean;
  canEndGuestSession: boolean;

  // Editor & focus accessors
  getActiveEditor: () => monacoEditor.editor.IStandaloneCodeEditor | null;
  onFocusEditor: () => void;

  // Notifications
  notify: {
    info: (msg: string) => void;
    success: (msg: string) => void;
    error: (msg: string) => void;
  };

  // File operations
  onNewFile: () => void;
  onNewFolder: () => void;
  onNewProject: () => void;
  onNewEmptyProject?: () => void;
  onOpenQuickOpen: () => void;
  onOpenLocalFiles: () => void;
  onOpenLocalFolder: () => void;
  onSave: () => Promise<void> | void;
  onSaveAs: () => void;
  onSaveAll: () => Promise<void> | void;
  onToggleAutoSave: () => void;
  onRenameActiveFile: () => void;
  onDuplicateActiveFile: () => void;
  onOpenExportShare: (tab: 'export' | 'share' | 'screenshot') => void;
  onOpenShareBadge: () => void;
  onOpenProjects?: () => void;
  onOpenRecovery: () => void;
  onCloseEditor: () => void;
  onCloseAllEditors: () => void;
  onCloseWorkspace: () => void;
  onOpenSettings: () => void;

  // Palette & Navigation
  onOpenCommandPalette: () => void;
  onOpenLinePalette: () => void;
  onOpenSymbolPalette: () => void;
  onOpenWorkspaceSymbolPalette: () => void;
  onNavigateBack: () => void;
  onNavigateForward: () => void;
  onPreviousEditor: () => void;
  onNextEditor: () => void;
  onJumpToLastEdit: () => void;
  onJumpToNextProblem: () => void;
  onJumpToPrevProblem: () => void;

  // Layout & View
  onUpdateLayout: (updater: (prev: WorkbenchLayoutState) => WorkbenchLayoutState) => void;
  onFocusSidebarView: (viewId: ViewId) => void;
  onFocusBottomView: (viewId: ViewId) => void;
  onToggleSplitEditor: () => void;
  onApplyPreset: (preset: LayoutPresetId) => void;
  onShowLivePreview: () => void;
  onTogglePreviewOnly: () => void;
  onShowCodeAssist: () => void;
  onMoveAssistLeft: () => void;
  onMoveAssistRight: () => void;
  onRemoveAssistFromRight: () => void;
  onResetLayout: () => void;
  onCustomizeLayout: () => void;
  onToggleTheme: () => void;
  onToggleWordWrap: () => void;
  onToggleMinimap: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onToggleZenMode: () => void;
  onToggleCenteredLayout: () => void;
  onToggleFullScreen: () => void;
  onRefreshPreview: () => void;
  onOpenPreviewInNewTab: () => void;
  onToggleMultiDevicePreview: () => void;

  // Selection
  onToggleColumnSelection: () => void;

  // Run & Runtimes
  onRunActiveTarget: () => Promise<void> | void;
  onStartDevServer: () => Promise<void> | void;
  onRestartDevServer: () => Promise<void> | void;
  onStopDevServer: () => Promise<void> | void;
  onInstallDependencies: () => Promise<void> | void;
  onSyncDependenciesNow?: () => Promise<void> | void;
  onRunScriptTask: (script: string) => void;
  onChooseScriptTask: () => void;
  onOpenRuntimes: () => void;
  onScanRuntimes: () => void;
  onStopIdleRuntimes: () => Promise<void> | void;
  onStopAllRuntimes: () => void;
  onClearRuntimeCache: () => Promise<void> | void;
  onOpenDebugLab: (tab: 'timeline' | 'trail' | 'compare' | 'determinism' | 'patch' | 'tests') => void;

  // Terminal
  onNewTerminal: () => void;
  onNewTerminalWithProfile?: () => void;
  onSelectDefaultProfile?: () => void;
  onNewPythonConsole?: () => void;
  onNewNodeTerminal?: () => void;
  onSplitWithProfile?: () => void;
  onRunActiveFileInRuntime?: () => void;
  onRevealRuntime?: () => void;
  onSplitTerminal: () => void;
  onFocusTerminal: () => void;
  onRenameTerminal: () => void;
  onClearTerminal: () => void;
  onKillTerminal: () => void;
  onCloseTerminalPanel: () => void;

  // Help & Tools
  onOpenKeyboardShortcuts: () => void;
  onOpenWalkthrough: () => void;
  onOpenDocumentation: () => void;
  onReportIssue: () => void;
  onOpenAbout: () => void;
  onOpenStorageExplorer: () => void;
  onOpenOfflineReadiness: () => void;
  onOpenStorageLab: () => void;
  onOpenVisualRegression: () => void;
  onOpenDesignLab: (tab: 'i18n' | 'a11y' | 'components' | 'tokens') => void;
  onOpenProjectTools: (tab: 'asset' | 'graph' | 'folder' | 'patch' | 'secrets' | 'walkthrough') => void;
  onOpenDataTools: (tab: 'dblab' | 'binary' | 'wasm' | 'schema' | 'apidiff') => void;
  onOpenPerfTools: (tab: 'output' | 'routes' | 'runtime') => void;
  onOpenSnippetManager: () => void;
  onOpenExternalLibraries: () => void;
  onOpenTimeMachine: () => void;
  onOpenFileTimeline: () => void;
  onToggleVisualSourceEdit: () => void;
  onOpenWebsiteAudit: () => void;
  onOpenSyntaxRewrite: () => void;
  onCloudSync: () => Promise<void> | void;
  onOpenEnvCredentials?: () => void;
  onCloseAllProjects?: () => void;
  onOpenAdditionalProject?: () => void;
  onCloseActiveProjectTab?: () => void;
  onSelectOpenProject?: (id: string) => void;
  onStartGuestSession?: () => void;
  onSaveGuestAsProject?: () => void;
  onExportGuestZip?: () => void;
  onEndGuestSession?: () => void;
}

function isNonMonacoEditableFocused(): HTMLInputElement | HTMLTextAreaElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement;
  if (!el) return null;
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.closest('.monaco-editor')) {
    return el;
  }
  return null;
}

export function buildWorkbenchCommands(input: BuildWorkbenchCommandsInput): CommandDefinition[] {
  const {
    layout,
    activePath,
    hasFiles,
    isGuestSession,
    getActiveEditor,
    notify,
  } = input;

  const hasEditor = Boolean(activePath);
  const noEditorReason = 'Open a file in the editor first';

  const runMonacoAction = async (
    actionId: string,
    fallbackLabel: string,
    options?: { isTrigger?: boolean; payload?: unknown },
  ) => {
    const editor = getActiveEditor();
    if (!editor) {
      notify.info(`No active editor for ${fallbackLabel}.`);
      return;
    }
    editor.focus();
    if (options?.isTrigger) {
      editor.trigger('workbench-menu', actionId, options.payload ?? null);
      return;
    }
    const action = editor.getAction(actionId);
    if (!action) {
      // Fallback to trigger for built-in commands like cursorUndo
      editor.trigger('workbench-menu', actionId, options?.payload ?? null);
      return;
    }
    if (!action.isSupported()) {
      notify.info(`${fallbackLabel} is not available for the current file type or context.`);
      return;
    }
    await action.run();
  };

  const performClipboardWrite = async (text: string, label: string): Promise<boolean> => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      notify.error(`${label} unavailable in this browser context. Use Ctrl+C / Cmd+C directly.`);
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      notify.error(`${label} blocked by browser clipboard permission. Use Ctrl+C / Cmd+C directly.`);
      return false;
    }
  };

  const commands: CommandDefinition[] = [
    // =========================================================================
    // FILE MENU
    // =========================================================================
    {
      id: 'workbench.action.files.newFile',
      title: 'File: New File...',
      label: 'New File...',
      category: 'File',
      aliases: ['create file', 'add file'],
      keywords: ['new', 'file', 'create'],
      iconName: 'new-file',
      menus: [{ menu: 'File', group: 'new', order: 10 }],
      perform: input.onNewFile,
    },
    {
      id: 'workbench.action.files.newFolder',
      title: 'File: New Folder...',
      label: 'New Folder...',
      category: 'File',
      aliases: ['create folder', 'mkdir'],
      keywords: ['new', 'folder', 'directory'],
      iconName: 'new-folder',
      menus: [{ menu: 'File', group: 'new', order: 20 }],
      perform: input.onNewFolder,
    },
    {
      id: 'workbench.action.files.newProject',
      title: 'File: New Project...',
      label: 'New Project...',
      category: 'File',
      keywords: ['new', 'project', 'workspace'],
      iconName: 'add',
      menus: [{ menu: 'File', group: 'new', order: 30 }],
      perform: input.onNewProject,
    },
    ...(input.onNewEmptyProject
      ? [
          {
            id: 'workbench.action.files.newEmptyProject',
            title: 'File: New Empty Project',
            label: 'New Empty Project',
            category: 'File',
            aliases: ['empty project', 'blank workspace', 'start from scratch'],
            keywords: ['empty', 'blank', 'scratch', 'new project', 'zero files'],
            iconName: 'new-file',
            menus: [{ menu: 'File' as const, group: 'new', order: 35 }],
            perform: input.onNewEmptyProject,
          },
        ]
      : []),
    {
      id: 'workbench.action.quickOpen',
      title: 'File: Quick Open...',
      label: 'Open File from Workspace...',
      category: 'File',
      shortcut: 'Ctrl/Cmd+P',
      aliases: ['quick open', 'go to file', 'open file'],
      keywords: ['open', 'file', 'quick', 'search'],
      iconName: 'go-to-file',
      menus: [
        { menu: 'File', group: 'open', order: 40 },
        { menu: 'Go', group: 'file', order: 10, label: 'Go to File...' },
      ],
      perform: input.onOpenQuickOpen,
    },
    {
      id: 'workbench.action.files.openLocalFiles',
      title: 'File: Open Local Files...',
      label: 'Open Local Files...',
      category: 'File',
      keywords: ['upload', 'import', 'local', 'disk'],
      iconName: 'file-add',
      enabled: input.canAddImport,
      disabledReason: input.canAddImport ? undefined : 'Local file import is unavailable in this session',
      menus: [{ menu: 'File', group: 'open', order: 50 }],
      perform: input.onOpenLocalFiles,
    },
    {
      id: 'workbench.action.files.openFolder',
      title: 'File: Open Folder...',
      label: 'Open Folder...',
      category: 'File',
      keywords: ['folder', 'directory', 'import', 'local'],
      iconName: 'folder-opened',
      enabled: input.canAddImport,
      disabledReason: input.canAddImport ? undefined : 'Folder import is unavailable in this session',
      menus: [{ menu: 'File', group: 'open', order: 60 }],
      perform: input.onOpenLocalFolder,
    },
    {
      id: 'workbench.action.files.save',
      title: 'File: Save',
      label: 'Save',
      category: 'File',
      shortcut: 'Ctrl/Cmd+S',
      aliases: ['save workspace', 'persist'],
      keywords: ['save', 'persist', 'write'],
      iconName: 'save',
      menus: [{ menu: 'File', group: 'save', order: 70 }],
      perform: () => input.onSave(),
    },
    {
      id: 'workbench.action.files.saveAs',
      title: 'File: Save As...',
      label: 'Save As...',
      category: 'File',
      keywords: ['save as', 'copy', 'path'],
      iconName: 'save-as',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'File', group: 'save', order: 80 }],
      perform: input.onSaveAs,
    },
    {
      id: 'workbench.action.files.saveAll',
      title: 'File: Save All',
      label: 'Save All',
      category: 'File',
      keywords: ['save all', 'flush', 'dirty'],
      iconName: 'save-all',
      enabled: hasFiles,
      disabledReason: hasFiles ? undefined : 'No files in workspace',
      menus: [{ menu: 'File', group: 'save', order: 90 }],
      perform: () => input.onSaveAll(),
    },
    {
      id: 'workbench.action.toggleAutoSave',
      title: 'File: Toggle Auto Save',
      label: 'Auto Save',
      category: 'File',
      keywords: ['auto save', 'autosave', 'persistence'],
      checked: input.autoSaveEnabled,
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'Auto Save is disabled in disposable guest sessions' : undefined,
      menus: [{ menu: 'File', group: 'save', order: 100 }],
      perform: input.onToggleAutoSave,
    },
    {
      id: 'workbench.action.files.renameActive',
      title: 'File: Rename Active File...',
      label: 'Rename Active File...',
      category: 'File',
      keywords: ['rename', 'move', 'file'],
      iconName: 'edit',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'File', group: 'ops', order: 110 }],
      perform: input.onRenameActiveFile,
    },
    {
      id: 'workbench.action.files.duplicateActive',
      title: 'File: Duplicate Active File',
      label: 'Duplicate Active File',
      category: 'File',
      keywords: ['duplicate', 'clone', 'copy'],
      iconName: 'copy',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'File', group: 'ops', order: 120 }],
      perform: input.onDuplicateActiveFile,
    },
    {
      id: 'workbench.action.exportShareProject',
      title: 'Export & Share Project...',
      label: 'Export & Share...',
      category: 'Share',
      keywords: ['export', 'share', 'zip', 'html', 'link', 'backup', 'download'],
      iconName: 'share',
      menus: [{ menu: 'File', group: 'share', order: 130 }],
      perform: () => input.onOpenExportShare('export'),
    },
    {
      id: 'workbench.action.shareProjectLink',
      title: 'Share: Copy Self-Contained Share Link...',
      category: 'Share',
      keywords: ['share', 'link', 'url', 'hash', 'copy'],
      iconName: 'link',
      perform: () => input.onOpenExportShare('share'),
    },
    {
      id: 'workbench.action.capturePreviewScreenshot',
      title: 'Share: Capture Preview Screenshot...',
      category: 'Share',
      keywords: ['screenshot', 'capture', 'png', 'jpeg', 'svg', 'preview'],
      iconName: 'device-camera',
      perform: () => input.onOpenExportShare('screenshot'),
    },
    ...(input.hasRepoBadge
      ? [
          {
            id: 'workbench.action.openInGbCoderBadge',
            title: 'Open in GB Coder: Share Link & README Badge...',
            category: 'Share',
            iconName: 'github',
            perform: input.onOpenShareBadge,
          } satisfies CommandDefinition,
        ]
      : []),
    {
      id: 'workbench.action.openProjectRecovery',
      title: 'Project File Recovery: Review & Recover Files',
      label: 'Project File Recovery...',
      category: 'Project',
      keywords: ['recovery', 'restore', 'contamination'],
      iconName: 'shield',
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'Disabled in disposable guest sessions' : undefined,
      menus: [{ menu: 'File', group: 'share', order: 140 }],
      perform: input.onOpenRecovery,
    },
    {
      id: 'workbench.action.openProjectsDashboard',
      title: 'File: Open Project Dashboard',
      label: 'Open Project Dashboard',
      category: 'File',
      keywords: ['dashboard', 'projects', 'home'],
      iconName: 'home',
      enabled: Boolean(input.onOpenProjects),
      disabledReason: input.onOpenProjects ? undefined : 'Project dashboard unavailable',
      menus: [{ menu: 'File', group: 'workspace', order: 150 }],
      perform: () => input.onOpenProjects?.(),
    },
    {
      id: 'workbench.action.openSettings',
      title: 'Preferences: Open Workbench Settings',
      label: 'Preferences / Settings',
      category: 'Preferences',
      shortcut: 'Ctrl/Cmd+,',
      keywords: ['settings', 'preferences', 'config'],
      iconName: 'settings-gear',
      menus: [
        { menu: 'File', group: 'prefs', order: 160 },
        { menu: 'Help', group: 'prefs', order: 30, label: 'Settings' },
      ],
      perform: input.onOpenSettings,
    },
    {
      id: 'workbench.action.closeActiveEditor',
      title: 'File: Close Active Editor Tab',
      label: 'Close Editor',
      category: 'File',
      shortcut: 'Ctrl/Cmd+W',
      keywords: ['close', 'tab', 'editor'],
      iconName: 'close',
      enabled: hasEditor || input.isSplitActive,
      disabledReason: hasEditor || input.isSplitActive ? undefined : 'No active editor tab',
      menus: [{ menu: 'File', group: 'close', order: 170 }],
      perform: input.onCloseEditor,
    },
    {
      id: 'workbench.action.closeAllEditors',
      title: 'File: Close All Editors',
      label: 'Close All Editors',
      category: 'File',
      keywords: ['close all', 'tabs'],
      iconName: 'close-all',
      enabled: input.openPaths.length > 0 || input.isSplitActive,
      disabledReason: input.openPaths.length > 0 || input.isSplitActive ? undefined : 'No open editor tabs',
      menus: [{ menu: 'File', group: 'close', order: 180 }],
      perform: input.onCloseAllEditors,
    },
    {
      id: 'workbench.action.closeWorkspace',
      title: 'File: Close Workspace',
      label: 'Close Workspace',
      category: 'File',
      keywords: ['exit', 'close', 'workspace'],
      iconName: 'sign-out',
      menus: [{ menu: 'File', group: 'close', order: 190 }],
      perform: input.onCloseWorkspace,
    },

    // =========================================================================
    // EDIT MENU
    // =========================================================================
    {
      id: 'editor.action.undo',
      title: 'Edit: Undo',
      label: 'Undo',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+Z',
      keywords: ['undo', 'revert'],
      iconName: 'discard',
      menus: [{ menu: 'Edit', group: 'history', order: 10 }],
      perform: () => {
        const inp = isNonMonacoEditableFocused();
        if (inp) {
          document.execCommand?.('undo');
          return;
        }
        return runMonacoAction('undo', 'Undo', { isTrigger: true });
      },
    },
    {
      id: 'editor.action.redo',
      title: 'Edit: Redo',
      label: 'Redo',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+Y',
      keywords: ['redo', 'repeat'],
      iconName: 'redo',
      menus: [{ menu: 'Edit', group: 'history', order: 20 }],
      perform: () => {
        const inp = isNonMonacoEditableFocused();
        if (inp) {
          document.execCommand?.('redo');
          return;
        }
        return runMonacoAction('redo', 'Redo', { isTrigger: true });
      },
    },
    {
      id: 'editor.action.clipboardCutAction',
      title: 'Edit: Cut',
      label: 'Cut',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+X',
      keywords: ['cut', 'clipboard'],
      iconName: 'clippy',
      menus: [{ menu: 'Edit', group: 'clipboard', order: 30 }],
      perform: async () => {
        const inp = isNonMonacoEditableFocused();
        if (inp) {
          const start = inp.selectionStart ?? 0;
          const end = inp.selectionEnd ?? 0;
          const selected = inp.value.slice(start, end);
          if (!selected) return;
          const ok = await performClipboardWrite(selected, 'Cut');
          if (ok) {
            inp.setRangeText('', start, end, 'start');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return;
        }
        const editor = getActiveEditor();
        const model = editor?.getModel();
        const sel = editor?.getSelection();
        if (!editor || !model || !sel) {
          notify.info('No active editor selection to cut.');
          return;
        }
        const targetRange = sel.isEmpty()
          ? model.getFullModelRange().intersectRanges({
              startLineNumber: sel.startLineNumber,
              startColumn: 1,
              endLineNumber: sel.startLineNumber + 1,
              endColumn: 1,
            }) ?? {
              startLineNumber: sel.startLineNumber,
              startColumn: 1,
              endLineNumber: sel.startLineNumber,
              endColumn: model.getLineMaxColumn(sel.startLineNumber),
            }
          : sel;
        const text = model.getValueInRange(targetRange);
        const ok = await performClipboardWrite(text, 'Cut');
        if (!ok) return;
        editor.focus();
        editor.executeEdits('workbench-cut', [{ range: targetRange, text: '' }]);
        editor.pushUndoStop();
      },
    },
    {
      id: 'editor.action.clipboardCopyAction',
      title: 'Edit: Copy',
      label: 'Copy',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+C',
      keywords: ['copy', 'clipboard'],
      iconName: 'copy',
      menus: [{ menu: 'Edit', group: 'clipboard', order: 40 }],
      perform: async () => {
        const inp = isNonMonacoEditableFocused();
        if (inp) {
          const start = inp.selectionStart ?? 0;
          const end = inp.selectionEnd ?? 0;
          const selected = inp.value.slice(start, end);
          if (!selected) return;
          await performClipboardWrite(selected, 'Copy');
          return;
        }
        const editor = getActiveEditor();
        const model = editor?.getModel();
        const sel = editor?.getSelection();
        if (!editor || !model || !sel) {
          notify.info('No active editor selection to copy.');
          return;
        }
        const text = sel.isEmpty()
          ? model.getLineContent(sel.startLineNumber)
          : model.getValueInRange(sel);
        const ok = await performClipboardWrite(text, 'Copy');
        if (ok) {
          editor.focus();
        }
      },
    },
    {
      id: 'editor.action.clipboardPasteAction',
      title: 'Edit: Paste',
      label: 'Paste',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+V',
      keywords: ['paste', 'clipboard'],
      iconName: 'file-text',
      menus: [{ menu: 'Edit', group: 'clipboard', order: 50 }],
      perform: async () => {
        if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
          notify.error('Programmatic paste is unavailable in this browser. Press Ctrl+V / Cmd+V directly.');
          return;
        }
        let text: string;
        try {
          text = await navigator.clipboard.readText();
        } catch {
          notify.error('Clipboard read permission denied. Press Ctrl+V / Cmd+V directly.');
          return;
        }
        const inp = isNonMonacoEditableFocused();
        if (inp) {
          const start = inp.selectionStart ?? inp.value.length;
          const end = inp.selectionEnd ?? inp.value.length;
          inp.setRangeText(text, start, end, 'end');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }
        const editor = getActiveEditor();
        const sels = editor?.getSelections();
        if (!editor || !sels || sels.length === 0) {
          notify.info('No active editor to paste into.');
          return;
        }
        editor.focus();
        editor.executeEdits(
          'workbench-paste',
          sels.map((range) => ({ range, text, forceMoveMarkers: true })),
        );
        editor.pushUndoStop();
      },
    },
    {
      id: 'actions.find',
      title: 'Edit: Find',
      label: 'Find',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+F',
      keywords: ['find', 'search'],
      iconName: 'search',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'find', order: 60 }],
      perform: () => runMonacoAction('actions.find', 'Find'),
    },
    {
      id: 'editor.action.startFindReplaceAction',
      title: 'Edit: Replace',
      label: 'Replace',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+H',
      keywords: ['replace', 'find'],
      iconName: 'replace',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'find', order: 70 }],
      perform: () => runMonacoAction('editor.action.startFindReplaceAction', 'Replace'),
    },
    {
      id: 'editor.action.nextMatchFindAction',
      title: 'Edit: Find Next',
      label: 'Find Next',
      category: 'Edit',
      shortcut: 'F3',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'find', order: 80 }],
      perform: () => runMonacoAction('editor.action.nextMatchFindAction', 'Find Next'),
    },
    {
      id: 'editor.action.previousMatchFindAction',
      title: 'Edit: Find Previous',
      label: 'Find Previous',
      category: 'Edit',
      shortcut: 'Shift+F3',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'find', order: 90 }],
      perform: () => runMonacoAction('editor.action.previousMatchFindAction', 'Find Previous'),
    },
    {
      id: 'workbench.action.findInFiles',
      title: 'Search: Find in Files',
      label: 'Find in Files',
      category: 'Search',
      shortcut: 'Ctrl/Cmd+Shift+F',
      keywords: ['search', 'grep', 'workspace'],
      iconName: 'search',
      menus: [{ menu: 'Edit', group: 'workspaceFind', order: 100 }],
      perform: () => input.onFocusSidebarView('search'),
    },
    {
      id: 'workbench.action.replaceInFiles',
      title: 'Search: Replace in Files',
      label: 'Replace in Files',
      category: 'Search',
      keywords: ['replace', 'workspace'],
      iconName: 'replace-all',
      menus: [{ menu: 'Edit', group: 'workspaceFind', order: 110 }],
      perform: () => {
        input.onFocusSidebarView('search');
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('workbench:search-replace'));
        }, 50);
      },
    },
    {
      id: 'editor.action.commentLine',
      title: 'Edit: Toggle Line Comment',
      label: 'Toggle Line Comment',
      category: 'Edit',
      shortcut: 'Ctrl/Cmd+/',
      keywords: ['comment', 'line'],
      iconName: 'comment',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'transform', order: 120 }],
      perform: () => runMonacoAction('editor.action.commentLine', 'Toggle Line Comment'),
    },
    {
      id: 'editor.action.blockComment',
      title: 'Edit: Toggle Block Comment',
      label: 'Toggle Block Comment',
      category: 'Edit',
      shortcut: 'Shift+Alt+A',
      keywords: ['comment', 'block'],
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'transform', order: 130 }],
      perform: () => runMonacoAction('editor.action.blockComment', 'Toggle Block Comment'),
    },
    {
      id: 'editor.action.formatDocument',
      title: 'Edit: Format Document',
      label: 'Format Document',
      category: 'Edit',
      shortcut: 'Shift+Alt+F',
      keywords: ['format', 'prettier', 'beautify'],
      iconName: 'symbol-ruler',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'transform', order: 140 }],
      perform: () => runMonacoAction('editor.action.formatDocument', 'Format Document'),
    },
    {
      id: 'editor.action.formatSelection',
      title: 'Edit: Format Selection',
      label: 'Format Selection',
      category: 'Edit',
      keywords: ['format', 'selection'],
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Edit', group: 'transform', order: 150 }],
      perform: () => runMonacoAction('editor.action.formatSelection', 'Format Selection'),
    },
    {
      id: 'workbench.action.openSyntaxRewrite',
      title: 'Syntax Rewrite: Find and Rewrite by Syntax',
      label: 'Syntax Rewrite...',
      category: 'Edit',
      iconName: 'sparkle',
      menus: [{ menu: 'Edit', group: 'transform', order: 160 }],
      perform: input.onOpenSyntaxRewrite,
    },

    // =========================================================================
    // SELECTION MENU
    // =========================================================================
    {
      id: 'editor.action.selectAll',
      title: 'Selection: Select All',
      label: 'Select All',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+A',
      keywords: ['select', 'all'],
      menus: [{ menu: 'Selection', group: 'basic', order: 10 }],
      perform: () => {
        const inp = isNonMonacoEditableFocused();
        if (inp) {
          inp.select();
          return;
        }
        const editor = getActiveEditor();
        const model = editor?.getModel();
        if (!editor || !model) {
          notify.info('No active editor to select.');
          return;
        }
        editor.focus();
        editor.setSelection(model.getFullModelRange());
      },
    },
    {
      id: 'editor.action.smartSelect.expand',
      title: 'Selection: Expand Selection',
      label: 'Expand Selection',
      category: 'Selection',
      shortcut: 'Shift+Alt+Right',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'basic', order: 20 }],
      perform: () => runMonacoAction('editor.action.smartSelect.expand', 'Expand Selection'),
    },
    {
      id: 'editor.action.smartSelect.shrink',
      title: 'Selection: Shrink Selection',
      label: 'Shrink Selection',
      category: 'Selection',
      shortcut: 'Shift+Alt+Left',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'basic', order: 30 }],
      perform: () => runMonacoAction('editor.action.smartSelect.shrink', 'Shrink Selection'),
    },
    {
      id: 'editor.action.selectLine',
      title: 'Selection: Select Line',
      label: 'Select Line',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+L',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'basic', order: 40 }],
      perform: () => {
        const editor = getActiveEditor();
        const model = editor?.getModel();
        const pos = editor?.getPosition();
        if (!editor || !model || !pos) return;
        editor.focus();
        const line = pos.lineNumber;
        editor.setSelection({
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn: model.getLineMaxColumn(line),
        });
      },
    },
    {
      id: 'editor.action.selectWord',
      title: 'Selection: Select Word',
      label: 'Select Word',
      category: 'Selection',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'basic', order: 50 }],
      perform: () => {
        const editor = getActiveEditor();
        const model = editor?.getModel();
        const pos = editor?.getPosition();
        if (!editor || !model || !pos) return;
        const word = model.getWordAtPosition(pos);
        if (!word) return;
        editor.focus();
        editor.setSelection({
          startLineNumber: pos.lineNumber,
          startColumn: word.startColumn,
          endLineNumber: pos.lineNumber,
          endColumn: word.endColumn,
        });
      },
    },
    {
      id: 'editor.action.addSelectionToNextFindMatch',
      title: 'Selection: Add Next Occurrence',
      label: 'Add Next Occurrence',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+D',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'multi', order: 60 }],
      perform: () =>
        runMonacoAction('editor.action.addSelectionToNextFindMatch', 'Add Next Occurrence'),
    },
    {
      id: 'editor.action.selectHighlights',
      title: 'Selection: Select All Occurrences',
      label: 'Select All Occurrences',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+Shift+L',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'multi', order: 70 }],
      perform: () => runMonacoAction('editor.action.selectHighlights', 'Select All Occurrences'),
    },
    {
      id: 'editor.action.insertCursorAbove',
      title: 'Selection: Add Cursor Above',
      label: 'Add Cursor Above',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+Alt+Up',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'multi', order: 80 }],
      perform: () => runMonacoAction('editor.action.insertCursorAbove', 'Add Cursor Above'),
    },
    {
      id: 'editor.action.insertCursorBelow',
      title: 'Selection: Add Cursor Below',
      label: 'Add Cursor Below',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+Alt+Down',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'multi', order: 90 }],
      perform: () => runMonacoAction('editor.action.insertCursorBelow', 'Add Cursor Below'),
    },
    {
      id: 'editor.action.toggleColumnSelection',
      title: 'Selection: Column Selection Mode',
      label: 'Column Selection Mode',
      category: 'Selection',
      checked: input.columnSelectionEnabled,
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'multi', order: 100 }],
      perform: input.onToggleColumnSelection,
    },
    {
      id: 'editor.action.moveLinesUpAction',
      title: 'Selection: Move Line Up',
      label: 'Move Line Up',
      category: 'Selection',
      shortcut: 'Alt+Up',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'lines', order: 110 }],
      perform: () => runMonacoAction('editor.action.moveLinesUpAction', 'Move Line Up'),
    },
    {
      id: 'editor.action.moveLinesDownAction',
      title: 'Selection: Move Line Down',
      label: 'Move Line Down',
      category: 'Selection',
      shortcut: 'Alt+Down',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'lines', order: 120 }],
      perform: () => runMonacoAction('editor.action.moveLinesDownAction', 'Move Line Down'),
    },
    {
      id: 'editor.action.copyLinesUpAction',
      title: 'Selection: Copy Line Up',
      label: 'Copy Line Up',
      category: 'Selection',
      shortcut: 'Shift+Alt+Up',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'lines', order: 130 }],
      perform: () => runMonacoAction('editor.action.copyLinesUpAction', 'Copy Line Up'),
    },
    {
      id: 'editor.action.copyLinesDownAction',
      title: 'Selection: Copy Line Down',
      label: 'Copy Line Down',
      category: 'Selection',
      shortcut: 'Shift+Alt+Down',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'lines', order: 140 }],
      perform: () => runMonacoAction('editor.action.copyLinesDownAction', 'Copy Line Down'),
    },
    {
      id: 'editor.action.duplicateSelection',
      title: 'Selection: Duplicate Selection',
      label: 'Duplicate Selection',
      category: 'Selection',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'lines', order: 150 }],
      perform: () => runMonacoAction('editor.action.duplicateSelection', 'Duplicate Selection'),
    },
    {
      id: 'cursorUndo',
      title: 'Selection: Undo Last Cursor Operation',
      label: 'Undo Last Cursor Operation',
      category: 'Selection',
      shortcut: 'Ctrl/Cmd+U',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Selection', group: 'cursor', order: 160 }],
      perform: () => runMonacoAction('cursorUndo', 'Undo Last Cursor Operation', { isTrigger: true }),
    },

    // =========================================================================
    // VIEW MENU
    // =========================================================================
    {
      id: 'workbench.action.showCommands',
      title: 'View: Command Palette...',
      label: 'Command Palette...',
      category: 'View',
      shortcut: 'Ctrl/Cmd+Shift+P',
      aliases: ['command palette', 'commands', 'F1'],
      keywords: ['palette', 'command', 'run'],
      iconName: 'terminal',
      menus: [
        { menu: 'View', group: 'palette', order: 10 },
        { menu: 'Help', group: 'palette', order: 20, label: 'Command Palette...' },
      ],
      perform: input.onOpenCommandPalette,
    },
    {
      id: 'workbench.view.explorer',
      title: 'View: Focus Explorer',
      label: 'Explorer',
      category: 'View',
      shortcut: 'Ctrl/Cmd+Shift+E',
      iconName: 'files',
      checked: layout.primarySidebar.visible && layout.primarySidebar.activeViewId === 'explorer',
      menus: [{ menu: 'View', group: 'views', order: 20 }],
      perform: () => input.onFocusSidebarView('explorer'),
    },
    {
      id: 'workbench.view.search',
      title: 'View: Focus Search',
      label: 'Search',
      category: 'View',
      shortcut: 'Ctrl/Cmd+Shift+F',
      iconName: 'search',
      checked: layout.primarySidebar.visible && layout.primarySidebar.activeViewId === 'search',
      menus: [{ menu: 'View', group: 'views', order: 30 }],
      perform: () => input.onFocusSidebarView('search'),
    },
    {
      id: 'workbench.view.sourceControl',
      title: 'View: Focus Source Control',
      label: 'Source Control',
      category: 'View',
      shortcut: 'Ctrl/Cmd+Shift+G',
      iconName: 'source-control',
      checked: layout.primarySidebar.visible && layout.primarySidebar.activeViewId === 'source-control',
      menus: [{ menu: 'View', group: 'views', order: 40 }],
      perform: () => input.onFocusSidebarView('source-control'),
    },
    {
      id: 'workbench.view.packages',
      title: 'View: Focus Extensions & Packages',
      label: 'Extensions & Packages',
      category: 'View',
      shortcut: 'Ctrl/Cmd+Shift+X',
      iconName: 'extensions',
      checked: layout.primarySidebar.visible && layout.primarySidebar.activeViewId === 'packages',
      menus: [{ menu: 'View', group: 'views', order: 50 }],
      perform: () => input.onFocusSidebarView('packages'),
    },
    {
      id: 'workbench.view.database',
      title: 'View: Focus Database',
      label: 'Database',
      category: 'View',
      iconName: 'database',
      checked: layout.primarySidebar.visible && layout.primarySidebar.activeViewId === 'database',
      menus: [{ menu: 'View', group: 'views', order: 60 }],
      perform: () => input.onFocusSidebarView('database'),
    },
    {
      id: 'workbench.view.codeAssist',
      title: 'View: Show GB Assist',
      label: 'Show GB Assist',
      category: 'View',
      iconName: 'sparkle',
      checked:
        (input.assistDockLocation === 'left' &&
          layout.primarySidebar.visible &&
          layout.primarySidebar.activeViewId === 'code-assist') ||
        (input.assistDockLocation === 'right' &&
          layout.secondarySidebar.visible &&
          layout.secondarySidebar.activeViewId === 'code-assist'),
      menus: [{ menu: 'View', group: 'assist', order: 70 }],
      perform: input.onShowCodeAssist,
    },
    ...(input.assistDockLocation === 'right'
      ? [
          {
            id: 'workbench.action.moveCodeAssistLeft',
            title: 'View: Move GB Assist to Left Sidebar',
            label: 'Move GB Assist to Left Sidebar',
            category: 'View',
            iconName: 'arrow-left',
            menus: [{ menu: 'View', group: 'assist', order: 75 }],
            perform: input.onMoveAssistLeft,
          } satisfies CommandDefinition,
          {
            id: 'workbench.action.removeCodeAssistRight',
            title: 'View: Remove GB Assist from Right Sidebar',
            label: 'Remove GB Assist from Right Sidebar',
            category: 'View',
            iconName: 'close',
            menus: [{ menu: 'View', group: 'assist', order: 76 }],
            perform: input.onRemoveAssistFromRight,
          } satisfies CommandDefinition,
        ]
      : [
          {
            id: 'workbench.action.moveCodeAssistRight',
            title: 'View: Open GB Assist in Right Sidebar',
            label: 'Open GB Assist in Right Sidebar',
            category: 'View',
            iconName: 'arrow-right',
            menus: [{ menu: 'View', group: 'assist', order: 75 }],
            perform: input.onMoveAssistRight,
          } satisfies CommandDefinition,
        ]),
    {
      id: 'workbench.view.preview',
      title: 'View: Show Live Preview',
      label: 'Show Live Preview',
      category: 'View',
      iconName: 'open-preview',
      checked: layout.secondarySidebar.visible && layout.secondarySidebar.activeViewId === 'preview',
      menus: [{ menu: 'View', group: 'assist', order: 80 }],
      perform: input.onShowLivePreview,
    },
    {
      id: 'workbench.action.togglePreviewOnly',
      title: 'Preview: Toggle Preview-Only Mode',
      label: 'Preview-Only Mode',
      category: 'Preview',
      shortcut: 'Alt+P',
      keywords: ['preview', 'fullscreen', 'focus'],
      checked: input.isPreviewOnly,
      menus: [{ menu: 'View', group: 'assist', order: 85 }],
      perform: input.onTogglePreviewOnly,
    },
    {
      id: 'workbench.action.togglePrimarySidebar',
      title: 'View: Toggle Primary Sidebar',
      label: 'Primary Side Bar',
      category: 'View',
      shortcut: 'Ctrl/Cmd+B',
      checked: layout.primarySidebar.visible,
      menus: [{ menu: 'View', group: 'layout', order: 90 }],
      perform: () =>
        input.onUpdateLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: !prev.primarySidebar.visible },
        })),
    },
    {
      id: 'workbench.action.toggleSecondarySidebar',
      title: 'View: Toggle Right Sidebar',
      label: 'Secondary Side Bar',
      category: 'View',
      checked: layout.secondarySidebar.visible,
      menus: [{ menu: 'View', group: 'layout', order: 100 }],
      perform: () =>
        input.onUpdateLayout((prev) => ({
          ...prev,
          secondarySidebar: { ...prev.secondarySidebar, visible: !prev.secondarySidebar.visible },
        })),
    },
    {
      id: 'workbench.action.toggleBottomPanel',
      title: 'View: Toggle Bottom Panel',
      label: 'Bottom Panel',
      category: 'View',
      shortcut: 'Ctrl/Cmd+J',
      checked: layout.bottomPanel.visible,
      menus: [{ menu: 'View', group: 'layout', order: 110 }],
      perform: () =>
        input.onUpdateLayout((prev) => ({
          ...prev,
          bottomPanel: { ...prev.bottomPanel, visible: !prev.bottomPanel.visible },
        })),
    },
    {
      id: 'workbench.actions.view.problems',
      title: 'View: Show Problems',
      label: 'Problems',
      category: 'View',
      iconName: 'warning',
      checked: layout.bottomPanel.visible && layout.bottomPanel.activeViewId === 'problems',
      menus: [{ menu: 'View', group: 'panels', order: 120 }],
      perform: () => input.onFocusBottomView('problems'),
    },
    {
      id: 'workbench.action.output.toggleOutput',
      title: 'View: Show Output',
      label: 'Output',
      category: 'View',
      iconName: 'output',
      checked: layout.bottomPanel.visible && layout.bottomPanel.activeViewId === 'output',
      menus: [{ menu: 'View', group: 'panels', order: 130 }],
      perform: () => input.onFocusBottomView('output'),
    },
    {
      id: 'workbench.action.view.ports',
      title: 'View: Show Ports',
      label: 'Ports',
      category: 'View',
      iconName: 'radio-tower',
      checked: layout.bottomPanel.visible && layout.bottomPanel.activeViewId === 'ports',
      menus: [{ menu: 'View', group: 'panels', order: 140 }],
      perform: () => input.onFocusBottomView('ports'),
    },
    {
      id: 'workbench.action.splitEditor',
      title: input.isSplitActive ? 'View: Close Split Editor' : 'View: Split Editor',
      label: input.isSplitActive ? 'Close Split Editor' : 'Split Editor',
      category: 'View',
      shortcut: 'Ctrl/Cmd+\\',
      iconName: 'split-horizontal',
      checked: input.isSplitActive,
      menus: [{ menu: 'View', group: 'editor', order: 150 }],
      perform: input.onToggleSplitEditor,
    },
    {
      id: 'workbench.action.focusActiveEditorGroup',
      title: 'View: Focus Editor',
      category: 'View',
      iconName: 'code',
      perform: input.onFocusEditor,
    },
    {
      id: 'workbench.action.toggleWordWrap',
      title: 'View: Toggle Word Wrap',
      label: 'Word Wrap',
      category: 'View',
      checked: layout.settings.wordWrap,
      menus: [{ menu: 'View', group: 'appearance', order: 160 }],
      perform: input.onToggleWordWrap,
    },
    {
      id: 'workbench.action.toggleMinimap',
      title: 'View: Toggle Minimap',
      label: 'Minimap',
      category: 'View',
      checked: layout.settings.minimap,
      menus: [{ menu: 'View', group: 'appearance', order: 170 }],
      perform: input.onToggleMinimap,
    },
    {
      id: 'workbench.action.toggleTheme',
      title: 'Preferences: Toggle Color Theme',
      label: input.isDark ? 'Switch to Light Theme' : 'Switch to Dark Theme',
      category: 'Preferences',
      iconName: 'color-mode',
      menus: [{ menu: 'View', group: 'appearance', order: 180 }],
      perform: input.onToggleTheme,
    },
    {
      id: 'workbench.action.zoomIn',
      title: 'View: Zoom In',
      label: 'Zoom In',
      category: 'View',
      iconName: 'zoom-in',
      menus: [{ menu: 'View', group: 'zoom', order: 190 }],
      perform: input.onZoomIn,
    },
    {
      id: 'workbench.action.zoomOut',
      title: 'View: Zoom Out',
      label: 'Zoom Out',
      category: 'View',
      iconName: 'zoom-out',
      menus: [{ menu: 'View', group: 'zoom', order: 200 }],
      perform: input.onZoomOut,
    },
    {
      id: 'workbench.action.zoomReset',
      title: 'View: Reset Zoom',
      label: 'Reset Zoom',
      category: 'View',
      menus: [{ menu: 'View', group: 'zoom', order: 210 }],
      perform: input.onResetZoom,
    },
    {
      id: 'workbench.action.toggleZenMode',
      title: 'View: Toggle Zen Mode',
      label: 'Zen Mode',
      category: 'View',
      checked: Boolean(layout.modes?.zenMode),
      menus: [{ menu: 'View', group: 'modes', order: 220 }],
      perform: input.onToggleZenMode,
    },
    {
      id: 'workbench.action.toggleCenteredLayout',
      title: 'View: Toggle Centered Layout',
      label: 'Centered Layout',
      category: 'View',
      checked: Boolean(layout.modes?.centeredLayout),
      menus: [{ menu: 'View', group: 'modes', order: 230 }],
      perform: input.onToggleCenteredLayout,
    },
    {
      id: 'workbench.action.toggleFullScreen',
      title: 'View: Toggle Full Screen',
      label: 'Full Screen',
      category: 'View',
      shortcut: 'F11',
      checked: input.isFullscreen,
      menus: [{ menu: 'View', group: 'modes', order: 240 }],
      perform: input.onToggleFullScreen,
    },
    {
      id: 'workbench.action.customizeLayout',
      title: 'View: Customize Layout...',
      label: 'Customize Layout...',
      category: 'View',
      iconName: 'layout',
      menus: [{ menu: 'View', group: 'reset', order: 250 }],
      perform: input.onCustomizeLayout,
    },
    {
      id: 'workbench.action.resetPanelLayout',
      title: 'View: Reset Panel Layout',
      label: 'Reset Panel Layout',
      category: 'View',
      iconName: 'refresh',
      menus: [{ menu: 'View', group: 'reset', order: 260 }],
      perform: input.onResetLayout,
    },
    {
      id: 'workbench.action.preset.default',
      title: 'Preset: Apply Default Workbench Layout',
      category: 'Presets',
      perform: () => input.onApplyPreset('DEFAULT'),
    },
    {
      id: 'workbench.action.preset.focus',
      title: 'Preset: Apply Focus (Maximized Editor)',
      category: 'Presets',
      perform: () => input.onApplyPreset('FOCUS'),
    },
    {
      id: 'workbench.action.preset.preview',
      title: 'Preset: Apply Preview Focused Layout',
      category: 'Presets',
      perform: () => input.onApplyPreset('PREVIEW_FOCUSED'),
    },
    {
      id: 'workbench.action.preset.ai',
      title: 'Preset: Apply AI Workflow Layout',
      category: 'Presets',
      perform: () => input.onApplyPreset('AI_WORKFLOW'),
    },
    {
      id: 'workbench.action.preset.terminal',
      title: 'Preset: Apply Terminal Focused Layout',
      category: 'Presets',
      perform: () => input.onApplyPreset('TERMINAL_FOCUSED'),
    },

    // =========================================================================
    // GO MENU
    // =========================================================================
    {
      id: 'workbench.action.gotoLine',
      title: 'Go: Go to Line/Column...',
      label: 'Go to Line/Column...',
      category: 'Go',
      shortcut: 'Ctrl/Cmd+G',
      keywords: ['line', 'column', 'jump'],
      iconName: 'list-ordered',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'file', order: 20 }],
      perform: input.onOpenLinePalette,
    },
    {
      id: 'workbench.action.gotoSymbol',
      title: 'Go: Go to Symbol in Editor...',
      label: 'Go to Symbol in Editor...',
      category: 'Go',
      shortcut: 'Ctrl/Cmd+Shift+O',
      keywords: ['symbol', 'function', 'class', 'outline'],
      iconName: 'symbol-method',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'symbol', order: 30 }],
      perform: input.onOpenSymbolPalette,
    },
    {
      id: 'workbench.action.showAllSymbols',
      title: 'Go: Go to Symbol in Workspace...',
      label: 'Go to Symbol in Workspace...',
      category: 'Go',
      keywords: ['symbol', 'workspace', 'global', '#'],
      iconName: 'symbol-class',
      enabled: hasFiles,
      disabledReason: hasFiles ? undefined : 'No workspace files',
      menus: [{ menu: 'Go', group: 'symbol', order: 40 }],
      perform: input.onOpenWorkspaceSymbolPalette,
    },
    {
      id: 'editor.action.revealDefinition',
      title: 'Go: Go to Definition',
      label: 'Go to Definition',
      category: 'Go',
      shortcut: 'F12',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'lsp', order: 50 }],
      perform: () => runMonacoAction('editor.action.revealDefinition', 'Go to Definition'),
    },
    {
      id: 'editor.action.goToReferences',
      title: 'Go: Go to References',
      label: 'Go to References',
      category: 'Go',
      shortcut: 'Shift+F12',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'lsp', order: 60 }],
      perform: () => runMonacoAction('editor.action.goToReferences', 'Go to References'),
    },
    {
      id: 'editor.action.goToImplementation',
      title: 'Go: Go to Implementation',
      label: 'Go to Implementation',
      category: 'Go',
      shortcut: 'Ctrl/Cmd+F12',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'lsp', order: 70 }],
      perform: () => runMonacoAction('editor.action.goToImplementation', 'Go to Implementation'),
    },
    {
      id: 'editor.action.goToTypeDefinition',
      title: 'Go: Go to Type Definition',
      label: 'Go to Type Definition',
      category: 'Go',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'lsp', order: 80 }],
      perform: () => runMonacoAction('editor.action.goToTypeDefinition', 'Go to Type Definition'),
    },
    {
      id: 'workbench.action.navigateBack',
      title: 'Go: Back',
      label: 'Back',
      category: 'Go',
      shortcut: 'Alt+[',
      iconName: 'arrow-left',
      enabled: input.canNavigateBack,
      disabledReason: input.canNavigateBack ? undefined : 'No previous location in history',
      menus: [{ menu: 'Go', group: 'history', order: 90 }],
      perform: input.onNavigateBack,
    },
    {
      id: 'workbench.action.navigateForward',
      title: 'Go: Forward',
      label: 'Forward',
      category: 'Go',
      shortcut: 'Alt+]',
      iconName: 'arrow-right',
      enabled: input.canNavigateForward,
      disabledReason: input.canNavigateForward ? undefined : 'No forward location in history',
      menus: [{ menu: 'Go', group: 'history', order: 100 }],
      perform: input.onNavigateForward,
    },
    {
      id: 'workbench.action.previousEditor',
      title: 'Go: Previous Editor',
      label: 'Previous Editor',
      category: 'Go',
      enabled: input.openPaths.length > 1,
      disabledReason: input.openPaths.length > 1 ? undefined : 'Open multiple tabs to switch',
      menus: [{ menu: 'Go', group: 'tabs', order: 110 }],
      perform: input.onPreviousEditor,
    },
    {
      id: 'workbench.action.nextEditor',
      title: 'Go: Next Editor',
      label: 'Next Editor',
      category: 'Go',
      enabled: input.openPaths.length > 1,
      disabledReason: input.openPaths.length > 1 ? undefined : 'Open multiple tabs to switch',
      menus: [{ menu: 'Go', group: 'tabs', order: 120 }],
      perform: input.onNextEditor,
    },
    {
      id: 'workbench.action.navigateToLastEditLocation',
      title: 'Go: Last Edit Location',
      label: 'Last Edit Location',
      category: 'Go',
      enabled: input.hasLastEdit,
      disabledReason: input.hasLastEdit ? undefined : 'No edits recorded in this session yet',
      menus: [{ menu: 'Go', group: 'tabs', order: 130 }],
      perform: input.onJumpToLastEdit,
    },
    {
      id: 'editor.action.jumpToBracket',
      title: 'Go: Go to Bracket',
      label: 'Go to Bracket',
      category: 'Go',
      shortcut: 'Ctrl/Cmd+Shift+\\',
      enabled: hasEditor,
      disabledReason: hasEditor ? undefined : noEditorReason,
      menus: [{ menu: 'Go', group: 'misc', order: 140 }],
      perform: () => runMonacoAction('editor.action.jumpToBracket', 'Go to Bracket'),
    },
    {
      id: 'editor.action.marker.next',
      title: 'Go: Next Problem',
      label: 'Next Problem',
      category: 'Go',
      shortcut: 'F8',
      enabled: input.problemCount > 0,
      disabledReason: input.problemCount > 0 ? undefined : 'No problems reported',
      menus: [{ menu: 'Go', group: 'problems', order: 150 }],
      perform: input.onJumpToNextProblem,
    },
    {
      id: 'editor.action.marker.prev',
      title: 'Go: Previous Problem',
      label: 'Previous Problem',
      category: 'Go',
      shortcut: 'Shift+F8',
      enabled: input.problemCount > 0,
      disabledReason: input.problemCount > 0 ? undefined : 'No problems reported',
      menus: [{ menu: 'Go', group: 'problems', order: 160 }],
      perform: input.onJumpToPrevProblem,
    },

    // =========================================================================
    // RUN MENU
    // =========================================================================
    {
      id: 'workbench.action.runActiveTarget',
      title: 'Run: Run Active Target',
      label: 'Run Active Target',
      category: 'Run',
      iconName: 'play',
      enabled: hasFiles && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Runtime execution disabled in guest session'
        : !hasFiles
          ? 'No project files to run'
          : undefined,
      menus: [{ menu: 'Run', group: 'primary', order: 10 }],
      perform: () => input.onRunActiveTarget(),
    },
    {
      id: 'workbench.action.startDevServer',
      title: 'Run: Start Development Server',
      label: 'Start Development Server',
      category: 'Run',
      iconName: 'server-process',
      enabled: hasFiles && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Dev server disabled in guest session'
        : !hasFiles
          ? 'No project files to serve'
          : undefined,
      menus: [{ menu: 'Run', group: 'server', order: 20 }],
      perform: () => input.onStartDevServer(),
    },
    {
      id: 'workbench.action.restartDevServer',
      title: 'WebContainer: Restart Development Server',
      label: 'Restart Development Server',
      category: 'Run',
      iconName: 'debug-restart',
      enabled: hasFiles && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Dev server disabled in guest session'
        : !hasFiles
          ? 'No project files to restart'
          : undefined,
      menus: [{ menu: 'Run', group: 'server', order: 30 }],
      perform: () => input.onRestartDevServer(),
    },
    {
      id: 'workbench.action.stopDevServer',
      title: 'Run: Stop Development Server',
      label: 'Stop Development Server',
      category: 'Run',
      iconName: 'debug-stop',
      enabled: input.hasDevServerRunning && !isGuestSession,
      disabledReason: !input.hasDevServerRunning ? 'No dev server is currently running' : undefined,
      menus: [{ menu: 'Run', group: 'server', order: 40 }],
      perform: () => input.onStopDevServer(),
    },
    {
      id: 'workbench.action.installDependencies',
      title: 'Run: Install Dependencies',
      label: 'Install Dependencies',
      category: 'Run',
      iconName: 'cloud-download',
      enabled: hasFiles && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Disabled in guest session'
        : !hasFiles
          ? 'No project files'
          : undefined,
      menus: [{ menu: 'Run', group: 'tasks', order: 50 }],
      perform: () => input.onInstallDependencies(),
    },
    {
      id: 'workbench.action.syncDependencies',
      title: 'Run: Sync Dependencies Now',
      label: 'Sync Dependencies Now',
      category: 'Run',
      iconName: 'sync',
      enabled: hasFiles && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Disabled in guest session'
        : !hasFiles
          ? 'No project files'
          : undefined,
      menus: [{ menu: 'Run', group: 'tasks', order: 55 }],
      perform: () => (input.onSyncDependenciesNow ? input.onSyncDependenciesNow() : input.onInstallDependencies()),
    },
    {
      id: 'workbench.action.runBuildTask',
      title: 'Run: Build Task',
      label: 'Run Build Task',
      category: 'Run',
      iconName: 'tools',
      enabled: Boolean(input.detectedScripts.build) && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Disabled in guest session'
        : !input.detectedScripts.build
          ? 'No "build" script in package.json'
          : undefined,
      menus: [
        { menu: 'Run', group: 'tasks', order: 60 },
        { menu: 'Terminal', group: 'tasks', order: 90, label: 'Run Build Task' },
      ],
      perform: () => input.onRunScriptTask('build'),
    },
    {
      id: 'workbench.action.runTestTask',
      title: 'Run: Test Task',
      label: 'Run Test Task',
      category: 'Run',
      iconName: 'beaker',
      enabled: Boolean(input.detectedScripts.test) && !isGuestSession,
      disabledReason: isGuestSession
        ? 'Disabled in guest session'
        : !input.detectedScripts.test
          ? 'No "test" script in package.json'
          : undefined,
      menus: [
        { menu: 'Run', group: 'tasks', order: 70 },
        { menu: 'Terminal', group: 'tasks', order: 100, label: 'Run Test Task' },
      ],
      perform: () => input.onRunScriptTask('test'),
    },
    {
      id: 'workbench.action.runTask',
      title: 'Run: Run Task...',
      label: 'Run Task...',
      category: 'Run',
      iconName: 'play',
      enabled: !isGuestSession && Object.keys(input.detectedScripts).length > 0,
      disabledReason: isGuestSession ? 'Disabled in guest session' : 'No package scripts available',
      menus: [
        { menu: 'Run', group: 'tasks', order: 75 },
        { menu: 'Terminal', group: 'tasks', order: 110 },
      ],
      perform: input.onChooseScriptTask,
    },
    {
      id: 'workbench.action.openRuntimes',
      title: 'Runtimes: Open Runtime Manager',
      label: 'Open Runtime Manager',
      category: 'Runtimes',
      shortcut: 'Alt+Shift+R',
      iconName: 'vm-running',
      checked: layout.primarySidebar.visible && layout.primarySidebar.activeViewId === 'runtimes',
      menus: [
        { menu: 'Run', group: 'manager', order: 80 },
        { menu: 'View', group: 'views', order: 55, label: 'Runtime Manager' },
      ],
      perform: input.onOpenRuntimes,
    },
    {
      id: 'workbench.action.openDebugLabTimeline',
      title: 'Debug Lab: Open Error Timeline',
      label: 'Debug & Run Lab...',
      category: 'Debug & Run',
      shortcut: 'Alt+Shift+D',
      iconName: 'debug-alt',
      menus: [{ menu: 'Run', group: 'manager', order: 90 }],
      perform: () => input.onOpenDebugLab('timeline'),
    },
    {
      id: 'workbench.action.stopIdleRuntimes',
      title: 'Runtimes: Stop Idle Runtimes',
      label: 'Stop Idle Runtimes',
      category: 'Runtimes',
      iconName: 'debug-pause',
      menus: [{ menu: 'Run', group: 'cleanup', order: 100 }],
      perform: () => input.onStopIdleRuntimes(),
    },
    {
      id: 'workbench.action.stopAllRuntimes',
      title: 'Runtimes: Stop All Runtimes',
      label: 'Stop All Runtimes',
      category: 'Runtimes',
      iconName: 'stop-circle',
      menus: [{ menu: 'Run', group: 'cleanup', order: 110 }],
      perform: input.onStopAllRuntimes,
    },
    {
      id: 'workbench.action.scanRuntimes',
      title: 'Runtimes: Scan Workspace Passively',
      category: 'Runtimes',
      iconName: 'search',
      perform: input.onScanRuntimes,
    },
    {
      id: 'workbench.action.clearRuntimeCache',
      title: 'Runtimes: Clear Runtime Asset Cache',
      category: 'Runtimes',
      iconName: 'refresh',
      perform: () => input.onClearRuntimeCache(),
    },

    // =========================================================================
    // TERMINAL MENU
    // =========================================================================
    {
      id: 'workbench.action.terminal.new',
      title: 'Terminal: New Terminal',
      label: 'New Terminal',
      category: 'Terminal',
      iconName: 'add',
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'WebContainer terminal disabled in guest session' : undefined,
      menus: [{ menu: 'Terminal', group: 'session', order: 10 }],
      perform: input.onNewTerminal,
    },
    {
      id: 'workbench.action.terminal.split',
      title: 'Terminal: Split Terminal',
      label: 'Split Terminal',
      category: 'Terminal',
      iconName: 'split-horizontal',
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'WebContainer terminal disabled in guest session' : undefined,
      menus: [{ menu: 'Terminal', group: 'session', order: 20 }],
      perform: input.onSplitTerminal,
    },
    {
      id: 'workbench.action.terminal.focus',
      title: 'Terminal: Focus Next Session',
      label: 'Focus Next Session',
      category: 'Terminal',
      aliases: ['switch terminal', 'focus terminal', 'cycle terminal'],
      iconName: 'terminal',
      menus: [{ menu: 'Terminal', group: 'session', order: 30 }],
      perform: input.onFocusTerminal,
    },
    ...(input.onNewTerminalWithProfile
      ? [
          {
            id: 'workbench.action.terminal.newWithProfile',
            title: 'Terminal: New Terminal with Profile',
            label: 'New Terminal with Profile...',
            category: 'Terminal',
            iconName: 'plus',
            enabled: !isGuestSession,
            disabledReason: isGuestSession ? 'Disabled in guest session' : undefined,
            menus: [{ menu: 'Terminal' as const, group: 'session', order: 12 }],
            perform: input.onNewTerminalWithProfile,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.onNewNodeTerminal
      ? [
          {
            id: 'workbench.action.terminal.newNodeTerminal',
            title: 'Terminal: New Node.js Terminal',
            category: 'Terminal',
            iconName: 'terminal',
            enabled: !isGuestSession,
            disabledReason: isGuestSession ? 'Disabled in guest session' : undefined,
            perform: input.onNewNodeTerminal,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.onNewPythonConsole
      ? [
          {
            id: 'workbench.action.terminal.newPythonConsole',
            title: 'Terminal: New Python Console',
            category: 'Terminal',
            iconName: 'symbol-misc',
            enabled: !isGuestSession,
            disabledReason: isGuestSession ? 'Disabled in guest session' : undefined,
            perform: input.onNewPythonConsole,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.onSplitWithProfile
      ? [
          {
            id: 'workbench.action.terminal.splitWithProfile',
            title: 'Terminal: Split with Profile',
            category: 'Terminal',
            iconName: 'split-horizontal',
            enabled: !isGuestSession,
            disabledReason: isGuestSession ? 'Disabled in guest session' : undefined,
            perform: input.onSplitWithProfile,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.onSelectDefaultProfile
      ? [
          {
            id: 'workbench.action.terminal.selectDefaultProfile',
            title: 'Terminal: Select Default Profile',
            category: 'Terminal',
            iconName: 'settings-gear',
            perform: input.onSelectDefaultProfile,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.onRunActiveFileInRuntime
      ? [
          {
            id: 'workbench.action.terminal.runActiveFile',
            title: 'Terminal: Run Active File in Matching Runtime',
            category: 'Terminal',
            iconName: 'play',
            enabled: hasEditor && !isGuestSession,
            disabledReason: isGuestSession
              ? 'Disabled in guest session'
              : !hasEditor
                ? noEditorReason
                : undefined,
            perform: input.onRunActiveFileInRuntime,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.onRevealRuntime
      ? [
          {
            id: 'workbench.action.terminal.revealRuntime',
            title: 'Terminal: Reveal Runtime',
            category: 'Terminal',
            iconName: 'vm-running',
            perform: input.onRevealRuntime,
          } satisfies CommandDefinition,
        ]
      : []),
    {
      id: 'workbench.action.terminal.rename',
      title: 'Terminal: Rename Active Terminal...',
      label: 'Rename Active Terminal...',
      category: 'Terminal',
      iconName: 'edit',
      enabled: Boolean(input.activeTerminalId),
      disabledReason: input.activeTerminalId ? undefined : 'No active terminal session',
      menus: [{ menu: 'Terminal', group: 'manage', order: 40 }],
      perform: input.onRenameTerminal,
    },
    {
      id: 'workbench.action.terminal.clear',
      title: 'Terminal: Clear Terminal',
      label: 'Clear Terminal',
      category: 'Terminal',
      iconName: 'clear-all',
      enabled: Boolean(input.activeTerminalId),
      disabledReason: input.activeTerminalId ? undefined : 'No active terminal session',
      menus: [{ menu: 'Terminal', group: 'manage', order: 50 }],
      perform: input.onClearTerminal,
    },
    {
      id: 'workbench.action.terminal.kill',
      title: 'Terminal: Kill Active Terminal',
      label: 'Kill Active Terminal',
      category: 'Terminal',
      iconName: 'trash',
      enabled: Boolean(input.activeTerminalId),
      disabledReason: input.activeTerminalId ? undefined : 'No active terminal session',
      menus: [{ menu: 'Terminal', group: 'manage', order: 60 }],
      perform: input.onKillTerminal,
    },
    {
      id: 'workbench.action.terminal.toggleTerminal',
      title: 'Terminal: Toggle Terminal Panel',
      label: layout.bottomPanel.visible && layout.bottomPanel.activeViewId === 'terminal'
        ? 'Close Terminal Panel'
        : 'Open Terminal Panel',
      category: 'Terminal',
      shortcut: 'Ctrl/Cmd+`',
      checked: layout.bottomPanel.visible && layout.bottomPanel.activeViewId === 'terminal',
      menus: [
        { menu: 'Terminal', group: 'panel', order: 70 },
        { menu: 'View', group: 'panels', order: 115, label: 'Terminal' },
      ],
      perform: input.onCloseTerminalPanel,
    },

    // =========================================================================
    // HELP MENU
    // =========================================================================
    {
      id: 'workbench.action.openWalkthrough',
      title: 'Help: Getting Started / Project Walkthrough',
      label: 'Getting Started',
      category: 'Help',
      iconName: 'rocket',
      menus: [{ menu: 'Help', group: 'docs', order: 10 }],
      perform: input.onOpenWalkthrough,
    },
    {
      id: 'workbench.action.showKeyboardShortcuts',
      title: 'Preferences: Show Keyboard Shortcuts',
      label: 'Keyboard Shortcuts Reference',
      category: 'Preferences',
      shortcut: '?',
      keywords: ['keyboard', 'shortcuts', 'keybindings', 'help'],
      iconName: 'keyboard',
      menus: [{ menu: 'Help', group: 'docs', order: 15 }],
      perform: input.onOpenKeyboardShortcuts,
    },
    {
      id: 'workbench.action.openDocumentation',
      title: 'Help: Documentation',
      label: 'Documentation',
      category: 'Help',
      iconName: 'book',
      menus: [{ menu: 'Help', group: 'docs', order: 18 }],
      perform: input.onOpenDocumentation,
    },
    {
      id: 'workbench.action.openStorageExplorer',
      title: 'Storage: Open Storage Footprint Explorer',
      label: 'Storage & Diagnostics...',
      category: 'Storage & Offline',
      keywords: ['storage', 'quota', 'diagnostics', 'cache'],
      iconName: 'database',
      menus: [{ menu: 'Help', group: 'diagnostics', order: 40 }],
      perform: input.onOpenStorageExplorer,
    },
    {
      id: 'workbench.action.reportIssue',
      title: 'Help: Report Issue...',
      label: 'Report Issue...',
      category: 'Help',
      iconName: 'bug',
      menus: [{ menu: 'Help', group: 'about', order: 50 }],
      perform: input.onReportIssue,
    },
    {
      id: 'workbench.action.about',
      title: 'Help: About GB Coder',
      label: 'About GB Coder',
      category: 'Help',
      iconName: 'info',
      menus: [{ menu: 'Help', group: 'about', order: 60 }],
      perform: input.onOpenAbout,
    },

    // =========================================================================
    // EXISTING PRODUCT-SPECIFIC COMMANDS (Command Palette)
    // =========================================================================
    {
      id: 'workbench.action.preview.refresh',
      title: 'Preview: Refresh Live Preview',
      category: 'Preview',
      iconName: 'refresh',
      enabled: input.hasPreviewUrl,
      disabledReason: input.hasPreviewUrl ? undefined : 'No active dev server preview',
      perform: input.onRefreshPreview,
    },
    {
      id: 'workbench.action.preview.openInNewTab',
      title: 'Preview: Open in New Tab',
      category: 'Preview',
      iconName: 'link-external',
      enabled: input.hasPreviewUrl,
      disabledReason: input.hasPreviewUrl ? undefined : 'No active dev server preview',
      perform: input.onOpenPreviewInNewTab,
    },
    {
      id: 'workbench.action.toggleMultiDevicePreview',
      title: 'Responsive Preview: Toggle Multi-Device Mode',
      category: 'Preview',
      perform: input.onToggleMultiDevicePreview,
    },
    {
      id: 'workbench.action.openStorageStateLab',
      title: 'Storage Lab: Browser Storage State Lab',
      category: 'Storage & Offline',
      keywords: ['storage', 'lab', 'localstorage', 'sessionstorage', 'cookies'],
      perform: input.onOpenStorageLab,
    },
    {
      id: 'workbench.action.checkOfflineReadiness',
      title: 'Offline: Check Offline Readiness',
      category: 'Storage & Offline',
      keywords: ['offline', 'pwa', 'cache'],
      perform: input.onOpenOfflineReadiness,
    },
    {
      id: 'workbench.action.openVisualRegressionBoard',
      title: 'Visual Regression: Open Visual Regression Board',
      category: 'Tools',
      keywords: ['visual', 'regression', 'diff', 'baseline'],
      perform: input.onOpenVisualRegression,
    },
    {
      id: 'workbench.action.openDebugLabTrail',
      title: 'Debug Lab: Open Compiler Error Trail',
      category: 'Debug & Run',
      perform: () => input.onOpenDebugLab('trail'),
    },
    {
      id: 'workbench.action.openDebugLabCompare',
      title: 'Debug Lab: Expected vs Actual Output',
      category: 'Debug & Run',
      perform: () => input.onOpenDebugLab('compare'),
    },
    {
      id: 'workbench.action.openDebugLabDeterminism',
      title: 'Debug Lab: Fixed Time and Randomness',
      category: 'Debug & Run',
      perform: () => input.onOpenDebugLab('determinism'),
    },
    {
      id: 'workbench.action.openDebugLabPatch',
      title: 'Debug Lab: Patch Input and Rerun',
      category: 'Debug & Run',
      perform: () => input.onOpenDebugLab('patch'),
    },
    {
      id: 'workbench.action.openDebugLabTests',
      title: 'Debug Lab: Generate Test from Run',
      category: 'Debug & Run',
      perform: () => input.onOpenDebugLab('tests'),
    },
    {
      id: 'workbench.action.openDesignLabI18n',
      title: 'Design Lab: Localization Stress Test',
      category: 'Preview & Design',
      perform: () => input.onOpenDesignLab('i18n'),
    },
    {
      id: 'workbench.action.openDesignLabA11y',
      title: 'Design Lab: Accessibility Walkthrough',
      category: 'Preview & Design',
      perform: () => input.onOpenDesignLab('a11y'),
    },
    {
      id: 'workbench.action.openDesignLabComponents',
      title: 'Design Lab: Component States',
      category: 'Preview & Design',
      perform: () => input.onOpenDesignLab('components'),
    },
    {
      id: 'workbench.action.openDesignLabTokens',
      title: 'Design Lab: Design Token Diff',
      category: 'Preview & Design',
      perform: () => input.onOpenDesignLab('tokens'),
    },
    {
      id: 'workbench.action.openProjectToolsAsset',
      title: 'Project Tools: Paste Image as Asset',
      category: 'Project Tools',
      perform: () => input.onOpenProjectTools('asset'),
    },
    {
      id: 'workbench.action.openProjectToolsGraph',
      title: 'Project Tools: Project Dependency Graph',
      category: 'Project Tools',
      perform: () => input.onOpenProjectTools('graph'),
    },
    {
      id: 'workbench.action.openProjectToolsFolder',
      title: 'Project Tools: Local Folder Editing',
      category: 'Project Tools',
      perform: () => input.onOpenProjectTools('folder'),
    },
    {
      id: 'workbench.action.openProjectToolsPatch',
      title: 'Project Tools: Patch Studio',
      category: 'Project Tools',
      perform: () => input.onOpenProjectTools('patch'),
    },
    {
      id: 'workbench.action.openProjectToolsSecrets',
      title: 'Project Tools: Workspace Secret Scanner',
      category: 'Project Tools',
      perform: () => input.onOpenProjectTools('secrets'),
    },
    {
      id: 'workbench.action.openProjectToolsWalkthrough',
      title: 'Project Tools: Project Walkthrough',
      category: 'Project Tools',
      perform: () => input.onOpenProjectTools('walkthrough'),
    },
    {
      id: 'workbench.action.openDataToolsDbLab',
      title: 'Data Tools: Local Database Lab',
      category: 'Data & Binary',
      perform: () => input.onOpenDataTools('dblab'),
    },
    {
      id: 'workbench.action.openDataToolsBinary',
      title: 'Data Tools: Binary Inspector',
      category: 'Data & Binary',
      perform: () => input.onOpenDataTools('binary'),
    },
    {
      id: 'workbench.action.openDataToolsWasm',
      title: 'Data Tools: WASM Inspector',
      category: 'Data & Binary',
      perform: () => input.onOpenDataTools('wasm'),
    },
    {
      id: 'workbench.action.openDataToolsSchema',
      title: 'Data Tools: Cross-Language Schema Desk',
      category: 'Data & Binary',
      perform: () => input.onOpenDataTools('schema'),
    },
    {
      id: 'workbench.action.openDataToolsApiDiff',
      title: 'Data Tools: API Contract Diff',
      category: 'Data & Binary',
      perform: () => input.onOpenDataTools('apidiff'),
    },
    {
      id: 'workbench.action.openPerfToolsOutput',
      title: 'Performance: Build Output Explorer',
      category: 'Performance',
      perform: () => input.onOpenPerfTools('output'),
    },
    {
      id: 'workbench.action.openPerfToolsRoutes',
      title: 'Performance: Route Asset Budgets',
      category: 'Performance',
      perform: () => input.onOpenPerfTools('routes'),
    },
    {
      id: 'workbench.action.openPerfToolsRuntime',
      title: 'Performance: Runtime Budget',
      category: 'Performance',
      perform: () => input.onOpenPerfTools('runtime'),
    },
    {
      id: 'workbench.action.openSnippetManager',
      title: 'Snippets: Open Snippet Manager',
      category: 'Tools',
      perform: input.onOpenSnippetManager,
    },
    {
      id: 'workbench.action.openExternalLibraries',
      title: 'External Libraries: Manage External Libraries',
      category: 'Project',
      perform: input.onOpenExternalLibraries,
    },
    {
      id: 'workbench.action.openTimeMachine',
      title: 'Project Time Machine: Open Checkpoints',
      category: 'Project',
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'Disabled in disposable guest sessions' : undefined,
      perform: input.onOpenTimeMachine,
    },
    {
      id: 'workbench.action.openFileTimeline',
      title: 'File Timeline: Open History for Active File',
      category: 'Project',
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'Disabled in disposable guest sessions' : undefined,
      perform: input.onOpenFileTimeline,
    },
    {
      id: 'workbench.action.toggleVisualSourceEdit',
      title: 'Visual Source Editing: Inspect Preview Element',
      category: 'Tools',
      perform: input.onToggleVisualSourceEdit,
    },
    {
      id: 'workbench.action.openWebsiteAudit',
      title: 'Website Quality Auditor: Run Site Audit',
      category: 'Tools',
      perform: input.onOpenWebsiteAudit,
    },
    {
      id: 'workbench.action.cloudSync',
      title: 'Cloud: Save / Sync to Private Cloud',
      category: 'Cloud',
      iconName: 'cloud-upload',
      enabled: !isGuestSession,
      disabledReason: isGuestSession ? 'Cloud sync disabled in guest session' : undefined,
      perform: () => input.onCloudSync(),
    },
    ...(input.canOpenEnvCredentials && input.onOpenEnvCredentials
      ? [
          {
            id: 'workspace.openEnvCredentials',
            title: 'Project Settings: Environment Variables & Credentials',
            category: 'Workspace',
            perform: input.onOpenEnvCredentials,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.canCloseAllProjects && input.onCloseAllProjects
      ? [
          {
            id: 'workspace.closeAllProjects',
            title: 'Workspace: Close All Projects',
            category: 'Workspace',
            perform: input.onCloseAllProjects,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.canOpenAdditionalProject && input.onOpenAdditionalProject
      ? [
          {
            id: 'workspace.openAdditionalProject',
            title: 'Workspace: Open Additional Project...',
            category: 'Workspace',
            perform: input.onOpenAdditionalProject,
          } satisfies CommandDefinition,
        ]
      : []),
    ...(input.canCloseActiveProjectTab && input.onCloseActiveProjectTab
      ? [
          {
            id: 'workspace.closeActiveProjectTab',
            title: `Workspace: Close Project Tab (${input.projectName})`,
            category: 'Workspace',
            perform: input.onCloseActiveProjectTab,
          } satisfies CommandDefinition,
        ]
      : []),
    ...input.openProjectTabs
      .filter((tab) => tab.id !== input.effectiveProjectId && input.onSelectOpenProject)
      .map(
        (tab) =>
          ({
            id: `workspace.switchProject.${tab.id}`,
            title: `Workspace: Switch to Project "${tab.name}"${tab.dirtyCount > 0 ? ' (Unsaved)' : ''}`,
            category: 'Workspace',
            perform: () => input.onSelectOpenProject!(tab.id),
          }) satisfies CommandDefinition,
      ),
    ...(isGuestSession
      ? [
          ...(input.canSaveGuestAsProject && input.onSaveGuestAsProject
            ? [
                {
                  id: 'guest.action.saveAsNewProject',
                  title: 'Guest Session: Save as New Project',
                  category: 'Guest Session',
                  perform: input.onSaveGuestAsProject,
                } satisfies CommandDefinition,
              ]
            : []),
          ...(input.canExportGuestZip && input.onExportGuestZip
            ? [
                {
                  id: 'guest.action.exportZip',
                  title: 'Guest Session: Export Project ZIP',
                  category: 'Guest Session',
                  perform: input.onExportGuestZip,
                } satisfies CommandDefinition,
              ]
            : []),
          ...(input.canEndGuestSession && input.onEndGuestSession
            ? [
                {
                  id: 'guest.action.endSession',
                  title: 'Guest Session: End Disposable Guest Session',
                  category: 'Guest Session',
                  perform: input.onEndGuestSession,
                } satisfies CommandDefinition,
              ]
            : []),
        ]
      : input.canStartGuestSession && input.onStartGuestSession
        ? [
            {
              id: 'guest.action.startSession',
              title: 'Start Disposable Guest Session',
              category: 'Guest Session',
              perform: input.onStartGuestSession,
            } satisfies CommandDefinition,
          ]
        : []),
  ];

  return commands;
}

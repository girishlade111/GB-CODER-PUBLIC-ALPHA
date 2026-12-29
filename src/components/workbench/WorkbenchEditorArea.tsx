import React, { useRef, useState, useEffect, useMemo } from 'react';
import Codicon from '../ui/Codicon';
import type * as monacoEditor from 'monaco-editor';
import Editor, { LocalDiffEditor } from '../LocalMonacoEditor';
import Tooltip from '../ui/Tooltip';
import gbcoderWatermark from '../../assets/gbcoder-watermark.png';
import { EditorLayoutState, EditorGroupState } from '../../services/workbench/workbenchTypes';
import { ProjectFile } from '../../types/files';
import { ExternalFileConflict } from '../../services/editor/editorConflictService';
import { monacoThemeFor, defineGbCoderTheme } from '../../utils/monacoTheme';
import { getOptionalTsWorkerCached, probeOptionalTsWorkerCached } from '../../utils/monacoWorkers';
import {
  buildProjectModelUriPath,
  isModelOwnedByProject,
  makeProjectFileKey,
  normalizeModelRelativePath,
  parseProjectModelUriPath,
} from '../../utils/monacoModelUri';
import { workspaceSessionRegistry } from '../../services/workspace/multiProjectWorkspaceStore';

interface WorkbenchEditorAreaProps {
  projectId?: string;
  layout: EditorLayoutState;
  files: ProjectFile[];
  dirtyPaths: Set<string> | string[];
  activeConflict: ExternalFileConflict | null;
  isDiffMode: boolean;
  onToggleDiffMode: () => void;
  onResolveKeepMine: (conflict: ExternalFileConflict) => void;
  onResolveUseExternal: (conflict: ExternalFileConflict) => void;
  onSelectTab: (groupId: string, path: string) => void;
  onCloseTab: (groupId: string, path: string, event?: React.MouseEvent) => void;
  onCloseOtherTabs?: (groupId: string, path: string) => void;
  onSplitEditor: (direction: 'vertical' | 'horizontal') => void;
  onCloseSplit: () => void;
  onMoveTabToOtherGroup: (path: string, fromGroupId: string) => void;
  onSplitResize: (newRatio: number) => void;
  onFileChange: (path: string, content: string) => void;
  onEditorMount: (editor: monacoEditor.editor.IStandaloneCodeEditor, monaco: typeof monacoEditor) => void;
  onSplitEditorMount?: (editor: monacoEditor.editor.IStandaloneCodeEditor, monaco: typeof monacoEditor) => void;
  onGroupEditorClear?: (groupId: string) => void;
  onExecuteEmptyAction?: (commandId: string) => void;
  canOpenFolder?: boolean;
  monacoLanguageForPath: (path: string) => string;
  isDark?: boolean;
  isCenteredLayout?: boolean;
  monacoOptions?: monacoEditor.editor.IStandaloneEditorConstructionOptions;
}

/**
 * Returns the authentic VS Code Codicon glyph and color for a given file extension.
 */
const getFileCodicon = (path: string) => {
  const ext = path.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'ts':
    case 'tsx':
      return <Codicon name="file-code" className="text-[13px] text-[#3794ff]" />;
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return <Codicon name="file-code" className="text-[13px] text-[#cca700]" />;
    case 'json':
      return <Codicon name="json" className="text-[13px] text-[#cca700]" />;
    case 'html':
    case 'htm':
      return <Codicon name="browser" className="text-[13px] text-[#e37933]" />;
    case 'css':
    case 'scss':
    case 'less':
      return <Codicon name="symbol-color" className="text-[13px] text-[#4ec9b0]" />;
    case 'md':
    case 'markdown':
      return <Codicon name="markdown" className="text-[13px] text-[#75beff]" />;
    case 'svg':
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
      return <Codicon name="file-media" className="text-[13px] text-[#b180d7]" />;
    default:
      return <Codicon name="file" className="text-[13px] text-[#cccccc]" />;
  }
};

interface TabContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  groupId: string;
  path: string;
}

export const WorkbenchEditorArea: React.FC<WorkbenchEditorAreaProps> = ({
  projectId = 'default-project',
  layout,
  files,
  dirtyPaths,
  activeConflict,
  isDiffMode,
  onToggleDiffMode,
  onResolveKeepMine,
  onResolveUseExternal,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onSplitEditor,
  onCloseSplit,
  onMoveTabToOtherGroup,
  onSplitResize,
  onFileChange,
  onEditorMount,
  onSplitEditorMount,
  onGroupEditorClear,
  onExecuteEmptyAction,
  canOpenFolder = false,
  monacoLanguageForPath,
  isDark = true,
  isCenteredLayout = false,
  monacoOptions,
}) => {
  const isSplitDraggingRef = useRef(false);
  const dirtySet = Array.isArray(dirtyPaths) ? new Set(dirtyPaths) : dirtyPaths;
  // Uncontrolled Monaco sync: prevent stale React echoes from overwriting live typing
  // and resetting cursor position to EOF during rapid keystrokes.
  const editorInstancesRef = useRef<Map<string, monacoEditor.editor.IStandaloneCodeEditor>>(new Map());
  const localEchoesRef = useRef<Map<string, Set<string>>>(new Map());
  const activeProjectRef = useRef<string>(projectId);
  activeProjectRef.current = projectId;
  const activeGroupFileRef = useRef<Map<string, { projectId: string; path: string }>>(new Map());
  const isApplyingExternalRef = useRef(false);

  const isMacPlatform = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? '';
    return /mac|iphone|ipad|ipod/i.test(platform);
  }, []);

  const primaryModKey = isMacPlatform ? 'Cmd' : 'Ctrl';

  // Clear stale editor references when a group becomes empty.
  useEffect(() => {
    const activeGroupIds = new Set<string>();
    for (const group of layout.groups) {
      if (!group) continue;
      activeGroupIds.add(group.id);
      if (!group.activePath) {
        if (editorInstancesRef.current.has(group.id)) {
          editorInstancesRef.current.delete(group.id);
          activeGroupFileRef.current.delete(group.id);
          onGroupEditorClear?.(group.id);
        }
      }
    }
    for (const groupId of Array.from(editorInstancesRef.current.keys())) {
      if (!activeGroupIds.has(groupId)) {
        editorInstancesRef.current.delete(groupId);
        activeGroupFileRef.current.delete(groupId);
        onGroupEditorClear?.(groupId);
      }
    }
  }, [layout.groups, onGroupEditorClear]);

  // Persist cursor, selection, and scroll view-state when switching files/projects or unmounting.
  useEffect(() => {
    const editors = editorInstancesRef.current;
    const groupFiles = activeGroupFileRef.current;
    return () => {
      for (const [groupId, editor] of editors.entries()) {
        const meta = groupFiles.get(groupId);
        if (!meta) continue;
        try {
          const vs = editor.saveViewState();
          if (vs) {
            workspaceSessionRegistry.saveEditorViewState(meta.projectId, meta.path, vs);
          }
          const pos = editor.getPosition();
          if (pos) {
            workspaceSessionRegistry.saveCursor(meta.projectId, meta.path, {
              line: pos.lineNumber,
              column: pos.column,
            });
          }
        } catch {
          // Ignore disposed editor
        }
      }
    };
  }, [projectId]);

  const recordLocalEcho = (path: string, value: string) => {
    const key = makeProjectFileKey(projectId, path);
    let set = localEchoesRef.current.get(key);
    if (!set) {
      set = new Set();
      localEchoesRef.current.set(key, set);
    }
    set.add(value);
    if (set.size > 32) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  };

  useEffect(() => {
    for (const [groupId, editor] of editorInstancesRef.current.entries()) {
      const group = layout.groups.find((g) => g?.id === groupId);
      const path = group?.activePath;
      if (!path) continue;
      activeGroupFileRef.current.set(groupId, { projectId, path });
      const file = files.find((f) => f.path === path);
      if (!file) continue;
      const model = editor.getModel();
      if (!model || model.isDisposed()) continue;
      const modelUriStr = model.uri?.toString?.() ?? model.uri?.path ?? '';
      if (!isModelOwnedByProject(modelUriStr, projectId)) continue;
      const parsed = parseProjectModelUriPath(modelUriStr);
      if (!parsed || normalizeModelRelativePath(parsed.path) !== normalizeModelRelativePath(path)) {
        continue;
      }
      const currentValue = model.getValue();
      const echoKey = makeProjectFileKey(projectId, path);
      const echoes = localEchoesRef.current.get(echoKey);
      if (file.content === currentValue) {
        echoes?.clear();
        continue;
      }
      if (echoes?.has(file.content)) {
        echoes.delete(file.content);
        continue;
      }
      // Genuine external update: preserve selection/cursor across replacement.
      const selection = editor.getSelection();
      isApplyingExternalRef.current = true;
      try {
        editor.pushUndoStop();
        editor.executeEdits('external-sync', [
          {
            range: model.getFullModelRange(),
            text: file.content,
            forceMoveMarkers: true,
          },
        ]);
        editor.pushUndoStop();
        if (selection) editor.setSelection(selection);
      } finally {
        isApplyingExternalRef.current = false;
      }
    }
  }, [files, layout.groups, projectId]);

  // Tab right-click context menu state
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null);
  const [offlineTsChecked, setOfflineTsChecked] = useState<boolean>(
    () =>
      typeof navigator === 'undefined' ||
      navigator.onLine !== false ||
      getOptionalTsWorkerCached() !== null,
  );

  useEffect(() => {
    if (offlineTsChecked) return;
    let cancelled = false;
    void probeOptionalTsWorkerCached().then(() => {
      if (!cancelled) setOfflineTsChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [offlineTsChecked]);

  useEffect(() => {
    if (!tabContextMenu) return;
    const handleOutside = () => setTabContextMenu(null);
    window.addEventListener('click', handleOutside);
    window.addEventListener('contextmenu', handleOutside);
    return () => {
      window.removeEventListener('click', handleOutside);
      window.removeEventListener('contextmenu', handleOutside);
    };
  }, [tabContextMenu]);

  const handleTabContextMenu = (e: React.MouseEvent, groupId: string, path: string) => {
    e.preventDefault();
    e.stopPropagation();
    setTabContextMenu({
      visible: true,
      x: e.clientX,
      y: e.clientY,
      groupId,
      path,
    });
  };

  const handleSplitResizeDown = (e: React.PointerEvent) => {
    e.preventDefault();
    isSplitDraggingRef.current = true;
    const isVertical = layout.splitDirection === 'vertical';
    const container = (e.currentTarget as HTMLElement).parentElement;
    if (!container) return;
    const rect = container.getBoundingClientRect();

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (!isSplitDraggingRef.current) return;
      const currentPos = isVertical ? moveEvent.clientX - rect.left : moveEvent.clientY - rect.top;
      const totalSize = isVertical ? rect.width : rect.height;
      const ratio = Math.min(80, Math.max(20, Math.round((currentPos / totalSize) * 100)));
      onSplitResize(ratio);
    };

    const handlePointerUp = () => {
      isSplitDraggingRef.current = false;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  /**
   * Breadcrumbs bar (22px height, subtle VS Code dark background #1f1f1f, Codicon arrows)
   */
  const renderBreadcrumb = (path: string | null) => {
    if (!path) return null;
    const segments = path.split('/');
    return (
      <div
        className="flex h-[22px] shrink-0 items-center gap-1 border-b border-[#2b2b2b] bg-[#1f1f1f] px-3 text-[11px] text-[#858585] select-none font-sans"
        data-testid="editor-breadcrumb"
      >
        <span className="flex items-center gap-1 hover:text-white transition-colors cursor-pointer">
          <Codicon name="folder" className="text-[12px] text-[#858585]" />
          <span>workspace</span>
        </span>
        {segments.map((segment, index) => {
          const isLast = index === segments.length - 1;
          return (
            <React.Fragment key={index}>
              <Codicon name="chevron-right" className="text-[9px] text-[#6e7681]" />
              <span
                className={`flex items-center gap-1 transition-colors ${
                  isLast
                    ? 'text-[#cccccc] font-normal'
                    : 'hover:text-[#ffffff] cursor-pointer'
                }`}
              >
                {isLast && getFileCodicon(path)}
                <span>{segment}</span>
              </span>
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  const renderConflictBanner = (path: string | null) => {
    if (!activeConflict || activeConflict.path !== path) return null;
    return (
      <div
        className="flex items-center justify-between border-b border-amber-600/40 bg-amber-950/70 px-3 py-1.5 text-xs text-amber-200 z-10 shrink-0 select-none"
        data-testid="conflict-banner"
      >
        <div className="flex items-center gap-2">
          <Codicon name="warning" className="text-amber-400 text-sm shrink-0" />
          <span>
            <strong>
              {activeConflict.status === 'recovery_required'
                ? 'Resolution incomplete / recovery needed'
                : activeConflict.conflictType === 'directory_deleted'
                ? 'Directory deleted externally'
                : activeConflict.conflictType === 'file_deleted'
                ? 'File deleted externally'
                : 'File changed externally'}
            </strong>{' '}
            while you have unsaved edits in{' '}
            <code className="rounded bg-black/40 px-1 py-0.5">{activeConflict.path}</code>
            {activeConflict.status === 'recovery_required' && (
              <span className="ml-1.5 rounded bg-red-950 px-1.5 py-0.5 text-[10px] font-semibold text-red-300 border border-red-800/50">
                Retry Required
              </span>
            )}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleDiffMode}
            className="rounded bg-amber-900/60 px-2 py-0.5 hover:bg-amber-800 text-amber-100 transition-colors"
            data-testid="conflict-compare-btn"
          >
            {isDiffMode ? 'Close Diff' : 'Compare Changes'}
          </button>
          <button
            type="button"
            onClick={() => {
              const msg =
                activeConflict.conflictType === 'directory_deleted' ||
                activeConflict.conflictType === 'file_deleted'
                  ? 'Restore this file on disk with your editor changes?'
                  : 'Keep your editor changes and overwrite the external terminal version?';
              if (window.confirm(msg)) {
                onResolveKeepMine(activeConflict);
              }
            }}
            className="rounded bg-amber-600 px-2 py-0.5 font-medium text-white hover:bg-amber-500 transition-colors"
            data-testid="conflict-keep-mine-btn"
          >
            {activeConflict.status === 'recovery_required'
              ? 'Retry Keep Mine'
              : activeConflict.conflictType === 'directory_deleted' ||
                activeConflict.conflictType === 'file_deleted'
              ? 'Restore File'
              : 'Keep My Changes'}
          </button>
          <button
            type="button"
            onClick={() => {
              const msg =
                activeConflict.conflictType === 'directory_deleted' ||
                activeConflict.conflictType === 'file_deleted'
                  ? 'Accept external deletion and remove local unsaved buffer?'
                  : 'Discard your unsaved editor changes and load external version?';
              if (window.confirm(msg)) {
                onResolveUseExternal(activeConflict);
              }
            }}
            className="rounded bg-black/40 px-2 py-0.5 text-amber-300 hover:bg-black/60 transition-colors border border-amber-600/30"
            data-testid="conflict-use-external-btn"
          >
            {activeConflict.status === 'recovery_required'
              ? 'Retry External'
              : activeConflict.conflictType === 'directory_deleted' ||
                activeConflict.conflictType === 'file_deleted'
              ? 'Accept Deletion'
              : 'Use External Version'}
          </button>
        </div>
      </div>
    );
  };

  const renderGroup = (
    group: EditorGroupState,
    isSecondary: boolean,
    testId: string
  ) => {
    const activeFile = files.find((f) => f.path === group.activePath) || null;

    return (
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#1f1f1f]"
        data-testid={testId}
      >
        {/* VS Code Tabbar (35px height, #181818 inactive background, #1f1f1f active background) */}
        <div
          className="flex h-[35px] shrink-0 items-stretch justify-between border-b border-[#2b2b2b] bg-[#181818] select-none"
          data-testid={isSecondary ? 'vscode-split-tabbar-container' : 'vscode-tabbar-container'}
        >
          {/* Tabs List */}
          <div
            className="flex min-w-0 flex-1 items-stretch overflow-x-auto scrollbar-none"
            role="tablist"
            data-testid={isSecondary ? 'vscode-split-tabs' : 'vscode-tabs'}
          >
            {group.openPaths.map((path) => {
              const name = path.split('/').pop() ?? path;
              const isActive = path === group.activePath;
              const isDirty = dirtySet.has(path);
              return (
                <div
                  key={path}
                  role="tab"
                  aria-selected={isActive}
                  data-testid={isSecondary ? 'vscode-split-tab' : 'vscode-tab'}
                  data-path={path}
                  onClick={() => onSelectTab(group.id, path)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      onCloseTab(group.id, path, e);
                    }
                  }}
                  onContextMenu={(e) => handleTabContextMenu(e, group.id, path)}
                  className={`group relative flex min-w-0 cursor-pointer items-center gap-2 border-r border-[#2b2b2b] border-t-2 px-3 text-[12px] select-none transition-colors ${
                    isActive
                      ? 'border-t-[#0078d4] bg-[#1f1f1f] text-[#ffffff] font-normal'
                      : 'border-t-transparent bg-[#181818] text-[rgba(255,255,255,0.5)] hover:bg-white/5 hover:text-[rgba(255,255,255,0.85)]'
                  }`}
                  title={path}
                >
                  <span className="shrink-0 flex items-center justify-center">
                    {getFileCodicon(path)}
                  </span>
                  <span className="max-w-[12rem] truncate">{name}</span>

                  {/* Dirty Dot / Close Cross: in VS Code, unsaved dot is replaced by close icon on hover */}
                  <div className="ml-1 flex items-center justify-center w-4 h-4">
                    {isDirty ? (
                      <>
                        <span
                          className="h-2 w-2 shrink-0 rounded-full bg-white group-hover:hidden"
                          data-testid="tab-dirty-dot"
                          title="Unsaved changes"
                        />
                        <button
                          type="button"
                          onClick={(event) => onCloseTab(group.id, path, event)}
                          aria-label={`Close ${name}`}
                          data-testid={isSecondary ? 'vscode-split-tab-close' : 'vscode-tab-close'}
                          className="hidden group-hover:flex h-4 w-4 items-center justify-center rounded-[2px] hover:bg-white/10 text-[#999999] hover:text-white"
                        >
                          <Codicon name="close" className="text-[12px]" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={(event) => onCloseTab(group.id, path, event)}
                        aria-label={`Close ${name}`}
                        data-testid={isSecondary ? 'vscode-split-tab-close' : 'vscode-tab-close'}
                        className="opacity-0 group-hover:opacity-100 flex h-4 w-4 items-center justify-center rounded-[2px] transition-opacity hover:bg-white/10 text-[#999999] hover:text-white"
                      >
                        <Codicon name="close" className="text-[12px]" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Group Action Controls with official Codicons */}
          <div className="flex shrink-0 items-center px-1 border-l border-[#2b2b2b] bg-[#181818] gap-0.5">
            {layout.mode === 'split' && group.activePath && (
              <Tooltip label="Move Tab to Other Group" side="bottom">
                <button
                  type="button"
                  onClick={() => onMoveTabToOtherGroup(group.activePath!, group.id)}
                  className="flex h-6 w-6 items-center justify-center rounded text-[#999999] hover:bg-white/10 hover:text-white transition-colors"
                  aria-label="Move Tab to Other Group"
                >
                  <Codicon name="arrow-swap" className="text-[13px]" />
                </button>
              </Tooltip>
            )}

            {layout.mode === 'single' ? (
              <Tooltip label="Split Editor Right (Side-by-Side)" side="bottom">
                <button
                  type="button"
                  onClick={() => onSplitEditor('vertical')}
                  className="flex h-6 w-6 items-center justify-center rounded text-[#999999] hover:bg-white/10 hover:text-white transition-colors"
                  aria-label="Split Editor Right"
                >
                  <Codicon name="split-horizontal" className="text-[13px]" />
                </button>
              </Tooltip>
            ) : (
              <>
                <Tooltip
                  label={
                    layout.splitDirection === 'vertical'
                      ? 'Switch to Horizontal Split'
                      : 'Switch to Vertical Split'
                  }
                  side="bottom"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onSplitEditor(layout.splitDirection === 'vertical' ? 'horizontal' : 'vertical')
                    }
                    className="flex h-6 w-6 items-center justify-center rounded text-[#999999] hover:bg-white/10 hover:text-white transition-colors"
                  >
                    <Codicon
                      name={layout.splitDirection === 'vertical' ? 'split-vertical' : 'split-horizontal'}
                      className="text-[13px]"
                    />
                  </button>
                </Tooltip>

                {isSecondary && (
                  <Tooltip label="Close Split Pane" side="bottom">
                    <button
                      type="button"
                      onClick={onCloseSplit}
                      className="flex h-6 w-6 items-center justify-center rounded text-[#999999] hover:bg-white/10 hover:text-white transition-colors"
                    >
                      <Codicon name="close" className="text-[13px]" />
                    </button>
                  </Tooltip>
                )}
              </>
            )}

            <Tooltip label="More Actions..." side="bottom">
              <button
                type="button"
                className="flex h-6 w-6 items-center justify-center rounded text-[#999999] hover:bg-white/10 hover:text-white transition-colors"
                aria-label="More Actions"
              >
                <Codicon name="ellipsis" className="text-[13px]" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Breadcrumbs Bar (22px) */}
        {renderBreadcrumb(group.activePath)}

        {/* Conflict Banner */}
        {renderConflictBanner(group.activePath)}

        {/* Monaco Editor Container */}
        <div
          className={`flex min-h-0 flex-1 flex-col overflow-hidden relative ${
            isDark ? 'bg-[#1f1f1f]' : 'bg-[#f8f9fa]'
          }`}
          data-testid={isSecondary ? 'vscode-editor-scroll-secondary' : 'vscode-editor-scroll'}
        >
          {activeFile ? (
            !offlineTsChecked &&
            (monacoLanguageForPath(activeFile.path) === 'javascript' ||
              monacoLanguageForPath(activeFile.path) === 'typescript') ? (
              <div className="flex h-full w-full items-center justify-center bg-[#1f1f1f] text-xs text-[#999999]">
                Checking offline language worker availability...
              </div>
            ) : isDiffMode && activeConflict && activeConflict.path === activeFile.path ? (
              <LocalDiffEditor
                original={activeConflict.externalContent}
                modified={activeFile.content}
                language={monacoLanguageForPath(activeFile.path)}
                theme={monacoThemeFor(isDark)}
                options={{
                  ...monacoOptions,
                  readOnly: false,
                  renderSideBySide: true,
                }}
              />
            ) : (
              <Editor
                path={buildProjectModelUriPath(projectId, activeFile.path)}
                language={monacoLanguageForPath(activeFile.path)}
                defaultValue={activeFile.content}
                keepCurrentModel={true}
                saveViewState={true}
                onChange={(val) => {
                  if (isApplyingExternalRef.current) return;
                  if (activeProjectRef.current !== projectId) return;
                  const next = val ?? '';
                  recordLocalEcho(activeFile.path, next);
                  onFileChange(activeFile.path, next);
                }}
                beforeMount={defineGbCoderTheme}
                onMount={(editor, monaco) => {
                  editorInstancesRef.current.set(group.id, editor);
                  activeGroupFileRef.current.set(group.id, { projectId, path: activeFile.path });
                  localEchoesRef.current.delete(makeProjectFileKey(projectId, activeFile.path));
                  const model = editor.getModel();
                  if (model && !model.isDisposed() && model.getValue() !== activeFile.content) {
                    const modelUriStr = model.uri?.toString?.() ?? model.uri?.path ?? '';
                    const isExistingProjectModel = isModelOwnedByProject(modelUriStr, projectId);
                    // Only seed content if this model is empty/unowned or already matches baseline;
                    // preserve live dirty buffers when switching back to an open project.
                    if (!isExistingProjectModel || !dirtySet.has(activeFile.path)) {
                      isApplyingExternalRef.current = true;
                      try {
                        model.setValue(activeFile.content);
                      } finally {
                        isApplyingExternalRef.current = false;
                      }
                    }
                  }
                  const savedViewState = workspaceSessionRegistry.getEditorViewState(
                    projectId,
                    activeFile.path,
                  );
                  if (savedViewState) {
                    try {
                      editor.restoreViewState(savedViewState as monacoEditor.editor.ICodeEditorViewState);
                    } catch {
                      // Ignore incompatible view state after external edit
                    }
                  }
                  if (isSecondary) {
                    onSplitEditorMount?.(editor, monaco);
                  } else {
                    onEditorMount(editor, monaco);
                  }
                }}
                theme={monacoThemeFor(isDark)}
                options={
                  // Mitigate upstream Monaco 0.56-0.58 HTML LineTokens mismatch and trailing '>'
                  // wrap corruption during Ctrl+A replacement while preserving completion, brackets,
                  // occurrencesHighlight, and autoSurround on all non-HTML languages (GB-QA-016).
                  monacoLanguageForPath(activeFile.path) === 'html'
                    ? { ...monacoOptions, autoSurround: 'never' }
                    : monacoOptions
                }
              />
            )
          ) : (
            /* GB Coder Branded Empty Editor */
            <div
              data-testid="empty-editor-state"
              className={`relative flex h-full w-full flex-col items-center justify-center select-none overflow-hidden px-4 py-6 sm:p-8 font-sans ${
                isDark ? 'bg-[#1f1f1f] text-[#a0a0a0]' : 'bg-[#f8f9fa] text-[#5c6370]'
              }`}
            >
              {/* GB Coder Authentic Watermark (decorative, hidden from assistive tech) */}
              <div
                aria-hidden="true"
                data-testid="empty-editor-watermark"
                className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
              >
                <img
                  src={gbcoderWatermark}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className={`object-contain select-none pointer-events-none ${
                    isDark ? 'opacity-[0.07] invert' : 'opacity-[0.06]'
                  }`}
                  style={{
                    width: 'clamp(128px, 34vmin, 264px)',
                    height: 'clamp(128px, 34vmin, 264px)',
                  }}
                />
              </div>

              {/* Action rows wired to the unified command registry */}
              <div className="relative z-10 flex w-full max-w-[300px] flex-col gap-0.5">
                {(() => {
                  const hasProjectFiles = files.length > 0;
                  const actions: Array<{
                    id: string;
                    testId: string;
                    label: string;
                    icon: string;
                    shortcut?: string[];
                  }> = hasProjectFiles
                    ? [
                        {
                          id: 'workbench.action.files.newFile',
                          testId: 'empty-editor-action-new-file',
                          label: 'New File',
                          icon: 'new-file',
                        },
                        {
                          id: 'workbench.action.quickOpen',
                          testId: 'empty-editor-action-quick-open',
                          label: 'Go to File',
                          icon: 'go-to-file',
                          shortcut: [primaryModKey, 'P'],
                        },
                        {
                          id: 'workbench.action.showCommands',
                          testId: 'empty-editor-action-commands',
                          label: 'Show All Commands',
                          icon: 'menu',
                          shortcut: [primaryModKey, 'Shift', 'P'],
                        },
                        {
                          id: 'workbench.view.codeAssist',
                          testId: 'empty-editor-action-assist',
                          label: 'Open GB Assist',
                          icon: 'comment-discussion',
                        },
                        {
                          id: 'workbench.action.terminal.toggleTerminal',
                          testId: 'empty-editor-action-terminal',
                          label: 'Toggle Terminal',
                          icon: 'terminal',
                          shortcut: [primaryModKey, '`'],
                        },
                      ]
                    : [
                        {
                          id: 'workbench.action.files.newFile',
                          testId: 'empty-editor-action-new-file',
                          label: 'New File',
                          icon: 'new-file',
                        },
                        {
                          id: 'workbench.action.files.newFolder',
                          testId: 'empty-editor-action-new-folder',
                          label: 'New Folder',
                          icon: 'new-folder',
                        },
                        ...(canOpenFolder
                          ? [
                              {
                                id: 'workbench.action.files.openFolder',
                                testId: 'empty-editor-action-open-folder',
                                label: 'Open Folder',
                                icon: 'folder-opened',
                              },
                            ]
                          : []),
                        {
                          id: 'workbench.view.codeAssist',
                          testId: 'empty-editor-action-assist',
                          label: 'Open GB Assist',
                          icon: 'comment-discussion',
                        },
                        {
                          id: 'workbench.action.showCommands',
                          testId: 'empty-editor-action-commands',
                          label: 'Show All Commands',
                          icon: 'menu',
                          shortcut: [primaryModKey, 'Shift', 'P'],
                        },
                        {
                          id: 'workbench.action.terminal.toggleTerminal',
                          testId: 'empty-editor-action-terminal',
                          label: 'Toggle Terminal',
                          icon: 'terminal',
                          shortcut: [primaryModKey, '`'],
                        },
                      ];

                  if (hasProjectFiles && canOpenFolder) {
                    actions.push({
                      id: 'workbench.action.files.openFolder',
                      testId: 'empty-editor-action-open-folder',
                      label: 'Open Folder',
                      icon: 'folder-opened',
                    });
                  }

                  return actions.map((action) => (
                    <button
                      key={action.id}
                      type="button"
                      data-testid={action.testId}
                      onClick={() => onExecuteEmptyAction?.(action.id)}
                      className={`group flex w-full min-h-[32px] items-center justify-between gap-3 rounded-[4px] px-2.5 py-1.5 text-left text-[12px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#007fd4] ${
                        isDark
                          ? 'text-[#d4d4d4] hover:bg-white/[0.06] active:bg-white/[0.1]'
                          : 'text-[#24292f] hover:bg-black/[0.05] active:bg-black/[0.09]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Codicon
                          name={action.icon}
                          className={`shrink-0 text-[14px] ${
                            isDark ? 'text-[#9d9d9d] group-hover:text-[#e5e5e5]' : 'text-[#57606a] group-hover:text-[#1f2328]'
                          }`}
                        />
                        <span className="truncate">{action.label}</span>
                      </span>
                      {action.shortcut && action.shortcut.length > 0 && (
                        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                          {action.shortcut.map((key, idx) => (
                            <React.Fragment key={`${action.id}-${key}`}>
                              {idx > 0 && (
                                <span className={isDark ? 'text-[#6e6e6e]' : 'text-[#8c959f]'}>+</span>
                              )}
                              <kbd
                                className={`rounded-[3px] border px-1.5 py-0.5 leading-none ${
                                  isDark
                                    ? 'border-[#3c3c3c] bg-[#2a2a2a] text-[#b4b4b4]'
                                    : 'border-[#d0d7de] bg-[#eef1f4] text-[#424a53]'
                                }`}
                              >
                                {key}
                              </kbd>
                            </React.Fragment>
                          ))}
                        </span>
                      )}
                    </button>
                  ));
                })()}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const group1 = layout.groups[0];
  const group2 = layout.groups[1];

  return (
    <>
      {layout.mode === 'split' && group2 ? (
        <main
          role="region"
          aria-label="Editor"
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            layout.splitDirection === 'vertical' ? 'flex-row' : 'flex-col'
          } ${isCenteredLayout ? 'max-w-5xl mx-auto w-full border-x border-[#2b2b2b]' : ''}`}
          data-testid="vscode-editor-panes"
        >
          {/* Primary Pane */}
          <div
            style={{
              [layout.splitDirection === 'vertical' ? 'width' : 'height']: `${layout.splitRatio}%`,
            }}
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            {renderGroup(group1, false, 'vscode-pane-primary')}
          </div>

          {/* Modern Split Divider Handle with smooth sash grip */}
          <div
            role="separator"
            aria-orientation={layout.splitDirection}
            onPointerDown={handleSplitResizeDown}
            className={`group shrink-0 bg-transparent hover:bg-white/5 active:bg-[#0078d4]/20 transition-colors z-10 flex items-center justify-center select-none ${
              layout.splitDirection === 'vertical' ? 'w-2 cursor-col-resize h-full' : 'h-2 cursor-row-resize w-full'
            }`}
            title="Drag to resize editor panes"
          >
            <div
              className={`rounded-full bg-[#3c3c3c] group-hover:bg-[#0078d4] transition-colors ${
                layout.splitDirection === 'vertical' ? 'h-8 w-1' : 'w-8 h-1'
              }`}
            />
          </div>

          {/* Secondary Pane */}
          <div
            style={{
              [layout.splitDirection === 'vertical' ? 'width' : 'height']: `${100 - layout.splitRatio}%`,
            }}
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            {renderGroup(group2, true, 'vscode-pane-secondary')}
          </div>
        </main>
      ) : (
        <main
          role="region"
          aria-label="Editor"
          className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#1f1f1f] ${
            isCenteredLayout ? 'max-w-5xl mx-auto w-full border-x border-[#2b2b2b]' : ''
          }`}
        >
          {renderGroup(group1, false, 'vscode-pane-single')}
        </main>
      )}

      {/* Tab Right-Click Context Menu */}
      {tabContextMenu && tabContextMenu.visible && (
        <div
          style={{ top: tabContextMenu.y, left: tabContextMenu.x }}
          className="fixed z-[999999] w-48 rounded-[4px] border border-[#3c3c3c] bg-[#252526] text-[#cccccc] shadow-2xl py-1 text-xs select-none font-sans animate-in fade-in duration-75"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="flex w-full items-center justify-between px-3 py-1 hover:bg-[#04395e] hover:text-white transition-colors cursor-pointer"
            onClick={() => {
              onCloseTab(tabContextMenu.groupId, tabContextMenu.path);
              setTabContextMenu(null);
            }}
          >
            <span>Close</span>
            <span className="text-[10px] text-[#858585] font-mono">{primaryModKey}+W</span>
          </button>
          {onCloseOtherTabs && (
            <button
              type="button"
              className="flex w-full items-center justify-between px-3 py-1 hover:bg-[#04395e] hover:text-white transition-colors cursor-pointer"
              onClick={() => {
                onCloseOtherTabs(tabContextMenu.groupId, tabContextMenu.path);
                setTabContextMenu(null);
              }}
            >
              <span>Close Others</span>
            </button>
          )}
          <div className="my-1 border-t border-[#3c3c3c]" />
          <button
            type="button"
            className="flex w-full items-center justify-between px-3 py-1 hover:bg-[#04395e] hover:text-white transition-colors cursor-pointer"
            onClick={() => {
              onSplitEditor('vertical');
              setTabContextMenu(null);
            }}
          >
            <span>Split Right</span>
            <span className="text-[10px] text-[#858585] font-mono">{primaryModKey}+\</span>
          </button>
        </div>
      )}
    </>
  );
};

export default WorkbenchEditorArea;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Codicon from '../ui/Codicon';
import { VscSelect } from '../ui/vscPrimitives';
import type { ProjectFile } from '../../types/files';
import {
  detectCrossRuntimeCommandHint,
  type DetectedTerminalProfile,
  type TerminalProfileId,
  type UnifiedConsoleSession,
} from '../../services/runtime/terminalProfiles';
import {
  cancelQueuedConsoleRuntime,
  executeConsoleInput,
  initializeConsoleRuntime,
  interruptConsoleExecution,
  resetPythonConsoleNamespace,
  restartConsoleRuntime,
} from '../../services/runtime/consoleSessionRunner';
import { terminalProfileSessionStore } from '../../services/runtime/terminalProfiles';

export interface InteractiveConsolePaneProps {
  session: UnifiedConsoleSession;
  projectFiles: ProjectFile[];
  detectedProfiles: DetectedTerminalProfile[];
  activeFilePath?: string | null;
  fontSize?: number;
  isFocused?: boolean;
  /** Number of other active console sessions sharing this target's runtime worker. */
  siblingSessionCount?: number;
  onFocus?: () => void;
  onOpenProfile?: (profileId: TerminalProfileId) => void;
  onManageRuntimes?: () => void;
  onClosePane?: () => void;
  showPaneHeader?: boolean;
}

function isIncompletePythonBlock(source: string): boolean {
  const lines = source.split('\n');
  const last = lines[lines.length - 1] ?? '';
  if (last.trim().endsWith(':')) return true;
  if (/^\s+/.test(last) && last.trim().length > 0) return true;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (const ch of source) {
    if (ch === '(') parens += 1;
    else if (ch === ')') parens -= 1;
    else if (ch === '[') brackets += 1;
    else if (ch === ']') brackets -= 1;
    else if (ch === '{') braces += 1;
    else if (ch === '}') braces -= 1;
  }
  return parens > 0 || brackets > 0 || braces > 0;
}

const STATUS_DOT_COLOR: Record<UnifiedConsoleSession['status'], string> = {
  idle: 'bg-[var(--vscode-descriptionForeground,#888888)]',
  queued: 'bg-[#cca700]',
  waiting_resources: 'bg-[#cca700]',
  initializing: 'bg-[#0078d4] animate-pulse',
  ready: 'bg-[#4ec9b0]',
  busy: 'bg-[#0078d4] animate-pulse',
  stopped: 'bg-[#858585]',
  disconnected: 'bg-[#cca700]',
  exited: 'bg-[#858585]',
  error: 'bg-[#f14c4c]',
  awaiting_trust: 'bg-[#cca700]',
};

export const InteractiveConsolePane: React.FC<InteractiveConsolePaneProps> = ({
  session,
  projectFiles,
  detectedProfiles,
  activeFilePath,
  fontSize = 13,
  isFocused = false,
  siblingSessionCount = 0,
  onFocus,
  onOpenProfile,
  onManageRuntimes,
  onClosePane,
  showPaneHeader = true,
}) => {
  const [draft, setDraft] = useState('');
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [confirmReset, setConfirmReset] = useState<'none' | 'namespace' | 'worker'>('none');
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const jqFilterInputRef = useRef<HTMLInputElement>(null);

  const isPython = session.profileId === 'python' || session.profileId === 'micropython';
  const isJq = session.profileId === 'jq';
  const isInitializing = session.status === 'initializing';
  const isExecuting = session.status === 'busy';
  const isBusy = isExecuting || isInitializing;
  const isQueued = session.status === 'queued' || session.status === 'waiting_resources';
  const isDisconnected =
    session.status === 'stopped' || session.status === 'disconnected' || session.status === 'error';
  const isTrustBlocked = session.status === 'awaiting_trust';

  const jsonFiles = useMemo(
    () =>
      projectFiles
        .map((f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, ''))
        .filter((p) => p.toLowerCase().endsWith('.json'))
        .sort(),
    [projectFiles],
  );

  // Auto-select first workspace JSON file when jq console opens with no selection
  useEffect(() => {
    if (!isJq || session.jqInputPath || session.jqInlineJson) return;
    if (jsonFiles.length > 0) {
      const preferred =
        jsonFiles.find((p) => p.toLowerCase().endsWith('input.json')) ??
        jsonFiles.find((p) => !p.toLowerCase().endsWith('package.json') && !p.toLowerCase().endsWith('package-lock.json')) ??
        jsonFiles[0];
      terminalProfileSessionStore.updateJqConfig(session.sessionId, {
        jqInputPath: preferred,
        jqInputMode: 'file',
      });
    }
  }, [isJq, jsonFiles, session.jqInputPath, session.jqInlineJson, session.sessionId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [session.entries.length, session.outputEpoch]);

  useEffect(() => {
    if (isFocused) {
      if (isJq) jqFilterInputRef.current?.focus();
      else inputRef.current?.focus();
    }
  }, [isFocused, isJq]);

  const hint = useMemo(
    () =>
      session.readOnly
        ? null
        : detectCrossRuntimeCommandHint(draft, session.profileId, detectedProfiles),
    [draft, session.profileId, session.readOnly, detectedProfiles],
  );

  const canRunActiveFile = Boolean(
    activeFilePath &&
      isPython &&
      activeFilePath.toLowerCase().endsWith('.py') &&
      !isBusy &&
      !isTrustBlocked,
  );

  const submit = useCallback(async () => {
    const text = draft;
    if (!text.trim() || isBusy || isTrustBlocked || session.readOnly) return;
    setDraft('');
    setHistoryIndex(-1);
    await executeConsoleInput(session.sessionId, text);
  }, [draft, isBusy, isTrustBlocked, session.readOnly, session.sessionId]);

  const handleHistoryKey = (e: React.KeyboardEvent, value: string, setValue: (v: string) => void) => {
    const history = session.history;
    if (history.length === 0) return false;
    if (e.key === 'ArrowUp') {
      const atStart =
        e.currentTarget instanceof HTMLTextAreaElement
          ? e.currentTarget.selectionStart === 0 && !value.includes('\n')
          : true;
      if (!atStart) return false;
      e.preventDefault();
      const nextIdx = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIdx);
      setValue(history[nextIdx]);
      return true;
    }
    if (e.key === 'ArrowDown' && historyIndex !== -1) {
      const atEnd =
        e.currentTarget instanceof HTMLTextAreaElement
          ? e.currentTarget.selectionEnd === value.length && !value.includes('\n')
          : true;
      if (!atEnd) return false;
      e.preventDefault();
      const nextIdx = historyIndex + 1;
      if (nextIdx >= history.length) {
        setHistoryIndex(-1);
        setValue('');
      } else {
        setHistoryIndex(nextIdx);
        setValue(history[nextIdx]);
      }
      return true;
    }
    return false;
  };

  const handleCopyOutput = async () => {
    const text = terminalProfileSessionStore.getOutputText(session.sessionId);
    if (!text || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleRunActiveFile = async () => {
    if (!activeFilePath || !canRunActiveFile) return;
    const clean = activeFilePath.replace(/\\/g, '/').replace(/^\/+/, '');
    await executeConsoleInput(session.sessionId, `run ${clean}`, {
      overrideMode: 'script',
      entryFile: clean,
      displayLabel: `[Run file] ${clean}`,
    });
  };

  const promptSymbol = isPython
    ? draft.includes('\n')
      ? '...'
      : '>>>'
    : isJq
      ? 'jq'
      : '>';

  return (
    <section
      className="flex h-full min-h-0 w-full flex-col bg-[var(--vscode-panel-background,var(--vscode-editor-background,#181818))] text-[var(--vscode-editor-foreground,#cccccc)]"
      data-testid={`console-pane-${session.sessionId}`}
      data-profile-id={session.profileId}
      data-target-id={session.targetId}
      data-runtime-id={session.runtimeId}
      data-namespace-id={session.namespaceId}
      aria-label={`${session.title} (${session.capabilities.honestModeLabel})`}
      onMouseDown={() => onFocus?.()}
      onFocusCapture={() => onFocus?.()}
    >
      {/* Pane header */}
      {showPaneHeader && (
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-1 border-b border-[var(--vscode-panel-border,#2b2b2b)] bg-[var(--vscode-editorGroupHeader-tabsBackground,var(--vscode-panel-background,#181818))] px-2 py-0.5 text-[11px] shrink-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <Codicon name={session.icon} className="text-[12px] shrink-0 text-[var(--vscode-textLink-foreground,#75beff)]" />
            <span className="truncate font-medium" data-testid={`console-pane-title-${session.sessionId}`}>
              {session.title}
            </span>
            <span
              className={`h-1.5 w-1.5 rounded-full shrink-0 ${STATUS_DOT_COLOR[session.status]}`}
              title={`Status: ${session.status}${session.statusDetail ? ` (${session.statusDetail})` : ''}`}
              aria-label={`Status ${session.status}`}
            />
            <span className="hidden sm:inline truncate text-[10px] text-[var(--vscode-descriptionForeground,#999999)]">
              {session.rootDir || '/'}
            </span>
            <span className="hidden md:inline rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1 text-[9px] text-[var(--vscode-descriptionForeground,#999999)]">
              {session.executionType === 'interactive-repl'
                ? 'REPL'
                : session.executionType === 'filter-console'
                  ? 'Filter'
                  : 'Output'}
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {canRunActiveFile && (
              <button
                type="button"
                onClick={() => void handleRunActiveFile()}
                title={`Run ${activeFilePath} in this console`}
                aria-label={`Run ${activeFilePath}`}
                data-testid={`console-run-file-btn-${session.sessionId}`}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] cursor-pointer"
              >
                <Codicon name="play" className="text-[10px]" />
                <span className="hidden sm:inline">Run File</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => terminalProfileSessionStore.clearOutputOnly(session.sessionId)}
              title={
                isPython
                  ? 'Clear output (keeps variables and imports)'
                  : 'Clear output'
              }
              aria-label="Clear console output"
              data-testid={`console-clear-btn-${session.sessionId}`}
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#ffffff)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] cursor-pointer"
            >
              <Codicon name="clear-all" className="text-[12px]" />
            </button>
            <button
              type="button"
              onClick={() => void handleCopyOutput()}
              title={copied ? 'Copied' : 'Copy output'}
              aria-label="Copy console output"
              data-testid={`console-copy-btn-${session.sessionId}`}
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#ffffff)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] cursor-pointer"
            >
              <Codicon name={copied ? 'check' : 'copy'} className="text-[11px]" />
            </button>
            {session.capabilities.resetState && (
              <button
                type="button"
                onClick={() => setConfirmReset('namespace')}
                title="Reset interpreter state (clears variables)"
                aria-label="Reset interpreter"
                data-testid={`console-reset-btn-${session.sessionId}`}
                className="flex h-5 items-center gap-0.5 rounded px-1 text-[10px] text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#ffffff)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] cursor-pointer"
              >
                <Codicon name="debug-restart" className="text-[11px]" />
                <span className="hidden lg:inline">Reset</span>
              </button>
            )}
            {isBusy && session.capabilities.interrupt && (
              <button
                type="button"
                onClick={() => void interruptConsoleExecution(session.sessionId)}
                title="Interrupt by restarting worker (state will be lost)"
                aria-label="Interrupt execution"
                data-testid={`console-interrupt-btn-${session.sessionId}`}
                className="flex items-center gap-0.5 rounded border border-[#cca700]/60 px-1.5 py-0.5 text-[10px] text-[#cca700] hover:bg-[#cca700]/15 cursor-pointer"
              >
                <Codicon name="debug-stop" className="text-[10px]" />
                <span>Stop</span>
              </button>
            )}
            {onClosePane && (
              <button
                type="button"
                onClick={onClosePane}
                title="Close pane"
                aria-label="Close console pane"
                data-testid={`console-close-pane-btn-${session.sessionId}`}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[#f14c4c] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] cursor-pointer"
              >
                <Codicon name="close" className="text-[12px]" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Confirmation bar for Reset Interpreter / Restart Worker */}
      {confirmReset !== 'none' && (
        <div
          role="alertdialog"
          aria-label={confirmReset === 'namespace' ? 'Confirm interpreter reset' : 'Confirm worker restart'}
          data-testid={`console-reset-confirm-${session.sessionId}`}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[#cca700]/50 bg-[#cca700]/10 px-2.5 py-1.5 text-[11px]"
        >
          <span>
            {confirmReset === 'namespace'
              ? `Reset this console interpreter namespace? Variables and imports in this console will be cleared.${siblingSessionCount > 0 ? ' Sibling consoles sharing this worker will remain intact.' : ''}`
              : siblingSessionCount > 0
                ? `Restart shared worker runtime? This will terminate the worker and clear in-memory state in this console AND ${siblingSessionCount} sibling session${siblingSessionCount === 1 ? '' : 's'} sharing ${session.targetId}.`
                : 'Restart worker runtime? Previous in-memory state does not survive worker restart.'}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const action = confirmReset;
                setConfirmReset('none');
                if (action === 'namespace') {
                  void resetPythonConsoleNamespace(session.sessionId);
                } else {
                  void restartConsoleRuntime(session.sessionId);
                }
              }}
              data-testid={`console-reset-confirm-yes-${session.sessionId}`}
              className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
            >
              Confirm Reset
            </button>
            <button
              type="button"
              onClick={() => setConfirmReset('none')}
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.08))] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Status banners: queued / waiting / disconnected / trust */}
      {isQueued && (
        <div
          role="status"
          data-testid={`console-queued-banner-${session.sessionId}`}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[#cca700]/50 bg-[#cca700]/10 px-2.5 py-1.5 text-[11px]"
        >
          <span className="min-w-0 break-words">
            {session.statusDetail || 'Queued awaiting available runtime capacity.'}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void cancelQueuedConsoleRuntime(session.sessionId)}
              data-testid={`console-cancel-queue-btn-${session.sessionId}`}
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] cursor-pointer"
            >
              Cancel
            </button>
            {onManageRuntimes && (
              <button
                type="button"
                onClick={onManageRuntimes}
                className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
              >
                Manage Runtimes
              </button>
            )}
          </div>
        </div>
      )}

      {isInitializing && (
        <div
          role="status"
          data-testid={`console-initializing-banner-${session.sessionId}`}
          className="flex items-center gap-2 border-b border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editorWidget-background,#252526)] px-2.5 py-1 text-[11px] text-[var(--vscode-descriptionForeground,#cccccc)]"
        >
          <Codicon name="loading" className="text-[11px] animate-spin shrink-0" />
          <span className="truncate">{session.statusDetail || `Initializing ${session.runtimeId} runtime...`}</span>
        </div>
      )}

      {isDisconnected && (
        <div
          role="status"
          data-testid={`console-disconnected-banner-${session.sessionId}`}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editorWidget-background,#252526)] px-2.5 py-1.5 text-[11px]"
        >
          <span className="min-w-0 break-words text-[var(--vscode-descriptionForeground,#cccccc)]">
            {session.statusDetail || 'Runtime is stopped. Previous state does not survive restart.'}
          </span>
          <button
            type="button"
            onClick={() => void initializeConsoleRuntime(session.sessionId)}
            data-testid={`console-reconnect-btn-${session.sessionId}`}
            className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer shrink-0"
          >
            {session.status === 'error' ? 'Retry Runtime' : 'Reconnect Runtime'}
          </button>
        </div>
      )}

      {isTrustBlocked && (
        <div
          role="alert"
          data-testid={`console-trust-banner-${session.sessionId}`}
          className="border-b border-[#cca700]/50 bg-[#cca700]/10 px-2.5 py-1.5 text-[11px] text-[#cca700]"
        >
          {session.statusDetail || 'Execution is paused until you approve Trust & Run for this project.'}
        </div>
      )}

      {/* jq input source selector & flags */}
      {isJq && (
        <div className="flex flex-col gap-1.5 border-b border-[var(--vscode-panel-border,#2b2b2b)] px-2.5 py-1.5 text-[11px] shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1" role="group" aria-label="jq JSON input source">
              <button
                type="button"
                aria-pressed={session.jqInputMode === 'file'}
                onClick={() =>
                  terminalProfileSessionStore.updateJqConfig(session.sessionId, { jqInputMode: 'file' })
                }
                data-testid={`jq-mode-file-${session.sessionId}`}
                className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer ${
                  session.jqInputMode === 'file'
                    ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-focusBorder,#0078d4)]/20 text-[var(--vscode-foreground,#ffffff)]'
                    : 'border-[var(--vscode-widget-border,#3c3c3c)] text-[var(--vscode-descriptionForeground,#999999)]'
                }`}
              >
                File
              </button>
              <button
                type="button"
                aria-pressed={session.jqInputMode === 'inline'}
                onClick={() =>
                  terminalProfileSessionStore.updateJqConfig(session.sessionId, { jqInputMode: 'inline' })
                }
                data-testid={`jq-mode-inline-${session.sessionId}`}
                className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer ${
                  session.jqInputMode === 'inline'
                    ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-focusBorder,#0078d4)]/20 text-[var(--vscode-foreground,#ffffff)]'
                    : 'border-[var(--vscode-widget-border,#3c3c3c)] text-[var(--vscode-descriptionForeground,#999999)]'
                }`}
              >
                Inline JSON
              </button>
            </div>

            {session.jqInputMode === 'file' && (
              <div className="min-w-[140px] max-w-[240px] flex-1">
                <VscSelect
                  ariaLabel="JSON input file"
                  testId={`jq-file-select-${session.sessionId}`}
                  value={session.jqInputPath}
                  onChange={(val) =>
                    terminalProfileSessionStore.updateJqConfig(session.sessionId, {
                      jqInputPath: val,
                      jqInputMode: 'file',
                    })
                  }
                  options={
                    jsonFiles.length > 0
                      ? jsonFiles.map((p) => ({ value: p, label: p }))
                      : [{ value: '', label: 'No JSON files found' }]
                  }
                />
              </div>
            )}

            <div className="flex items-center gap-1" role="group" aria-label="jq flags">
              {['-r', '-c', '-S'].map((flag) => {
                const active = session.jqFlags.includes(flag);
                return (
                  <button
                    key={flag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      const next = active
                        ? session.jqFlags.filter((f) => f !== flag)
                        : [...session.jqFlags, flag];
                      terminalProfileSessionStore.updateJqConfig(session.sessionId, { jqFlags: next });
                    }}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                      active
                        ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-focusBorder,#0078d4)]/20'
                        : 'border-[var(--vscode-widget-border,#3c3c3c)] text-[var(--vscode-descriptionForeground,#999999)]'
                    }`}
                  >
                    {flag}
                  </button>
                );
              })}
            </div>
          </div>

          {session.jqInputMode === 'inline' && (
            <textarea
              aria-label="Inline JSON input"
              data-testid={`jq-inline-json-${session.sessionId}`}
              value={session.jqInlineJson}
              onChange={(e) =>
                terminalProfileSessionStore.updateJqConfig(session.sessionId, {
                  jqInlineJson: e.target.value,
                })
              }
              rows={3}
              placeholder='{"items": [{"name": "alpha"}, {"name": "beta"}]}'
              className="w-full resize-y rounded border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1e1e1e)] px-2 py-1 font-mono text-[11px] text-[var(--vscode-input-foreground,#cccccc)] focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
            />
          )}
        </div>
      )}

      {/* Output log */}
      <div
        ref={scrollRef}
        role="log"
        aria-live="polite"
        aria-label={`${session.title} output`}
        data-testid={`console-output-${session.sessionId}`}
        style={{ fontSize }}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-2 font-mono leading-relaxed select-text"
      >
        <div className="mb-2 text-[11px] text-[var(--vscode-descriptionForeground,#888888)]">
          {session.capabilities.honestModeLabel}
          {isPython && ' (isolated session namespace; Clear Output preserves variables)'}
        </div>

        {session.entries.length === 0 ? (
          <div className="text-[11px] text-[var(--vscode-descriptionForeground,#777777)]">
            {isPython
              ? 'Type a Python expression or statement below and press Enter. Use Shift+Enter for multi-line blocks.'
              : isJq
                ? 'Enter a jq filter such as .items[].name and press Run.'
                : session.readOnly
                  ? 'Output stream ready.'
                  : 'Enter input below and press Enter.'}
          </div>
        ) : (
          session.entries.map((entry) => (
            <pre
              key={entry.id}
              className={`m-0 whitespace-pre-wrap break-words font-mono ${
                entry.stream === 'stdin'
                  ? 'text-[var(--vscode-textLink-foreground,#4ec9b0)]'
                  : entry.stream === 'stderr'
                    ? 'text-[#f48771]'
                    : entry.stream === 'result'
                      ? 'text-[var(--vscode-charts-yellow,#dcdcaa)]'
                      : entry.stream === 'system'
                        ? 'text-[var(--vscode-descriptionForeground,#888888)] italic'
                        : 'text-[var(--vscode-editor-foreground,#e0e0e0)]'
              }`}
            >
              {entry.stream === 'stdin'
                ? `${isPython ? '>>> ' : isJq ? 'jq> ' : '> '}${entry.text}`
                : entry.stream === 'result'
                  ? `${entry.text}`
                  : entry.text}
            </pre>
          ))
        )}
      </div>

      {/* Cross-runtime hint (user-controlled only, never auto-executes elsewhere) */}
      {hint && onOpenProfile && (
        <div
          data-testid={`console-cross-runtime-hint-${session.sessionId}`}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editorWidget-background,#252526)] px-2.5 py-1 text-[10.5px]"
        >
          <span className="min-w-0 break-words text-[var(--vscode-descriptionForeground,#cccccc)]">
            {hint.reason}
          </span>
          <button
            type="button"
            onClick={() => onOpenProfile(hint.suggestedProfileId)}
            className="rounded border border-[var(--vscode-focusBorder,#0078d4)] px-2 py-0.5 text-[10px] text-[var(--vscode-textLink-foreground,#75beff)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.08))] cursor-pointer shrink-0"
          >
            {hint.suggestedLabel}
          </button>
        </div>
      )}

      {/* Input area */}
      {!session.readOnly && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="flex items-start gap-1.5 border-t border-[var(--vscode-panel-border,#2b2b2b)] px-2.5 py-1.5 shrink-0"
        >
          <span
            aria-hidden="true"
            className="pt-1 font-mono text-[12px] font-semibold text-[var(--vscode-textLink-foreground,#4ec9b0)] select-none shrink-0"
          >
            {promptSymbol}
          </span>

          {isJq ? (
            <input
              ref={jqFilterInputRef}
              type="text"
              value={draft}
              disabled={isTrustBlocked}
              aria-label="jq filter expression"
              data-testid={`console-input-${session.sessionId}`}
              placeholder=".items[].name"
              onChange={(e) => {
                setDraft(e.target.value);
                setHistoryIndex(-1);
              }}
              onKeyDown={(e) => {
                handleHistoryKey(e, draft, setDraft);
              }}
              style={{ fontSize }}
              className="min-w-0 flex-1 rounded border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1e1e1e)] px-2 py-0.5 font-mono text-[var(--vscode-input-foreground,#e0e0e0)] focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none disabled:opacity-50"
            />
          ) : (
            <textarea
              ref={inputRef}
              rows={Math.min(6, Math.max(1, draft.split('\n').length))}
              value={draft}
              disabled={isTrustBlocked}
              aria-label={`${session.title} input`}
              data-testid={`console-input-${session.sessionId}`}
              placeholder={
                isPython
                  ? 'Enter Python code (Enter to run, Shift+Enter for newline)...'
                  : 'Enter expression...'
              }
              onChange={(e) => {
                setDraft(e.target.value);
                setHistoryIndex(-1);
              }}
              onKeyDown={(e) => {
                if (handleHistoryKey(e, draft, setDraft)) return;
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submit();
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  if (isPython && draft.includes('\n') && isIncompletePythonBlock(draft)) {
                    return;
                  }
                  if (isPython && draft.trim().endsWith(':')) {
                    return;
                  }
                  e.preventDefault();
                  void submit();
                } else if (e.key === 'l' && e.ctrlKey) {
                  e.preventDefault();
                  terminalProfileSessionStore.clearOutputOnly(session.sessionId);
                }
              }}
              style={{ fontSize }}
              className="min-w-0 flex-1 resize-none rounded border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1e1e1e)] px-2 py-0.5 font-mono leading-snug text-[var(--vscode-input-foreground,#e0e0e0)] focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none disabled:opacity-50"
            />
          )}

          <button
            type="submit"
            disabled={isBusy || isTrustBlocked || !draft.trim()}
            data-testid={`console-submit-btn-${session.sessionId}`}
            className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
          >
            {isExecuting ? 'Running...' : isInitializing ? 'Starting...' : 'Run'}
          </button>
        </form>
      )}
    </section>
  );
};

export default InteractiveConsolePane;

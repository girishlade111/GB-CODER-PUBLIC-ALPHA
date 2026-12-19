import React, { useEffect, useMemo, useRef, useState } from 'react';
import Codicon from '../ui/Codicon';
import type {
  IdeWorkspaceSnapshot,
  RuntimeTargetViewModel,
} from '../../services/runtime/ideRuntimeBridge';
import type { FileSyncConflict } from '../../services/runtime/canonicalFileSyncCoordinator';
import type { TerminalEntry } from '../../services/runtime/terminalRouter';
import { EcosystemPackagesPanel } from './EcosystemPackagesPanel';
import { OrchestrationPanel } from './OrchestrationPanel';
import type { ProjectFile } from '../../types/files';

const PREF_ADVANCED_KEY = 'gb-coder-runtime-ui-advanced-v1';

export interface RuntimeManagerPanelProps {
  snapshot: IdeWorkspaceSnapshot;
  isScanning?: boolean;
  isBusyTargetId?: string | null;
  errorMessage?: string | null;
  onScanWorkspace: () => void;
  onRunTarget: (targetId: string, options?: { engineId?: string; experimentalConfirmed?: boolean }) => void;
  onStopTarget: (targetId: string) => void;
  onRestartSession: (sessionId: string) => void;
  onInterruptSession: (sessionId: string) => void;
  onSelectOverride: (input: { subprojectId: string; targetId: string; engineId: string }) => void;
  onResetPreference: (input: { subprojectId: string; targetId: string }) => void;
  onApproveTrust: () => void;
  onClearCache: (engineId?: string) => void;
  onStopIdle: () => void;
  onStopAll: () => void;
  onResolveConflict: (
    conflictId: string,
    strategy: 'keep-local' | 'accept-incoming' | 'manual',
    manualContent?: string,
  ) => void;
  terminalEntries?: (sessionId: string) => TerminalEntry[];
  onSelectTerminalSession?: (sessionId: string) => void;
  activeTerminalSessionId?: string | null;
  onSendTerminalInput?: (sessionId: string, input: string) => void;
  onInterruptTerminal?: (sessionId: string) => void;
  projectFiles?: ProjectFile[];
  onRunTestsInTerminal?: (command: string) => void;
}

interface ListboxOption {
  value: string;
  label: string;
  subtitle?: string;
  disabled?: boolean;
}

const RuntimePickerListbox: React.FC<{
  label: string;
  value: string;
  options: ListboxOption[];
  onChange: (value: string) => void;
  testId?: string;
}> = ({ label, value, options, onChange, testId }) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  const move = (delta: number) => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let i = 0; i < options.length; i += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next].disabled) {
        setActiveIndex(next);
        break;
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const idx = Math.max(0, options.findIndex((o) => o.value === value));
      setActiveIndex(idx);
      setOpen(true);
      return;
    }
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveIndex(Math.max(0, options.length - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const chosen = options[activeIndex];
      if (chosen && !chosen.disabled) {
        onChange(chosen.value);
        setOpen(false);
      }
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        type="button"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="listbox"
        data-testid={testId}
        onClick={() => {
          const idx = Math.max(0, options.findIndex((o) => o.value === value));
          setActiveIndex(idx);
          setOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyDown}
        className="flex w-full items-center justify-between gap-2 rounded-[3px] border border-[var(--vscode-dropdown-border,#3c3c3c)] bg-[var(--vscode-dropdown-background,#252526)] px-2 py-1 text-left text-[11px] text-[var(--vscode-dropdown-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))] focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder,#0078d4)] cursor-pointer"
      >
        <span className="truncate">{selected ? selected.label : 'Select runtime'}</span>
        <Codicon name={open ? 'chevron-up' : 'chevron-down'} className="text-[11px] shrink-0 opacity-80" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="absolute left-0 right-0 top-full z-50 mt-0.5 max-h-52 overflow-y-auto rounded-[3px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] py-1 shadow-xl"
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isFocused = idx === activeIndex;
            return (
              <div
                key={opt.value}
                role="option"
                aria-selected={isSelected}
                aria-disabled={opt.disabled}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  if (opt.disabled) return;
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex flex-col px-2.5 py-1.5 text-[11px] ${
                  opt.disabled
                    ? 'cursor-not-allowed opacity-50'
                    : isFocused
                      ? 'cursor-pointer bg-[var(--vscode-list-activeSelectionBackground,#04395e)] text-white'
                      : 'cursor-pointer text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium truncate">{opt.label}</span>
                  {isSelected && <Codicon name="check" className="text-[11px] shrink-0" />}
                </div>
                {opt.subtitle && (
                  <span className="text-[10px] opacity-75 truncate">{opt.subtitle}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

function readInitialAdvancedPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PREF_ADVANCED_KEY) === 'true';
  } catch {
    return false;
  }
}

export const RuntimeManagerPanel: React.FC<RuntimeManagerPanelProps> = ({
  snapshot,
  isScanning = false,
  isBusyTargetId = null,
  errorMessage = null,
  onScanWorkspace,
  onRunTarget,
  onStopTarget,
  onRestartSession,
  onInterruptSession,
  onSelectOverride,
  onResetPreference,
  onApproveTrust,
  onClearCache,
  onStopIdle,
  onStopAll,
  onResolveConflict,
  terminalEntries,
  onSelectTerminalSession,
  activeTerminalSessionId,
  onSendTerminalInput,
  onInterruptTerminal,
  projectFiles = [],
  onRunTestsInTerminal,
}) => {
  const [showAdvanced, setShowAdvanced] = useState<boolean>(readInitialAdvancedPref);
  const [expandedLogsTargetId, setExpandedLogsTargetId] = useState<string | null>(null);
  const [expandedCompatTargetId, setExpandedCompatTargetId] = useState<string | null>(null);
  const [expandedConfigTargetId, setExpandedConfigTargetId] = useState<string | null>(null);
  const [experimentalConfirmedIds, setExperimentalConfirmedIds] = useState<Record<string, boolean>>({});
  const [manualMergeDrafts, setManualMergeDrafts] = useState<Record<string, string>>({});
  const [manualMergeOpenId, setManualMergeOpenId] = useState<string | null>(null);
  const [terminalDraft, setTerminalDraft] = useState('');
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);

  const toggleAdvanced = () => {
    setShowAdvanced((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(PREF_ADVANCED_KEY, String(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const hasActiveSessions = snapshot.sessions.some((s) => s.state !== 'stopped');
  const activeTerminal = useMemo(
    () =>
      snapshot.terminals.find((t) => t.sessionId === activeTerminalSessionId) ??
      snapshot.terminals[0] ??
      null,
    [snapshot.terminals, activeTerminalSessionId],
  );
  const activeTerminalLines =
    activeTerminal && terminalEntries ? terminalEntries(activeTerminal.sessionId) : [];

  const renderConflictCard = (conflict: FileSyncConflict) => {
    const isManualOpen = manualMergeOpenId === conflict.id;
    const draft = manualMergeDrafts[conflict.id] ?? conflict.currentContent;
    return (
      <div
        key={conflict.id}
        data-testid={`runtime-conflict-${conflict.id}`}
        className="rounded-[4px] border border-[#cca700]/60 bg-[#cca700]/10 p-2 text-[11px] flex flex-col gap-1.5"
      >
        <div className="flex items-center gap-1.5 font-medium text-[#f5d67b]">
          <Codicon name="warning" className="text-[12px] shrink-0" />
          <span className="truncate">{conflict.path}</span>
        </div>
        <div className="text-[10px] text-[var(--vscode-descriptionForeground,#a0a0a0)]">
          Base rev {conflict.baseRevision}, local rev {conflict.currentRevision} ({conflict.currentOrigin}), incoming ({conflict.incomingOrigin}).
        </div>
        <div className="grid grid-cols-2 gap-1 text-[10px]">
          <pre className="max-h-20 overflow-auto rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] p-1 font-mono whitespace-pre-wrap">
            {conflict.currentContent}
          </pre>
          <pre className="max-h-20 overflow-auto rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] p-1 font-mono whitespace-pre-wrap">
            {conflict.incomingContent}
          </pre>
        </div>
        {isManualOpen && (
          <textarea
            aria-label={`Manual merge content for ${conflict.path}`}
            value={draft}
            onChange={(e) =>
              setManualMergeDrafts((prev) => ({ ...prev, [conflict.id]: e.target.value }))
            }
            rows={4}
            className="w-full rounded border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1e1e1e)] p-1.5 font-mono text-[10px] text-[var(--vscode-input-foreground,#cccccc)] focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder,#0078d4)]"
          />
        )}
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => onResolveConflict(conflict.id, 'keep-local')}
            className="rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-[var(--vscode-button-secondaryBackground,#3a3d41)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-secondaryHoverBackground,#45494e)] cursor-pointer"
          >
            Keep Local
          </button>
          <button
            type="button"
            onClick={() => onResolveConflict(conflict.id, 'accept-incoming')}
            className="rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-[var(--vscode-button-secondaryBackground,#3a3d41)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-secondaryHoverBackground,#45494e)] cursor-pointer"
          >
            Accept Incoming
          </button>
          {!isManualOpen ? (
            <button
              type="button"
              onClick={() => setManualMergeOpenId(conflict.id)}
              className="rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-transparent px-2 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 cursor-pointer"
            >
              Manual Merge
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onResolveConflict(conflict.id, 'manual', draft);
                setManualMergeOpenId(null);
              }}
              className="rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
            >
              Save Merged
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderTargetCard = (vm: RuntimeTargetViewModel) => {
    const { target, subproject, resolution, descriptor, session, disabledReasons } = vm;
    const isRunning = session && (session.state === 'running' || session.state === 'ready' || session.state === 'idle');
    const isBusy = isBusyTargetId === target.id;
    const needsExperimentalConfirm =
      resolution.status === 'confirmation-required' ||
      descriptor?.supportLevel === 'experimental';
    const isConfirmed = Boolean(experimentalConfirmedIds[target.id]);
    const isRunBlockedByConfirm = needsExperimentalConfirm && !isConfirmed && !isRunning;

    const options: ListboxOption[] = [
      ...resolution.rankedCandidates.map((c) => ({
        value: c.engineId,
        label: `${c.engineId}${c.engineId === resolution.selectedEngineId ? ' (selected)' : ''}`,
        subtitle: `${c.supportLevel} | score ${c.score}`,
      })),
      ...resolution.plannedCandidates.map((c) => ({
        value: c.engineId,
        label: `${c.engineId} (planned)`,
        subtitle: 'No executable browser adapter yet',
        disabled: true,
      })),
    ];

    const selectedValue =
      session?.engineId ??
      resolution.selectedEngineId ??
      resolution.rankedCandidates[0]?.engineId ??
      '';

    return (
      <article
        key={target.id}
        data-testid={`runtime-target-${target.id}`}
        className="rounded-[4px] border border-[var(--vscode-widget-border,#2b2b2b)] bg-[var(--vscode-sideBarSectionHeader-background,rgba(255,255,255,0.03))] p-2.5 flex flex-col gap-2"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  session?.state === 'failed'
                    ? 'bg-[#f14c4c]'
                    : session?.state === 'running'
                      ? 'bg-[#0078d4] animate-pulse'
                      : session?.state === 'ready' || session?.state === 'idle'
                        ? 'bg-[#4ec9b0]'
                        : 'bg-[#6e7681]'
                }`}
              />
              <h4 className="text-[12px] font-semibold text-[var(--vscode-foreground,#e0e0e0)] truncate">
                {target.name}
              </h4>
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)] truncate">
              {descriptor ? `${descriptor.name} v${descriptor.version}` : 'No runtime selected'} | {target.kind}
            </div>
          </div>
          <span className="shrink-0 rounded-[3px] border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--vscode-foreground,#cccccc)]">
            {session ? session.state : resolution.status}
          </span>
        </div>

        {/* Metadata pills */}
        <div className="flex flex-wrap gap-1 text-[10px]">
          <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]">
            compat: {resolution.compatibilityLevel}
          </span>
          <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]">
            cache: {vm.cached ? 'cached' : 'cold'}
          </span>
          {vm.memoryTier && (
            <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]">
              mem: {vm.memoryTier} (est.)
            </span>
          )}
          {vm.estimatedDownloadMb !== null && (
            <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]">
              dl: ~{vm.estimatedDownloadMb}MB (est.)
            </span>
          )}
          {session?.startupMs !== null && session?.startupMs !== undefined && (
            <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]">
              boot: {session.startupMs}ms
            </span>
          )}
          {descriptor && (
            <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]">
              license: {descriptor.license.commercialUseStatus}
            </span>
          )}
        </div>

        {/* Active task or trust / licensing / rejection messages */}
        {session?.activeTaskId && (
          <div className="text-[10px] font-mono text-[#4ec9b0]">
            Active task: {session.activeTaskId}
          </div>
        )}

        {!resolution.trustAllowed && (
          <div className="rounded border border-[#cca700]/60 bg-[#cca700]/10 p-1.5 text-[10px] text-[#f5d67b] flex flex-col gap-1">
            <span>{resolution.trustReason ?? 'Trust approval required before running.'}</span>
            <button
              type="button"
              data-testid={`runtime-approve-trust-${target.id}`}
              onClick={onApproveTrust}
              className="self-start rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
            >
              Approve Project Trust
            </button>
          </div>
        )}

        {descriptor?.license.commercialUseStatus === 'review-required' && (
          <div className="rounded border border-[#cca700]/50 bg-[#cca700]/10 p-1.5 text-[10px] text-[#f5d67b]">
            License review required for commercial redistribution ({descriptor.license.spdx}).
          </div>
        )}

        {needsExperimentalConfirm && !isRunning && resolution.trustAllowed && !disabledReasons.run && (
          <label className="flex items-start gap-1.5 text-[10px] text-[var(--vscode-descriptionForeground,#b0b0b0)] cursor-pointer">
            <input
              type="checkbox"
              checked={isConfirmed}
              data-testid={`runtime-confirm-exp-${target.id}`}
              onChange={(e) =>
                setExperimentalConfirmedIds((prev) => ({
                  ...prev,
                  [target.id]: e.target.checked,
                }))
              }
              className="mt-0.5"
            />
            <span>Confirm experimental browser runtime ({descriptor?.name ?? 'engine'})</span>
          </label>
        )}

        {disabledReasons.run && resolution.trustAllowed && (
          <div className="text-[10px] text-[var(--vscode-errorForeground,#f48771)]">
            {disabledReasons.run}
          </div>
        )}

        {/* Primary beginner-friendly action row */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={Boolean(disabledReasons.run) || isRunBlockedByConfirm || isBusy}
            title={
              disabledReasons.run ??
              (isRunBlockedByConfirm ? 'Confirm experimental runtime checkbox first.' : 'Run in browser')
            }
            data-testid={`runtime-run-${target.id}`}
            onClick={() =>
              onRunTarget(target.id, {
                engineId: selectedValue || undefined,
                experimentalConfirmed: isConfirmed || !needsExperimentalConfirm,
              })
            }
            className="flex items-center gap-1 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            <Codicon name={isBusy ? 'loading' : 'play'} className={`text-[11px] ${isBusy ? 'animate-spin' : ''}`} />
            <span>{isBusy ? 'Starting...' : 'Run'}</span>
          </button>

          <button
            type="button"
            disabled={Boolean(disabledReasons.stop)}
            title={disabledReasons.stop ?? 'Stop this runtime session'}
            data-testid={`runtime-stop-${target.id}`}
            onClick={() => onStopTarget(target.id)}
            className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-[var(--vscode-button-secondaryBackground,#3a3d41)] px-2 py-1 text-[11px] text-white hover:bg-[var(--vscode-button-secondaryHoverBackground,#45494e)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Codicon name="debug-stop" className="text-[11px]" />
            <span>Stop</span>
          </button>

          <button
            type="button"
            disabled={Boolean(disabledReasons.restart) || !session}
            title={disabledReasons.restart ?? 'Restart this runtime session'}
            data-testid={`runtime-restart-${target.id}`}
            onClick={() => session && onRestartSession(session.sessionId)}
            className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-transparent px-2 py-1 text-[11px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Codicon name="debug-restart" className="text-[11px]" />
            <span>Restart</span>
          </button>

          <button
            type="button"
            disabled={Boolean(disabledReasons.interrupt) || !session}
            title={disabledReasons.interrupt ?? 'Interrupt active execution'}
            data-testid={`runtime-interrupt-${target.id}`}
            onClick={() => session && onInterruptSession(session.sessionId)}
            className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-transparent px-2 py-1 text-[11px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Codicon name="debug-pause" className="text-[11px]" />
            <span>Interrupt</span>
          </button>
        </div>

        {/* Advanced controls */}
        {showAdvanced && (
          <div className="mt-1 pt-2 border-t border-[var(--vscode-widget-border,#2b2b2b)] flex flex-col gap-2">
            {options.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-wider text-[var(--vscode-descriptionForeground,#9a9a9a)]">
                  Select or Switch Runtime
                </span>
                <RuntimePickerListbox
                  label={`Select runtime for ${target.name}`}
                  value={selectedValue}
                  options={options}
                  testId={`runtime-picker-${target.id}`}
                  onChange={(engineId) =>
                    onSelectOverride({
                      subprojectId: subproject.id,
                      targetId: target.id,
                      engineId,
                    })
                  }
                />
              </div>
            )}

            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() =>
                  setExpandedConfigTargetId((prev) => (prev === target.id ? null : target.id))
                }
                className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 cursor-pointer"
              >
                Configure
              </button>
              <button
                type="button"
                onClick={() =>
                  setExpandedLogsTargetId((prev) => (prev === target.id ? null : target.id))
                }
                className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 cursor-pointer"
              >
                View Logs ({vm.logs.length})
              </button>
              <button
                type="button"
                onClick={() =>
                  setExpandedCompatTargetId((prev) => (prev === target.id ? null : target.id))
                }
                className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 cursor-pointer"
              >
                View Compatibility
              </button>
              <button
                type="button"
                disabled={Boolean(disabledReasons.clearCache) || !descriptor}
                title={disabledReasons.clearCache ?? 'Clear cached runtime assets'}
                onClick={() => descriptor && onClearCache(descriptor.id)}
                className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                Clear Cache
              </button>
            </div>

            {expandedConfigTargetId === target.id && (
              <div className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] p-2 text-[10px] flex flex-col gap-1.5">
                <div>
                  Applied preference:{' '}
                  <span className="font-mono">
                    {resolution.appliedPreference
                      ? `${resolution.appliedPreference.engineId} (${resolution.appliedPreference.scope})`
                      : 'auto'}
                  </span>
                </div>
                {resolution.stalePreferenceWarning && (
                  <div className="text-[#f5d67b]">{resolution.stalePreferenceWarning}</div>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onResetPreference({
                      subprojectId: subproject.id,
                      targetId: target.id,
                    })
                  }
                  className="self-start rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10 cursor-pointer"
                >
                  Reset Preference
                </button>
              </div>
            )}

            {expandedCompatTargetId === target.id && (
              <div className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] p-2 text-[10px] flex flex-col gap-1">
                <div className="font-medium">Selection Rationale & Limitations</div>
                {resolution.requiredUserAction && <div>Action: {resolution.requiredUserAction}</div>}
                {resolution.evidence.length > 0 && (
                  <div>Evidence: {resolution.evidence.slice(0, 3).join('; ')}</div>
                )}
                {resolution.limitations.length > 0 && (
                  <div>Limitations: {resolution.limitations.slice(0, 3).join('; ')}</div>
                )}
                {resolution.rejectionReasons.length > 0 && (
                  <div className="text-[#f48771]">
                    Rejected: {resolution.rejectionReasons.slice(0, 3).join('; ')}
                  </div>
                )}
              </div>
            )}

            {expandedLogsTargetId === target.id && (
              <div className="max-h-36 overflow-y-auto rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] p-1.5 font-mono text-[10px]">
                {vm.logs.length === 0 ? (
                  <div className="opacity-60">No session logs recorded yet.</div>
                ) : (
                  vm.logs.map((entry, idx) => (
                    <div
                      key={`${entry.at}-${idx}`}
                      className={
                        entry.stream === 'stderr'
                          ? 'text-[#f48771]'
                          : entry.stream === 'system'
                            ? 'text-[#858585]'
                            : 'text-[var(--vscode-foreground,#cccccc)]'
                      }
                    >
                      {entry.text}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </article>
    );
  };

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-[var(--vscode-sideBar-background,#181818)] text-[var(--vscode-sideBar-foreground,#cccccc)] font-sans"
      data-testid="runtime-manager-panel"
      aria-label="Runtime Manager"
    >
      {/* Header actions */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--vscode-sideBarSectionHeader-border,#2b2b2b)] px-3 py-2 shrink-0">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider truncate">
            Browser Runtimes
          </div>
          <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)] truncate">
            {snapshot.statusSummary.label} | {snapshot.resources.activeCount} active
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onScanWorkspace}
            title="Rescan workspace passively (no runtime boot)"
            aria-label="Rescan workspace"
            data-testid="runtime-rescan-btn"
            className="rounded p-1 hover:bg-white/10 cursor-pointer"
          >
            <Codicon name={isScanning ? 'loading' : 'refresh'} className={`text-[13px] ${isScanning ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={toggleAdvanced}
            title={showAdvanced ? 'Hide advanced controls' : 'Show advanced controls'}
            aria-pressed={showAdvanced}
            data-testid="runtime-toggle-advanced"
            className={`rounded px-1.5 py-0.5 text-[10px] border cursor-pointer ${
              showAdvanced
                ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-focusBorder,#0078d4)]/20 text-white'
                : 'border-[var(--vscode-widget-border,#3c3c3c)] text-[var(--vscode-descriptionForeground,#b0b0b0)] hover:bg-white/10'
            }`}
          >
            Advanced
          </button>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 flex flex-col gap-3">
        {errorMessage && (
          <div
            role="alert"
            className="rounded-[4px] border border-[#f14c4c]/60 bg-[#f14c4c]/10 p-2 text-[11px] text-[#f48771]"
          >
            {errorMessage}
          </div>
        )}

        {/* Global actions & resource readout */}
        <div className="flex flex-col gap-1.5 rounded-[4px] border border-[var(--vscode-widget-border,#2b2b2b)] bg-[var(--vscode-editor-background,#1e1e1e)]/60 p-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={!hasActiveSessions}
              onClick={onStopIdle}
              data-testid="runtime-stop-idle-btn"
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Stop Idle
            </button>
            <button
              type="button"
              disabled={!hasActiveSessions}
              onClick={onStopAll}
              data-testid="runtime-stop-all-btn"
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Stop All
            </button>
            <button
              type="button"
              onClick={() => onClearCache()}
              data-testid="runtime-clear-all-cache-btn"
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10 cursor-pointer"
            >
              Clear Cache
            </button>
          </div>
          <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)]">
            Memory: ~{snapshot.resources.estimatedTotalMemoryMb}MB (est.) | Sync files: {snapshot.syncDiagnostics.fileCount} | Mounts: {snapshot.syncDiagnostics.mountCount}
          </div>
          {snapshot.resources.warnings.length > 0 && (
            <div className="text-[10px] text-[#f5d67b]">
              {snapshot.resources.warnings[0]}
            </div>
          )}
        </div>

        {/* Filesystem conflicts */}
        {snapshot.conflicts.length > 0 && (
          <div className="flex flex-col gap-1.5" data-testid="runtime-conflicts-section">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#f5d67b]">
              Filesystem Conflicts ({snapshot.conflicts.length})
            </div>
            {snapshot.conflicts.map(renderConflictCard)}
          </div>
        )}

        {/* Loading / Empty states */}
        {isScanning && snapshot.groups.length === 0 && (
          <div className="py-6 text-center text-[11px] text-[var(--vscode-descriptionForeground,#9a9a9a)]">
            Scanning workspace passively...
          </div>
        )}

        {!isScanning && snapshot.groups.length === 0 && (
          <div className="rounded-[4px] border border-[var(--vscode-widget-border,#2b2b2b)] p-4 text-center text-[11px] text-[var(--vscode-descriptionForeground,#9a9a9a)] flex flex-col gap-2">
            <span>No runnable targets detected yet.</span>
            <button
              type="button"
              onClick={onScanWorkspace}
              className="self-center rounded bg-[var(--vscode-button-background,#0078d4)] px-3 py-1 text-[11px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
            >
              Scan Project
            </button>
          </div>
        )}

        {/* Workspace -> Subproject -> RunTarget groups */}
        {snapshot.groups.map((group) => (
          <div key={group.subproject.id} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--vscode-descriptionForeground,#b0b0b0)] truncate">
                {group.subproject.name} ({group.subproject.rootPath || '/'})
              </span>
              <span className="text-[10px] text-[var(--vscode-descriptionForeground,#858585)] shrink-0">
                {group.targets.length} target{group.targets.length === 1 ? '' : 's'}
              </span>
            </div>
            {group.targets.map(renderTargetCard)}
          </div>
        ))}

        {/* Terminal Router section */}
        {snapshot.terminals.length > 0 && onSendTerminalInput && (
          <div
            className="rounded-[4px] border border-[var(--vscode-widget-border,#2b2b2b)] bg-[var(--vscode-editor-background,#1e1e1e)]/80 p-2 flex flex-col gap-2"
            data-testid="runtime-terminal-router"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider">
                Runtime Terminal Router
              </span>
              {activeTerminal && (
                <span className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 font-mono text-[9px]">
                  mode: {activeTerminal.mode}
                </span>
              )}
            </div>

            {onSelectTerminalSession && (
              <RuntimePickerListbox
                label="Select runtime terminal session"
                value={activeTerminal?.sessionId ?? ''}
                options={snapshot.terminals.map((t) => ({
                  value: t.sessionId,
                  label: t.label,
                  subtitle: `${t.mode}${t.isBusy ? ' (busy)' : ''}`,
                }))}
                onChange={(sid) => {
                  setHistoryCursor(null);
                  onSelectTerminalSession(sid);
                }}
              />
            )}

            <div className="max-h-28 overflow-y-auto rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#141414)] p-1.5 font-mono text-[10px]">
              {activeTerminalLines.length === 0 ? (
                <div className="opacity-60">Isolated output buffer ready.</div>
              ) : (
                activeTerminalLines.map((line) => (
                  <div
                    key={line.id}
                    className={
                      line.stream === 'stderr'
                        ? 'text-[#f48771]'
                        : line.stream === 'stdin'
                          ? 'text-[#4ec9b0]'
                          : line.stream === 'system'
                            ? 'text-[#858585]'
                            : 'text-[var(--vscode-foreground,#cccccc)]'
                    }
                  >
                    {line.stream === 'stdin' ? `> ${line.text}` : line.text}
                  </div>
                ))
              )}
            </div>

            {activeTerminal && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!terminalDraft.trim()) return;
                  onSendTerminalInput(activeTerminal.sessionId, terminalDraft);
                  setTerminalDraft('');
                  setHistoryCursor(null);
                }}
                className="flex gap-1"
              >
                <input
                  type="text"
                  value={terminalDraft}
                  onChange={(e) => setTerminalDraft(e.target.value)}
                  onKeyDown={(e) => {
                    const history = activeTerminal.history;
                    if (e.key === 'ArrowUp' && history.length > 0) {
                      e.preventDefault();
                      const nextIdx = historyCursor === null ? history.length - 1 : Math.max(0, historyCursor - 1);
                      setHistoryCursor(nextIdx);
                      setTerminalDraft(history[nextIdx]);
                    } else if (e.key === 'ArrowDown' && historyCursor !== null) {
                      e.preventDefault();
                      const nextIdx = historyCursor + 1;
                      if (nextIdx >= history.length) {
                        setHistoryCursor(null);
                        setTerminalDraft('');
                      } else {
                        setHistoryCursor(nextIdx);
                        setTerminalDraft(history[nextIdx]);
                      }
                    }
                  }}
                  placeholder={
                    activeTerminal.mode === 'line-oriented'
                      ? 'Send line command...'
                      : 'Send input to session...'
                  }
                  className="min-w-0 flex-1 rounded border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1e1e1e)] px-2 py-1 font-mono text-[10px] text-[var(--vscode-input-foreground,#cccccc)] focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder,#0078d4)]"
                />
                <button
                  type="submit"
                  className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2 py-1 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
                >
                  Send
                </button>
                {onInterruptTerminal && activeTerminal.supportsInterrupt && (
                  <button
                    type="button"
                    onClick={() => onInterruptTerminal(activeTerminal.sessionId)}
                    title="Interrupt terminal command"
                    className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-1 text-[10px] hover:bg-white/10 cursor-pointer"
                  >
                    Stop
                  </button>
                )}
              </form>
            )}
          </div>
        )}

        <OrchestrationPanel
          projectId={snapshot.projectId}
          files={projectFiles}
          snapshot={snapshot}
          onRunTarget={(targetId, opts) => onRunTarget(targetId, opts)}
          onRunTestsInTerminal={onRunTestsInTerminal}
        />

        <EcosystemPackagesPanel />
      </div>
    </section>
  );
};

export default RuntimeManagerPanel;

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Codicon from '../ui/Codicon';
import type {
  IdeWorkspaceSnapshot,
  RuntimeTargetViewModel,
} from '../../services/runtime/ideRuntimeBridge';
import type { FileSyncConflict } from '../../services/runtime/canonicalFileSyncCoordinator';
import type { TerminalEntry } from '../../services/runtime/terminalRouter';
import { EcosystemPackagesPanel } from './EcosystemPackagesPanel';
import { DependencySyncStatusCard } from './DependencySyncStatusCard';
import { OrchestrationPanel } from './OrchestrationPanel';
import type { ProjectFile } from '../../types/files';
import type {
  ProjectStartupSnapshot,
  TargetLifecycleStage,
  TargetRuntimeState,
} from '../../services/runtime/projectStartupCoordinator';

const PREF_ADVANCED_KEY = 'gb-coder-runtime-ui-advanced-v1';

const STAGE_LABEL: Record<TargetLifecycleStage, string> = {
  detected: 'Detected',
  awaiting_trust: 'Awaiting Trust',
  queued: 'Queued',
  waiting_resources: 'Waiting Resources',
  preparing: 'Preparing',
  installing: 'Installing',
  ready: 'Ready',
  running: 'Running',
  stopping: 'Stopping',
  stopped: 'Stopped',
  failed: 'Failed',
  unsupported: 'Unsupported',
  cancelled: 'Cancelled',
};

function iconForRuntime(runtimeId: string): string {
  if (runtimeId === 'webcontainer') return 'server-process';
  if (runtimeId === 'static-preview') return 'globe';
  if (runtimeId === 'native:python' || runtimeId === 'native:micropython') return 'symbol-misc';
  if (runtimeId === 'native:jq') return 'json';
  if (runtimeId === 'native:php' || runtimeId === 'native:wordpress') return 'code';
  if (runtimeId === 'unsupported') return 'circle-slash';
  return 'vm';
}

function dotClassForStage(stage: TargetLifecycleStage): string {
  if (stage === 'failed' || stage === 'unsupported') return 'bg-[#f14c4c]';
  if (stage === 'running' || stage === 'preparing' || stage === 'installing' || stage === 'stopping') {
    return 'bg-[#0078d4] animate-pulse';
  }
  if (stage === 'ready') return 'bg-[#4ec9b0]';
  if (stage === 'awaiting_trust' || stage === 'queued' || stage === 'waiting_resources') {
    return 'bg-[#cca700]';
  }
  return 'bg-[#6e7681]';
}

export interface RuntimeManagerPanelProps {
  snapshot: IdeWorkspaceSnapshot;
  coordinatorSnapshot?: ProjectStartupSnapshot | null;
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
  onStartPlanTarget?: (targetId: string) => void;
  onStopPlanTarget?: (targetId: string) => void;
  onRestartPlanTarget?: (targetId: string) => void;
  onRetryPlanTarget?: (targetId: string) => void;
  onCancelPlanTarget?: (targetId: string) => void;
  onToggleRetainPlanTarget?: (targetId: string, retained: boolean) => void;
  onStartAllEligible?: () => void;
  onSelectPrimaryPlanTarget?: (targetId: string) => void;
  onSelectPreviewPort?: (port: number) => void;
  onOpenRuntimeSettings?: () => void;
  onInspectTargetDiagnostics?: (targetId: string) => Record<string, unknown> | null;
  /** FEATURE-012: open or focus runtime-specific terminal/console sessions */
  onOpenTargetConsole?: (targetId: string, runtimeId: string, options?: { split?: boolean; focusExisting?: boolean }) => void;
  hasSessionForTarget?: (targetId: string) => boolean;
  terminalEntries?: (sessionId: string) => TerminalEntry[];
  onSelectTerminalSession?: (sessionId: string) => void;
  activeTerminalSessionId?: string | null;
  onSendTerminalInput?: (sessionId: string, input: string) => void;
  onInterruptTerminal?: (sessionId: string) => void;
  projectFiles?: ProjectFile[];
  onRunTestsInTerminal?: (command: string) => void;
  /** FEATURE-013: continuous dependency synchronization controls */
  onSyncDependenciesNow?: (targetId?: string, opts?: { approveTrust?: boolean; confirmReinit?: boolean }) => void;
  onCancelDependencySync?: (targetId?: string) => void;
  onOpenManifest?: (manifestPath: string) => void;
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
  coordinatorSnapshot = null,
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
  onStartPlanTarget,
  onStopPlanTarget,
  onRestartPlanTarget,
  onRetryPlanTarget,
  onCancelPlanTarget,
  onToggleRetainPlanTarget,
  onStartAllEligible,
  onSelectPrimaryPlanTarget,
  onSelectPreviewPort,
  onOpenRuntimeSettings,
  onInspectTargetDiagnostics,
  onOpenTargetConsole,
  hasSessionForTarget,
  terminalEntries,
  onSelectTerminalSession,
  activeTerminalSessionId,
  onSendTerminalInput,
  onInterruptTerminal,
  projectFiles = [],
  onRunTestsInTerminal,
  onSyncDependenciesNow,
  onCancelDependencySync,
  onOpenManifest,
}) => {
  const [showAdvanced, setShowAdvanced] = useState<boolean>(readInitialAdvancedPref);
  const [expandedLogsTargetId, setExpandedLogsTargetId] = useState<string | null>(null);
  const [expandedCompatTargetId, setExpandedCompatTargetId] = useState<string | null>(null);
  const [expandedConfigTargetId, setExpandedConfigTargetId] = useState<string | null>(null);
  const [expandedDiagTargetId, setExpandedDiagTargetId] = useState<string | null>(null);
  const [experimentalConfirmedIds, setExperimentalConfirmedIds] = useState<Record<string, boolean>>({});
  const [manualMergeDrafts, setManualMergeDrafts] = useState<Record<string, string>>({});
  const [manualMergeOpenId, setManualMergeOpenId] = useState<string | null>(null);
  const [terminalDraft, setTerminalDraft] = useState('');
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);

  const planTargets = useMemo<TargetRuntimeState[]>(
    () =>
      coordinatorSnapshot && coordinatorSnapshot.projectId === snapshot.projectId
        ? coordinatorSnapshot.targets
        : [],
    [coordinatorSnapshot, snapshot.projectId],
  );
  const activeRuntimeCount =
    coordinatorSnapshot && coordinatorSnapshot.projectId === snapshot.projectId
      ? coordinatorSnapshot.activeRuntimeCount
      : snapshot.resources.activeInstanceCount ?? snapshot.resources.activeCount;
  const activeProcessCount =
    coordinatorSnapshot && coordinatorSnapshot.projectId === snapshot.projectId
      ? coordinatorSnapshot.activeProcessCount
      : snapshot.resources.activeCount;
  const queuedTargetCount =
    coordinatorSnapshot && coordinatorSnapshot.projectId === snapshot.projectId
      ? coordinatorSnapshot.queuedTargetCount
      : 0;
  const concurrencyLimit =
    coordinatorSnapshot && coordinatorSnapshot.projectId === snapshot.projectId
      ? coordinatorSnapshot.concurrencyLimit
      : 2;
  const runnablePlanTargets = useMemo(
    () => planTargets.filter((t) => t.plan.runtimeId !== 'unsupported'),
    [planTargets],
  );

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

  const hasActiveSessions =
    snapshot.sessions.some((s) => s.state !== 'stopped') ||
    planTargets.some((t) =>
      t.stage === 'preparing' ||
      t.stage === 'installing' ||
      t.stage === 'ready' ||
      t.stage === 'running' ||
      t.stage === 'queued' ||
      t.stage === 'waiting_resources',
    );

  const renderPlanTargetCard = (t: TargetRuntimeState) => {
    const isActive =
      t.stage === 'preparing' ||
      t.stage === 'installing' ||
      t.stage === 'ready' ||
      t.stage === 'running';
    const isPending = t.stage === 'queued' || t.stage === 'waiting_resources' || t.stage === 'preparing' || t.stage === 'installing';
    const isUnsupported = t.stage === 'unsupported';
    const isAwaitingTrust = t.stage === 'awaiting_trust';
    const isFailed = t.stage === 'failed';
    const isDiagOpen = expandedDiagTargetId === t.targetId;
    const diag = isDiagOpen && onInspectTargetDiagnostics ? onInspectTargetDiagnostics(t.targetId) : null;
    const capPills: string[] = [];
    if (t.plan.capabilities.devServer) capPills.push('dev server');
    if (t.plan.capabilities.httpHosting) capPills.push('HTTP');
    if (t.plan.capabilities.compute && !t.plan.capabilities.devServer) capPills.push('compute');
    if (t.plan.capabilities.terminal) capPills.push('terminal');
    if (t.plan.capabilities.packages) capPills.push('packages');
    if (t.sharedInstance) capPills.push('shared container');
    if (t.workerCount > 0) capPills.push(`${t.workerCount} worker`);

    return (
      <article
        key={t.targetId}
        data-testid={`runtime-plan-target-${t.targetId}`}
        className="rounded-[4px] border border-[var(--vscode-widget-border,#2b2b2b)] bg-[var(--vscode-sideBarSectionHeader-background,rgba(255,255,255,0.03))] p-2.5 flex flex-col gap-1.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex items-start gap-1.5">
            <Codicon
              name={iconForRuntime(t.plan.runtimeId)}
              className="mt-0.5 text-[13px] shrink-0 text-[var(--vscode-foreground,#cccccc)]"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className={`h-2 w-2 rounded-full shrink-0 ${dotClassForStage(t.stage)}`} />
                <h4 className="text-[11.5px] font-semibold text-[var(--vscode-foreground,#e0e0e0)] truncate">
                  {t.plan.label}
                </h4>
              </div>
              <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)] truncate">
                root: {t.plan.rootDir || '/'} | {t.plan.role} | {t.plan.adapter}
              </div>
            </div>
          </div>
          <span
            data-testid={`runtime-plan-stage-${t.targetId}`}
            className="shrink-0 rounded-[3px] border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--vscode-foreground,#cccccc)]"
          >
            {STAGE_LABEL[t.stage]}
          </span>
        </div>

        <div className="flex flex-wrap gap-1 text-[9.5px]">
          {capPills.map((pill) => (
            <span
              key={pill}
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[var(--vscode-descriptionForeground,#b0b0b0)]"
            >
              {pill}
            </span>
          ))}
          {t.port !== null && (
            <button
              type="button"
              data-testid={`runtime-plan-port-${t.targetId}`}
              onClick={() => onSelectPreviewPort?.(t.port!)}
              className="rounded border border-[var(--vscode-focusBorder,#0078d4)] px-1.5 py-0.5 font-mono text-[var(--vscode-textLink-foreground,#75beff)] hover:bg-white/10 cursor-pointer"
            >
              :{t.port} Preview
            </button>
          )}
        </div>

        {t.resourceReason && (
          <div className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] px-1.5 py-1 text-[10px] text-[#f5d67b]">
            {t.resourceReason}
          </div>
        )}
        {t.idleReason && t.stage === 'stopped' && (
          <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)]">
            {t.idleReason}
          </div>
        )}
        {t.protectedReason && isActive && (
          <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)]">
            Protected: {t.protectedReason}
          </div>
        )}
        {t.error && (
          <div
            role="alert"
            className="rounded border border-[#f14c4c]/60 bg-[#f14c4c]/10 px-1.5 py-1 text-[10px] text-[#f48771]"
          >
            {t.error.message}
          </div>
        )}
        {isAwaitingTrust && (
          <button
            type="button"
            onClick={onApproveTrust}
            className="self-start rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
          >
            Review &amp; Approve Trust
          </button>
        )}

        <div className="flex flex-wrap gap-1 pt-0.5">
          {!isActive && !isUnsupported && !isAwaitingTrust && onStartPlanTarget && (
            <button
              type="button"
              data-testid={`runtime-plan-start-${t.targetId}`}
              onClick={() => onStartPlanTarget(t.targetId)}
              className="flex items-center gap-1 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
            >
              <Codicon name="play" className="text-[10px]" />
              <span>Start</span>
            </button>
          )}
          {isActive && onStopPlanTarget && (
            <button
              type="button"
              data-testid={`runtime-plan-stop-${t.targetId}`}
              onClick={() => onStopPlanTarget(t.targetId)}
              className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-button-border,#3c3c3c)] bg-[var(--vscode-button-secondaryBackground,#3a3d41)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-secondaryHoverBackground,#45494e)] cursor-pointer"
            >
              <Codicon name="debug-stop" className="text-[10px]" />
              <span>Stop</span>
            </button>
          )}
          {isActive && onRestartPlanTarget && (
            <button
              type="button"
              data-testid={`runtime-plan-restart-${t.targetId}`}
              onClick={() => onRestartPlanTarget(t.targetId)}
              className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 cursor-pointer"
            >
              <Codicon name="debug-restart" className="text-[10px]" />
              <span>Restart</span>
            </button>
          )}
          {isFailed && onRetryPlanTarget && (
            <button
              type="button"
              data-testid={`runtime-plan-retry-${t.targetId}`}
              onClick={() => onRetryPlanTarget(t.targetId)}
              className="flex items-center gap-1 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] cursor-pointer"
            >
              <Codicon name="refresh" className="text-[10px]" />
              <span>Retry</span>
            </button>
          )}
          {isPending && onCancelPlanTarget && (
            <button
              type="button"
              data-testid={`runtime-plan-cancel-${t.targetId}`}
              onClick={() => onCancelPlanTarget(t.targetId)}
              className="rounded-[3px] border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 cursor-pointer"
            >
              Cancel
            </button>
          )}
          {!isUnsupported && onToggleRetainPlanTarget && (
            <button
              type="button"
              aria-pressed={t.retained}
              data-testid={`runtime-plan-retain-${t.targetId}`}
              onClick={() => onToggleRetainPlanTarget(t.targetId, !t.retained)}
              className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] cursor-pointer ${
                t.retained
                  ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-focusBorder,#0078d4)]/20 text-white'
                  : 'border-[var(--vscode-widget-border,#3c3c3c)] text-[var(--vscode-descriptionForeground,#b0b0b0)] hover:bg-white/10'
              }`}
            >
              {t.retained ? 'Retained' : 'Retain'}
            </button>
          )}
          {!isUnsupported && onOpenTargetConsole && (() => {
            const hasExisting = hasSessionForTarget ? hasSessionForTarget(t.targetId) : false;
            const isNode = t.plan.runtimeId === 'webcontainer';
            const isInteractiveNative =
              t.plan.runtimeId === 'native:python' ||
              t.plan.runtimeId === 'native:micropython' ||
              t.plan.runtimeId === 'native:jq' ||
              t.plan.runtimeId === 'native:quickjs' ||
              t.plan.runtimeId === 'native:wasmoon' ||
              t.plan.runtimeId === 'native:fengari' ||
              t.plan.runtimeId === 'native:webr' ||
              t.plan.runtimeId === 'native:swi-prolog' ||
              t.plan.runtimeId === 'native:ruby';
            const label = hasExisting
              ? 'Focus Session'
              : isNode
                ? 'Open Terminal'
                : isInteractiveNative
                  ? 'Open Console'
                  : 'Open Output';
            const icon = hasExisting
              ? 'terminal'
              : isNode
                ? 'terminal'
                : isInteractiveNative
                  ? 'code'
                  : 'output';
            return (
              <button
                type="button"
                data-testid={`runtime-plan-console-${t.targetId}`}
                onClick={() =>
                  onOpenTargetConsole(t.targetId, t.plan.runtimeId, {
                    split: false,
                    focusExisting: hasExisting,
                  })
                }
                disabled={isAwaitingTrust}
                title={
                  isAwaitingTrust
                    ? 'Approve Trust & Run first'
                    : hasExisting
                      ? `Focus attached session for ${t.plan.label}`
                      : `${label} for ${t.plan.label}`
                }
                className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground,#cccccc)] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <Codicon name={icon} className="text-[10px]" />
                <span>{label}</span>
              </button>
            );
          })()}
          <button
            type="button"
            data-testid={`runtime-plan-diag-${t.targetId}`}
            onClick={() => setExpandedDiagTargetId((prev) => (prev === t.targetId ? null : t.targetId))}
            className="rounded-[3px] border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-descriptionForeground,#b0b0b0)] hover:bg-white/10 cursor-pointer"
          >
            Diagnostics
          </button>
        </div>

        {isDiagOpen && (
          <pre
            data-testid={`runtime-plan-diag-body-${t.targetId}`}
            className="max-h-36 overflow-auto rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#141414)] p-1.5 font-mono text-[9.5px] whitespace-pre-wrap text-[var(--vscode-foreground,#cccccc)]"
          >
            {JSON.stringify(
              diag ?? {
                targetId: t.targetId,
                runtimeId: t.plan.runtimeId,
                stage: t.stage,
                port: t.port,
                workerCount: t.workerCount,
                processCount: t.processCount,
                sharedInstance: t.sharedInstance,
                stageHistory: t.stageHistory,
                warnings: t.plan.warnings,
                logs: t.logs,
              },
              null,
              2,
            )}
          </pre>
        )}
      </article>
    );
  };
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
          <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)] truncate" data-testid="runtime-manager-summary">
            {activeRuntimeCount} active | {activeProcessCount} proc | {queuedTargetCount} queued | cap {concurrencyLimit}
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
          <button
            type="button"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('workbench:close-mobile-sidebar'));
              requestAnimationFrame(() => {
                const trigger = document.querySelector<HTMLElement>('[data-testid="activity-bar-runtimes"]');
                trigger?.focus();
              });
            }}
            title="Close Runtime Manager"
            aria-label="Close Runtime Manager"
            data-testid="runtime-manager-close-mobile-btn"
            className="md:hidden rounded p-1 hover:bg-white/10 cursor-pointer"
          >
            <Codicon name="close" className="text-[13px]" />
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
            {onStartAllEligible && (
              <button
                type="button"
                disabled={runnablePlanTargets.length === 0}
                onClick={onStartAllEligible}
                data-testid="runtime-start-all-btn"
                className="rounded border border-[var(--vscode-button-border,#3c3c3c)] bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white hover:bg-[var(--vscode-button-hoverBackground,#026ec1)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                Start All Eligible
              </button>
            )}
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
            {onOpenRuntimeSettings && (
              <button
                type="button"
                onClick={onOpenRuntimeSettings}
                data-testid="runtime-manage-settings-btn"
                className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10 cursor-pointer"
              >
                Settings
              </button>
            )}
            <button
              type="button"
              onClick={() => onClearCache()}
              data-testid="runtime-clear-all-cache-btn"
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10 cursor-pointer"
            >
              Clear Cache
            </button>
          </div>
          {runnablePlanTargets.length > 1 && onSelectPrimaryPlanTarget && (
            <div className="pt-0.5">
              <RuntimePickerListbox
                label="Select Primary Runtime"
                testId="runtime-primary-select"
                value={coordinatorSnapshot?.primaryTargetId ?? runnablePlanTargets[0].targetId}
                options={runnablePlanTargets.map((pt) => ({
                  value: pt.targetId,
                  label: `Primary: ${pt.plan.label}`,
                  subtitle: `${pt.plan.rootDir || '/'} | ${pt.plan.adapter}`,
                }))}
                onChange={onSelectPrimaryPlanTarget}
              />
            </div>
          )}
          <div className="text-[10px] text-[var(--vscode-descriptionForeground,#9a9a9a)]">
            Instances: {activeRuntimeCount}/{concurrencyLimit} | Processes: {activeProcessCount} | Queued: {queuedTargetCount} | Sync: {snapshot.syncDiagnostics.fileCount}
          </div>
          {coordinatorSnapshot?.lowResourceActive && (
            <div className="text-[10px] text-[#f5d67b]">
              Low-resource scheduling active (based on coarse browser estimates).
            </div>
          )}
          {snapshot.resources.warnings.length > 0 && (
            <div className="text-[10px] text-[#f5d67b]">
              {snapshot.resources.warnings[0]}
            </div>
          )}
        </div>

        {/* Project Execution Plan (FEATURE-011 concurrent targets) */}
        {planTargets.length > 0 && (
          <div className="flex flex-col gap-1.5" data-testid="runtime-execution-plan-section">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--vscode-descriptionForeground,#b0b0b0)] truncate">
                Project Runtimes
              </span>
              <span className="text-[10px] text-[var(--vscode-descriptionForeground,#858585)] shrink-0">
                {planTargets.length} target{planTargets.length === 1 ? '' : 's'}
              </span>
            </div>
            {coordinatorSnapshot?.executionPlan?.portConflicts?.map((conflict) => (
              <div
                key={conflict.port}
                role="alert"
                className="rounded-[4px] border border-[#cca700]/60 bg-[#cca700]/10 p-2 text-[10px] text-[#f5d67b]"
              >
                {conflict.message}
              </div>
            ))}
            {planTargets.map(renderPlanTargetCard)}
          </div>
        )}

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

        <DependencySyncStatusCard
          projectId={snapshot.projectId}
          compact
          onSyncNow={onSyncDependenciesNow}
          onCancel={onCancelDependencySync}
          onOpenManifest={onOpenManifest}
          onOpenSettings={onOpenRuntimeSettings}
          testId="runtime-manager-dep-sync-card"
        />
        <EcosystemPackagesPanel />
      </div>
    </section>
  );
};

export default RuntimeManagerPanel;

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Terminal as XTerm } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import Codicon from '../ui/Codicon';
import { useTheme } from '../../hooks/useTheme';
import { MultiFileProject } from '../../types/files';
import {
  ANSI,
  LocalShellContext,
  ShellPackage,
  ShellPackageError,
  runLocalCommand,
} from '../../services/localShell';
import { webcontainerService } from '../../services/webcontainer/webcontainerService';
import { terminalSessionManager } from '../../services/webcontainer/terminalSessionManager';
import {
  WasiWarningDeduplicator,
  type WasiWarningStats,
} from '../../services/webcontainer/wasiWarningDeduplicator';
import { runtimeTrustRegistry } from '../../services/webcontainer/runtimeTrust';
import { defaultRuntimeSupervisor } from '../../services/runtime/runtimeSupervisor';
import {
  defaultTerminalRouter,
  inferTerminalModeForEngine,
  type TerminalEntry,
} from '../../services/runtime/terminalRouter';
import {
  projectStartupCoordinator,
  type TargetLifecycleStage,
} from '../../services/runtime/projectStartupCoordinator';
import { buildProjectExecutionPlan } from '../../services/runtime/executionPlan';
import {
  runtimeExecutionSettingsStore,
  type TerminalProfilePreference,
} from '../../services/runtime/executionSettings';
import {
  DEFAULT_CONSOLE_SPLIT_RATIO,
  detectCrossRuntimeCommandHint,
  detectTerminalProfiles,
  formatConciseSessionLabel,
  inferProfileForFile,
  mapTargetStageToConsoleStatus,
  normalizeCwd,
  resolveEffectiveDefaultProfile,
  terminalProfileSessionStore,
  type DetectedTerminalProfile,
  type TerminalPaneRef,
  type TerminalProfileId,
  type UnifiedConsoleSession,
} from '../../services/runtime/terminalProfiles';
import {
  executeConsoleInput,
  initializeConsoleRuntime,
  restartConsoleRuntime,
} from '../../services/runtime/consoleSessionRunner';
import { InteractiveConsolePane } from './InteractiveConsolePane';

export type TerminalExecutionMode = 'webcontainer' | 'local';

interface TerminalTabProps {
  project: MultiFileProject;
  resolvedPackages: ShellPackage[];
  unresolvedPackages: ShellPackageError[];
  isResolvingPackages: boolean;
  /** Terminal is only mounted/fitted while its tab is visible. */
  isActive: boolean;
  autoStartProject?: boolean;
  projectId?: string;
  activeFilePath?: string | null;
  terminalFontSize?: number;
  onRevealRuntime?: (targetId?: string) => void;
  onOpenSettings?: () => void;
}

const PROMPT = `${ANSI.brightGreen}gb${ANSI.reset}${ANSI.gray}:${ANSI.reset}${ANSI.brightCyan}~${ANSI.reset}${ANSI.gray}$${ANSI.reset} `;
const DEFAULT_FONT_SIZE = 13;
const FONT_FAMILY = 'JetBrains Mono, Menlo, Consolas, "Courier New", monospace';

function getXTermTheme(theme: 'dark' | 'light') {
  if (theme === 'light') {
    return {
      background: '#ffffff',
      foreground: '#1f2328',
      cursor: '#1f2328',
      selectionBackground: 'rgba(9, 105, 218, 0.25)',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#9a6700',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#1a7f37',
      brightYellow: '#bf8700',
      brightBlue: '#218bff',
      brightMagenta: '#a475f9',
      brightCyan: '#3192aa',
      brightWhite: '#1f2328',
    };
  }
  return {
    background: '#181818',
    foreground: '#e0e0e0',
    cursor: '#e0e0e0',
    selectionBackground: 'rgba(255, 255, 255, 0.25)',
    black: '#13151f',
    red: '#f43f5e',
    green: '#10b981',
    yellow: '#f59e0b',
    blue: '#6366f1',
    magenta: '#a855f7',
    cyan: '#06b6d4',
    white: '#f8fafc',
    brightBlack: '#64748b',
    brightRed: '#fb7185',
    brightGreen: '#34d399',
    brightYellow: '#fbbf24',
    brightBlue: '#a5b4fc',
    brightMagenta: '#c084fc',
    brightCyan: '#22d3ee',
    brightWhite: '#ffffff',
  };
}

function formatRoutedPrompt(engineId: string): string {
  return `${ANSI.brightCyan}${engineId}${ANSI.reset}${ANSI.gray}>${ANSI.reset} `;
}

function formatRouterEntry(entry: TerminalEntry): string {
  const normalized = entry.text.replace(/\r?\n/g, '\r\n');
  const needsNewline = !normalized.endsWith('\r\n');
  const suffix = needsNewline ? '\r\n' : '';
  if (entry.stream === 'stderr') {
    return `${ANSI.brightRed}${normalized}${ANSI.reset}${suffix}`;
  }
  if (entry.stream === 'system') {
    return `${ANSI.gray}${normalized}${ANSI.reset}${suffix}`;
  }
  if (entry.stream === 'stdin') {
    return `${ANSI.brightCyan}> ${normalized}${ANSI.reset}${suffix}`;
  }
  return `${normalized}${suffix}`;
}

function patchXTermDimensions(term: XTerm): void {
  try {
    const core = (term as unknown as {
      _core?: {
        viewport?: {
          _refreshAnimationFrame?: number | null;
          _innerRefresh?: () => void;
          syncScrollArea?: () => void;
        };
        _renderService?: {
          dimensions?: unknown;
          _renderer?: { value?: { dimensions?: unknown } };
        };
      };
    })._core;

    if (core?._renderService) {
      const renderService = core._renderService;
      Object.defineProperty(renderService, 'dimensions', {
        get() {
          return (
            this._renderer?.value?.dimensions ?? {
              css: { cell: { width: 9, height: 17 }, canvas: { width: 0, height: 0 } },
              device: { cell: { width: 9, height: 17 }, canvas: { width: 0, height: 0 } },
            }
          );
        },
        configurable: true,
        enumerable: true,
      });
    }
  } catch {
    // Non-fatal safety guard
  }
}

const disposedTerminals = new WeakSet<XTerm>();

function safeDisposeTerminal(term: XTerm | null): void {
  if (!term || disposedTerminals.has(term)) return;
  disposedTerminals.add(term);

  try {
    const core = (term as unknown as {
      _core?: {
        viewport?: {
          _refreshAnimationFrame?: number | null;
          _innerRefresh?: () => void;
          syncScrollArea?: () => void;
        };
      };
    })._core;

    if (core?.viewport) {
      if (core.viewport._refreshAnimationFrame) {
        window.cancelAnimationFrame(core.viewport._refreshAnimationFrame);
        core.viewport._refreshAnimationFrame = null;
      }
      core.viewport._innerRefresh = () => {};
      core.viewport.syncScrollArea = () => {};
    }
  } catch {
    // Non-fatal cleanup guard
  }

  try {
    term.dispose();
  } catch {
    // Non-fatal disposal guard
  }
}

function getRuntimeDotClass(status: string): string {
  if (status === 'running' || status === 'ready') return 'bg-[#89d185]';
  if (status === 'busy' || status === 'initializing' || status === 'preparing' || status === 'installing') {
    return 'bg-[#0078d4] animate-pulse';
  }
  if (status === 'queued' || status === 'waiting_resources' || status === 'disconnected' || status === 'exited' || status === 'awaiting_trust') {
    return 'bg-[#cca700]';
  }
  if (status === 'error' || status === 'failed') return 'bg-[#f14c4c]';
  return 'bg-[#858585]';
}

interface ContextMenuState {
  x: number;
  y: number;
  kind: 'pty' | 'console';
  sessionId: string;
  targetId: string;
  profileId: TerminalProfileId;
  title: string;
}

const TerminalTab: React.FC<TerminalTabProps> = ({
  project,
  resolvedPackages,
  unresolvedPackages,
  isResolvingPackages,
  isActive,
  projectId,
  autoStartProject = false,
  activeFilePath = null,
  terminalFontSize = DEFAULT_FONT_SIZE,
  onRevealRuntime,
}) => {
  const { theme } = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  const splitHostRef = useRef<HTMLDivElement>(null);
  const splitTermRef = useRef<XTerm | null>(null);
  const splitFitAddonRef = useRef<FitAddon | null>(null);

  const splitButtonWrapRef = useRef<HTMLDivElement>(null);
  const dropdownTriggerRef = useRef<HTMLButtonElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const viewportContainerRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<TerminalExecutionMode>(() => {
    if (webcontainerService.isSupported()) return 'webcontainer';
    return 'local';
  });

  const [wcState, setWcState] = useState(() => webcontainerService.getState());
  const lastTerminalErrorTsRef = useRef<number | null>(null);
  const [routerVersion, setRouterVersion] = useState(0);
  const [activeRoutedSessionId, setActiveRoutedSessionId] = useState<string | null>(null);
  const effectiveProjectId = projectId || (project as unknown as { id?: string }).id || 'workspace';

  // UI state for profile dropdown, default picker, context menu, rename, split divider, mobile stack
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [defaultProfilePickerOpen, setDefaultProfilePickerOpen] = useState(false);
  const [menuActiveIndex, setMenuActiveIndex] = useState(0);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ kind: 'pty' | 'console'; sessionId: string; value: string } | null>(null);
  const [confirmRestartTarget, setConfirmRestartTarget] = useState<{ kind: 'pty' | 'console'; sessionId: string; title: string } | null>(null);
  const [splitRatio, setSplitRatio] = useState(DEFAULT_CONSOLE_SPLIT_RATIO);
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  const [crossRuntimeHint, setCrossRuntimeHint] = useState<{
    suggestedProfileId: TerminalProfileId;
    suggestedLabel: string;
    reason: string;
  } | null>(null);
  const isDraggingDividerRef = useRef(false);
  const lineBufferForHintRef = useRef('');

  // Store subscriptions
  const allPtySessions = useSyncExternalStore(
    (cb) => terminalSessionManager.subscribe(cb),
    () => terminalSessionManager.listSessions(),
    () => terminalSessionManager.listSessions(),
  );

  const consoleStoreVersion = useSyncExternalStore(
    terminalProfileSessionStore.subscribe,
    terminalProfileSessionStore.getVersion,
    terminalProfileSessionStore.getVersion,
  );

  const execSettingsSnapshot = useSyncExternalStore(
    runtimeExecutionSettingsStore.subscribe,
    runtimeExecutionSettingsStore.getSnapshot,
    runtimeExecutionSettingsStore.getSnapshot,
  );

  const coordSnapshot = useSyncExternalStore(
    projectStartupCoordinator.subscribe,
    projectStartupCoordinator.getSnapshot,
    projectStartupCoordinator.getSnapshot,
  );

  const isExecutionAllowed = useSyncExternalStore(
    useCallback((cb) => runtimeTrustRegistry.subscribe(cb), []),
    () => runtimeTrustRegistry.canExecute(effectiveProjectId).allowed,
    () => runtimeTrustRegistry.canExecute(effectiveProjectId).allowed,
  );
  const executionBlockedReason = isExecutionAllowed
    ? undefined
    : runtimeTrustRegistry.canExecute(effectiveProjectId).reason;

  const isWebContainerSupported = webcontainerService.isSupported();

  // Filtered project-scoped sessions
  const ptySessions = useMemo(
    () => allPtySessions.filter((session) => session.projectId === effectiveProjectId),
    [allPtySessions, effectiveProjectId],
  );

  const consoleSessions = useMemo(() => {
    void consoleStoreVersion;
    return terminalProfileSessionStore.listProjectSessions(effectiveProjectId);
  }, [consoleStoreVersion, effectiveProjectId]);

  const paneLayout = useMemo(() => {
    void consoleStoreVersion;
    return terminalProfileSessionStore.getPaneLayout(effectiveProjectId);
  }, [consoleStoreVersion, effectiveProjectId]);

  // Passive profile detection strictly from actual project execution plan & coordinator target stages
  const executionPlan = useMemo(() => {
    const coordPlan =
      coordSnapshot.projectId === effectiveProjectId ? coordSnapshot.executionPlan : null;
    if (coordPlan) return coordPlan;
    return buildProjectExecutionPlan({
      projectId: effectiveProjectId,
      generation: 0,
      files: project.files || [],
      dependencies: project.dependencies,
      projectType: project.projectType,
    });
  }, [
    coordSnapshot.projectId,
    coordSnapshot.executionPlan,
    effectiveProjectId,
    project.files,
    project.dependencies,
    project.projectType,
  ]);

  const targetStages = useMemo(() => {
    const map: Record<string, TargetLifecycleStage> = {};
    if (coordSnapshot.projectId === effectiveProjectId) {
      for (const t of coordSnapshot.targets) {
        map[t.targetId] = t.stage;
      }
    }
    return map;
  }, [coordSnapshot.projectId, coordSnapshot.targets, effectiveProjectId]);

  const detectedProfiles = useMemo(
    () =>
      detectTerminalProfiles({
        targets: executionPlan.targets,
        targetStages,
        isWebContainerSupported,
        trustAllowed: isExecutionAllowed,
        trustReason: executionBlockedReason,
      }),
    [executionPlan.targets, targetStages, isWebContainerSupported, isExecutionAllowed, executionBlockedReason],
  );

  const effectiveDefault = useMemo(() => {
    void execSettingsSnapshot;
    return resolveEffectiveDefaultProfile(
      effectiveProjectId,
      detectedProfiles,
      executionPlan.primaryTargetId,
    );
  }, [execSettingsSnapshot, effectiveProjectId, detectedProfiles, executionPlan.primaryTargetId]);

  const scrollbackLimit = execSettingsSnapshot.terminalScrollback || 3000;
  const resolvedFontSize = Math.min(22, Math.max(10, terminalFontSize || DEFAULT_FONT_SIZE));
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const fontSizeRef = useRef(resolvedFontSize);
  fontSizeRef.current = resolvedFontSize;

  // Keep console session states accurately synced with FEATURE-011 coordinator target lifecycle
  useEffect(() => {
    if (coordSnapshot.projectId !== effectiveProjectId) return;
    for (const t of coordSnapshot.targets) {
      const detail =
        t.stage === 'queued' || t.stage === 'waiting_resources'
          ? t.resourceReason
          : t.stage === 'failed'
            ? t.error?.message ?? null
            : t.stage === 'stopped' || t.stage === 'cancelled'
              ? t.idleReason ?? 'Runtime stopped. Previous interpreter state does not survive restart.'
              : null;
      terminalProfileSessionStore.syncTargetStage(effectiveProjectId, t.targetId, t.stage, detail);
    }
  }, [coordSnapshot, effectiveProjectId]);

  // Track narrow viewport width for responsive split stacking
  useEffect(() => {
    const update = () => {
      if (typeof window !== 'undefined') {
        setIsNarrow(window.innerWidth < 640);
      }
    };
    window.addEventListener('resize', update);
    const el = viewportContainerRef.current;
    const ro =
      typeof ResizeObserver !== 'undefined' && el
        ? new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect?.width ?? 800;
            setIsNarrow(w < 540);
          })
        : null;
    if (ro && el) ro.observe(el);
    return () => {
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
  }, []);

  // Derive active left/right panes cleanly (supports Node+Node, Node+Python, Python+jq, etc.)
  const selectedPtyId = terminalSessionManager.getActiveSessionId();
  const selectedPtySplitId = terminalSessionManager.getSplitSessionId();
  const activePtyId =
    selectedPtyId === selectedPtySplitId
      ? ptySessions.find((s) => s.id !== selectedPtySplitId)?.id ?? null
      : ptySessions.some((s) => s.id === selectedPtyId)
        ? selectedPtyId
        : ptySessions.find((s) => s.id !== selectedPtySplitId)?.id ?? null;

  const ptySplitId =
    selectedPtySplitId !== activePtyId && ptySessions.some((s) => s.id === selectedPtySplitId)
      ? selectedPtySplitId
      : null;

  const rightConsoleSession = useMemo(
    () =>
      paneLayout.right?.kind === 'console'
        ? consoleSessions.find((s) => s.sessionId === paneLayout.right!.sessionId) ?? null
        : null,
    [paneLayout.right, consoleSessions],
  );

  const leftConsoleSession = useMemo(
    () =>
      paneLayout.left?.kind === 'console'
        ? consoleSessions.find((s) => s.sessionId === paneLayout.left!.sessionId) ?? null
        : null,
    [paneLayout.left, consoleSessions],
  );

  // Determine what renders on the left and right panes
  const showMixedRightConsole = Boolean(rightConsoleSession);
  const showPtySplit = !showMixedRightConsole && Boolean(ptySplitId);
  const hasSplit = showMixedRightConsole || showPtySplit;

  // Primary xterm is mounted when left pane is NOT a console session
  const leftIsConsole = Boolean(leftConsoleSession);
  const splitSessionId = showPtySplit ? ptySplitId : null;
  const activeSessionId = activePtyId;
  const activeOutputEpoch = ptySessions.find((s) => s.id === activeSessionId)?.outputEpoch ?? 0;
  const splitOutputEpoch = ptySessions.find((s) => s.id === splitSessionId)?.outputEpoch ?? 0;

  const [showRawWasiWarnings, setShowRawWasiWarnings] = useState(false);
  const [wasiStats, setWasiStats] = useState<WasiWarningStats>({
    total: 0,
    collapsed: 0,
    byPid: {},
  });

  const lineRef = useRef('');
  const cursorRef = useRef(0);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef(-1);

  const [termReady, setTermReady] = useState(false);
  const [bootingRuntime, setBootingRuntime] = useState(false);
  const [runtimeBootError, setRuntimeBootError] = useState<string | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  const isStartingShellRef = useRef(false);
  const idleNoticeShownRef = useRef(false);
  const supervisorSessionIdRef = useRef<string | null>(null);
  const detectedProfilesRef = useRef(detectedProfiles);
  detectedProfilesRef.current = detectedProfiles;

  // Subscribe to TerminalRouter updates for legacy non-WebContainer sessions
  useEffect(() => {
    return defaultTerminalRouter.subscribe(() => {
      setRouterVersion((v) => v + 1);
    });
  }, []);

  const nonWcSessions = useMemo(() => {
    void routerVersion;
    return defaultTerminalRouter
      .listSessions()
      .filter(
        (s) =>
          s.engineId !== 'webcontainer' &&
          !consoleSessions.some((cs) => cs.sessionId === s.sessionId) &&
          (!effectiveProjectId || s.projectId === effectiveProjectId),
      );
  }, [routerVersion, effectiveProjectId, consoleSessions]);

  useEffect(() => {
    if (
      activeRoutedSessionId &&
      !nonWcSessions.some((s) => s.sessionId === activeRoutedSessionId)
    ) {
      setActiveRoutedSessionId(null);
    }
  }, [activeRoutedSessionId, nonWcSessions]);

  const activeRoutedSession = useMemo(
    () => nonWcSessions.find((s) => s.sessionId === activeRoutedSessionId) ?? null,
    [nonWcSessions, activeRoutedSessionId],
  );

  // Close menus on outside click / Escape with focus restoration
  useEffect(() => {
    if (!profileMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (splitButtonWrapRef.current && !splitButtonWrapRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
        setDefaultProfilePickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setProfileMenuOpen(false);
        setDefaultProfilePickerOpen(false);
        dropdownTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!contextMenu) return;
    const onOutside = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setContextMenu(null);
      }
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  // Apply theme and font size dynamically to live xterm instances without re-spawning shells
  useEffect(() => {
    const xtermTheme = getXTermTheme(theme);
    for (const t of [termRef.current, splitTermRef.current]) {
      if (!t) continue;
      try {
        t.options.theme = xtermTheme;
        t.options.fontSize = resolvedFontSize;
      } catch {
        // Ignore if disposed
      }
    }
  }, [theme, resolvedFontSize]);

  const fit = useCallback(() => {
    try {
      if (hostRef.current && hostRef.current.clientWidth > 0 && hostRef.current.clientHeight > 0) {
        fitAddonRef.current?.fit();
        if (termRef.current && activeSessionId && !activeRoutedSessionId && !leftIsConsole) {
          terminalSessionManager.resizeSession(activeSessionId, termRef.current.cols, termRef.current.rows);
        }
      }
      if (splitHostRef.current && splitHostRef.current.clientWidth > 0 && splitHostRef.current.clientHeight > 0) {
        splitFitAddonRef.current?.fit();
        if (splitTermRef.current && splitSessionId) {
          terminalSessionManager.resizeSession(splitSessionId, splitTermRef.current.cols, splitTermRef.current.rows);
        }
      }
    } catch {
      // Ignore fit before render
    }
  }, [activeSessionId, activeRoutedSessionId, leftIsConsole, splitSessionId]);

  // Refit whenever split layout or divider ratio changes
  useEffect(() => {
    if (!isActive) return;
    const frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [hasSplit, splitRatio, isNarrow, leftIsConsole, showMixedRightConsole, isActive, fit]);

  const redrawLine = useCallback((term: XTerm, promptText = PROMPT) => {
    term.write(`\r\x1b[K${promptText}${lineRef.current}`);
    const offset = lineRef.current.length - cursorRef.current;
    if (offset > 0) term.write(`\x1b[${offset}D`);
  }, []);

  const applyHistoryRecall = useCallback(
    (term: XTerm, direction: 'up' | 'down', history: string[], promptText: string) => {
      if (history.length === 0) return;
      if (direction === 'up') {
        const nextIdx =
          historyIndexRef.current === -1
            ? history.length - 1
            : Math.max(0, historyIndexRef.current - 1);
        historyIndexRef.current = nextIdx;
        lineRef.current = history[nextIdx];
        cursorRef.current = lineRef.current.length;
        redrawLine(term, promptText);
      } else {
        if (historyIndexRef.current === -1) return;
        const nextIdx = historyIndexRef.current + 1;
        if (nextIdx >= history.length) {
          historyIndexRef.current = -1;
          lineRef.current = '';
          cursorRef.current = 0;
        } else {
          historyIndexRef.current = nextIdx;
          lineRef.current = history[nextIdx];
          cursorRef.current = lineRef.current.length;
        }
        redrawLine(term, promptText);
      }
    },
    [redrawLine],
  );

  const writePrompt = useCallback((term: XTerm) => {
    term.write(PROMPT);
  }, []);

  const submitLocal = useCallback(
    (term: XTerm, input: string) => {
      const trustCheck = runtimeTrustRegistry.canExecute(effectiveProjectId);
      if (!trustCheck.allowed) {
        term.write(`\r\n${ANSI.yellow}${trustCheck.reason || 'Terminal blocked until repository is trusted.'}${ANSI.reset}\r\n`);
        writePrompt(term);
        return;
      }
      const trimmed = input.trim();
      term.write('\r\n');
      if (trimmed) {
        historyRef.current.push(trimmed);
        const ctx: LocalShellContext = {
          project: projectRef.current,
          resolvedPackages,
          unresolvedPackages,
          isResolvingPackages,
          history: historyRef.current,
        };
        const result = runLocalCommand(trimmed, ctx);
        if (result.clear) {
          term.clear();
        } else if (result.output.length > 0) {
          term.write(`${result.output.join('\r\n')}\r\n`);
        }
        if (typeof result.exitCode === 'number' && result.exitCode !== 0) {
          term.write(`${ANSI.gray}[exit ${result.exitCode}]${ANSI.reset}\r\n`);
        }
      }
      writePrompt(term);
    },
    [effectiveProjectId, resolvedPackages, unresolvedPackages, isResolvingPackages, writePrompt],
  );

  useEffect(() => {
    return webcontainerService.subscribe(() => {
      const next = webcontainerService.getState();
      setWcState(next);
      if (next.startupStage !== 'error') {
        setRuntimeBootError(null);
      }
    });
  }, []);

  useEffect(() => {
    if (effectiveProjectId) {
      webcontainerService.attachProject(effectiveProjectId);
    }
  }, [effectiveProjectId]);

  const registerRouterSession = useCallback(
    (session: { id: string; title?: string }, projId: string) => {
      defaultTerminalRouter.registerSession({
        sessionId: session.id,
        projectId: projId,
        engineId: 'webcontainer',
        label: session.title || 'Terminal',
        mode: inferTerminalModeForEngine('webcontainer'),
        supportsStdin: true,
        supportsInterrupt: true,
        sendInput: (input) => {
          terminalSessionManager.writeToSession(session.id, input);
        },
        interrupt: () => {
          terminalSessionManager.interruptSession(session.id);
        },
      });
    },
    [],
  );

  const ensureSupervisedWebContainer = useCallback(async () => {
    const currentProj = projectRef.current;
    const effectiveId = projectId || (currentProj as unknown as { id?: string }).id || 'workspace';
    await defaultRuntimeSupervisor.start({
      projectId: effectiveId,
      targetId: 'terminal',
      engineId: 'webcontainer',
      files: [],
      intent: 'terminal',
      experimentalConfirmed: true,
    });
    const container = await webcontainerService.boot();
    return { container, effectiveId };
  }, [projectId]);

  const initWebContainerSession = useCallback(
    async (
      intent: 'terminal' | 'auto-start' = 'terminal',
      pendingCommand?: string,
      targetProfile?: DetectedTerminalProfile,
    ) => {
      const currentProj = projectRef.current;
      const effectiveId = projectId || (currentProj as unknown as { id?: string }).id || 'workspace';
      if (!runtimeTrustRegistry.canExecute(effectiveId).allowed) return null;
      if (!isWebContainerSupported || isStartingShellRef.current) return null;
      isStartingShellRef.current = true;
      setBootingRuntime(true);
      setRuntimeBootError(null);

      try {
        const managed = await defaultRuntimeSupervisor.start({
          projectId: effectiveId,
          targetId: 'terminal',
          engineId: 'webcontainer',
          files: autoStartProject ? currentProj.files : [],
          intent,
          experimentalConfirmed: true,
        });
        supervisorSessionIdRef.current = managed.sessionId;

        const container = await webcontainerService.boot();
        const needsMount = autoStartProject || !webcontainerService.isProjectMounted(effectiveId);
        if (needsMount) {
          if (effectiveId) webcontainerService.attachProject(effectiveId);
          if (currentProj.files.length > 0) {
            await webcontainerService.mountProject(
              currentProj.files,
              currentProj.dependencies,
              currentProj.projectType,
              effectiveId,
              webcontainerService.getSessionEpoch(),
            );
          }
        }

        const targetCwd = targetProfile ? normalizeCwd(targetProfile.rootDir) : '/';
        const title = targetProfile
          ? formatConciseSessionLabel('Terminal 1', 'Node', targetProfile.rootDir)
          : 'Terminal 1 · Node';

        const session = await terminalSessionManager.getOrCreateSession(container, {
          title,
          cols: termRef.current?.cols || 80,
          rows: termRef.current?.rows || 24,
          projectId: effectiveId,
          epoch: webcontainerService.getSessionEpoch(),
        });

        registerRouterSession(session, effectiveId);
        defaultTerminalRouter.selectSession(session.id);

        setActiveRoutedSessionId(null);
        terminalSessionManager.setActiveSessionId(session.id);
        terminalProfileSessionStore.setLeftPane(effectiveId, { kind: 'pty', sessionId: session.id });
        const currentStage = webcontainerService.getState().startupStage;
        if (currentStage === 'idle' || currentStage === 'booting') {
          webcontainerService.setStartupStage('runtime_ready');
        }
        idleNoticeShownRef.current = false;

        if (targetCwd && targetCwd !== '/' && session.cwd !== targetCwd) {
          terminalSessionManager.writeToSession(session.id, `cd ${targetCwd}\r`);
        }
        if (pendingCommand && pendingCommand.trim()) {
          await defaultTerminalRouter.sendInput(session.id, `${pendingCommand.trim()}\r`);
        }
        return session;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setRuntimeBootError(msg);
        termRef.current?.write(`\r\n${ANSI.red}[Runtime] ${msg}${ANSI.reset}\r\n`);
        console.error('[TerminalTab] Session init failed:', err);
        return null;
      } finally {
        isStartingShellRef.current = false;
        setBootingRuntime(false);
      }
    },
    [autoStartProject, isWebContainerSupported, projectId, registerRouterSession],
  );

  /** Opens a new session for any detected profile (Node PTY, Python REPL, jq console, or Output). */
  const openProfileSession = useCallback(
    async (
      profile: DetectedTerminalProfile,
      options?: { split?: boolean; autoRunFile?: string; focusExisting?: boolean },
    ) => {
      setProfileMenuOpen(false);
      setDefaultProfilePickerOpen(false);

      if (!profile.available) {
        setRuntimeBootError(profile.disabledReason || `${profile.label} is unavailable.`);
        return;
      }

      if (profile.profileId === 'node' || profile.executionType === 'pty-shell') {
        try {
          const { container, effectiveId } = await ensureSupervisedWebContainer();
          const currentProj = projectRef.current;
          if (!webcontainerService.isProjectMounted(effectiveId) && currentProj.files.length > 0) {
            await webcontainerService.mountProject(
              currentProj.files,
              currentProj.dependencies,
              currentProj.projectType,
              effectiveId,
              webcontainerService.getSessionEpoch(),
            );
          }

          if (options?.focusExisting) {
            const existing = terminalSessionManager
              .listSessions(effectiveId)
              .find((s) => s.targetId === profile.targetId || !s.targetId);
            if (existing) {
              setActiveRoutedSessionId(null);
              terminalSessionManager.setActiveSessionId(existing.id);
              terminalProfileSessionStore.setLeftPane(effectiveId, { kind: 'pty', sessionId: existing.id });
              terminalProfileSessionStore.setFocusedPane(effectiveId, 'left');
              return;
            }
          }

          const existingCount = terminalSessionManager.listSessions(effectiveId).length;
          const title = formatConciseSessionLabel(
            `Terminal ${existingCount + 1}`,
            'Node',
            profile.rootDir,
          );
          const session = await terminalSessionManager.createSession(container, {
            title,
            cols: termRef.current?.cols || 80,
            rows: termRef.current?.rows || 24,
            projectId: effectiveId,
            cwd: profile.cwd,
            targetId: profile.targetId,
            runtimeId: profile.runtimeId,
            profileId: 'node',
            executionType: 'pty-shell',
          });
          registerRouterSession(session, effectiveId);
          defaultTerminalRouter.selectSession(session.id);
          setActiveRoutedSessionId(null);
          setMode('webcontainer');

          if (options?.split && (activeSessionId || leftConsoleSession)) {
            // Place new Node session into right split pane
            terminalProfileSessionStore.setRightPane(effectiveId, null);
            terminalSessionManager.setSplitSessionId(session.id);
          } else {
            terminalSessionManager.setActiveSessionId(session.id);
            terminalProfileSessionStore.setLeftPane(effectiveId, { kind: 'pty', sessionId: session.id });
            terminalProfileSessionStore.setFocusedPane(effectiveId, 'left');
          }

          if (options?.autoRunFile) {
            const cmd = `node ${options.autoRunFile}\r`;
            terminalSessionManager.writeToSession(session.id, cmd);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setRuntimeBootError(msg);
          console.error('[TerminalTab] Failed to create Node terminal session:', err);
        }
        return;
      }

      if (profile.executionType === 'workspace-ops') {
        setMode('local');
        setActiveRoutedSessionId(null);
        terminalProfileSessionStore.setLeftPane(effectiveProjectId, null);
        return;
      }

      // Non-PTY interactive console (Python, jq, other REPLs, or read-only output)
      if (options?.focusExisting) {
        const existing = terminalProfileSessionStore
          .listProjectSessions(effectiveProjectId)
          .find((s) => s.targetId === profile.targetId && s.profileId === profile.profileId);
        if (existing) {
          if (options.split && (activeSessionId || leftConsoleSession?.sessionId !== existing.sessionId)) {
            terminalSessionManager.setSplitSessionId(null);
            terminalProfileSessionStore.setRightPane(effectiveProjectId, {
              kind: 'console',
              sessionId: existing.sessionId,
            });
            terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right');
          } else {
            terminalProfileSessionStore.setLeftPane(effectiveProjectId, {
              kind: 'console',
              sessionId: existing.sessionId,
            });
            terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left');
          }
          return;
        }
      }

      const initialStage = targetStages[profile.targetId] ?? 'detected';
      const created = terminalProfileSessionStore.createSession({
        projectId: effectiveProjectId,
        targetId: profile.targetId,
        runtimeId: profile.runtimeId,
        profileId: profile.profileId,
        executionType: profile.executionType,
        rootDir: profile.rootDir,
        status: mapTargetStageToConsoleStatus(initialStage),
        readOnly: profile.executionType === 'task-output',
      });

      setActiveRoutedSessionId(null);
      if (options?.split && (ptySessions.length > 0 || leftConsoleSession)) {
        // Keep left Node/console intact and open new console in right pane!
        terminalSessionManager.setSplitSessionId(null);
        terminalProfileSessionStore.setRightPane(effectiveProjectId, {
          kind: 'console',
          sessionId: created.sessionId,
        });
        terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right');
      } else {
        terminalProfileSessionStore.setLeftPane(effectiveProjectId, {
          kind: 'console',
          sessionId: created.sessionId,
        });
        terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left');
      }

      // Initialize stopped/idle runtime strictly through FEATURE-011 scheduler (respects cap & trust!)
      if (profile.needsInitialization && profile.executionType !== 'task-output') {
        void initializeConsoleRuntime(created.sessionId).then((res) => {
          if (res.ok && options?.autoRunFile) {
            void executeConsoleInput(created.sessionId, `run ${options.autoRunFile}`, {
              overrideMode: 'script',
              entryFile: options.autoRunFile,
              displayLabel: `[Run file] ${options.autoRunFile}`,
            });
          }
        });
      } else if (options?.autoRunFile) {
        void executeConsoleInput(created.sessionId, `run ${options.autoRunFile}`, {
          overrideMode: 'script',
          entryFile: options.autoRunFile,
          displayLabel: `[Run file] ${options.autoRunFile}`,
        });
      }
    },
    [
      activeSessionId,
      effectiveProjectId,
      ensureSupervisedWebContainer,
      leftConsoleSession,
      ptySessions.length,
      registerRouterSession,
      targetStages,
    ],
  );

  // Open effective default profile on primary "+" click
  const handleNewTerminal = useCallback(async () => {
    if (!isExecutionAllowed) return;
    const chosen = effectiveDefault.profile ?? effectiveDefault.fallbackProfile;
    if (!chosen) {
      setRuntimeBootError(effectiveDefault.unavailableReason || 'No supported terminal profile detected.');
      return;
    }
    await openProfileSession(chosen);
  }, [effectiveDefault, isExecutionAllowed, openProfileSession]);

  const handleToggleSplit = useCallback(async () => {
    if (!isExecutionAllowed) return;
    if (showMixedRightConsole) {
      terminalProfileSessionStore.setRightPane(effectiveProjectId, null);
      requestAnimationFrame(fit);
      return;
    }
    if (splitSessionId) {
      terminalSessionManager.setSplitSessionId(null);
      requestAnimationFrame(fit);
      return;
    }
    // Prefer splitting with another existing console session if available
    const otherConsole = consoleSessions.find((s) => s.sessionId !== leftConsoleSession?.sessionId);
    if (otherConsole) {
      terminalProfileSessionStore.setRightPane(effectiveProjectId, {
        kind: 'console',
        sessionId: otherConsole.sessionId,
      });
      terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right');
      requestAnimationFrame(fit);
      return;
    }
    const otherPty = ptySessions.find((s) => s.id !== activeSessionId);
    if (otherPty) {
      terminalSessionManager.setSplitSessionId(otherPty.id);
      requestAnimationFrame(fit);
      return;
    }
    // Create a new Node PTY split by default
    const nodeProfile = detectedProfiles.find((p) => p.profileId === 'node' && p.available);
    if (nodeProfile) {
      await openProfileSession(nodeProfile, { split: true });
    } else if (effectiveDefault.profile) {
      await openProfileSession(effectiveDefault.profile, { split: true });
    }
    requestAnimationFrame(fit);
  }, [
    activeSessionId,
    consoleSessions,
    detectedProfiles,
    effectiveDefault.profile,
    effectiveProjectId,
    fit,
    isExecutionAllowed,
    leftConsoleSession?.sessionId,
    openProfileSession,
    ptySessions,
    showMixedRightConsole,
    splitSessionId,
  ]);

  // Listen to unified workbench terminal command events
  useEffect(() => {
    const onFocus = () => termRef.current?.focus();
    const onOpenProfile = (e: Event) => {
      const detail = (e as CustomEvent<{
        profileId?: TerminalProfileId;
        targetId?: string;
        split?: boolean;
        focusExisting?: boolean;
        autoRunFile?: string;
      }>).detail;
      if (!detail) return;
      const list = detectedProfilesRef.current;
      const match =
        (detail.targetId ? list.find((p) => p.targetId === detail.targetId) : null) ??
        (detail.profileId ? list.find((p) => p.profileId === detail.profileId) : null) ??
        list[0];
      if (match) {
        void openProfileSession(match, {
          split: detail.split,
          focusExisting: detail.focusExisting,
          autoRunFile: detail.autoRunFile,
        });
      }
    };
    const onRunFile = (e: Event) => {
      const filePath = (e as CustomEvent<{ filePath?: string }>).detail?.filePath;
      if (!filePath) return;
      const match = inferProfileForFile(filePath, detectedProfilesRef.current);
      if (match) {
        void openProfileSession(match, { focusExisting: true, autoRunFile: filePath });
      }
    };
    const onCycleNext = () => {
      const combined: TerminalPaneRef[] = [
        ...ptySessions.map((s) => ({ kind: 'pty' as const, sessionId: s.id })),
        ...consoleSessions.map((s) => ({ kind: 'console' as const, sessionId: s.sessionId })),
      ];
      if (combined.length === 0) return;
      const currentKey = leftConsoleSession
        ? `console:${leftConsoleSession.sessionId}`
        : activeSessionId
          ? `pty:${activeSessionId}`
          : '';
      const idx = combined.findIndex((c) => `${c.kind}:${c.sessionId}` === currentKey);
      const next = combined[(idx + 1) % combined.length];
      if (next.kind === 'pty') {
        terminalSessionManager.setActiveSessionId(next.sessionId);
        terminalProfileSessionStore.setLeftPane(effectiveProjectId, next);
      } else {
        terminalProfileSessionStore.setLeftPane(effectiveProjectId, next);
      }
      terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left');
    };
    const onOpenDefaultPicker = () => {
      setProfileMenuOpen(true);
      setDefaultProfilePickerOpen(true);
    };

    window.addEventListener('gb-coder:focus-terminal', onFocus);
    window.addEventListener('gb-coder:terminal-open-profile', onOpenProfile);
    window.addEventListener('gb-coder:terminal-run-file', onRunFile);
    window.addEventListener('gb-coder:terminal-focus-next', onCycleNext);
    window.addEventListener('gb-coder:terminal-select-default-profile', onOpenDefaultPicker);
    return () => {
      window.removeEventListener('gb-coder:focus-terminal', onFocus);
      window.removeEventListener('gb-coder:terminal-open-profile', onOpenProfile);
      window.removeEventListener('gb-coder:terminal-run-file', onRunFile);
      window.removeEventListener('gb-coder:terminal-focus-next', onCycleNext);
      window.removeEventListener('gb-coder:terminal-select-default-profile', onOpenDefaultPicker);
    };
  }, [activeSessionId, consoleSessions, effectiveProjectId, leftConsoleSession, openProfileSession, ptySessions]);

  // Stable data handler ref for primary xterm
  const onDataHandlerRef = useRef<(data: string) => void>();
  useEffect(() => {
    onDataHandlerRef.current = (data: string) => {
      const term = termRef.current;

      if (activeRoutedSessionId && activeRoutedSession) {
        if (!term) return;
        const routedPrompt = formatRoutedPrompt(activeRoutedSession.engineId);
        if (data === '\u0003') {
          const trustCheck = runtimeTrustRegistry.canExecute(effectiveProjectId);
          if (!trustCheck.allowed) {
            term.write(`\r\n${ANSI.yellow}${trustCheck.reason || 'Terminal blocked until repository is trusted.'}${ANSI.reset}\r\n`);
            term.write(routedPrompt);
            return;
          }
          lineRef.current = '';
          cursorRef.current = 0;
          historyIndexRef.current = -1;
          term.write('^C\r\n');
          if (activeRoutedSession.supportsInterrupt) {
            void defaultTerminalRouter.interrupt(activeRoutedSessionId, 'Ctrl+C');
          } else {
            term.write(`${ANSI.gray}Interrupt is not supported by ${activeRoutedSession.engineId}.${ANSI.reset}\r\n`);
          }
          term.write(routedPrompt);
          return;
        }
        if (data === '\u000c') {
          defaultTerminalRouter.clearOutput(activeRoutedSessionId);
          term.clear();
          term.write(routedPrompt + lineRef.current);
          return;
        }
        if (data === '\x1b[A') {
          applyHistoryRecall(term, 'up', defaultTerminalRouter.getHistory(activeRoutedSessionId), routedPrompt);
          return;
        }
        if (data === '\x1b[B') {
          applyHistoryRecall(term, 'down', defaultTerminalRouter.getHistory(activeRoutedSessionId), routedPrompt);
          return;
        }
        if (data === '\x1b[D') {
          if (cursorRef.current > 0) {
            cursorRef.current -= 1;
            term.write('\x1b[D');
          }
          return;
        }
        if (data === '\x1b[C') {
          if (cursorRef.current < lineRef.current.length) {
            cursorRef.current += 1;
            term.write('\x1b[C');
          }
          return;
        }
        if (data === '\r') {
          const input = lineRef.current;
          lineRef.current = '';
          cursorRef.current = 0;
          historyIndexRef.current = -1;
          term.write('\r\n');
          const trustCheck = runtimeTrustRegistry.canExecute(effectiveProjectId);
          if (!trustCheck.allowed) {
            term.write(`${ANSI.yellow}${trustCheck.reason || 'Terminal blocked until repository is trusted.'}${ANSI.reset}\r\n`);
            term.write(routedPrompt);
            return;
          }
          if (input.trim()) {
            void defaultTerminalRouter.sendInput(activeRoutedSessionId, input).then((res) => {
              if (!res.ok && res.error && termRef.current) {
                termRef.current.write(`${ANSI.brightRed}${res.error.message}${ANSI.reset}\r\n`);
              }
              if (termRef.current) termRef.current.write(routedPrompt);
            });
          } else {
            term.write(routedPrompt);
          }
          return;
        }
        if (data === '\u007f') {
          if (cursorRef.current === 0) return;
          lineRef.current = lineRef.current.slice(0, cursorRef.current - 1) + lineRef.current.slice(cursorRef.current);
          cursorRef.current -= 1;
          redrawLine(term, routedPrompt);
          return;
        }
        let printable = '';
        for (const character of data) {
          const code = character.codePointAt(0) ?? 0;
          if (code >= 0x20 && code !== 0x7f) printable += character;
        }
        if (!printable) return;
        lineRef.current = lineRef.current.slice(0, cursorRef.current) + printable + lineRef.current.slice(cursorRef.current);
        cursorRef.current += printable.length;
        if (cursorRef.current === lineRef.current.length) term.write(printable);
        else redrawLine(term, routedPrompt);
        return;
      }

      if (mode === 'webcontainer') {
        const activeId = activeSessionId;
        if (activeId) {
          // Track current line solely to display non-blocking cross-runtime hints
          if (data === '\r' || data === '\u0003') {
            const candidate = lineBufferForHintRef.current;
            lineBufferForHintRef.current = '';
            if (data === '\r' && candidate.trim()) {
              const hint = detectCrossRuntimeCommandHint(candidate, 'node', detectedProfilesRef.current);
              setCrossRuntimeHint(hint);
            } else {
              setCrossRuntimeHint(null);
            }
          } else if (data === '\u007f') {
            lineBufferForHintRef.current = lineBufferForHintRef.current.slice(0, -1);
          } else if (data.length === 1 && data.charCodeAt(0) >= 0x20) {
            lineBufferForHintRef.current = (lineBufferForHintRef.current + data).slice(-120);
          }

          if (data === '\u0003') {
            terminalSessionManager.interruptSession(activeId);
          } else {
            const routed = defaultTerminalRouter.listSessions().some((s) => s.sessionId === activeId);
            if (routed) {
              void defaultTerminalRouter.sendInput(activeId, data);
            } else {
              terminalSessionManager.writeToSession(activeId, data);
            }
          }
          return;
        }

        // Lazy WebContainer mode
        if (!term) return;
        if (data === '\u0003') {
          lineRef.current = '';
          cursorRef.current = 0;
          historyIndexRef.current = -1;
          term.write('^C');
          writePrompt(term);
          return;
        }
        if (data === '\x1b[A') {
          applyHistoryRecall(term, 'up', historyRef.current, PROMPT);
          return;
        }
        if (data === '\x1b[B') {
          applyHistoryRecall(term, 'down', historyRef.current, PROMPT);
          return;
        }
        if (data === '\x1b[D') {
          if (cursorRef.current > 0) {
            cursorRef.current -= 1;
            term.write('\x1b[D');
          }
          return;
        }
        if (data === '\x1b[C') {
          if (cursorRef.current < lineRef.current.length) {
            cursorRef.current += 1;
            term.write('\x1b[C');
          }
          return;
        }
        if (data === '\r') {
          const cmd = lineRef.current;
          lineRef.current = '';
          cursorRef.current = 0;
          historyIndexRef.current = -1;
          term.write('\r\n');
          const trimmed = cmd.trim();
          if (!trimmed) {
            writePrompt(term);
            return;
          }
          const trustCheck = runtimeTrustRegistry.canExecute(effectiveProjectId);
          if (!trustCheck.allowed) {
            term.write(`${ANSI.yellow}${trustCheck.reason || 'Terminal blocked until repository is trusted.'}${ANSI.reset}\r\n`);
            writePrompt(term);
            return;
          }
          const hint = detectCrossRuntimeCommandHint(trimmed, 'node', detectedProfilesRef.current);
          if (hint) {
            setCrossRuntimeHint(hint);
          }
          historyRef.current.push(trimmed);
          term.write(`${ANSI.gray}Starting WebContainer via RuntimeSupervisor for: ${trimmed}${ANSI.reset}\r\n`);
          void initWebContainerSession('terminal', trimmed);
          return;
        }
        if (data === '\u007f') {
          if (cursorRef.current === 0) return;
          lineRef.current = lineRef.current.slice(0, cursorRef.current - 1) + lineRef.current.slice(cursorRef.current);
          cursorRef.current -= 1;
          redrawLine(term);
          return;
        }
        let printable = '';
        for (const character of data) {
          const code = character.codePointAt(0) ?? 0;
          if (code >= 0x20 && code !== 0x7f) printable += character;
        }
        if (!printable) return;
        lineRef.current = lineRef.current.slice(0, cursorRef.current) + printable + lineRef.current.slice(cursorRef.current);
        cursorRef.current += printable.length;
        if (cursorRef.current === lineRef.current.length) term.write(printable);
        else redrawLine(term);
        return;
      }

      // Workspace Operations (Local Mode)
      if (!term) return;
      if (data === '\u0003') {
        term.write('^C');
        lineRef.current = '';
        cursorRef.current = 0;
        historyIndexRef.current = -1;
        writePrompt(term);
        return;
      }
      if (data === '\u000c') {
        term.clear();
        term.write(`\x1b[2K\r${PROMPT}${lineRef.current}`);
        return;
      }
      if (data === '\x1b[A') {
        applyHistoryRecall(term, 'up', historyRef.current, PROMPT);
        return;
      }
      if (data === '\x1b[B') {
        applyHistoryRecall(term, 'down', historyRef.current, PROMPT);
        return;
      }
      if (data === '\x1b[D') {
        if (cursorRef.current > 0) {
          cursorRef.current -= 1;
          term.write('\x1b[D');
        }
        return;
      }
      if (data === '\x1b[C') {
        if (cursorRef.current < lineRef.current.length) {
          cursorRef.current += 1;
          term.write('\x1b[C');
        }
        return;
      }
      if (data === '\r') {
        const input = lineRef.current;
        lineRef.current = '';
        cursorRef.current = 0;
        historyIndexRef.current = -1;
        submitLocal(term, input);
        return;
      }
      if (data === '\u007f') {
        if (cursorRef.current === 0) return;
        lineRef.current = lineRef.current.slice(0, cursorRef.current - 1) + lineRef.current.slice(cursorRef.current);
        cursorRef.current -= 1;
        redrawLine(term);
        return;
      }
      let printable = '';
      for (const character of data) {
        const code = character.codePointAt(0) ?? 0;
        if (code >= 0x20 && code !== 0x7f) printable += character;
      }
      if (!printable) return;
      lineRef.current = lineRef.current.slice(0, cursorRef.current) + printable + lineRef.current.slice(cursorRef.current);
      cursorRef.current += printable.length;
      if (cursorRef.current === lineRef.current.length) term.write(printable);
      else redrawLine(term);
    };
  }, [
    mode,
    activeSessionId,
    activeRoutedSessionId,
    activeRoutedSession,
    effectiveProjectId,
    initWebContainerSession,
    applyHistoryRecall,
    redrawLine,
    submitLocal,
    writePrompt,
  ]);

  // Primary XTerm lifecycle: kept alive while hidden? Wait: xterm mounts when active and replays buffer cleanly on re-show, while underlying jsh/console sessions stay 100% alive!
  useEffect(() => {
    const host = hostRef.current;
    if (!host || termRef.current || !isActive || leftIsConsole) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: fontSizeRef.current,
      fontFamily: FONT_FAMILY,
      convertEol: false,
      scrollback: scrollbackLimit,
      theme: getXTermTheme(themeRef.current),
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    fitAddonRef.current = fitAddon;

    try {
      term.open(host);
      patchXTermDimensions(term);
      termRef.current = term;
      setTermReady(true);
    } catch (err) {
      console.warn('[TerminalTab] term.open deferred:', err);
      safeDisposeTerminal(term);
      return;
    }

    const disposable = term.onData((data: string) => {
      onDataHandlerRef.current?.(data);
    });

    const hostEl = hostRef.current;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && hostEl
        ? new ResizeObserver(() => {
            try {
              fitAddon.fit();
            } catch {
              // ignore transient zero-size layout
            }
          })
        : null;
    if (resizeObserver && hostEl) {
      resizeObserver.observe(hostEl);
    }

    return () => {
      resizeObserver?.disconnect();
      disposable.dispose();
      safeDisposeTerminal(term);
      termRef.current = null;
      fitAddonRef.current = null;
      setTermReady(false);
    };
  }, [isActive, effectiveProjectId, leftIsConsole, scrollbackLimit]);

  // Connect active non-WebContainer routed session to primary xterm
  useEffect(() => {
    const term = termRef.current;
    if (!term || !activeRoutedSessionId || !isActive || leftIsConsole) return;

    const snapshot = defaultTerminalRouter
      .listSessions()
      .find((s) => s.sessionId === activeRoutedSessionId);
    if (!snapshot) return;

    lineRef.current = '';
    cursorRef.current = 0;
    historyIndexRef.current = -1;
    term.clear();
    term.write(
      `${ANSI.bold}${snapshot.label}${ANSI.reset} ${ANSI.gray}(${snapshot.engineId}, ${snapshot.mode})${ANSI.reset}\r\n`,
    );
    const existing = defaultTerminalRouter.getEntries(activeRoutedSessionId);
    for (const entry of existing) {
      term.write(formatRouterEntry(entry));
    }
    term.write(formatRoutedPrompt(snapshot.engineId));

    const unsub = defaultTerminalRouter.subscribe((ev) => {
      if (!termRef.current || ev.sessionId !== activeRoutedSessionId) return;
      if (ev.type === 'output' && ev.entry) {
        termRef.current.write(formatRouterEntry(ev.entry));
      } else if (ev.type === 'cleared') {
        termRef.current.clear();
        termRef.current.write(formatRoutedPrompt(snapshot.engineId));
      }
    });

    return () => {
      unsub();
    };
  }, [activeRoutedSessionId, isActive, leftIsConsole]);

  // Connect active WebContainer session to primary xterm (with BUG-006 duplicate-replay & WASI dedup preserved!)
  useEffect(() => {
    const term = termRef.current;
    if (!term || activeRoutedSessionId || leftIsConsole || mode !== 'webcontainer' || !activeSessionId || !isActive) {
      setWasiStats({ total: 0, collapsed: 0, byPid: {} });
      return;
    }

    const dedup = new WasiWarningDeduplicator({
      enabled: !showRawWasiWarnings,
      onStatsChange: (stats) => setWasiStats(stats),
    });

    term.clear();
    const session = terminalSessionManager.getSession(activeSessionId);
    if (session && session.outputBuffer.length > 0) {
      const initialOutput = dedup.push(session.outputBuffer.join(''));
      if (initialOutput.length > 0) {
        term.write(initialOutput);
      }
    }
    let writeQueue: string[] = [];
    let rafId: number | null = null;
    const flushQueue = () => {
      if (writeQueue.length > 0 && termRef.current) {
        const combined = writeQueue.join('');
        writeQueue = [];
        termRef.current.write(combined);
      }
      rafId = null;
    };
    const unsub = terminalSessionManager.subscribeSession(
      activeSessionId,
      (chunk) => {
        const formatted = dedup.push(chunk);
        if (formatted.length === 0) return;
        if (formatted.length <= 2 && writeQueue.length === 0) {
          term.write(formatted);
          return;
        }
        writeQueue.push(formatted);
        if (!rafId) {
          rafId = requestAnimationFrame(flushQueue);
        }
      },
      false,
    );

    if (fitAddonRef.current) {
      requestAnimationFrame(() => {
        try {
          if (hostRef.current && hostRef.current.clientWidth > 0) {
            fitAddonRef.current?.fit();
            terminalSessionManager.resizeSession(activeSessionId, term.cols, term.rows);
          }
        } catch {
          // Ignored
        }
      });
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      const trailing = dedup.flush();
      if (trailing.length > 0) writeQueue.push(trailing);
      if (writeQueue.length > 0) {
        try { term.write(writeQueue.join('')); } catch {}
      }
      dedup.reset();
      unsub();
    };
  }, [mode, activeSessionId, activeRoutedSessionId, leftIsConsole, isActive, activeOutputEpoch, showRawWasiWarnings]);

  // Split XTerm setup when right pane is a second WebContainer PTY
  useEffect(() => {
    const splitHost = splitHostRef.current;
    if (!splitHost || !splitSessionId || splitTermRef.current || !isActive || showMixedRightConsole) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: fontSizeRef.current,
      fontFamily: FONT_FAMILY,
      convertEol: false,
      scrollback: scrollbackLimit,
      theme: getXTermTheme(themeRef.current),
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    splitFitAddonRef.current = fitAddon;

    try {
      term.open(splitHost);
      patchXTermDimensions(term);
      splitTermRef.current = term;
    } catch (err) {
      console.warn('[TerminalTab] split term.open deferred:', err);
      safeDisposeTerminal(term);
      return;
    }

    const splitDedup = new WasiWarningDeduplicator({ enabled: !showRawWasiWarnings });
    const session = terminalSessionManager.getSession(splitSessionId);
    if (session && session.outputBuffer.length > 0) {
      const initialSplit = splitDedup.push(session.outputBuffer.join(''));
      if (initialSplit.length > 0) term.write(initialSplit);
    }

    let splitWriteQueue: string[] = [];
    let splitRafId: number | null = null;
    const flushSplitQueue = () => {
      if (splitWriteQueue.length > 0 && splitTermRef.current) {
        const combined = splitWriteQueue.join('');
        splitWriteQueue = [];
        splitTermRef.current.write(combined);
      }
      splitRafId = null;
    };
    const unsubData = terminalSessionManager.subscribeSession(
      splitSessionId,
      (chunk) => {
        const formatted = splitDedup.push(chunk);
        if (formatted.length === 0) return;
        if (formatted.length <= 2 && splitWriteQueue.length === 0) {
          term.write(formatted);
          return;
        }
        splitWriteQueue.push(formatted);
        if (!splitRafId) splitRafId = requestAnimationFrame(flushSplitQueue);
      },
      false,
    );

    const disposable = term.onData((data) => {
      if (data === '\x03') terminalSessionManager.interruptSession(splitSessionId);
      else terminalSessionManager.writeToSession(splitSessionId, data);
    });

    requestAnimationFrame(() => {
      try {
        if (splitHostRef.current && splitHostRef.current.clientWidth > 0) {
          fitAddon.fit();
          terminalSessionManager.resizeSession(splitSessionId, term.cols, term.rows);
        }
      } catch {
        // Ignored
      }
    });

    return () => {
      if (splitRafId) cancelAnimationFrame(splitRafId);
      const trailing = splitDedup.flush();
      if (trailing.length > 0) splitWriteQueue.push(trailing);
      if (splitWriteQueue.length > 0) {
        try { term.write(splitWriteQueue.join('')); } catch {}
      }
      splitDedup.reset();
      unsubData();
      disposable.dispose();
      safeDisposeTerminal(term);
      splitTermRef.current = null;
      splitFitAddonRef.current = null;
    };
  }, [splitSessionId, isActive, splitOutputEpoch, showRawWasiWarnings, showMixedRightConsole, scrollbackLimit]);

  // Idle notice on lazy open (never eagerly boots WebContainer)
  useEffect(() => {
    const term = termRef.current;
    if (!term || !termReady || activeRoutedSessionId || leftIsConsole || !isExecutionAllowed) return;

    if (mode === 'webcontainer') {
      if (!webcontainerService.isSupported()) {
        term.write(
          `\r\n${ANSI.yellow}WebContainers require Cross-Origin Isolation headers. Falling back to Workspace Operations mode.${ANSI.reset}\r\n`,
        );
        setMode('local');
        return;
      }
      if (autoStartProject) {
        void initWebContainerSession('auto-start');
      } else if (!terminalSessionManager.getActiveSessionId() && !idleNoticeShownRef.current) {
        idleNoticeShownRef.current = true;
        term.write(
          [
            '',
            `${ANSI.bold}GB Coder Terminal${ANSI.reset} ${ANSI.gray}: Runtime Idle (Lazy Activation)${ANSI.reset}`,
            `${ANSI.gray}Type a command, click ${ANSI.brightCyan}Start WebContainer${ANSI.reset}${ANSI.gray}, or pick a runtime profile from ${ANSI.brightCyan}+${ANSI.reset}${ANSI.gray}.${ANSI.reset}`,
            '',
          ].join('\r\n'),
        );
        term.write(PROMPT);
      }
    } else if (mode === 'local') {
      term.write(
        [
          '',
          `${ANSI.bold}GB Coder Terminal${ANSI.reset} ${ANSI.gray}: Workspace Operations (No Runtime Booted)${ANSI.reset}`,
          `${ANSI.gray}Type ${ANSI.brightCyan}help${ANSI.reset}${ANSI.gray} for read and manifest commands.${ANSI.reset}`,
          '',
        ].join('\r\n'),
      );
      term.write(PROMPT);
    }
  }, [mode, termReady, activeRoutedSessionId, leftIsConsole, isExecutionAllowed, autoStartProject, initWebContainerSession]);

  // Mirror boot errors into idle terminal notice
  useEffect(() => {
    const term = termRef.current;
    if (!term || mode !== 'webcontainer' || leftIsConsole) return;
    if (
      wcState.startupStage === 'error' &&
      wcState.runtimeError?.phase === 'boot' &&
      wcState.runtimeError.timestamp !== lastTerminalErrorTsRef.current
    ) {
      lastTerminalErrorTsRef.current = wcState.runtimeError.timestamp;
      term.write(
        `\r\n${ANSI.red}WebContainer Boot Failed${ANSI.reset}: ${wcState.runtimeError.message}\r\n`,
      );
    }
  }, [mode, wcState.startupStage, wcState.runtimeError, leftIsConsole]);

  // Refit when tab becomes visible
  useEffect(() => {
    if (!isActive) return;
    const frame = requestAnimationFrame(() => {
      fit();
      if (!leftIsConsole) termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isActive, fit, leftIsConsole]);

  const clearTerminal = () => {
    if (paneLayout.focused === 'right' && rightConsoleSession) {
      terminalProfileSessionStore.clearOutputOnly(rightConsoleSession.sessionId);
      return;
    }
    if (leftConsoleSession) {
      terminalProfileSessionStore.clearOutputOnly(leftConsoleSession.sessionId);
      return;
    }
    if (activeRoutedSessionId) {
      defaultTerminalRouter.clearOutput(activeRoutedSessionId);
      return;
    }
    if (activeSessionId) {
      terminalSessionManager.clearSession(activeSessionId);
    }
    termRef.current?.clear();
  };

  const openContextMenuFor = (e: React.MouseEvent, payload: Omit<ContextMenuState, 'x' | 'y'>) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(window.innerWidth - 200, Math.max(8, e.clientX));
    const y = Math.min(window.innerHeight - 280, Math.max(8, e.clientY));
    setContextMenu({ ...payload, x, y });
  };

  const handleCopySessionOutput = async (kind: 'pty' | 'console', sessionId: string) => {
    const text =
      kind === 'console'
        ? terminalProfileSessionStore.getOutputText(sessionId)
        : (terminalSessionManager.getSession(sessionId)?.outputBuffer.join('') ?? '');
    if (!text || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard blocked
    }
  };

  const handleDividerPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    isDraggingDividerRef.current = true;
    const container = viewportContainerRef.current;
    if (!container) return;
    const onMove = (ev: PointerEvent) => {
      if (!isDraggingDividerRef.current) return;
      const rect = container.getBoundingClientRect();
      if (isNarrow) {
        const ratio = (ev.clientY - rect.top) / Math.max(1, rect.height);
        setSplitRatio(Math.min(0.8, Math.max(0.2, ratio)));
      } else {
        const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
        setSplitRatio(Math.min(0.8, Math.max(0.2, ratio)));
      }
    };
    const onUp = () => {
      isDraggingDividerRef.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      requestAnimationFrame(fit);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleSetDefaultProfile = (pref: TerminalProfilePreference) => {
    runtimeExecutionSettingsStore.setProjectTerminalProfileOverride(
      effectiveProjectId,
      pref === 'auto' ? 'inherit' : pref,
    );
    setDefaultProfilePickerOpen(false);
    setProfileMenuOpen(false);
  };

  const activePtySummary = ptySessions.find((s) => s.id === activeSessionId) ?? null;
  const splitPtySummary = ptySessions.find((s) => s.id === splitSessionId) ?? null;
  const effectiveDefaultPref = runtimeExecutionSettingsStore.resolveEffectiveTerminalProfile(effectiveProjectId);

  const menuItemsCount = detectedProfiles.length + 3;
  const handleMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setMenuActiveIndex((i) => (i + 1) % Math.max(1, menuItemsCount));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setMenuActiveIndex((i) => (i - 1 + Math.max(1, menuItemsCount)) % Math.max(1, menuItemsCount));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setMenuActiveIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setMenuActiveIndex(Math.max(0, menuItemsCount - 1));
    }
  };

  const renderPtyTab = (s: (typeof ptySessions)[number], idx: number) => {
    const isSelected =
      !activeRoutedSessionId && !leftIsConsole && activeSessionId === s.id;
    const isRightSplit = !showMixedRightConsole && splitSessionId === s.id;
    const rootLabel = s.cwd && s.cwd !== '/' ? s.cwd : '/';
    const label = s.title || formatConciseSessionLabel(`Terminal ${idx + 1}`, 'Node', s.cwd);
    const accessibleLabel = `${label}, Node.js WebContainer shell, root ${rootLabel}, status ${s.status}`;

    return (
      <button
        key={s.id}
        type="button"
        onClick={() => {
          setActiveRoutedSessionId(null);
          terminalSessionManager.setActiveSessionId(s.id);
          terminalProfileSessionStore.setLeftPane(effectiveProjectId, { kind: 'pty', sessionId: s.id });
          terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left');
          if (defaultTerminalRouter.listSessions().some((routed) => routed.sessionId === s.id)) {
            defaultTerminalRouter.selectSession(s.id);
          }
        }}
        onContextMenu={(e) =>
          openContextMenuFor(e, {
            kind: 'pty',
            sessionId: s.id,
            targetId: s.targetId || 'wc:root',
            profileId: 'node',
            title: label,
          })
        }
        onKeyDown={(e) => {
          if (e.shiftKey && e.key === 'F10') {
            const rect = e.currentTarget.getBoundingClientRect();
            e.preventDefault();
            setContextMenu({
              kind: 'pty',
              sessionId: s.id,
              targetId: s.targetId || 'wc:root',
              profileId: 'node',
              title: label,
              x: Math.min(window.innerWidth - 200, Math.max(8, rect.left)),
              y: Math.min(window.innerHeight - 280, Math.max(8, rect.bottom + 4)),
            });
          }
        }}
        aria-label={accessibleLabel}
        aria-selected={isSelected}
        role="tab"
        title={`${label} (Node.js shell, cwd: ${rootLabel}, status: ${s.status}${s.exitCode !== null ? `, exit ${s.exitCode}` : ''})`}
        className={`group flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] font-sans text-[11px] transition-colors shrink-0 cursor-pointer ${
          isSelected
            ? 'bg-[var(--vscode-list-activeSelectionBackground,#2a2d2e)] text-[var(--vscode-list-activeSelectionForeground,#ffffff)] font-medium'
            : isRightSplit
              ? 'border border-[var(--vscode-focusBorder,#0078d4)]/50 text-[var(--vscode-foreground,#cccccc)]'
              : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))]'
        }`}
        data-testid={`terminal-session-tab-${s.id}`}
      >
        <Codicon name="terminal" className="text-[12px] shrink-0" />
        <span className="truncate max-w-[140px]">{label}</span>
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${getRuntimeDotClass(s.status)}`}
          aria-hidden="true"
        />
        {s.status === 'exited' && (
          <span
            onClick={(e) => {
              e.stopPropagation();
              void webcontainerService.restartTerminalSession(s.id);
            }}
            className="ml-0.5 hover:text-white rounded p-0.5"
            title="Restart session process"
            data-testid={`terminal-restart-session-btn-${s.id}`}
          >
            <Codicon name="debug-restart" className="text-[11px]" />
          </span>
        )}
        {ptySessions.length + consoleSessions.length > 1 && (
          <span
            onClick={(e) => {
              e.stopPropagation();
              defaultTerminalRouter.unregisterSession(s.id);
              terminalSessionManager.closeSession(s.id);
            }}
            className="ml-0.5 hover:text-[#f14c4c] rounded p-0.5"
            title="Close terminal session"
          >
            <Codicon name="close" className="text-[10px]" />
          </span>
        )}
      </button>
    );
  };

  const renderConsoleTab = (cs: UnifiedConsoleSession) => {
    const isLeftActive = leftConsoleSession?.sessionId === cs.sessionId;
    const isRightActive = rightConsoleSession?.sessionId === cs.sessionId;
    const isSelected = isLeftActive || isRightActive;
    const accessibleLabel = `${cs.title}, ${cs.capabilities.honestModeLabel}, root ${cs.cwd}, status ${cs.status}`;

    return (
      <button
        key={cs.sessionId}
        type="button"
        role="tab"
        aria-selected={isSelected}
        aria-label={accessibleLabel}
        data-testid={`terminal-console-tab-${cs.sessionId}`}
        title={`${cs.title} (${cs.capabilities.honestModeLabel}, root: ${cs.cwd}, status: ${cs.status})`}
        onClick={() => {
          setActiveRoutedSessionId(null);
          if (isRightActive) {
            terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right');
          } else {
            terminalProfileSessionStore.setLeftPane(effectiveProjectId, {
              kind: 'console',
              sessionId: cs.sessionId,
            });
            terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left');
          }
        }}
        onContextMenu={(e) =>
          openContextMenuFor(e, {
            kind: 'console',
            sessionId: cs.sessionId,
            targetId: cs.targetId,
            profileId: cs.profileId,
            title: cs.title,
          })
        }
        onKeyDown={(e) => {
          if (e.shiftKey && e.key === 'F10') {
            const rect = e.currentTarget.getBoundingClientRect();
            e.preventDefault();
            setContextMenu({
              kind: 'console',
              sessionId: cs.sessionId,
              targetId: cs.targetId,
              profileId: cs.profileId,
              title: cs.title,
              x: Math.min(window.innerWidth - 200, Math.max(8, rect.left)),
              y: Math.min(window.innerHeight - 280, Math.max(8, rect.bottom + 4)),
            });
          }
        }}
        className={`group flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] font-sans text-[11px] transition-colors shrink-0 cursor-pointer ${
          isSelected
            ? 'bg-[var(--vscode-list-activeSelectionBackground,#2a2d2e)] text-[var(--vscode-list-activeSelectionForeground,#ffffff)] font-medium'
            : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))]'
        }`}
      >
        <Codicon name={cs.icon} className="text-[12px] shrink-0 text-[var(--vscode-textLink-foreground,#75beff)]" />
        <span className="truncate max-w-[140px]">{cs.title}</span>
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${getRuntimeDotClass(cs.status)}`}
          aria-hidden="true"
        />
        <span
          onClick={(e) => {
            e.stopPropagation();
            terminalProfileSessionStore.closeSession(cs.sessionId);
          }}
          className="ml-0.5 hover:text-[#f14c4c] rounded p-0.5"
          title="Close console session"
        >
          <Codicon name="close" className="text-[10px]" />
        </span>
      </button>
    );
  };

  return (
    <div
      className="flex flex-col h-full min-h-0 bg-[var(--vscode-panel-background,var(--vscode-editor-background,#181818))] text-[var(--vscode-editor-foreground,#cccccc)]"
      data-testid="terminal-unified-panel"
    >
      {/* Header strip: session tabs + status + New Terminal split-button + actions */}
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-1 px-2 py-0.5 border-b border-[var(--vscode-panel-border,#2b2b2b)] bg-[var(--vscode-panel-background,var(--vscode-editor-background,#181818))] flex-shrink-0 select-none text-xs">
        <div className="flex flex-wrap items-center gap-1 min-w-0 flex-1" role="tablist" aria-label="Terminal sessions">
          {mode === 'webcontainer' ? (
            ptySessions.map((s, idx) => renderPtyTab(s, idx))
          ) : (
            <button
              type="button"
              onClick={() => {
                setActiveRoutedSessionId(null);
                terminalProfileSessionStore.setLeftPane(effectiveProjectId, null);
              }}
              data-testid="terminal-workspace-tab"
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] text-[11px] shrink-0 ${
                !activeRoutedSessionId && !leftIsConsole
                  ? 'bg-[var(--vscode-list-activeSelectionBackground,#2a2d2e)] text-[var(--vscode-list-activeSelectionForeground,#ffffff)] font-medium'
                  : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))]'
              }`}
            >
              <Codicon name="terminal" className="text-[12px]" />
              <span>1: workspace</span>
            </button>
          )}

          {/* Unified console sessions (Python, jq, other REPLs, task/output) */}
          {consoleSessions.map((cs) => renderConsoleTab(cs))}

          {/* Legacy routed sessions */}
          {nonWcSessions.map((rs) => (
            <button
              key={rs.sessionId}
              type="button"
              onClick={() => {
                setActiveRoutedSessionId(rs.sessionId);
                terminalProfileSessionStore.setLeftPane(effectiveProjectId, null);
                defaultTerminalRouter.selectSession(rs.sessionId);
              }}
              data-testid={`terminal-routed-tab-${rs.sessionId}`}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] font-sans text-[11px] transition-colors shrink-0 ${
                activeRoutedSessionId === rs.sessionId
                  ? 'bg-[var(--vscode-list-activeSelectionBackground,#2a2d2e)] text-[var(--vscode-list-activeSelectionForeground,#ffffff)] font-medium'
                  : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))]'
              }`}
              title={`${rs.engineId} (${rs.mode})`}
            >
              <Codicon name="terminal" className="text-[12px] text-[var(--vscode-textLink-foreground,#75beff)]" />
              <span className="truncate max-w-[120px]">{rs.label}</span>
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  defaultTerminalRouter.unregisterSession(rs.sessionId);
                  if (activeRoutedSessionId === rs.sessionId) setActiveRoutedSessionId(null);
                }}
                className="ml-0.5 hover:text-[#f14c4c] rounded p-0.5"
                title="Close routed session tab"
              >
                <Codicon name="close" className="text-[10px]" />
              </span>
            </button>
          ))}

          {/* Compact WebContainer status pill */}
          {mode === 'webcontainer' && !leftIsConsole && (
            <span
              data-testid="terminal-runtime-status"
              title={
                wcState.startupStage === 'error'
                  ? wcState.runtimeError?.message || 'WebContainer runtime error'
                  : `WebContainer stage: ${wcState.startupStage}`
              }
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] font-sans shrink-0 text-[var(--vscode-descriptionForeground,#999999)]"
            >
              {wcState.startupStage === 'error' && wcState.runtimeError?.phase === 'boot'
                ? 'Runtime Boot Error'
                : wcState.startupStage === 'error'
                  ? 'Runtime Error'
                  : wcState.startupStage === 'booting'
                    ? 'Booting...'
                    : wcState.startupStage === 'mounting_files'
                      ? 'Mounting...'
                      : wcState.startupStage === 'installing'
                        ? 'Installing...'
                        : wcState.startupStage === 'starting_server'
                          ? 'Starting Server...'
                          : wcState.startupStage === 'ready'
                            ? 'Server Live'
                            : wcState.startupStage === 'runtime_ready'
                              ? 'Runtime Ready'
                              : ptySessions.length === 0
                                ? 'Shell Idle'
                                : 'Shell Active'}
            </span>
          )}

          {/* Preserved BUG-006 WASI warning aggregation toggle */}
          {mode === 'webcontainer' && !activeRoutedSessionId && !leftIsConsole && wasiStats.total > 0 && (
            <button
              type="button"
              onClick={() => setShowRawWasiWarnings((prev) => !prev)}
              aria-pressed={showRawWasiWarnings}
              aria-label={
                showRawWasiWarnings
                  ? `Showing raw WASI experimental warnings (${wasiStats.total} total). Click to collapse duplicates.`
                  : `WASI experimental warnings: ${wasiStats.total} total, ${wasiStats.collapsed} collapsed. Click to show raw output.`
              }
              title={`ExperimentalWarning: WASI (${wasiStats.total} total, ${wasiStats.collapsed} collapsed). Click to ${showRawWasiWarnings ? 'collapse repeats' : 'show raw warnings'}.`}
              data-testid="terminal-wasi-toggle-btn"
              className={`rounded border px-1.5 py-0.5 text-[10px] font-sans shrink-0 transition-colors cursor-pointer ${
                showRawWasiWarnings
                  ? 'border-[#cca700]/60 bg-[#cca700]/15 text-[#cca700]'
                  : 'border-[var(--vscode-widget-border,#3c3c3c)] text-[var(--vscode-descriptionForeground,#999999)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.06))]'
              }`}
            >
              {showRawWasiWarnings
                ? `WASI raw (${wasiStats.total})`
                : wasiStats.collapsed > 0
                  ? `WASI x${wasiStats.total} (${wasiStats.collapsed} collapsed)`
                  : `WASI x${wasiStats.total}`}
            </button>
          )}

          {mode === 'webcontainer' && ptySessions.length === 0 && !leftIsConsole && (
            <button
              type="button"
              onClick={() => void initWebContainerSession('terminal')}
              disabled={!isExecutionAllowed || bootingRuntime || wcState.startupStage === 'booting'}
              className="flex items-center gap-1 px-2 py-0.5 rounded-[2px] font-sans text-[11px] bg-[var(--vscode-button-background,#0e639c)] text-white hover:bg-[var(--vscode-button-hoverBackground,#1177bb)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer"
              title="Authorize and boot WebContainer runtime"
              data-testid="terminal-start-runtime-btn"
            >
              <Codicon name={bootingRuntime || wcState.startupStage === 'booting' ? 'loading' : 'play'} className="text-[11px]" />
              <span>
                {bootingRuntime || wcState.startupStage === 'booting'
                  ? 'Starting...'
                  : wcState.startupStage === 'error' && wcState.runtimeError?.phase === 'boot'
                    ? 'Retry WebContainer'
                    : 'Start WebContainer'}
              </span>
            </button>
          )}

          {(runtimeBootError || (wcState.startupStage === 'error' && wcState.runtimeError?.phase === 'boot' && wcState.runtimeError.message)) && (
            <span
              className="ml-1 max-w-full break-words text-[10px] text-[#f48771]"
              title={runtimeBootError || wcState.runtimeError?.message || ''}
              data-testid="terminal-runtime-error"
            >
              {runtimeBootError || wcState.runtimeError?.message}
            </span>
          )}
        </div>

        {/* Right actions: compact New Terminal split-button + Split + Clear + Kill */}
        <div className="flex items-center gap-0.5 shrink-0">
          <div ref={splitButtonWrapRef} className="relative flex items-center">
            <button
              type="button"
              onClick={() => void handleNewTerminal()}
              disabled={!isExecutionAllowed}
              className="flex h-5 w-5 items-center justify-center rounded-l text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title={`New Terminal (${effectiveDefault.profile?.label ?? 'Auto Detect'})`}
              aria-label={`New Terminal (${effectiveDefault.profile?.label ?? 'Auto Detect'})`}
              data-testid="terminal-new-session-btn"
            >
              <Codicon name="plus" className="text-[12px]" />
            </button>
            <button
              ref={dropdownTriggerRef}
              type="button"
              onClick={() => {
                setMenuActiveIndex(0);
                setDefaultProfilePickerOpen(false);
                setProfileMenuOpen((prev) => !prev);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setMenuActiveIndex(0);
                  setDefaultProfilePickerOpen(false);
                  setProfileMenuOpen(true);
                }
              }}
              aria-haspopup="menu"
              aria-expanded={profileMenuOpen}
              aria-label="New Terminal profile menu"
              title="Launch Runtime Profile..."
              data-testid="terminal-profile-dropdown-btn"
              className="flex h-5 w-4 items-center justify-center rounded-r text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#ffffff)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] transition-colors cursor-pointer"
            >
              <Codicon name="chevron-down" className="text-[10px]" />
            </button>

            {profileMenuOpen && (
              <div
                role="menu"
                aria-label="Terminal Runtime Profiles"
                onKeyDown={handleMenuKeyDown}
                data-testid="terminal-profile-menu"
                className="fixed sm:absolute right-2 sm:right-0 top-auto sm:top-full z-[999] mt-1 w-64 max-w-[calc(100vw-16px)] rounded-[4px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] py-1 shadow-xl text-[11px] text-[var(--vscode-menu-foreground,#cccccc)]"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--vscode-descriptionForeground,#999999)]">
                  Detected Runtime Profiles
                </div>

                {detectedProfiles.map((profile, idx) => (
                  <button
                    key={profile.key}
                    type="button"
                    role="menuitem"
                    aria-disabled={!profile.available}
                    disabled={!profile.available}
                    onMouseEnter={() => setMenuActiveIndex(idx)}
                    onClick={() => void openProfileSession(profile)}
                    data-testid={`terminal-profile-option-${profile.profileId}-${profile.targetId}`}
                    className={`flex w-full items-start gap-2 px-2.5 py-1.5 text-left transition-colors ${
                      !profile.available
                        ? 'opacity-50 cursor-not-allowed'
                        : menuActiveIndex === idx
                          ? 'bg-[var(--vscode-menu-selectionBackground,#04395e)] text-[var(--vscode-menu-selectionForeground,#ffffff)] cursor-pointer'
                          : 'hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-[var(--vscode-menu-selectionForeground,#ffffff)] cursor-pointer'
                    }`}
                  >
                    <Codicon name={profile.icon} className="mt-0.5 text-[12px] shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-medium">
                          {profile.profileId === 'node'
                            ? `New Node.js Terminal`
                            : profile.profileId === 'python'
                              ? 'New Python Console'
                              : profile.profileId === 'jq'
                                ? 'New jq Console'
                                : `New ${profile.label}`}
                        </span>
                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${getRuntimeDotClass(profile.runtimeStage)}`} />
                      </div>
                      <div className="truncate text-[10px] opacity-75">
                        {profile.available
                          ? `${profile.rootDir || '/'}${profile.needsInitialization ? ' (starts runtime)' : ' (ready)'}`
                          : profile.disabledReason || 'Unavailable'}
                      </div>
                    </div>
                  </button>
                ))}

                {/* Unavailable preferred profile fallback notice */}
                {effectiveDefault.unavailableReason && effectiveDefault.fallbackProfile && (
                  <div className="mx-2 my-1 rounded border border-[#cca700]/40 bg-[#cca700]/10 px-2 py-1 text-[10px] text-[#cca700]">
                    {effectiveDefault.unavailableReason} Default + will open {effectiveDefault.fallbackProfile.label}.
                  </div>
                )}

                <div className="my-1 border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)]" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    void handleToggleSplit();
                  }}
                  data-testid="terminal-menu-split-btn"
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
                >
                  <Codicon name="split-horizontal" className="text-[12px] shrink-0" />
                  <span>{hasSplit ? 'Close Split View' : 'Split Terminal'}</span>
                </button>

                {detectedProfiles.filter((p) => p.available && p.executionType !== 'task-output').length > 1 && (
                  <div className="px-2.5 py-1">
                    <div className="text-[9.5px] uppercase tracking-wider text-[var(--vscode-descriptionForeground,#999999)] mb-1">
                      Split with Profile
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {detectedProfiles
                        .filter((p) => p.available && p.executionType !== 'task-output')
                        .map((p) => (
                          <button
                            key={`split-${p.key}`}
                            type="button"
                            role="menuitem"
                            onClick={() => void openProfileSession(p, { split: true })}
                            data-testid={`terminal-split-profile-${p.profileId}-${p.targetId}`}
                            className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
                          >
                            {p.fullLabel}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                <div className="my-1 border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)]" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setDefaultProfilePickerOpen((prev) => !prev)}
                  data-testid="terminal-menu-select-default-btn"
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Codicon name="settings-gear" className="text-[12px] shrink-0" />
                    <span>Select Default Profile</span>
                  </span>
                  <span className="text-[10px] opacity-70">{effectiveDefaultPref.effectiveProfile}</span>
                </button>

                {defaultProfilePickerOpen && (
                  <div className="border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)] bg-[var(--vscode-editorWidget-background,#1e1e1e)] py-1" role="group" aria-label="Default Terminal Profile">
                    {(['auto', ...Array.from(new Set(detectedProfiles.map((p) => p.profileId)))] as TerminalProfilePreference[]).map((pref) => (
                      <button
                        key={`def-${pref}`}
                        type="button"
                        role="menuitemradio"
                        aria-checked={effectiveDefaultPref.effectiveProfile === pref}
                        onClick={() => handleSetDefaultProfile(pref)}
                        data-testid={`terminal-default-profile-opt-${pref}`}
                        className="flex w-full items-center justify-between px-4 py-1 text-left text-[10.5px] hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
                      >
                        <span>{pref === 'auto' ? 'Auto Detect (Project Default)' : pref}</span>
                        {effectiveDefaultPref.effectiveProfile === pref && (
                          <Codicon name="check" className="text-[11px]" />
                        )}
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    if (onRevealRuntime) onRevealRuntime();
                    else window.dispatchEvent(new CustomEvent('workbench:focus-runtimes'));
                  }}
                  data-testid="terminal-menu-manage-runtimes-btn"
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
                >
                  <Codicon name="vm-running" className="text-[12px] shrink-0" />
                  <span>Manage Runtimes</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleToggleSplit()}
            disabled={!isExecutionAllowed}
            className={`flex h-5 w-5 items-center justify-center rounded disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer ${
              hasSplit
                ? 'bg-[var(--vscode-list-activeSelectionBackground,#04395e)] text-white'
                : 'text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))]'
            }`}
            title={hasSplit ? 'Close Split View' : 'Split Terminal (Ctrl+\\)'}
            aria-label={hasSplit ? 'Close Split View' : 'Split Terminal'}
            data-testid="terminal-split-view-btn"
          >
            <Codicon name="split-horizontal" className="text-[12px]" />
          </button>

          <button
            type="button"
            onClick={clearTerminal}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#cccccc)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] transition-colors cursor-pointer"
            title="Clear Active Terminal (Ctrl+L)"
            aria-label="Clear Active Terminal"
            data-testid="terminal-clear-btn"
          >
            <Codicon name="clear-all" className="text-[12px]" />
          </button>

          {!activeRoutedSessionId && !leftIsConsole && activeSessionId && ptySessions.length > 1 && (
            <button
              type="button"
              onClick={() => {
                defaultTerminalRouter.unregisterSession(activeSessionId);
                terminalSessionManager.closeSession(activeSessionId);
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[#f14c4c] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.1))] transition-colors cursor-pointer"
              title="Kill Active Terminal"
              aria-label="Kill Active Terminal"
            >
              <Codicon name="trash" className="text-[12px]" />
            </button>
          )}
        </div>
      </div>

      {/* Inline rename prompt */}
      {renameTarget && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const val = renameTarget.value.trim();
            if (val) {
              if (renameTarget.kind === 'console') {
                terminalProfileSessionStore.renameSession(renameTarget.sessionId, val);
              } else {
                terminalSessionManager.renameSession(renameTarget.sessionId, val);
              }
            }
            setRenameTarget(null);
          }}
          className="flex items-center gap-2 border-b border-[var(--vscode-panel-border,#2b2b2b)] bg-[var(--vscode-editorWidget-background,#252526)] px-2.5 py-1 text-[11px]"
        >
          <label htmlFor="terminal-inline-rename-input" className="shrink-0">Rename:</label>
          <input
            id="terminal-inline-rename-input"
            type="text"
            autoFocus
            value={renameTarget.value}
            onChange={(e) => setRenameTarget({ ...renameTarget, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setRenameTarget(null);
            }}
            className="min-w-0 flex-1 rounded border border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-input-background,#1e1e1e)] px-1.5 py-0.5 text-[11px] text-[var(--vscode-input-foreground,#e0e0e0)] focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white cursor-pointer"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setRenameTarget(null)}
            className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] cursor-pointer"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Restart confirmation bar for context menu */}
      {confirmRestartTarget && (
        <div
          role="alertdialog"
          aria-label="Confirm session restart"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[#cca700]/50 bg-[#cca700]/10 px-2.5 py-1.5 text-[11px]"
        >
          <span>
            {confirmRestartTarget.kind === 'console'
              ? `Restart "${confirmRestartTarget.title}" worker? In-memory interpreter state will be lost.`
              : `Restart "${confirmRestartTarget.title}" shell process? Active command state will be lost.`}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const target = confirmRestartTarget;
                setConfirmRestartTarget(null);
                if (target.kind === 'console') {
                  void restartConsoleRuntime(target.sessionId);
                } else {
                  void webcontainerService.restartTerminalSession(target.sessionId);
                }
              }}
              className="rounded bg-[var(--vscode-button-background,#0078d4)] px-2 py-0.5 text-[10px] text-white cursor-pointer"
            >
              Restart
            </button>
            <button
              type="button"
              onClick={() => setConfirmRestartTarget(null)}
              className="rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-0.5 text-[10px] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Trust Lock Banner */}
      {!isExecutionAllowed && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[var(--vscode-editorWidget-background,#252526)] border-b border-[var(--vscode-widget-border,#3c3c3c)] text-[11px] text-[#cca700] break-words"
          data-testid="terminal-trust-blocked-banner"
        >
          <span>
            {executionBlockedReason ||
              'Terminal execution is paused in Import Only mode until you choose Trust & Run.'}
          </span>
        </div>
      )}

      {/* Cross-runtime mismatch hint for Node shell (never auto-reroutes) */}
      {!leftIsConsole && crossRuntimeHint && (
        <div
          data-testid="terminal-cross-runtime-hint"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1 bg-[var(--vscode-editorWidget-background,#252526)] border-b border-[var(--vscode-widget-border,#3c3c3c)] text-[10.5px]"
        >
          <span className="min-w-0 break-words text-[var(--vscode-descriptionForeground,#cccccc)]">
            {crossRuntimeHint.reason}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const match = detectedProfiles.find((p) => p.profileId === crossRuntimeHint.suggestedProfileId);
                setCrossRuntimeHint(null);
                if (match) void openProfileSession(match, { split: true });
              }}
              className="rounded border border-[var(--vscode-focusBorder,#0078d4)] px-2 py-0.5 text-[10px] text-[var(--vscode-textLink-foreground,#75beff)] cursor-pointer"
            >
              {crossRuntimeHint.suggestedLabel}
            </button>
            <button
              type="button"
              onClick={() => setCrossRuntimeHint(null)}
              aria-label="Dismiss hint"
              className="rounded p-0.5 text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#ffffff)] cursor-pointer"
            >
              <Codicon name="close" className="text-[10px]" />
            </button>
          </div>
        </div>
      )}

      {/* Main viewport area: supports single pane or mixed-runtime resizable split (adaptive stack on narrow screens) */}
      <div
        ref={viewportContainerRef}
        className={`flex-1 min-h-0 flex overflow-hidden bg-[var(--vscode-panel-background,var(--vscode-editor-background,#181818))] ${
          hasSplit && isNarrow ? 'flex-col' : 'flex-row'
        }`}
      >
        {/* Left / primary pane */}
        <div
          style={
            hasSplit
              ? isNarrow
                ? { height: `${Math.round(splitRatio * 100)}%`, width: '100%' }
                : { width: `${Math.round(splitRatio * 100)}%`, height: '100%' }
              : { width: '100%', height: '100%' }
          }
          className="flex min-h-0 min-w-0 flex-col overflow-hidden"
        >
          {leftConsoleSession ? (
            <InteractiveConsolePane
              session={leftConsoleSession}
              projectFiles={project.files || []}
              detectedProfiles={detectedProfiles}
              activeFilePath={activeFilePath}
              fontSize={resolvedFontSize}
              isFocused={paneLayout.focused === 'left'}
              siblingSessionCount={
                consoleSessions.filter(
                  (cs) => cs.sessionId !== leftConsoleSession.sessionId && cs.targetId === leftConsoleSession.targetId,
                ).length
              }
              onFocus={() => terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left')}
              onOpenProfile={(pid) => {
                const match = detectedProfiles.find((p) => p.profileId === pid);
                if (match) void openProfileSession(match, { split: true });
              }}
              onManageRuntimes={() => {
                if (onRevealRuntime) onRevealRuntime(leftConsoleSession.targetId);
                else window.dispatchEvent(new CustomEvent('workbench:focus-runtimes'));
              }}
              onClosePane={
                hasSplit
                  ? () => terminalProfileSessionStore.closeSession(leftConsoleSession.sessionId)
                  : undefined
              }
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col overflow-hidden">
              {hasSplit && (
                <div className="flex min-h-7 items-center justify-between gap-1 border-b border-[var(--vscode-panel-border,#2b2b2b)] px-2 py-0.5 text-[11px] shrink-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Codicon name="terminal" className="text-[12px] shrink-0" />
                    <span className="truncate font-medium">
                      {activePtySummary?.title || 'Node.js Shell'}
                    </span>
                    <span className="text-[10px] text-[var(--vscode-descriptionForeground,#999999)] truncate">
                      {activePtySummary?.cwd || '/'}
                    </span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {activeSessionId && (
                      <button
                        type="button"
                        onClick={() => terminalSessionManager.interruptSession(activeSessionId)}
                        title="Send Ctrl+C to Node shell"
                        aria-label="Interrupt Node shell"
                        className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[#cca700] cursor-pointer"
                      >
                        <Codicon name="debug-stop" className="text-[11px]" />
                      </button>
                    )}
                    {activeSessionId && (
                      <button
                        type="button"
                        onClick={() => terminalSessionManager.clearSession(activeSessionId)}
                        title="Clear Node shell output"
                        aria-label="Clear Node shell"
                        className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[var(--vscode-foreground,#ffffff)] cursor-pointer"
                      >
                        <Codicon name="clear-all" className="text-[11px]" />
                      </button>
                    )}
                  </div>
                </div>
              )}
              <div
                ref={hostRef}
                onFocusCapture={() => {
                  if (activeSessionId) terminalSessionManager.setActiveSessionId(activeSessionId);
                  terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'left');
                }}
                className="flex-1 min-h-0 w-full overflow-hidden px-2 py-1"
                data-testid="terminal-primary-viewport"
              />
            </div>
          )}
        </div>

        {/* Resizable split divider */}
        {hasSplit && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation={isNarrow ? 'horizontal' : 'vertical'}
            aria-label="Resize split terminal panes"
            aria-valuenow={Math.round(splitRatio * 100)}
            aria-valuemin={20}
            aria-valuemax={80}
            data-testid="terminal-split-divider"
            onPointerDown={handleDividerPointerDown}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                setSplitRatio((r) => Math.max(0.2, r - 0.05));
              } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                setSplitRatio((r) => Math.min(0.8, r + 0.05));
              }
            }}
            className={`shrink-0 bg-[var(--vscode-panel-border,#2b2b2b)] hover:bg-[var(--vscode-focusBorder,#0078d4)] transition-colors focus:bg-[var(--vscode-focusBorder,#0078d4)] focus:outline-none ${
              isNarrow ? 'h-1 w-full cursor-row-resize' : 'w-1 h-full cursor-col-resize'
            }`}
          />
        )}

        {/* Right / secondary pane (mixed console OR second Node PTY) */}
        {showMixedRightConsole && rightConsoleSession && (
          <div
            style={
              isNarrow
                ? { height: `${Math.round((1 - splitRatio) * 100)}%`, width: '100%' }
                : { width: `${Math.round((1 - splitRatio) * 100)}%`, height: '100%' }
            }
            className="min-h-0 min-w-0 overflow-hidden"
            data-testid="terminal-split-viewport"
          >
            <InteractiveConsolePane
              session={rightConsoleSession}
              projectFiles={project.files || []}
              detectedProfiles={detectedProfiles}
              activeFilePath={activeFilePath}
              fontSize={resolvedFontSize}
              isFocused={paneLayout.focused === 'right'}
              siblingSessionCount={
                consoleSessions.filter(
                  (cs) => cs.sessionId !== rightConsoleSession.sessionId && cs.targetId === rightConsoleSession.targetId,
                ).length
              }
              onFocus={() => terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right')}
              onOpenProfile={(pid) => {
                const match = detectedProfiles.find((p) => p.profileId === pid);
                if (match) void openProfileSession(match, { split: true });
              }}
              onManageRuntimes={() => {
                if (onRevealRuntime) onRevealRuntime(rightConsoleSession.targetId);
                else window.dispatchEvent(new CustomEvent('workbench:focus-runtimes'));
              }}
              onClosePane={() => terminalProfileSessionStore.setRightPane(effectiveProjectId, null)}
            />
          </div>
        )}

        {!showMixedRightConsole && splitSessionId && (
          <div
            style={
              isNarrow
                ? { height: `${Math.round((1 - splitRatio) * 100)}%`, width: '100%' }
                : { width: `${Math.round((1 - splitRatio) * 100)}%`, height: '100%' }
            }
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            <div className="flex min-h-7 items-center justify-between gap-1 border-b border-[var(--vscode-panel-border,#2b2b2b)] px-2 py-0.5 text-[11px] shrink-0">
              <div className="flex min-w-0 items-center gap-1.5">
                <Codicon name="terminal" className="text-[12px] shrink-0" />
                <span className="truncate font-medium">
                  {splitPtySummary?.title || 'Node.js Shell (Split)'}
                </span>
                <span className="text-[10px] text-[var(--vscode-descriptionForeground,#999999)] truncate">
                  {splitPtySummary?.cwd || '/'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => terminalSessionManager.setSplitSessionId(null)}
                title="Close split pane"
                aria-label="Close split pane"
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--vscode-descriptionForeground,#999999)] hover:text-[#f14c4c] cursor-pointer"
              >
                <Codicon name="close" className="text-[11px]" />
              </button>
            </div>
            <div
              ref={splitHostRef}
              onFocusCapture={() => {
                terminalSessionManager.setActiveSessionId(splitSessionId);
                terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right');
              }}
              className="flex-1 min-h-0 w-full overflow-hidden px-2 py-1"
              data-testid="terminal-split-viewport"
            />
          </div>
        )}
      </div>

      {/* Session context menu */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          role="menu"
          aria-label={`Actions for ${contextMenu.title}`}
          data-testid="terminal-session-context-menu"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          className="fixed z-[1000] w-52 rounded-[4px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] py-1 shadow-xl text-[11px] text-[var(--vscode-menu-foreground,#cccccc)]"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenameTarget({ kind: contextMenu.kind, sessionId: contextMenu.sessionId, value: contextMenu.title });
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="edit" className="text-[12px]" />
            <span>Rename</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu;
              setContextMenu(null);
              if (target.kind === 'console') {
                terminalProfileSessionStore.setRightPane(effectiveProjectId, {
                  kind: 'console',
                  sessionId: target.sessionId,
                });
                terminalProfileSessionStore.setFocusedPane(effectiveProjectId, 'right');
              } else {
                void handleToggleSplit();
              }
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="split-horizontal" className="text-[12px]" />
            <span>Split</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (contextMenu.kind === 'console') {
                terminalProfileSessionStore.clearOutputOnly(contextMenu.sessionId);
              } else {
                terminalSessionManager.clearSession(contextMenu.sessionId);
              }
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="clear-all" className="text-[12px]" />
            <span>Clear</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void handleCopySessionOutput(contextMenu.kind, contextMenu.sessionId);
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="copy" className="text-[12px]" />
            <span>Copy Output</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu;
              setContextMenu(null);
              setConfirmRestartTarget({
                kind: target.kind,
                sessionId: target.sessionId,
                title: target.title,
              });
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="debug-restart" className="text-[12px]" />
            <span>Restart Session</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const tid = contextMenu.targetId;
              setContextMenu(null);
              if (onRevealRuntime) onRevealRuntime(tid);
              else window.dispatchEvent(new CustomEvent('workbench:focus-runtimes'));
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="vm-running" className="text-[12px]" />
            <span>Reveal Runtime</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              setProfileMenuOpen(true);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white cursor-pointer"
          >
            <Codicon name="arrow-swap" className="text-[12px]" />
            <span>Open Runtime Profile...</span>
          </button>
          <div className="my-1 border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (contextMenu.kind === 'console') {
                terminalProfileSessionStore.closeSession(contextMenu.sessionId);
              } else {
                defaultTerminalRouter.unregisterSession(contextMenu.sessionId);
                terminalSessionManager.closeSession(contextMenu.sessionId);
              }
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[#f48771] hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] cursor-pointer"
          >
            <Codicon name="close" className="text-[12px]" />
            <span>Close Session</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default TerminalTab;

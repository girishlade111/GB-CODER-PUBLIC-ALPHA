import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Terminal as XTerm } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import Codicon from '../ui/Codicon';
import { MultiFileProject } from '../../types/files';
import {
  ANSI,
  LocalShellContext,
  ShellPackage,
  ShellPackageError,
  runLocalCommand,
} from '../../services/localShell';
import {
  webcontainerService,
} from '../../services/webcontainer/webcontainerService';
import {
  terminalSessionManager,
} from '../../services/webcontainer/terminalSessionManager';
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
}

const PROMPT = `${ANSI.brightGreen}gb${ANSI.reset}${ANSI.gray}:${ANSI.reset}${ANSI.brightCyan}~${ANSI.reset}${ANSI.gray}$${ANSI.reset} `;
const FONT_SIZE = 13;
const FONT_FAMILY = 'JetBrains Mono, Menlo, Consolas, "Courier New", monospace';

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

/**
 * Hardened xterm disposal.
 * Guarantees idempotent disposal, cancels pending animation frames, and
 * prevents unhandled exceptions during rapid tab switching or container resizing.
 */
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

const TerminalTab: React.FC<TerminalTabProps> = ({
  project,
  resolvedPackages,
  unresolvedPackages,
  isResolvingPackages,
  isActive,
  projectId,
  autoStartProject = false,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  const splitHostRef = useRef<HTMLDivElement>(null);
  const splitTermRef = useRef<XTerm | null>(null);
  const splitFitAddonRef = useRef<FitAddon | null>(null);

  /** Active execution mode */
  const [mode, setMode] = useState<TerminalExecutionMode>(() => {
    if (webcontainerService.isSupported()) return 'webcontainer';
    return 'local';
  });

  const [wcState, setWcState] = useState(() => webcontainerService.getState());
  const lastTerminalErrorTsRef = useRef<number | null>(null);
  const [routerVersion, setRouterVersion] = useState(0);
  const [activeRoutedSessionId, setActiveRoutedSessionId] = useState<string | null>(null);
  const effectiveProjectId = projectId || (project as unknown as { id?: string }).id;

  const allSessions = useSyncExternalStore(
    (cb) => terminalSessionManager.subscribe(cb),
    () => terminalSessionManager.listSessions(),
    () => terminalSessionManager.listSessions(),
  );

  const sessions = useMemo(
    () => allSessions.filter((session) => session.projectId === effectiveProjectId),
    [allSessions, effectiveProjectId],
  );
  const selectedSessionId = terminalSessionManager.getActiveSessionId();
  const selectedSplitId = terminalSessionManager.getSplitSessionId();
  const activeSessionId = selectedSessionId === selectedSplitId
    ? sessions.find((session) => session.id !== selectedSplitId)?.id ?? null
    : sessions.some((session) => session.id === selectedSessionId)
      ? selectedSessionId : sessions.find((session) => session.id !== selectedSplitId)?.id ?? null;
  const splitSessionId = selectedSplitId !== activeSessionId &&
    sessions.some((session) => session.id === selectedSplitId) ? selectedSplitId : null;
  const activeOutputEpoch =
    sessions.find((session) => session.id === activeSessionId)?.outputEpoch ?? 0;
  const splitOutputEpoch =
    sessions.find((session) => session.id === splitSessionId)?.outputEpoch ?? 0;

  const [showRawWasiWarnings, setShowRawWasiWarnings] = useState(false);
  const [wasiStats, setWasiStats] = useState<WasiWarningStats>({
    total: 0,
    collapsed: 0,
    byPid: {},
  });

  /** Current input line, cursor offset, and history recall state. */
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
  const isWebContainerSupported = webcontainerService.isSupported();

  // Subscribe to TerminalRouter updates for non-WebContainer runtime sessions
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
          (!effectiveProjectId || s.projectId === effectiveProjectId),
      );
  }, [routerVersion, effectiveProjectId]);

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

  const fit = useCallback(() => {
    try {
      if (hostRef.current && hostRef.current.clientWidth > 0 && hostRef.current.clientHeight > 0) {
        fitAddonRef.current?.fit();
        if (termRef.current && activeSessionId && !activeRoutedSessionId) {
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
  }, [activeSessionId, activeRoutedSessionId, splitSessionId]);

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
      const effectiveId = projectId || (projectRef.current as unknown as { id?: string }).id;
      const trustCheck = runtimeTrustRegistry.canExecute(effectiveId);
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
    [projectId, resolvedPackages, unresolvedPackages, isResolvingPackages, writePrompt],
  );

  const isExecutionAllowed = useSyncExternalStore(
    useCallback((cb) => runtimeTrustRegistry.subscribe(cb), []),
    () => runtimeTrustRegistry.canExecute(effectiveProjectId).allowed,
    () => runtimeTrustRegistry.canExecute(effectiveProjectId).allowed,
  );
  const executionBlockedReason = isExecutionAllowed
    ? undefined
    : runtimeTrustRegistry.canExecute(effectiveProjectId).reason;

  // Setup WebContainer subscription and clear stale local error when runtime recovers
  useEffect(() => {
    return webcontainerService.subscribe(() => {
      const next = webcontainerService.getState();
      setWcState(next);
      if (next.startupStage !== 'error') {
        setRuntimeBootError(null);
      }
    });
  }, []);

  // Attach project scope to webcontainerService
  useEffect(() => {
    if (effectiveProjectId) {
      webcontainerService.attachProject(effectiveProjectId);
    }
  }, [effectiveProjectId]);

  /**
   * Authorizes and boots WebContainer lazily via RuntimeSupervisor, then binds the
   * resulting interactive PTY session into TerminalRouter. Never called merely
   * by opening the IDE or Terminal tab without explicit execution intent.
   */
  const initWebContainerSession = useCallback(async (
    intent: 'terminal' | 'auto-start' = 'terminal',
    pendingCommand?: string,
  ) => {
    const currentProj = projectRef.current;
    const effectiveId = projectId || (currentProj as unknown as { id?: string }).id || 'workspace';
    if (!runtimeTrustRegistry.canExecute(effectiveId).allowed) return;
    if (!isWebContainerSupported || isStartingShellRef.current) return;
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

      const needsMount =
        autoStartProject || !webcontainerService.isProjectMounted(effectiveId);
      if (needsMount) {
        if (effectiveId) {
          webcontainerService.attachProject(effectiveId);
        }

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

      const session = await terminalSessionManager.getOrCreateSession(container, {
        title: 'Terminal 1',
        cols: termRef.current?.cols || 80,
        rows: termRef.current?.rows || 24,
        projectId: effectiveId,
        epoch: webcontainerService.getSessionEpoch(),
      });

      defaultTerminalRouter.registerSession({
        sessionId: session.id,
        projectId: effectiveId,
        engineId: 'webcontainer',
        label: session.title || 'Terminal 1',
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
      defaultTerminalRouter.selectSession(session.id);

      setActiveRoutedSessionId(null);
      terminalSessionManager.setActiveSessionId(session.id);
      const currentStage = webcontainerService.getState().startupStage;
      if (currentStage === 'idle' || currentStage === 'booting') {
        webcontainerService.setStartupStage('runtime_ready');
      }
      idleNoticeShownRef.current = false;

      if (pendingCommand && pendingCommand.trim()) {
        await defaultTerminalRouter.sendInput(session.id, `${pendingCommand.trim()}\r`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRuntimeBootError(msg);
      termRef.current?.write(`\r\n${ANSI.red}[Runtime] ${msg}${ANSI.reset}\r\n`);
      console.error('[TerminalTab] Session init failed:', err);
    } finally {
      isStartingShellRef.current = false;
      setBootingRuntime(false);
    }
  }, [autoStartProject, isWebContainerSupported, projectId]);

  // Stable data handler ref to avoid tearing down xterm on render
  const onDataHandlerRef = useRef<(data: string) => void>();
  useEffect(() => {
    onDataHandlerRef.current = (data: string) => {
      const term = termRef.current;

      // Non-WebContainer routed runtime session (REPL or line-oriented)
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
              if (termRef.current) {
                termRef.current.write(routedPrompt);
              }
            });
          } else {
            term.write(routedPrompt);
          }
          return;
        }
        if (data === '\u007f') {
          if (cursorRef.current === 0) return;
          lineRef.current =
            lineRef.current.slice(0, cursorRef.current - 1) +
            lineRef.current.slice(cursorRef.current);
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
        lineRef.current =
          lineRef.current.slice(0, cursorRef.current) +
          printable +
          lineRef.current.slice(cursorRef.current);
        cursorRef.current += printable.length;
        if (cursorRef.current === lineRef.current.length) term.write(printable);
        else redrawLine(term, routedPrompt);
        return;
      }

      if (mode === 'webcontainer') {
        const activeId = activeSessionId;
        if (activeId) {
          const routed = defaultTerminalRouter.listSessions().some((s) => s.sessionId === activeId);
          if (routed) {
            if (data === '\u0003') {
              terminalSessionManager.interruptSession(activeId);
            } else {
              void defaultTerminalRouter.sendInput(activeId, data);
            }
          } else {
            if (data === '\u0003') terminalSessionManager.interruptSession(activeId);
            else terminalSessionManager.writeToSession(activeId, data);
          }
          return;
        }

        // Lazy WebContainer mode: buffer command until Enter, then boot via RuntimeSupervisor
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
          historyRef.current.push(trimmed);
          term.write(`${ANSI.gray}Starting WebContainer via RuntimeSupervisor for: ${trimmed}${ANSI.reset}\r\n`);
          void initWebContainerSession('terminal', trimmed);
          return;
        }
        if (data === '\u007f') {
          if (cursorRef.current === 0) return;
          lineRef.current =
            lineRef.current.slice(0, cursorRef.current - 1) +
            lineRef.current.slice(cursorRef.current);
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
        lineRef.current =
          lineRef.current.slice(0, cursorRef.current) +
          printable +
          lineRef.current.slice(cursorRef.current);
        cursorRef.current += printable.length;
        if (cursorRef.current === lineRef.current.length) term.write(printable);
        else redrawLine(term);
        return;
      }

      // Workspace Operations (Local Mode) handling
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

      switch (data) {
        case '\r': {
          const input = lineRef.current;
          lineRef.current = '';
          cursorRef.current = 0;
          historyIndexRef.current = -1;
          submitLocal(term, input);
          return;
        }
        case '\u007f': {
          if (cursorRef.current === 0) return;
          lineRef.current =
            lineRef.current.slice(0, cursorRef.current - 1) +
            lineRef.current.slice(cursorRef.current);
          cursorRef.current -= 1;
          redrawLine(term);
          return;
        }
        default:
          break;
      }

      let printable = '';
      for (const character of data) {
        const code = character.codePointAt(0) ?? 0;
        if (code >= 0x20 && code !== 0x7f) printable += character;
      }
      if (!printable) return;

      lineRef.current =
        lineRef.current.slice(0, cursorRef.current) +
        printable +
        lineRef.current.slice(cursorRef.current);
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

  // Primary XTerm setup: only opens when component is active and mounted
  useEffect(() => {
    const host = hostRef.current;
    if (!host || termRef.current || !isActive) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: FONT_SIZE,
      fontFamily: FONT_FAMILY,
      convertEol: false,
      scrollback: 3000,
      theme: {
        background: '#000000',
        foreground: '#ffffff',
        cursor: '#ffffff',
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
      },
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
              // ignore transient zero-size layout during transitions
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
  }, [isActive, effectiveProjectId]);

  // Connect active non-WebContainer routed session to primary xterm
  useEffect(() => {
    const term = termRef.current;
    if (!term || !activeRoutedSessionId || !isActive) return;

    const snapshot = defaultTerminalRouter
      .listSessions()
      .find((s) => s.sessionId === activeRoutedSessionId);
    if (!snapshot) return;

    lineRef.current = '';
    cursorRef.current = 0;
    historyIndexRef.current = -1;
    term.clear();
    term.write(
      `${ANSI.bold}${snapshot.label}${ANSI.reset} ${ANSI.gray}(${snapshot.engineId}, ${snapshot.mode}${
        snapshot.supportsStdin ? ', stdin' : ''
      }${snapshot.supportsInterrupt ? ', interrupt' : ''})${ANSI.reset}\r\n`,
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
  }, [activeRoutedSessionId, isActive]);

  // Connect active WebContainer session to primary term
  useEffect(() => {
    const term = termRef.current;
    if (!term || activeRoutedSessionId || mode !== 'webcontainer' || !activeSessionId || !isActive) {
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
      if (trailing.length > 0) {
        writeQueue.push(trailing);
      }
      if (writeQueue.length > 0) {
        try { term.write(writeQueue.join('')); } catch {}
      }
      dedup.reset();
      unsub();
    };
  }, [mode, activeSessionId, activeRoutedSessionId, isActive, activeOutputEpoch, showRawWasiWarnings]);

  // Split XTerm setup when splitSessionId is set and panel is active
  useEffect(() => {
    const splitHost = splitHostRef.current;
    if (!splitHost || !splitSessionId || splitTermRef.current || !isActive) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: FONT_SIZE,
      fontFamily: FONT_FAMILY,
      convertEol: false,
      scrollback: 3000,
      theme: {
        background: '#000000',
        foreground: '#ffffff',
        cursor: '#ffffff',
      },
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

    const splitDedup = new WasiWarningDeduplicator({
      enabled: !showRawWasiWarnings,
    });

    const session = terminalSessionManager.getSession(splitSessionId);
    if (session && session.outputBuffer.length > 0) {
      const initialSplit = splitDedup.push(session.outputBuffer.join(''));
      if (initialSplit.length > 0) {
        term.write(initialSplit);
      }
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
        if (!splitRafId) {
          splitRafId = requestAnimationFrame(flushSplitQueue);
        }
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
      if (trailing.length > 0) {
        splitWriteQueue.push(trailing);
      }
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
  }, [splitSessionId, isActive, splitOutputEpoch, showRawWasiWarnings]);

  // Mode change effect: NEVER eagerly boot WebContainer on IDE/terminal open.
  // Only boot automatically when autoStartProject=true is explicitly passed.
  useEffect(() => {
    const term = termRef.current;
    if (!term || !termReady || activeRoutedSessionId) return;

    if (!isExecutionAllowed) {
      return;
    }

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
            `${ANSI.gray}Type a command or click ${ANSI.brightCyan}Start WebContainer${ANSI.reset}${ANSI.gray}.${ANSI.reset}`,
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
          `${ANSI.gray}Type ${ANSI.brightCyan}help${ANSI.reset}${ANSI.gray} for read and manifest commands. Switch to WebContainer for a real shell.${ANSI.reset}`,
          '',
        ].join('\r\n'),
      );
      term.write(PROMPT);
    }
  }, [mode, termReady, activeRoutedSessionId, isExecutionAllowed, autoStartProject, initWebContainerSession]);

  // Mirror authoritative runtime boot errors into the idle terminal notice without conflating shell state
  useEffect(() => {
    const term = termRef.current;
    if (!term || mode !== 'webcontainer') return;
    if (
      wcState.startupStage === 'error' &&
      wcState.runtimeError?.phase === 'boot' &&
      wcState.runtimeError.timestamp !== lastTerminalErrorTsRef.current
    ) {
      lastTerminalErrorTsRef.current = wcState.runtimeError.timestamp;
      term.write(
        `\r\n${ANSI.red}WebContainer Boot Failed${ANSI.reset}: ${wcState.runtimeError.message}\r\n${ANSI.gray}Shell remains idle until WebContainer boots. Use Retry WebContainer in Preview or click Start WebContainer.${ANSI.reset}\r\n`,
      );
    }
  }, [mode, wcState.startupStage, wcState.runtimeError]);

  // Refit when tab becomes active
  useEffect(() => {
    if (!isActive) return;
    const frame = requestAnimationFrame(() => {
      fit();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isActive, fit]);

  useEffect(() => {
    const onFocus = () => termRef.current?.focus();
    window.addEventListener('gb-coder:focus-terminal', onFocus);
    return () => window.removeEventListener('gb-coder:focus-terminal', onFocus);
  }, []);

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

  const handleNewTerminal = async () => {
    if (!isExecutionAllowed) return;
    try {
      const { container, effectiveId } = await ensureSupervisedWebContainer();
      const newSession = await terminalSessionManager.createSession(container, {
        cols: termRef.current?.cols || 80,
        rows: termRef.current?.rows || 24,
        projectId: effectiveId,
      });
      registerRouterSession(newSession, effectiveId);
      defaultTerminalRouter.selectSession(newSession.id);
      setActiveRoutedSessionId(null);
      terminalSessionManager.setActiveSessionId(newSession.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRuntimeBootError(msg);
      console.error('[TerminalTab] Failed to create terminal session:', err);
    }
  };

  const handleToggleSplit = async () => {
    if (!isExecutionAllowed) return;
    if (splitSessionId) {
      terminalSessionManager.setSplitSessionId(null);
    } else {
      try {
        const { container, effectiveId } = await ensureSupervisedWebContainer();
        const otherSessions = sessions.filter((s) => s.id !== activeSessionId);
        if (otherSessions.length > 0) {
          terminalSessionManager.setSplitSessionId(otherSessions[0].id);
        } else {
          const split = await terminalSessionManager.createSession(container, {
            title: `Terminal ${sessions.length + 1} (Split)`,
            projectId: effectiveId,
          });
          registerRouterSession(split, effectiveId);
          terminalSessionManager.setSplitSessionId(split.id);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setRuntimeBootError(msg);
        console.error('[TerminalTab] Failed to toggle split terminal:', err);
      }
    }
    requestAnimationFrame(fit);
  };

  const clearTerminal = () => {
    if (activeRoutedSessionId) {
      defaultTerminalRouter.clearOutput(activeRoutedSessionId);
      return;
    }
    if (activeSessionId) {
      terminalSessionManager.clearSession(activeSessionId);
    }
    termRef.current?.clear();
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#181818] text-[#cccccc]">
      {/* VS Code Terminal Instance Subheader Strip */}
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-1 px-2 py-0.5 border-b border-[#2b2b2b] bg-[#181818] text-[#cccccc] flex-shrink-0 select-none text-xs">
        <div className="flex flex-wrap items-center gap-1 min-w-0 flex-1">
          {mode === 'webcontainer' ? (
            sessions.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setActiveRoutedSessionId(null);
                  terminalSessionManager.setActiveSessionId(s.id);
                  if (defaultTerminalRouter.listSessions().some((routed) => routed.sessionId === s.id)) {
                    defaultTerminalRouter.selectSession(s.id);
                  }
                }}
                className={`group flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] font-sans text-[11px] transition-colors shrink-0 ${
                  !activeRoutedSessionId && activeSessionId === s.id
                    ? 'bg-[#2a2d2e] text-white font-medium'
                    : 'text-[#999999] hover:text-[#cccccc] hover:bg-white/5'
                }`}
                data-testid={`terminal-session-tab-${s.id}`}
              >
                <Codicon name="terminal" className="text-[12px] text-[#cccccc]" />
                <span className="truncate max-w-[120px]">{s.title || `${idx + 1}: node`}</span>
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    s.status === 'running'
                      ? 'bg-[#89d185]'
                      : s.status === 'exited'
                      ? 'bg-[#cca700]'
                      : 'bg-[#f14c4c]'
                  }`}
                  title={`Status: ${s.status}${s.exitCode !== null ? ` (exit code ${s.exitCode})` : ''}`}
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
                {sessions.length > 1 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      defaultTerminalRouter.unregisterSession(s.id);
                      terminalSessionManager.closeSession(s.id);
                    }}
                    className="ml-0.5 hover:text-[#f14c4c] rounded p-0.5"
                    title="Kill terminal session"
                  >
                    <Codicon name="trash" className="text-[11px]" />
                  </span>
                )}
              </button>
            ))
          ) : (
            <button
              type="button"
              onClick={() => setActiveRoutedSessionId(null)}
              data-testid="terminal-workspace-tab"
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] text-[11px] shrink-0 ${
                !activeRoutedSessionId
                  ? 'bg-[#2a2d2e] text-white font-medium'
                  : 'text-[#999999] hover:text-[#cccccc] hover:bg-white/5'
              }`}
            >
              <Codicon name="terminal" className="text-[12px]" />
              <span>1: workspace</span>
            </button>
          )}

          {/* Non-WebContainer active runtime sessions registered via RuntimeSupervisor/TerminalRouter */}
          {nonWcSessions.map((rs) => (
            <button
              key={rs.sessionId}
              type="button"
              onClick={() => {
                setActiveRoutedSessionId(rs.sessionId);
                defaultTerminalRouter.selectSession(rs.sessionId);
              }}
              data-testid={`terminal-routed-tab-${rs.sessionId}`}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] font-sans text-[11px] transition-colors shrink-0 ${
                activeRoutedSessionId === rs.sessionId
                  ? 'bg-[#2a2d2e] text-white font-medium'
                  : 'text-[#999999] hover:text-[#cccccc] hover:bg-white/5'
              }`}
              title={`${rs.engineId} (${rs.mode})`}
            >
              <Codicon name="terminal" className="text-[12px] text-[#75beff]" />
              <span className="truncate max-w-[120px]">{rs.label}</span>
              <span className="rounded border border-[#3c3c3c] px-1 text-[9px] text-[#999999]">
                {rs.mode}
              </span>
              {rs.isBusy && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#cca700] shrink-0" title="Busy" />
              )}
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  defaultTerminalRouter.unregisterSession(rs.sessionId);
                  if (activeRoutedSessionId === rs.sessionId) {
                    setActiveRoutedSessionId(null);
                  }
                }}
                className="ml-0.5 hover:text-[#f14c4c] rounded p-0.5"
                title="Close routed session tab"
              >
                <Codicon name="close" className="text-[10px]" />
              </span>
            </button>
          ))}

          {mode === 'webcontainer' && (
            <span
              data-testid="terminal-runtime-status"
              title={
                wcState.startupStage === 'error'
                  ? wcState.runtimeError?.message || 'WebContainer runtime error'
                  : `WebContainer stage: ${wcState.startupStage}`
              }
              className={`rounded border px-1.5 py-0.5 text-[10px] font-sans shrink-0 ${
                wcState.startupStage === 'error'
                  ? 'border-[#f14c4c]/40 bg-[#f14c4c]/10 text-[#f48771]'
                  : wcState.startupStage === 'ready'
                  ? 'border-[#4ec9b0]/40 bg-[#4ec9b0]/10 text-[#4ec9b0]'
                  : wcState.startupStage === 'booting' ||
                    wcState.startupStage === 'mounting_files' ||
                    wcState.startupStage === 'installing' ||
                    wcState.startupStage === 'starting_server'
                  ? 'border-[#0078d4]/40 bg-[#0078d4]/10 text-[#75beff]'
                  : 'border-[#3c3c3c] bg-[#252526] text-[#999999]'
              }`}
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
                : sessions.length === 0
                ? 'Shell Idle'
                : 'Shell Active'}
            </span>
          )}
          {mode === 'webcontainer' && !activeRoutedSessionId && wasiStats.total > 0 && (
            <button
              type="button"
              onClick={() => setShowRawWasiWarnings((prev) => !prev)}
              aria-pressed={showRawWasiWarnings}
              aria-label={
                showRawWasiWarnings
                  ? `Showing raw WASI experimental warnings (${wasiStats.total} total). Click to collapse duplicates.`
                  : `WASI experimental warnings: ${wasiStats.total} total, ${wasiStats.collapsed} collapsed. Click to show raw output.`
              }
              title={
                `ExperimentalWarning: WASI (${wasiStats.total} total, ${wasiStats.collapsed} collapsed; PIDs: ${Object.entries(wasiStats.byPid).map(([p, c]) => `${p}:${c}`).join(', ')}). Click to ${showRawWasiWarnings ? 'collapse repeats' : 'show raw warnings'}.`
              }
              data-testid="terminal-wasi-toggle-btn"
              className={`rounded border px-1.5 py-0.5 text-[10px] font-sans shrink-0 transition-colors ${
                showRawWasiWarnings
                  ? 'border-[#cca700]/60 bg-[#cca700]/15 text-[#cca700] hover:bg-[#cca700]/25'
                  : 'border-[#3c3c3c] bg-[#252526] text-[#999999] hover:text-[#cccccc] hover:bg-white/5'
              }`}
            >
              {showRawWasiWarnings
                ? `WASI raw (${wasiStats.total})`
                : wasiStats.collapsed > 0
                  ? `WASI x${wasiStats.total} (${wasiStats.collapsed} collapsed)`
                  : `WASI x${wasiStats.total}`}
            </button>
          )}
          {mode === 'webcontainer' && sessions.length === 0 && (
            <button
              type="button"
              onClick={() => void initWebContainerSession('terminal')}
              disabled={!isExecutionAllowed || bootingRuntime || wcState.startupStage === 'booting'}
              className="flex items-center gap-1 px-2 py-0.5 rounded-[2px] font-sans text-[11px] bg-[#0e639c] text-white hover:bg-[#1177bb] disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
              title="Authorize and boot WebContainer runtime"
              data-testid="terminal-start-runtime-btn"
            >
              <Codicon name={bootingRuntime || wcState.startupStage === 'booting' ? 'loading' : 'play'} className="text-[11px]" />
              <span>{bootingRuntime || wcState.startupStage === 'booting' ? 'Starting...' : wcState.startupStage === 'error' && wcState.runtimeError?.phase === 'boot' ? 'Retry WebContainer' : 'Start WebContainer'}</span>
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

        {/* Right Action Icons matching VS Code */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleNewTerminal()}
            disabled={!isExecutionAllowed}
            className="flex h-5 w-5 items-center justify-center rounded text-[#999999] hover:text-[#cccccc] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="New Terminal (Ctrl+Shift+`)"
            data-testid="terminal-new-session-btn"
          >
            <Codicon name="plus" className="text-[12px]" />
          </button>

          <button
            type="button"
            onClick={() => void handleToggleSplit()}
            disabled={!isExecutionAllowed}
            className={`flex h-5 w-5 items-center justify-center rounded disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
              splitSessionId
                ? 'bg-[#04395e] text-white'
                : 'text-[#999999] hover:text-[#cccccc] hover:bg-white/10'
            }`}
            title={splitSessionId ? 'Close Split View' : 'Split Terminal (Ctrl+\\)'}
            data-testid="terminal-split-view-btn"
          >
            <Codicon name="split-horizontal" className="text-[12px]" />
          </button>

          <button
            type="button"
            onClick={clearTerminal}
            className="flex h-5 w-5 items-center justify-center rounded text-[#999999] hover:text-[#cccccc] hover:bg-white/10 transition-colors"
            title="Clear Terminal (Ctrl+L)"
            data-testid="terminal-clear-btn"
          >
            <Codicon name="clear-all" className="text-[12px]" />
          </button>

          {!activeRoutedSessionId && activeSessionId && sessions.length > 1 && (
            <button
              type="button"
              onClick={() => {
                defaultTerminalRouter.unregisterSession(activeSessionId);
                terminalSessionManager.closeSession(activeSessionId);
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-[#999999] hover:text-[#f14c4c] hover:bg-white/10 transition-colors"
              title="Kill Terminal"
            >
              <Codicon name="trash" className="text-[12px]" />
            </button>
          )}
        </div>
      </div>

      {/* Trust Lock Banner when imported project has not consented to execution */}
      {!isExecutionAllowed && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#252526] border-b border-[#3c3c3c] text-[11px] text-[#cca700] break-words"
          data-testid="terminal-trust-blocked-banner"
        >
          <span>
            {executionBlockedReason ||
              'Terminal execution is paused in Import Only mode until you choose Trust & Run.'}
          </span>
        </div>
      )}

      {/* Terminal Viewport(s) */}
      <div className="flex-1 min-h-0 flex overflow-hidden bg-[#181818]">
        <div
          ref={hostRef}
          onFocusCapture={() => {
            if (activeSessionId) terminalSessionManager.setActiveSessionId(activeSessionId);
          }}
          className={`h-full min-h-0 overflow-hidden px-2 py-1 bg-[#181818] ${
            splitSessionId ? 'w-1/2 border-r border-[#2b2b2b]' : 'w-full'
          }`}
          data-testid="terminal-primary-viewport"
        />

        {splitSessionId && (
          <div
            ref={splitHostRef}
            onFocusCapture={() => terminalSessionManager.setActiveSessionId(splitSessionId)}
            className="w-1/2 h-full min-h-0 overflow-hidden px-2 py-1 bg-[#181818]"
            data-testid="terminal-split-viewport"
          />
        )}
      </div>
    </div>
  );
};

export default TerminalTab;

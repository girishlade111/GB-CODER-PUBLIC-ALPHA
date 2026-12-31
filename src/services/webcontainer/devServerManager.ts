import { terminalSessionManager } from './terminalSessionManager';
import { webcontainerService } from './webcontainerService';
import { runtimeTrustRegistry } from './runtimeTrust';

export type DevServerStatus = 'idle' | 'starting' | 'running' | 'stopping' | 'stopped' | 'error';

export interface DiscoveredPort {
  port: number;
  url: string;
  projectId?: string | null;
  sessionEpoch?: number;
  targetId?: string | null;
  discoveredAt: number;
  active: boolean;
}

export interface ManagedDevServerTarget {
  targetId: string;
  projectId: string | null;
  sessionEpoch: number;
  cwd: string;
  command: string;
  sessionId: string | null;
  status: DevServerStatus;
  port: number | null;
  url: string | null;
  error: string | null;
  startedAt: number | null;
  isPrimary: boolean;
  preferredPort: number | null;
  logs: string[];
}

export interface DevServerState {
  status: DevServerStatus;
  serverUrl: string | null;
  serverPort: number | null;
  command: string | null;
  logs: string[];
  error: string | null;
  startedAt: number | null;
  projectId?: string | null;
  sessionEpoch?: number;
  ports: DiscoveredPort[];
  selectedPort: number | null;
}

const STARTUP_IDLE_TIMEOUT_MS = 90_000;
const STARTUP_MAX_TIMEOUT_MS = 240_000;

export class DevServerManager {
  private state: DevServerState = {
    status: 'idle',
    serverUrl: null,
    serverPort: null,
    command: null,
    logs: [],
    error: null,
    startedAt: null,
    projectId: null,
    sessionEpoch: 0,
    ports: [],
    selectedPort: null,
  };

  private listeners = new Set<() => void>();
  private devSessionId: string | null = null;
  private pendingStopPromise: Promise<boolean> | null = null;
  private portCloseListeners = new Set<(port: number) => void>();
  private startupTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private startupMaxTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private startupOutputUnsub: (() => void) | null = null;
  private startupDeadlineAt = 0;
  private targets = new Map<string, ManagedDevServerTarget>();
  private targetUnsub = new Map<string, () => void>();
  private targetStopPromises = new Map<string, Promise<boolean>>();

  private clearStartupTimers(): void {
    if (this.startupTimeoutTimer) {
      clearTimeout(this.startupTimeoutTimer);
      this.startupTimeoutTimer = null;
    }
    if (this.startupMaxTimeoutTimer) {
      clearTimeout(this.startupMaxTimeoutTimer);
      this.startupMaxTimeoutTimer = null;
    }
    if (this.startupOutputUnsub) {
      try {
        this.startupOutputUnsub();
      } catch {}
      this.startupOutputUnsub = null;
    }
    this.startupDeadlineAt = 0;
  }

  private scheduleIdleStartupTimeout(boundProject: string | null | undefined, boundEpoch: number): void {
    if (this.startupTimeoutTimer) {
      clearTimeout(this.startupTimeoutTimer);
      this.startupTimeoutTimer = null;
    }
    const remainingTotal = this.startupDeadlineAt - Date.now();
    if (remainingTotal <= 0) return;
    const waitMs = Math.min(STARTUP_IDLE_TIMEOUT_MS, remainingTotal);
    this.startupTimeoutTimer = setTimeout(() => {
      if (
        this.state.status === 'starting' &&
        this.state.projectId === boundProject &&
        this.state.sessionEpoch === boundEpoch
      ) {
        this.clearStartupTimers();
        if (this.devSessionId) {
          terminalSessionManager.writeToSession(this.devSessionId, '\x03\r');
        }
        console.warn('[DevServerManager] Startup timed out waiting for server-ready event.');
        const timeoutMsg = 'Dev server startup timed out with no port readiness signal. Check terminal logs for compilation or port errors.';
        this.updateState({
          status: 'error',
          serverUrl: null,
          serverPort: null,
          selectedPort: null,
          error: timeoutMsg,
        });
        webcontainerService.reportDevServerFailure(timeoutMsg, {
          projectId: boundProject,
          epoch: boundEpoch,
        });
      }
    }, waitMs);
  }

  public getState(): DevServerState {
    return this.state;
  }

  public getDiscoveredPorts(): DiscoveredPort[] {
    return [...this.state.ports];
  }

  public getActivePorts(): DiscoveredPort[] {
    return this.state.ports.filter((p) => p.active);
  }

  public selectPort(port: number): boolean {
    const target = this.state.ports.find((p) => p.port === port && p.active);
    if (!target) {
      return false;
    }
    this.updateState({
      selectedPort: target.port,
      serverPort: target.port,
      serverUrl: target.url,
    });
    try {
      webcontainerService.updateState({
        serverPort: target.port,
        serverUrl: target.url,
      });
    } catch {
      // Ignore in mock or isolated test environments
    }
    return true;
  }

  public isRunning(projectId?: string): boolean {
    if (projectId && this.state.projectId && this.state.projectId !== projectId) {
      return false;
    }
    return this.state.status === 'running' && Boolean(this.state.serverUrl);
  }

  public isStarting(projectId?: string): boolean {
    if (projectId && this.state.projectId && this.state.projectId !== projectId) {
      return false;
    }
    return this.state.status === 'starting';
  }

  public isStopping(): boolean {
    return this.state.status === 'stopping';
  }

  public listTargets(projectId?: string): ManagedDevServerTarget[] {
    const out: ManagedDevServerTarget[] = [];
    for (const t of this.targets.values()) {
      if (projectId && t.projectId && t.projectId !== projectId) continue;
      out.push({ ...t, logs: [...t.logs] });
    }
    return out;
  }

  public getTarget(targetId: string): ManagedDevServerTarget | null {
    const t = this.targets.get(targetId);
    return t ? { ...t, logs: [...t.logs] } : null;
  }

  public isTargetRunning(targetId: string, projectId?: string): boolean {
    const t = this.targets.get(targetId);
    if (!t) return false;
    if (projectId && t.projectId && t.projectId !== projectId) return false;
    return t.status === 'running' && Boolean(t.url);
  }

  public isTargetStarting(targetId: string, projectId?: string): boolean {
    const t = this.targets.get(targetId);
    if (!t) return false;
    if (projectId && t.projectId && t.projectId !== projectId) return false;
    return t.status === 'starting';
  }

  public getActiveTargetCount(projectId?: string): number {
    let count = 0;
    for (const t of this.targets.values()) {
      if (projectId && t.projectId && t.projectId !== projectId) continue;
      if (t.status === 'running' || t.status === 'starting') count += 1;
    }
    return count;
  }

  public shouldPreserveActivePreview(incomingPort: number, projectId?: string | null): boolean {
    if (this.state.serverUrl && this.state.serverPort !== null && this.state.serverPort !== incomingPort) {
      if (!projectId || !this.state.projectId || this.state.projectId === projectId) {
        if (this.state.ports.some((p) => p.port === this.state.serverPort && p.active)) {
          return true;
        }
      }
    }
    for (const t of this.targets.values()) {
      if (projectId && t.projectId && t.projectId !== projectId) continue;
      if (t.status === 'running' && t.port !== null && t.port !== incomingPort && t.isPrimary) {
        return true;
      }
    }
    return false;
  }

  public selectTargetPreview(targetId: string): boolean {
    const t = this.targets.get(targetId);
    if (!t || t.port === null || t.status !== 'running') return false;
    return this.selectPort(t.port);
  }

  private clearTargetListener(targetId: string): void {
    const unsub = this.targetUnsub.get(targetId);
    if (unsub) {
      try { unsub(); } catch {}
      this.targetUnsub.delete(targetId);
    }
  }

  private syncAggregateStateFromTargets(): void {
    const activeTargets = Array.from(this.targets.values()).filter(
      (t) => t.status === 'running' || t.status === 'starting',
    );
    const runningTargets = activeTargets.filter((t) => t.status === 'running' && t.url && t.port !== null);
    if (runningTargets.length > 0) {
      const currentSelected = this.state.selectedPort;
      const keepSelected =
        currentSelected !== null && runningTargets.some((t) => t.port === currentSelected);
      const chosen = keepSelected
        ? runningTargets.find((t) => t.port === currentSelected)!
        : runningTargets.find((t) => t.isPrimary) ?? runningTargets[0];
      this.updateState({
        status: 'running',
        serverPort: chosen.port,
        serverUrl: chosen.url,
        selectedPort: chosen.port,
        error: null,
      });
    } else if (activeTargets.some((t) => t.status === 'starting')) {
      this.updateState({ status: 'starting' });
    }
  }

  /**
   * Starts a specific same-project Node target server in its own dedicated jsh
   * terminal session inside the shared WebContainer instance.
   */
  public async startTarget(options: {
    targetId: string;
    command: string;
    cwd?: string;
    projectId?: string | null;
    epoch?: number;
    isPrimary?: boolean;
    preferredPort?: number | null;
  }): Promise<{ ok: boolean; error?: string; conflictPort?: number }> {
    const {
      targetId,
      command,
      cwd = '',
      projectId,
      epoch,
      isPrimary = false,
      preferredPort = null,
    } = options;
    const requestedProject = projectId !== undefined ? projectId : webcontainerService.getActiveProjectId();
    const trustCheck = runtimeTrustRegistry.canExecute(requestedProject);
    if (!trustCheck.allowed) {
      return { ok: false, error: trustCheck.reason || 'Project trust approval required.' };
    }

    const existing = this.targets.get(targetId);
    if (existing && (existing.status === 'running' || existing.status === 'starting') && existing.projectId === requestedProject) {
      return { ok: true };
    }

    // Check explicit port conflicts against other active targets in the same project
    if (preferredPort !== null) {
      for (const other of this.targets.values()) {
        if (other.targetId === targetId) continue;
        if (other.projectId !== requestedProject) continue;
        if ((other.status === 'running' || other.status === 'starting') && (other.port === preferredPort || other.preferredPort === preferredPort)) {
          return {
            ok: false,
            conflictPort: preferredPort,
            error: `Port ${preferredPort} is already claimed by target "${other.targetId}". Configure a distinct port or stop the conflicting target.`,
          };
        }
      }
    }

    const container = await webcontainerService.boot();
    if (webcontainerService.getActiveProjectId() !== requestedProject) {
      return { ok: false, error: 'Project switched during server startup.' };
    }
    if (!container) {
      return { ok: false, error: 'WebContainer is not ready.' };
    }

    const boundProject = requestedProject;
    const boundEpoch = epoch !== undefined ? epoch : webcontainerService.getSessionEpoch();
    const cleanCwd = (cwd || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const title = cleanCwd ? `Service: ${cleanCwd}` : 'Dev Server';
    const session = await terminalSessionManager.createSession(container, {
      title,
      projectId: boundProject,
      epoch: boundEpoch,
    });

    if (webcontainerService.getActiveProjectId() !== boundProject || webcontainerService.getSessionEpoch() !== boundEpoch) {
      terminalSessionManager.closeSession(session.id);
      return { ok: false, error: 'Project switched while creating server terminal.' };
    }

    const entry: ManagedDevServerTarget = {
      targetId,
      projectId: boundProject,
      sessionEpoch: boundEpoch,
      cwd: cleanCwd,
      command,
      sessionId: session.id,
      status: 'starting',
      port: null,
      url: null,
      error: null,
      startedAt: Date.now(),
      isPrimary,
      preferredPort,
      logs: [],
    };
    this.targets.set(targetId, entry);
    this.clearTargetListener(targetId);

    const unsub = terminalSessionManager.subscribeSession(
      session.id,
      (chunk) => {
        const cur = this.targets.get(targetId);
        if (!cur || !chunk || cur.projectId !== boundProject || cur.sessionEpoch !== boundEpoch) return;
        // eslint-disable-next-line no-control-regex
        const clean = chunk.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
        cur.logs = [...cur.logs.slice(-60), clean];
        const portMatch = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/i.exec(clean);
        if (portMatch && cur.preferredPort === null) {
          const detected = Number(portMatch[1]);
          if (detected >= 1 && detected <= 65535) cur.preferredPort = detected;
        }
        if (cur.status === 'starting' && /EADDRINUSE|address already in use/i.test(clean)) {
          cur.status = 'error';
          cur.error = `Port conflict detected while starting "${targetId}". Choose a different port and retry.`;
          this.clearTargetListener(targetId);
          this.updateState({ error: this.state.error ?? cur.error });
        }
      },
      false,
    );
    this.targetUnsub.set(targetId, unsub);

    // The first started target may be a secondary in a multi-package project.
    // Track its startup so its server-ready event can be correlated to the
    // target rather than discarded while the aggregate state is still idle.
    if (!this.state.serverUrl && this.state.status !== 'starting') {
      this.devSessionId = session.id;
      this.updateState({
        status: 'starting',
        command,
        startedAt: entry.startedAt,
        error: null,
        projectId: boundProject,
        sessionEpoch: boundEpoch,
      });
    } else {
      this.updateState({});
    }

    webcontainerService.setDevServerStarting(true, boundEpoch, boundProject ?? undefined);
    const fullCommand = cleanCwd ? `cd "${cleanCwd}" && ${command.trim()}\r` : `${command.trim()}\r`;
    const dispatched = terminalSessionManager.writeToSession(session.id, fullCommand);
    if (!dispatched) {
      entry.status = 'error';
      entry.error = `Failed to dispatch startup command for target "${targetId}".`;
      this.clearTargetListener(targetId);
      this.updateState({});
      return { ok: false, error: entry.error };
    }
    return { ok: true };
  }

  /**
   * Stops a single target server process without terminating unrelated sibling
   * servers or closing unrelated terminals inside the shared WebContainer.
   */
  public async stopTarget(targetId: string, timeoutMs = 3000): Promise<boolean> {
    const existing = this.targets.get(targetId);
    if (!existing) return true;
    if (existing.status === 'stopped' || existing.status === 'idle') return true;
    const inflight = this.targetStopPromises.get(targetId);
    if (inflight) return inflight;

    const p = (async () => {
      this.clearTargetListener(targetId);
      existing.status = 'stopping';
      this.updateState({});

      const targetPort = existing.port;
      if (existing.sessionId) {
        terminalSessionManager.writeToSession(existing.sessionId, '\x03\r');
      }

      if (targetPort !== null) {
        webcontainerService.releaseServerPort(targetPort, existing.projectId, existing.sessionEpoch);
        let closed = false;
        let remove = () => {};
        const waitClose = new Promise<void>((resolve) => {
          const handler = (pClosed: number) => {
            if (pClosed === targetPort) {
              closed = true;
              this.portCloseListeners.delete(handler);
              resolve();
            }
          };
          this.portCloseListeners.add(handler);
          remove = () => this.portCloseListeners.delete(handler);
        });
        await Promise.race([waitClose, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
        remove();
        void closed;
      }

      existing.status = 'stopped';
      existing.port = null;
      existing.url = null;
      existing.error = null;
      const markedPorts = this.state.ports.map((portInfo) =>
        targetPort !== null && portInfo.port === targetPort
          ? { ...portInfo, active: false }
          : portInfo,
      );
      const remainingActive = markedPorts.filter((portInfo) => portInfo.active);
      if (remainingActive.length === 0) {
        this.updateState({
          status: 'stopped',
          serverUrl: null,
          serverPort: null,
          selectedPort: null,
          ports: markedPorts,
          error: null,
        });
      } else {
        const currentSelected = this.state.selectedPort;
        const stillActive =
          currentSelected !== null && remainingActive.some((portInfo) => portInfo.port === currentSelected);
        const nextActive = stillActive
          ? remainingActive.find((portInfo) => portInfo.port === currentSelected)!
          : remainingActive[remainingActive.length - 1];
        this.updateState({
          status: 'running',
          serverPort: nextActive.port,
          serverUrl: nextActive.url,
          selectedPort: nextActive.port,
          ports: markedPorts,
          error: null,
        });
      }
      this.syncAggregateStateFromTargets();
      return true;
    })().finally(() => {
      this.targetStopPromises.delete(targetId);
    });
    this.targetStopPromises.set(targetId, p);
    return p;
  }

  public async restartTarget(targetId: string, command?: string): Promise<{ ok: boolean; error?: string }> {
    const existing = this.targets.get(targetId);
    if (!existing) return { ok: false, error: `Target "${targetId}" not found.` };
    await this.stopTarget(targetId);
    await new Promise((r) => setTimeout(r, 200));
    return this.startTarget({
      targetId,
      command: command ?? existing.command,
      cwd: existing.cwd,
      projectId: existing.projectId,
      epoch: webcontainerService.getSessionEpoch(),
      isPrimary: existing.isPrimary,
      preferredPort: existing.preferredPort,
    });
  }

  /**
   * Starts the development server explicitly.
   * Prevents duplicate launches if a server is already starting or running.
   */
  public async start(
    command = 'npm run dev',
    customSessionId?: string,
    targetProjectId?: string | null,
    targetEpoch?: number,
  ): Promise<boolean> {
    const requestedProject =
      targetProjectId !== undefined
        ? targetProjectId
        : webcontainerService.getActiveProjectId();

    const trustCheck = runtimeTrustRegistry.canExecute(requestedProject);
    if (!trustCheck.allowed) {
      console.warn('[DevServerManager] Blocked dev server start on untrusted project:', requestedProject);
      return false;
    }

    if (this.state.status === 'running') {
      if (this.state.projectId && requestedProject && this.state.projectId !== requestedProject) {
        await this.stop();
      } else {
        console.warn('[DevServerManager] Dev server is already active. Ignoring duplicate start.');
        return false;
      }
    }

    if (this.state.status === 'starting') {
      if (this.state.projectId && requestedProject && this.state.projectId !== requestedProject) {
        await this.stop();
      } else {
        console.warn('[DevServerManager] Dev server is already starting for active project. Ignoring duplicate start.');
        return false;
      }
    }

    this.clearStartupTimers();

    if (this.state.status === 'stopping') {
      console.warn('[DevServerManager] Dev server is currently stopping. Waiting before start.');
      await this.stop();
    }

    const container = await webcontainerService.boot();
    if (webcontainerService.getActiveProjectId() !== requestedProject) return false;
    if (!container) {
      this.updateState({
        status: 'error',
        error: 'WebContainer is not ready. Please wait for runtime boot.',
      });
      return false;
    }

    const boundProject = targetProjectId !== undefined ? targetProjectId : webcontainerService.getActiveProjectId();
    const boundEpoch = targetEpoch !== undefined ? targetEpoch : webcontainerService.getSessionEpoch();

    let sessionId = customSessionId;
    let createdSessionId: string | null = null;
    if (sessionId) {
      const customSess = terminalSessionManager.getSession(sessionId);
      if (customSess && customSess.projectId && boundProject && customSess.projectId !== boundProject) {
        sessionId = undefined;
      }
    }
    if (!sessionId) {
      // A server owns its shell: never send a command into an arbitrary foreground task.
      let session = this.devSessionId ? terminalSessionManager.getSession(this.devSessionId) : undefined;
      if (session && session.projectId && boundProject && session.projectId !== boundProject) {
        session = undefined;
      }
      if (!session) {
        session = await terminalSessionManager.createSession(container, {
          title: 'Dev Server',
          projectId: boundProject,
          epoch: boundEpoch,
        });
        createdSessionId = session.id;
      }
      sessionId = session.id;
    }

    if (webcontainerService.getActiveProjectId() !== boundProject ||
        webcontainerService.getSessionEpoch() !== boundEpoch) {
      if (createdSessionId) terminalSessionManager.closeSession(createdSessionId);
      return false;
    }

    this.devSessionId = sessionId;

    this.updateState({
      status: 'starting',
      command,
      startedAt: Date.now(),
      error: null,
      projectId: boundProject,
      sessionEpoch: boundEpoch,
    });

    webcontainerService.setDevServerStarting(true, boundEpoch, boundProject ?? undefined);

    this.startupDeadlineAt = Date.now() + STARTUP_MAX_TIMEOUT_MS;
    this.scheduleIdleStartupTimeout(boundProject, boundEpoch);
    this.startupMaxTimeoutTimer = setTimeout(() => {
      if (
        this.state.status === 'starting' &&
        this.state.projectId === boundProject &&
        this.state.sessionEpoch === boundEpoch
      ) {
        this.clearStartupTimers();
        if (this.devSessionId) {
          terminalSessionManager.writeToSession(this.devSessionId, '\x03\r');
        }
        console.warn(`[DevServerManager] Startup exceeded ${Math.round(STARTUP_MAX_TIMEOUT_MS / 1000)}s maximum startup budget.`);
        const maxTimeoutMsg = `Dev server startup exceeded ${Math.round(STARTUP_MAX_TIMEOUT_MS / 1000)}s limit. Check terminal logs or restart the server.`;
        this.updateState({
          status: 'error',
          serverUrl: null,
          serverPort: null,
          selectedPort: null,
          error: maxTimeoutMsg,
        });
        webcontainerService.reportDevServerFailure(maxTimeoutMsg, {
          projectId: boundProject,
          epoch: boundEpoch,
        });
      }
    }, STARTUP_MAX_TIMEOUT_MS);

    let outputTail = '';
    let sawCommandEcho = false;
    const commandSentAt = Date.now();
    const cmdLead = command.trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase();
    this.startupOutputUnsub = terminalSessionManager.subscribeSession(
      sessionId,
      (chunk) => {
        if (
          !chunk ||
          this.state.status !== 'starting' ||
          this.state.projectId !== boundProject ||
          this.state.sessionEpoch !== boundEpoch
        ) {
          return;
        }
        this.scheduleIdleStartupTimeout(boundProject, boundEpoch);
        // Strip ANSI escape sequences and inspect a rolling tail for unambiguous fatal exits.
        // eslint-disable-next-line no-control-regex
        const clean = chunk.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
        outputTail = (outputTail + clean).slice(-1600);
        if (!sawCommandEcho && cmdLead && outputTail.toLowerCase().includes(cmdLead)) {
          sawCommandEcho = true;
        }
        const exitCodeMatch =
          /npm\s+(?:ERR!|error)\s+code\s+([1-9]\d*)/i.exec(outputTail) ||
          /Command failed with exit code\s+([1-9]\d*)/i.exec(outputTail) ||
          /\bexit(?:ed)?\s+(?:with\s+)?code\s+([1-9]\d*)/i.exec(outputTail);
        const missingScript = /npm\s+(?:ERR!|error)\s+Missing script:/i.test(outputTail);
        const cmdNotFound = /\bjsh:\s+[^\r\n]*command not found/i.test(outputTail);
        const elifecycle = /\bELIFECYCLE\b/.test(outputTail);
        // WebContainer jsh often omits npm ERR!/ELIFECYCLE when a script exits non-zero
        // and simply returns to the shell prompt (`~/... 3s\n❯`).
        const returnedToPromptAfterCommand =
          sawCommandEcho &&
          Date.now() - commandSentAt > 2500 &&
          !/\b(?:VITE\s+v\d|ready\s+in\s+\d|Local:\s+https?:|compiling\b|waiting for file changes|starting development server)/i.test(outputTail) &&
          /\r?\n~\/[^\r\n]*\r?\n\s*❯\s*$/.test(outputTail);
        if (exitCodeMatch || missingScript || cmdNotFound || elifecycle || returnedToPromptAfterCommand) {
          const parsedCode = exitCodeMatch ? Number(exitCodeMatch[1]) : 1;
          const msg = missingScript
            ? 'Dev server failed: missing npm script in package.json.'
            : cmdNotFound
              ? 'Dev server failed: startup command not found.'
              : returnedToPromptAfterCommand && !exitCodeMatch
                ? 'Dev server exited before listening on a port. Check terminal logs and retry.'
                : `Dev server exited with code ${parsedCode}. Check terminal logs and retry.`;
          this.handleProcessExit(parsedCode, msg, boundProject, boundEpoch);
        }
      },
      false,
    );

    // Send command to the session with carriage return for reliable jsh PTY execution
    const cmdPayload = command.endsWith('\r') ? command : `${command.trim()}\r`;
    const dispatched = terminalSessionManager.writeToSession(sessionId, cmdPayload);
    if (!dispatched) {
      this.updateState({
        status: 'error',
        error: `Failed to write start command to terminal session ${sessionId}`,
      });
      webcontainerService.setDevServerStarting(false);
      return false;
    }

    return true;
  }

  /**
   * Stops the active development server process with verified lifecycle confirmation.
   * Transitions to 'stopping', awaits port closure or prompt confirmation, and
   * transitions to 'stopped' only when shutdown is verified.
   */
  public async stop(timeoutMs = 3000): Promise<boolean> {
    if (this.state.status === 'stopped' || this.state.status === 'idle') {
      if (webcontainerService.getState().serverUrl) {
        webcontainerService.stopDevServer();
      }
      return true;
    }

    if (this.pendingStopPromise) {
      return this.pendingStopPromise;
    }

    this.pendingStopPromise = (async () => {
      this.clearStartupTimers();
      this.updateState({ status: 'stopping' });

      const targetSessionId = this.devSessionId;
      const targetPort = this.state.serverPort;

      // Send Ctrl+C to terminate the process
      if (targetSessionId) {
        terminalSessionManager.writeToSession(targetSessionId, '\x03\r');
      }
      webcontainerService.stopDevServer();

      // If no port was active, stopping is immediate
      if (!targetPort) {
        const markedPorts = this.state.ports.map((p) => ({ ...p, active: false }));
        this.updateState({
          status: 'stopped',
          serverUrl: null,
          serverPort: null,
          selectedPort: null,
          ports: markedPorts,
          error: null,
        });
        return true;
      }

      // Await actual port closure confirmation within bounded timeout
      let portClosed = false;
      let removePortListener = () => {};
      const portPromise = new Promise<void>((resolve) => {
        const handler = (closedPort: number) => {
          if (closedPort === targetPort) {
            portClosed = true;
            this.portCloseListeners.delete(handler);
            resolve();
          }
        };
        this.portCloseListeners.add(handler);
        removePortListener = () => this.portCloseListeners.delete(handler);
      });

      const timeoutPromise = new Promise<void>((resolve) => {
        setTimeout(resolve, timeoutMs);
      });

      await Promise.race([portPromise, timeoutPromise]);
      removePortListener();

      if (portClosed || this.state.serverPort === null) {
        const markedPorts = this.state.ports.map((p) => ({ ...p, active: false }));
        this.updateState({
          status: 'stopped',
          serverUrl: null,
          serverPort: null,
          selectedPort: null,
          ports: markedPorts,
          error: null,
        });
        return true;
      }

      // Port did not close within timeout; record warning and do not falsely mark stopped
      console.warn(`[DevServerManager] Port ${targetPort} did not confirm closure within ${timeoutMs}ms.`);
      this.updateState({
        status: 'error',
        error: `Dev server on port ${targetPort} did not terminate within timeout. Port may still be in use.`,
      });
      return false;
    })().finally(() => {
      this.pendingStopPromise = null;
    });

    return this.pendingStopPromise;
  }

  /**
   * Restarts the development server safely by awaiting confirmed stop first.
   */
  public async restart(command?: string, targetProjectId?: string | null): Promise<boolean> {
    const projectId =
      targetProjectId !== undefined
        ? targetProjectId
        : (webcontainerService.getActiveProjectId() ?? this.state.projectId);
    const prevCommand = this.state.command;
    const stopped = await this.stop();
    if (!stopped) {
      console.warn('[DevServerManager] Server did not stop cleanly; refusing a second listener on the same port.');
      return false;
    }
    await new Promise((r) => setTimeout(r, 200));
    const nextCommand = command || prevCommand || 'npm run dev';
    return this.start(
      nextCommand,
      undefined,
      projectId,
      webcontainerService.getSessionEpoch(),
    );
  }

  /**
   * Called when WebContainer notifies of server-ready event.
   */
  public handleServerReady(
    port: number,
    url: string,
    eventProjectId?: string | null,
    eventEpoch?: number,
  ): void {
    if (this.state.status !== 'starting' && this.state.status !== 'running') return;
    // Stale event guards:
    const activeProject = this.state.projectId ?? webcontainerService.getActiveProjectId();
    if (
      eventProjectId !== undefined &&
      eventProjectId !== null &&
      activeProject !== null &&
      eventProjectId !== activeProject
    ) {
      console.warn(
        `[DevServerManager] Discarded stale server-ready from project "${eventProjectId}" (active is "${activeProject}")`,
      );
      return;
    }

    const activeEpoch = this.state.sessionEpoch !== 0 ? this.state.sessionEpoch : webcontainerService.getSessionEpoch();
    if (
      eventEpoch !== undefined &&
      activeEpoch !== 0 &&
      eventEpoch !== activeEpoch
    ) {
      console.warn(
        `[DevServerManager] Discarded server-ready from stale epoch ${eventEpoch} (current is ${activeEpoch})`,
      );
      return;
    }

    const boundProject = eventProjectId ?? this.state.projectId;
    const boundEpoch = eventEpoch ?? this.state.sessionEpoch;

    // Filter out ports belonging to older projects or epochs
    const currentPorts = this.state.ports.filter((p) => {
      if (boundProject && p.projectId && p.projectId !== boundProject) return false;
      if (boundEpoch && p.sessionEpoch && p.sessionEpoch !== boundEpoch) return false;
      return true;
    });

    // Correlate incoming port to its owning managed target when multi-target servers share WebContainer.
    let matchedTarget: ManagedDevServerTarget | undefined;
    for (const t of this.targets.values()) {
      if (t.projectId !== boundProject) continue;
      if (t.port === port || t.preferredPort === port) {
        matchedTarget = t;
        break;
      }
    }
    if (!matchedTarget) {
      const starting = Array.from(this.targets.values()).filter(
        (t) => t.projectId === boundProject && t.status === 'starting' && t.port === null,
      );
      if (starting.length === 1) {
        matchedTarget = starting[0];
      }
    }
    if (matchedTarget) {
      matchedTarget.status = 'running';
      matchedTarget.port = port;
      matchedTarget.url = url;
      matchedTarget.error = null;
      this.clearTargetListener(matchedTarget.targetId);
    }

    const newPortEntry: DiscoveredPort = {
      port,
      url,
      projectId: boundProject,
      sessionEpoch: boundEpoch,
      targetId: matchedTarget?.targetId ?? null,
      discoveredAt: Date.now(),
      active: true,
    };

    const existingIndex = currentPorts.findIndex((p) => p.port === port);
    if (existingIndex >= 0) {
      currentPorts[existingIndex] = newPortEntry;
    } else {
      currentPorts.push(newPortEntry);
    }

    // Determine selected port: keep current selected if still active (so sibling targets never hijack Preview).
    // Also honor an already-bound primary target port when webcontainerService tracks it before devServerManager.
    const wcState = webcontainerService.getState();
    const currentSelected = this.state.selectedPort ?? wcState.serverPort;
    const isCurrentStillActive =
      currentSelected !== null &&
      (currentPorts.some((p) => p.port === currentSelected && p.active) ||
        (currentSelected !== port && wcState.activeServers.some((s) => s.port === currentSelected)));
    const selectedPort = isCurrentStillActive ? currentSelected : port;
    const activeEntry =
      currentPorts.find((p) => p.port === selectedPort) ||
      (isCurrentStillActive && wcState.serverUrl
        ? {
            port: selectedPort,
            url: wcState.serverUrl,
            projectId: boundProject,
            sessionEpoch: boundEpoch,
            discoveredAt: Date.now(),
            active: true,
          }
        : newPortEntry);

    this.clearStartupTimers();

    this.updateState({
      status: 'running',
      serverPort: activeEntry.port,
      serverUrl: activeEntry.url,
      selectedPort: activeEntry.port,
      ports: currentPorts,
      error: null,
      projectId: boundProject,
      sessionEpoch: boundEpoch,
    });
    webcontainerService.setDevServerStarting(false);
  }

  /**
   * Handles unexpected child dev-server exit during startup or while running.
   * Ignores stale events from prior projects/epochs and intentional cancellations.
   */
  public handleProcessExit(
    exitCode: number | null,
    message?: string,
    eventProjectId?: string | null,
    eventEpoch?: number,
  ): boolean {
    if (
      eventProjectId !== undefined &&
      eventProjectId !== null &&
      this.state.projectId !== null &&
      eventProjectId !== this.state.projectId
    ) {
      return false;
    }
    if (
      eventEpoch !== undefined &&
      this.state.sessionEpoch !== undefined &&
      eventEpoch !== this.state.sessionEpoch
    ) {
      return false;
    }
    // Intentional stop/cancellation must not be misclassified as a crash.
    if (this.state.status === 'stopping' || this.state.status === 'stopped' || this.state.status === 'idle') {
      return false;
    }
    this.clearStartupTimers();
    const resolvedMsg =
      message ||
      (typeof exitCode === 'number'
        ? `Dev server exited with code ${exitCode}. Check terminal logs and retry.`
        : 'Dev server process exited unexpectedly. Check terminal logs and retry.');
    const markedPorts = this.state.ports.map((p) => ({ ...p, active: false }));
    this.updateState({
      status: 'error',
      serverUrl: null,
      serverPort: null,
      selectedPort: null,
      ports: markedPorts,
      error: resolvedMsg,
    });
    webcontainerService.reportDevServerFailure(resolvedMsg, {
      exitCode,
      projectId: eventProjectId ?? this.state.projectId,
      epoch: eventEpoch ?? this.state.sessionEpoch,
    });
    return true;
  }

  /**
   * Called when a port closes.
   */
  public handlePortClose(
    port: number,
    eventProjectId?: string | null,
    eventEpoch?: number,
  ): void {
    // Guard against late port close clearing a different project's preview
    if (
      eventProjectId !== undefined &&
      eventProjectId !== null &&
      this.state.projectId !== null &&
      eventProjectId !== this.state.projectId
    ) {
      console.log(
        `[DevServerManager] Discarded late port-close on port ${port} from project "${eventProjectId}" (active is "${this.state.projectId}")`,
      );
      return;
    }

    if (
      eventEpoch !== undefined &&
      this.state.sessionEpoch !== undefined &&
      this.state.sessionEpoch !== 0 &&
      eventEpoch !== this.state.sessionEpoch
    ) {
      console.log(
        `[DevServerManager] Discarded late port-close on port ${port} from epoch ${eventEpoch} (current is ${this.state.sessionEpoch})`,
      );
      return;
    }

    this.portCloseListeners.forEach((l) => {
      try {
        l(port);
      } catch {
        // Ignored
      }
    });

    // Update owning target status when its port closes
    for (const t of this.targets.values()) {
      if (t.port === port && (!eventProjectId || !t.projectId || t.projectId === eventProjectId)) {
        t.status = 'stopped';
        t.port = null;
        t.url = null;
        this.clearTargetListener(t.targetId);
      }
    }

    // Mark the closing port as inactive in ports array
    const updatedPorts = this.state.ports.map((p) =>
      p.port === port ? { ...p, active: false } : p,
    );
    const remainingActive = updatedPorts.filter((p) => p.active);

    if (remainingActive.length === 0) {
      this.updateState({
        status: 'stopped',
        serverUrl: null,
        serverPort: null,
        selectedPort: null,
        ports: updatedPorts,
      });
    } else {
      // If the closed port was active/selected, failover to another active port
      if (this.state.serverPort === port || this.state.selectedPort === port) {
        const nextActive = remainingActive[remainingActive.length - 1];
        this.updateState({
          serverPort: nextActive.port,
          serverUrl: nextActive.url,
          selectedPort: nextActive.port,
          ports: updatedPorts,
        });
      } else {
        this.updateState({
          ports: updatedPorts,
        });
      }
    }
  }

  public cleanupStalePorts(currentProjectId?: string | null, currentEpoch?: number): void {
    const filtered = this.state.ports.filter((p) => {
      if (currentProjectId && p.projectId && p.projectId !== currentProjectId) return false;
      if (currentEpoch && p.sessionEpoch && p.sessionEpoch !== currentEpoch) return false;
      return true;
    });
    if (filtered.length !== this.state.ports.length) {
      this.updateState({ ports: filtered });
    }
  }

  public reset(): void {
    this.clearStartupTimers();
    for (const tid of Array.from(this.targetUnsub.keys())) {
      this.clearTargetListener(tid);
    }
    this.targets.clear();
    this.targetStopPromises.clear();
    this.state = {
      status: 'idle',
      serverUrl: null,
      serverPort: null,
      command: null,
      logs: [],
      error: null,
      startedAt: null,
      projectId: null,
      sessionEpoch: 0,
      ports: [],
      selectedPort: null,
    };
    this.devSessionId = null;
    this.listeners.forEach((l) => {
      try {
        l();
      } catch {
        // Ignored
      }
    });
  }

  public recordLog(log: string): void {
    const updated = [...this.state.logs, log];
    if (updated.length > 500) updated.shift();
    if (this.state.status === 'starting' && this.startupDeadlineAt > 0) {
      this.scheduleIdleStartupTimeout(this.state.projectId, this.state.sessionEpoch ?? 0);
    }
    this.updateState({ logs: updated });
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public updateState(patch: Partial<DevServerState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => {
      try {
        l();
      } catch {
        // Ignored
      }
    });
  }
}

export const devServerManager = new DevServerManager();

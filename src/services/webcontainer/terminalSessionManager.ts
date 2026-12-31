import { WebContainer, WebContainerProcess } from '@webcontainer/api';

export type TerminalSessionStatus = 'running' | 'exited' | 'terminated';

export interface TerminalSessionSummary {
  id: string;
  title: string;
  createdAt: number;
  isPromptReady: boolean;
  projectId?: string | null;
  epoch?: number;
  status: TerminalSessionStatus;
  exitCode: number | null;
  taskExitCode?: number | null;
  cwd?: string;
  outputEpoch?: number;
  targetId?: string;
  runtimeId?: string;
  profileId?: string;
  executionType?: 'pty-shell' | 'task-output';
}

export interface TerminalSession {
  id: string;
  title: string;
  process: WebContainerProcess;
  writer: WritableStreamDefaultWriter<string>;
  dataListeners: Set<(chunk: string) => void>;
  outputBuffer: string[];
  cols: number;
  rows: number;
  createdAt: number;
  isPromptReady: boolean;
  projectId?: string | null;
  epoch?: number;
  status: TerminalSessionStatus;
  exitCode: number | null;
  taskExitCode: number | null;
  taskAbortController: AbortController | null;
  cwd: string;
  outputEpoch: number;
  isDisposed: boolean;
  targetId: string;
  runtimeId: string;
  profileId: string;
  executionType: 'pty-shell' | 'task-output';
}

const MAX_OUTPUT_BUFFER_CHUNKS = 2000;
export const MAX_PROJECT_HISTORY_CHUNKS = 500;
export const MAX_PROJECT_HISTORY_BYTES = 128 * 1024;

export interface ProjectTerminalHistoryEntry {
  sessionId: string;
  chunk: string;
  timestamp: number;
  isHistorical: boolean;
  processState: 'live' | 'stopped' | 'restarted';
}

export class TerminalSessionManager {
  private sessions = new Map<string, TerminalSession>();
  private activeSessionId: string | null = null;
  private splitSessionId: string | null = null;
  private listeners = new Set<() => void>();
  private inputListeners = new Set<
    (
      projectId: string | null | undefined,
      sessionId: string,
      data: string,
      meta?: { cwd?: string; targetId?: string },
    ) => void
  >();
  private outputListeners = new Set<
    (
      projectId: string | null | undefined,
      sessionId: string,
      chunk: string,
      meta?: { cwd?: string; targetId?: string },
    ) => void
  >();
  private closeListeners = new Set<
    (projectId: string | null | undefined, sessionId: string) => void
  >();
  private nextSessionNumber = 1;

  public subscribeInput(
    listener: (
      projectId: string | null | undefined,
      sessionId: string,
      data: string,
      meta?: { cwd?: string; targetId?: string },
    ) => void,
  ): () => void {
    this.inputListeners.add(listener);
    return () => {
      this.inputListeners.delete(listener);
    };
  }

  public subscribeOutput(
    listener: (
      projectId: string | null | undefined,
      sessionId: string,
      chunk: string,
      meta?: { cwd?: string; targetId?: string },
    ) => void,
  ): () => void {
    this.outputListeners.add(listener);
    return () => {
      this.outputListeners.delete(listener);
    };
  }

  public subscribeClose(
    listener: (projectId: string | null | undefined, sessionId: string) => void,
  ): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }
  private cachedSummaries: TerminalSessionSummary[] = [];
  private pendingDefaultSessions = new Map<string, Promise<TerminalSession>>();
  private historyByProject = new Map<string, ProjectTerminalHistoryEntry[]>();
  private historyBytesByProject = new Map<string, number>();

  /**
   * Appends a bounded terminal output entry strictly to `projectId`.
   * Kept in memory only (never persisted to workspace layout metadata).
   */
  public recordProjectHistory(
    projectId: string | null | undefined,
    sessionId: string,
    chunk: string,
    processState: ProjectTerminalHistoryEntry['processState'] = 'live',
  ): void {
    if (!projectId || !chunk) return;
    let list = this.historyByProject.get(projectId);
    let totalBytes = this.historyBytesByProject.get(projectId) ?? 0;
    if (!list) {
      list = [];
      this.historyByProject.set(projectId, list);
    }

    list.push({
      sessionId,
      chunk,
      timestamp: Date.now(),
      isHistorical: processState !== 'live',
      processState,
    });
    totalBytes += chunk.length;

    while (
      list.length > MAX_PROJECT_HISTORY_CHUNKS ||
      (totalBytes > MAX_PROJECT_HISTORY_BYTES && list.length > 1)
    ) {
      const removed = list.shift();
      if (removed) totalBytes = Math.max(0, totalBytes - removed.chunk.length);
    }
    this.historyBytesByProject.set(projectId, totalBytes);
  }

  /**
   * Returns bounded terminal history strictly owned by `projectId`.
   * Never leaks output from another project.
   */
  public getProjectHistory(projectId: string): ProjectTerminalHistoryEntry[] {
    const list = this.historyByProject.get(projectId);
    return list ? [...list] : [];
  }

  /**
   * Returns approximate retained terminal history byte size for `projectId`.
   */
  public getProjectHistoryBytes(projectId: string): number {
    return this.historyBytesByProject.get(projectId) ?? 0;
  }

  /**
   * Marks retained history for `projectId` as historical/stopped when its live
   * process stops or detaches so UI never misrepresents stopped output as live.
   */
  public markProjectHistoryStopped(projectId: string): void {
    const list = this.historyByProject.get(projectId);
    if (!list) return;
    for (const entry of list) {
      entry.isHistorical = true;
      if (entry.processState === 'live') {
        entry.processState = 'stopped';
      }
    }
  }

  /**
   * Safely clears retained terminal history for `projectId` ONLY.
   */
  public clearProjectHistory(projectId: string): number {
    const list = this.historyByProject.get(projectId);
    if (!list) return 0;
    const count = list.length;
    this.historyByProject.delete(projectId);
    this.historyBytesByProject.delete(projectId);
    this.notify();
    return count;
  }

  public getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  public setActiveSessionId(id: string | null): void {
    if (this.activeSessionId !== id) {
      this.activeSessionId = id;
      this.notify();
    }
  }

  public getSplitSessionId(): string | null {
    return this.splitSessionId;
  }

  public setSplitSessionId(id: string | null): void {
    if (this.splitSessionId !== id) {
      this.splitSessionId = id;
      this.notify();
    }
  }

  public listSessions(projectId?: string): TerminalSessionSummary[] {
    if (projectId) {
      return this.cachedSummaries.filter(
        (s) => s.projectId === projectId,
      );
    }
    return this.cachedSummaries;
  }

  public getSession(id: string): TerminalSession | undefined {
    return this.sessions.get(id);
  }

  public getSessionsForProject(projectId: string): TerminalSession[] {
    return Array.from(this.sessions.values()).filter(
      (s) => s.projectId === projectId && !s.isDisposed,
    );
  }

  public async getOrCreateSession(
    container: WebContainer,
    options?: {
      title?: string;
      cols?: number;
      rows?: number;
      projectId?: string | null;
      epoch?: number;
    },
  ): Promise<TerminalSession> {
    const projectKey = options?.projectId ?? '__default__';
    if (this.activeSessionId) {
      const active = this.sessions.get(this.activeSessionId);
      if (
        active &&
        !active.isDisposed &&
        (!options?.projectId || active.projectId === options.projectId)
      ) {
        return active;
      }
    }
    const matching = Array.from(this.sessions.values()).find(
      (s) =>
        !s.isDisposed &&
        (options?.projectId ? s.projectId === options.projectId : !s.projectId),
    );
    if (matching) {
      this.activeSessionId = matching.id;
      this.notify();
      return matching;
    }

    const inFlight = this.pendingDefaultSessions.get(projectKey);
    if (inFlight) {
      return inFlight;
    }

    const createPromise = this.createSession(container, options).then((session) => {
      if (this.sessions.has(session.id) && !session.isDisposed) {
        this.activeSessionId = session.id;
        this.notify();
      }
      return session;
    });
    this.pendingDefaultSessions.set(projectKey, createPromise);
    try {
      return await createPromise;
    } finally {
      if (this.pendingDefaultSessions.get(projectKey) === createPromise) {
        this.pendingDefaultSessions.delete(projectKey);
      }
    }
  }

  public pushSystemOutput(sessionId: string, chunk: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.isDisposed) return;
    session.outputBuffer.push(chunk);
    if (session.outputBuffer.length > MAX_OUTPUT_BUFFER_CHUNKS) {
      session.outputBuffer.splice(0, session.outputBuffer.length - MAX_OUTPUT_BUFFER_CHUNKS);
    }
    this.recordProjectHistory(session.projectId, sessionId, chunk, session.status === 'running' ? 'live' : 'stopped');
    session.dataListeners.forEach((l) => {
      try {
        l(chunk);
      } catch {
        // Ignore subscriber error
      }
    });
  }

  public async createSession(
    container: WebContainer,
    options: {
      title?: string;
      cols?: number;
      rows?: number;
      projectId?: string | null;
      epoch?: number;
      cwd?: string;
      targetId?: string;
      runtimeId?: string;
      profileId?: string;
      executionType?: 'pty-shell' | 'task-output';
      onData?: (data: string) => void;
    } = {},
  ): Promise<TerminalSession> {
    const id = `term-${Date.now()}-${this.nextSessionNumber++}`;
    const title = options.title || `Terminal ${this.sessions.size + 1}`;
    const cols = options.cols || 80;
    const rows = options.rows || 24;
    const projectId = options.projectId ?? null;
    const epoch = options.epoch ?? 0;
    const cwd = options.cwd || '/';
    const targetId = options.targetId || 'wc:root';
    const runtimeId = options.runtimeId || 'webcontainer';
    const profileId = options.profileId || 'node';
    const executionType = options.executionType || 'pty-shell';

    const process = await container.spawn('jsh', {
      terminal: { cols, rows },
      cwd,
    });

    const writer = process.input.getWriter();
    const outputBuffer: string[] = [];
    const dataListeners = new Set<(chunk: string) => void>();

    if (options.onData) {
      dataListeners.add(options.onData);
    }

    const session: TerminalSession = {
      id,
      title,
      process,
      writer,
      dataListeners,
      outputBuffer,
      cols,
      rows,
      createdAt: Date.now(),
      isPromptReady: false,
      projectId,
      epoch,
      status: 'running',
      exitCode: null,
      taskExitCode: null,
      taskAbortController: null,
      cwd,
      outputEpoch: 0,
      isDisposed: false,
      targetId,
      runtimeId,
      profileId,
      executionType,
    };

    this.wireProcessStreams(session, process);

    this.sessions.set(id, session);
    if (!this.activeSessionId) {
      this.activeSessionId = id;
    }

    this.notify();
    return session;
  }

  /**
   * Wires a process's output and exit handlers to the terminal session.
   */
  private wireProcessStreams(session: TerminalSession, process: WebContainerProcess): void {
    // Pipe process output to buffer and active listeners
    void process.output
      .pipeTo(
        new WritableStream({
          write: (chunk: string) => {
            if (session.isDisposed || session.process !== process) return;
            session.outputBuffer.push(chunk);
            if (session.outputBuffer.length > MAX_OUTPUT_BUFFER_CHUNKS) {
              session.outputBuffer.splice(
                0,
                session.outputBuffer.length - MAX_OUTPUT_BUFFER_CHUNKS,
              );
            }
            this.recordProjectHistory(session.projectId, session.id, chunk, 'live');

            if (chunk.includes('❯') || /[$#❯]\s*$/.test(chunk)) {
              session.isPromptReady = true;
            }

            session.dataListeners.forEach((listener) => {
              try {
                listener(chunk);
              } catch {
                // Ignore listener error
              }
            });

            if (this.outputListeners.size > 0) {
              const meta = { cwd: session.cwd, targetId: session.targetId };
              this.outputListeners.forEach((listener) => {
                try {
                  listener(session.projectId, session.id, chunk, meta);
                } catch {
                  // Non-blocking observational listener
                }
              });
            }
          },
        }),
      )
      .catch(() => {});

    // Handle process exit
    void process.exit
      .then((exitCode) => {
        if (session.isDisposed || session.process !== process) return;
        session.status = 'exited';
        session.exitCode = exitCode;
        this.notifySessionEnded(session);
        this.notify();

        const exitNotice = `\r\n\x1b[90m[Process completed with exit code ${exitCode}]\x1b[0m\r\n`;
        session.outputBuffer.push(exitNotice);
        session.dataListeners.forEach((l) => {
          try {
            l(exitNotice);
          } catch {
            // Ignored
          }
        });
      })
      .catch(() => {
        if (session.isDisposed || session.process !== process) return;
        session.status = 'exited';
        session.exitCode = 1;
        this.notifySessionEnded(session);
        this.notify();
      });
  }

  /**
   * Restarts an existing terminal session by cleanly spawning a new shell process.
   */
  public async restartSession(
    id: string,
    container: WebContainer,
    options?: { cols?: number; rows?: number },
  ): Promise<TerminalSession | null> {
    const session = this.sessions.get(id);
    if (!session) return null;
    this.notifySessionEnded(session);

    // Terminate existing process if still running
    try {
      session.writer.releaseLock();
      session.process.kill();
    } catch {
      // Ignored
    }

    const cols = options?.cols || session.cols || 80;
    const rows = options?.rows || session.rows || 24;

    const cwd = session.cwd || '/';

    const newProcess = await container.spawn('jsh', {
      terminal: { cols, rows },
      cwd,
    });

    session.process = newProcess;
    session.writer = newProcess.input.getWriter();
    session.cols = cols;
    session.rows = rows;
    session.status = 'running';
    session.exitCode = null;
    session.taskExitCode = null;
    session.isPromptReady = false;
    session.outputEpoch += 1;
    session.isDisposed = false;

    const restartBanner = '\r\n\x1b[36m[Session restarted]\x1b[0m\r\n';
    session.outputBuffer.push(restartBanner);
    this.recordProjectHistory(session.projectId, session.id, restartBanner, 'restarted');
    session.dataListeners.forEach((l) => {
      try {
        l(restartBanner);
      } catch {
        // Ignored
      }
    });

    this.wireProcessStreams(session, newProcess);
    this.notify();
    return session;
  }

  public writeToSession(id: string, data: string): boolean {
    const session = this.sessions.get(id);
    if (!session || session.status !== 'running' || session.isDisposed) {
      return false;
    }
    try {
      const meta = { cwd: session.cwd, targetId: session.targetId };
      for (const listener of this.inputListeners) {
        try {
          listener(session.projectId, id, data, meta);
        } catch {
          // Non-blocking observational listener
        }
      }
      void session.writer.write(data).catch(() => this.notifySessionEnded(session));
      return true;
    } catch (err) {
      console.error(`[TerminalSessionManager] Write to ${id} failed:`, err);
      return false;
    }
  }

  public attachTask(id: string, controller: AbortController): boolean {
    const session = this.sessions.get(id);
    if (!session || session.isDisposed || session.taskAbortController) return false;
    session.taskAbortController = controller;
    session.taskExitCode = null;
    this.notify();
    return true;
  }

  public finishTask(id: string, controller: AbortController, exitCode: number): void {
    const session = this.sessions.get(id);
    if (!session || session.taskAbortController !== controller || session.isDisposed) return;
    session.taskAbortController = null;
    session.taskExitCode = exitCode;
    this.notify();
  }

  public interruptSession(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session || session.isDisposed) return false;
    if (session.taskAbortController) {
      session.taskAbortController.abort();
      return true;
    }
    return this.writeToSession(id, '\x03');
  }

  public resizeSession(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id);
    if (!session || session.status !== 'running' || session.isDisposed) {
      return;
    }
    session.cols = cols;
    session.rows = rows;
    try {
      session.process.resize({ cols, rows });
    } catch {
      // Process may have already terminated
    }
  }

  public closeSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;

    session.status = 'terminated';
    session.isDisposed = true;
    session.taskAbortController?.abort();
    session.taskAbortController = null;

    try {
      session.writer.releaseLock();
      session.process.kill();
    } catch {
      // Ignored
    }

    session.dataListeners.clear();
    this.sessions.delete(id);

    for (const listener of this.closeListeners) {
      try {
        listener(session.projectId, id);
      } catch {
        // Non-blocking observational listener
      }
    }

    if (this.splitSessionId === id) {
      this.splitSessionId = null;
    }

    if (this.activeSessionId === id) {
      const remaining = Array.from(this.sessions.values()).find((s) => s.projectId === session.projectId);
      this.activeSessionId = remaining?.id ?? null;
    }

    this.notify();
  }

  public renameSession(id: string, newTitle: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.title = newTitle.trim() || session.title;
    this.notify();
  }

  public clearSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.outputBuffer = [];
    session.outputEpoch += 1;
    session.dataListeners.forEach((listener) => listener('\x1b[2J\x1b[H'));
    this.notify();
  }

  public subscribeSession(
    id: string,
    onData: (chunk: string) => void,
    replayBuffer = true,
  ): () => void {
    const session = this.sessions.get(id);
    if (!session) return () => {};

    session.dataListeners.add(onData);

    if (replayBuffer) {
      // Replay buffer
      for (const chunk of session.outputBuffer) {
        try {
          onData(chunk);
        } catch {
          // Ignored
        }
      }
    }

    return () => {
      session.dataListeners.delete(onData);
    };
  }

  public teardownForProject(projectId: string): void {
    this.pendingDefaultSessions.delete(projectId);
    for (const [id, session] of Array.from(this.sessions.entries())) {
      if (session.projectId === projectId) {
        session.status = 'terminated';
        session.isDisposed = true;
        session.taskAbortController?.abort();
        session.taskAbortController = null;
        try {
          session.writer.releaseLock();
          session.process.kill();
        } catch {
          // Ignored
        }
        session.dataListeners.clear();
        this.sessions.delete(id);
        for (const listener of this.closeListeners) {
          try {
            listener(session.projectId, id);
          } catch {
            // Non-blocking observational listener
          }
        }
        if (this.activeSessionId === id) this.activeSessionId = null;
        if (this.splitSessionId === id) this.splitSessionId = null;
      }
    }
    if (!this.activeSessionId) {
      const remaining = Array.from(this.sessions.keys());
      this.activeSessionId = remaining.length > 0 ? remaining[0] : null;
    }
    this.notify();
  }

  private notifySessionEnded(session: TerminalSession): void {
    for (const listener of this.closeListeners) {
      try { listener(session.projectId, session.id); } catch { /* Observational only. */ }
    }
  }

  public teardownAll(): void {
    this.pendingDefaultSessions.clear();
    for (const session of this.sessions.values()) {
      session.status = 'terminated';
      session.isDisposed = true;
      session.taskAbortController?.abort();
      session.taskAbortController = null;
      try {
        session.writer.releaseLock();
        session.process.kill();
      } catch {
        // Ignored
      }
      session.dataListeners.clear();
      this.notifySessionEnded(session);
    }
    this.sessions.clear();
    this.activeSessionId = null;
    this.splitSessionId = null;
    this.nextSessionNumber = 1;
    this.notify();
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private updateCachedSummaries(): void {
    this.cachedSummaries = Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      title: s.title,
      createdAt: s.createdAt,
      isPromptReady: s.isPromptReady,
      projectId: s.projectId,
      epoch: s.epoch,
      status: s.status,
      exitCode: s.exitCode,
      taskExitCode: s.taskExitCode,
      cwd: s.cwd,
      outputEpoch: s.outputEpoch,
      targetId: s.targetId,
      runtimeId: s.runtimeId,
      profileId: s.profileId,
      executionType: s.executionType,
    }));
  }

  private notify(): void {
    this.updateCachedSummaries();
    this.listeners.forEach((l) => {
      try {
        l();
      } catch {
        // Ignored
      }
    });
  }
}

export const terminalSessionManager = new TerminalSessionManager();

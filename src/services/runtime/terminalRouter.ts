import { RuntimeError } from './contracts';
import { redactRuntimeSecrets } from './executionPolicy';

/**
 * Terminal Router (MR-06).
 *
 * Routes interactive and non-interactive command input explicitly to a
 * selected runtime session with isolated per-session output buffers, stdin
 * forwarding, cancellation, command history, and honest execution-mode labels.
 *
 * No fake shell features and no remote execution fallback.
 */

export type TerminalExecutionMode = 'pty' | 'repl' | 'line-oriented';

export interface TerminalEntry {
  id: string;
  stream: 'stdout' | 'stderr' | 'stdin' | 'system';
  text: string;
  at: number;
}

export interface TerminalRouteDescriptor {
  sessionId: string;
  projectId: string;
  engineId: string;
  label: string;
  mode: TerminalExecutionMode;
  supportsStdin: boolean;
  supportsInterrupt: boolean;
  /** Optional interactive stdin forwarder for live PTY/REPL sessions. */
  sendInput?: (input: string) => Promise<void> | void;
  /** Optional line-oriented command handler for CLI/script runners. */
  executeLine?: (line: string, signal: AbortSignal) => Promise<{ ok: boolean; exitCode?: number; error?: string }>;
  /** Optional interrupt/cancel handler (e.g. Ctrl+C). */
  interrupt?: (reason?: string) => Promise<void> | void;
}

export interface TerminalSessionSnapshot {
  sessionId: string;
  projectId: string;
  engineId: string;
  label: string;
  mode: TerminalExecutionMode;
  supportsStdin: boolean;
  supportsInterrupt: boolean;
  isBusy: boolean;
  entryCount: number;
  history: string[];
  lastError: string | null;
}

export interface TerminalRouterEvent {
  type: 'registered' | 'unregistered' | 'selected' | 'output' | 'cleared' | 'state';
  sessionId: string | null;
  entry?: TerminalEntry;
  at: number;
}

interface InternalRouteRecord {
  descriptor: TerminalRouteDescriptor;
  entries: TerminalEntry[];
  history: string[];
  isBusy: boolean;
  lastError: string | null;
  abortController: AbortController | null;
}

const MAX_TERMINAL_ENTRIES = 500;
const MAX_HISTORY_ITEMS = 100;

export function inferTerminalModeForEngine(engineId: string): TerminalExecutionMode {
  if (engineId === 'webcontainer') return 'pty';
  if (
    engineId === 'pyodide' ||
    engineId === 'micropython-wasm' ||
    engineId === 'quickjs-wasm' ||
    engineId === 'wasmoon' ||
    engineId === 'fengari' ||
    engineId === 'webr' ||
    engineId === 'swi-prolog-wasm' ||
    engineId === 'sqlite-wasm' ||
    engineId === 'pglite' ||
    engineId === 'duckdb-wasm'
  ) {
    return 'repl';
  }
  return 'line-oriented';
}

export class TerminalRouter {
  private readonly routes = new Map<string, InternalRouteRecord>();
  private activeSessionId: string | null = null;
  private readonly listeners = new Set<(event: TerminalRouterEvent) => void>();
  private seq = 0;

  public subscribe(listener: (event: TerminalRouterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: Omit<TerminalRouterEvent, 'at'>): void {
    const full: TerminalRouterEvent = { ...event, at: Date.now() };
    for (const listener of this.listeners) {
      try {
        listener(full);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  public registerSession(descriptor: TerminalRouteDescriptor): void {
    const existing = this.routes.get(descriptor.sessionId);
    if (existing) {
      existing.descriptor = descriptor;
      this.emit({ type: 'state', sessionId: descriptor.sessionId });
      return;
    }

    this.routes.set(descriptor.sessionId, {
      descriptor,
      entries: [],
      history: [],
      isBusy: false,
      lastError: null,
      abortController: null,
    });

    if (!this.activeSessionId) {
      this.activeSessionId = descriptor.sessionId;
    }
    this.emit({ type: 'registered', sessionId: descriptor.sessionId });
  }

  public unregisterSession(sessionId: string): boolean {
    const rec = this.routes.get(sessionId);
    if (!rec) return false;
    rec.abortController?.abort();
    this.routes.delete(sessionId);
    if (this.activeSessionId === sessionId) {
      const next = this.routes.keys().next();
      this.activeSessionId = next.done ? null : next.value;
    }
    this.emit({ type: 'unregistered', sessionId });
    return true;
  }

  public selectSession(sessionId: string): TerminalSessionSnapshot {
    const rec = this.routes.get(sessionId);
    if (!rec) {
      throw new RuntimeError(`Terminal session "${sessionId}" is not registered.`, {
        code: 'SESSION_NOT_FOUND',
        operation: 'selectSession',
        recoverable: true,
      });
    }
    this.activeSessionId = sessionId;
    this.emit({ type: 'selected', sessionId });
    return this.toSnapshot(rec);
  }

  public getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  public listSessions(projectId?: string): TerminalSessionSnapshot[] {
    const all = Array.from(this.routes.values());
    const filtered = projectId ? all.filter((r) => r.descriptor.projectId === projectId) : all;
    return filtered.map((r) => this.toSnapshot(r));
  }

  public getEntries(sessionId: string): TerminalEntry[] {
    const rec = this.routes.get(sessionId);
    return rec ? rec.entries.map((e) => ({ ...e })) : [];
  }

  public getHistory(sessionId: string): string[] {
    const rec = this.routes.get(sessionId);
    return rec ? [...rec.history] : [];
  }

  public appendOutput(
    sessionId: string,
    stream: TerminalEntry['stream'],
    rawText: string,
  ): void {
    const rec = this.routes.get(sessionId);
    if (!rec) return;
    const entry: TerminalEntry = {
      id: `te-${++this.seq}`,
      stream,
      text: redactRuntimeSecrets(rawText),
      at: Date.now(),
    };
    rec.entries.push(entry);
    if (rec.entries.length > MAX_TERMINAL_ENTRIES) {
      rec.entries.splice(0, rec.entries.length - MAX_TERMINAL_ENTRIES);
    }
    this.emit({ type: 'output', sessionId, entry });
  }

  public clearOutput(sessionId: string): void {
    const rec = this.routes.get(sessionId);
    if (!rec) return;
    rec.entries = [];
    this.emit({ type: 'cleared', sessionId });
  }

  public async sendInput(sessionId: string, rawInput: string): Promise<{ ok: boolean; error?: RuntimeError }> {
    const rec = this.routes.get(sessionId);
    if (!rec) {
      return {
        ok: false,
        error: new RuntimeError(`Terminal session "${sessionId}" is not registered.`, {
          code: 'SESSION_NOT_FOUND',
          operation: 'sendInput',
          recoverable: false,
        }),
      };
    }

    const input = rawInput ?? '';
    if (!input.trim() && rec.descriptor.mode === 'line-oriented') {
      return { ok: true };
    }

    this.recordHistory(rec, input);
    this.appendOutput(sessionId, 'stdin', input);

    if (rec.descriptor.mode === 'pty' || rec.descriptor.mode === 'repl') {
      if (!rec.descriptor.supportsStdin || !rec.descriptor.sendInput) {
        const err = new RuntimeError(
          `Session "${sessionId}" (${rec.descriptor.mode}) does not expose interactive stdin.`,
          {
            code: 'CAPABILITY_UNSUPPORTED',
            runtimeId: rec.descriptor.engineId,
            operation: 'sendInput',
            recoverable: false,
          },
        );
        rec.lastError = err.message;
        this.appendOutput(sessionId, 'stderr', err.message);
        this.emit({ type: 'state', sessionId });
        return { ok: false, error: err };
      }

      try {
        await rec.descriptor.sendInput(input);
        rec.lastError = null;
        this.emit({ type: 'state', sessionId });
        return { ok: true };
      } catch (cause) {
        const err =
          cause instanceof RuntimeError
            ? cause
            : new RuntimeError(cause instanceof Error ? cause.message : String(cause), {
                code: 'EXECUTION_FAILED',
                runtimeId: rec.descriptor.engineId,
                operation: 'sendInput',
                recoverable: true,
                cause,
              });
        rec.lastError = err.message;
        this.appendOutput(sessionId, 'stderr', err.message);
        this.emit({ type: 'state', sessionId });
        return { ok: false, error: err };
      }
    }

    // Line-oriented execution mode (CLI/script runners; no fake PTY shell)
    if (!rec.descriptor.executeLine) {
      const err = new RuntimeError(
        `Session "${sessionId}" is line-oriented and does not accept arbitrary shell commands.`,
        {
          code: 'CAPABILITY_UNSUPPORTED',
          runtimeId: rec.descriptor.engineId,
          operation: 'executeLine',
          recoverable: false,
        },
      );
      rec.lastError = err.message;
      this.appendOutput(sessionId, 'stderr', err.message);
      this.emit({ type: 'state', sessionId });
      return { ok: false, error: err };
    }

    if (rec.isBusy) {
      const err = new RuntimeError(`Session "${sessionId}" is busy running another command.`, {
        code: 'EXECUTION_FAILED',
        runtimeId: rec.descriptor.engineId,
        operation: 'executeLine',
        recoverable: true,
      });
      return { ok: false, error: err };
    }

    const controller = new AbortController();
    rec.abortController = controller;
    rec.isBusy = true;
    rec.lastError = null;
    this.emit({ type: 'state', sessionId });

    try {
      const result = await rec.descriptor.executeLine(input, controller.signal);
      if (!result.ok) {
        const msg = result.error ?? `Command exited with status ${result.exitCode ?? 1}.`;
        rec.lastError = msg;
        this.appendOutput(sessionId, 'stderr', msg);
        return {
          ok: false,
          error: new RuntimeError(msg, {
            code: controller.signal.aborted ? 'EXECUTION_CANCELLED' : 'EXECUTION_FAILED',
            runtimeId: rec.descriptor.engineId,
            operation: 'executeLine',
            recoverable: true,
          }),
        };
      }
      return { ok: true };
    } catch (cause) {
      const aborted = controller.signal.aborted;
      const msg = aborted
        ? 'Command cancelled.'
        : cause instanceof Error
          ? cause.message
          : String(cause);
      rec.lastError = msg;
      this.appendOutput(sessionId, 'stderr', msg);
      return {
        ok: false,
        error: new RuntimeError(msg, {
          code: aborted ? 'EXECUTION_CANCELLED' : 'EXECUTION_FAILED',
          runtimeId: rec.descriptor.engineId,
          operation: 'executeLine',
          recoverable: true,
          cause,
        }),
      };
    } finally {
      rec.isBusy = false;
      if (rec.abortController === controller) {
        rec.abortController = null;
      }
      this.emit({ type: 'state', sessionId });
    }
  }

  public async interrupt(sessionId: string, reason = 'Cancelled by user'): Promise<{ ok: boolean; error?: RuntimeError }> {
    const rec = this.routes.get(sessionId);
    if (!rec) {
      return {
        ok: false,
        error: new RuntimeError(`Terminal session "${sessionId}" is not registered.`, {
          code: 'SESSION_NOT_FOUND',
          operation: 'interrupt',
          recoverable: false,
        }),
      };
    }
    if (!rec.descriptor.supportsInterrupt) {
      return {
        ok: false,
        error: new RuntimeError(
          `Session "${sessionId}" (${rec.descriptor.mode}) does not support interrupt.`,
          {
            code: 'CAPABILITY_UNSUPPORTED',
            runtimeId: rec.descriptor.engineId,
            operation: 'interrupt',
            recoverable: false,
          },
        ),
      };
    }

    rec.abortController?.abort();
    await rec.descriptor.interrupt?.(reason);
    rec.isBusy = false;
    this.appendOutput(sessionId, 'system', `[interrupted] ${reason}`);
    this.emit({ type: 'state', sessionId });
    return { ok: true };
  }

  private recordHistory(rec: InternalRouteRecord, input: string): void {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (rec.history[rec.history.length - 1] === trimmed) return;
    rec.history.push(trimmed);
    if (rec.history.length > MAX_HISTORY_ITEMS) {
      rec.history.splice(0, rec.history.length - MAX_HISTORY_ITEMS);
    }
  }

  private toSnapshot(rec: InternalRouteRecord): TerminalSessionSnapshot {
    return {
      sessionId: rec.descriptor.sessionId,
      projectId: rec.descriptor.projectId,
      engineId: rec.descriptor.engineId,
      label: rec.descriptor.label,
      mode: rec.descriptor.mode,
      supportsStdin: rec.descriptor.supportsStdin,
      supportsInterrupt: rec.descriptor.supportsInterrupt,
      isBusy: rec.isBusy,
      entryCount: rec.entries.length,
      history: [...rec.history],
      lastError: rec.lastError,
    };
  }

  public clearAll(): void {
    for (const rec of this.routes.values()) {
      rec.abortController?.abort();
    }
    this.routes.clear();
    this.activeSessionId = null;
    this.emit({ type: 'cleared', sessionId: null });
  }
}

export const defaultTerminalRouter = new TerminalRouter();

import type { ProjectFile } from '../../types/files';
import {
  EXECUTION_MODE,
  authorizeExecution,
  redactRuntimeSecrets,
  type ExecutionIntent,
} from './executionPolicy';
import {
  RuntimeError,
  createCapabilityUnsupportedError,
  type RunTarget,
  type RuntimeAdapter,
  type RuntimeDescriptor,
  type RuntimeExecutionResponse,
  type RuntimeOutputEvent,
  type RuntimeSession,
} from './contracts';
import { defaultRuntimeRegistry } from './runtimeCatalog';
import type { UniversalRuntimeRegistry } from './runtimeRegistry';
import {
  runtimeCacheManager,
  type RuntimeCacheManager,
} from './runtimeCacheManager';
import {
  runtimeInstaller,
  type RuntimeInstaller,
} from './runtimeInstaller';
import {
  resourceScheduler,
  type ResourceScheduler,
} from './runtimeScheduler';
import {
  canonicalFileSyncCoordinator,
  type CanonicalFileSyncCoordinator,
} from './canonicalFileSyncCoordinator';
import type { ProjectTrustLevel } from '../webcontainer/runtimeTrust';

/**
 * Runtime Supervisor (MR-04).
 *
 * Orchestrates lazy engine loading, lifecycle state transitions, per-project
 * session ownership, boot locks, duplicate-start prevention, cancellation,
 * bounded retries, crash recovery, idle shutdown, redacted logs, and cleanup.
 *
 * Preserves existing WebContainer, Pyodide, PHP, WordPress, and jq adapters
 * via MR-01's lazy bridge contracts. Zero telemetry uploads.
 */

export type SupervisorLifecycleState =
  | 'stopped'
  | 'resolving'
  | 'downloading'
  | 'cached'
  | 'initializing'
  | 'ready'
  | 'running'
  | 'idle'
  | 'suspended'
  | 'stopping'
  | 'failed'
  | 'retry'
  | 'recovering';

export const VALID_LIFECYCLE_TRANSITIONS: Record<
  SupervisorLifecycleState,
  readonly SupervisorLifecycleState[]
> = {
  stopped: ['resolving', 'stopping'],
  resolving: ['downloading', 'cached', 'initializing', 'failed', 'stopped'],
  downloading: ['cached', 'initializing', 'failed', 'stopping', 'stopped'],
  cached: ['initializing', 'failed', 'stopping', 'stopped'],
  initializing: ['ready', 'failed', 'stopping', 'stopped', 'retry'],
  ready: ['running', 'idle', 'suspended', 'stopping', 'stopped', 'failed'],
  running: ['ready', 'idle', 'failed', 'stopping', 'stopped', 'recovering'],
  idle: ['running', 'ready', 'suspended', 'stopping', 'stopped'],
  suspended: ['initializing', 'ready', 'stopping', 'stopped'],
  stopping: ['stopped', 'failed'],
  failed: ['retry', 'recovering', 'resolving', 'stopping', 'stopped'],
  retry: ['resolving', 'downloading', 'initializing', 'failed', 'stopped'],
  recovering: ['initializing', 'ready', 'failed', 'stopping', 'stopped'],
};

export interface SupervisorLogEntry {
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
  at: number;
}

export interface SupervisorLifecycleEvent {
  sessionId: string;
  projectId: string;
  engineId: string;
  from: SupervisorLifecycleState;
  to: SupervisorLifecycleState;
  reason?: string;
  at: number;
}

export interface ManagedRuntimeSession {
  sessionId: string;
  sessionKey: string;
  projectId: string;
  targetId: string;
  engineId: string;
  version: string;
  state: SupervisorLifecycleState;
  epoch: number;
  activeTaskId: string | null;
  retryCount: number;
  startupMs: number | null;
  lastExecutionMs: number | null;
  cached: boolean;
  error: RuntimeError | null;
  createdAt: number;
  lastActiveAt: number;
}

export interface StartSessionRequest {
  projectId: string;
  targetId?: string;
  engineId: string;
  files: ProjectFile[];
  intent: ExecutionIntent;
  trustLevel?: ProjectTrustLevel;
  importSource?: { repoFullName?: string; commitSha?: string };
  /** Explicit user confirmation for experimental engines (never overrides license/trust). */
  experimentalConfirmed?: boolean;
  requireApprovedLicense?: boolean;
  maxRetries?: number;
  assetUrl?: string;
  assetSha256?: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (label: string) => void;
}

export interface SupervisorDependencies {
  registry?: UniversalRuntimeRegistry;
  cache?: RuntimeCacheManager;
  installer?: RuntimeInstaller;
  scheduler?: ResourceScheduler;
  fileSync?: CanonicalFileSyncCoordinator;
}

const MAX_SESSION_LOGS = 200;
const DEFAULT_MAX_RETRIES = 2;

interface InternalSessionRecord {
  public: ManagedRuntimeSession;
  descriptor: RuntimeDescriptor;
  adapter: RuntimeAdapter | null;
  abortController: AbortController | null;
  logs: SupervisorLogEntry[];
  unsubscribeOutput: (() => void) | null;
  lastRequest: StartSessionRequest;
  snapshot: unknown;
}

function sessionKeyFor(projectId: string, targetId: string): string {
  return `${projectId}::${targetId}`;
}

function toContractSession(rec: InternalSessionRecord): RuntimeSession {
  const s = rec.public.state;
  const status: RuntimeSession['status'] =
    s === 'running'
      ? 'running'
      : s === 'ready' || s === 'idle'
        ? 'ready'
        : s === 'initializing' || s === 'downloading' || s === 'resolving' || s === 'cached' || s === 'recovering' || s === 'retry'
          ? 'initializing'
          : s === 'failed'
            ? 'error'
            : s === 'stopping' || s === 'stopped' || s === 'suspended'
              ? 'stopped'
              : 'created';
  return {
    sessionId: rec.public.sessionId,
    runtimeId: rec.public.engineId,
    version: rec.public.version,
    projectId: rec.public.projectId,
    status,
    createdAt: rec.public.createdAt,
    lastActiveAt: rec.public.lastActiveAt,
    activeExecutionId: rec.public.activeTaskId ?? undefined,
  };
}

export class RuntimeSupervisor {
  private readonly registry: UniversalRuntimeRegistry;
  private readonly cache: RuntimeCacheManager;
  private readonly installer: RuntimeInstaller;
  private readonly scheduler: ResourceScheduler;
  private readonly fileSync: CanonicalFileSyncCoordinator;
  private readonly sessions = new Map<string, InternalSessionRecord>();
  private readonly sessionIdByKey = new Map<string, string>();
  private readonly inFlightBoots = new Map<string, Promise<ManagedRuntimeSession>>();
  private readonly listeners = new Set<(event: SupervisorLifecycleEvent) => void>();
  private seq = 0;

  constructor(deps: SupervisorDependencies = {}) {
    this.registry = deps.registry ?? defaultRuntimeRegistry;
    this.cache = deps.cache ?? runtimeCacheManager;
    this.installer = deps.installer ?? runtimeInstaller;
    this.scheduler = deps.scheduler ?? resourceScheduler;
    this.fileSync = deps.fileSync ?? canonicalFileSyncCoordinator;
  }

  public subscribe(listener: (event: SupervisorLifecycleEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private transition(
    rec: InternalSessionRecord,
    to: SupervisorLifecycleState,
    reason?: string,
  ): void {
    const from = rec.public.state;
    if (from === to) return;
    if (!VALID_LIFECYCLE_TRANSITIONS[from].includes(to)) {
      throw new RuntimeError(
        `Invalid lifecycle transition for session "${rec.public.sessionId}": ${from} -> ${to}.`,
        {
          code: 'EXECUTION_FAILED',
          runtimeId: rec.public.engineId,
          operation: 'transition',
          recoverable: false,
        },
      );
    }
    rec.public.state = to;
    rec.public.lastActiveAt = Date.now();

    const event: SupervisorLifecycleEvent = {
      sessionId: rec.public.sessionId,
      projectId: rec.public.projectId,
      engineId: rec.public.engineId,
      from,
      to,
      reason,
      at: rec.public.lastActiveAt,
    };
    this.appendLog(rec, 'system', `[lifecycle] ${from} -> ${to}${reason ? ` (${reason})` : ''}`);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private appendLog(
    rec: InternalSessionRecord,
    stream: SupervisorLogEntry['stream'],
    rawText: string,
  ): void {
    const text = redactRuntimeSecrets(rawText);
    rec.logs.push({ stream, text, at: Date.now() });
    if (rec.logs.length > MAX_SESSION_LOGS) {
      rec.logs.splice(0, rec.logs.length - MAX_SESSION_LOGS);
    }
  }

  /**
   * Starts (or reuses) a runtime session for a project/run-target after strict
   * trust, licensing, compatibility, and confirmation checks.
   * Deduplicates concurrent startup calls for the same sessionKey.
   */
  public async start(request: StartSessionRequest): Promise<ManagedRuntimeSession> {
    const targetId = request.targetId ?? 'default';
    const sessionKey = sessionKeyFor(request.projectId, targetId);

    // Passive detection can NEVER start an engine.
    if (request.intent === 'auto-detect' || request.intent === 'remote-exec') {
      const auth = authorizeExecution({
        projectId: request.projectId,
        intent: request.intent,
        requestedRuntime: request.engineId,
      });
      throw new RuntimeError(auth.reason || 'Unauthorized execution intent.', {
        code: auth.errorCode || 'REMOTE_EXECUTION_DISABLED',
        runtimeId: request.engineId,
        operation: 'start',
        recoverable: false,
      });
    }

    // Duplicate-start prevention: join in-flight boot for the same session key.
    const existingBoot = this.inFlightBoots.get(sessionKey);
    if (existingBoot) {
      return existingBoot;
    }

    const existingId = this.sessionIdByKey.get(sessionKey);
    if (existingId) {
      const existingRec = this.sessions.get(existingId);
      if (
        existingRec &&
        existingRec.public.engineId === request.engineId &&
        (existingRec.public.state === 'ready' ||
          existingRec.public.state === 'idle' ||
          existingRec.public.state === 'running')
      ) {
        return { ...existingRec.public };
      }
    }

    const bootPromise = this.performStart(sessionKey, targetId, request);
    this.inFlightBoots.set(sessionKey, bootPromise);
    try {
      return await bootPromise;
    } finally {
      if (this.inFlightBoots.get(sessionKey) === bootPromise) {
        this.inFlightBoots.delete(sessionKey);
      }
    }
  }

  private async performStart(
    sessionKey: string,
    targetId: string,
    request: StartSessionRequest,
  ): Promise<ManagedRuntimeSession> {
    const descriptor = this.registry.get(request.engineId);
    if (!descriptor) {
      throw new RuntimeError(`Runtime "${request.engineId}" is not registered.`, {
        code: 'UNSUPPORTED_RUNTIME',
        runtimeId: request.engineId,
        operation: 'start',
        recoverable: false,
      });
    }

    // Experimental confirmation CANNOT override licensing or trust restrictions.
    const auth = this.registry.authorizeRuntimeExecution(
      request.engineId,
      {
        projectId: request.projectId,
        intent: request.intent,
        files: request.files,
        trustLevel: request.trustLevel,
        importSource: request.importSource,
      },
      { requireApprovedLicense: request.requireApprovedLicense },
    );
    if (!auth.allowed) {
      throw new RuntimeError(auth.reason || 'Runtime execution blocked by policy.', {
        code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
        runtimeId: request.engineId,
        operation: 'start',
        recoverable: false,
      });
    }

    if (descriptor.supportLevel === 'experimental' && request.experimentalConfirmed === false) {
      throw new RuntimeError(
        `Runtime "${descriptor.id}" is experimental and requires explicit user confirmation before booting.`,
        {
          code: 'EXECUTION_DENIED_UNTRUSTED',
          runtimeId: descriptor.id,
          operation: 'start',
          recoverable: true,
          userAction: 'Review experimental limitations and confirm before starting.',
        },
      );
    }

    // Reuse or create session record
    let rec: InternalSessionRecord;
    const prevId = this.sessionIdByKey.get(sessionKey);
    const prevRec = prevId ? this.sessions.get(prevId) : undefined;
    if (prevRec && prevRec.public.state === 'stopped') {
      rec = prevRec;
      rec.public.epoch += 1;
      rec.public.error = null;
      rec.lastRequest = request;
    } else {
      if (prevRec) {
        await this.stop(prevRec.public.sessionId);
      }
      const sessionId = `rt-${++this.seq}-${request.engineId}`;
      rec = {
        public: {
          sessionId,
          sessionKey,
          projectId: request.projectId,
          targetId,
          engineId: descriptor.id,
          version: descriptor.version,
          state: 'stopped',
          epoch: 1,
          activeTaskId: null,
          retryCount: 0,
          startupMs: null,
          lastExecutionMs: null,
          cached: this.cache.hasCachedVersion(descriptor.id, descriptor.version),
          error: null,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        },
        descriptor,
        adapter: null,
        abortController: null,
        logs: [],
        unsubscribeOutput: null,
        lastRequest: request,
        snapshot: null,
      };
      this.sessions.set(sessionId, rec);
      this.sessionIdByKey.set(sessionKey, sessionId);
    }

    const startEpoch = rec.public.epoch;
    const startTime = Date.now();
    const abortController = new AbortController();
    rec.abortController = abortController;

    const onExternalAbort = () => abortController.abort();
    request.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const assertNotStale = () => {
      if (abortController.signal.aborted || rec.public.epoch !== startEpoch) {
        throw new RuntimeError('Runtime startup cancelled or superseded.', {
          code: 'EXECUTION_CANCELLED',
          runtimeId: descriptor.id,
          operation: 'start',
          recoverable: true,
        });
      }
    };

    const maxRetries = request.maxRetries ?? DEFAULT_MAX_RETRIES;
    let attempt = 0;

    try {
      while (true) {
        try {
          if (rec.public.state === 'failed') {
            this.transition(rec, 'retry', `attempt ${attempt + 1}/${maxRetries + 1}`);
          }
          this.transition(rec, 'resolving', 'validating policy and scheduling resources');
          assertNotStale();

          // Acquire resource slot (enforces singleton + concurrency + estimated memory)
          this.scheduler.acquire(rec.public.sessionId, request.projectId, descriptor);

          // Optional explicit pinned asset download/cache reuse
          if (request.assetUrl) {
            this.transition(rec, 'downloading', request.assetUrl);
            const installRes = await this.installer.installAsset({
              descriptor,
              url: request.assetUrl,
              expectedSha256: request.assetSha256,
              signal: abortController.signal,
              fetcher: request.fetcher,
              onProgress: (label) => request.onProgress?.(label),
            });
            rec.public.cached = true;
            this.transition(
              rec,
              'cached',
              installRes.cached ? 'reused cached asset' : 'downloaded and verified',
            );
            assertNotStale();
          } else if (this.cache.hasCachedVersion(descriptor.id, descriptor.version)) {
            rec.public.cached = true;
            this.transition(rec, 'cached', 'cached asset detected');
          }

          this.transition(rec, 'initializing', `loading ${descriptor.name}`);
          assertNotStale();

          const adapter = await this.registry.loadAdapter(descriptor.id, {
            requireApprovedLicense: request.requireApprovedLicense,
          });
          assertNotStale();

          rec.adapter = adapter;
          rec.unsubscribeOutput = adapter.streamOutput(toContractSession(rec), (event: RuntimeOutputEvent) => {
            this.appendLog(rec, event.stream, event.text);
          });

          await adapter.initialize(
            toContractSession(rec),
            request.files,
            (event) => this.appendLog(rec, event.stream, event.text),
            request.onProgress,
          );
          assertNotStale();

          rec.public.startupMs = Date.now() - startTime;
          rec.public.error = null;
          rec.public.retryCount = attempt;
          this.transition(rec, 'ready', `startup ${rec.public.startupMs}ms`);
          return { ...rec.public };
        } catch (err) {
          const runtimeErr =
            err instanceof RuntimeError
              ? err
              : new RuntimeError(err instanceof Error ? err.message : String(err), {
                  code: 'EXECUTION_FAILED',
                  runtimeId: descriptor.id,
                  operation: 'start',
                  recoverable: true,
                  cause: err,
                });

          // Ensure no orphaned adapter/worker or leaked scheduler slot
          await this.cleanupAdapter(rec);
          this.scheduler.release(rec.public.sessionId);

          if (runtimeErr.runtimeCode === 'EXECUTION_CANCELLED') {
            if (rec.public.state !== 'stopped') {
              this.transition(rec, 'stopped', 'cancelled');
            }
            throw runtimeErr;
          }

          rec.public.error = runtimeErr;
          if (rec.public.state !== 'failed' && rec.public.state !== 'stopped') {
            this.transition(rec, 'failed', runtimeErr.message);
          }

          if (runtimeErr.recoverable && attempt < maxRetries && !abortController.signal.aborted) {
            attempt += 1;
            rec.public.retryCount = attempt;
            continue;
          }
          throw runtimeErr;
        }
      }
    } finally {
      request.signal?.removeEventListener('abort', onExternalAbort);
      if (rec.abortController === abortController) {
        rec.abortController = null;
      }
    }
  }

  public async execute(
    sessionId: string,
    target: RunTarget,
    files?: ProjectFile[],
  ): Promise<RuntimeExecutionResponse> {
    const rec = this.sessions.get(sessionId);
    if (!rec || !rec.adapter) {
      throw new RuntimeError(`Session "${sessionId}" is not active or initialized.`, {
        code: 'SESSION_NOT_FOUND',
        operation: 'execute',
        recoverable: true,
      });
    }

    const auth = authorizeExecution({
      projectId: rec.public.projectId,
      intent: 'native-run',
      files,
      targetPath: target.entryFile ?? target.cwd,
      requestedRuntime: rec.public.engineId,
    });
    if (!auth.allowed) {
      throw new RuntimeError(auth.reason || 'Execution blocked by policy.', {
        code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
        runtimeId: rec.public.engineId,
        operation: 'execute',
        recoverable: false,
      });
    }

    // Flush dirty editor buffers and pending writes before executing.
    await this.fileSync.flushBeforeExecution(rec.public.projectId);

    const taskId = `task-${++this.seq}`;
    rec.public.activeTaskId = taskId;
    this.scheduler.markActive(sessionId);
    this.transition(rec, 'running', taskId);
    const t0 = Date.now();

    try {
      const response = await rec.adapter.execute(toContractSession(rec), target, (ev) =>
        this.appendLog(rec, ev.stream, ev.text),
      );
      rec.public.lastExecutionMs = Date.now() - t0;
      rec.public.activeTaskId = null;
      this.transition(rec, 'ready', response.ok ? 'completed' : 'error-exit');
      this.scheduler.markIdle(sessionId);
      return response;
    } catch (err) {
      rec.public.lastExecutionMs = Date.now() - t0;
      rec.public.activeTaskId = null;
      const runtimeErr =
        err instanceof RuntimeError
          ? err
          : new RuntimeError(err instanceof Error ? err.message : String(err), {
              code: 'EXECUTION_FAILED',
              runtimeId: rec.public.engineId,
              operation: 'execute',
              recoverable: true,
              cause: err,
            });
      rec.public.error = runtimeErr;
      this.transition(rec, 'failed', runtimeErr.message);
      this.scheduler.markIdle(sessionId);
      throw runtimeErr;
    }
  }

  public async interrupt(sessionId: string, reason = 'Interrupted by user'): Promise<void> {
    const rec = this.sessions.get(sessionId);
    if (!rec) return;
    rec.public.epoch += 1;
    rec.abortController?.abort();
    if (rec.adapter) {
      await rec.adapter.interrupt(toContractSession(rec), reason);
    }
    rec.public.activeTaskId = null;
    if (rec.public.state === 'running' || rec.public.state === 'initializing' || rec.public.state === 'downloading') {
      this.transition(rec, 'stopped', reason);
      await this.cleanupAdapter(rec);
      this.scheduler.release(sessionId);
    }
  }

  public async suspend(sessionId: string): Promise<void> {
    const rec = this.sessions.get(sessionId);
    if (!rec || !rec.adapter) {
      throw new RuntimeError(`Session "${sessionId}" not found.`, {
        code: 'SESSION_NOT_FOUND',
        operation: 'suspend',
        recoverable: false,
      });
    }
    // Never fake suspend support when adapter lacks snapshotState.
    try {
      rec.snapshot = await rec.adapter.snapshotState(toContractSession(rec));
    } catch (err) {
      if (err instanceof RuntimeError && err.runtimeCode === 'CAPABILITY_UNSUPPORTED') {
        throw err;
      }
      throw createCapabilityUnsupportedError(rec.public.engineId, 'suspend');
    }
    await this.cleanupAdapter(rec);
    this.scheduler.markSuspended(sessionId);
    this.transition(rec, 'suspended', 'state snapshotted');
  }

  public async resume(sessionId: string): Promise<ManagedRuntimeSession> {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.public.state !== 'suspended') {
      throw new RuntimeError(`Session "${sessionId}" is not suspended.`, {
        code: 'SESSION_NOT_FOUND',
        operation: 'resume',
        recoverable: false,
      });
    }
    return this.start(rec.lastRequest);
  }

  public async stop(sessionId: string): Promise<void> {
    const rec = this.sessions.get(sessionId);
    if (!rec) return;
    rec.public.epoch += 1;
    rec.abortController?.abort();
    if (rec.public.state !== 'stopped' && rec.public.state !== 'stopping') {
      this.transition(rec, 'stopping', 'requested');
    }
    await this.cleanupAdapter(rec);
    this.scheduler.release(sessionId);
    rec.public.activeTaskId = null;
    if (rec.public.state !== 'stopped') {
      this.transition(rec, 'stopped', 'cleaned up');
    }
  }

  public async stopTarget(projectId: string, targetId: string): Promise<void> {
    const sessionId = this.sessionIdByKey.get(sessionKeyFor(projectId, targetId));
    if (!sessionId) return;
    await this.stop(sessionId);
  }

  public async restart(sessionId: string): Promise<ManagedRuntimeSession> {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new RuntimeError(`Session "${sessionId}" not found.`, {
        code: 'SESSION_NOT_FOUND',
        operation: 'restart',
        recoverable: false,
      });
    }
    const req = rec.lastRequest;
    await this.stop(sessionId);
    return this.start(req);
  }

  public async recover(sessionId: string): Promise<ManagedRuntimeSession> {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new RuntimeError(`Session "${sessionId}" not found.`, {
        code: 'SESSION_NOT_FOUND',
        operation: 'recover',
        recoverable: false,
      });
    }
    if (rec.public.state === 'failed' || rec.public.state === 'running') {
      this.transition(rec, 'recovering', 'crash recovery');
    }
    await this.cleanupAdapter(rec);
    this.scheduler.release(sessionId);
    rec.public.activeTaskId = null;
    this.transition(rec, 'stopped', 'reset for recovery');
    return this.start(rec.lastRequest);
  }

  /**
   * Cancels in-flight boots and stops active sessions belonging to other
   * projects before switching focus (prevents orphaned workers & singleton conflicts).
   */
  public async switchProject(nextProjectId: string): Promise<void> {
    const toStop: string[] = [];
    for (const rec of this.sessions.values()) {
      if (rec.public.projectId !== nextProjectId && rec.public.state !== 'stopped') {
        toStop.push(rec.public.sessionId);
      }
    }
    await Promise.all(toStop.map((id) => this.stop(id)));
  }

  public async evictIdle(now?: number): Promise<string[]> {
    return this.scheduler.evictIdleSessions((id) => this.stop(id), now);
  }

  private async cleanupAdapter(rec: InternalSessionRecord): Promise<void> {
    if (rec.unsubscribeOutput) {
      try {
        rec.unsubscribeOutput();
      } catch {
        // Ignore
      }
      rec.unsubscribeOutput = null;
    }
    if (rec.adapter) {
      const adapter = rec.adapter;
      rec.adapter = null;
      try {
        await adapter.stop(toContractSession(rec));
      } catch {
        // Ignore
      }
      try {
        await adapter.dispose(toContractSession(rec));
      } catch {
        // Ignore
      }
    }
  }

  public getSession(sessionId: string): ManagedRuntimeSession | undefined {
    const rec = this.sessions.get(sessionId);
    return rec ? { ...rec.public } : undefined;
  }

  public listSessions(projectId?: string): ManagedRuntimeSession[] {
    const all = Array.from(this.sessions.values());
    const filtered = projectId ? all.filter((r) => r.public.projectId === projectId) : all;
    return filtered.map((r) => ({ ...r.public }));
  }

  public getLogs(sessionId: string): SupervisorLogEntry[] {
    const rec = this.sessions.get(sessionId);
    return rec ? rec.logs.map((l) => ({ ...l })) : [];
  }

  public getFileSync(): CanonicalFileSyncCoordinator {
    return this.fileSync;
  }

  public async syncSessionFiles(sessionId: string, files: ProjectFile[]): Promise<void> {
    const rec = this.sessions.get(sessionId);
    if (!rec || !rec.adapter) return;
    await rec.adapter.syncFiles(toContractSession(rec), files);
  }

  public async stopAll(projectId?: string): Promise<void> {
    const toStop: string[] = [];
    for (const rec of this.sessions.values()) {
      if (projectId && rec.public.projectId !== projectId) continue;
      if (rec.public.state !== 'stopped') {
        toStop.push(rec.public.sessionId);
      }
    }
    await Promise.all(toStop.map((id) => this.stop(id)));
  }

  public getDiagnostics(sessionId: string): Record<string, unknown> | null {
    const rec = this.sessions.get(sessionId);
    if (!rec) return null;
    return {
      session: { ...rec.public },
      executionMode: EXECUTION_MODE,
      adapterDiagnostics: rec.adapter?.getDiagnostics(toContractSession(rec)) ?? null,
      cacheStatus: {
        cached: rec.public.cached,
        entries: this.cache.listEntries(rec.public.engineId),
      },
      resources: this.scheduler.getSnapshot(),
      logCount: rec.logs.length,
    };
  }
}

export const defaultRuntimeSupervisor = new RuntimeSupervisor();

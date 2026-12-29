import type { ProjectFile } from '../../types/files';
import {
  computeExecutionConfigHash,
  runtimeTrustRegistry,
  type ProjectTrustLevel,
} from '../webcontainer/runtimeTrust';
import {
  canonicalFileSyncCoordinator,
  type CanonicalFileSyncCoordinator,
  type FileEncoding,
  type FileSyncConflict,
  type RuntimeMountProjection,
  type SyncDiagnostics,
  type WriteResult,
} from './canonicalFileSyncCoordinator';
import { defaultRuntimeRegistry } from './runtimeCatalog';
import {
  RuntimeError,
  type RunTarget,
  type RuntimeDescriptor,
} from './contracts';
import {
  ProjectGraphBuilder,
  type GraphRunTargetNode,
  type GraphSubprojectNode,
  type ProjectGraph,
} from './projectGraphBuilder';
import {
  runtimeCacheManager,
  type RuntimeCacheManager,
} from './runtimeCacheManager';
import {
  runtimePreferencesStore,
  type RuntimePreferencesStore,
} from './runtimePreferences';
import type { UniversalRuntimeRegistry } from './runtimeRegistry';
import {
  RuntimeResolver,
  type ProjectResolutionResult,
  type TargetResolutionResult,
} from './runtimeResolver';
import {
  resourceScheduler,
  type ResourceScheduler,
  type ResourceSnapshot,
} from './runtimeScheduler';
import {
  defaultRuntimeSupervisor,
  type ManagedRuntimeSession,
  type RuntimeSupervisor,
  type SupervisorLifecycleEvent,
  type SupervisorLogEntry,
} from './runtimeSupervisor';
import {
  defaultTerminalRouter,
  inferTerminalModeForEngine,
  type TerminalRouter,
  type TerminalSessionSnapshot,
} from './terminalRouter';
import {
  WorkspaceScanner,
  type WorkspaceScanResult,
  type WorkspaceSourceKind,
} from './workspaceScanner';

/**
 * IDE Runtime Bridge (MR-06).
 *
 * Single orchestration facade connecting:
 * - WorkspaceScanner + ProjectGraphBuilder + RuntimeResolver (passive)
 * - RuntimeSupervisor + ResourceScheduler + RuntimeCacheManager (lazy boot)
 * - CanonicalFileSyncCoordinator (single authoritative workspace filesystem
 *   with automatic per-runtime mount projections; zero manual mirroring)
 * - TerminalRouter (explicit runtime/session command routing)
 * - RuntimePreferencesStore + runtimeTrustRegistry (consent & overrides)
 */

export interface RuntimeTargetViewModel {
  target: GraphRunTargetNode;
  subproject: GraphSubprojectNode;
  resolution: TargetResolutionResult;
  descriptor: RuntimeDescriptor | null;
  session: ManagedRuntimeSession | null;
  terminal: TerminalSessionSnapshot | null;
  cached: boolean;
  memoryTier: string | null;
  estimatedDownloadMb: number | null;
  memoryIsEstimate: true;
  logs: SupervisorLogEntry[];
  disabledReasons: {
    run?: string;
    stop?: string;
    restart?: string;
    interrupt?: string;
    clearCache?: string;
  };
}

export interface RuntimeSubprojectGroup {
  subproject: GraphSubprojectNode;
  targets: RuntimeTargetViewModel[];
}

export interface RuntimeStatusSummary {
  activeSessionCount: number;
  runningEngineIds: string[];
  hasErrors: boolean;
  hasDownloading: boolean;
  conflictCount: number;
  label: string;
}

export interface IdeWorkspaceSnapshot {
  projectId: string;
  scan: WorkspaceScanResult | null;
  graph: ProjectGraph | null;
  resolution: ProjectResolutionResult | null;
  groups: RuntimeSubprojectGroup[];
  sessions: ManagedRuntimeSession[];
  terminals: TerminalSessionSnapshot[];
  conflicts: FileSyncConflict[];
  syncDiagnostics: SyncDiagnostics;
  resources: ResourceSnapshot;
  statusSummary: RuntimeStatusSummary;
  lastScannedAt: number | null;
  executedCode: false;
}

export interface IdeRuntimeBridgeDeps {
  registry?: UniversalRuntimeRegistry;
  supervisor?: RuntimeSupervisor;
  fileSync?: CanonicalFileSyncCoordinator;
  preferences?: RuntimePreferencesStore;
  cache?: RuntimeCacheManager;
  scheduler?: ResourceScheduler;
  terminalRouter?: TerminalRouter;
}

export interface ScanProjectInput {
  projectId: string;
  files: ProjectFile[];
  sourceKind?: WorkspaceSourceKind;
  trustLevel?: ProjectTrustLevel;
  previousScan?: WorkspaceScanResult;
  signal?: AbortSignal;
}

export interface RunTargetInput {
  projectId: string;
  targetId: string;
  files: ProjectFile[];
  engineId?: string;
  trustLevel?: ProjectTrustLevel;
  importSource?: { repoFullName?: string; commitSha?: string };
  experimentalConfirmed?: boolean;
  requireApprovedLicense?: boolean;
  signal?: AbortSignal;
  onProgress?: (label: string) => void;
  /** Optional custom mount sync handler for live runtime projections (e.g. WebContainer). */
  customMountProjection?: Omit<RuntimeMountProjection, 'mountId' | 'projectId' | 'engineId'>;
  /** Optional terminal handlers attached to the session route. */
  sendInput?: (input: string) => Promise<void> | void;
  executeLine?: (line: string, signal: AbortSignal) => Promise<{ ok: boolean; exitCode?: number; error?: string }>;
}

function toRunTarget(projectId: string, runtimeId: string, node: GraphRunTargetNode): RunTarget {
  const packageScript = runtimeId === 'webcontainer' && node.id.includes(':script:');
  return {
    projectId,
    runtimeId,
    cwd: node.cwd || undefined,
    entryFile: node.entryFile ?? undefined,
    command: packageScript ? 'npm' : node.command ?? undefined,
    args: packageScript ? ['run', node.name] : undefined,
  };
}

function inferProjectFileLanguage(path: string): ProjectFile['language'] {
  const lower = path.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.vue')) return 'vue';
  if (lower.endsWith('.json')) return 'json';
  return 'javascript';
}

function toProjectFiles(
  entries: Array<{ path: string; content: string; encoding: FileEncoding }>,
): ProjectFile[] {
  return entries.map((e) => ({
    path: e.path,
    content: e.content,
    language: inferProjectFileLanguage(e.path),
    encoding: e.encoding,
  }));
}

export class IdeRuntimeBridge {
  private readonly registry: UniversalRuntimeRegistry;
  private readonly supervisor: RuntimeSupervisor;
  private readonly fileSync: CanonicalFileSyncCoordinator;
  private readonly preferences: RuntimePreferencesStore;
  private readonly cache: RuntimeCacheManager;
  private readonly scheduler: ResourceScheduler;
  private readonly terminalRouter: TerminalRouter;

  private readonly lastScanByProject = new Map<string, WorkspaceScanResult>();
  private readonly lastGraphByProject = new Map<string, ProjectGraph>();
  private readonly lastResolutionByProject = new Map<string, ProjectResolutionResult>();
  private readonly lastScannedAtByProject = new Map<string, number>();
  private readonly mountedBySession = new Map<string, { projectId: string; mountId: string }>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubs: Array<() => void> = [];

  constructor(deps: IdeRuntimeBridgeDeps = {}) {
    this.registry = deps.registry ?? defaultRuntimeRegistry;
    this.supervisor = deps.supervisor ?? defaultRuntimeSupervisor;
    this.fileSync = deps.fileSync ?? this.supervisor.getFileSync() ?? canonicalFileSyncCoordinator;
    this.preferences = deps.preferences ?? runtimePreferencesStore;
    this.cache = deps.cache ?? runtimeCacheManager;
    this.scheduler = deps.scheduler ?? resourceScheduler;
    this.terminalRouter = deps.terminalRouter ?? defaultTerminalRouter;

    this.unsubs.push(
      this.supervisor.subscribe((ev) => this.handleSupervisorEvent(ev)),
      this.fileSync.subscribe(() => this.notify()),
      this.preferences.subscribe(() => this.notify()),
      this.terminalRouter.subscribe(() => this.notify()),
    );
  }

  public dispose(): void {
    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.unsubs.length = 0;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore listener error
      }
    }
  }

  private handleSupervisorEvent(event: SupervisorLifecycleEvent): void {
    if (event.to === 'stopped' || event.to === 'suspended') {
      const mount = this.mountedBySession.get(event.sessionId);
      if (mount) {
        this.fileSync.unregisterMount(mount.projectId, mount.mountId);
        this.mountedBySession.delete(event.sessionId);
      }
      this.terminalRouter.unregisterSession(event.sessionId);
    }
    this.notify();
  }

  /**
   * Attaches persistence callbacks so writes/deletes through the canonical
   * filesystem persist into IndexedDB/project state without duplicating storage.
   */
  public attachPersistenceHooks(options: {
    onPersistFile?: (projectId: string, entry: { path: string; content: string; encoding: FileEncoding; updatedByOrigin?: string }) => Promise<void>;
    onDeleteFile?: (projectId: string, path: string) => Promise<void>;
  }): void {
    this.fileSync.setPersistenceHooks({
      onPersistFile: options.onPersistFile
        ? async (projectId, entry) => options.onPersistFile!(projectId, entry)
        : undefined,
      onDeleteFile: options.onDeleteFile,
    });
  }

  public registerDirtyBufferFlusher(projectId: string, flusher: () => Promise<void>): void {
    this.fileSync.registerDirtyBufferFlusher(projectId, flusher);
  }

  /**
   * Passively hydrates the canonical filesystem from project files.
   * Never boots any runtime or executes code.
   */
  public hydrateWorkspace(projectId: string, files: ProjectFile[]): void {
    this.fileSync.hydrateProject(
      projectId,
      files.map((f) => ({ path: f.path, content: f.content, encoding: 'utf-8' })),
      'import',
    );
    this.notify();
  }

  /**
   * Propagates an editor mutation into the canonical filesystem so all active
   * runtime mounts (e.g. Node WebContainer + Python Pyodide) stay synchronized
   * automatically without manual mirroring.
   */
  public async syncEditorWrite(
    projectId: string,
    path: string,
    content: string,
    encoding: FileEncoding = 'utf-8',
  ): Promise<WriteResult> {
    return this.fileSync.writeFile({
      projectId,
      path,
      content,
      encoding,
      origin: 'editor',
    });
  }

  public async syncEditorDelete(projectId: string, path: string) {
    return this.fileSync.deleteFile(projectId, path, 'editor');
  }

  public async syncEditorRename(projectId: string, oldPath: string, newPath: string) {
    return this.fileSync.renameFile(projectId, oldPath, newPath, 'editor');
  }

  /**
   * Passive workspace scan + deterministic runtime resolution.
   * Zero runtime downloads, zero engine activation, zero code execution.
   */
  public scanAndResolve(input: ScanProjectInput): IdeWorkspaceSnapshot {
    const scan = WorkspaceScanner.scan({
      projectId: input.projectId,
      files: input.files,
      sourceKind: input.sourceKind ?? 'local',
      trustLevel: input.trustLevel,
      previousScan: input.previousScan ?? this.lastScanByProject.get(input.projectId),
      signal: input.signal,
    });
    const graph = ProjectGraphBuilder.build(scan, this.registry);
    const cachedEngineIds = new Set<string>();
    for (const desc of this.registry.getAll()) {
      if (this.cache.hasCachedVersion(desc.id, desc.version)) {
        cachedEngineIds.add(desc.id);
      }
    }
    const resolution = RuntimeResolver.resolveProject(graph, {
      registry: this.registry,
      preferences: this.preferences,
      cachedEngineIds,
      trustLevel: scan.trustLevel,
      configHash: computeExecutionConfigHash(input.files),
      files: input.files,
    });

    this.lastScanByProject.set(input.projectId, scan);
    this.lastGraphByProject.set(input.projectId, graph);
    this.lastResolutionByProject.set(input.projectId, resolution);
    this.lastScannedAtByProject.set(input.projectId, Date.now());
    this.notify();

    return this.getSnapshot(input.projectId);
  }

  /**
   * Re-runs deterministic resolution using the latest cached scan/graph
   * (e.g. after a preference change or trust update) without re-scanning files.
   */
  public refreshResolution(
    projectId: string,
    files: ProjectFile[],
    trustLevel?: ProjectTrustLevel,
  ): IdeWorkspaceSnapshot {
    const graph = this.lastGraphByProject.get(projectId);
    if (!graph) {
      return this.scanAndResolve({ projectId, files, trustLevel });
    }
    const cachedEngineIds = new Set<string>();
    for (const desc of this.registry.getAll()) {
      if (this.cache.hasCachedVersion(desc.id, desc.version)) {
        cachedEngineIds.add(desc.id);
      }
    }
    const resolution = RuntimeResolver.resolveProject(graph, {
      registry: this.registry,
      preferences: this.preferences,
      cachedEngineIds,
      trustLevel: trustLevel ?? this.lastScanByProject.get(projectId)?.trustLevel,
      configHash: computeExecutionConfigHash(files),
      files,
    });
    this.lastResolutionByProject.set(projectId, resolution);
    this.notify();
    return this.getSnapshot(projectId);
  }

  public getSnapshot(projectId: string): IdeWorkspaceSnapshot {
    const scan = this.lastScanByProject.get(projectId) ?? null;
    const graph = this.lastGraphByProject.get(projectId) ?? null;
    const resolution = this.lastResolutionByProject.get(projectId) ?? null;
    const sessions = this.supervisor.listSessions(projectId);
    const terminals = this.terminalRouter.listSessions(projectId);
    const conflicts = this.fileSync.getConflicts(projectId);
    const syncDiagnostics = this.fileSync.getDiagnostics(projectId);
    const resources = this.scheduler.getSnapshot();

    const sessionByTarget = new Map<string, ManagedRuntimeSession>();
    for (const s of sessions) {
      sessionByTarget.set(s.targetId, s);
    }
    const terminalBySession = new Map<string, TerminalSessionSnapshot>();
    for (const t of terminals) {
      terminalBySession.set(t.sessionId, t);
    }

    const groups: RuntimeSubprojectGroup[] = [];
    if (graph && resolution) {
      const resByTarget = new Map<string, TargetResolutionResult>();
      for (const r of resolution.targets) {
        resByTarget.set(r.targetId, r);
      }

      for (const sub of graph.subprojects) {
        const subTargets = graph.runTargets.filter((t) => t.subprojectId === sub.id);
        const viewModels: RuntimeTargetViewModel[] = [];

        for (const target of subTargets) {
          const targetRes = resByTarget.get(target.id);
          if (!targetRes) continue;
          const session = sessionByTarget.get(target.id) ?? null;
          const activeEngineId = session?.engineId ?? targetRes.selectedEngineId ?? targetRes.rankedCandidates[0]?.engineId ?? null;
          const descriptor = activeEngineId ? this.registry.get(activeEngineId) ?? null : null;
          const cached = descriptor ? this.cache.hasCachedVersion(descriptor.id, descriptor.version) : false;
          const terminal = session ? terminalBySession.get(session.sessionId) ?? null : null;

          const disabledReasons = this.computeDisabledReasons(targetRes, descriptor, session, cached);
          viewModels.push({
            target,
            subproject: sub,
            resolution: targetRes,
            descriptor,
            session,
            terminal,
            cached,
            memoryTier: descriptor?.resourceCost.memoryTier ?? null,
            estimatedDownloadMb: descriptor?.resourceCost.estimatedDownloadMb ?? null,
            memoryIsEstimate: true,
            logs: session ? this.supervisor.getLogs(session.sessionId) : [],
            disabledReasons,
          });
        }

        groups.push({ subproject: sub, targets: viewModels });
      }
    }

    return {
      projectId,
      scan,
      graph,
      resolution,
      groups,
      sessions,
      terminals,
      conflicts,
      syncDiagnostics,
      resources,
      statusSummary: this.buildStatusSummary(sessions, conflicts.length),
      lastScannedAt: this.lastScannedAtByProject.get(projectId) ?? null,
      executedCode: false,
    };
  }

  private computeDisabledReasons(
    res: TargetResolutionResult,
    descriptor: RuntimeDescriptor | null,
    session: ManagedRuntimeSession | null,
    cached: boolean,
  ): RuntimeTargetViewModel['disabledReasons'] {
    const reasons: RuntimeTargetViewModel['disabledReasons'] = {};

    if (!res.trustAllowed) {
      reasons.run = res.trustReason ?? 'Repository trust approval is required before execution.';
    } else if (res.status === 'unsupported') {
      reasons.run = res.rejectionReasons[0] ?? 'No compatible browser runtime is available for this target.';
    } else if (res.status === 'planned-only') {
      reasons.run = 'Engine is planned only and has no executable browser adapter yet.';
    } else if (!descriptor) {
      reasons.run = res.requiredUserAction ?? 'Select a compatible runtime first.';
    } else if (descriptor.license.commercialUseStatus === 'restricted') {
      reasons.run = `License restriction blocks automatic use of ${descriptor.name}.`;
    }

    const isActive = session && session.state !== 'stopped';
    if (!isActive) {
      reasons.stop = 'No active session to stop.';
      reasons.restart = 'Start the target before restarting.';
    }
    if (!isActive || (session.state !== 'running' && session.state !== 'initializing' && session.state !== 'downloading')) {
      reasons.interrupt = 'No active execution to interrupt.';
    } else if (descriptor && !descriptor.capabilities.engine.cancellation) {
      reasons.interrupt = `${descriptor.name} does not support mid-run interruption.`;
    }
    if (!descriptor || !cached) {
      reasons.clearCache = 'No cached runtime assets for this engine.';
    }

    return reasons;
  }

  private buildStatusSummary(sessions: ManagedRuntimeSession[], conflictCount: number): RuntimeStatusSummary {
    const active = sessions.filter((s) => s.state !== 'stopped');
    const runningEngineIds = Array.from(new Set(active.map((s) => s.engineId)));
    const hasErrors = sessions.some((s) => s.state === 'failed');
    const hasDownloading = active.some((s) => s.state === 'downloading' || s.state === 'initializing');

    let label = 'Standby';
    if (conflictCount > 0) {
      label = `${conflictCount} Sync Conflict${conflictCount === 1 ? '' : 's'}`;
    } else if (hasErrors) {
      label = 'Runtime Error';
    } else if (active.length === 1) {
      label = `${active[0].engineId} (${active[0].state})`;
    } else if (active.length > 1) {
      label = `${active.length} Runtimes Active`;
    }

    return {
      activeSessionCount: active.length,
      runningEngineIds,
      hasErrors,
      hasDownloading,
      conflictCount,
      label,
    };
  }

  /**
   * Starts a target through RuntimeSupervisor after trust, licensing, and
   * compatibility validation, then registers an automatic canonical-fs mount
   * projection and TerminalRouter route for the live session.
   */
  public async runTarget(input: RunTargetInput): Promise<ManagedRuntimeSession> {
    const graph = this.lastGraphByProject.get(input.projectId);
    const resolution = this.lastResolutionByProject.get(input.projectId);
    const targetNode = graph?.runTargets.find((t) => t.id === input.targetId);
    const targetRes = resolution?.targets.find((t) => t.targetId === input.targetId);

    const engineId =
      input.engineId ??
      targetRes?.selectedEngineId ??
      targetRes?.rankedCandidates[0]?.engineId;

    if (!engineId) {
      throw new RuntimeError(
        targetRes?.rejectionReasons[0] ?? `No compatible browser runtime found for target "${input.targetId}".`,
        {
          code: 'UNSUPPORTED_RUNTIME',
          operation: 'runTarget',
          recoverable: false,
        },
      );
    }

    const descriptor = this.registry.get(engineId);
    if (!descriptor) {
      throw new RuntimeError(`Runtime "${engineId}" is not registered.`, {
        code: 'UNSUPPORTED_RUNTIME',
        runtimeId: engineId,
        operation: 'runTarget',
        recoverable: false,
      });
    }

    if (descriptor.supportLevel === 'planned' || descriptor.supportLevel === 'unsupported') {
      throw new RuntimeError(
        `Runtime "${descriptor.name}" (${descriptor.supportLevel}) is not executable in this build.`,
        {
          code: 'CAPABILITY_UNSUPPORTED',
          runtimeId: descriptor.id,
          operation: 'runTarget',
          recoverable: false,
        },
      );
    }

    // Ensure canonical filesystem is hydrated before execution
    if (this.fileSync.listFiles(input.projectId).length === 0 && input.files.length > 0) {
      this.fileSync.hydrateProject(
        input.projectId,
        input.files.map((f) => ({ path: f.path, content: f.content, encoding: 'utf-8' })),
        'import',
      );
    }

    const effectiveTrust =
      input.trustLevel ?? this.lastScanByProject.get(input.projectId)?.trustLevel;

    const session = await this.supervisor.start({
      projectId: input.projectId,
      targetId: input.targetId,
      engineId: descriptor.id,
      files: input.files,
      intent: 'user-run',
      trustLevel: effectiveTrust,
      importSource: input.importSource,
      experimentalConfirmed: input.experimentalConfirmed,
      requireApprovedLicense: input.requireApprovedLicense,
      signal: input.signal,
      onProgress: input.onProgress,
    });

    // Register automatic canonical filesystem mount projection for live session
    this.registerSessionMount(session, descriptor, input.customMountProjection);

    // Register terminal route with honest mode classification
    const mode = inferTerminalModeForEngine(descriptor.id);
    this.terminalRouter.registerSession({
      sessionId: session.sessionId,
      projectId: session.projectId,
      engineId: descriptor.id,
      label: `${descriptor.name} (${targetNode?.name ?? input.targetId})`,
      mode,
      supportsStdin: mode === 'pty' || mode === 'repl',
      supportsInterrupt: descriptor.capabilities.engine.cancellation,
      sendInput: input.sendInput,
      executeLine: input.executeLine,
      interrupt: (reason) => this.supervisor.interrupt(session.sessionId, reason),
    });

    // Execute script/command if target specifies a non-server command or entry file
    if (targetNode && targetNode.kind !== 'dev-server' && targetNode.kind !== 'preview') {
      await this.supervisor.execute(
        session.sessionId,
        toRunTarget(input.projectId, descriptor.id, targetNode),
        input.files,
      );
    }

    this.notify();
    return this.supervisor.getSession(session.sessionId) ?? session;
  }

  private registerSessionMount(
    session: ManagedRuntimeSession,
    descriptor: RuntimeDescriptor,
    custom?: Omit<RuntimeMountProjection, 'mountId' | 'projectId' | 'engineId'>,
  ): void {
    const existing = this.mountedBySession.get(session.sessionId);
    if (existing) return;

    const mountId = `mount-${session.sessionId}`;
    const projection: RuntimeMountProjection = custom
      ? {
          mountId,
          projectId: session.projectId,
          engineId: descriptor.id,
          ...custom,
        }
      : {
          mountId,
          projectId: session.projectId,
          engineId: descriptor.id,
          syncWrite: async () => {
            const snapshot = this.fileSync.getSnapshot(session.projectId);
            await this.supervisor.syncSessionFiles(
              session.sessionId,
              toProjectFiles(snapshot.files),
            );
          },
          syncDelete: async () => {
            const snapshot = this.fileSync.getSnapshot(session.projectId);
            await this.supervisor.syncSessionFiles(
              session.sessionId,
              toProjectFiles(snapshot.files),
            );
          },
        };

    this.fileSync.registerMount(projection);
    this.mountedBySession.set(session.sessionId, {
      projectId: session.projectId,
      mountId,
    });
  }

  public async stopTarget(projectId: string, targetId: string): Promise<void> {
    await this.supervisor.stopTarget(projectId, targetId);
    this.notify();
  }

  public async stopSession(sessionId: string): Promise<void> {
    await this.supervisor.stop(sessionId);
    this.notify();
  }

  public async restartSession(sessionId: string): Promise<ManagedRuntimeSession> {
    const next = await this.supervisor.restart(sessionId);
    this.notify();
    return next;
  }

  public async interruptSession(sessionId: string, reason?: string): Promise<void> {
    await this.supervisor.interrupt(sessionId, reason);
    this.notify();
  }

  public async stopIdle(): Promise<string[]> {
    const stopped = await this.supervisor.evictIdle();
    this.notify();
    return stopped;
  }

  public async stopAll(projectId?: string): Promise<void> {
    await this.supervisor.stopAll(projectId);
    this.notify();
  }

  public selectRuntimeOverride(input: {
    projectId: string;
    subprojectId?: string;
    targetId?: string;
    engineId: string;
    files: ProjectFile[];
    trustLevel?: ProjectTrustLevel;
  }): IdeWorkspaceSnapshot {
    this.preferences.setPreference({
      projectId: input.projectId,
      subprojectId: input.subprojectId,
      targetId: input.targetId,
      engineId: input.engineId,
      configHash: computeExecutionConfigHash(input.files),
      source: 'user-override',
    });
    return this.refreshResolution(input.projectId, input.files, input.trustLevel);
  }

  public resetRuntimePreference(input: {
    projectId: string;
    subprojectId?: string;
    targetId?: string;
    files: ProjectFile[];
    trustLevel?: ProjectTrustLevel;
  }): IdeWorkspaceSnapshot {
    this.preferences.resetPreference({
      projectId: input.projectId,
      subprojectId: input.subprojectId,
      targetId: input.targetId,
    });
    return this.refreshResolution(input.projectId, input.files, input.trustLevel);
  }

  public async clearRuntimeCache(engineId?: string): Promise<number> {
    const removed = engineId
      ? await this.cache.invalidate(engineId)
      : await this.cache.clearAll();
    this.notify();
    return removed;
  }

  public approveProjectTrust(projectId: string, files: ProjectFile[]): IdeWorkspaceSnapshot {
    const configHash = computeExecutionConfigHash(files);
    runtimeTrustRegistry.setTrust(projectId, 'trusted', {
      executionConfigHash: configHash,
      userConsented: true,
    });
    return this.refreshResolution(projectId, files, 'trusted');
  }

  public async resolveFileConflict(
    conflictId: string,
    strategy: 'keep-local' | 'accept-incoming' | 'manual',
    manualContent?: string,
  ): Promise<WriteResult> {
    const mapped = strategy === 'keep-local' ? 'keep-canonical' : strategy;
    const res = await this.fileSync.resolveConflict(conflictId, mapped, manualContent);
    this.notify();
    return res;
  }

  public getLogs(sessionId: string): SupervisorLogEntry[] {
    return this.supervisor.getLogs(sessionId);
  }

  public getDiagnostics(sessionId: string): Record<string, unknown> | null {
    return this.supervisor.getDiagnostics(sessionId);
  }
}

export const defaultIdeRuntimeBridge = new IdeRuntimeBridge();

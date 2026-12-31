/**
 * Authoritative Dependency Synchronization Coordinator (FEATURE-013).
 *
 * Single project/target-scoped pipeline for automatic dependency detection,
 * validation, debounced reconciliation, trust gating, shared installation
 * locking, loop prevention, and multi-runtime routing.
 *
 * Reuses existing runtime trust, execution plan, settings, WebContainer,
 * devServerManager, and Pyodide native runtime capabilities.
 */

import type { ProjectFile, ProjectType } from '../../types/files.ts';
import { getPackageManagerInstallArgs } from '../webcontainer/projectCommandDetection.ts';
import {
  computeExecutionConfigHash,
  evaluateAutoExecutionPolicy,
  runtimeTrustRegistry,
  type AutoExecutionPolicy,
  type ProjectTrustLevel,
} from '../webcontainer/runtimeTrust.ts';
import {
  buildNodeDependencySnapshot,
  buildPythonDependencySnapshot,
  diffDependencySnapshots,
  isDependencyManifestPath,
  isIgnoredDependencyPath,
  isNodeLockfilePath,
  normalizeWorkspacePath,
  redactDependencyMessage,
  resolveDependencyRootForPath,
  shouldRestartDevServerForDiff,
  type DependencySnapshotDiff,
  type ExternalDependencySourceEntry,
  type InstallLifecycleScriptEntry,
  type NormalizedDependencySnapshot,
} from './dependencySnapshot.ts';
import { buildProjectExecutionPlan } from './executionPlan.ts';
import { runtimeExecutionSettingsStore } from './executionSettings.ts';

export type DependencySyncState =
  | 'idle'
  | 'changes-detected'
  | 'validating'
  | 'awaiting-approval'
  | 'queued'
  | 'synchronizing'
  | 'up-to-date'
  | 'failed'
  | 'cancelled'
  | 'offline'
  | 'unsupported';

export type DependencyChangeOrigin =
  | 'monaco-save'
  | 'auto-save'
  | 'ai-patch'
  | 'package-ui'
  | 'terminal'
  | 'local-import'
  | 'git'
  | 'checkpoint'
  | 'file-op'
  | 'batch'
  | 'manual'
  | 'startup'
  | 'streaming-ai'
  | 'unapproved-ai'
  | 'keystroke';

const IGNORED_ORIGINS = new Set<DependencyChangeOrigin>([
  'streaming-ai',
  'unapproved-ai',
  'keystroke',
]);

const MAX_LOG_LINES = 120;
const SELF_WRITE_ECHO_WINDOW_MS = 8_000;

export interface PendingApprovalInfo {
  reason: string;
  addedLifecycleScripts: InstallLifecycleScriptEntry[];
  externalSourcesAdded: ExternalDependencySourceEntry[];
  trustRequired: boolean;
  reinitRequired: boolean;
}

export interface DependencyTargetSyncRecord {
  key: string;
  projectId: string;
  targetId: string;
  runtimeId: string;
  ecosystem: 'node' | 'python' | 'other' | 'unsupported';
  workspaceRoot: string;
  packageManager: NormalizedDependencySnapshot['packageManager'];
  packageManagerSource: NormalizedDependencySnapshot['packageManagerSource'];
  state: DependencySyncState;
  generation: number;
  observedRevision: number;
  installedRevision: number;
  pendingRevision: number | null;
  observedSnapshot: NormalizedDependencySnapshot | null;
  installedSnapshot: NormalizedDependencySnapshot | null;
  pendingSnapshot: NormalizedDependencySnapshot | null;
  diff: DependencySnapshotDiff | null;
  lastOrigin: DependencyChangeOrigin | null;
  progressStage: string | null;
  waitingReason: string | null;
  error: string | null;
  logs: string[];
  installCount: number;
  lastInstalledAt: number | null;
  lastSyncDurationMs: number | null;
  lastCheckedAt: number;
  requiresRestart: boolean;
  restartState: 'none' | 'recommended' | 'restarting' | 'restarted' | 'skipped-stopped' | 'skipped-setting' | 'failed';
  restartReason: string | null;
  approval: PendingApprovalInfo | null;
  reinitConfirmed: boolean;
  rejectedPythonPackages: Array<{ name: string; status: string; reason: string }>;
  activeScopeLock: boolean;
}

export interface DependencySyncSnapshot {
  activeProjectId: string | null;
  targets: DependencyTargetSyncRecord[];
  aggregateState: DependencySyncState;
  pendingCount: number;
  failedCount: number;
  awaitingApprovalCount: number;
  updatedAt: number;
}

export interface DependencySyncNodeDriver {
  isBooted: () => boolean;
  getActiveProjectId: () => string | null;
  syncManifestFiles: (projectId: string, files: Array<{ path: string; content: string }>) => Promise<void>;
  flushFileSync: () => Promise<void>;
  verifyInstalled: (
    workspaceRoot: string,
    files: ProjectFile[],
    extraDependencies?: Record<string, string>,
    projectType?: ProjectType,
  ) => Promise<{ installed: boolean; fingerprint: string; reason: string }>;
  installDependencies: (options: {
    command: string;
    args: string[];
    cwd: string;
    ignoreScripts: boolean;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
  }) => Promise<{ ok: boolean; exitCode: number; error?: string }>;
  recordInstallComplete: (fingerprint: string) => void;
  readLockfileContent?: (path: string) => Promise<string | null>;
  isTargetServerRunning: (targetId: string, projectId: string) => boolean;
  isTargetExplicitlyStopped: (projectId: string, targetId: string) => boolean;
  restartTargetServer: (targetId: string, projectId: string) => Promise<{ ok: boolean; error?: string }>;
  getTargetCommand?: (projectId: string, targetId: string) => string | undefined;
}

export interface DependencySyncPythonDriver {
  isTargetReady: (projectId: string, targetId: string) => boolean;
  getLoadedPackages: (projectId: string, targetId: string) => Promise<string[]>;
  syncTargetFiles: (projectId: string, targetId: string, files: ProjectFile[]) => Promise<void>;
  installPackages: (
    projectId: string,
    targetId: string,
    packages: string[],
    onLog?: (line: string) => void,
  ) => Promise<{
    installed: string[];
    alreadyLoaded: string[];
    rejected: Array<{ name: string; status: string; reason: string }>;
    errors: Array<{ name: string; message: string }>;
  }>;
  resetTarget: (projectId: string, targetId: string, files: ProjectFile[]) => Promise<void>;
}

export interface DependencySyncContext {
  projectId: string;
  files: ProjectFile[];
  dependencies?: Record<string, string>;
  projectType?: ProjectType;
  trustLevel?: ProjectTrustLevel;
  importSource?: { repoFullName?: string; commitSha?: string };
  isGuestSession?: boolean;
  isTargetStopped?: (targetId: string) => boolean;
  node?: DependencySyncNodeDriver;
  python?: DependencySyncPythonDriver;
  evaluateTrust?: (projectId: string, files: ProjectFile[]) => AutoExecutionPolicy;
  isOnline?: () => boolean;
  onNotify?: (level: 'info' | 'success' | 'error' | 'warning', message: string) => void;
  onRequireTrustPrompt?: () => void;
}

interface InternalTargetEntry {
  record: DependencyTargetSyncRecord;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  abortController: AbortController | null;
  inFlight: Promise<DependencyTargetSyncRecord> | null;
  followUpQueued: boolean;
  pendingFiles: ProjectFile[] | null;
  pendingOrigin: DependencyChangeOrigin | null;
  selfWriteUntil: number;
  selfWriteManifestHash: string | null;
  terminalInstallActiveUntil: number;
  terminalInstallCommand: string | null;
  explicitlyApprovedHash: string | null;
}

function makeRecordKey(projectId: string, targetId: string): string {
  return `${projectId}::${targetId}`;
}

function makeScopeLockKey(projectId: string, ecosystem: string, workspaceRoot: string): string {
  // Node targets can share a hoisted tree/lockfile. Serialize writes within the
  // shared container even when the initiating target is nested.
  return `${projectId}::${ecosystem}::${ecosystem === 'node' ? '/' : workspaceRoot || '/'}`;
}

function cloneRecord(r: DependencyTargetSyncRecord): DependencyTargetSyncRecord {
  return {
    ...r,
    logs: [...r.logs],
    rejectedPythonPackages: [...r.rejectedPythonPackages],
    approval: r.approval
      ? {
          ...r.approval,
          addedLifecycleScripts: [...r.approval.addedLifecycleScripts],
          externalSourcesAdded: [...r.approval.externalSourcesAdded],
        }
      : null,
  };
}

function resolveNodeTargetId(workspaceRoot: string): string {
  return workspaceRoot ? `wc:${workspaceRoot}` : 'wc:root';
}

function resolvePythonTargetId(workspaceRoot: string): string {
  return workspaceRoot ? `native:python:${workspaceRoot}` : 'native:python:root';
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine === 'boolean') return navigator.onLine;
  return true;
}

function pickAggregateState(targets: DependencyTargetSyncRecord[]): DependencySyncState {
  if (targets.length === 0) return 'idle';
  const states = new Set(targets.map((t) => t.state));
  if (states.has('synchronizing')) return 'synchronizing';
  if (states.has('queued')) return 'queued';
  if (states.has('validating')) return 'validating';
  if (states.has('failed')) return 'failed';
  if (states.has('awaiting-approval')) return 'awaiting-approval';
  if (states.has('offline')) return 'offline';
  if (states.has('changes-detected')) return 'changes-detected';
  if (states.has('cancelled')) return 'cancelled';
  if (states.has('unsupported') && targets.every((t) => t.state === 'unsupported')) return 'unsupported';
  if (states.has('up-to-date')) return 'up-to-date';
  return 'idle';
}

function isTerminalPackageInstallCommand(rawCommand: string): boolean {
  const cmd = (rawCommand || '').trim();
  if (!cmd) return false;
  return /^(?:npm\s+(?:i|install|ci|add|uninstall|rm|remove|update|up)\b|pnpm\s+(?:i|install|add|remove|rm|update|up)\b|yarn(?:\s+(?:install|add|remove|up|upgrade))?\s*(?:$|--|\w)|bun\s+(?:i|install|add|remove)\b)/i.test(cmd);
}

export class DependencySyncCoordinator {
  private entries = new Map<string, InternalTargetEntry>();
  private scopeLocks = new Map<string, Promise<unknown>>();
  private contexts = new Map<string, DependencySyncContext>();
  private activeProjectId: string | null = null;
  private listeners = new Set<() => void>();
  private cachedSnapshot: DependencySyncSnapshot = {
    activeProjectId: null,
    targets: [],
    aggregateState: 'idle',
    pendingCount: 0,
    failedCount: 0,
    awaitingApprovalCount: 0,
    updatedAt: 0,
  };
  private terminalLineBuffers = new Map<string, string>();
  private terminalUncertainCwds = new Set<string>();
  private activeTerminalCommands = new Map<
    string,
    {
      projectId: string;
      sessionId: string;
      targetId: string;
      workspaceRoot: string;
      command: string;
      startedAt: number;
      expiresAt: number;
      generation: number;
      baselineObservedRevision: number;
      sawOutput: boolean;
      sawError: boolean;
      errorExcerpt: string | null;
      sawManifestChange: boolean;
      settled: boolean;
      ambiguousScope: boolean;
    }
  >();
  private generationCounter = 0;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): DependencySyncSnapshot => this.cachedSnapshot;

  public getProjectRecords(projectId: string): DependencyTargetSyncRecord[] {
    const out: DependencyTargetSyncRecord[] = [];
    for (const entry of this.entries.values()) {
      if (entry.record.projectId === projectId) {
        out.push(cloneRecord(entry.record));
      }
    }
    return out.sort((a, b) => a.workspaceRoot.localeCompare(b.workspaceRoot) || a.targetId.localeCompare(b.targetId));
  }

  public getTargetRecord(projectId: string, targetId: string): DependencyTargetSyncRecord | null {
    const entry = this.entries.get(makeRecordKey(projectId, targetId));
    return entry ? cloneRecord(entry.record) : null;
  }

  public isScopeLocked(projectId: string, ecosystem: string, workspaceRoot: string): boolean {
    return this.scopeLocks.has(makeScopeLockKey(projectId, ecosystem, workspaceRoot));
  }

  public hasTerminalPackageActivity(projectId: string): boolean {
    return Array.from(this.activeTerminalCommands.values()).some((op) => op.projectId === projectId);
  }

  /**
   * Shared workspace lock used by initial startup installs, manual Install Dependencies,
   * package UI operations, and continuous dependency synchronization.
   */
  public async withScopeLock<T>(
    projectId: string,
    ecosystem: string,
    workspaceRoot: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const lockKey = makeScopeLockKey(projectId, ecosystem, workspaceRoot);
    const prev = this.scopeLocks.get(lockKey);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = (prev ? prev.catch(() => {}) : Promise.resolve()).then(async () => {
      this.setScopeLockFlag(projectId, ecosystem, workspaceRoot, true);
      try {
        return await task();
      } finally {
        release();
      }
    });
    this.scopeLocks.set(lockKey, gate);
    try {
      return await chained;
    } finally {
      if (this.scopeLocks.get(lockKey) === gate) {
        this.scopeLocks.delete(lockKey);
        this.setScopeLockFlag(projectId, ecosystem, workspaceRoot, false);
      }
    }
  }

  private setScopeLockFlag(projectId: string, ecosystem: string, workspaceRoot: string, locked: boolean): void {
    for (const entry of this.entries.values()) {
      if (
        entry.record.projectId === projectId &&
        entry.record.ecosystem === ecosystem &&
        (ecosystem === 'node' || entry.record.workspaceRoot === workspaceRoot)
      ) {
        entry.record.activeScopeLock = locked;
      }
    }
    this.emitSnapshot();
  }

  private emitSnapshot(): void {
    const targets = this.activeProjectId ? this.getProjectRecords(this.activeProjectId) : [];
    const pendingCount = targets.filter(
      (t) =>
        t.state === 'changes-detected' ||
        t.state === 'queued' ||
        t.state === 'validating' ||
        t.state === 'synchronizing',
    ).length;
    const failedCount = targets.filter((t) => t.state === 'failed').length;
    const awaitingApprovalCount = targets.filter((t) => t.state === 'awaiting-approval').length;
    this.cachedSnapshot = {
      activeProjectId: this.activeProjectId,
      targets,
      aggregateState: pickAggregateState(targets),
      pendingCount,
      failedCount,
      awaitingApprovalCount,
      updatedAt: Date.now(),
    };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private appendLog(entry: InternalTargetEntry, rawLine: string): void {
    const clean = redactDependencyMessage(rawLine).trim();
    if (!clean) return;
    entry.record.logs = [...entry.record.logs.slice(-(MAX_LOG_LINES - 1)), clean];
  }

  private notifyUser(
    ctx: DependencySyncContext | undefined,
    level: 'info' | 'success' | 'error' | 'warning',
    message: string,
  ): void {
    if (!ctx?.onNotify) return;
    const settings = runtimeExecutionSettingsStore.resolveEffectiveDependencySync(ctx.projectId);
    if (!settings.notificationsEnabled && (level === 'info' || level === 'success')) return;
    ctx.onNotify(level, redactDependencyMessage(message));
  }

  public setContext(ctx: DependencySyncContext): void {
    this.contexts.set(ctx.projectId, ctx);
    if (this.activeProjectId !== ctx.projectId) {
      this.notifyProjectSwitch(ctx.projectId);
    }
    this.emitSnapshot();
  }

  /**
   * Handles project switch (including A -> B -> A): clears pending debounce timers
   * and aborts in-flight sync work owned by the departing project while preserving
   * recorded snapshots for safe return.
   */
  public notifyProjectSwitch(nextProjectId: string | null): void {
    const prev = this.activeProjectId;
    if (prev && prev !== nextProjectId) {
      for (const [key, command] of this.activeTerminalCommands) {
        if (command.projectId === prev) this.activeTerminalCommands.delete(key);
      }
      this.generationCounter += 1;
      for (const entry of this.entries.values()) {
        if (entry.record.projectId === prev) {
          if (entry.debounceTimer) {
            clearTimeout(entry.debounceTimer);
            entry.debounceTimer = null;
          }
          if (entry.abortController) {
            entry.abortController.abort();
            entry.abortController = null;
          }
          entry.record.generation = this.generationCounter;
          entry.record.installedSnapshot = null;
          entry.terminalInstallActiveUntil = 0;
          entry.terminalInstallCommand = null;
          entry.followUpQueued = false;
          if (entry.record.state === 'synchronizing' || entry.record.state === 'queued' || entry.record.state === 'validating') {
            entry.record.state = 'cancelled';
            entry.record.waitingReason = 'Project switched during synchronization.';
            entry.record.progressStage = null;
          }
        }
      }
    }
    this.activeProjectId = nextProjectId;
    this.emitSnapshot();
  }

  /**
   * Records observed manifest baseline after mounting project files WITHOUT
   * claiming dependencies are installed. Never sets state='up-to-date' or
   * populates installedSnapshot.
   */
  public observeManifestBaseline(options: {
    projectId: string;
    files: ProjectFile[];
    workspaceRoot?: string;
    targetId?: string;
    ecosystem?: 'node' | 'python';
    extraDependencies?: Record<string, string>;
  }): void {
    const eco = options.ecosystem ?? 'node';
    const root = normalizeWorkspacePath(options.workspaceRoot || '').replace(/\/+$/, '');
    const targetId =
      options.targetId ||
      (eco === 'python' ? resolvePythonTargetId(root) : resolveNodeTargetId(root));
    const snap =
      eco === 'python'
        ? buildPythonDependencySnapshot({ files: options.files, workspaceRoot: root, targetId })
        : buildNodeDependencySnapshot({
            files: options.files,
            workspaceRoot: root,
            targetId,
            extraDependencies: options.extraDependencies,
          });
    const entry = this.getOrCreateEntry(options.projectId, targetId, eco, root, snap);
    // Preserve an already-verified matching installedSnapshot; never fabricate one.
    if (entry.record.observedSnapshot?.fingerprint !== snap.fingerprint) {
      entry.record.observedRevision += 1;
    }
    if (entry.record.installedSnapshot && entry.record.installedSnapshot.fingerprint === snap.fingerprint) {
      entry.record.observedSnapshot = snap;
      entry.record.lastCheckedAt = Date.now();
      return;
    }
    entry.record.observedSnapshot = snap;
    entry.record.lastCheckedAt = Date.now();
    if (!snap.valid) {
      entry.record.state = 'failed';
      entry.record.error = `Invalid manifest syntax: ${redactDependencyMessage(snap.parseError || 'Unable to parse manifest.')}`;
    } else if (snap.ecosystem === 'other' || snap.ecosystem === 'unsupported') {
      entry.record.state = 'unsupported';
      entry.record.error = snap.unsupportedReason;
    } else if (entry.record.state === 'up-to-date') {
      // Observed manifest changed from installed baseline
      entry.record.state = 'changes-detected';
      entry.record.pendingSnapshot = snap;
      entry.record.pendingRevision = entry.record.observedRevision;
    }
    this.emitSnapshot();
  }

  /**
   * Seeds the baseline installed snapshot strictly AFTER a verified successful
   * installation (exitCode === 0 + confirmed runtime evidence). Rejects stale
   * project/revision/fingerprint completions so late installs never overwrite
   * newer pending changes or cross-contaminate targets/projects.
   */
  public recordInitialInstallComplete(options: {
    projectId: string;
    files: ProjectFile[];
    workspaceRoot?: string;
    targetId?: string;
    ecosystem?: 'node' | 'python';
    extraDependencies?: Record<string, string>;
    expectedFingerprint?: string;
    expectedRevision?: number;
    durationMs?: number;
    verified?: boolean;
  }): boolean {
    if (options.verified !== true) {
      return false;
    }
    if (this.activeProjectId && this.activeProjectId !== options.projectId) {
      return false;
    }
    const eco = options.ecosystem ?? 'node';
    const root = normalizeWorkspacePath(options.workspaceRoot || '').replace(/\/+$/, '');
    const targetId =
      options.targetId ||
      (eco === 'python' ? resolvePythonTargetId(root) : resolveNodeTargetId(root));
    const snap =
      eco === 'python'
        ? buildPythonDependencySnapshot({ files: options.files, workspaceRoot: root, targetId })
        : buildNodeDependencySnapshot({
            files: options.files,
            workspaceRoot: root,
            targetId,
            extraDependencies: options.extraDependencies,
          });
    if (!snap.valid || snap.ecosystem === 'unsupported' || snap.ecosystem === 'other') {
      return false;
    }
    const entry = this.getOrCreateEntry(options.projectId, targetId, eco, root, snap);
    if (entry.record.observedSnapshot?.manifestHash !== snap.manifestHash) return false;
    // Never overwrite a newer invalid manifest saved during an older install with Up To Date.
    if (entry.record.observedSnapshot && !entry.record.observedSnapshot.valid) {
      entry.record.installedSnapshot = snap;
      entry.record.lastInstalledAt = Date.now();
      entry.record.installCount += 1;
      entry.record.state = 'failed';
      entry.record.error = `Invalid manifest syntax: ${redactDependencyMessage(entry.record.observedSnapshot.parseError || 'Unable to parse manifest.')}`;
      entry.record.waitingReason = 'Fix manifest syntax error and save again to synchronize dependencies.';
      this.appendLog(entry, 'Completed older install without clearing newer invalid manifest error.');
      this.emitSnapshot();
      return false;
    }
    // Do not let a late completion clear newer pending edits saved after install began.
    if (
      options.expectedRevision !== undefined &&
      entry.record.observedRevision > options.expectedRevision
    ) {
      entry.record.installedSnapshot = snap;
      entry.record.installedRevision = options.expectedRevision;
      entry.record.lastInstalledAt = Date.now();
      entry.record.installCount += 1;
      entry.record.state = 'changes-detected';
      entry.record.waitingReason = 'Newer manifest edits saved while installation finished; synchronization required.';
      this.appendLog(entry, 'Recorded completed install snapshot while preserving newer pending revision.');
      this.emitSnapshot();
      return false;
    }
    if (
      options.expectedFingerprint &&
      entry.record.pendingSnapshot &&
      entry.record.pendingSnapshot.fingerprint !== options.expectedFingerprint &&
      entry.record.pendingSnapshot.fingerprint !== snap.fingerprint
    ) {
      entry.record.installedSnapshot = snap;
      entry.record.lastInstalledAt = Date.now();
      entry.record.installCount += 1;
      entry.record.state = 'changes-detected';
      entry.record.waitingReason = 'Pending manifest differs from completed install; synchronization required.';
      this.appendLog(entry, 'Recorded completed install snapshot without clearing newer pending manifest.');
      this.emitSnapshot();
      return false;
    }
    const now = Date.now();
    entry.record.observedSnapshot = snap;
    entry.record.installedSnapshot = snap;
    entry.record.pendingSnapshot = null;
    entry.record.observedRevision += 1;
    entry.record.installedRevision = entry.record.observedRevision;
    entry.record.pendingRevision = null;
    entry.record.diff = null;
    entry.record.state = 'up-to-date';
    entry.record.error = null;
    entry.record.waitingReason = null;
    entry.record.progressStage = null;
    entry.record.lastInstalledAt = now;
    entry.record.lastCheckedAt = now;
    entry.record.lastSyncDurationMs = options.durationMs ?? null;
    entry.record.installCount += 1;
    entry.record.approval = null;
    entry.selfWriteUntil = now + SELF_WRITE_ECHO_WINDOW_MS;
    entry.selfWriteManifestHash = snap.manifestHash;
    this.emitSnapshot();
    return true;
  }

  /**
   * Observes interactive terminal keystrokes to detect package-manager install commands
   * scoped strictly to (projectId, sessionId, targetId, workspaceRoot).
   */
  public notifyTerminalInput(
    projectId: string,
    sessionId: string,
    data: string,
    meta?: { cwd?: string; targetId?: string },
  ): void {
    if (!projectId || !data) return;
    const key = `${projectId}::${sessionId}`;
    const workspaceRoot = normalizeWorkspacePath(meta?.cwd || '').replace(/\/+$/, '');
    let buf = this.terminalLineBuffers.get(key) ?? '';
    for (let i = 0; i < data.length; i += 1) {
      const ch = data[i];
      if (ch === '\r' || ch === '\n') {
        const line = buf.trim();
        buf = '';
        if (/(?:^|[;&|]\s*)(?:cd|pushd|popd)\b/.test(line)) this.terminalUncertainCwds.add(key);
        if (isTerminalPackageInstallCommand(line)) {
          this.markTerminalInstallActivity(projectId, line, workspaceRoot, sessionId, meta?.targetId);
        }
      } else if (ch === '\x7f' || ch === '\b') {
        buf = buf.slice(0, -1);
      } else if (ch === '\x03') {
        buf = '';
        this.clearTerminalInstallActivity(projectId, workspaceRoot, sessionId);
      } else if (ch.charCodeAt(0) >= 32) {
        buf = (buf + ch).slice(-240);
      }
    }
    this.terminalLineBuffers.set(key, buf);
  }

  /**
   * Observes interactive shell output (ANSI-stripped) to detect package-manager
   * failures and shell prompt return. Never fabricates 'up-to-date' from prompt
   * return alone: requires verified runtime filesystem evidence or structured exit 0.
   */
  public notifyTerminalOutput(
    projectId: string,
    sessionId: string,
    chunk: string,
  ): void {
    if (!projectId || !chunk) return;
    const cmdKey = `${projectId}::${sessionId}`;
    const pending = this.activeTerminalCommands.get(cmdKey);
    if (!pending) return;

    const now = Date.now();

    // Strip ANSI escape sequences for reliable inspection
    // eslint-disable-next-line no-control-regex
    const plain = chunk.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
    if (!plain.trim()) return;
    pending.sawOutput = true;

    const errMatch = /(?:npm\s+(?:ERR!|error)|ERR_PNPM_[A-Z_]+|ERESOLVE\b|ETARGET\b|ENOTFOUND\b|404\s+Not\s+Found|error\s+An\s+unexpected\s+error\s+occurred|command\s+not\s+found)/i.exec(plain);
    if (errMatch) {
      pending.sawError = true;
      const line = plain
        .split(/\r?\n/)
        .find((l) => errMatch[0] && l.toLowerCase().includes(errMatch[0].toLowerCase()));
      pending.errorExcerpt = redactDependencyMessage((line || errMatch[0]).trim()).slice(0, 220);
    }

    // Prompt return heuristic (only after real output and >= 300ms after Enter to ignore echo)
    const elapsed = now - pending.startedAt;
    const lines = plain.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const lastLine = lines[lines.length - 1] ?? '';
    const promptReturned =
      elapsed >= 300 && (lastLine.includes('❯') || /(?:^|\s)[/$~][^❯]*[$#❯]\s*$/.test(lastLine));

    if (!promptReturned) return;
    pending.settled = true;

    const entry = this.entries.get(makeRecordKey(projectId, pending.targetId));
    if (!entry || entry.record.generation !== pending.generation) return;

    if (pending.sawError) {
      entry.record.state = 'failed';
      entry.record.error = pending.errorExcerpt || `Terminal command failed: ${pending.command}`;
      entry.record.waitingReason = 'Fix the package error and retry or click Sync Now.';
      entry.record.progressStage = null;
      this.appendLog(entry, `Terminal command reported error: ${entry.record.error}`);
      this.emitSnapshot();
      return;
    }

    // Interactive jsh does not provide reliable per-command exit codes.
    // Reconcile strictly via verified runtime filesystem check; never fabricate Up To Date from prompt alone.
    const ctx = this.contexts.get(projectId);
    if (!ctx?.node || !ctx.node.isBooted() || !pending.sawManifestChange) {
      if (entry.record.state !== 'up-to-date') {
        entry.record.waitingReason = 'Terminal package command returned without exit status; click Sync Now to verify.';
      }
      this.emitSnapshot();
      return;
    }

    void this.notifyTerminalInstallCompleted(projectId, pending.workspaceRoot, ctx.files, null, sessionId);
  }

  public notifyTerminalSessionClosed(projectId: string, sessionId: string): void {
    const key = `${projectId}::${sessionId}`;
    this.terminalLineBuffers.delete(key);
    this.terminalUncertainCwds.delete(key);
    const pending = this.activeTerminalCommands.get(key);
    if (pending) {
      this.clearTerminalInstallActivity(projectId, pending.workspaceRoot, sessionId);
    }
  }

  /**
   * Clears paused terminal install observation (e.g., Ctrl+C interrupt or session close)
   * without marking dependencies synchronized.
   */
  public clearTerminalInstallActivity(
    projectId: string,
    workspaceRoot = '',
    sessionId?: string,
  ): void {
    const pending = sessionId ? this.activeTerminalCommands.get(`${projectId}::${sessionId}`) : null;
    const cleanRoot = pending?.workspaceRoot ?? normalizeWorkspacePath(workspaceRoot).replace(/\/+$/, '');
    const targetId = resolveNodeTargetId(cleanRoot);
    if (sessionId) {
      this.activeTerminalCommands.delete(`${projectId}::${sessionId}`);
    } else {
      for (const [k, v] of Array.from(this.activeTerminalCommands.entries())) {
        if (v.projectId === projectId && v.targetId === targetId) {
          this.activeTerminalCommands.delete(k);
        }
      }
    }
    const entry = this.entries.get(makeRecordKey(projectId, targetId));
    if (!entry) return;
    const stillActive = Array.from(this.activeTerminalCommands.values()).some(
      (c) => c.projectId === projectId && c.targetId === targetId && Date.now() <= c.expiresAt,
    );
    if (stillActive) return;
    if (entry.terminalInstallActiveUntil === 0 && !entry.terminalInstallCommand) return;
    entry.terminalInstallActiveUntil = 0;
    entry.terminalInstallCommand = null;
    entry.record.state = 'cancelled';
    entry.record.installedSnapshot = null;
    entry.record.waitingReason = 'Terminal package command interrupted before completion. Verify or click Sync Now.';
    this.emitSnapshot();
  }

  public markTerminalInstallActivity(
    projectId: string,
    command: string,
    workspaceRoot = '',
    sessionId = 'default',
    _explicitTargetId?: string,
  ): void {
    const cleanRoot = normalizeWorkspacePath(workspaceRoot).replace(/\/+$/, '');
    const ctx = this.contexts.get(projectId);
    const resolvedRoot = resolveDependencyRootForPath(`${cleanRoot ? `${cleanRoot}/` : ''}package.json`, ctx?.files ?? [])?.workspaceRoot ?? cleanRoot;
    const targetId = resolveNodeTargetId(resolvedRoot);
    const entry = this.entries.get(makeRecordKey(projectId, targetId));
    if (!entry) return;
    const now = Date.now();
    entry.terminalInstallActiveUntil = Infinity;
    entry.terminalInstallCommand = command.slice(0, 120);
    this.activeTerminalCommands.set(`${projectId}::${sessionId}`, {
      projectId,
      sessionId,
      targetId,
      workspaceRoot: resolvedRoot,
      command: entry.terminalInstallCommand,
      startedAt: now,
      expiresAt: Infinity,
      generation: entry.record.generation,
      baselineObservedRevision: entry.record.observedRevision,
      sawOutput: false,
      sawError: false,
      errorExcerpt: null,
      sawManifestChange: false,
      settled: false,
      ambiguousScope: this.terminalUncertainCwds.has(`${projectId}::${sessionId}`) ||
        /(?:--prefix|--cwd|--workspace|-w(?:\s|=)|&&|[;|])/.test(command),
    });
    entry.record.state = 'changes-detected';
    entry.record.error = null;
    // Cancel any debounced auto-sync so we don't duplicate the user's terminal command
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    entry.record.waitingReason = `Terminal package command detected (${entry.terminalInstallCommand}). Reconciling after completion.`;
    this.emitSnapshot();
  }

  public async notifyTerminalInstallCompleted(
    projectId: string,
    _workspaceRoot: string,
    files: ProjectFile[],
    exitCode: number | null,
    sessionId = 'default',
  ): Promise<void> {
    const key = `${projectId}::${sessionId}`;
    const operation = this.activeTerminalCommands.get(key);
    if (!operation) return;
    const releaseStructuredOperation = () => {
      if (exitCode === null || this.activeTerminalCommands.get(key) !== operation) return;
      this.activeTerminalCommands.delete(key);
      if (!this.hasTerminalPackageActivity(projectId)) {
        const target = this.entries.get(makeRecordKey(projectId, operation.targetId));
        if (target?.record.generation === operation.generation) {
          target.terminalInstallActiveUntil = 0;
          target.terminalInstallCommand = null;
        }
      }
    };
    if (operation.ambiguousScope) {
      releaseStructuredOperation();
      const record = this.entries.get(makeRecordKey(projectId, operation.targetId));
      if (record) record.record.waitingReason = 'Terminal cwd or workspace flags are ambiguous. Close the session and use Sync Now to verify the target.';
      this.emitSnapshot();
      return;
    }
    const cleanRoot = operation.workspaceRoot;
    const targetId = operation.targetId;
    const entry = this.entries.get(makeRecordKey(projectId, targetId));
    if (!entry || entry.record.generation !== operation.generation) {
      releaseStructuredOperation();
      return;
    }
    const ctx = this.contexts.get(projectId);
    const snap = buildNodeDependencySnapshot({
      files,
      workspaceRoot: cleanRoot,
      targetId,
      extraDependencies: ctx?.dependencies,
    });
    const revision = entry.record.observedRevision;
    const current = () => this.activeTerminalCommands.get(key) === operation &&
      entry.record.generation === operation.generation && entry.record.observedRevision === revision &&
      this.activeProjectId === projectId;
    const check = exitCode === null || exitCode === 0
      ? await ctx?.node?.verifyInstalled(cleanRoot, files, ctx.dependencies, ctx.projectType).catch(() => null)
      : null;
    const canPublish = current();
    // A prompt is not a process exit. Keep the interactive ownership barrier
    // until an explicit interrupt/close; output cannot unlock automatic writes.
    releaseStructuredOperation();
    if (!canPublish) {
      this.emitSnapshot();
      return;
    }
    const sibling = Array.from(this.activeTerminalCommands.values()).some((op) => op !== operation && op.projectId === projectId);
    if (!sibling && exitCode !== null) {
      entry.terminalInstallActiveUntil = 0;
      entry.terminalInstallCommand = null;
    }
    if (check?.installed && snap.valid && !sibling && entry.record.observedSnapshot?.valid &&
        entry.record.observedSnapshot.manifestHash === snap.manifestHash) {
      entry.record.installedSnapshot = snap;
      entry.record.pendingSnapshot = null;
      entry.record.observedRevision += 1;
      entry.record.installedRevision = entry.record.observedRevision;
      entry.record.pendingRevision = null;
      entry.record.diff = null;
      entry.record.state = 'up-to-date';
      entry.record.error = null;
      entry.record.waitingReason = null;
      entry.record.lastInstalledAt = Date.now();
      entry.selfWriteUntil = Date.now() + SELF_WRITE_ECHO_WINDOW_MS;
      entry.selfWriteManifestHash = snap.manifestHash;
      this.appendLog(entry, exitCode === null
        ? 'Runtime dependency graph verified; interactive command exit status remains unknown.'
        : 'Process exited 0 and runtime dependency graph verified (no duplicate install run).');
    } else if (exitCode !== null && exitCode !== 0) {
      entry.record.state = 'failed';
      entry.record.error = `Terminal package command failed with exit code ${exitCode}.`;
      entry.record.waitingReason = null;
    } else {
      entry.record.state = entry.record.observedSnapshot?.valid ? 'changes-detected' : 'failed';
      entry.record.waitingReason = check?.reason || 'Terminal result unverified; click Sync Now.';
    }
    this.emitSnapshot();
  }

  private getOrCreateEntry(
    projectId: string,
    targetId: string,
    ecosystem: NormalizedDependencySnapshot['ecosystem'],
    workspaceRoot: string,
    snap: NormalizedDependencySnapshot,
  ): InternalTargetEntry {
    const key = makeRecordKey(projectId, targetId);
    let entry = this.entries.get(key);
    if (!entry) {
      const runtimeId =
        ecosystem === 'python'
          ? 'native:python'
          : ecosystem === 'node'
            ? 'webcontainer'
            : 'unsupported';
      entry = {
        record: {
          key,
          projectId,
          targetId,
          runtimeId,
          ecosystem,
          workspaceRoot,
          packageManager: snap.packageManager,
          packageManagerSource: snap.packageManagerSource,
          state: ecosystem === 'other' || ecosystem === 'unsupported' ? 'unsupported' : 'idle',
          generation: ++this.generationCounter,
          observedRevision: 0,
          installedRevision: 0,
          pendingRevision: null,
          observedSnapshot: snap,
          installedSnapshot: null,
          pendingSnapshot: null,
          diff: null,
          lastOrigin: null,
          progressStage: null,
          waitingReason: null,
          error: snap.unsupportedReason,
          logs: [],
          installCount: 0,
          lastInstalledAt: null,
          lastSyncDurationMs: null,
          lastCheckedAt: Date.now(),
          requiresRestart: false,
          restartState: 'none',
          restartReason: null,
          approval: null,
          reinitConfirmed: false,
          rejectedPythonPackages: [],
          activeScopeLock: false,
        },
        debounceTimer: null,
        abortController: null,
        inFlight: null,
        followUpQueued: false,
        pendingFiles: null,
        pendingOrigin: null,
        selfWriteUntil: 0,
        selfWriteManifestHash: null,
        terminalInstallActiveUntil: 0,
        terminalInstallCommand: null,
        explicitlyApprovedHash: null,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  /**
   * Registers one or more committed workspace file changes (from Monaco save, Auto Save,
   * approved AI patch, package UI, terminal watcher, Git, checkpoint, local import,
   * or file create/rename/delete). Never scans the whole workspace or triggers on keystrokes.
   */
  public notifyFilesChanged(options: {
    projectId: string;
    changedPaths: string[];
    files: ProjectFile[];
    origin: DependencyChangeOrigin;
    context?: DependencySyncContext;
  }): { scheduledTargets: string[]; ignoredPaths: string[]; skippedOrigin: boolean } {
    const { projectId, changedPaths, files, origin } = options;
    if (IGNORED_ORIGINS.has(origin)) {
      return { scheduledTargets: [], ignoredPaths: changedPaths, skippedOrigin: true };
    }
    if (options.context) {
      this.contexts.set(projectId, options.context);
    }
    const ctx = options.context ?? this.contexts.get(projectId);
    if (ctx) ctx.files = files;

    const ignoredPaths: string[] = [];
    const groupedRoots = new Map<string, { ecosystem: NormalizedDependencySnapshot['ecosystem']; workspaceRoot: string; paths: string[] }>();

    for (const rawPath of changedPaths) {
      const clean = normalizeWorkspacePath(rawPath);
      if (!clean || isIgnoredDependencyPath(clean) || !isDependencyManifestPath(clean)) {
        ignoredPaths.push(rawPath);
        continue;
      }
      const resolved = resolveDependencyRootForPath(clean, files);
      if (!resolved) {
        ignoredPaths.push(rawPath);
        continue;
      }
      const gKey = `${resolved.ecosystem}::${resolved.workspaceRoot}`;
      let bucket = groupedRoots.get(gKey);
      if (!bucket) {
        bucket = { ecosystem: resolved.ecosystem, workspaceRoot: resolved.workspaceRoot, paths: [] };
        groupedRoots.set(gKey, bucket);
      }
      bucket.paths.push(clean);
    }

    if (groupedRoots.size === 0) {
      return { scheduledTargets: [], ignoredPaths, skippedOrigin: false };
    }

    const scheduledTargets: string[] = [];
    for (const group of groupedRoots.values()) {
      const targetId =
        group.ecosystem === 'python'
          ? resolvePythonTargetId(group.workspaceRoot)
          : resolveNodeTargetId(group.workspaceRoot);

      const snapshot =
        group.ecosystem === 'python'
          ? buildPythonDependencySnapshot({ files, workspaceRoot: group.workspaceRoot, targetId })
          : buildNodeDependencySnapshot({
              files,
              workspaceRoot: group.workspaceRoot,
              targetId,
              extraDependencies: ctx?.dependencies,
            });

      const entry = this.getOrCreateEntry(projectId, targetId, snapshot.ecosystem, group.workspaceRoot, snapshot);
      const now = Date.now();
      entry.record.ecosystem = snapshot.ecosystem;
      entry.record.packageManager = snapshot.packageManager;
      entry.record.packageManagerSource = snapshot.packageManagerSource;
      entry.record.lastCheckedAt = now;
      entry.record.lastOrigin = origin;

      // Loop prevention 1: ignore lockfile-only echoes written by our own package manager run
      const isLockfileOnlyEvent = group.paths.every((p) => isNodeLockfilePath(p));
      if (
        isLockfileOnlyEvent &&
        now < entry.selfWriteUntil &&
        (!entry.selfWriteManifestHash || entry.selfWriteManifestHash === snapshot.manifestHash)
      ) {
        this.appendLog(entry, 'Ignored package-manager-generated lockfile echo.');
        continue;
      }

      // Loop prevention 2: terminal-initiated package install is currently running.
      // NEVER mark installedSnapshot/up-to-date purely from typed input or mid-command fs events!
      // Wait for explicit exitCode === 0 via notifyTerminalInstallCompleted OR verified filesystem settle.
      if (origin === 'terminal' && Array.from(this.activeTerminalCommands.values()).some((op) => op.projectId === projectId)) {
        entry.record.observedSnapshot = snapshot;
        entry.pendingFiles = files;
        entry.record.observedRevision += 1;
        for (const pending of this.activeTerminalCommands.values()) {
          if (pending.projectId === projectId && pending.targetId === targetId) {
            pending.sawManifestChange = true;
          }
        }
        if (!snapshot.valid) {
          entry.record.state = 'failed';
          entry.record.error = `Invalid manifest syntax: ${redactDependencyMessage(snapshot.parseError || 'Unable to parse manifest.')}`;
          this.appendLog(entry, entry.record.error);
          this.emitSnapshot();
          continue;
        }
        const diffWhileTerm = diffDependencySnapshots(entry.record.installedSnapshot, snapshot);
        if (diffWhileTerm.hasMeaningfulChange) {
          entry.record.pendingSnapshot = snapshot;
          entry.record.pendingRevision = (entry.record.observedRevision += 1);
          entry.record.diff = diffWhileTerm;
          if (entry.record.state === 'up-to-date' || entry.record.state === 'idle') {
            entry.record.state = 'changes-detected';
          }
          entry.record.waitingReason = `Terminal package command in progress (${entry.terminalInstallCommand ?? 'package command'}). Awaiting completion before reconciling.`;
          this.appendLog(entry, `Deferred auto-sync during terminal command (${entry.terminalInstallCommand ?? 'package command'}).`);
        }
        this.emitSnapshot();
        // The filesystem watcher may deliver the manifest after the shell prompt.
        // Verify on either ordering, retaining interactive ownership regardless.
        for (const pending of this.activeTerminalCommands.values()) {
          if (pending.projectId === projectId && pending.targetId === targetId &&
              pending.settled && !pending.sawError) {
            void this.notifyTerminalInstallCompleted(projectId, pending.workspaceRoot, files, null, pending.sessionId);
          }
        }
        continue;
      }

      // Unsupported ecosystem / Bun / Yarn Berry PnP
      if (snapshot.ecosystem === 'other' || snapshot.ecosystem === 'unsupported') {
        entry.record.observedSnapshot = snapshot;
        entry.record.state = 'unsupported';
        entry.record.error = snapshot.unsupportedReason || `Automatic dependency synchronization is not supported for ${group.paths.join(', ')}.`;
        entry.record.waitingReason = null;
        entry.record.progressStage = null;
        this.emitSnapshot();
        continue;
      }

      // Invalid / incomplete manifest: ALWAYS supersede any queued follow-up and report error
      if (!snapshot.valid) {
        if (entry.debounceTimer) {
          clearTimeout(entry.debounceTimer);
          entry.debounceTimer = null;
        }
        entry.followUpQueued = false;
        entry.pendingFiles = files;
        entry.record.observedSnapshot = snapshot;
        entry.record.observedRevision += 1;
        entry.record.pendingSnapshot = snapshot;
        entry.record.pendingRevision = entry.record.observedRevision;
        entry.record.state = 'failed';
        entry.record.error = `Invalid manifest syntax: ${redactDependencyMessage(snapshot.parseError || 'Unable to parse manifest.')}`;
        entry.record.progressStage = 'validating';
        entry.record.waitingReason = 'Fix manifest syntax error and save again to synchronize dependencies.';
        this.appendLog(entry, entry.record.error);
        this.emitSnapshot();
        continue;
      }

      const baseline = entry.record.installedSnapshot;
      const diff = diffDependencySnapshots(baseline, snapshot);
      entry.record.observedSnapshot = snapshot;
      entry.record.observedRevision += 1;
      entry.record.diff = diff;

      // Semantic no-op (whitespace, formatting, property order, description, unrelated metadata)
      if (!diff.hasMeaningfulChange && !entry.inFlight) {
        if (entry.record.state !== 'synchronizing' && entry.record.state !== 'queued' &&
            entry.record.state !== 'cancelled' && entry.record.state !== 'failed' &&
            !Array.from(this.activeTerminalCommands.values()).some((op) => op.projectId === projectId)) {
          entry.record.state = baseline ? 'up-to-date' : entry.record.state;
          entry.record.error = null;
          entry.record.waitingReason = null;
          entry.record.pendingSnapshot = null;
          entry.record.pendingRevision = null;
        }
        continue;
      }

      // Store pending revision & snapshot separately from installed snapshot
      entry.record.pendingSnapshot = snapshot;
      entry.record.pendingRevision = entry.record.observedRevision;
      entry.pendingFiles = files;
      entry.pendingOrigin = origin;
      entry.record.error = null;

      // Check settings / manual mode / stopped target
      const syncSettings = runtimeExecutionSettingsStore.resolveEffectiveDependencySync(projectId);
      const startupMode = runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId).effectiveMode;
      const targetStopped = Boolean(ctx?.isTargetStopped?.(targetId));

      // If currently synchronizing, preserve newest revision for one bounded follow-up pass
      if (entry.inFlight) {
        entry.followUpQueued = true;
        entry.record.waitingReason = 'New changes saved during active installation; will reconcile once current install finishes.';
        this.appendLog(entry, 'Queued newest manifest revision behind active installation.');
        scheduledTargets.push(targetId);
        this.emitSnapshot();
        continue;
      }

      if (!syncSettings.effectiveAutoSync) {
        entry.record.state = 'changes-detected';
        entry.record.waitingReason = syncSettings.reason;
        this.emitSnapshot();
        continue;
      }

      if (startupMode === 'manual' && origin !== 'manual' && origin !== 'package-ui') {
        entry.record.state = 'changes-detected';
        entry.record.waitingReason = 'Manual startup mode is active. Click Sync Now to install updated dependencies.';
        this.emitSnapshot();
        continue;
      }

      if (targetStopped && origin !== 'manual' && origin !== 'package-ui') {
        entry.record.state = 'changes-detected';
        entry.record.waitingReason = 'Target runtime is stopped. Click Sync Now to install dependencies.';
        this.emitSnapshot();
        continue;
      }

      entry.record.state = 'changes-detected';
      entry.record.waitingReason = `Waiting ${syncSettings.delayMs}ms for edits to settle before synchronizing.`;
      this.scheduleDebouncedSync(projectId, targetId, syncSettings.delayMs);
      scheduledTargets.push(targetId);
    }

    this.emitSnapshot();
    return { scheduledTargets, ignoredPaths, skippedOrigin: false };
  }

  private scheduleDebouncedSync(projectId: string, targetId: string, delayMs: number): void {
    const entry = this.entries.get(makeRecordKey(projectId, targetId));
    if (!entry) return;
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      const files = entry.pendingFiles ?? this.contexts.get(projectId)?.files ?? [];
      void this.reconcileTarget({
        projectId,
        targetId,
        files,
        origin: entry.pendingOrigin ?? 'monaco-save',
        explicitUser: false,
      });
    }, Math.max(0, delayMs));
  }

  /**
   * Explicit manual sync entry point (Sync Now button, Command Palette, Retry).
   */
  public async syncNow(options: {
    projectId: string;
    targetId?: string;
    files?: ProjectFile[];
    approveTrust?: boolean;
    confirmReinit?: boolean;
    context?: DependencySyncContext;
  }): Promise<DependencyTargetSyncRecord[]> {
    if (options.context) {
      this.contexts.set(options.projectId, options.context);
    }
    const ctx = options.context ?? this.contexts.get(options.projectId);
    const files = options.files ?? ctx?.files ?? [];

    const targetIds: string[] = [];
    if (options.targetId) {
      targetIds.push(options.targetId);
    } else {
      const existing = this.getProjectRecords(options.projectId);
      if (existing.length > 0) {
        for (const rec of existing) targetIds.push(rec.targetId);
      } else {
        const plan = buildProjectExecutionPlan({
          projectId: options.projectId,
          generation: 1,
          files,
          dependencies: ctx?.dependencies,
          projectType: ctx?.projectType,
        });
        for (const t of plan.targets) {
          if (t.runtimeId === 'webcontainer') {
            targetIds.push(t.targetId);
          } else if (t.runtimeId === 'native:python') {
            targetIds.push(t.targetId);
          }
        }
        if (targetIds.length === 0 && files.some((f) => normalizeWorkspacePath(f.path).toLowerCase() === 'package.json')) {
          targetIds.push('wc:root');
        }
      }
    }

    const results: DependencyTargetSyncRecord[] = [];
    for (const tid of targetIds) {
      const isPython = tid.startsWith('native:python:');
      const root = isPython ? tid.slice('native:python:'.length) : tid.startsWith('wc:') ? tid.slice('wc:'.length) : '';
      const normalizedRoot = root === 'root' ? '' : root;
      const snap = isPython
        ? buildPythonDependencySnapshot({ files, workspaceRoot: normalizedRoot, targetId: tid })
        : buildNodeDependencySnapshot({
            files,
            workspaceRoot: normalizedRoot,
            targetId: tid,
            extraDependencies: ctx?.dependencies,
          });
      const entry = this.getOrCreateEntry(options.projectId, tid, snap.ecosystem, normalizedRoot, snap);
      if (options.approveTrust) {
        entry.explicitlyApprovedHash = snap.fingerprint;
      }
      if (options.confirmReinit) {
        entry.record.reinitConfirmed = true;
      }
      if (entry.debounceTimer) {
        clearTimeout(entry.debounceTimer);
        entry.debounceTimer = null;
      }
      entry.pendingFiles = files;
      entry.pendingOrigin = 'manual';
      const res = await this.reconcileTarget({
        projectId: options.projectId,
        targetId: tid,
        files,
        origin: 'manual',
        explicitUser: true,
        approveTrust: options.approveTrust,
        confirmReinit: options.confirmReinit,
      });
      results.push(res);
    }
    return results;
  }

  public cancelTarget(projectId: string, targetId?: string): void {
    for (const entry of this.entries.values()) {
      if (entry.record.projectId !== projectId) continue;
      if (targetId && entry.record.targetId !== targetId) continue;
      if (entry.debounceTimer) {
        clearTimeout(entry.debounceTimer);
        entry.debounceTimer = null;
      }
      entry.followUpQueued = false;
      if (entry.abortController) {
        entry.abortController.abort();
        entry.abortController = null;
      }
      if (
        entry.record.state === 'changes-detected' ||
        entry.record.state === 'queued' ||
        entry.record.state === 'validating' ||
        entry.record.state === 'synchronizing'
      ) {
        entry.record.state = 'cancelled';
        entry.record.progressStage = null;
        entry.record.waitingReason = 'Dependency synchronization cancelled by user.';
        this.appendLog(entry, 'Cancelled dependency synchronization.');
      }
    }
    this.emitSnapshot();
  }

  private evaluateTrustPolicy(
    ctx: DependencySyncContext,
    files: ProjectFile[],
  ): AutoExecutionPolicy {
    if (ctx.evaluateTrust) {
      return ctx.evaluateTrust(ctx.projectId, files);
    }
    const synced = runtimeTrustRegistry.syncProjectTrust({
      projectId: ctx.projectId,
      recordTrustLevel: ctx.trustLevel,
      source: ctx.importSource?.repoFullName,
      sourceRevision: ctx.importSource?.commitSha,
      files,
    });
    return evaluateAutoExecutionPolicy({
      files,
      trustLevel: synced.level,
      userConsented: synced.userConsented,
      expectedSourceRevision: ctx.importSource?.commitSha,
      consentedSourceRevision: synced.sourceRevision,
      expectedExecutionConfigHash: computeExecutionConfigHash(files),
      consentedExecutionConfigHash: synced.executionConfigHash,
    });
  }

  private async reconcileTarget(options: {
    projectId: string;
    targetId: string;
    files: ProjectFile[];
    origin: DependencyChangeOrigin;
    explicitUser: boolean;
    approveTrust?: boolean;
    confirmReinit?: boolean;
  }): Promise<DependencyTargetSyncRecord> {
    const { projectId, targetId } = options;
    const isPython = targetId.startsWith('native:python:');
    const rawRoot = isPython
      ? targetId.slice('native:python:'.length)
      : targetId.startsWith('wc:')
        ? targetId.slice('wc:'.length)
        : '';
    const workspaceRoot = rawRoot === 'root' ? '' : rawRoot;
    const ctx = this.contexts.get(projectId);

    const initialSnap = isPython
      ? buildPythonDependencySnapshot({ files: options.files, workspaceRoot, targetId })
      : buildNodeDependencySnapshot({
          files: options.files,
          workspaceRoot,
          targetId,
          extraDependencies: ctx?.dependencies,
        });
    const entry = this.getOrCreateEntry(projectId, targetId, initialSnap.ecosystem, workspaceRoot, initialSnap);
    if (!isPython && Array.from(this.activeTerminalCommands.values()).some((op) => op.projectId === projectId)) {
      entry.record.waitingReason = 'Waiting for terminal package activity to finish; interrupt or close that session before syncing.';
      this.emitSnapshot();
      return cloneRecord(entry.record);
    }
    if (!options.explicitUser && (ctx?.isTargetStopped?.(targetId) ||
        !runtimeExecutionSettingsStore.resolveEffectiveDependencySync(projectId).effectiveAutoSync ||
        runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId).effectiveMode === 'manual')) {
      entry.record.state = 'changes-detected';
      this.emitSnapshot();
      return cloneRecord(entry.record);
    }

    // If an install is already in flight, queue one bounded follow-up pass
    if (entry.inFlight) {
      entry.pendingFiles = options.files;
      entry.pendingOrigin = options.origin;
      entry.followUpQueued = true;
      return cloneRecord(entry.record);
    }

    const startGen = entry.record.generation;
    const abortController = new AbortController();
    entry.abortController = abortController;

    const run = async (): Promise<DependencyTargetSyncRecord> => {
      const t0 = Date.now();
      entry.record.state = 'validating';
      entry.record.progressStage = 'Validating manifest and trust policy';
      entry.record.waitingReason = null;
      entry.record.error = null;
      entry.record.approval = null;
      this.emitSnapshot();

      const activeFiles = entry.pendingFiles ?? options.files;
      const snap = isPython
        ? buildPythonDependencySnapshot({ files: activeFiles, workspaceRoot, targetId })
        : buildNodeDependencySnapshot({
            files: activeFiles,
            workspaceRoot,
            targetId,
            extraDependencies: ctx?.dependencies,
          });
      entry.record.observedSnapshot = snap;
      entry.record.ecosystem = snap.ecosystem;
      entry.record.packageManager = snap.packageManager;
      entry.record.packageManagerSource = snap.packageManagerSource;

      // Project switched / stale generation guard
      if (this.activeProjectId && this.activeProjectId !== projectId) {
        entry.record.state = 'cancelled';
        entry.record.waitingReason = 'Project switched before synchronization started.';
        return cloneRecord(entry.record);
      }
      if (abortController.signal.aborted || entry.record.generation !== startGen) {
        entry.record.state = 'cancelled';
        entry.record.progressStage = null;
        return cloneRecord(entry.record);
      }

      if (snap.ecosystem === 'other' || snap.ecosystem === 'unsupported') {
        entry.record.state = 'unsupported';
        entry.record.progressStage = null;
        entry.record.error = snap.unsupportedReason || 'Runtime dependency synchronization is unsupported for this manifest.';
        this.emitSnapshot();
        return cloneRecord(entry.record);
      }

      if (!snap.valid) {
        entry.record.state = 'failed';
        entry.record.progressStage = null;
        entry.record.error = `Invalid manifest syntax: ${redactDependencyMessage(snap.parseError || 'Malformed manifest')}`;
        this.appendLog(entry, entry.record.error);
        this.emitSnapshot();
        return cloneRecord(entry.record);
      }

      const diff = diffDependencySnapshots(entry.record.installedSnapshot, snap);
      entry.record.diff = diff;

      // Trust & execution policy check
      if (ctx) {
        const trustPolicy = this.evaluateTrustPolicy(ctx, activeFiles);
        const approvalGranted =
          options.approveTrust || entry.explicitlyApprovedHash === snap.fingerprint;
        const hasRiskyNewBehavior =
          !trustPolicy.canAutoInstall ||
          (trustPolicy.trustLevel === 'untrusted' && (diff.addedLifecycleScripts.length > 0 || diff.externalSourcesAdded.length > 0));

        if (hasRiskyNewBehavior && !approvalGranted) {
          entry.record.state = 'awaiting-approval';
          entry.record.progressStage = null;
          entry.record.waitingReason = trustPolicy.reason || 'Approval required before executing dependency installation.';
          entry.record.approval = {
            reason: entry.record.waitingReason,
            addedLifecycleScripts: diff.addedLifecycleScripts,
            externalSourcesAdded: diff.externalSourcesAdded,
            trustRequired: !trustPolicy.canAutoInstall,
            reinitRequired: false,
          };
          this.appendLog(entry, `Paused awaiting approval: ${entry.record.waitingReason}`);
          this.emitSnapshot();
          return cloneRecord(entry.record);
        }

        // Even on trusted projects, warn & require approval when newly added lifecycle scripts or external sources arrive via auto-sync
        if (
          !options.explicitUser &&
          !approvalGranted &&
          (diff.addedLifecycleScripts.length > 0 || diff.externalSourcesAdded.length > 0)
        ) {
          const reasons: string[] = [];
          if (diff.addedLifecycleScripts.length > 0) {
            reasons.push(`new install lifecycle script(s): ${diff.addedLifecycleScripts.map((s) => s.scriptName).join(', ')}`);
          }
          if (diff.externalSourcesAdded.length > 0) {
            reasons.push(`external dependency source(s): ${diff.externalSourcesAdded.map((e) => e.name).join(', ')}`);
          }
          const msg = `Review required for ${reasons.join(' and ')} before automatic installation.`;
          entry.record.state = 'awaiting-approval';
          entry.record.progressStage = null;
          entry.record.waitingReason = msg;
          entry.record.approval = {
            reason: msg,
            addedLifecycleScripts: diff.addedLifecycleScripts,
            externalSourcesAdded: diff.externalSourcesAdded,
            trustRequired: false,
            reinitRequired: false,
          };
          this.appendLog(entry, msg);
          this.emitSnapshot();
          return cloneRecord(entry.record);
        }
      }

      // Offline check
      const online = ctx?.isOnline ? ctx.isOnline() : defaultIsOnline();
      if (!online && snap.ecosystem === 'node') {
        entry.record.state = 'offline';
        entry.record.progressStage = null;
        entry.record.waitingReason = 'Offline: cannot fetch packages right now. Reconnect and click Retry.';
        this.emitSnapshot();
        return cloneRecord(entry.record);
      }

      // Python branch
      if (snap.ecosystem === 'python') {
        return this.reconcilePythonTarget(entry, snap, diff, activeFiles, ctx, options, t0, abortController.signal);
      }

      // Node branch
      return this.reconcileNodeTarget(entry, snap, diff, activeFiles, ctx, options, t0, abortController.signal);
    };

    const p = run().catch((error: unknown) => {
      if (entry.record.generation === startGen && !abortController.signal.aborted) {
        entry.record.state = 'failed';
        entry.record.error = redactDependencyMessage(error instanceof Error ? error.message : String(error));
        entry.record.progressStage = null;
      }
      return cloneRecord(entry.record);
    }).finally(() => {
      if (entry.inFlight === p) {
        entry.inFlight = null;
      }
      if (entry.abortController === abortController) {
        entry.abortController = null;
      }
      this.emitSnapshot();
      // Bounded follow-up reconciliation if a newer manifest revision arrived mid-install
      if (entry.followUpQueued && !abortController.signal.aborted && (!this.activeProjectId || this.activeProjectId === projectId)) {
        entry.followUpQueued = false;
        const newestFiles = entry.pendingFiles ?? this.contexts.get(projectId)?.files ?? options.files;
        const newestOrigin = entry.pendingOrigin ?? 'monaco-save';
        void this.reconcileTarget({
          projectId,
          targetId,
          files: newestFiles,
          origin: newestOrigin,
          explicitUser: false,
        });
      }
    });

    entry.inFlight = p;
    return p;
  }

  private async reconcileNodeTarget(
    entry: InternalTargetEntry,
    snap: NormalizedDependencySnapshot,
    diff: DependencySnapshotDiff,
    files: ProjectFile[],
    ctx: DependencySyncContext | undefined,
    options: { projectId: string; targetId: string; explicitUser: boolean; approveTrust?: boolean },
    startedAt: number,
    signal: AbortSignal,
  ): Promise<DependencyTargetSyncRecord> {
    const node = ctx?.node;
    if (!node) {
      entry.record.state = 'unsupported';
      entry.record.progressStage = null;
      entry.record.error = 'WebContainer runtime driver is unavailable.';
      return cloneRecord(entry.record);
    }

    const syncSettings = runtimeExecutionSettingsStore.resolveEffectiveDependencySync(options.projectId);
    const scopeRoot = snap.workspaceRoot;
    const revision = entry.record.observedRevision;
    const generation = entry.record.generation;
    const current = () => !signal.aborted && generation === entry.record.generation &&
      this.activeProjectId === options.projectId && node.getActiveProjectId() === options.projectId &&
      revision === entry.record.observedRevision && entry.record.observedSnapshot?.valid === true;

    entry.record.state = 'queued';
    entry.record.progressStage = 'Waiting for workspace install lock';
    this.emitSnapshot();

    return this.withScopeLock(options.projectId, 'node', scopeRoot, async () => {
      if (!current()) return cloneRecord(entry.record);
      if (Array.from(this.activeTerminalCommands.values()).some((op) => op.projectId === options.projectId)) {
        entry.record.state = 'changes-detected';
        entry.record.waitingReason = 'Terminal installation owns the workspace; automatic install deferred.';
        return cloneRecord(entry.record);
      }
      if (signal.aborted || (this.activeProjectId && this.activeProjectId !== options.projectId)) {
        entry.record.state = 'cancelled';
        entry.record.progressStage = null;
        return cloneRecord(entry.record);
      }

      if (!node.isBooted()) {
        entry.record.state = 'changes-detected';
        entry.record.progressStage = null;
        entry.record.waitingReason = 'Runtime is not booted yet. Start the runtime or click Sync Now.';
        return cloneRecord(entry.record);
      }

      // Sync relevant manifest and lockfile contents into container filesystem before install
      const filesToSync = files
        .filter((f) => {
          const clean = normalizeWorkspacePath(f.path);
          if (!isDependencyManifestPath(clean)) return false;
          if (!scopeRoot) return true;
          return clean.startsWith(`${scopeRoot}/`);
        })
        .map((f) => ({ path: normalizeWorkspacePath(f.path), content: f.content || '' }));

      entry.record.state = 'synchronizing';
      entry.record.progressStage = 'Syncing manifests to runtime filesystem';
      this.emitSnapshot();

      await node.syncManifestFiles(options.projectId, filesToSync);
      await node.flushFileSync();
      if (!current()) return cloneRecord(entry.record);

      if (signal.aborted || (this.activeProjectId && this.activeProjectId !== options.projectId)) {
        entry.record.state = 'cancelled';
        entry.record.progressStage = null;
        return cloneRecord(entry.record);
      }

      // Never assume a stored fingerprint proves dependencies exist in a newly booted runtime
      const verification = await node.verifyInstalled(
        scopeRoot,
        files,
        ctx?.dependencies,
        ctx?.projectType,
      );
      if (!current()) return cloneRecord(entry.record);
      if (
        !options.explicitUser &&
        !verification.installed &&
        !diff.hasMeaningfulChange &&
        entry.record.installedSnapshot
      ) {
        // node_modules missing even though snapshot matched — must install!
        this.appendLog(entry, `Reinstalling because runtime check reported: ${verification.reason}`);
      } else if (
        verification.installed
      ) {
        entry.record.installedSnapshot = snap;
        entry.record.installedRevision = revision;
        entry.record.state = 'up-to-date';
        entry.record.progressStage = null;
        entry.record.pendingSnapshot = null;
        entry.record.pendingRevision = null;
        return cloneRecord(entry.record);
      }

      const pm = snap.packageManager === 'pnpm' || snap.packageManager === 'yarn' ? snap.packageManager : 'npm';
      const args = getPackageManagerInstallArgs(pm, snap.packageManagerVersion);
      const cwd = scopeRoot ? `/${scopeRoot}` : '/';
      const trustPolicy = ctx ? this.evaluateTrustPolicy(ctx, files) : null;
      const ignoreScripts = Boolean(trustPolicy?.useIgnoreScripts && !options.approveTrust);

      entry.record.progressStage = `Running ${pm} ${args.join(' ')}`;
      entry.selfWriteUntil = Date.now() + SELF_WRITE_ECHO_WINDOW_MS;
      entry.selfWriteManifestHash = snap.manifestHash;
      this.appendLog(entry, `Starting ${pm} ${args.join(' ')} in ${cwd}...`);
      this.emitSnapshot();

      const installResult = await node.installDependencies({
        command: pm,
        args,
        cwd,
        ignoreScripts,
        signal,
        onOutput: (chunk) => {
          for (const line of chunk.split(/\r?\n/)) {
            if (line.trim()) this.appendLog(entry, line);
          }
        },
      });
      entry.record.installCount += 1;
      if (!current()) return cloneRecord(entry.record);

      if (signal.aborted || (this.activeProjectId && this.activeProjectId !== options.projectId)) {
        entry.record.state = 'cancelled';
        entry.record.progressStage = null;
        entry.record.waitingReason = 'Synchronization cancelled or superseded by project switch.';
        return cloneRecord(entry.record);
      }

      if (!installResult.ok || installResult.exitCode !== 0) {
        const errText = redactDependencyMessage(installResult.error || `${pm} install exited with code ${installResult.exitCode}`);
        const isOfflineErr = /\b(EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network|offline)\b/i.test(errText);
        entry.record.state = isOfflineErr && ctx?.isOnline && !ctx.isOnline() ? 'offline' : 'failed';
        entry.record.progressStage = null;
        entry.record.error = errText;
        entry.record.waitingReason = 'Fix the reported package issue or retry synchronization.';
        this.appendLog(entry, `Install failed: ${errText}`);
        this.notifyUser(ctx, 'error', `Dependency sync failed (${cwd}): ${errText}`);
        return cloneRecord(entry.record);
      }

      // Guard against stale completion: if a newer manifest revision (or invalid edit) arrived during install,
      // DO NOT mark this old revision as up-to-date!
      if (entry.record.observedSnapshot && !entry.record.observedSnapshot.valid) {
        entry.record.installedSnapshot = snap;
        entry.record.installCount += 1;
        entry.record.lastInstalledAt = Date.now();
        entry.record.state = 'failed';
        entry.record.progressStage = null;
        entry.record.error = `Invalid manifest syntax: ${redactDependencyMessage(entry.record.observedSnapshot.parseError || 'Unable to parse manifest.')}`;
        entry.record.waitingReason = 'Fix manifest syntax error and save again to synchronize dependencies.';
        this.appendLog(entry, 'Previous install finished, but newer manifest is invalid; not marked synchronized.');
        return cloneRecord(entry.record);
      }
      const afterInstall = await node.verifyInstalled(scopeRoot, files, ctx?.dependencies, ctx?.projectType);
      if (!current()) return cloneRecord(entry.record);
      if (!afterInstall.installed) {
        entry.record.state = 'failed';
        entry.record.error = `Process completed but dependency graph is unverified: ${afterInstall.reason}`;
        entry.record.progressStage = null;
        entry.record.waitingReason = 'Check package resolution and retry.';
        return cloneRecord(entry.record);
      }
      const installedRev = revision;
      const latestObservedRev = entry.record.observedRevision;
      const isStaleCompletion = entry.followUpQueued || latestObservedRev > installedRev;

      entry.record.lastInstalledAt = Date.now();
      entry.record.lastSyncDurationMs = Math.max(0, Date.now() - startedAt);
      entry.selfWriteUntil = Date.now() + SELF_WRITE_ECHO_WINDOW_MS;
      entry.selfWriteManifestHash = snap.manifestHash;

      node.recordInstallComplete(afterInstall.fingerprint);
      entry.record.installedSnapshot = snap;
      entry.record.installedRevision = installedRev;

      if (isStaleCompletion) {
        entry.record.state = 'queued';
        entry.record.progressStage = 'Reconciling newer manifest changes';
        this.appendLog(entry, 'Install completed, newer changes queued for follow-up reconciliation.');
        return cloneRecord(entry.record);
      }

      entry.record.pendingSnapshot = null;
      entry.record.pendingRevision = null;
      entry.record.error = null;
      entry.record.waitingReason = null;
      entry.record.progressStage = null;
      entry.record.state = 'up-to-date';
      this.appendLog(entry, `Dependencies synchronized in ${entry.record.lastSyncDurationMs}ms.`);

      // Server restart decision (never reboots WebContainer; never resurrects stopped target)
      const restartEval = shouldRestartDevServerForDiff(diff);
      entry.record.requiresRestart = restartEval.shouldRestart;
      entry.record.restartReason = restartEval.reason;

      const isRunning = node.isTargetServerRunning(options.targetId, options.projectId);
      const explicitlyStopped = node.isTargetExplicitlyStopped(options.projectId, options.targetId);

      if (restartEval.shouldRestart && isRunning && !explicitlyStopped) {
        if (!syncSettings.restartOnChange) {
          entry.record.restartState = 'skipped-setting';
          this.appendLog(entry, 'Server restart recommended, skipped due to settings.');
        } else {
          entry.record.restartState = 'restarting';
          this.emitSnapshot();
          const restartRes = await node.restartTargetServer(options.targetId, options.projectId);
          if (restartRes.ok) {
            entry.record.restartState = 'restarted';
            this.appendLog(entry, `Restarted target dev server (${options.targetId}).`);
          } else {
            entry.record.restartState = 'failed';
            this.appendLog(entry, `Dependencies synced, dev server restart failed: ${redactDependencyMessage(restartRes.error || 'unknown error')}`);
          }
        }
      } else if (restartEval.shouldRestart && explicitlyStopped) {
        entry.record.restartState = 'skipped-stopped';
      } else {
        entry.record.restartState = 'none';
      }

      this.notifyUser(
        ctx,
        'success',
        entry.record.restartState === 'restarted'
          ? 'Dependencies synchronized and target server restarted.'
          : 'Dependencies synchronized.',
      );

      return cloneRecord(entry.record);
    });
  }

  private async reconcilePythonTarget(
    entry: InternalTargetEntry,
    snap: NormalizedDependencySnapshot,
    diff: DependencySnapshotDiff,
    files: ProjectFile[],
    ctx: DependencySyncContext | undefined,
    options: { projectId: string; targetId: string; explicitUser: boolean; confirmReinit?: boolean },
    startedAt: number,
    signal: AbortSignal,
  ): Promise<DependencyTargetSyncRecord> {
    const py = ctx?.python;
    if (!py) {
      entry.record.state = 'unsupported';
      entry.record.progressStage = null;
      entry.record.error = 'Pyodide runtime driver is unavailable.';
      return cloneRecord(entry.record);
    }

    const allDeps = Object.values(snap.pythonDeps);
    const rejected = allDeps
      .filter((d) => d.status !== 'prebuilt')
      .map((d) => ({ name: d.name, status: d.status, reason: d.reason }));
    entry.record.rejectedPythonPackages = rejected;

    if (!py.isTargetReady(options.projectId, options.targetId)) {
      entry.record.state = 'changes-detected';
      entry.record.progressStage = null;
      entry.record.waitingReason = 'Python runtime is not active yet. Start Python or click Sync Now.';
      return cloneRecord(entry.record);
    }

    // If packages were removed or version changed, require explicit confirmation before resetting worker state
    if (diff.requiresRuntimeReinit && !options.confirmReinit && !entry.record.reinitConfirmed) {
      entry.record.state = 'awaiting-approval';
      entry.record.progressStage = null;
      entry.record.waitingReason =
        'Removing or changing Python packages requires resetting the Pyodide worker (active console variables will be cleared). Confirm to continue.';
      entry.record.approval = {
        reason: entry.record.waitingReason,
        addedLifecycleScripts: [],
        externalSourcesAdded: [],
        trustRequired: false,
        reinitRequired: true,
      };
      this.emitSnapshot();
      return cloneRecord(entry.record);
    }

    const scopeRoot = snap.workspaceRoot;
    const revision = entry.record.observedRevision;
    const generation = entry.record.generation;
    const current = () => !signal.aborted && generation === entry.record.generation &&
      this.activeProjectId === options.projectId && revision === entry.record.observedRevision &&
      entry.record.observedSnapshot?.valid === true;
    entry.record.state = 'queued';
    entry.record.progressStage = 'Waiting for Python package lock';
    this.emitSnapshot();

    return this.withScopeLock(options.projectId, 'python', scopeRoot, async () => {
      if (!current()) return cloneRecord(entry.record);
      if (signal.aborted || (this.activeProjectId && this.activeProjectId !== options.projectId)) {
        entry.record.state = 'cancelled';
        entry.record.progressStage = null;
        return cloneRecord(entry.record);
      }

      entry.record.state = 'synchronizing';
      entry.record.progressStage = 'Synchronizing Pyodide packages';
      this.emitSnapshot();

      await py.syncTargetFiles(options.projectId, options.targetId, files);
      if (!current()) return cloneRecord(entry.record);

      if (diff.requiresRuntimeReinit && (options.confirmReinit || entry.record.reinitConfirmed)) {
        entry.record.reinitConfirmed = false;
        this.appendLog(entry, 'Resetting Pyodide worker to apply removed/changed packages...');
        await py.resetTarget(options.projectId, options.targetId, files);
        if (!current()) return cloneRecord(entry.record);
      }

      const prebuiltNames = allDeps
        .filter((d) => d.status === 'prebuilt')
        .map((d) => d.normalizedName);

      if (prebuiltNames.length > 0) {
        const res = await py.installPackages(
          options.projectId,
          options.targetId,
          prebuiltNames,
          (line) => this.appendLog(entry, line),
        );
        if (!current()) return cloneRecord(entry.record);
        entry.record.rejectedPythonPackages = [
          ...rejected,
          ...res.rejected.filter((r) => !rejected.some((prev) => prev.name === r.name)),
        ];
        if (res.errors.length > 0) {
          const msg = res.errors.map((e) => `${e.name}: ${e.message}`).join('; ');
          entry.record.state = 'failed';
          entry.record.progressStage = null;
          entry.record.error = redactDependencyMessage(msg);
          this.appendLog(entry, `Python sync failed: ${entry.record.error}`);
          return cloneRecord(entry.record);
        }
        entry.record.installCount += res.installed.length > 0 ? 1 : 0;
      }

      const loaded = await py.getLoadedPackages(options.projectId, options.targetId);
      if (!current()) return cloneRecord(entry.record);
      if (prebuiltNames.some((name) => !loaded.includes(name))) {
        entry.record.state = 'failed';
        entry.record.error = 'Pyodide did not confirm the requested loaded packages.';
        entry.record.progressStage = null;
        return cloneRecord(entry.record);
      }
      entry.record.installedSnapshot = snap;
      entry.record.installedRevision = revision;
      entry.record.pendingSnapshot = null;
      entry.record.pendingRevision = null;
      entry.record.lastInstalledAt = Date.now();
      entry.record.lastSyncDurationMs = Math.max(0, Date.now() - startedAt);
      entry.record.progressStage = null;
      entry.record.error =
        rejected.length > 0
          ? `Unsupported requirements skipped: ${rejected.map((r) => `${r.name} (${r.status})`).join(', ')}`
          : null;
      entry.record.waitingReason = null;
      entry.record.state = entry.record.rejectedPythonPackages.length > 0 ? 'unsupported' : 'up-to-date';
      this.appendLog(
        entry,
        rejected.length > 0
          ? `Python sync finished with ${rejected.length} unsupported requirement(s).`
          : `Python dependencies synchronized in ${entry.record.lastSyncDurationMs}ms.`,
      );
      return cloneRecord(entry.record);
    });
  }

  /** Test/cleanup helper to reset a project's sync tracking state. */
  public clearProject(projectId: string): void {
    for (const [key, entry] of Array.from(this.entries.entries())) {
      if (entry.record.projectId === projectId) {
        if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
        if (entry.abortController) entry.abortController.abort();
        this.entries.delete(key);
      }
    }
    this.contexts.delete(projectId);
    for (const key of Array.from(this.terminalLineBuffers.keys())) {
      if (key.startsWith(`${projectId}::`)) this.terminalLineBuffers.delete(key);
    }
    for (const key of this.terminalUncertainCwds) {
      if (key.startsWith(`${projectId}::`)) this.terminalUncertainCwds.delete(key);
    }
    for (const key of Array.from(this.activeTerminalCommands.keys())) {
      if (key.startsWith(`${projectId}::`)) this.activeTerminalCommands.delete(key);
    }
    if (this.activeProjectId === projectId) {
      this.activeProjectId = null;
    }
    this.emitSnapshot();
  }
}

export const dependencySyncCoordinator = new DependencySyncCoordinator();

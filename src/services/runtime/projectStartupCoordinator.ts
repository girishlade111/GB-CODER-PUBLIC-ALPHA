/**
 * Authoritative Project-Aware Multi-Runtime Startup & Lifecycle Coordinator (FEATURE-010 + FEATURE-011).
 *
 * Single idempotent orchestrator for automatic and manual multi-runtime startup,
 * resource-aware scheduling, independent per-target lifecycles, idle cleanup,
 * and project isolation. Reuses existing services (webcontainerService,
 * devServerManager, nativeRuntimeManager, runtimeTrustRegistry,
 * runtimePreferencesStore, runtimeExecutionSettingsStore, detectFramework,
 * detectProjectCommands, buildProjectExecutionPlan).
 */

import type { ProjectFile, ProjectType } from '../../types/files.ts';
import {
  computeExecutionConfigHash,
  evaluateAutoExecutionPolicy,
  runtimeTrustRegistry,
  type AutoExecutionPolicy,
  type ProjectTrustLevel,
} from '../webcontainer/runtimeTrust.ts';
import {
  detectProjectCommands,
  getPackageManagerInstallArgs,
  type ProjectCommandInfo,
} from '../webcontainer/projectCommandDetection.ts';
import { detectFramework, FRAMEWORK_LABELS } from '../import/projectDetection.ts';
import { isStaticPreviewable } from '../webcontainer/staticServerAdapter.ts';
import { detectNativeRuntimeFromFiles } from '../nativeRuntime/nativeRuntimeManager.ts';
import type { NativeExecutionRequest, NativeExecutionResult, NativeRuntimeId } from '../nativeRuntime/types.ts';
import { runtimePreferencesStore } from './runtimePreferences.ts';
import {
  runtimeExecutionSettingsStore,
  type RuntimeStartupMode,
} from './executionSettings.ts';
import {
  collectBrowserCapabilitySignals,
  evaluateMultiRuntimeBudget,
  evaluateSmartAutoPolicy,
  type BrowserCapabilitySignals,
  type SmartAutoEvaluation,
} from './smartAutoPolicy.ts';
import {
  buildProjectExecutionPlan,
  persistPrimaryTargetChoice,
  type ProjectExecutionPlan,
  type ProjectExecutionTarget,
} from './executionPlan.ts';

export type StartupCoordinatorStage =
  | 'idle'
  | 'detecting_project'
  | 'awaiting_trust'
  | 'awaiting_manual'
  | 'awaiting_target'
  | 'unsupported'
  | 'preparing_runtime'
  | 'mounting_workspace'
  | 'installing_dependencies'
  | 'starting_server'
  | 'opening_preview'
  | 'ready'
  | 'error'
  | 'cancelled';

export type TargetLifecycleStage =
  | 'detected'
  | 'awaiting_trust'
  | 'queued'
  | 'waiting_resources'
  | 'preparing'
  | 'installing'
  | 'ready'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'unsupported'
  | 'cancelled';

export type StartupTrigger = 'auto' | 'manual-start' | 'retry' | 'restart' | 'install-only';

export type PrimaryRuntimeSelection =
  | 'none'
  | 'static-preview'
  | 'webcontainer'
  | `native:${NativeRuntimeId}`
  | 'unsupported';

export interface CandidateTargetSummary {
  id: string;
  label: string;
  runtimeId: string;
  path: string;
  command?: string;
}

export interface StartupCoordinatorError {
  stage: StartupCoordinatorStage;
  code: string;
  message: string;
  details?: string;
  recoverable: boolean;
  retryFromStage: StartupCoordinatorStage | null;
}

export interface TargetRuntimeError {
  code: string;
  message: string;
  details?: string;
  recoverable: boolean;
}

export interface StartupMetrics {
  bootCount: number;
  mountCount: number;
  installCount: number;
  serverStartCount: number;
  nativeInitCount: number;
}

export interface TargetRuntimeState {
  targetId: string;
  projectId: string;
  generation: number;
  plan: ProjectExecutionTarget;
  stage: TargetLifecycleStage;
  startedAt: number | null;
  completedAt: number | null;
  elapsedMs: number;
  lastActivityAt: number;
  stageHistory: TargetLifecycleStage[];
  error: TargetRuntimeError | null;
  resourceReason: string | null;
  idleReason: string | null;
  protectedReason: string | null;
  explicitlyStopped: boolean;
  retained: boolean;
  port: number | null;
  previewUrl: string | null;
  workerCount: number;
  processCount: number;
  sharedInstance: boolean;
  trustApproved: boolean;
  lastResult: {
    ok: boolean;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    durationMs?: number;
  } | null;
  logs: string[];
}

export interface ProjectStartupSnapshot {
  projectId: string | null;
  generation: number;
  stage: StartupCoordinatorStage;
  trigger: StartupTrigger;
  selectedRuntimeId: PrimaryRuntimeSelection;
  runtimeLabel: string;
  frameworkLabel: string;
  executionKind: string;
  effectiveMode: RuntimeStartupMode;
  modeSource: 'project-override' | 'global';
  startedAt: number | null;
  completedAt: number | null;
  elapsedMs: number;
  stageTimings: Partial<Record<StartupCoordinatorStage, number>>;
  failedStage: StartupCoordinatorStage | null;
  error: StartupCoordinatorError | null;
  resourceEvaluation: SmartAutoEvaluation | null;
  trustRequired: boolean;
  trustReason: string | null;
  staticPreview: boolean;
  missingDependencies: boolean;
  explicitlyStopped: boolean;
  message: string;
  metrics: StartupMetrics;
  candidateTargets: CandidateTargetSummary[];
  /** Stage history recorded in chronological order for diagnostics and tests. */
  stageHistory: StartupCoordinatorStage[];
  /** Multi-runtime execution plan and independent target state (FEATURE-011). */
  executionPlan: ProjectExecutionPlan | null;
  targets: TargetRuntimeState[];
  activeRuntimeCount: number;
  activeProcessCount: number;
  queuedTargetCount: number;
  concurrencyLimit: number;
  concurrencySource: 'project-override' | 'global' | 'auto';
  lowResourceActive: boolean;
  primaryTargetId: string | null;
}

export interface WebContainerRuntimeDriver {
  attachProject: (projectId: string) => void;
  boot: () => Promise<unknown>;
  hasInstance: () => boolean;
  isProjectMounted: (projectId: string) => boolean;
  mountProject: (
    files: ProjectFile[],
    dependencies: Record<string, string> | undefined,
    projectType: ProjectType | undefined,
    projectId: string,
  ) => Promise<boolean | void>;
  flushFileSync: () => Promise<void>;
  ensureTerminalSession: (container: unknown, projectId: string) => Promise<string | null>;
  needsDependencyInstall: (
    files: ProjectFile[],
    dependencies?: Record<string, string>,
    projectType?: ProjectType,
    workspaceRoot?: string,
  ) => Promise<{ needsInstall: boolean; reason: string; fingerprint: string }>;
  installDependencies: (options: {
    command: string;
    args: string[];
    cwd?: string;
    ignoreScripts: boolean;
    signal?: AbortSignal;
  }) => Promise<{ ok: boolean; exitCode: number; error?: string;
    ownership?: { revision: number; generation: number; epoch: number } }>;
  recordInstallComplete: (
    fingerprint: string,
    meta?: {
      projectId?: string;
      targetId?: string;
      workspaceRoot?: string;
      files?: ProjectFile[];
      extraDependencies?: Record<string, string>;
      expectedFingerprint?: string;
      ownership?: { revision: number; generation: number; epoch: number };
      verified?: boolean;
    },
  ) => void | Promise<void>;
  isDevServerRunning: (projectId: string) => boolean;
  isDevServerStarting: (projectId: string) => boolean;
  startDevServer: (command: string, projectId: string, sessionId?: string | null) => Promise<boolean>;
  restartDevServer: (command: string, projectId: string) => Promise<boolean>;
  hasActivePreviewUrl: (projectId: string) => boolean;
  onAttachWatcher?: (container: unknown, projectId: string, isCancelled: () => boolean) => void;
  setWebContainerStage?: (
    stage:
      | 'idle'
      | 'booting'
      | 'mounting_files'
      | 'runtime_ready'
      | 'installing'
      | 'starting_server'
      | 'ready'
      | 'error',
    errorMsg?: string,
  ) => void;
  getActiveRuntimeCount?: () => number;
  /** Optional multi-target same-project server operations (FEATURE-011). */
  stopDevServer?: (projectId: string) => Promise<boolean>;
  startTargetServer?: (options: {
    targetId: string;
    command: string;
    cwd: string;
    projectId: string;
    isPrimary: boolean;
    preferredPort?: number | null;
  }) => Promise<{ ok: boolean; error?: string; conflictPort?: number }>;
  stopTargetServer?: (targetId: string, projectId: string) => Promise<boolean>;
  restartTargetServer?: (targetId: string, command?: string) => Promise<{ ok: boolean; error?: string }>;
  isTargetRunning?: (targetId: string, projectId: string) => boolean;
  isTargetStarting?: (targetId: string, projectId: string) => boolean;
  getTargetPort?: (targetId: string) => number | null;
  getTargetPreviewUrl?: (targetId: string) => string | null;
  selectTargetPreview?: (targetId: string) => boolean;
}

export interface NativeRuntimeDriver {
  activateProject: (options: {
    projectId: string;
    runtimeId: NativeRuntimeId;
    files: ProjectFile[];
    trustLevel?: ProjectTrustLevel;
    importSource?: { repoFullName?: string; commitSha?: string };
    autoRun: boolean;
    targetId?: string;
    rootDir?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  /** Legacy callback; invoked ONLY when an adapter declares exclusiveAccess. */
  stopOtherRuntimes?: () => Promise<void>;
  /** Optional concurrent multi-target operations (FEATURE-011). */
  activateTarget?: (options: {
    projectId: string;
    targetId: string;
    runtimeId: NativeRuntimeId;
    files: ProjectFile[];
    rootDir?: string;
    trustLevel?: ProjectTrustLevel;
    importSource?: { repoFullName?: string; commitSha?: string };
    autoRun: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  executeTarget?: (
    projectId: string,
    targetId: string,
    request: NativeExecutionRequest,
    files?: ProjectFile[],
  ) => Promise<NativeExecutionResult>;
  stopTarget?: (projectId: string, targetId: string) => Promise<void> | void;
  cancelTarget?: (projectId: string, targetId: string) => Promise<void> | void;
  resetTarget?: (projectId: string, targetId: string, files?: ProjectFile[]) => Promise<void>;
  disposeProject?: (projectId: string) => Promise<void> | void;
  hasExclusiveAccess?: (runtimeId: NativeRuntimeId) => boolean;
  getActiveRuntimeCount?: (projectId?: string) => number;
}

export interface StartProjectRequest {
  projectId: string;
  files: ProjectFile[];
  dependencies?: Record<string, string>;
  projectType?: ProjectType;
  trustLevel?: ProjectTrustLevel;
  importSource?: { repoFullName?: string; commitSha?: string };
  isGuestSession?: boolean;
  trigger: StartupTrigger;
  /** Optional explicit user confirmation bypassing Smart Auto recommendation (never trust or hard limits). */
  ignoreResourceRecommendation?: boolean;
  /** Optional controlled browser capability overrides for tests/diagnostics. */
  overrideCapabilitySignals?: Partial<BrowserCapabilitySignals>;
  /** Optional pre-selected candidate target ID for monorepos. */
  targetId?: string;
  /** Drivers injected by IDE or unit test harness. */
  webcontainer: WebContainerRuntimeDriver;
  nativeRuntime?: NativeRuntimeDriver;
  /** Optional custom trust evaluator (defaults to runtimeTrustRegistry). */
  evaluateTrust?: (projectId: string, files: ProjectFile[]) => AutoExecutionPolicy;
  /** Optional callback to open trust dialog when explicit action requires consent. */
  onRequireTrustPrompt?: () => void;
  /** Optional startup signature for deduping identical auto-activation requests. */
  activationKey?: string;
}

const INITIAL_METRICS: StartupMetrics = {
  bootCount: 0,
  mountCount: 0,
  installCount: 0,
  serverStartCount: 0,
  nativeInitCount: 0,
};

const INITIAL_SNAPSHOT: ProjectStartupSnapshot = {
  projectId: null,
  generation: 0,
  stage: 'idle',
  trigger: 'auto',
  selectedRuntimeId: 'none',
  runtimeLabel: 'None',
  frameworkLabel: 'Unknown',
  executionKind: 'none',
  effectiveMode: 'smart-auto',
  modeSource: 'global',
  startedAt: null,
  completedAt: null,
  elapsedMs: 0,
  stageTimings: {},
  failedStage: null,
  error: null,
  resourceEvaluation: null,
  trustRequired: false,
  trustReason: null,
  staticPreview: false,
  missingDependencies: false,
  explicitlyStopped: false,
  message: 'Standby',
  metrics: { ...INITIAL_METRICS },
  candidateTargets: [],
  stageHistory: [],
  executionPlan: null,
  targets: [],
  activeRuntimeCount: 0,
  activeProcessCount: 0,
  queuedTargetCount: 0,
  concurrencyLimit: 2,
  concurrencySource: 'auto',
  lowResourceActive: false,
  primaryTargetId: null,
};

const HEAVY_NATIVE_RUNTIMES = new Set<NativeRuntimeId>([
  'python',
  'wordpress',
  'ruby',
  'dotnet',
  'webr',
  'wasmer',
]);

const ACTIVE_TARGET_STAGES = new Set<TargetLifecycleStage>([
  'preparing',
  'installing',
  'ready',
  'running',
]);

function extractNestedCandidates(files: ProjectFile[]): CandidateTargetSummary[] {
  const candidates: CandidateTargetSummary[] = [];
  for (const file of files) {
    const clean = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean === 'package.json' || !clean.endsWith('/package.json')) continue;
    if (clean.split('/').length > 4) continue;
    if (/(?:^|\/)(?:node_modules|dist|build|\.next|vendor|coverage|\.cache)\//i.test(clean)) continue;
    const dir = clean.slice(0, -'/package.json'.length);
    try {
      const parsed = JSON.parse(file.content || '{}') as {
        name?: string;
        scripts?: Record<string, unknown>;
      };
      const scripts = parsed?.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {};
      const devScript =
        typeof scripts.dev === 'string'
          ? 'dev'
          : typeof scripts.start === 'string'
            ? 'start'
            : null;
      if (devScript) {
        candidates.push({
          id: `webcontainer:${dir}`,
          label: `${parsed?.name || dir} (${dir})`,
          runtimeId: 'webcontainer',
          path: dir,
          command: devScript === 'start' ? 'npm start' : 'npm run dev',
        });
      }
    } catch {
      // Skip malformed nested package.json
    }
  }
  return candidates;
}

function getRuntimeLabel(runtimeId: PrimaryRuntimeSelection): string {
  if (runtimeId === 'none') return 'None';
  if (runtimeId === 'static-preview') return 'Static Preview';
  if (runtimeId === 'webcontainer') return 'WebContainer';
  if (runtimeId === 'unsupported') return 'Unsupported (Edit-Only)';
  if (runtimeId.startsWith('native:')) {
    const id = runtimeId.slice('native:'.length);
    const names: Record<string, string> = {
      python: 'Pyodide (Python)',
      micropython: 'MicroPython WASM',
      php: 'PHP-WASM',
      wordpress: 'WordPress Playground',
      jq: 'jq WASM',
      ruby: 'Ruby.wasm',
      wasmer: 'Wasmer JS',
      quickjs: 'QuickJS',
      wasmoon: 'Wasmoon (Lua)',
      fengari: 'Fengari (Lua)',
      webr: 'WebR (R)',
      'swi-prolog': 'SWI-Prolog',
      dotnet: '.NET WASM',
    };
    return names[id] ?? id;
  }
  return runtimeId;
}

function sanitizeMessage(msg: string): string {
  return msg
    .replace(/(?:api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[^\s'"]+['"]?/gi, '[REDACTED]')
    .slice(0, 600);
}

function makeTargetState(plan: ProjectExecutionTarget, trustApproved: boolean): TargetRuntimeState {
  const now = Date.now();
  const initialStage: TargetLifecycleStage =
    plan.runtimeId === 'unsupported'
      ? 'unsupported'
      : plan.trustRequired && !trustApproved
        ? 'awaiting_trust'
        : 'detected';
  return {
    targetId: plan.targetId,
    projectId: plan.projectId,
    generation: plan.generation,
    plan,
    stage: initialStage,
    startedAt: null,
    completedAt: null,
    elapsedMs: 0,
    lastActivityAt: now,
    stageHistory: [initialStage],
    error: null,
    resourceReason: null,
    idleReason: null,
    protectedReason: null,
    explicitlyStopped: false,
    retained: false,
    port: null,
    previewUrl: null,
    workerCount: 0,
    processCount: 0,
    sharedInstance: false,
    trustApproved,
    lastResult: null,
    logs: [],
  };
}

function countInstancesAndProcesses(targets: TargetRuntimeState[]): {
  activeRuntimeCount: number;
  activeProcessCount: number;
  queuedTargetCount: number;
} {
  const activeShareGroups = new Set<string>();
  let activeRuntimeCount = 0;
  let activeProcessCount = 0;
  let queuedTargetCount = 0;

  for (const t of targets) {
    if (t.stage === 'queued' || t.stage === 'waiting_resources') {
      queuedTargetCount += 1;
      continue;
    }
    if (!ACTIVE_TARGET_STAGES.has(t.stage)) continue;
    if (t.plan.runtimeId === 'static-preview') continue;
    activeProcessCount += 1;
    if (t.plan.resource.shareGroup) {
      if (!activeShareGroups.has(t.plan.resource.shareGroup)) {
        activeShareGroups.add(t.plan.resource.shareGroup);
        activeRuntimeCount += 1;
      }
    } else {
      activeRuntimeCount += 1;
    }
  }
  return { activeRuntimeCount, activeProcessCount, queuedTargetCount };
}

function cloneTarget(t: TargetRuntimeState): TargetRuntimeState {
  return {
    ...t,
    stageHistory: [...t.stageHistory],
    error: t.error ? { ...t.error } : null,
    lastResult: t.lastResult ? { ...t.lastResult } : null,
    logs: [...t.logs],
  };
}

function isTargetBusyOrProtected(t: TargetRuntimeState): string | null {
  if (t.retained) return 'Retained by user.';
  if (t.stage === 'preparing') return 'Runtime initialization in progress.';
  if (t.stage === 'installing') return 'Dependency installation in progress.';
  if (t.stage === 'running') return 'Process or calculation actively running.';
  if (t.stage === 'ready' && t.previewUrl && t.plan.capabilities.devServer) {
    return 'Serving active Preview.';
  }
  return null;
}

export class ProjectStartupCoordinator {
  private snapshot: ProjectStartupSnapshot = { ...INITIAL_SNAPSHOT, metrics: { ...INITIAL_METRICS } };
  private listeners = new Set<() => void>();
  private generation = 0;
  private activeAbort: AbortController | null = null;
  private inFlightPromise: Promise<ProjectStartupSnapshot> | null = null;
  private inFlightKey: string | null = null;
  private inFlightProjectId: string | null = null;
  private inFlightTrigger: StartupTrigger | null = null;
  private lastCompletedAutoKey: string | null = null;
  private stoppedProjects = new Set<string>();
  private failureCountByProject = new Map<string, number>();
  private lastRequestByProject = new Map<string, StartProjectRequest>();
  private metricsByProject = new Map<string, StartupMetrics>();
  private plansByProject = new Map<string, ProjectExecutionPlan>();
  private targetsByProject = new Map<string, Map<string, TargetRuntimeState>>();
  private targetAbortByKey = new Map<string, AbortController>();
  private targetInFlightByKey = new Map<string, Promise<TargetRuntimeState | null>>();
  private stageStartAt = 0;
  private currentStage: StartupCoordinatorStage = 'idle';
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): ProjectStartupSnapshot => this.snapshot;

  public getMetrics(projectId: string): StartupMetrics {
    return { ...(this.metricsByProject.get(projectId) ?? INITIAL_METRICS) };
  }

  public getExecutionPlan(projectId: string): ProjectExecutionPlan | null {
    return this.plansByProject.get(projectId) ?? null;
  }

  public getProjectTargets(projectId: string): TargetRuntimeState[] {
    const map = this.targetsByProject.get(projectId);
    return map ? Array.from(map.values(), cloneTarget) : [];
  }

  public getTargetDiagnostics(projectId: string, targetId: string): Record<string, unknown> | null {
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return null;
    return {
      targetId: t.targetId,
      projectId: t.projectId,
      runtimeId: t.plan.runtimeId,
      adapter: t.plan.adapter,
      role: t.plan.role,
      kind: t.plan.kind,
      rootDir: t.plan.rootDir || '/',
      stage: t.stage,
      generation: t.generation,
      capabilities: t.plan.capabilities,
      resource: t.plan.resource,
      port: t.port,
      previewUrl: t.previewUrl,
      workerCount: t.workerCount,
      processCount: t.processCount,
      sharedInstance: t.sharedInstance,
      trustApproved: t.trustApproved,
      explicitlyStopped: t.explicitlyStopped,
      retained: t.retained,
      resourceReason: t.resourceReason,
      idleReason: t.idleReason,
      protectedReason: t.protectedReason,
      error: t.error,
      lastActivityAt: t.lastActivityAt,
      stageHistory: t.stageHistory,
      logs: t.logs.slice(-40),
    };
  }

  public isExplicitlyStopped(projectId: string): boolean {
    return this.stoppedProjects.has(projectId);
  }

  public isTargetExplicitlyStopped(projectId: string, targetId: string): boolean {
    const target = this.targetsByProject.get(projectId)?.get(targetId);
    return target ? target.explicitlyStopped : this.isExplicitlyStopped(projectId);
  }

  public clearFailureHistory(projectId: string): void {
    this.failureCountByProject.delete(projectId);
  }

  private getCurrentStage(): StartupCoordinatorStage {
    return this.currentStage;
  }

  private getOrCreateMetrics(projectId: string): StartupMetrics {
    let m = this.metricsByProject.get(projectId);
    if (!m) {
      m = { ...INITIAL_METRICS };
      this.metricsByProject.set(projectId, m);
    }
    return m;
  }

  private getOrCreateTargetMap(projectId: string): Map<string, TargetRuntimeState> {
    let map = this.targetsByProject.get(projectId);
    if (!map) {
      map = new Map();
      this.targetsByProject.set(projectId, map);
    }
    return map;
  }

  private targetKey(projectId: string, targetId: string): string {
    return `${projectId}::${targetId}`;
  }

  private appendTargetLog(target: TargetRuntimeState, line: string): void {
    const clean = sanitizeMessage(line);
    if (!clean) return;
    target.logs = [...target.logs.slice(-49), clean];
  }

  private ensureIdleSweepTimer(): void {
    if (this.idleSweepTimer || typeof setInterval !== 'function') return;
    this.idleSweepTimer = setInterval(() => {
      void this.evaluateIdleSweep();
    }, 30_000);
    const maybeUnref = this.idleSweepTimer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === 'function') {
      maybeUnref.unref();
    }
  }

  private maybeStopIdleSweepTimer(): void {
    if (!this.idleSweepTimer) return;
    let hasAnyActive = false;
    for (const map of this.targetsByProject.values()) {
      for (const t of map.values()) {
        if (ACTIVE_TARGET_STAGES.has(t.stage)) {
          hasAnyActive = true;
          break;
        }
      }
      if (hasAnyActive) break;
    }
    if (!hasAnyActive) {
      clearInterval(this.idleSweepTimer);
      this.idleSweepTimer = null;
    }
  }

  private syncSnapshotTargets(projectId: string): void {
    if (this.snapshot.projectId !== projectId) return;
    const targets = this.getProjectTargets(projectId);
    const plan = this.plansByProject.get(projectId) ?? null;
    const counts = countInstancesAndProcesses(targets);
    const effConc = runtimeExecutionSettingsStore.resolveEffectiveConcurrencyLimit(projectId);
    this.snapshot = {
      ...this.snapshot,
      executionPlan: plan,
      targets,
      activeRuntimeCount: counts.activeRuntimeCount,
      activeProcessCount: counts.activeProcessCount,
      queuedTargetCount: counts.queuedTargetCount,
      concurrencyLimit: effConc.limit,
      concurrencySource: effConc.source,
      lowResourceActive: effConc.lowResourceActive,
      primaryTargetId: plan?.primaryTargetId ?? null,
    };
    this.notify();
  }

  private setTargetStage(
    projectId: string,
    targetId: string,
    stage: TargetLifecycleStage,
    patch: Partial<TargetRuntimeState> = {},
  ): TargetRuntimeState | null {
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return null;
    const now = Date.now();
    t.stage = stage;
    if (t.stageHistory[t.stageHistory.length - 1] !== stage) {
      t.stageHistory = [...t.stageHistory.slice(-24), stage];
    }
    const isTerminal =
      stage === 'ready' ||
      stage === 'stopped' ||
      stage === 'failed' ||
      stage === 'unsupported' ||
      stage === 'cancelled' ||
      stage === 'awaiting_trust';
    if (stage === 'preparing' || stage === 'installing' || stage === 'running') {
      if (!t.startedAt) t.startedAt = now;
      t.completedAt = null;
      t.lastActivityAt = now;
    } else if (isTerminal) {
      t.completedAt = now;
      t.elapsedMs = t.startedAt ? Math.max(0, now - t.startedAt) : 0;
    }
    Object.assign(t, patch);
    t.protectedReason = isTargetBusyOrProtected(t);
    if (ACTIVE_TARGET_STAGES.has(stage)) {
      this.ensureIdleSweepTimer();
    } else {
      this.maybeStopIdleSweepTimer();
    }
    this.syncSnapshotTargets(projectId);
    return cloneTarget(t);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private commitStage(
    projectId: string,
    gen: number,
    stage: StartupCoordinatorStage,
    patch: Partial<ProjectStartupSnapshot> = {},
  ): void {
    if (gen !== this.generation) return;
    const now = Date.now();
    const prevTimings = { ...this.snapshot.stageTimings };
    if (this.stageStartAt > 0 && this.currentStage !== stage && this.currentStage !== 'idle') {
      prevTimings[this.currentStage] =
        (prevTimings[this.currentStage] ?? 0) + Math.max(0, now - this.stageStartAt);
    }
    this.stageStartAt = now;
    this.currentStage = stage;

    const history =
      this.snapshot.stageHistory[this.snapshot.stageHistory.length - 1] === stage
        ? this.snapshot.stageHistory
        : [...this.snapshot.stageHistory.slice(-24), stage];

    const startedAt = this.snapshot.startedAt ?? now;
    const isTerminal =
      stage === 'ready' ||
      stage === 'error' ||
      stage === 'cancelled' ||
      stage === 'awaiting_trust' ||
      stage === 'awaiting_manual' ||
      stage === 'awaiting_target' ||
      stage === 'unsupported' ||
      stage === 'idle';

    const targets = this.getProjectTargets(projectId);
    const plan = this.plansByProject.get(projectId) ?? this.snapshot.executionPlan;
    const counts = countInstancesAndProcesses(targets);
    const effConc = runtimeExecutionSettingsStore.resolveEffectiveConcurrencyLimit(projectId);

    this.snapshot = {
      ...this.snapshot,
      ...patch,
      projectId,
      generation: gen,
      stage,
      stageTimings: prevTimings,
      stageHistory: history,
      startedAt,
      completedAt: isTerminal ? now : null,
      elapsedMs: Math.max(0, now - startedAt),
      metrics: this.getMetrics(projectId),
      executionPlan: plan,
      targets,
      activeRuntimeCount: counts.activeRuntimeCount,
      activeProcessCount: counts.activeProcessCount,
      queuedTargetCount: counts.queuedTargetCount,
      concurrencyLimit: effConc.limit,
      concurrencySource: effConc.source,
      lowResourceActive: effConc.lowResourceActive,
      primaryTargetId: plan?.primaryTargetId ?? null,
    };
    this.notify();
  }

  private evaluateTrustForProject(request: StartProjectRequest): AutoExecutionPolicy {
    if (request.evaluateTrust) {
      return request.evaluateTrust(request.projectId, request.files);
    }
    const synced = runtimeTrustRegistry.syncProjectTrust({
      projectId: request.projectId,
      recordTrustLevel: request.trustLevel,
      source: request.importSource?.repoFullName,
      sourceRevision: request.importSource?.commitSha,
      files: request.files,
    });
    return evaluateAutoExecutionPolicy({
      files: request.files,
      trustLevel: synced.level,
      userConsented: synced.userConsented,
      expectedSourceRevision: request.importSource?.commitSha,
      consentedSourceRevision: synced.sourceRevision,
      expectedExecutionConfigHash: computeExecutionConfigHash(request.files),
      consentedExecutionConfigHash: synced.executionConfigHash,
    });
  }

  private reconcileTargetsForPlan(
    projectId: string,
    plan: ProjectExecutionPlan,
    trustAllowed: boolean,
    reuseHealthy: boolean,
  ): Map<string, TargetRuntimeState> {
    const existingMap = this.getOrCreateTargetMap(projectId);
    const nextMap = new Map<string, TargetRuntimeState>();

    for (const targetPlan of plan.targets) {
      const prev = existingMap.get(targetPlan.targetId);
      if (prev && reuseHealthy && (ACTIVE_TARGET_STAGES.has(prev.stage) || prev.explicitlyStopped)) {
        prev.plan = targetPlan;
        prev.trustApproved = !targetPlan.trustRequired || trustAllowed;
        if (targetPlan.trustRequired && !trustAllowed && ACTIVE_TARGET_STAGES.has(prev.stage)) {
          prev.stage = 'awaiting_trust';
          prev.protectedReason = null;
        }
        nextMap.set(targetPlan.targetId, prev);
      } else {
        const fresh = makeTargetState(targetPlan, !targetPlan.trustRequired || trustAllowed);
        if (prev?.retained) fresh.retained = true;
        if (prev?.explicitlyStopped) fresh.explicitlyStopped = true;
        nextMap.set(targetPlan.targetId, fresh);
      }
    }

    this.plansByProject.set(projectId, plan);
    this.targetsByProject.set(projectId, nextMap);
    return nextMap;
  }

  public markStopped(projectId: string): void {
    this.stoppedProjects.add(projectId);
    const map = this.targetsByProject.get(projectId);
    if (map) {
      for (const t of map.values()) {
        if (t.plan.role === 'primary' || ACTIVE_TARGET_STAGES.has(t.stage)) {
          t.explicitlyStopped = true;
          t.stage = 'stopped';
          t.port = null;
          t.previewUrl = null;
          t.workerCount = 0;
          t.processCount = 0;
          t.protectedReason = null;
          t.idleReason = 'Stopped by user.';
        }
      }
    }
    if (this.snapshot.projectId === projectId) {
      this.cancel(projectId, 'Stopped by user.');
      const targets = this.getProjectTargets(projectId);
      const counts = countInstancesAndProcesses(targets);
      this.snapshot = {
        ...this.snapshot,
        stage: 'awaiting_manual',
        explicitlyStopped: true,
        message: 'Runtime stopped. Automatic restart paused until you start it again.',
        targets,
        activeRuntimeCount: counts.activeRuntimeCount,
        activeProcessCount: counts.activeProcessCount,
        queuedTargetCount: counts.queuedTargetCount,
      };
      this.notify();
    }
  }

  public notifyPreviewReady(projectId: string, port?: number, url?: string): void {
    const map = this.targetsByProject.get(projectId);
    const plan = this.plansByProject.get(projectId);
    // Global preview events have no target identity. In a multi-Node workspace
    // only the correlated target-server notification may assign preview ownership.
    if (map && Array.from(map.values()).filter((t) => t.plan.runtimeId === 'webcontainer').length > 1) return;
    if (map && plan?.primaryTargetId) {
      const primary = map.get(plan.primaryTargetId);
      if (primary && primary.plan.runtimeId === 'webcontainer') {
        if (port !== undefined) primary.port = port;
        if (url !== undefined) primary.previewUrl = url;
        primary.lastActivityAt = Date.now();
        primary.protectedReason = isTargetBusyOrProtected(primary);
      }
    }
    if (this.snapshot.projectId !== projectId) return;
    if (this.snapshot.stage === 'starting_server' || this.snapshot.stage === 'opening_preview') {
      this.commitStage(projectId, this.generation, 'ready', {
        message: 'Preview available.',
        error: null,
        failedStage: null,
      });
    } else {
      this.syncSnapshotTargets(projectId);
    }
  }

  public notifyServerListening(projectId: string, port?: number, url?: string): void {
    const map = this.targetsByProject.get(projectId);
    const plan = this.plansByProject.get(projectId);
    if (map && Array.from(map.values()).filter((t) => t.plan.runtimeId === 'webcontainer').length > 1) return;
    if (map && plan?.primaryTargetId) {
      const primary = map.get(plan.primaryTargetId);
      if (primary && primary.plan.runtimeId === 'webcontainer') {
        if (port !== undefined) primary.port = port;
        if (url !== undefined) primary.previewUrl = url;
        if (primary.stage === 'preparing' || primary.stage === 'installing' || primary.stage === 'running') {
          primary.stage = 'ready';
        }
        primary.protectedReason = isTargetBusyOrProtected(primary);
      }
    }
    if (this.snapshot.projectId !== projectId) return;
    if (this.snapshot.stage === 'starting_server') {
      this.commitStage(projectId, this.generation, 'opening_preview', {
        message: 'Server listening. Opening preview...',
      });
    } else {
      this.syncSnapshotTargets(projectId);
    }
  }

  public notifyTargetServerReady(projectId: string, targetId: string, port: number, url: string): void {
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return;
    this.setTargetStage(projectId, targetId, 'ready', {
      port,
      previewUrl: url,
      processCount: 1,
      error: null,
      resourceReason: null,
      idleReason: null,
      lastActivityAt: Date.now(),
    });
  }

  public notifyTargetPortClosed(projectId: string, port: number): void {
    const map = this.targetsByProject.get(projectId);
    if (!map) return;
    for (const t of map.values()) {
      if (t.port === port) {
        this.setTargetStage(projectId, t.targetId, 'stopped', {
          port: null,
          previewUrl: null,
          processCount: 0,
        });
      }
    }
  }

  public notifyProjectSwitch(nextProjectId: string | null): void {
    const prevProjectId = this.snapshot.projectId;
    if (prevProjectId && prevProjectId !== nextProjectId) {
      this.generation += 1;
      this.activeAbort?.abort();
      this.activeAbort = null;
      this.inFlightPromise = null;
      this.inFlightKey = null;
      this.inFlightProjectId = null;
      this.inFlightTrigger = null;
      this.lastCompletedAutoKey = null;

      // Abort any pending in-flight target activations belonging to the previous project
      for (const [key, ac] of Array.from(this.targetAbortByKey.entries())) {
        if (key.startsWith(`${prevProjectId}::`)) {
          ac.abort();
          this.targetAbortByKey.delete(key);
        }
      }

      const settings = runtimeExecutionSettingsStore.getGlobalSettings();
      const prevReq = this.lastRequestByProject.get(prevProjectId);
      if (settings.backgroundProjectPolicy === 'stop-on-switch') {
        void prevReq?.nativeRuntime?.disposeProject?.(prevProjectId);
        const prevMap = this.targetsByProject.get(prevProjectId);
        if (prevMap) {
          for (const t of prevMap.values()) {
            if (ACTIVE_TARGET_STAGES.has(t.stage) || t.stage === 'queued' || t.stage === 'waiting_resources') {
              t.stage = 'stopped';
              t.workerCount = 0;
              t.processCount = 0;
              t.port = null;
              t.previewUrl = null;
              t.protectedReason = null;
              t.idleReason = 'Stopped on project switch.';
            }
          }
        }
      } else {
        // Under keep-until-idle, WebContainer singleton servers still belong strictly to active project
        const prevMap = this.targetsByProject.get(prevProjectId);
        if (prevMap) {
          for (const t of prevMap.values()) {
            if (t.plan.runtimeId === 'webcontainer' && ACTIVE_TARGET_STAGES.has(t.stage)) {
              t.stage = 'stopped';
              t.processCount = 0;
              t.port = null;
              t.previewUrl = null;
              t.protectedReason = null;
              t.idleReason = 'WebContainer singleton reassigned to active project.';
            }
          }
        }
      }
    }
  }

  public cancel(projectId?: string, reason = 'Startup cancelled by user.'): void {
    if (projectId && this.snapshot.projectId && this.snapshot.projectId !== projectId) {
      return;
    }
    this.generation += 1;
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.inFlightPromise = null;
    this.inFlightKey = null;
    this.lastCompletedAutoKey = null;

    const targetPid = projectId ?? this.snapshot.projectId;
    if (targetPid) {
      for (const [key, ac] of Array.from(this.targetAbortByKey.entries())) {
        if (key.startsWith(`${targetPid}::`)) {
          ac.abort();
          this.targetAbortByKey.delete(key);
        }
      }
      this.snapshot = {
        ...this.snapshot,
        projectId: targetPid,
        generation: this.generation,
        stage: 'cancelled',
        message: reason,
        completedAt: Date.now(),
        elapsedMs: this.snapshot.startedAt ? Math.max(0, Date.now() - this.snapshot.startedAt) : 0,
      };
      this.notify();
    }
  }

  public cancelTarget(projectId: string, targetId: string): void {
    const key = this.targetKey(projectId, targetId);
    const ac = this.targetAbortByKey.get(key);
    if (ac) {
      ac.abort();
      this.targetAbortByKey.delete(key);
    }
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return;
    t.generation += 1;
    const req = this.lastRequestByProject.get(projectId);
    if (t.plan.nativeRuntimeId && req?.nativeRuntime?.cancelTarget) {
      void req.nativeRuntime.cancelTarget(projectId, targetId);
    }
    this.setTargetStage(projectId, targetId, 'cancelled', {
      workerCount: 0,
      processCount: 0,
      resourceReason: null,
      idleReason: 'Cancelled by user.',
    });
  }

  public setTargetRetained(projectId: string, targetId: string, retained: boolean): void {
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return;
    t.retained = retained;
    t.protectedReason = isTargetBusyOrProtected(t);
    this.syncSnapshotTargets(projectId);
  }

  public recordTargetActivity(projectId: string, targetId: string, reason?: string): void {
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return;
    t.lastActivityAt = Date.now();
    if (reason) this.appendTargetLog(t, reason);
    this.syncSnapshotTargets(projectId);
  }

  public async selectPrimaryTarget(
    projectId: string,
    targetId: string,
    options?: { persist?: boolean; startIfNeeded?: boolean },
  ): Promise<void> {
    const req = this.lastRequestByProject.get(projectId);
    const plan = this.plansByProject.get(projectId);
    const map = this.targetsByProject.get(projectId);
    if (!plan || !map || !map.has(targetId)) return;

    if (options?.persist !== false && req) {
      persistPrimaryTargetChoice(projectId, targetId, req.files);
    }
    plan.primaryTargetId = targetId;
    plan.ambiguousPrimary = false;
    for (const t of map.values()) {
      const isPrimary = t.targetId === targetId;
      t.plan = {
        ...t.plan,
        role: isPrimary ? 'primary' : t.plan.role === 'optional' ? 'optional' : 'secondary',
        priority: isPrimary ? 1 : t.plan.role === 'optional' ? 4 : 3,
      };
    }
    this.syncSnapshotTargets(projectId);
    if (options?.startIfNeeded) {
      await this.startTarget(projectId, targetId, { explicitUser: true });
    }
  }

  public async retry(
    projectId: string,
    overrideRequest?: Partial<StartProjectRequest>,
  ): Promise<ProjectStartupSnapshot> {
    const prev = this.lastRequestByProject.get(projectId);
    if (!prev && !overrideRequest?.webcontainer) {
      return this.snapshot;
    }
    const base = { ...(prev ?? {}), ...(overrideRequest ?? {}) } as StartProjectRequest;
    this.stoppedProjects.delete(projectId);
    return this.start({
      ...base,
      projectId,
      trigger: 'retry',
      ignoreResourceRecommendation: true,
    });
  }

  public start(request: StartProjectRequest): Promise<ProjectStartupSnapshot> {
    const { projectId, trigger } = request;
    this.lastRequestByProject.set(projectId, request);

    const isIntentional = trigger !== 'auto';
    if (isIntentional) {
      this.stoppedProjects.delete(projectId);
      this.lastCompletedAutoKey = null;
    }

    const activationKey = request.activationKey ?? `${projectId}::${trigger}`;

    if (this.inFlightPromise && this.inFlightKey === activationKey) {
      return this.inFlightPromise;
    }

    // Authoritative same-project startup deduplication: join an already-running
    // boot/mount/install/start pipeline instead of aborting and duplicating work.
    // Explicit 'restart' and 'retry' keep their abort-and-relaunch semantics.
    if (this.inFlightPromise && this.inFlightProjectId === projectId) {
      if (trigger === 'auto') {
        return this.inFlightPromise;
      }
      if (trigger === 'manual-start' && this.inFlightTrigger !== 'install-only') {
        return this.inFlightPromise;
      }
      if (trigger === 'install-only' && this.inFlightTrigger !== 'restart') {
        return this.inFlightPromise;
      }
    }

    if (
      trigger === 'auto' &&
      this.lastCompletedAutoKey === activationKey &&
      this.snapshot.projectId === projectId
    ) {
      if (
        this.snapshot.stage === 'ready' ||
        this.snapshot.stage === 'awaiting_trust' ||
        this.snapshot.stage === 'awaiting_manual' ||
        this.snapshot.stage === 'unsupported'
      ) {
        return Promise.resolve(this.snapshot);
      }
    }

    if (trigger === 'auto' && this.stoppedProjects.has(projectId)) {
      return Promise.resolve(this.snapshot);
    }

    if (this.activeAbort) {
      this.activeAbort.abort();
    }
    const gen = ++this.generation;
    const abortController = new AbortController();
    this.activeAbort = abortController;
    this.inFlightKey = activationKey;
    this.inFlightProjectId = projectId;
    this.inFlightTrigger = trigger;

    const promise = this.runPipeline(request, gen, abortController.signal).finally(() => {
      if (this.inFlightPromise === promise) {
        this.inFlightPromise = null;
        this.inFlightKey = null;
        this.inFlightProjectId = null;
        this.inFlightTrigger = null;
      }
      if (this.activeAbort === abortController) {
        this.activeAbort = null;
      }
    });

    this.inFlightPromise = promise;
    return promise;
  }

  public async onConcurrencySettingsChanged(projectId?: string): Promise<void> {
    const pid = projectId ?? this.snapshot.projectId;
    if (!pid) return;
    this.syncSnapshotTargets(pid);
    await this.drainQueue(pid);
  }

  public async startAllEligible(projectId: string): Promise<TargetRuntimeState[]> {
    const req = this.lastRequestByProject.get(projectId);
    const map = this.targetsByProject.get(projectId);
    if (!req || !map) return [];
    const trustPolicy = this.evaluateTrustForProject(req);
    if (trustPolicy.requiresConsent || !trustPolicy.canAutoStart) {
      req.onRequireTrustPrompt?.();
      return this.getProjectTargets(projectId);
    }
    this.stoppedProjects.delete(projectId);
    const eligible = Array.from(map.values())
      .filter(
        (t) =>
          t.plan.runtimeId !== 'unsupported' &&
          t.plan.runtimeId !== 'static-preview' &&
          !ACTIVE_TARGET_STAGES.has(t.stage),
      )
      .sort((a, b) => a.plan.priority - b.plan.priority || a.targetId.localeCompare(b.targetId));

    for (const t of eligible) {
      t.explicitlyStopped = false;
      t.trustApproved = true;
      t.error = null;
      t.resourceReason = null;
      this.setTargetStage(projectId, t.targetId, 'queued');
    }
    await this.drainQueue(projectId, { bypassSmartAutoAdvisory: true });
    return this.getProjectTargets(projectId);
  }

  public async startTarget(
    projectId: string,
    targetId: string,
    options?: {
      explicitUser?: boolean;
      ignoreResourceRecommendation?: boolean;
      allowExceedHardLimit?: boolean;
    },
  ): Promise<TargetRuntimeState | null> {
    const req = this.lastRequestByProject.get(projectId);
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!req || !t) return null;

    const key = this.targetKey(projectId, targetId);
    const existing = this.targetInFlightByKey.get(key);
    if (existing) return existing;

    if (t.plan.runtimeId === 'unsupported') {
      return this.setTargetStage(projectId, targetId, 'unsupported');
    }

    if (t.plan.trustRequired) {
      const trustPolicy = this.evaluateTrustForProject(req);
      if (trustPolicy.requiresConsent || !trustPolicy.canAutoStart) {
        req.onRequireTrustPrompt?.();
        return this.setTargetStage(projectId, targetId, 'awaiting_trust', {
          trustApproved: false,
          error: {
            code: 'trust_required',
            message: trustPolicy.reason || 'Trust review required before execution.',
            recoverable: true,
          },
        });
      }
      t.trustApproved = true;
    }

    if (options?.explicitUser) {
      t.explicitlyStopped = false;
      this.stoppedProjects.delete(projectId);
    }

    // Hard browser blockers always apply
    const counts = countInstancesAndProcesses(this.getProjectTargets(projectId));
    const wcLiveExternally =
      t.plan.runtimeId !== 'webcontainer' &&
      Boolean(req.webcontainer?.hasInstance?.()) &&
      !this.getProjectTargets(projectId).some(
        (other) =>
          other.plan.runtimeId === 'webcontainer' &&
          (ACTIVE_TARGET_STAGES.has(other.stage) || other.stage === 'stopped' || other.stage === 'cancelled'),
      );
    const effectiveActiveCount = counts.activeRuntimeCount + (wcLiveExternally ? 1 : 0);
    const signals = await collectBrowserCapabilitySignals({
      activeRuntimeCount: effectiveActiveCount,
      previousStartupFailures: this.failureCountByProject.get(projectId) ?? 0,
      overrideSignals: req.overrideCapabilitySignals,
    });
    const execSettings = runtimeExecutionSettingsStore.getGlobalSettings();
    const effConc = runtimeExecutionSettingsStore.resolveEffectiveConcurrencyLimit(
      projectId,
      signals,
    );
    const isAlreadySharingGroup = Boolean(
      t.plan.resource.shareGroup &&
        this.getProjectTargets(projectId).some(
          (other) =>
            other.targetId !== targetId &&
            other.plan.resource.shareGroup === t.plan.resource.shareGroup &&
            ACTIVE_TARGET_STAGES.has(other.stage),
        ),
    );
    const budget = evaluateMultiRuntimeBudget({
      signals,
      lowResourceMode: execSettings.lowResourceMode,
      configuredMax: effConc.setting,
      activeInstanceCount: isAlreadySharingGroup
        ? Math.max(0, effectiveActiveCount - 1)
        : effectiveActiveCount,
      isHeavyRuntime: t.plan.resource.heavy,
      isPrimary: t.plan.role === 'primary',
      requiresCrossOriginIsolation: t.plan.resource.requiresCrossOriginIsolation,
      runtimeId: t.plan.runtimeId,
    });

    if (budget.hardBlocked) {
      return this.setTargetStage(projectId, targetId, 'failed', {
        error: {
          code: budget.evaluation.hardBlockerCode || 'unsupported_browser',
          message: budget.hardBlockerMessage || 'Browser does not meet runtime requirements.',
          recoverable: false,
        },
        resourceReason: null,
      });
    }

    // Hard concurrency cap: never bypass configured resource limits, even on explicit start.
    const hardCapReached = !isAlreadySharingGroup && effectiveActiveCount >= effConc.limit;
    if (hardCapReached && !options?.allowExceedHardLimit) {
      return this.setTargetStage(projectId, targetId, 'queued', {
        resourceReason: `Concurrency limit reached (${effectiveActiveCount}/${effConc.limit}). Stop another runtime or increase the limit in Runtime Settings.`,
      });
    }

    if (
      !options?.explicitUser &&
      !options?.ignoreResourceRecommendation &&
      !isAlreadySharingGroup &&
      !budget.allowAutoStart
    ) {
      const targetStage: TargetLifecycleStage =
        effectiveActiveCount >= effConc.limit ? 'queued' : 'waiting_resources';
      return this.setTargetStage(projectId, targetId, targetStage, {
        resourceReason: budget.deferReason,
      });
    }

    const abortController = new AbortController();
    this.targetAbortByKey.set(key, abortController);
    const targetGen = ++t.generation;

    const promise = this.runSingleTarget(req, targetId, targetGen, abortController.signal).finally(() => {
      if (this.targetInFlightByKey.get(key) === promise) {
        this.targetInFlightByKey.delete(key);
      }
      if (this.targetAbortByKey.get(key) === abortController) {
        this.targetAbortByKey.delete(key);
      }
    });
    this.targetInFlightByKey.set(key, promise);
    return promise;
  }

  private async runSingleTarget(
    request: StartProjectRequest,
    targetId: string,
    targetGen: number,
    signal: AbortSignal,
  ): Promise<TargetRuntimeState | null> {
    const { projectId, files, dependencies, projectType, webcontainer, nativeRuntime } = request;
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return null;
    const isStale = () => signal.aborted || t.generation !== targetGen;
    const metrics = this.getOrCreateMetrics(projectId);
    const execSettings = runtimeExecutionSettingsStore.getGlobalSettings();
    const trustPolicy = this.evaluateTrustForProject(request);

    // 1. Static preview target
    if (t.plan.runtimeId === 'static-preview') {
      return this.setTargetStage(projectId, targetId, 'ready', {
        workerCount: 0,
        processCount: 0,
        error: null,
        resourceReason: null,
      });
    }

    // 2. Native worker runtime target (Pyodide, jq-wasm, PHP, WordPress, etc.)
    if (t.plan.runtimeId.startsWith('native:') && t.plan.nativeRuntimeId) {
      const nativeId = t.plan.nativeRuntimeId;
      if (!nativeRuntime) {
        return this.setTargetStage(projectId, targetId, 'stopped', {
          resourceReason: 'Native runtime adapter is unavailable in this context.',
        });
      }
      if (nativeRuntime.hasExclusiveAccess?.(nativeId)) {
        await nativeRuntime.stopOtherRuntimes?.();
        if (isStale()) return cloneTarget(t);
      }

      this.setTargetStage(projectId, targetId, 'preparing', {
        error: null,
        resourceReason: null,
        idleReason: null,
        workerCount: 1,
        processCount: 1,
        sharedInstance: false,
      });
      this.appendTargetLog(t, `Initializing ${t.plan.label} worker...`);
      metrics.nativeInitCount += 1;

      try {
        const res = nativeRuntime.activateTarget
          ? await nativeRuntime.activateTarget({
              projectId,
              targetId,
              runtimeId: nativeId,
              files,
              rootDir: t.plan.rootDir,
              trustLevel: request.trustLevel,
              importSource: request.importSource,
              autoRun: false,
            })
          : await nativeRuntime.activateProject({
              projectId,
              runtimeId: nativeId,
              files,
              trustLevel: request.trustLevel,
              importSource: request.importSource,
              autoRun: false,
              targetId,
              rootDir: t.plan.rootDir,
            });
        if (isStale()) return cloneTarget(t);
        if (!res.ok) {
          throw new Error(res.error || `${t.plan.label} initialization failed.`);
        }
        this.appendTargetLog(t, `${t.plan.label} worker ready (compute only).`);
        return this.setTargetStage(projectId, targetId, 'ready', {
          workerCount: 1,
          processCount: 1,
          error: null,
          resourceReason: null,
          idleReason: null,
          lastActivityAt: Date.now(),
        });
      } catch (err) {
        if (isStale()) return cloneTarget(t);
        const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
        this.appendTargetLog(t, `Error: ${msg}`);
        return this.setTargetStage(projectId, targetId, 'failed', {
          workerCount: 0,
          processCount: 0,
          error: {
            code: 'native_init_failed',
            message: msg,
            recoverable: true,
          },
        });
      }
    }

    // 3. WebContainer target (shared singleton container across same-project targets!)
    const canReuseHealthy = execSettings.reuseHealthyRuntime;
    const hadInstance = webcontainer.hasInstance();
    this.setTargetStage(projectId, targetId, 'preparing', {
      error: null,
      resourceReason: null,
      idleReason: null,
      sharedInstance: hadInstance,
      workerCount: 0,
      processCount: 1,
    });

    try {
      webcontainer.attachProject(projectId);
      if (!hadInstance) metrics.bootCount += 1;
      const container = await webcontainer.boot();
      if (isStale()) return cloneTarget(t);

      const alreadyMounted = canReuseHealthy && webcontainer.isProjectMounted(projectId);
      if (alreadyMounted) {
        await webcontainer.flushFileSync();
      } else {
        metrics.mountCount += 1;
        await webcontainer.mountProject(files, dependencies, projectType, projectId);
      }
      if (isStale()) return cloneTarget(t);

      const sessionId = await webcontainer.ensureTerminalSession(container, projectId);
      if (isStale()) return cloneTarget(t);
      webcontainer.onAttachWatcher?.(container, projectId, isStale);

      if (t.plan.installRequired) {
        const depCheck = await webcontainer.needsDependencyInstall(files, dependencies, projectType, t.plan.rootDir);
        if (isStale()) return cloneTarget(t);
        if (depCheck.needsInstall && execSettings.autoInstallDependencies) {
          this.setTargetStage(projectId, targetId, 'installing', {
            sharedInstance: hadInstance,
          });
          metrics.installCount += 1;
          const args = t.plan.installArgs ?? ['install'];
          const installCwd = t.plan.rootDir ? `/${t.plan.rootDir.replace(/^\/+|\/+$/g, '')}` : '/';
          const installRes = await webcontainer.installDependencies({
            command: t.plan.packageManager ?? 'npm',
            args,
            cwd: installCwd,
            ignoreScripts: trustPolicy.useIgnoreScripts,
            signal,
          });
          if (isStale()) return cloneTarget(t);
          if (!installRes.ok) {
            throw new Error(
              installRes.error || `Dependency install exited with code ${installRes.exitCode}.`,
            );
          }
          await webcontainer.recordInstallComplete(depCheck.fingerprint, {
            projectId,
            targetId,
            workspaceRoot: t.plan.rootDir || '',
            files,
            extraDependencies: dependencies,
            expectedFingerprint: depCheck.fingerprint,
            ownership: installRes.ownership,
            verified: true,
          });
        }
      }

      if (!t.plan.command) {
        return this.setTargetStage(projectId, targetId, 'ready', {
          processCount: 1,
          sharedInstance: true,
          lastActivityAt: Date.now(),
        });
      }

      if (webcontainer.startTargetServer) {
        const startRes = await webcontainer.startTargetServer({
          targetId,
          command: t.plan.command,
          cwd: t.plan.rootDir,
          projectId,
          isPrimary: t.plan.role === 'primary',
          preferredPort: t.plan.preferredPort,
        });
        if (isStale()) return cloneTarget(t);
        if (!startRes.ok) {
          return this.setTargetStage(projectId, targetId, 'failed', {
            processCount: 0,
            error: {
              code: startRes.conflictPort ? 'port_conflict' : 'server_start_failed',
              message: startRes.error || `Failed to start target "${targetId}".`,
              recoverable: true,
            },
          });
        }
        metrics.serverStartCount += 1;
        const knownPort = webcontainer.getTargetPort?.(targetId) ?? null;
        const knownUrl = webcontainer.getTargetPreviewUrl?.(targetId) ?? null;
        return this.setTargetStage(projectId, targetId, knownUrl ? 'ready' : 'running', {
          port: knownPort,
          previewUrl: knownUrl,
          processCount: 1,
          sharedInstance: true,
          lastActivityAt: Date.now(),
        });
      }

      const fullCmd = t.plan.rootDir
        ? `${t.plan.command} --prefix ${t.plan.rootDir}`
        : t.plan.command;
      metrics.serverStartCount += 1;
      const started = await webcontainer.startDevServer(fullCmd, projectId, sessionId);
      if (isStale()) return cloneTarget(t);
      if (!started) {
        throw new Error(`Failed to start server (${fullCmd}).`);
      }
      return this.setTargetStage(projectId, targetId, 'running', {
        processCount: 1,
        sharedInstance: hadInstance,
        lastActivityAt: Date.now(),
      });
    } catch (err) {
      if (isStale()) return cloneTarget(t);
      const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
      this.appendTargetLog(t, `Error: ${msg}`);
      return this.setTargetStage(projectId, targetId, 'failed', {
        processCount: 0,
        error: {
          code: 'target_start_failed',
          message: msg,
          recoverable: true,
        },
      });
    }
  }

  public async executeNativeTarget(
    projectId: string,
    targetId: string,
    request: NativeExecutionRequest,
  ): Promise<NativeExecutionResult> {
    const req = this.lastRequestByProject.get(projectId);
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!req?.nativeRuntime || !t || !t.plan.nativeRuntimeId) {
      return {
        ok: false,
        stdout: '',
        stderr: `Target "${targetId}" is not an executable native runtime.`,
        exitCode: 1,
        durationMs: 0,
      };
    }

    const trustPolicy = this.evaluateTrustForProject(req);
    if (trustPolicy.requiresConsent || !trustPolicy.canAutoStart) {
      req.onRequireTrustPrompt?.();
      return {
        ok: false,
        stdout: '',
        stderr: trustPolicy.reason || 'Trust approval required before execution.',
        exitCode: 1,
        durationMs: 0,
      };
    }

    if (!ACTIVE_TARGET_STAGES.has(t.stage)) {
      const started = await this.startTarget(projectId, targetId, { explicitUser: true });
      if (!started || started.stage === 'failed' || started.stage === 'queued' || started.stage === 'waiting_resources' || started.stage === 'awaiting_trust' || started.stage === 'cancelled') {
        const fallbackMsg =
          started?.stage === 'queued' || started?.stage === 'waiting_resources'
            ? (started.resourceReason || 'Runtime initialization queued awaiting capacity.')
            : started?.stage === 'awaiting_trust'
              ? (started.error?.message || 'Trust approval required before execution.')
              : (started?.error?.message || 'Failed to initialize native runtime.');
        return {
          ok: false,
          stdout: '',
          stderr: fallbackMsg,
          exitCode: 1,
          durationMs: 0,
        };
      }
    }

    const beforeGen = t.generation;
    this.setTargetStage(projectId, targetId, 'running', {
      lastActivityAt: Date.now(),
      error: null,
    });
    const res = req.nativeRuntime.executeTarget
      ? await req.nativeRuntime.executeTarget(projectId, targetId, request, req.files)
      : {
          ok: false,
          stdout: '',
          stderr: 'Driver does not support executeTarget.',
          exitCode: 1,
          durationMs: 0,
        };
    if (this.targetsByProject.get(projectId)?.get(targetId) !== t || t.generation !== beforeGen) {
      return res;
    }
    this.setTargetStage(projectId, targetId, 'ready', {
      lastActivityAt: Date.now(),
      lastResult: {
        ok: res.ok,
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
      },
      error: res.ok ? null : { code: 'exec_failed', message: res.error || res.stderr, recoverable: true },
    });
    if (res.stdout) this.appendTargetLog(t, res.stdout.slice(0, 200));
    if (res.stderr) this.appendTargetLog(t, res.stderr.slice(0, 200));
    return res;
  }

  public async stopTarget(
    projectId: string,
    targetId: string,
    options?: { idleEviction?: boolean; reason?: string },
  ): Promise<boolean> {
    const req = this.lastRequestByProject.get(projectId);
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return false;

    const key = this.targetKey(projectId, targetId);
    const ac = this.targetAbortByKey.get(key);
    if (ac) {
      ac.abort();
      this.targetAbortByKey.delete(key);
    }
    t.generation += 1;

    this.setTargetStage(projectId, targetId, 'stopping');

    if (t.plan.runtimeId.startsWith('native:') && req?.nativeRuntime) {
      await req.nativeRuntime.stopTarget?.(projectId, targetId);
    } else if (t.plan.runtimeId === 'webcontainer' && req?.webcontainer) {
      if (req.webcontainer.stopTargetServer) {
        await req.webcontainer.stopTargetServer(targetId, projectId);
      } else if (t.plan.role === 'primary' && req.webcontainer.stopDevServer) {
        await req.webcontainer.stopDevServer(projectId);
      }
    }

    this.setTargetStage(projectId, targetId, 'stopped', {
      explicitlyStopped: !options?.idleEviction,
      port: null,
      previewUrl: null,
      workerCount: 0,
      processCount: 0,
      resourceReason: null,
      idleReason: options?.reason ?? (options?.idleEviction ? 'Stopped after idle timeout (reinitialization required).' : 'Stopped by user.'),
    });

    if (t.plan.role === 'primary' && this.snapshot.projectId === projectId && !options?.idleEviction) {
      this.stoppedProjects.add(projectId);
      this.snapshot = {
        ...this.snapshot,
        explicitlyStopped: true,
        message: `${t.plan.label} stopped. Sibling runtimes remain active.`,
      };
      this.notify();
    }

    // Draining the queue frees capacity for any waiting/queued target
    if (!options?.idleEviction) {
      await this.drainQueue(projectId);
    }
    return true;
  }

  public async restartTarget(projectId: string, targetId: string): Promise<TargetRuntimeState | null> {
    await this.stopTarget(projectId, targetId);
    return this.startTarget(projectId, targetId, { explicitUser: true, ignoreResourceRecommendation: true });
  }

  public async retryTarget(projectId: string, targetId: string): Promise<TargetRuntimeState | null> {
    const t = this.targetsByProject.get(projectId)?.get(targetId);
    if (!t) return null;
    t.error = null;
    t.explicitlyStopped = false;
    return this.startTarget(projectId, targetId, { explicitUser: true, ignoreResourceRecommendation: true });
  }

  public async stopAllTargets(projectId: string): Promise<void> {
    this.stoppedProjects.add(projectId);
    const map = this.targetsByProject.get(projectId);
    if (!map) return;
    const ids = Array.from(map.keys());
    for (const tid of ids) {
      const t = map.get(tid);
      if (t && (ACTIVE_TARGET_STAGES.has(t.stage) || t.stage === 'queued' || t.stage === 'waiting_resources')) {
        await this.stopTarget(projectId, tid);
      }
    }
  }

  public async stopIdleTargets(projectId?: string, now: number = Date.now()): Promise<string[]> {
    const settings = runtimeExecutionSettingsStore.getGlobalSettings();
    const timeoutMs = settings.idleTimeoutMinutes * 60 * 1000;
    const pids = projectId ? [projectId] : Array.from(this.targetsByProject.keys());
    const stopped: string[] = [];

    for (const pid of pids) {
      const map = this.targetsByProject.get(pid);
      if (!map) continue;
      for (const t of Array.from(map.values())) {
        if (t.stage !== 'ready') continue;
        if (t.plan.runtimeId === 'static-preview') continue;
        const prot = isTargetBusyOrProtected(t);
        if (prot) {
          t.protectedReason = prot;
          continue;
        }
        const idleMs = Math.max(0, now - t.lastActivityAt);
        if (idleMs >= timeoutMs) {
          await this.stopTarget(pid, t.targetId, {
            idleEviction: true,
            reason: `Stopped after ${Math.floor(idleMs / 60_000)}m idle (reinitialization required to run again).`,
          });
          stopped.push(t.targetId);
        }
      }
      this.syncSnapshotTargets(pid);
    }
    return stopped;
  }

  public async evaluateIdleSweep(projectId?: string, now: number = Date.now()): Promise<string[]> {
    const settings = runtimeExecutionSettingsStore.getGlobalSettings();
    if (!settings.autoStopIdleRuntimes) return [];
    return this.stopIdleTargets(projectId, now);
  }

  private async drainQueue(
    projectId: string,
    options?: { bypassSmartAutoAdvisory?: boolean },
  ): Promise<void> {
    const req = this.lastRequestByProject.get(projectId);
    const map = this.targetsByProject.get(projectId);
    if (!req || !map) return;

    const effective = runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId);
    const execSettings = runtimeExecutionSettingsStore.getGlobalSettings();
    const waiting = Array.from(map.values())
      .filter((t) => (t.stage === 'queued' || t.stage === 'waiting_resources') && !t.explicitlyStopped)
      .sort((a, b) => a.plan.priority - b.plan.priority || a.targetId.localeCompare(b.targetId));

    for (const t of waiting) {
      const counts = countInstancesAndProcesses(this.getProjectTargets(projectId));
      const wcLiveExternally =
        t.plan.runtimeId !== 'webcontainer' &&
        Boolean(req.webcontainer?.hasInstance?.()) &&
        !this.getProjectTargets(projectId).some(
          (other) =>
            other.plan.runtimeId === 'webcontainer' &&
            (ACTIVE_TARGET_STAGES.has(other.stage) || other.stage === 'stopped' || other.stage === 'cancelled'),
        );
      const effectiveActiveCount = counts.activeRuntimeCount + (wcLiveExternally ? 1 : 0);
      const signals = await collectBrowserCapabilitySignals({
        activeRuntimeCount: effectiveActiveCount,
        previousStartupFailures: this.failureCountByProject.get(projectId) ?? 0,
        overrideSignals: req.overrideCapabilitySignals,
      });
      const effConc = runtimeExecutionSettingsStore.resolveEffectiveConcurrencyLimit(
        projectId,
        signals,
      );
      const isAlreadySharingGroup = Boolean(
        t.plan.resource.shareGroup &&
          this.getProjectTargets(projectId).some(
            (other) =>
              other.targetId !== t.targetId &&
              other.plan.resource.shareGroup === t.plan.resource.shareGroup &&
              ACTIVE_TARGET_STAGES.has(other.stage),
          ),
      );
      const budget = evaluateMultiRuntimeBudget({
        signals,
        lowResourceMode: execSettings.lowResourceMode,
        configuredMax: effConc.setting,
        activeInstanceCount: isAlreadySharingGroup
          ? Math.max(0, effectiveActiveCount - 1)
          : effectiveActiveCount,
        isHeavyRuntime: t.plan.resource.heavy,
        isPrimary: t.plan.role === 'primary',
        requiresCrossOriginIsolation: t.plan.resource.requiresCrossOriginIsolation,
        runtimeId: t.plan.runtimeId,
      });

      if (budget.hardBlocked) {
        this.setTargetStage(projectId, t.targetId, 'failed', {
          error: {
            code: budget.evaluation.hardBlockerCode || 'unsupported_browser',
            message: budget.hardBlockerMessage || 'Browser does not meet requirements.',
            recoverable: false,
          },
        });
        continue;
      }

      const overCapacity = !isAlreadySharingGroup && effectiveActiveCount >= effConc.limit;
      if (overCapacity) {
        this.setTargetStage(projectId, t.targetId, 'queued', {
          resourceReason: `Waiting for capacity (${effectiveActiveCount}/${effConc.limit} concurrent runtime instances active).`,
        });
        continue;
      }

      const smartDeferred =
        !options?.bypassSmartAutoAdvisory &&
        effective.effectiveMode === 'smart-auto' &&
        !isAlreadySharingGroup &&
        !budget.allowAutoStart;
      if (smartDeferred) {
        this.setTargetStage(projectId, t.targetId, 'waiting_resources', {
          resourceReason: budget.deferReason,
        });
        continue;
      }

      // Start concurrently (do not block other eligible targets)
      void this.startTarget(projectId, t.targetId, {
        ignoreResourceRecommendation:
          options?.bypassSmartAutoAdvisory || effective.effectiveMode === 'automatic',
      });
    }
  }

  private async scheduleSecondaryTargets(
    request: StartProjectRequest,
    gen: number,
    signal: AbortSignal,
    trustAllowed: boolean,
  ): Promise<void> {
    const { projectId, trigger } = request;
    const plan = this.plansByProject.get(projectId);
    const map = this.targetsByProject.get(projectId);
    if (!plan || !map || signal.aborted || gen !== this.generation) return;

    const effective = runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId);
    if (trigger === 'auto' && effective.effectiveMode === 'manual') return;
    if (!trustAllowed) return;

    const secondaries = Array.from(map.values())
      .filter(
        (t) =>
          t.targetId !== plan.primaryTargetId &&
          t.plan.runtimeId !== 'unsupported' &&
          t.plan.runtimeId !== 'static-preview' &&
          !t.explicitlyStopped &&
          !ACTIVE_TARGET_STAGES.has(t.stage),
      )
      .sort((a, b) => a.plan.priority - b.plan.priority || a.targetId.localeCompare(b.targetId));

    if (secondaries.length === 0) return;

    for (const s of secondaries) {
      if (signal.aborted || gen !== this.generation) return;
      this.setTargetStage(projectId, s.targetId, 'queued');
    }

    await this.drainQueue(projectId, {
      bypassSmartAutoAdvisory:
        effective.effectiveMode === 'automatic' || Boolean(request.ignoreResourceRecommendation),
    });
  }

  private async runPipeline(
    request: StartProjectRequest,
    gen: number,
    signal: AbortSignal,
  ): Promise<ProjectStartupSnapshot> {
    const {
      projectId,
      files,
      dependencies,
      projectType,
      trigger,
      isGuestSession,
      webcontainer,
      nativeRuntime,
    } = request;

    const isStale = () => signal.aborted || gen !== this.generation;
    const isAutoBlockedByManualMode = () =>
      trigger === 'auto' &&
      runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId).effectiveMode === 'manual' &&
      !webcontainer.isDevServerRunning(projectId);
    const metrics = this.getOrCreateMetrics(projectId);
    const effective = runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId);
    const execSettings = runtimeExecutionSettingsStore.getGlobalSettings();
    const retryFromStage = trigger === 'retry' ? this.snapshot.failedStage : null;

    this.stageStartAt = Date.now();
    this.currentStage = 'detecting_project';
    this.snapshot = {
      ...INITIAL_SNAPSHOT,
      projectId,
      generation: gen,
      stage: 'detecting_project',
      trigger,
      effectiveMode: effective.effectiveMode,
      modeSource: effective.source,
      startedAt: Date.now(),
      explicitlyStopped: false,
      message: 'Detecting project type and runtime capabilities...',
      metrics: { ...metrics },
      stageHistory: ['detecting_project'],
    };
    this.notify();

    // 1. Empty or folder-only project: stay idle (FEATURE-009)
    if (!files || files.length === 0) {
      this.plansByProject.delete(projectId);
      this.targetsByProject.delete(projectId);
      webcontainer.setWebContainerStage?.('idle');
      this.commitStage(projectId, gen, 'idle', {
        selectedRuntimeId: 'none',
        runtimeLabel: 'None',
        frameworkLabel: 'Empty Project',
        executionKind: 'empty',
        message: 'Empty workspace. Add files or import a project to start.',
      });
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // Build passive project-scoped execution plan (FEATURE-011)
    const executionPlan = buildProjectExecutionPlan({
      projectId,
      generation: gen,
      files,
      dependencies,
      projectType,
      preferredPrimaryTargetId: request.targetId,
    });

    // Guest session isolation: never auto-boot heavy WebContainer
    if (isGuestSession && trigger === 'auto') {
      const staticOk = isStaticPreviewable(files, projectType);
      this.reconcileTargetsForPlan(projectId, executionPlan, false, execSettings.reuseHealthyRuntime);
      this.commitStage(projectId, gen, staticOk ? 'ready' : 'awaiting_manual', {
        selectedRuntimeId: staticOk ? 'static-preview' : 'none',
        runtimeLabel: staticOk ? 'Static Preview' : 'Guest Session',
        frameworkLabel: staticOk ? 'Static HTML/CSS/JS' : 'Guest Workspace',
        executionKind: staticOk ? 'static-preview' : 'guest-isolated',
        staticPreview: staticOk,
        message: staticOk
          ? 'Static preview ready (guest session isolated).'
          : 'Sign in or save project to run WebContainer.',
      });
      this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // 2. Detect framework, commands, native runtime, and explicit preference
    const fw = detectFramework(files);
    const frameworkLabel = FRAMEWORK_LABELS[fw.primaryFramework] || fw.displayName || 'Project';
    const cmdInfo: ProjectCommandInfo = detectProjectCommands(files);
    const detectedNative =
      fw.runtimeSupport === 'unsupported'
        ? null
        : detectNativeRuntimeFromFiles(files, fw.primaryFramework);
    const staticOk =
      !cmdInfo.hasManifest &&
      !executionPlan.targets.some((target) => target.manifestPath?.endsWith('package.json')) &&
      !(dependencies && Object.keys(dependencies).length > 0) &&
      !detectedNative &&
      isStaticPreviewable(files, projectType);
    const nestedCandidates =
      !cmdInfo.hasManifest && !staticOk && !detectedNative
        ? extractNestedCandidates(files)
        : [];

    // Preserve WebContainer as primary when a project has package.json AND auxiliary native files (FEATURE-011)
    const primaryPlanTarget = executionPlan.targets.find((t) => t.targetId === executionPlan.primaryTargetId);
    const hasRootNodeManifest = cmdInfo.hasManifest;

    const prefLookup = runtimePreferencesStore.resolvePreference({
      projectId,
      currentConfigHash: computeExecutionConfigHash(files),
    });
    const preferredEngineId = prefLookup.preference?.engineId ?? null;

    let selectedRuntimeId: PrimaryRuntimeSelection = 'webcontainer';
    let isHeavyRuntime = true;
    let requiresCrossOriginIsolation = true;

    if (fw.runtimeSupport === 'unsupported') {
      selectedRuntimeId = 'unsupported';
      isHeavyRuntime = false;
      requiresCrossOriginIsolation = false;
    } else if (preferredEngineId && preferredEngineId !== 'webcontainer') {
      if (detectedNative && preferredEngineId.includes(detectedNative)) {
        selectedRuntimeId = `native:${detectedNative}`;
        isHeavyRuntime = HEAVY_NATIVE_RUNTIMES.has(detectedNative);
        requiresCrossOriginIsolation = detectedNative === 'wasmer';
      } else {
        selectedRuntimeId = 'webcontainer';
      }
    } else if (primaryPlanTarget?.runtimeId === 'webcontainer' && hasRootNodeManifest) {
      selectedRuntimeId = 'webcontainer';
      isHeavyRuntime = true;
      requiresCrossOriginIsolation = true;
    } else if (detectedNative && !hasRootNodeManifest) {
      selectedRuntimeId = `native:${detectedNative}`;
      isHeavyRuntime = HEAVY_NATIVE_RUNTIMES.has(detectedNative);
      requiresCrossOriginIsolation = detectedNative === 'wasmer';
    } else if (staticOk) {
      selectedRuntimeId = 'static-preview';
      isHeavyRuntime = false;
      requiresCrossOriginIsolation = false;
    } else if (nestedCandidates.length > 0 && !request.targetId) {
      const selectionTrust = this.evaluateTrustForProject(request);
      const trustAllowed =
        !selectionTrust.requiresConsent && selectionTrust.canAutoStart && selectionTrust.canAutoInstall;
      this.reconcileTargetsForPlan(projectId, executionPlan, trustAllowed, execSettings.reuseHealthyRuntime);
      this.commitStage(projectId, gen, 'awaiting_target', {
        selectedRuntimeId: 'webcontainer',
        runtimeLabel: 'WebContainer',
        frameworkLabel,
        executionKind: 'monorepo',
        candidateTargets: nestedCandidates,
        message: 'Multiple runnable targets detected. Select a target to start.',
      });
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    } else if (cmdInfo.executionKind === 'unsupported' && !detectedNative) {
      selectedRuntimeId = 'unsupported';
      isHeavyRuntime = false;
      requiresCrossOriginIsolation = false;
    }

    const runtimeLabel = getRuntimeLabel(selectedRuntimeId);
    const primaryTargetId =
      executionPlan.primaryTargetId ??
      (selectedRuntimeId === 'static-preview' ? 'static:root' : selectedRuntimeId === 'webcontainer' ? 'wc:root' : null);

    // 3. Unsupported project -> actionable explanation without booting
    if (selectedRuntimeId === 'unsupported') {
      this.reconcileTargetsForPlan(projectId, executionPlan, false, execSettings.reuseHealthyRuntime);
      const reason =
        cmdInfo.runtimeWarning ||
        fw.warnings?.[0] ||
        `No browser runtime is available for ${frameworkLabel}. Source editing, persistence, Git, and ZIP export remain active.`;
      webcontainer.setWebContainerStage?.('error', reason);
      this.commitStage(projectId, gen, 'unsupported', {
        selectedRuntimeId: 'unsupported',
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        message: reason,
        error: {
          stage: 'detecting_project',
          code: 'unsupported_runtime',
          message: reason,
          recoverable: false,
          retryFromStage: null,
        },
        candidateTargets: nestedCandidates,
      });
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // 4. Static HTML/CSS/JS -> instant static preview, zero WebContainer boot
    if (selectedRuntimeId === 'static-preview') {
      const targetMap = this.reconcileTargetsForPlan(projectId, executionPlan, true, execSettings.reuseHealthyRuntime);
      if (primaryTargetId && targetMap.has(primaryTargetId)) {
        const pt = targetMap.get(primaryTargetId)!;
        pt.stage = 'ready';
      }
      webcontainer.setWebContainerStage?.('idle');
      this.commitStage(projectId, gen, 'ready', {
        selectedRuntimeId: 'static-preview',
        runtimeLabel,
        frameworkLabel: 'Static HTML/CSS/JS',
        executionKind: 'static-preview',
        staticPreview: true,
        message: 'Static Preview active (no container boot required).',
      });
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // 5. Execution trust check (automatic startup is NEVER permission to run untrusted code)
    const trustPolicy = this.evaluateTrustForProject(request);
    const trustAllowed =
      !trustPolicy.requiresConsent && trustPolicy.canAutoStart && trustPolicy.canAutoInstall;
    this.reconcileTargetsForPlan(projectId, executionPlan, trustAllowed, execSettings.reuseHealthyRuntime);

    if (!trustAllowed) {
      webcontainer.setWebContainerStage?.('idle');
      this.commitStage(projectId, gen, 'awaiting_trust', {
        selectedRuntimeId,
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        trustRequired: true,
        trustReason:
          trustPolicy.reason ||
          'Review execution trust before installing dependencies or running commands.',
        message: 'Trust review required before execution.',
      });
      if (trigger !== 'auto') {
        request.onRequireTrustPrompt?.();
      } else {
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      }
      return this.snapshot;
    }

    // 6. Manual mode check (applies to automatic triggers only; never terminate running processes)
    if (trigger === 'auto' && effective.effectiveMode === 'manual') {
      const alreadyActive =
        webcontainer.isDevServerRunning(projectId) || webcontainer.isDevServerStarting(projectId);
      if (alreadyActive) {
        if (this.snapshot.projectId === projectId) {
          this.snapshot = {
            ...this.snapshot,
            effectiveMode: effective.effectiveMode,
            modeSource: effective.source,
          };
          this.syncSnapshotTargets(projectId);
        }
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        return this.snapshot;
      }
      const map = this.targetsByProject.get(projectId);
      if (map) {
        for (const t of map.values()) {
          if (t.plan.runtimeId !== 'unsupported' && !ACTIVE_TARGET_STAGES.has(t.stage)) {
            t.stage = 'stopped';
            t.resourceReason = 'Manual mode active. Start target explicitly.';
          }
        }
      }
      webcontainer.setWebContainerStage?.('idle');
      this.commitStage(projectId, gen, 'awaiting_manual', {
        selectedRuntimeId,
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        message: 'Manual startup mode active. Click Start to launch runtime.',
      });
      this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // 7. Browser capabilities & Smart Auto resource policy
    const existingCounts = countInstancesAndProcesses(this.getProjectTargets(projectId));
    const signals = await collectBrowserCapabilitySignals({
      activeRuntimeCount: webcontainer.getActiveRuntimeCount?.() ?? existingCounts.activeRuntimeCount,
      previousStartupFailures: this.failureCountByProject.get(projectId) ?? 0,
      overrideSignals: request.overrideCapabilitySignals,
    });
    if (isStale()) return this.snapshot;

    const resourceEval = evaluateSmartAutoPolicy(signals, {
      runtimeId: selectedRuntimeId,
      requiresCrossOriginIsolation,
      isHeavyRuntime,
    });

    if (resourceEval.hardBlocked) {
      const msg = resourceEval.hardBlockerMessage || 'Browser does not meet runtime requirements.';
      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'failed', {
          error: {
            code: resourceEval.hardBlockerCode || 'unsupported_browser',
            message: msg,
            recoverable: false,
          },
        });
      }
      webcontainer.setWebContainerStage?.('error', msg);
      this.commitStage(projectId, gen, 'error', {
        selectedRuntimeId,
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        resourceEvaluation: resourceEval,
        failedStage: 'preparing_runtime',
        error: {
          stage: 'preparing_runtime',
          code: resourceEval.hardBlockerCode || 'unsupported_browser',
          message: msg,
          recoverable: false,
          retryFromStage: null,
        },
        message: msg,
      });
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    if (
      trigger === 'auto' &&
      effective.effectiveMode === 'smart-auto' &&
      !request.ignoreResourceRecommendation &&
      resourceEval.decision === 'recommend-manual'
    ) {
      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'waiting_resources', {
          resourceReason: resourceEval.summary,
        });
      }
      webcontainer.setWebContainerStage?.('idle');
      this.commitStage(projectId, gen, 'awaiting_manual', {
        selectedRuntimeId,
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        resourceEvaluation: resourceEval,
        message: resourceEval.summary,
      });
      this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // 8. Native / WASM primary adapter path (NO unconditional stopOtherRuntimes!)
    if (selectedRuntimeId.startsWith('native:') && detectedNative) {
      if (!nativeRuntime) {
        this.commitStage(projectId, gen, 'awaiting_manual', {
          selectedRuntimeId,
          runtimeLabel,
          frameworkLabel,
          executionKind: 'native-runtime',
          message: `${runtimeLabel} adapter ready. Click Run to execute.`,
        });
        return this.snapshot;
      }

      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'preparing', {
          workerCount: 1,
          processCount: 1,
          error: null,
        });
      }
      this.commitStage(projectId, gen, 'preparing_runtime', {
        selectedRuntimeId,
        runtimeLabel,
        frameworkLabel,
        executionKind: 'native-runtime',
        resourceEvaluation: resourceEval,
        message: `Initializing ${runtimeLabel}...`,
      });

      try {
        if (nativeRuntime.hasExclusiveAccess?.(detectedNative)) {
          await nativeRuntime.stopOtherRuntimes?.();
          if (isStale()) return this.snapshot;
        }
        metrics.nativeInitCount += 1;
        const res = nativeRuntime.activateTarget && primaryTargetId
          ? await nativeRuntime.activateTarget({
              projectId,
              targetId: primaryTargetId,
              runtimeId: detectedNative,
              files,
              trustLevel: request.trustLevel,
              importSource: request.importSource,
              autoRun: false,
            })
          : await nativeRuntime.activateProject({
              projectId,
              runtimeId: detectedNative,
              files,
              trustLevel: request.trustLevel,
              importSource: request.importSource,
              autoRun: false,
            });
        if (isStale()) return this.snapshot;
        if (!res.ok) {
          throw new Error(res.error || `${runtimeLabel} initialization failed.`);
        }
        this.failureCountByProject.delete(projectId);
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'ready', {
            workerCount: 1,
            processCount: 1,
            error: null,
          });
        }
        this.commitStage(projectId, gen, 'ready', {
          selectedRuntimeId,
          runtimeLabel,
          frameworkLabel,
          executionKind: 'native-runtime',
          message: `${runtimeLabel} ready. Run your script when ready.`,
          error: null,
          failedStage: null,
        });
        await this.scheduleSecondaryTargets(request, gen, signal, true);
      } catch (err) {
        if (isStale()) return this.snapshot;
        const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
        this.recordFailure(projectId);
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'failed', {
            workerCount: 0,
            processCount: 0,
            error: { code: 'native_init_failed', message: msg, recoverable: true },
          });
        }
        this.commitStage(projectId, gen, 'error', {
          selectedRuntimeId,
          runtimeLabel,
          frameworkLabel,
          failedStage: 'preparing_runtime',
          error: {
            stage: 'preparing_runtime',
            code: 'native_init_failed',
            message: msg,
            recoverable: true,
            retryFromStage: 'preparing_runtime',
          },
          message: msg,
        });
      }
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    // 9. WebContainer execution pipeline (concurrently schedules compatible secondary targets!)
    const canReuseHealthy = execSettings.reuseHealthyRuntime && trigger !== 'restart';

    if (cmdInfo.manifestParseError) {
      const msg = sanitizeMessage(
        cmdInfo.runtimeWarning || `Invalid package.json: ${cmdInfo.manifestParseError}`,
      );
      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'failed', {
          error: { code: 'invalid_manifest', message: msg, recoverable: true },
        });
      }
      webcontainer.setWebContainerStage?.('error', msg);
      this.commitStage(projectId, gen, 'error', {
        selectedRuntimeId: 'webcontainer',
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        failedStage: 'installing_dependencies',
        error: {
          stage: 'installing_dependencies',
          code: 'invalid_manifest',
          message: msg,
          recoverable: true,
          retryFromStage: 'installing_dependencies',
        },
        message: msg,
      });
      if (trigger === 'auto') this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      return this.snapshot;
    }

    let container: unknown = null;
    try {
      const shouldReuseInstance = canReuseHealthy && webcontainer.hasInstance();
      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'preparing', {
          sharedInstance: shouldReuseInstance,
          processCount: 1,
          error: null,
        });
      }
      this.commitStage(projectId, gen, 'preparing_runtime', {
        selectedRuntimeId: 'webcontainer',
        runtimeLabel,
        frameworkLabel,
        executionKind: cmdInfo.executionKind,
        resourceEvaluation: resourceEval,
        candidateTargets: nestedCandidates,
        message: shouldReuseInstance
          ? 'Reusing healthy WebContainer instance...'
          : 'Booting WebContainer runtime...',
      });

      webcontainer.attachProject(projectId);
      if (!shouldReuseInstance) {
        metrics.bootCount += 1;
      }

      // Kick off independent native secondary targets concurrently while WebContainer boots!
      const secondarySchedulePromise =
        trigger !== 'install-only'
          ? this.scheduleSecondaryTargets(request, gen, signal, true)
          : Promise.resolve();

      container = await webcontainer.boot();
      if (isStale()) return this.snapshot;

      const alreadyMounted = canReuseHealthy && webcontainer.isProjectMounted(projectId);
      if (alreadyMounted && retryFromStage !== 'mounting_workspace') {
        await webcontainer.flushFileSync();
      } else {
        this.commitStage(projectId, gen, 'mounting_workspace', {
          message: 'Mounting workspace files...',
        });
        metrics.mountCount += 1;
        await webcontainer.mountProject(files, dependencies, projectType, projectId);
      }
      if (isStale()) return this.snapshot;

      const sessionId = await webcontainer.ensureTerminalSession(container, projectId);
      if (isStale()) return this.snapshot;
      webcontainer.onAttachWatcher?.(container, projectId, isStale);

      if (isAutoBlockedByManualMode()) {
        this.commitStage(projectId, gen, 'awaiting_manual', {
          message: 'Switched to Manual mode. Automatic dependency install paused.',
        });
        return this.snapshot;
      }
      const selectedTarget = request.targetId
        ? nestedCandidates.find((c) => c.id === request.targetId) ?? null
        : null;
      const hasManifest =
        Boolean(selectedTarget) ||
        cmdInfo.hasManifest ||
        Boolean(dependencies && Object.keys(dependencies).length > 0);
      if (hasManifest && retryFromStage !== 'starting_server') {
        const depCheck = await webcontainer.needsDependencyInstall(files, dependencies, projectType, selectedTarget?.path || '');
        if (isStale()) return this.snapshot;

        if (depCheck.needsInstall) {
          const allowInstall =
            trigger === 'install-only' ||
            trigger === 'retry' ||
            trigger === 'manual-start' ||
            trigger === 'restart' ||
            execSettings.autoInstallDependencies;

          if (!allowInstall) {
            if (primaryTargetId) {
              this.setTargetStage(projectId, primaryTargetId, 'ready', { processCount: 1 });
            }
            webcontainer.setWebContainerStage?.('runtime_ready');
            this.commitStage(projectId, gen, 'ready', {
              missingDependencies: true,
              error: null,
              failedStage: null,
              message:
                'Dependencies are missing and Auto Install is disabled. Click Install Dependencies to continue.',
            });
            await secondarySchedulePromise;
            if (trigger === 'auto') {
              this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
            }
            return this.snapshot;
          }

          if (isAutoBlockedByManualMode()) {
            this.commitStage(projectId, gen, 'awaiting_manual', {
              message: 'Switched to Manual mode. Automatic dependency install paused.',
            });
            return this.snapshot;
          }

          if (primaryTargetId) {
            this.setTargetStage(projectId, primaryTargetId, 'installing');
          }
          this.commitStage(projectId, gen, 'installing_dependencies', {
            missingDependencies: true,
            message: `Installing dependencies with ${cmdInfo.packageManager}...`,
          });
          metrics.installCount += 1;
          const installArgs =
            cmdInfo.installArgs ||
            getPackageManagerInstallArgs(cmdInfo.packageManager, cmdInfo.packageManagerVersion);
          const selectedRoot = selectedTarget?.path ? selectedTarget.path.replace(/^\/+|\/+$/g, '') : '';
          const installCwd = selectedRoot ? `/${selectedRoot}` : '/';
          const installRes = await webcontainer.installDependencies({
            command: cmdInfo.packageManager,
            args: installArgs,
            cwd: installCwd,
            ignoreScripts: trustPolicy.useIgnoreScripts,
            signal,
          });
          if (isStale()) return this.snapshot;

          if (!installRes.ok) {
            const msg = sanitizeMessage(
              installRes.error || `${cmdInfo.packageManager} install exited with code ${installRes.exitCode}.`,
            );
            this.recordFailure(projectId);
            if (primaryTargetId) {
              this.setTargetStage(projectId, primaryTargetId, 'failed', {
                processCount: 0,
                error: { code: 'install_failed', message: msg, recoverable: true },
              });
            }
            this.commitStage(projectId, gen, 'error', {
              failedStage: 'installing_dependencies',
              error: {
                stage: 'installing_dependencies',
                code: 'install_failed',
                message: msg,
                recoverable: true,
                retryFromStage: 'installing_dependencies',
              },
              message: msg,
            });
            await secondarySchedulePromise;
            if (trigger === 'auto') {
              this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
            }
            return this.snapshot;
          }

          await webcontainer.recordInstallComplete(depCheck.fingerprint, {
            projectId,
            targetId: selectedTarget?.id ?? primaryTargetId ?? 'wc:root',
            workspaceRoot: selectedRoot,
            files,
            extraDependencies: dependencies,
            expectedFingerprint: depCheck.fingerprint,
            ownership: installRes.ownership,
            verified: true,
          });
        }
      }

      if (trigger === 'install-only') {
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'ready', { processCount: 1 });
        }
        webcontainer.setWebContainerStage?.('runtime_ready');
        this.failureCountByProject.delete(projectId);
        this.commitStage(projectId, gen, 'ready', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message: 'Dependencies installed. Runtime ready.',
        });
        return this.snapshot;
      }

      if (cmdInfo.executionKind === 'cli-only' || cmdInfo.executionKind === 'test-runner') {
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'ready', { processCount: 1 });
        }
        webcontainer.setWebContainerStage?.('runtime_ready');
        this.failureCountByProject.delete(projectId);
        this.commitStage(projectId, gen, 'ready', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message:
            cmdInfo.executionKind === 'test-runner'
              ? 'Environment ready. Run tests explicitly in Terminal.'
              : 'Environment ready. Run scripts explicitly in Terminal.',
        });
        await secondarySchedulePromise;
        if (trigger === 'auto') {
          this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        }
        return this.snapshot;
      }

      const resolvedDevCommand = selectedTarget
        ? selectedTarget.command
          ? `${selectedTarget.command} --prefix ${selectedTarget.path}`
          : null
        : cmdInfo.devCommand;

      if (!resolvedDevCommand) {
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'ready', { processCount: 1 });
        }
        const msg =
          'No dev, start, or serve script found in package.json. Run commands manually in Terminal.';
        webcontainer.setWebContainerStage?.('runtime_ready');
        this.commitStage(projectId, gen, 'ready', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message: msg,
        });
        await secondarySchedulePromise;
        if (trigger === 'auto') {
          this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        }
        return this.snapshot;
      }

      if (isAutoBlockedByManualMode()) {
        this.commitStage(projectId, gen, 'awaiting_manual', {
          message: 'Switched to Manual mode. Automatic dev server start paused.',
        });
        return this.snapshot;
      }

      if (trigger === 'auto' && !execSettings.autoStartDevServer) {
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'ready', { processCount: 1 });
        }
        webcontainer.setWebContainerStage?.('runtime_ready');
        this.failureCountByProject.delete(projectId);
        this.commitStage(projectId, gen, 'ready', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message:
            'Workspace ready. Auto Start Development Server is disabled. Click Start Dev Server when ready.',
        });
        await secondarySchedulePromise;
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        return this.snapshot;
      }

      if (canReuseHealthy && webcontainer.isDevServerRunning(projectId)) {
        const previewReady = webcontainer.hasActivePreviewUrl(projectId);
        if (primaryTargetId) {
          this.setTargetStage(projectId, primaryTargetId, 'ready', {
            processCount: 1,
            sharedInstance: true,
          });
        }
        this.failureCountByProject.delete(projectId);
        this.commitStage(projectId, gen, previewReady ? 'ready' : 'opening_preview', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message: previewReady
            ? 'Reusing active development server.'
            : 'Development server listening. Opening preview...',
        });
        await secondarySchedulePromise;
        if (trigger === 'auto') {
          this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        }
        return this.snapshot;
      }

      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'running', { processCount: 1 });
      }
      this.commitStage(projectId, gen, 'starting_server', {
        missingDependencies: false,
        error: null,
        failedStage: null,
        message: `Starting development server (${resolvedDevCommand})...`,
      });
      webcontainer.setWebContainerStage?.('starting_server');

      let started = false;
      if (trigger === 'restart') {
        metrics.serverStartCount += 1;
        started = await webcontainer.restartDevServer(resolvedDevCommand, projectId);
      } else if (!webcontainer.isDevServerStarting(projectId)) {
        metrics.serverStartCount += 1;
        started = await webcontainer.startDevServer(resolvedDevCommand, projectId, sessionId);
      } else {
        started = true;
      }

      if (isStale()) return this.snapshot;
      if (!started) {
        throw new Error(`Failed to start development server (${resolvedDevCommand}).`);
      }

      this.failureCountByProject.delete(projectId);

      if (webcontainer.hasActivePreviewUrl(projectId)) {
        this.commitStage(projectId, gen, 'opening_preview', {
          message: 'Server listening. Opening preview...',
        });
      }

      await secondarySchedulePromise;
      if (trigger === 'auto') {
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      }
      return this.snapshot;
    } catch (err) {
      if (isStale()) return this.snapshot;
      const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
      const stageAtError = this.getCurrentStage();
      const failedStage =
        stageAtError === 'mounting_workspace' ||
        stageAtError === 'installing_dependencies' ||
        stageAtError === 'starting_server'
          ? stageAtError
          : 'preparing_runtime';
      this.recordFailure(projectId);
      if (primaryTargetId) {
        this.setTargetStage(projectId, primaryTargetId, 'failed', {
          processCount: 0,
          error: { code: 'startup_failed', message: msg, recoverable: true },
        });
      }
      webcontainer.setWebContainerStage?.('error', msg);
      this.commitStage(projectId, gen, 'error', {
        failedStage,
        error: {
          stage: failedStage,
          code: 'startup_failed',
          message: msg,
          recoverable: true,
          retryFromStage: failedStage,
        },
        message: msg,
      });
      if (trigger === 'auto') {
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
      }
      return this.snapshot;
    }
  }

  private recordFailure(projectId: string): void {
    const count = (this.failureCountByProject.get(projectId) ?? 0) + 1;
    this.failureCountByProject.set(projectId, count);
  }
}

export const projectStartupCoordinator = new ProjectStartupCoordinator();

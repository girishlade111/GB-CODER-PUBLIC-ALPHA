/**
 * Authoritative Project-Aware Startup Coordinator (FEATURE-010).
 *
 * Single idempotent orchestrator for both automatic and manual project startup.
 * Reuses existing services (webcontainerService, devServerManager,
 * nativeRuntimeManager, runtimeTrustRegistry, runtimePreferencesStore,
 * runtimeExecutionSettingsStore, detectFramework, detectProjectCommands).
 * Never duplicates runtime managers, settings stores, or boot promises.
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
import type { NativeRuntimeId } from '../nativeRuntime/types.ts';
import { runtimePreferencesStore } from './runtimePreferences.ts';
import {
  runtimeExecutionSettingsStore,
  type RuntimeStartupMode,
} from './executionSettings.ts';
import {
  collectBrowserCapabilitySignals,
  evaluateSmartAutoPolicy,
  type BrowserCapabilitySignals,
  type SmartAutoEvaluation,
} from './smartAutoPolicy.ts';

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

export interface StartupMetrics {
  bootCount: number;
  mountCount: number;
  installCount: number;
  serverStartCount: number;
  nativeInitCount: number;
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
  ) => Promise<{ needsInstall: boolean; reason: string; fingerprint: string }>;
  installDependencies: (options: {
    command: string;
    args: string[];
    ignoreScripts: boolean;
    signal?: AbortSignal;
  }) => Promise<{ ok: boolean; exitCode: number; error?: string }>;
  recordInstallComplete: (fingerprint: string) => void;
  isDevServerRunning: (projectId: string) => boolean;
  isDevServerStarting: (projectId: string) => boolean;
  startDevServer: (command: string, projectId: string, sessionId?: string | null) => Promise<boolean>;
  restartDevServer: (command: string, projectId: string) => Promise<boolean>;
  hasActivePreviewUrl: (projectId: string) => boolean;
  onAttachWatcher?: (container: unknown, projectId: string, isCancelled: () => boolean) => void;
  setWebContainerStage?: (stage: 'idle' | 'booting' | 'mounting_files' | 'runtime_ready' | 'installing' | 'starting_server' | 'ready' | 'error', errorMsg?: string) => void;
  getActiveRuntimeCount?: () => number;
}

export interface NativeRuntimeDriver {
  activateProject: (options: {
    projectId: string;
    runtimeId: NativeRuntimeId;
    files: ProjectFile[];
    trustLevel?: ProjectTrustLevel;
    importSource?: { repoFullName?: string; commitSha?: string };
    autoRun: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  stopOtherRuntimes?: () => Promise<void>;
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
};

const HEAVY_NATIVE_RUNTIMES = new Set<NativeRuntimeId>([
  'python',
  'wordpress',
  'ruby',
  'dotnet',
  'webr',
  'wasmer',
]);

function extractNestedCandidates(files: ProjectFile[]): CandidateTargetSummary[] {
  const candidates: CandidateTargetSummary[] = [];
  for (const file of files) {
    const clean = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean === 'package.json' || !clean.endsWith('/package.json')) continue;
    if (clean.split('/').length > 4) continue;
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

export class ProjectStartupCoordinator {
  private snapshot: ProjectStartupSnapshot = { ...INITIAL_SNAPSHOT, metrics: { ...INITIAL_METRICS } };
  private listeners = new Set<() => void>();
  private generation = 0;
  private activeAbort: AbortController | null = null;
  private inFlightPromise: Promise<ProjectStartupSnapshot> | null = null;
  private inFlightKey: string | null = null;
  private lastCompletedAutoKey: string | null = null;
  private stoppedProjects = new Set<string>();
  private failureCountByProject = new Map<string, number>();
  private lastRequestByProject = new Map<string, StartProjectRequest>();
  private metricsByProject = new Map<string, StartupMetrics>();
  private stageStartAt = 0;
  private currentStage: StartupCoordinatorStage = 'idle';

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

  public isExplicitlyStopped(projectId: string): boolean {
    return this.stoppedProjects.has(projectId);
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
    };
    this.notify();
  }

  public markStopped(projectId: string): void {
    this.stoppedProjects.add(projectId);
    if (this.snapshot.projectId === projectId) {
      this.cancel(projectId, 'Stopped by user.');
      this.snapshot = {
        ...this.snapshot,
        stage: 'awaiting_manual',
        explicitlyStopped: true,
        message: 'Runtime stopped. Automatic restart paused until you start it again.',
      };
      this.notify();
    }
  }

  public notifyPreviewReady(projectId: string): void {
    if (this.snapshot.projectId !== projectId) return;
    if (this.snapshot.stage === 'starting_server' || this.snapshot.stage === 'opening_preview') {
      this.commitStage(projectId, this.generation, 'ready', {
        message: 'Preview available.',
        error: null,
        failedStage: null,
      });
    }
  }

  public notifyServerListening(projectId: string): void {
    if (this.snapshot.projectId !== projectId) return;
    if (this.snapshot.stage === 'starting_server') {
      this.commitStage(projectId, this.generation, 'opening_preview', {
        message: 'Server listening. Opening preview...',
      });
    }
  }

  public notifyProjectSwitch(nextProjectId: string | null): void {
    if (this.snapshot.projectId && this.snapshot.projectId !== nextProjectId) {
      this.generation += 1;
      this.activeAbort?.abort();
      this.activeAbort = null;
      this.inFlightPromise = null;
      this.inFlightKey = null;
      this.lastCompletedAutoKey = null;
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

  public async retry(projectId: string, overrideRequest?: Partial<StartProjectRequest>): Promise<ProjectStartupSnapshot> {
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

    // Deduplicate identical concurrent calls (handles StrictMode double-mount & repeated effects)
    if (this.inFlightPromise && this.inFlightKey === activationKey) {
      return this.inFlightPromise;
    }

    // Do not restart an already-completed identical automatic activation
    if (trigger === 'auto' && this.lastCompletedAutoKey === activationKey && this.snapshot.projectId === projectId) {
      if (this.snapshot.stage === 'ready' || this.snapshot.stage === 'awaiting_trust' || this.snapshot.stage === 'awaiting_manual' || this.snapshot.stage === 'unsupported') {
        return Promise.resolve(this.snapshot);
      }
    }

    // Explicit stop guard: never resurrect automatically after user explicitly stopped
    if (trigger === 'auto' && this.stoppedProjects.has(projectId)) {
      return Promise.resolve(this.snapshot);
    }

    // Cancel any prior in-flight operation for a different generation
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
    const gen = ++this.generation;
    const abortController = new AbortController();
    this.activeAbort = abortController;
    this.inFlightKey = activationKey;

    const promise = this.runPipeline(request, gen, abortController.signal).finally(() => {
      if (this.inFlightPromise === promise) {
        this.inFlightPromise = null;
        this.inFlightKey = null;
      }
      if (this.activeAbort === abortController) {
        this.activeAbort = null;
      }
    });

    this.inFlightPromise = promise;
    return promise;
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

    // Reset snapshot metadata for a fresh run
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

    // Guest session isolation: never auto-boot heavy WebContainer
    if (isGuestSession && trigger === 'auto') {
      const staticOk = isStaticPreviewable(files, projectType);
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
      !(dependencies && Object.keys(dependencies).length > 0) &&
      !detectedNative &&
      isStaticPreviewable(files, projectType);
    const nestedCandidates =
      !cmdInfo.hasManifest && !staticOk && !detectedNative
        ? extractNestedCandidates(files)
        : [];

    // Check explicit user runtime override preference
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
    } else if (detectedNative) {
      selectedRuntimeId = `native:${detectedNative}`;
      isHeavyRuntime = HEAVY_NATIVE_RUNTIMES.has(detectedNative);
      requiresCrossOriginIsolation = detectedNative === 'wasmer';
    } else if (staticOk) {
      selectedRuntimeId = 'static-preview';
      isHeavyRuntime = false;
      requiresCrossOriginIsolation = false;
    } else if (nestedCandidates.length > 0 && !request.targetId) {
      // Monorepo / multi-candidate without explicit default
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
    } else if (
      cmdInfo.executionKind === 'unsupported' &&
      !detectedNative
    ) {
      selectedRuntimeId = 'unsupported';
      isHeavyRuntime = false;
      requiresCrossOriginIsolation = false;
    }

    const runtimeLabel = getRuntimeLabel(selectedRuntimeId);

    // 3. Unsupported project -> actionable explanation without booting
    if (selectedRuntimeId === 'unsupported') {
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

    // 4. Static HTML/CSS/JS -> instant static preview, ZERO WebContainer boot!
    if (selectedRuntimeId === 'static-preview') {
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
    const trustPolicy = request.evaluateTrust
      ? request.evaluateTrust(projectId, files)
      : (() => {
          const synced = runtimeTrustRegistry.syncProjectTrust({
            projectId,
            recordTrustLevel: request.trustLevel,
            source: request.importSource?.repoFullName,
            sourceRevision: request.importSource?.commitSha,
            files,
          });
          return evaluateAutoExecutionPolicy({
            files,
            trustLevel: synced.level,
            userConsented: synced.userConsented,
            expectedSourceRevision: request.importSource?.commitSha,
            consentedSourceRevision: synced.sourceRevision,
            expectedExecutionConfigHash: computeExecutionConfigHash(files),
            consentedExecutionConfigHash: synced.executionConfigHash,
          });
        })();

    if (trustPolicy.requiresConsent || !trustPolicy.canAutoStart || !trustPolicy.canAutoInstall) {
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
          this.notify();
        }
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        return this.snapshot;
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
    const signals = await collectBrowserCapabilitySignals({
      activeRuntimeCount: webcontainer.getActiveRuntimeCount?.() ?? 0,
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

    // 8. Native / WASM adapter path (Python, PHP, WordPress, jq, Ruby, etc.) -> ZERO WebContainer boot!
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

      this.commitStage(projectId, gen, 'preparing_runtime', {
        selectedRuntimeId,
        runtimeLabel,
        frameworkLabel,
        executionKind: 'native-runtime',
        resourceEvaluation: resourceEval,
        message: `Initializing ${runtimeLabel}...`,
      });

      try {
        await nativeRuntime.stopOtherRuntimes?.();
        if (isStale()) return this.snapshot;
        metrics.nativeInitCount += 1;
        // Do NOT arbitrarily execute standalone scripts on auto-activation; prepare environment only
        const res = await nativeRuntime.activateProject({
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
        this.commitStage(projectId, gen, 'ready', {
          selectedRuntimeId,
          runtimeLabel,
          frameworkLabel,
          executionKind: 'native-runtime',
          message: `${runtimeLabel} ready. Run your script when ready.`,
          error: null,
          failedStage: null,
        });
      } catch (err) {
        if (isStale()) return this.snapshot;
        const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
        this.recordFailure(projectId);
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

    // 9. WebContainer execution pipeline
    const canReuseHealthy = execSettings.reuseHealthyRuntime && trigger !== 'restart';

    // Validate package.json before booting/installing when present
    if (cmdInfo.manifestParseError) {
      const msg = sanitizeMessage(
        cmdInfo.runtimeWarning || `Invalid package.json: ${cmdInfo.manifestParseError}`,
      );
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
      // Stage: preparing_runtime (boot or reuse healthy container)
      const shouldReuseInstance = canReuseHealthy && webcontainer.hasInstance();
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
      container = await webcontainer.boot();
      if (isStale()) return this.snapshot;

      // Stage: mounting_workspace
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

      // Ensure primary terminal session exists & attach watcher
      const sessionId = await webcontainer.ensureTerminalSession(container, projectId);
      if (isStale()) return this.snapshot;
      webcontainer.onAttachWatcher?.(container, projectId, isStale);

      // Stage: installing_dependencies
      if (isAutoBlockedByManualMode()) {
        this.commitStage(projectId, gen, 'awaiting_manual', {
          message: 'Switched to Manual mode. Automatic dependency install paused.',
        });
        return this.snapshot;
      }
      const selectedTarget = request.targetId
        ? nestedCandidates.find((c) => c.id === request.targetId) ?? null
        : null;
      const targetPrefix = selectedTarget ? `${selectedTarget.path}/` : '';
      const hasManifest =
        Boolean(selectedTarget) ||
        cmdInfo.hasManifest ||
        Boolean(dependencies && Object.keys(dependencies).length > 0);
      if (hasManifest && retryFromStage !== 'starting_server') {
        const scopedFiles = selectedTarget
          ? files.filter((f) => (f.path || '').replace(/^\/+/, '').startsWith(targetPrefix)).map((f) => ({
              ...f,
              path: (f.path || '').replace(/^\/+/, '').slice(targetPrefix.length),
            }))
          : files;
        const depCheck = await webcontainer.needsDependencyInstall(scopedFiles, dependencies, projectType);
        if (isStale()) return this.snapshot;

        if (depCheck.needsInstall) {
          const allowInstall =
            trigger === 'install-only' ||
            trigger === 'retry' ||
            trigger === 'manual-start' ||
            trigger === 'restart' ||
            execSettings.autoInstallDependencies;

          if (!allowInstall) {
            webcontainer.setWebContainerStage?.('runtime_ready');
            this.commitStage(projectId, gen, 'ready', {
              missingDependencies: true,
              error: null,
              failedStage: null,
              message:
                'Dependencies are missing and Auto Install is disabled. Click Install Dependencies to continue.',
            });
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

          this.commitStage(projectId, gen, 'installing_dependencies', {
            missingDependencies: true,
            message: `Installing dependencies with ${cmdInfo.packageManager}...`,
          });
          metrics.installCount += 1;
          const installArgs =
            cmdInfo.installArgs ||
            getPackageManagerInstallArgs(cmdInfo.packageManager, cmdInfo.packageManagerVersion);
          const installRes = await webcontainer.installDependencies({
            command: cmdInfo.packageManager,
            args: selectedTarget ? [...installArgs, '--prefix', selectedTarget.path] : installArgs,
            ignoreScripts: trustPolicy.useIgnoreScripts,
            signal,
          });
          if (isStale()) return this.snapshot;

          if (!installRes.ok) {
            const msg = sanitizeMessage(
              installRes.error || `${cmdInfo.packageManager} install exited with code ${installRes.exitCode}.`,
            );
            this.recordFailure(projectId);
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
            if (trigger === 'auto') {
              this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
            }
            return this.snapshot;
          }

          webcontainer.recordInstallComplete(depCheck.fingerprint);
        }
      }

      if (trigger === 'install-only') {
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

      // Script-only / CLI / test-runner projects: prepare environment only, never auto-run arbitrary scripts
      if (cmdInfo.executionKind === 'cli-only' || cmdInfo.executionKind === 'test-runner') {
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
        const msg =
          'No dev, start, or serve script found in package.json. Run commands manually in Terminal.';
        webcontainer.setWebContainerStage?.('runtime_ready');
        this.commitStage(projectId, gen, 'ready', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message: msg,
        });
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

      // Check Auto Start Development Server preference for automatic triggers
      if (trigger === 'auto' && !execSettings.autoStartDevServer) {
        webcontainer.setWebContainerStage?.('runtime_ready');
        this.failureCountByProject.delete(projectId);
        this.commitStage(projectId, gen, 'ready', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message:
            'Workspace ready. Auto Start Development Server is disabled. Click Start Dev Server when ready.',
        });
        this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        return this.snapshot;
      }

      // Reuse already healthy running server if enabled
      if (canReuseHealthy && webcontainer.isDevServerRunning(projectId)) {
        const previewReady = webcontainer.hasActivePreviewUrl(projectId);
        this.failureCountByProject.delete(projectId);
        this.commitStage(projectId, gen, previewReady ? 'ready' : 'opening_preview', {
          missingDependencies: false,
          error: null,
          failedStage: null,
          message: previewReady
            ? 'Reusing active development server.'
            : 'Development server listening. Opening preview...',
        });
        if (trigger === 'auto') {
          this.lastCompletedAutoKey = request.activationKey ?? `${projectId}::auto`;
        }
        return this.snapshot;
      }

      // Stage: starting_server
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

      // If preview URL is already active, advance to ready; otherwise stay in starting_server until server-ready
      if (webcontainer.hasActivePreviewUrl(projectId)) {
        this.commitStage(projectId, gen, 'opening_preview', {
          message: 'Server listening. Opening preview...',
        });
      }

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

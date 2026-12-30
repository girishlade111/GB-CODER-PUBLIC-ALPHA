/**
 * Unified Multi-Runtime Terminal Profiles & Session Store (FEATURE-012).
 *
 * Pure TypeScript module (zero heavy runtime/worker imports) providing:
 * - Runtime profile detection strictly from actual ProjectExecutionTarget[]
 * - Honest capability metadata per adapter (no fabricated Linux shells)
 * - Effective default profile resolution (project override -> global -> auto)
 * - File-to-runtime profile matching and cross-runtime mismatch hints
 *   (hints only: never silently executes input in a different runtime)
 * - Independent project-scoped console session store with bounded buffers,
 *   memory-only history, isolated Python namespace IDs, stale-generation
 *   guards, and mixed-runtime split pane state.
 */

import type { ProjectExecutionTarget } from './executionPlan.ts';
import type { TargetLifecycleStage } from './projectStartupCoordinator.ts';
import {
  runtimeExecutionSettingsStore,
  type TerminalProfilePreference,
} from './executionSettings.ts';
import { redactRuntimeSecrets } from './executionPolicy.ts';

export type TerminalProfileId =
  | 'node'
  | 'python'
  | 'jq'
  | 'micropython'
  | 'quickjs'
  | 'wasmoon'
  | 'fengari'
  | 'webr'
  | 'swi-prolog'
  | 'ruby'
  | 'task'
  | 'output'
  | 'workspace';

export type TerminalExecutionType =
  | 'pty-shell'
  | 'interactive-repl'
  | 'filter-console'
  | 'task-output'
  | 'workspace-ops';

export interface TerminalProfileCapabilities {
  stdin: boolean;
  interrupt: boolean;
  persistentState: boolean;
  multiline: boolean;
  clearOutputOnly: boolean;
  resetState: boolean;
  restartSession: boolean;
  history: boolean;
  ansi: boolean;
  readOnly: boolean;
  honestModeLabel: string;
  limitations: string[];
}

export interface DetectedTerminalProfile {
  key: string;
  profileId: TerminalProfileId;
  targetId: string;
  runtimeId: string;
  adapter: string;
  label: string;
  fullLabel: string;
  icon: string;
  executionType: TerminalExecutionType;
  rootDir: string;
  cwd: string;
  available: boolean;
  disabledReason?: string;
  runtimeStage: TargetLifecycleStage | 'idle' | 'unavailable';
  needsInitialization: boolean;
  capabilities: TerminalProfileCapabilities;
  description: string;
}

export type ConsoleSessionStatus =
  | 'idle'
  | 'queued'
  | 'waiting_resources'
  | 'initializing'
  | 'ready'
  | 'busy'
  | 'stopped'
  | 'disconnected'
  | 'exited'
  | 'error'
  | 'awaiting_trust';

export interface ConsoleEntry {
  id: string;
  stream: 'stdin' | 'stdout' | 'stderr' | 'result' | 'system';
  text: string;
  at: number;
}

export interface UnifiedConsoleSession {
  sessionId: string;
  projectId: string;
  targetId: string;
  runtimeId: string;
  profileId: TerminalProfileId;
  executionType: TerminalExecutionType;
  runtimeGeneration: number;
  title: string;
  icon: string;
  cwd: string;
  rootDir: string;
  status: ConsoleSessionStatus;
  statusDetail: string | null;
  exitCode: number | null;
  outputEpoch: number;
  createdAt: number;
  lastActivityAt: number;
  history: string[];
  entries: ConsoleEntry[];
  capabilities: TerminalProfileCapabilities;
  /** Isolated interpreter namespace ID inside the worker (Python consoles). */
  namespaceId: string;
  /** Optional selected JSON file path for jq filter console. */
  jqInputPath: string;
  /** Optional inline JSON payload when user enters custom JSON in jq console. */
  jqInlineJson: string;
  jqInputMode: 'file' | 'inline';
  jqFlags: string[];
  readOnly: boolean;
  /** In-memory running request counter to prevent duplicate concurrent submissions. */
  pendingRequestId: number | null;
  disposed: boolean;
}

export interface TerminalPaneRef {
  kind: 'pty' | 'console';
  sessionId: string;
}

export interface CrossRuntimeHint {
  suggestedProfileId: TerminalProfileId;
  suggestedLabel: string;
  reason: string;
}

export interface EffectiveProfileResolution {
  requested: TerminalProfilePreference;
  source: 'project-override' | 'global' | 'auto';
  profile: DetectedTerminalProfile | null;
  fallbackProfile: DetectedTerminalProfile | null;
  unavailableReason?: string;
}

export const MAX_CONSOLE_ENTRIES = 500;
export const MAX_CONSOLE_HISTORY = 100;
export const DEFAULT_CONSOLE_SPLIT_RATIO = 0.5;

const SUPPORTED_REPL_NATIVE_IDS = new Set<string>([
  'python',
  'micropython',
  'quickjs',
  'wasmoon',
  'fengari',
  'webr',
  'swi-prolog',
  'ruby',
]);

const PROFILE_META: Record<
  TerminalProfileId,
  { shortLabel: string; icon: string; executionType: TerminalExecutionType }
> = {
  node: { shortLabel: 'Node', icon: 'terminal', executionType: 'pty-shell' },
  python: { shortLabel: 'Python', icon: 'symbol-misc', executionType: 'interactive-repl' },
  jq: { shortLabel: 'jq', icon: 'json', executionType: 'filter-console' },
  micropython: { shortLabel: 'MicroPython', icon: 'circuit-board', executionType: 'interactive-repl' },
  quickjs: { shortLabel: 'QuickJS', icon: 'code', executionType: 'interactive-repl' },
  wasmoon: { shortLabel: 'Lua', icon: 'code', executionType: 'interactive-repl' },
  fengari: { shortLabel: 'Lua 5.3', icon: 'code', executionType: 'interactive-repl' },
  webr: { shortLabel: 'R', icon: 'graph-line', executionType: 'interactive-repl' },
  'swi-prolog': { shortLabel: 'Prolog', icon: 'symbol-boolean', executionType: 'interactive-repl' },
  ruby: { shortLabel: 'Ruby', icon: 'ruby', executionType: 'interactive-repl' },
  task: { shortLabel: 'Task', icon: 'tools', executionType: 'task-output' },
  output: { shortLabel: 'Output', icon: 'output', executionType: 'task-output' },
  workspace: { shortLabel: 'Workspace', icon: 'folder', executionType: 'workspace-ops' },
};

export function normalizeCwd(rootDir?: string): string {
  const clean = (rootDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return clean ? `/${clean}` : '/';
}

export function formatConciseSessionLabel(
  kindLabel: string,
  profileShortLabel: string,
  rootDir?: string,
): string {
  const cleanRoot = (rootDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const qualifier = cleanRoot ? cleanRoot.split('/').pop() || cleanRoot : profileShortLabel;
  if (qualifier.toLowerCase() === kindLabel.toLowerCase()) {
    return kindLabel;
  }
  return `${kindLabel} · ${qualifier}`;
}

export function getCapabilitiesForProfile(profileId: TerminalProfileId): TerminalProfileCapabilities {
  if (profileId === 'node') {
    return {
      stdin: true,
      interrupt: true,
      persistentState: true,
      multiline: true,
      clearOutputOnly: true,
      resetState: false,
      restartSession: true,
      history: true,
      ansi: true,
      readOnly: false,
      honestModeLabel: 'WebContainer jsh shell',
      limitations: [
        'Runs inside browser WebContainer sandbox (requires cross-origin isolation).',
        'Supports npm, node, ANSI colors, shell history, and Ctrl+C.',
      ],
    };
  }
  if (profileId === 'python') {
    return {
      stdin: true,
      interrupt: true,
      persistentState: true,
      multiline: true,
      clearOutputOnly: true,
      resetState: true,
      restartSession: true,
      history: true,
      ansi: false,
      readOnly: false,
      honestModeLabel: 'Pyodide WASM Python 3.12 console',
      limitations: [
        'Runs CPython 3.12 inside an isolated Pyodide Web Worker.',
        'Isolated namespace per console session; variables persist across inputs.',
        'Not a Linux shell: no native pip wheels, raw TCP/WSGI/ASGI sockets, or subprocesses.',
        'Interrupt restarts the worker (state does not survive worker restart).',
      ],
    };
  }
  if (profileId === 'jq') {
    return {
      stdin: true,
      interrupt: true,
      persistentState: false,
      multiline: false,
      clearOutputOnly: true,
      resetState: false,
      restartSession: true,
      history: true,
      ansi: false,
      readOnly: false,
      honestModeLabel: 'jq-wasm 1.8.2 filter console',
      limitations: [
        'Runs jq 1.8.2 inside an isolated Web Worker on selected JSON file or inline JSON.',
        'Not an interactive shell: no piping or arbitrary filesystem commands.',
      ],
    };
  }
  if (SUPPORTED_REPL_NATIVE_IDS.has(profileId)) {
    const meta = PROFILE_META[profileId];
    return {
      stdin: true,
      interrupt: true,
      persistentState: true,
      multiline: true,
      clearOutputOnly: true,
      resetState: true,
      restartSession: true,
      history: true,
      ansi: false,
      readOnly: false,
      honestModeLabel: `${meta.shortLabel} WASM worker console`,
      limitations: [
        `Runs ${meta.shortLabel} inside an isolated browser WASM worker (compute only).`,
        'Not a Linux shell or OS terminal.',
      ],
    };
  }
  if (profileId === 'workspace') {
    return {
      stdin: true,
      interrupt: false,
      persistentState: false,
      multiline: false,
      clearOutputOnly: true,
      resetState: false,
      restartSession: false,
      history: true,
      ansi: true,
      readOnly: false,
      honestModeLabel: 'Workspace operations (no runtime booted)',
      limitations: [
        'Read and manifest inspection commands only. No real shell or runtime booted.',
      ],
    };
  }
  return {
    stdin: false,
    interrupt: false,
    persistentState: false,
    multiline: false,
    clearOutputOnly: true,
    resetState: false,
    restartSession: false,
    history: false,
    ansi: false,
    readOnly: true,
    honestModeLabel: 'Read-only output session',
    limitations: ['Non-interactive output stream only.'],
  };
}

export function detectTerminalProfiles(options: {
  targets: ProjectExecutionTarget[];
  targetStages?: Record<string, TargetLifecycleStage>;
  isWebContainerSupported: boolean;
  trustAllowed: boolean;
  trustReason?: string;
}): DetectedTerminalProfile[] {
  const { targets, targetStages = {}, isWebContainerSupported, trustAllowed, trustReason } = options;
  const profiles: DetectedTerminalProfile[] = [];
  const seenKeys = new Set<string>();

  const add = (p: DetectedTerminalProfile) => {
    if (seenKeys.has(p.key)) return;
    seenKeys.add(p.key);
    profiles.push(p);
  };

  for (const t of targets) {
    if (t.runtimeId === 'unsupported' || t.runtimeId === 'static-preview' || t.runtimeId === 'none') {
      continue;
    }

    const stage: TargetLifecycleStage | 'idle' = targetStages[t.targetId] ?? 'detected';
    const isRunning = stage === 'ready' || stage === 'running';

    if (t.runtimeId === 'webcontainer') {
      const available = isWebContainerSupported && trustAllowed;
      const disabledReason = !isWebContainerSupported
        ? 'Requires cross-origin isolation (COOP/COEP headers) for WebContainer.'
        : !trustAllowed
          ? (trustReason || 'Trust & Run approval required before starting Node.js terminal.')
          : undefined;
      add({
        key: `node::${t.targetId}`,
        profileId: 'node',
        targetId: t.targetId,
        runtimeId: t.runtimeId,
        adapter: t.adapter,
        label: t.rootDir ? `Node.js (${t.rootDir})` : 'Node.js',
        fullLabel: t.rootDir ? `Node.js · ${t.rootDir}` : 'Node.js · root',
        icon: PROFILE_META.node.icon,
        executionType: 'pty-shell',
        rootDir: t.rootDir,
        cwd: normalizeCwd(t.rootDir),
        available,
        disabledReason,
        runtimeStage: stage,
        needsInitialization: !isRunning,
        capabilities: getCapabilitiesForProfile('node'),
        description: t.rootDir ? `Interactive jsh shell in /${t.rootDir}` : 'Interactive WebContainer jsh shell',
      });
      continue;
    }

    if (t.runtimeId.startsWith('native:') && t.nativeRuntimeId) {
      const nativeId = t.nativeRuntimeId;
      if (nativeId === 'jq') {
        const disabledReason = !trustAllowed
          ? (trustReason || 'Trust & Run approval required before running jq.')
          : undefined;
        add({
          key: `jq::${t.targetId}`,
          profileId: 'jq',
          targetId: t.targetId,
          runtimeId: t.runtimeId,
          adapter: t.adapter,
          label: t.rootDir ? `jq (${t.rootDir})` : 'jq',
          fullLabel: t.rootDir ? `jq · ${t.rootDir}` : 'jq · root',
          icon: PROFILE_META.jq.icon,
          executionType: 'filter-console',
          rootDir: t.rootDir,
          cwd: normalizeCwd(t.rootDir),
          available: trustAllowed,
          disabledReason,
          runtimeStage: stage,
          needsInitialization: !isRunning,
          capabilities: getCapabilitiesForProfile('jq'),
          description: 'jq 1.8.2 WASM filter input/output console',
        });
        continue;
      }

      if (SUPPORTED_REPL_NATIVE_IDS.has(nativeId)) {
        const profileId = nativeId as TerminalProfileId;
        const meta = PROFILE_META[profileId];
        const disabledReason = !trustAllowed
          ? (trustReason || `Trust & Run approval required before starting ${meta.shortLabel} console.`)
          : undefined;
        add({
          key: `${profileId}::${t.targetId}`,
          profileId,
          targetId: t.targetId,
          runtimeId: t.runtimeId,
          adapter: t.adapter,
          label: t.rootDir ? `${meta.shortLabel} (${t.rootDir})` : meta.shortLabel,
          fullLabel: t.rootDir ? `${meta.shortLabel} · ${t.rootDir}` : `${meta.shortLabel} · root`,
          icon: meta.icon,
          executionType: 'interactive-repl',
          rootDir: t.rootDir,
          cwd: normalizeCwd(t.rootDir),
          available: trustAllowed,
          disabledReason,
          runtimeStage: stage,
          needsInitialization: !isRunning,
          capabilities: getCapabilitiesForProfile(profileId),
          description: `${getCapabilitiesForProfile(profileId).honestModeLabel}${t.rootDir ? ` (${t.rootDir})` : ''}`,
        });
        continue;
      }

      // Non-interactive native adapters (php, wordpress, dotnet, wasmer):
      // expose honest read-only output session instead of a fake shell prompt.
      add({
        key: `output::${t.targetId}`,
        profileId: 'output',
        targetId: t.targetId,
        runtimeId: t.runtimeId,
        adapter: t.adapter,
        label: t.rootDir ? `${t.label} Output` : `${t.label} Output`,
        fullLabel: t.rootDir ? `Output · ${t.rootDir}` : `Output · ${t.adapter}`,
        icon: PROFILE_META.output.icon,
        executionType: 'task-output',
        rootDir: t.rootDir,
        cwd: normalizeCwd(t.rootDir),
        available: trustAllowed,
        disabledReason: !trustAllowed ? (trustReason || 'Trust & Run approval required.') : undefined,
        runtimeStage: stage,
        needsInitialization: !isRunning,
        capabilities: getCapabilitiesForProfile('output'),
        description: `Read-only runtime output for ${t.label} (no interactive shell).`,
      });
    }
  }

  // If project has no detected Node target yet and WebContainer is supported,
  // still expose a clean root Node.js shell only when there are no non-Node primary targets,
  // OR always expose root Node shell when WebContainer is supported?
  // Requirement: "Detect available profiles from actual project targets and adapter descriptors. Do not expose unsupported shells."
  // Only add root Workspace fallback when zero runnable profiles exist (or COOP/COEP missing).
  if (profiles.length === 0) {
    if (isWebContainerSupported) {
      add({
        key: 'node::wc:root',
        profileId: 'node',
        targetId: 'wc:root',
        runtimeId: 'webcontainer',
        adapter: 'webcontainer',
        label: 'Node.js',
        fullLabel: 'Node.js · root',
        icon: PROFILE_META.node.icon,
        executionType: 'pty-shell',
        rootDir: '',
        cwd: '/',
        available: trustAllowed,
        disabledReason: !trustAllowed
          ? (trustReason || 'Trust & Run approval required before starting Node.js terminal.')
          : undefined,
        runtimeStage: 'idle',
        needsInitialization: true,
        capabilities: getCapabilitiesForProfile('node'),
        description: 'Interactive WebContainer jsh shell (root)',
      });
    } else {
      add({
        key: 'workspace::local',
        profileId: 'workspace',
        targetId: 'local:workspace',
        runtimeId: 'local',
        adapter: 'local-shell',
        label: 'Workspace Operations',
        fullLabel: 'Workspace · read-only',
        icon: PROFILE_META.workspace.icon,
        executionType: 'workspace-ops',
        rootDir: '',
        cwd: '/',
        available: trustAllowed,
        disabledReason: !trustAllowed
          ? (trustReason || 'Trust & Run approval required.')
          : undefined,
        runtimeStage: 'idle',
        needsInitialization: false,
        capabilities: getCapabilitiesForProfile('workspace'),
        description: 'Workspace inspection commands (WebContainer requires COOP/COEP headers).',
      });
    }
  }

  return profiles;
}

export function resolveEffectiveDefaultProfile(
  projectId: string | null | undefined,
  detectedProfiles: DetectedTerminalProfile[],
  primaryTargetId?: string | null,
): EffectiveProfileResolution {
  const pref = runtimeExecutionSettingsStore.resolveEffectiveTerminalProfile(projectId);
  const requested = pref.effectiveProfile;
  const available = detectedProfiles.filter((p) => p.available);

  const pickAuto = (): DetectedTerminalProfile | null => {
    if (primaryTargetId) {
      const primaryMatch = detectedProfiles.find(
        (p) => p.targetId === primaryTargetId && p.executionType !== 'task-output',
      );
      if (primaryMatch?.available) return primaryMatch;
    }
    return (
      available.find((p) => p.profileId === 'node') ??
      available.find((p) => p.profileId === 'python') ??
      available.find((p) => p.profileId === 'jq') ??
      available[0] ??
      detectedProfiles[0] ??
      null
    );
  };

  if (requested === 'auto') {
    const autoProfile = pickAuto();
    return {
      requested: 'auto',
      source: 'auto',
      profile: autoProfile,
      fallbackProfile: null,
      unavailableReason: autoProfile && !autoProfile.available ? autoProfile.disabledReason : undefined,
    };
  }

  const exact = detectedProfiles.find((p) => p.profileId === requested);
  if (exact && exact.available) {
    return {
      requested,
      source: pref.source,
      profile: exact,
      fallbackProfile: null,
    };
  }

  const fallback = pickAuto();
  return {
    requested,
    source: pref.source,
    profile: null,
    fallbackProfile: fallback,
    unavailableReason: exact
      ? (exact.disabledReason || `${exact.label} runtime is currently unavailable.`)
      : `Preferred profile "${requested}" is not detected in this project.`,
  };
}

export function inferProfileForFile(
  filePath: string | null | undefined,
  detectedProfiles: DetectedTerminalProfile[],
): DetectedTerminalProfile | null {
  if (!filePath) return null;
  const lower = filePath.toLowerCase();
  const find = (pid: TerminalProfileId) =>
    detectedProfiles.find((p) => p.profileId === pid) ?? null;

  if (lower.endsWith('.py')) {
    return find('python') ?? find('micropython');
  }
  if (lower.endsWith('.jq')) {
    return find('jq');
  }
  if (lower.endsWith('.lua')) {
    return find('wasmoon') ?? find('fengari');
  }
  if (lower.endsWith('.rb')) {
    return find('ruby');
  }
  if (lower.endsWith('.r') || lower.endsWith('.rmd')) {
    return find('webr');
  }
  if (lower.endsWith('.pl') || lower.endsWith('.prolog')) {
    return find('swi-prolog');
  }
  if (/\.(mjs|cjs|js|ts|jsx|tsx|sh)$/i.test(lower)) {
    return find('node') ?? find('quickjs');
  }
  return null;
}

/**
 * Identifies high-confidence cross-runtime input mismatches so the UI can offer
 * an explicit user-controlled action to open the matching profile.
 * NEVER executes or silently reroutes user input.
 */
export function detectCrossRuntimeCommandHint(
  rawInput: string,
  currentProfileId: TerminalProfileId,
  detectedProfiles: DetectedTerminalProfile[],
): CrossRuntimeHint | null {
  const input = (rawInput || '').trim();
  if (!input) return null;

  const hasProfile = (pid: TerminalProfileId) =>
    detectedProfiles.some((p) => p.profileId === pid && p.available);

  if (currentProfileId === 'node') {
    if (/^(?:python3?|py)\s+/i.test(input) && hasProfile('python')) {
      return {
        suggestedProfileId: 'python',
        suggestedLabel: 'Open Python Console',
        reason: 'This project has a Pyodide Python console. Node.js WebContainer does not provide a native python3 binary.',
      };
    }
    if (/^jq\s+/i.test(input) && hasProfile('jq')) {
      return {
        suggestedProfileId: 'jq',
        suggestedLabel: 'Open jq Console',
        reason: 'This project has a jq-wasm console. Use it to run jq filters against JSON files.',
      };
    }
  }

  if (currentProfileId === 'python' || currentProfileId === 'micropython') {
    if (/^(?:npm|pnpm|yarn|npx|node)\s+/i.test(input) && hasProfile('node')) {
      return {
        suggestedProfileId: 'node',
        suggestedLabel: 'Open Node.js Terminal',
        reason: 'Shell and package-manager commands belong in the Node.js WebContainer terminal, not the Python console.',
      };
    }
    if (/^(?:cd|ls|pwd|echo|cat|mkdir|rm)\s/i.test(input) && hasProfile('node')) {
      return {
        suggestedProfileId: 'node',
        suggestedLabel: 'Open Node.js Terminal',
        reason: 'This is a Python interpreter console, not a Linux shell.',
      };
    }
    if (/^jq\s+/i.test(input) && hasProfile('jq')) {
      return {
        suggestedProfileId: 'jq',
        suggestedLabel: 'Open jq Console',
        reason: 'jq filter commands run in the jq-wasm console.',
      };
    }
  }

  return null;
}

export function mapTargetStageToConsoleStatus(stage: TargetLifecycleStage): ConsoleSessionStatus {
  switch (stage) {
    case 'queued':
      return 'queued';
    case 'waiting_resources':
      return 'waiting_resources';
    case 'preparing':
    case 'installing':
      return 'initializing';
    case 'ready':
      return 'ready';
    case 'running':
      return 'busy';
    case 'stopping':
    case 'stopped':
    case 'cancelled':
      return 'stopped';
    case 'awaiting_trust':
      return 'awaiting_trust';
    case 'failed':
    case 'unsupported':
      return 'error';
    default:
      return 'idle';
  }
}

export interface CreateConsoleSessionInput {
  projectId: string;
  targetId: string;
  runtimeId: string;
  profileId: TerminalProfileId;
  executionType: TerminalExecutionType;
  rootDir?: string;
  title?: string;
  runtimeGeneration?: number;
  status?: ConsoleSessionStatus;
  statusDetail?: string | null;
  jqInputPath?: string;
  readOnly?: boolean;
}

function cloneSession(s: UnifiedConsoleSession): UnifiedConsoleSession {
  return {
    ...s,
    history: [...s.history],
    entries: s.entries.map((e) => ({ ...e })),
    jqFlags: [...s.jqFlags],
  };
}

export class TerminalProfileSessionStore {
  private sessions = new Map<string, UnifiedConsoleSession>();
  private listeners = new Set<() => void>();
  private version = 0;
  private seq = 1;
  private entrySeq = 1;

  // Mixed-runtime split layout state per project (preserves state across project switches!)
  private leftPaneByProject = new Map<string, TerminalPaneRef | null>();
  private rightPaneByProject = new Map<string, TerminalPaneRef | null>();
  private focusedPaneByProject = new Map<string, 'left' | 'right'>();
  private cachedAllSessions: UnifiedConsoleSession[] = [];

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getVersion = (): number => this.version;

  private notify(): void {
    this.version += 1;
    this.cachedAllSessions = Array.from(this.sessions.values()).map(cloneSession);
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
  }

  public listAllSessions = (): UnifiedConsoleSession[] => this.cachedAllSessions;

  public listProjectSessions(projectId: string): UnifiedConsoleSession[] {
    return this.cachedAllSessions.filter((s) => s.projectId === projectId && !s.disposed);
  }

  public getSession(sessionId: string): UnifiedConsoleSession | null {
    const rec = this.sessions.get(sessionId);
    return rec && !rec.disposed ? cloneSession(rec) : null;
  }

  public createSession(input: CreateConsoleSessionInput): UnifiedConsoleSession {
    const idNum = this.seq++;
    const sessionId = `console-${input.profileId}-${Date.now()}-${idNum}`;
    const meta = PROFILE_META[input.profileId] ?? PROFILE_META.output;
    const existingSameProfile = Array.from(this.sessions.values()).filter(
      (s) =>
        !s.disposed &&
        s.projectId === input.projectId &&
        s.profileId === input.profileId &&
        s.targetId === input.targetId,
    ).length;
    const baseLabel = input.title
      ? input.title
      : existingSameProfile === 0
        ? formatConciseSessionLabel(meta.shortLabel, meta.shortLabel, input.rootDir)
        : formatConciseSessionLabel(`${meta.shortLabel} ${existingSameProfile + 1}`, meta.shortLabel, input.rootDir);

    const now = Date.now();
    const record: UnifiedConsoleSession = {
      sessionId,
      projectId: input.projectId,
      targetId: input.targetId,
      runtimeId: input.runtimeId,
      profileId: input.profileId,
      executionType: input.executionType,
      runtimeGeneration: input.runtimeGeneration ?? 0,
      title: baseLabel,
      icon: meta.icon,
      cwd: normalizeCwd(input.rootDir),
      rootDir: (input.rootDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''),
      status: input.status ?? 'idle',
      statusDetail: input.statusDetail ?? null,
      exitCode: null,
      outputEpoch: 0,
      createdAt: now,
      lastActivityAt: now,
      history: [],
      entries: [],
      capabilities: getCapabilitiesForProfile(input.profileId),
      namespaceId: `ns-${idNum}-${now}`,
      jqInputPath: input.jqInputPath ?? '',
      jqInlineJson: '',
      jqInputMode: input.jqInputPath ? 'file' : 'inline',
      jqFlags: [],
      readOnly: Boolean(input.readOnly || input.executionType === 'task-output'),
      pendingRequestId: null,
      disposed: false,
    };

    this.sessions.set(sessionId, record);
    this.notify();
    return cloneSession(record);
  }

  public renameSession(sessionId: string, newTitle: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return;
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    rec.title = trimmed.slice(0, 80);
    rec.lastActivityAt = Date.now();
    this.notify();
  }

  public setSessionStatus(
    sessionId: string,
    status: ConsoleSessionStatus,
    statusDetail?: string | null,
    extra?: { exitCode?: number | null; runtimeGeneration?: number; pendingRequestId?: number | null },
  ): void {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return;
    rec.status = status;
    if (statusDetail !== undefined) rec.statusDetail = statusDetail;
    if (extra?.exitCode !== undefined) rec.exitCode = extra.exitCode;
    if (extra?.runtimeGeneration !== undefined) rec.runtimeGeneration = extra.runtimeGeneration;
    if (extra?.pendingRequestId !== undefined) rec.pendingRequestId = extra.pendingRequestId;
    rec.lastActivityAt = Date.now();
    this.notify();
  }

  public appendEntry(
    sessionId: string,
    stream: ConsoleEntry['stream'],
    rawText: string,
    expectedGeneration?: number,
  ): boolean {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return false;
    if (expectedGeneration !== undefined && rec.runtimeGeneration !== expectedGeneration) {
      return false;
    }
    const text = redactRuntimeSecrets(String(rawText ?? ''));
    const entry: ConsoleEntry = {
      id: `ce-${this.entrySeq++}`,
      stream,
      text,
      at: Date.now(),
    };
    rec.entries.push(entry);
    if (rec.entries.length > MAX_CONSOLE_ENTRIES) {
      rec.entries.splice(0, rec.entries.length - MAX_CONSOLE_ENTRIES);
    }
    rec.lastActivityAt = entry.at;
    this.notify();
    return true;
  }

  public recordHistory(sessionId: string, rawInput: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return;
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    const limit = runtimeExecutionSettingsStore.getGlobalSettings().terminalHistoryLimit || MAX_CONSOLE_HISTORY;
    if (rec.history[rec.history.length - 1] !== trimmed) {
      rec.history.push(trimmed);
    }
    if (rec.history.length > limit) {
      rec.history.splice(0, rec.history.length - limit);
    }
    rec.lastActivityAt = Date.now();
    this.notify();
  }

  /** Clears visual output ONLY. Preserves Python interpreter variables and history. */
  public clearOutputOnly(sessionId: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return;
    rec.entries = [];
    rec.outputEpoch += 1;
    rec.lastActivityAt = Date.now();
    this.notify();
  }

  /** Advances namespace ID and generation when interpreter state is explicitly reset or restarted. */
  public bumpGeneration(sessionId: string, resetNamespaceId = false): number {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return 0;
    rec.runtimeGeneration += 1;
    rec.pendingRequestId = null;
    if (resetNamespaceId) {
      rec.namespaceId = `ns-${this.seq++}-${Date.now()}`;
    }
    rec.lastActivityAt = Date.now();
    this.notify();
    return rec.runtimeGeneration;
  }

  public updateJqConfig(
    sessionId: string,
    patch: Partial<Pick<UnifiedConsoleSession, 'jqInputPath' | 'jqInlineJson' | 'jqInputMode' | 'jqFlags'>>,
  ): void {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.disposed) return;
    if (patch.jqInputPath !== undefined) rec.jqInputPath = patch.jqInputPath;
    if (patch.jqInlineJson !== undefined) rec.jqInlineJson = patch.jqInlineJson;
    if (patch.jqInputMode !== undefined) rec.jqInputMode = patch.jqInputMode;
    if (patch.jqFlags !== undefined) rec.jqFlags = [...patch.jqFlags];
    rec.lastActivityAt = Date.now();
    this.notify();
  }

  public getOutputText(sessionId: string): string {
    const rec = this.sessions.get(sessionId);
    if (!rec) return '';
    return rec.entries
      .map((e) => {
        if (e.stream === 'stdin') return `> ${e.text}`;
        if (e.stream === 'result') return `= ${e.text}`;
        return e.text;
      })
      .join('\n');
  }

  public syncTargetStage(
    projectId: string,
    targetId: string,
    stage: TargetLifecycleStage,
    detail?: string | null,
  ): void {
    let changed = false;
    const mapped = mapTargetStageToConsoleStatus(stage);
    for (const rec of this.sessions.values()) {
      if (rec.disposed || rec.projectId !== projectId || rec.targetId !== targetId) continue;
      // Preserve 'busy' when our own console command is actively awaiting result and coordinator says 'ready'
      if (rec.pendingRequestId !== null && mapped === 'ready') continue;
      // When target stops externally, advance generation so any late responses are dropped
      if (stage === 'stopped' || stage === 'cancelled' || stage === 'failed') {
        if (rec.status !== 'stopped' && rec.status !== 'disconnected' && rec.status !== 'error') {
          rec.runtimeGeneration += 1;
          rec.pendingRequestId = null;
          rec.status = stage === 'failed' ? 'error' : 'disconnected';
          rec.statusDetail =
            detail ??
            (stage === 'failed'
              ? 'Runtime failed. Reinitialize to reconnect.'
              : 'Runtime stopped. Previous interpreter state does not survive restart.');
          changed = true;
        }
        continue;
      }
      if (rec.status !== mapped || (detail !== undefined && rec.statusDetail !== detail)) {
        rec.status = mapped;
        if (detail !== undefined) rec.statusDetail = detail;
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  public closeSession(sessionId: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec) return;
    rec.disposed = true;
    rec.runtimeGeneration += 1;
    rec.pendingRequestId = null;
    this.sessions.delete(sessionId);

    const projectId = rec.projectId;
    const left = this.leftPaneByProject.get(projectId);
    const right = this.rightPaneByProject.get(projectId);
    if (left?.kind === 'console' && left.sessionId === sessionId) {
      if (right) {
        this.leftPaneByProject.set(projectId, right);
        this.rightPaneByProject.set(projectId, null);
        this.focusedPaneByProject.set(projectId, 'left');
      } else {
        this.leftPaneByProject.set(projectId, null);
      }
    } else if (right?.kind === 'console' && right.sessionId === sessionId) {
      this.rightPaneByProject.set(projectId, null);
      this.focusedPaneByProject.set(projectId, 'left');
    }

    this.notify();
  }

  public teardownProject(projectId: string): void {
    let changed = false;
    for (const [id, rec] of Array.from(this.sessions.entries())) {
      if (rec.projectId !== projectId) continue;
      rec.disposed = true;
      rec.runtimeGeneration += 1;
      rec.pendingRequestId = null;
      this.sessions.delete(id);
      changed = true;
    }
    this.leftPaneByProject.delete(projectId);
    this.rightPaneByProject.delete(projectId);
    this.focusedPaneByProject.delete(projectId);
    if (changed) this.notify();
  }

  // Pane state helpers for mixed-runtime splits
  public getPaneLayout(projectId: string): {
    left: TerminalPaneRef | null;
    right: TerminalPaneRef | null;
    focused: 'left' | 'right';
  } {
    return {
      left: this.leftPaneByProject.get(projectId) ?? null,
      right: this.rightPaneByProject.get(projectId) ?? null,
      focused: this.focusedPaneByProject.get(projectId) ?? 'left',
    };
  }

  public setLeftPane(projectId: string, ref: TerminalPaneRef | null): void {
    const prev = this.leftPaneByProject.get(projectId) ?? null;
    if (prev?.kind === ref?.kind && prev?.sessionId === ref?.sessionId) return;
    this.leftPaneByProject.set(projectId, ref);
    this.notify();
  }

  public setRightPane(projectId: string, ref: TerminalPaneRef | null): void {
    const prev = this.rightPaneByProject.get(projectId) ?? null;
    if (prev?.kind === ref?.kind && prev?.sessionId === ref?.sessionId) return;
    this.rightPaneByProject.set(projectId, ref);
    if (!ref) this.focusedPaneByProject.set(projectId, 'left');
    this.notify();
  }

  public setFocusedPane(projectId: string, pane: 'left' | 'right'): void {
    if (this.focusedPaneByProject.get(projectId) === pane) return;
    this.focusedPaneByProject.set(projectId, pane);
    this.notify();
  }
}

export const terminalProfileSessionStore = new TerminalProfileSessionStore();

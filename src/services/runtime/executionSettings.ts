/**
 * Runtime & Execution Settings Store (FEATURE-010).
 *
 * Single shared source of truth for Dashboard Workspace Settings and IDE
 * Settings. Pure TypeScript with zero heavy/runtime imports so it is safe
 * to import from both Dashboard and IDE without bloating the initial bundle.
 *
 * Guarantees:
 * - Global preferences + per-project startup mode override.
 * - Strict validation/sanitization of malformed persisted values.
 * - Respects legacy `inactiveRuntimePolicy === 'manual'` on first migration.
 * - Guest session isolation: guest project overrides never persist to localStorage.
 * - Cross-component and cross-tab synchronization via listeners + storage event.
 */

import { isGuestProjectId } from '../guest/guestIdentity.ts';
import { MULTI_PROJECT_SETTINGS_KEY } from '../workspace/multiProjectWorkspaceStore.ts';

export const RUNTIME_EXECUTION_SETTINGS_KEY = 'gb-coder-runtime-execution-settings-v1';
export const RUNTIME_EXECUTION_SETTINGS_EVENT = 'gb-coder:runtime-execution-settings-updated';

export type RuntimeStartupMode = 'smart-auto' | 'automatic' | 'manual';
export type ProjectStartupModeOverride = 'inherit' | RuntimeStartupMode;
export type MaxConcurrentRuntimesSetting = 'auto' | number;
export type ProjectConcurrencyOverride = 'inherit' | MaxConcurrentRuntimesSetting;
export type LowResourceMode = 'auto' | 'on' | 'off';
export type BackgroundProjectPolicy = 'stop-on-switch' | 'keep-until-idle';
export type TerminalProfilePreference =
  | 'auto'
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
  | 'workspace';
export type ProjectTerminalProfileOverride = 'inherit' | TerminalProfilePreference;
export type ProjectAutoSyncOverride = 'inherit' | 'on' | 'off';

export const MIN_CONCURRENT_RUNTIMES = 1;
export const MAX_CONCURRENT_RUNTIMES = 6;
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 15;
export const MIN_IDLE_TIMEOUT_MINUTES = 1;
export const MAX_IDLE_TIMEOUT_MINUTES = 120;
export const DEFAULT_TERMINAL_HISTORY_LIMIT = 100;
export const MIN_TERMINAL_HISTORY_LIMIT = 10;
export const MAX_TERMINAL_HISTORY_LIMIT = 500;
export const DEFAULT_TERMINAL_SCROLLBACK = 3000;
export const MIN_TERMINAL_SCROLLBACK = 500;
export const MAX_TERMINAL_SCROLLBACK = 20000;
export const DEFAULT_DEPENDENCY_SYNC_DELAY_MS = 1500;
export const MIN_DEPENDENCY_SYNC_DELAY_MS = 300;
export const MAX_DEPENDENCY_SYNC_DELAY_MS = 10000;

export interface GlobalRuntimeExecutionSettings {
  startupMode: RuntimeStartupMode;
  autoInstallDependencies: boolean;
  autoSyncDependencies: boolean;
  dependencySyncDelayMs: number;
  restartServerOnDependencyChange: boolean;
  dependencyStatusNotifications: boolean;
  autoStartDevServer: boolean;
  reuseHealthyRuntime: boolean;
  maxConcurrentRuntimes: MaxConcurrentRuntimesSetting;
  lowResourceMode: LowResourceMode;
  autoStopIdleRuntimes: boolean;
  idleTimeoutMinutes: number;
  backgroundProjectPolicy: BackgroundProjectPolicy;
  defaultTerminalProfile: TerminalProfilePreference;
  terminalHistoryLimit: number;
  terminalScrollback: number;
}

export interface PersistedRuntimeExecutionState extends GlobalRuntimeExecutionSettings {
  schemaVersion: 1;
  projectOverrides: Record<string, ProjectStartupModeOverride>;
  projectConcurrencyOverrides: Record<string, ProjectConcurrencyOverride>;
  projectTerminalProfileOverrides: Record<string, ProjectTerminalProfileOverride>;
  projectAutoSyncOverrides: Record<string, ProjectAutoSyncOverride>;
  updatedAt: number;
}

export interface EffectiveDependencySyncResult {
  autoInstallAllowed: boolean;
  autoSyncEnabled: boolean;
  effectiveAutoSync: boolean;
  projectOverride: ProjectAutoSyncOverride;
  source: 'project-override' | 'global';
  delayMs: number;
  restartOnChange: boolean;
  notificationsEnabled: boolean;
  reason: string;
}

export interface EffectiveTerminalProfileResult {
  effectiveProfile: TerminalProfilePreference;
  globalProfile: TerminalProfilePreference;
  projectOverride: ProjectTerminalProfileOverride;
  source: 'project-override' | 'global';
}

export interface EffectiveStartupModeResult {
  effectiveMode: RuntimeStartupMode;
  globalMode: RuntimeStartupMode;
  projectOverride: ProjectStartupModeOverride;
  source: 'project-override' | 'global';
}

export interface EffectiveConcurrencyResult {
  setting: MaxConcurrentRuntimesSetting;
  limit: number;
  source: 'project-override' | 'global' | 'auto';
  lowResourceActive: boolean;
  reason: string;
}

export const DEFAULT_RUNTIME_EXECUTION_SETTINGS: Readonly<GlobalRuntimeExecutionSettings> = {
  startupMode: 'smart-auto',
  autoInstallDependencies: true,
  autoSyncDependencies: true,
  dependencySyncDelayMs: DEFAULT_DEPENDENCY_SYNC_DELAY_MS,
  restartServerOnDependencyChange: true,
  dependencyStatusNotifications: true,
  autoStartDevServer: true,
  reuseHealthyRuntime: true,
  maxConcurrentRuntimes: 'auto',
  lowResourceMode: 'auto',
  autoStopIdleRuntimes: true,
  idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
  backgroundProjectPolicy: 'stop-on-switch',
  defaultTerminalProfile: 'auto',
  terminalHistoryLimit: DEFAULT_TERMINAL_HISTORY_LIMIT,
  terminalScrollback: DEFAULT_TERMINAL_SCROLLBACK,
};

const VALID_STARTUP_MODES = new Set<RuntimeStartupMode>(['smart-auto', 'automatic', 'manual']);
const VALID_TERMINAL_PROFILES = new Set<TerminalProfilePreference>([
  'auto',
  'node',
  'python',
  'jq',
  'micropython',
  'quickjs',
  'wasmoon',
  'fengari',
  'webr',
  'swi-prolog',
  'ruby',
  'workspace',
]);
const VALID_PROJECT_OVERRIDES = new Set<ProjectStartupModeOverride>([
  'inherit',
  'smart-auto',
  'automatic',
  'manual',
]);
const VALID_LOW_RESOURCE_MODES = new Set<LowResourceMode>(['auto', 'on', 'off']);
const VALID_BACKGROUND_POLICIES = new Set<BackgroundProjectPolicy>([
  'stop-on-switch',
  'keep-until-idle',
]);
const VALID_PROJECT_AUTO_SYNC_OVERRIDES = new Set<ProjectAutoSyncOverride>(['inherit', 'on', 'off']);

export function sanitizeDependencySyncDelayMs(
  value: unknown,
  fallback: number = DEFAULT_DEPENDENCY_SYNC_DELAY_MS,
): number {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_DEPENDENCY_SYNC_DELAY_MS, Math.max(MIN_DEPENDENCY_SYNC_DELAY_MS, Math.round(num)));
}

export function sanitizeProjectAutoSyncOverride(value: unknown): ProjectAutoSyncOverride {
  return typeof value === 'string' && VALID_PROJECT_AUTO_SYNC_OVERRIDES.has(value as ProjectAutoSyncOverride)
    ? (value as ProjectAutoSyncOverride)
    : 'inherit';
}

export function sanitizeStartupMode(
  value: unknown,
  fallback: RuntimeStartupMode = DEFAULT_RUNTIME_EXECUTION_SETTINGS.startupMode,
): RuntimeStartupMode {
  return typeof value === 'string' && VALID_STARTUP_MODES.has(value as RuntimeStartupMode)
    ? (value as RuntimeStartupMode)
    : fallback;
}

export function sanitizeProjectStartupOverride(value: unknown): ProjectStartupModeOverride {
  return typeof value === 'string' && VALID_PROJECT_OVERRIDES.has(value as ProjectStartupModeOverride)
    ? (value as ProjectStartupModeOverride)
    : 'inherit';
}

export function sanitizeMaxConcurrentRuntimes(
  value: unknown,
  fallback: MaxConcurrentRuntimesSetting = DEFAULT_RUNTIME_EXECUTION_SETTINGS.maxConcurrentRuntimes,
): MaxConcurrentRuntimesSetting {
  if (value === 'auto') return 'auto';
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_CONCURRENT_RUNTIMES, Math.max(MIN_CONCURRENT_RUNTIMES, Math.round(num)));
}

export function sanitizeProjectConcurrencyOverride(value: unknown): ProjectConcurrencyOverride {
  if (value === 'inherit') return 'inherit';
  if (value === 'auto') return 'auto';
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) return 'inherit';
  return Math.min(MAX_CONCURRENT_RUNTIMES, Math.max(MIN_CONCURRENT_RUNTIMES, Math.round(num)));
}

export function sanitizeLowResourceMode(
  value: unknown,
  fallback: LowResourceMode = DEFAULT_RUNTIME_EXECUTION_SETTINGS.lowResourceMode,
): LowResourceMode {
  return typeof value === 'string' && VALID_LOW_RESOURCE_MODES.has(value as LowResourceMode)
    ? (value as LowResourceMode)
    : fallback;
}

export function sanitizeIdleTimeoutMinutes(
  value: unknown,
  fallback: number = DEFAULT_IDLE_TIMEOUT_MINUTES,
): number {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_IDLE_TIMEOUT_MINUTES, Math.max(MIN_IDLE_TIMEOUT_MINUTES, Math.round(num)));
}

export function sanitizeBackgroundProjectPolicy(
  value: unknown,
  fallback: BackgroundProjectPolicy = DEFAULT_RUNTIME_EXECUTION_SETTINGS.backgroundProjectPolicy,
): BackgroundProjectPolicy {
  return typeof value === 'string' && VALID_BACKGROUND_POLICIES.has(value as BackgroundProjectPolicy)
    ? (value as BackgroundProjectPolicy)
    : fallback;
}

export function sanitizeTerminalProfilePreference(
  value: unknown,
  fallback: TerminalProfilePreference = DEFAULT_RUNTIME_EXECUTION_SETTINGS.defaultTerminalProfile,
): TerminalProfilePreference {
  return typeof value === 'string' && VALID_TERMINAL_PROFILES.has(value as TerminalProfilePreference)
    ? (value as TerminalProfilePreference)
    : fallback;
}

export function sanitizeProjectTerminalProfileOverride(
  value: unknown,
): ProjectTerminalProfileOverride {
  if (value === 'inherit') return 'inherit';
  return typeof value === 'string' && VALID_TERMINAL_PROFILES.has(value as TerminalProfilePreference)
    ? (value as TerminalProfilePreference)
    : 'inherit';
}

export function sanitizeTerminalHistoryLimit(
  value: unknown,
  fallback: number = DEFAULT_TERMINAL_HISTORY_LIMIT,
): number {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_TERMINAL_HISTORY_LIMIT, Math.max(MIN_TERMINAL_HISTORY_LIMIT, Math.round(num)));
}

export function sanitizeTerminalScrollback(
  value: unknown,
  fallback: number = DEFAULT_TERMINAL_SCROLLBACK,
): number {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_TERMINAL_SCROLLBACK, Math.max(MIN_TERMINAL_SCROLLBACK, Math.round(num)));
}

export function estimateAutoConcurrencyLimit(options?: {
  deviceMemoryGb?: number | null;
  hardwareConcurrency?: number | null;
  lowResourceMode?: LowResourceMode;
}): { limit: number; lowResourceActive: boolean; reason: string } {
  const lowMode = options?.lowResourceMode ?? 'auto';
  if (lowMode === 'on') {
    return {
      limit: 1,
      lowResourceActive: true,
      reason: 'Low Resource Mode is On: limiting automatic concurrency to 1 runtime instance.',
    };
  }
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const mem =
    options?.deviceMemoryGb !== undefined
      ? options.deviceMemoryGb
      : typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
        ? nav.deviceMemory
        : null;
  const cores =
    options?.hardwareConcurrency !== undefined
      ? options.hardwareConcurrency
      : typeof nav?.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)
        ? nav.hardwareConcurrency
        : null;

  if (lowMode === 'auto') {
    if (mem !== null && mem <= 2) {
      return {
        limit: 1,
        lowResourceActive: true,
        reason: `Estimated browser deviceMemory <= ${mem} GB (coarse estimate): limiting automatic concurrency to 1 runtime.`,
      };
    }
    if ((mem !== null && mem <= 4) || (cores !== null && cores <= 2)) {
      return {
        limit: 2,
        lowResourceActive: true,
        reason: 'Browser capability estimates suggest moderate/limited capacity: limiting automatic concurrency to 2 runtimes.',
      };
    }
  }

  if (lowMode === 'off') {
    return {
      limit: cores !== null && cores >= 8 ? 4 : 3,
      lowResourceActive: false,
      reason: 'Low Resource Mode is Off: auto concurrency budget allows up to 3-4 runtime instances.',
    };
  }

  if (mem !== null && mem >= 8 && cores !== null && cores >= 4) {
    return {
      limit: 3,
      lowResourceActive: false,
      reason: 'Estimated device capabilities support up to 3 concurrent runtime instances.',
    };
  }
  return {
    limit: 2,
    lowResourceActive: false,
    reason: 'Using conservative default of 2 concurrent runtime instances (optional browser signals unavailable or moderate).',
  };
}

export function sanitizeRuntimeExecutionState(
  raw: unknown,
  options?: { legacyManualFallback?: boolean },
): PersistedRuntimeExecutionState {
  const defaultMode: RuntimeStartupMode = options?.legacyManualFallback
    ? 'manual'
    : DEFAULT_RUNTIME_EXECUTION_SETTINGS.startupMode;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      schemaVersion: 1,
      startupMode: defaultMode,
      autoInstallDependencies: DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoInstallDependencies,
      autoSyncDependencies: DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoSyncDependencies,
      dependencySyncDelayMs: DEFAULT_RUNTIME_EXECUTION_SETTINGS.dependencySyncDelayMs,
      restartServerOnDependencyChange: DEFAULT_RUNTIME_EXECUTION_SETTINGS.restartServerOnDependencyChange,
      dependencyStatusNotifications: DEFAULT_RUNTIME_EXECUTION_SETTINGS.dependencyStatusNotifications,
      autoStartDevServer: DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoStartDevServer,
      reuseHealthyRuntime: DEFAULT_RUNTIME_EXECUTION_SETTINGS.reuseHealthyRuntime,
      maxConcurrentRuntimes: DEFAULT_RUNTIME_EXECUTION_SETTINGS.maxConcurrentRuntimes,
      lowResourceMode: DEFAULT_RUNTIME_EXECUTION_SETTINGS.lowResourceMode,
      autoStopIdleRuntimes: DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoStopIdleRuntimes,
      idleTimeoutMinutes: DEFAULT_RUNTIME_EXECUTION_SETTINGS.idleTimeoutMinutes,
      backgroundProjectPolicy: DEFAULT_RUNTIME_EXECUTION_SETTINGS.backgroundProjectPolicy,
      defaultTerminalProfile: DEFAULT_RUNTIME_EXECUTION_SETTINGS.defaultTerminalProfile,
      terminalHistoryLimit: DEFAULT_RUNTIME_EXECUTION_SETTINGS.terminalHistoryLimit,
      terminalScrollback: DEFAULT_RUNTIME_EXECUTION_SETTINGS.terminalScrollback,
      projectOverrides: {},
      projectConcurrencyOverrides: {},
      projectTerminalProfileOverrides: {},
      projectAutoSyncOverrides: {},
      updatedAt: 0,
    };
  }

  const obj = raw as Record<string, unknown>;
  const projectOverrides: Record<string, ProjectStartupModeOverride> = {};
  if (obj.projectOverrides && typeof obj.projectOverrides === 'object' && !Array.isArray(obj.projectOverrides)) {
    for (const [projectId, override] of Object.entries(obj.projectOverrides as Record<string, unknown>)) {
      if (!projectId || typeof projectId !== 'string' || isGuestProjectId(projectId)) continue;
      const sanitized = sanitizeProjectStartupOverride(override);
      if (sanitized !== 'inherit') {
        projectOverrides[projectId] = sanitized;
      }
    }
  }

  const projectConcurrencyOverrides: Record<string, ProjectConcurrencyOverride> = {};
  if (
    obj.projectConcurrencyOverrides &&
    typeof obj.projectConcurrencyOverrides === 'object' &&
    !Array.isArray(obj.projectConcurrencyOverrides)
  ) {
    for (const [projectId, override] of Object.entries(
      obj.projectConcurrencyOverrides as Record<string, unknown>,
    )) {
      if (!projectId || typeof projectId !== 'string' || isGuestProjectId(projectId)) continue;
      const sanitized = sanitizeProjectConcurrencyOverride(override);
      if (sanitized !== 'inherit') {
        projectConcurrencyOverrides[projectId] = sanitized;
      }
    }
  }

  const projectTerminalProfileOverrides: Record<string, ProjectTerminalProfileOverride> = {};
  if (
    obj.projectTerminalProfileOverrides &&
    typeof obj.projectTerminalProfileOverrides === 'object' &&
    !Array.isArray(obj.projectTerminalProfileOverrides)
  ) {
    for (const [projectId, override] of Object.entries(
      obj.projectTerminalProfileOverrides as Record<string, unknown>,
    )) {
      if (!projectId || typeof projectId !== 'string' || isGuestProjectId(projectId)) continue;
      const sanitized = sanitizeProjectTerminalProfileOverride(override);
      if (sanitized !== 'inherit') {
        projectTerminalProfileOverrides[projectId] = sanitized;
      }
    }
  }

  const projectAutoSyncOverrides: Record<string, ProjectAutoSyncOverride> = {};
  if (
    obj.projectAutoSyncOverrides &&
    typeof obj.projectAutoSyncOverrides === 'object' &&
    !Array.isArray(obj.projectAutoSyncOverrides)
  ) {
    for (const [projectId, override] of Object.entries(
      obj.projectAutoSyncOverrides as Record<string, unknown>,
    )) {
      if (!projectId || typeof projectId !== 'string' || isGuestProjectId(projectId)) continue;
      const sanitized = sanitizeProjectAutoSyncOverride(override);
      if (sanitized !== 'inherit') {
        projectAutoSyncOverrides[projectId] = sanitized;
      }
    }
  }

  return {
    schemaVersion: 1,
    startupMode: sanitizeStartupMode(obj.startupMode, defaultMode),
    autoInstallDependencies:
      typeof obj.autoInstallDependencies === 'boolean'
        ? obj.autoInstallDependencies
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoInstallDependencies,
    autoSyncDependencies:
      typeof obj.autoSyncDependencies === 'boolean'
        ? obj.autoSyncDependencies
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoSyncDependencies,
    dependencySyncDelayMs: sanitizeDependencySyncDelayMs(
      obj.dependencySyncDelayMs,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.dependencySyncDelayMs,
    ),
    restartServerOnDependencyChange:
      typeof obj.restartServerOnDependencyChange === 'boolean'
        ? obj.restartServerOnDependencyChange
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.restartServerOnDependencyChange,
    dependencyStatusNotifications:
      typeof obj.dependencyStatusNotifications === 'boolean'
        ? obj.dependencyStatusNotifications
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.dependencyStatusNotifications,
    autoStartDevServer:
      typeof obj.autoStartDevServer === 'boolean'
        ? obj.autoStartDevServer
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoStartDevServer,
    reuseHealthyRuntime:
      typeof obj.reuseHealthyRuntime === 'boolean'
        ? obj.reuseHealthyRuntime
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.reuseHealthyRuntime,
    maxConcurrentRuntimes: sanitizeMaxConcurrentRuntimes(
      obj.maxConcurrentRuntimes,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.maxConcurrentRuntimes,
    ),
    lowResourceMode: sanitizeLowResourceMode(
      obj.lowResourceMode,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.lowResourceMode,
    ),
    autoStopIdleRuntimes:
      typeof obj.autoStopIdleRuntimes === 'boolean'
        ? obj.autoStopIdleRuntimes
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoStopIdleRuntimes,
    idleTimeoutMinutes: sanitizeIdleTimeoutMinutes(
      obj.idleTimeoutMinutes,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.idleTimeoutMinutes,
    ),
    backgroundProjectPolicy: sanitizeBackgroundProjectPolicy(
      obj.backgroundProjectPolicy,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.backgroundProjectPolicy,
    ),
    defaultTerminalProfile: sanitizeTerminalProfilePreference(
      obj.defaultTerminalProfile,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.defaultTerminalProfile,
    ),
    terminalHistoryLimit: sanitizeTerminalHistoryLimit(
      obj.terminalHistoryLimit,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.terminalHistoryLimit,
    ),
    terminalScrollback: sanitizeTerminalScrollback(
      obj.terminalScrollback,
      DEFAULT_RUNTIME_EXECUTION_SETTINGS.terminalScrollback,
    ),
    projectOverrides,
    projectConcurrencyOverrides,
    projectTerminalProfileOverrides,
    projectAutoSyncOverrides,
    updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
  };
}

function detectLegacyManualPreference(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    const raw = window.localStorage.getItem(MULTI_PROJECT_SETTINGS_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    return parsed?.inactiveRuntimePolicy === 'manual';
  } catch {
    return false;
  }
}

export class RuntimeExecutionSettingsStore {
  private state: PersistedRuntimeExecutionState = sanitizeRuntimeExecutionState(null);
  private guestOverrides = new Map<string, ProjectStartupModeOverride>();
  private guestConcurrencyOverrides = new Map<string, ProjectConcurrencyOverride>();
  private guestTerminalProfileOverrides = new Map<string, ProjectTerminalProfileOverride>();
  private guestAutoSyncOverrides = new Map<string, ProjectAutoSyncOverride>();
  private listeners = new Set<() => void>();
  private hydrated = false;
  private storageListenerAttached = false;

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    this.loadFromStorage();
    this.attachStorageListener();
  }

  private loadFromStorage(): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      this.state = sanitizeRuntimeExecutionState(null);
      return;
    }
    try {
      const raw = window.localStorage.getItem(RUNTIME_EXECUTION_SETTINGS_KEY);
      if (!raw) {
        const legacyManual = detectLegacyManualPreference();
        this.state = sanitizeRuntimeExecutionState(null, { legacyManualFallback: legacyManual });
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      this.state = sanitizeRuntimeExecutionState(parsed);
    } catch {
      this.state = sanitizeRuntimeExecutionState(null, {
        legacyManualFallback: detectLegacyManualPreference(),
      });
    }
  }

  private attachStorageListener(): void {
    if (this.storageListenerAttached || typeof window === 'undefined') return;
    this.storageListenerAttached = true;
    window.addEventListener('storage', (event) => {
      if (event.key === RUNTIME_EXECUTION_SETTINGS_KEY) {
        this.loadFromStorage();
        this.notify(false);
      }
    });
  }

  private persist(): boolean {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    try {
      const safeOverrides: Record<string, ProjectStartupModeOverride> = {};
      for (const [id, val] of Object.entries(this.state.projectOverrides)) {
        if (isGuestProjectId(id) || val === 'inherit') continue;
        safeOverrides[id] = val;
      }
      const safeConcurrencyOverrides: Record<string, ProjectConcurrencyOverride> = {};
      for (const [id, val] of Object.entries(this.state.projectConcurrencyOverrides)) {
        if (isGuestProjectId(id) || val === 'inherit') continue;
        safeConcurrencyOverrides[id] = val;
      }
      const safeTerminalProfileOverrides: Record<string, ProjectTerminalProfileOverride> = {};
      for (const [id, val] of Object.entries(this.state.projectTerminalProfileOverrides)) {
        if (isGuestProjectId(id) || val === 'inherit') continue;
        safeTerminalProfileOverrides[id] = val;
      }
      const safeAutoSyncOverrides: Record<string, ProjectAutoSyncOverride> = {};
      for (const [id, val] of Object.entries(this.state.projectAutoSyncOverrides)) {
        if (isGuestProjectId(id) || val === 'inherit') continue;
        safeAutoSyncOverrides[id] = val;
      }
      const payload: PersistedRuntimeExecutionState = {
        ...this.state,
        projectOverrides: safeOverrides,
        projectConcurrencyOverrides: safeConcurrencyOverrides,
        projectTerminalProfileOverrides: safeTerminalProfileOverrides,
        projectAutoSyncOverrides: safeAutoSyncOverrides,
      };
      window.localStorage.setItem(RUNTIME_EXECUTION_SETTINGS_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private notify(dispatchEvent = true): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
    if (dispatchEvent && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(
          new CustomEvent(RUNTIME_EXECUTION_SETTINGS_EVENT, { detail: this.getSnapshot() }),
        );
      } catch {
        // Ignore event dispatch errors in restricted environments
      }
    }
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.ensureHydrated();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): PersistedRuntimeExecutionState => {
    this.ensureHydrated();
    return this.state;
  };

  public getGlobalSettings(): GlobalRuntimeExecutionSettings {
    this.ensureHydrated();
    return {
      startupMode: this.state.startupMode,
      autoInstallDependencies: this.state.autoInstallDependencies,
      autoSyncDependencies: this.state.autoSyncDependencies,
      dependencySyncDelayMs: this.state.dependencySyncDelayMs,
      restartServerOnDependencyChange: this.state.restartServerOnDependencyChange,
      dependencyStatusNotifications: this.state.dependencyStatusNotifications,
      autoStartDevServer: this.state.autoStartDevServer,
      reuseHealthyRuntime: this.state.reuseHealthyRuntime,
      maxConcurrentRuntimes: this.state.maxConcurrentRuntimes,
      lowResourceMode: this.state.lowResourceMode,
      autoStopIdleRuntimes: this.state.autoStopIdleRuntimes,
      idleTimeoutMinutes: this.state.idleTimeoutMinutes,
      backgroundProjectPolicy: this.state.backgroundProjectPolicy,
      defaultTerminalProfile: this.state.defaultTerminalProfile,
      terminalHistoryLimit: this.state.terminalHistoryLimit,
      terminalScrollback: this.state.terminalScrollback,
    };
  }

  public getProjectTerminalProfileOverride(projectId?: string | null): ProjectTerminalProfileOverride {
    this.ensureHydrated();
    if (!projectId) return 'inherit';
    if (isGuestProjectId(projectId)) {
      return this.guestTerminalProfileOverrides.get(projectId) ?? 'inherit';
    }
    return this.state.projectTerminalProfileOverrides[projectId] ?? 'inherit';
  }

  public resolveEffectiveTerminalProfile(projectId?: string | null): EffectiveTerminalProfileResult {
    this.ensureHydrated();
    const globalProfile = this.state.defaultTerminalProfile;
    const projectOverride = this.getProjectTerminalProfileOverride(projectId);
    if (projectOverride !== 'inherit') {
      return {
        effectiveProfile: projectOverride,
        globalProfile,
        projectOverride,
        source: 'project-override',
      };
    }
    return {
      effectiveProfile: globalProfile,
      globalProfile,
      projectOverride: 'inherit',
      source: 'global',
    };
  }

  public getProjectOverride(projectId?: string | null): ProjectStartupModeOverride {
    this.ensureHydrated();
    if (!projectId) return 'inherit';
    if (isGuestProjectId(projectId)) {
      return this.guestOverrides.get(projectId) ?? 'inherit';
    }
    return this.state.projectOverrides[projectId] ?? 'inherit';
  }

  public getProjectConcurrencyOverride(projectId?: string | null): ProjectConcurrencyOverride {
    this.ensureHydrated();
    if (!projectId) return 'inherit';
    if (isGuestProjectId(projectId)) {
      return this.guestConcurrencyOverrides.get(projectId) ?? 'inherit';
    }
    return this.state.projectConcurrencyOverrides[projectId] ?? 'inherit';
  }

  public resolveEffectiveStartupMode(projectId?: string | null): EffectiveStartupModeResult {
    this.ensureHydrated();
    const globalMode = this.state.startupMode;
    const projectOverride = this.getProjectOverride(projectId);
    if (projectOverride !== 'inherit') {
      return {
        effectiveMode: projectOverride,
        globalMode,
        projectOverride,
        source: 'project-override',
      };
    }
    return {
      effectiveMode: globalMode,
      globalMode,
      projectOverride: 'inherit',
      source: 'global',
    };
  }

  public resolveEffectiveConcurrencyLimit(
    projectId?: string | null,
    signals?: { deviceMemoryGb?: number | null; hardwareConcurrency?: number | null },
  ): EffectiveConcurrencyResult {
    this.ensureHydrated();
    const projOverride = this.getProjectConcurrencyOverride(projectId);
    const chosen: MaxConcurrentRuntimesSetting =
      projOverride !== 'inherit' ? projOverride : this.state.maxConcurrentRuntimes;
    const sourceBase: 'project-override' | 'global' =
      projOverride !== 'inherit' ? 'project-override' : 'global';

    const autoEstimate = estimateAutoConcurrencyLimit({
      deviceMemoryGb: signals?.deviceMemoryGb,
      hardwareConcurrency: signals?.hardwareConcurrency,
      lowResourceMode: this.state.lowResourceMode,
    });

    if (chosen === 'auto') {
      return {
        setting: 'auto',
        limit: autoEstimate.limit,
        source: sourceBase === 'project-override' ? 'project-override' : 'auto',
        lowResourceActive: autoEstimate.lowResourceActive,
        reason: autoEstimate.reason,
      };
    }

    return {
      setting: chosen,
      limit: chosen,
      source: sourceBase,
      lowResourceActive: autoEstimate.lowResourceActive,
      reason:
        sourceBase === 'project-override'
          ? `Project override limits concurrency to ${chosen} runtime instance(s).`
          : `Global setting limits concurrency to ${chosen} runtime instance(s).`,
    };
  }

  public updateGlobalSettings(
    partial: Partial<GlobalRuntimeExecutionSettings>,
  ): PersistedRuntimeExecutionState {
    this.ensureHydrated();
    this.state = {
      ...this.state,
      startupMode:
        partial.startupMode !== undefined
          ? sanitizeStartupMode(partial.startupMode, this.state.startupMode)
          : this.state.startupMode,
      autoInstallDependencies:
        typeof partial.autoInstallDependencies === 'boolean'
          ? partial.autoInstallDependencies
          : this.state.autoInstallDependencies,
      autoSyncDependencies:
        typeof partial.autoSyncDependencies === 'boolean'
          ? partial.autoSyncDependencies
          : this.state.autoSyncDependencies,
      dependencySyncDelayMs:
        partial.dependencySyncDelayMs !== undefined
          ? sanitizeDependencySyncDelayMs(
              partial.dependencySyncDelayMs,
              this.state.dependencySyncDelayMs,
            )
          : this.state.dependencySyncDelayMs,
      restartServerOnDependencyChange:
        typeof partial.restartServerOnDependencyChange === 'boolean'
          ? partial.restartServerOnDependencyChange
          : this.state.restartServerOnDependencyChange,
      dependencyStatusNotifications:
        typeof partial.dependencyStatusNotifications === 'boolean'
          ? partial.dependencyStatusNotifications
          : this.state.dependencyStatusNotifications,
      autoStartDevServer:
        typeof partial.autoStartDevServer === 'boolean'
          ? partial.autoStartDevServer
          : this.state.autoStartDevServer,
      reuseHealthyRuntime:
        typeof partial.reuseHealthyRuntime === 'boolean'
          ? partial.reuseHealthyRuntime
          : this.state.reuseHealthyRuntime,
      maxConcurrentRuntimes:
        partial.maxConcurrentRuntimes !== undefined
          ? sanitizeMaxConcurrentRuntimes(
              partial.maxConcurrentRuntimes,
              this.state.maxConcurrentRuntimes,
            )
          : this.state.maxConcurrentRuntimes,
      lowResourceMode:
        partial.lowResourceMode !== undefined
          ? sanitizeLowResourceMode(partial.lowResourceMode, this.state.lowResourceMode)
          : this.state.lowResourceMode,
      autoStopIdleRuntimes:
        typeof partial.autoStopIdleRuntimes === 'boolean'
          ? partial.autoStopIdleRuntimes
          : this.state.autoStopIdleRuntimes,
      idleTimeoutMinutes:
        partial.idleTimeoutMinutes !== undefined
          ? sanitizeIdleTimeoutMinutes(partial.idleTimeoutMinutes, this.state.idleTimeoutMinutes)
          : this.state.idleTimeoutMinutes,
      backgroundProjectPolicy:
        partial.backgroundProjectPolicy !== undefined
          ? sanitizeBackgroundProjectPolicy(
              partial.backgroundProjectPolicy,
              this.state.backgroundProjectPolicy,
            )
          : this.state.backgroundProjectPolicy,
      defaultTerminalProfile:
        partial.defaultTerminalProfile !== undefined
          ? sanitizeTerminalProfilePreference(
              partial.defaultTerminalProfile,
              this.state.defaultTerminalProfile,
            )
          : this.state.defaultTerminalProfile,
      terminalHistoryLimit:
        partial.terminalHistoryLimit !== undefined
          ? sanitizeTerminalHistoryLimit(
              partial.terminalHistoryLimit,
              this.state.terminalHistoryLimit,
            )
          : this.state.terminalHistoryLimit,
      terminalScrollback:
        partial.terminalScrollback !== undefined
          ? sanitizeTerminalScrollback(
              partial.terminalScrollback,
              this.state.terminalScrollback,
            )
          : this.state.terminalScrollback,
      updatedAt: Date.now(),
    };
    this.persist();
    this.notify();
    return this.state;
  }

  public setProjectOverride(
    projectId: string,
    override: ProjectStartupModeOverride,
  ): ProjectStartupModeOverride {
    this.ensureHydrated();
    const sanitized = sanitizeProjectStartupOverride(override);
    if (!projectId) return 'inherit';

    if (isGuestProjectId(projectId)) {
      if (sanitized === 'inherit') {
        this.guestOverrides.delete(projectId);
      } else {
        this.guestOverrides.set(projectId, sanitized);
      }
      this.state = { ...this.state, updatedAt: Date.now() };
      this.notify();
      return sanitized;
    }

    const nextOverrides = { ...this.state.projectOverrides };
    if (sanitized === 'inherit') {
      delete nextOverrides[projectId];
    } else {
      nextOverrides[projectId] = sanitized;
    }
    this.state = {
      ...this.state,
      projectOverrides: nextOverrides,
      updatedAt: Date.now(),
    };
    this.persist();
    this.notify();
    return sanitized;
  }

  public setProjectConcurrencyOverride(
    projectId: string,
    override: ProjectConcurrencyOverride,
  ): ProjectConcurrencyOverride {
    this.ensureHydrated();
    const sanitized = sanitizeProjectConcurrencyOverride(override);
    if (!projectId) return 'inherit';

    if (isGuestProjectId(projectId)) {
      if (sanitized === 'inherit') {
        this.guestConcurrencyOverrides.delete(projectId);
      } else {
        this.guestConcurrencyOverrides.set(projectId, sanitized);
      }
      this.state = { ...this.state, updatedAt: Date.now() };
      this.notify();
      return sanitized;
    }

    const nextOverrides = { ...this.state.projectConcurrencyOverrides };
    if (sanitized === 'inherit') {
      delete nextOverrides[projectId];
    } else {
      nextOverrides[projectId] = sanitized;
    }
    this.state = {
      ...this.state,
      projectConcurrencyOverrides: nextOverrides,
      updatedAt: Date.now(),
    };
    this.persist();
    this.notify();
    return sanitized;
  }

  public setProjectTerminalProfileOverride(
    projectId: string,
    override: ProjectTerminalProfileOverride,
  ): ProjectTerminalProfileOverride {
    this.ensureHydrated();
    const sanitized = sanitizeProjectTerminalProfileOverride(override);
    if (!projectId) return 'inherit';

    if (isGuestProjectId(projectId)) {
      if (sanitized === 'inherit') {
        this.guestTerminalProfileOverrides.delete(projectId);
      } else {
        this.guestTerminalProfileOverrides.set(projectId, sanitized);
      }
      this.state = { ...this.state, updatedAt: Date.now() };
      this.notify();
      return sanitized;
    }

    const nextOverrides = { ...this.state.projectTerminalProfileOverrides };
    if (sanitized === 'inherit') {
      delete nextOverrides[projectId];
    } else {
      nextOverrides[projectId] = sanitized;
    }
    this.state = {
      ...this.state,
      projectTerminalProfileOverrides: nextOverrides,
      updatedAt: Date.now(),
    };
    this.persist();
    this.notify();
    return sanitized;
  }

  public getProjectAutoSyncOverride(projectId?: string | null): ProjectAutoSyncOverride {
    this.ensureHydrated();
    if (!projectId) return 'inherit';
    if (isGuestProjectId(projectId)) {
      return this.guestAutoSyncOverrides.get(projectId) ?? 'inherit';
    }
    return this.state.projectAutoSyncOverrides[projectId] ?? 'inherit';
  }

  public setProjectAutoSyncOverride(
    projectId: string,
    override: ProjectAutoSyncOverride,
  ): ProjectAutoSyncOverride {
    this.ensureHydrated();
    const sanitized = sanitizeProjectAutoSyncOverride(override);
    if (!projectId) return 'inherit';
    if (isGuestProjectId(projectId)) {
      if (sanitized === 'inherit') {
        this.guestAutoSyncOverrides.delete(projectId);
      } else {
        this.guestAutoSyncOverrides.set(projectId, sanitized);
      }
      this.state = { ...this.state, updatedAt: Date.now() };
      this.notify();
      return sanitized;
    }
    const nextOverrides = { ...this.state.projectAutoSyncOverrides };
    if (sanitized === 'inherit') {
      delete nextOverrides[projectId];
    } else {
      nextOverrides[projectId] = sanitized;
    }
    this.state = {
      ...this.state,
      projectAutoSyncOverrides: nextOverrides,
      updatedAt: Date.now(),
    };
    this.persist();
    this.notify();
    return sanitized;
  }

  public resolveEffectiveDependencySync(projectId?: string | null): EffectiveDependencySyncResult {
    this.ensureHydrated();
    const autoInstallAllowed = this.state.autoInstallDependencies;
    const projectOverride = this.getProjectAutoSyncOverride(projectId);
    const autoSyncEnabled =
      projectOverride === 'on'
        ? true
        : projectOverride === 'off'
          ? false
          : this.state.autoSyncDependencies;
    const source: 'project-override' | 'global' =
      projectOverride !== 'inherit' ? 'project-override' : 'global';
    const effectiveAutoSync = autoInstallAllowed && autoSyncEnabled;
    let reason: string;
    if (!autoInstallAllowed) {
      reason = 'Auto Install Dependencies is disabled. Changes are detected and queued for manual Sync Now.';
    } else if (!autoSyncEnabled) {
      reason =
        source === 'project-override'
          ? 'Automatic dependency sync is turned off for this project. Use Sync Now to reconcile.'
          : 'Automatic dependency sync is disabled globally. Use Sync Now to reconcile.';
    } else {
      reason = `Automatic dependency sync active (${this.state.dependencySyncDelayMs}ms debounce).`;
    }
    return {
      autoInstallAllowed,
      autoSyncEnabled,
      effectiveAutoSync,
      projectOverride,
      source,
      delayMs: this.state.dependencySyncDelayMs,
      restartOnChange: this.state.restartServerOnDependencyChange,
      notificationsEnabled: this.state.dependencyStatusNotifications,
      reason,
    };
  }

  public clearProjectOverride(projectId: string): void {
    this.setProjectOverride(projectId, 'inherit');
  }

  public clearProjectConcurrencyOverride(projectId: string): void {
    this.setProjectConcurrencyOverride(projectId, 'inherit');
  }

  public clearProjectTerminalProfileOverride(projectId: string): void {
    this.setProjectTerminalProfileOverride(projectId, 'inherit');
  }

  public resetDefaults(options?: {
    projectId?: string | null;
    clearAllOverrides?: boolean;
  }): PersistedRuntimeExecutionState {
    this.ensureHydrated();
    const nextOverrides = options?.clearAllOverrides
      ? {}
      : { ...this.state.projectOverrides };
    const nextConcurrencyOverrides = options?.clearAllOverrides
      ? {}
      : { ...this.state.projectConcurrencyOverrides };
    const nextTerminalProfileOverrides = options?.clearAllOverrides
      ? {}
      : { ...this.state.projectTerminalProfileOverrides };
    const nextAutoSyncOverrides = options?.clearAllOverrides
      ? {}
      : { ...this.state.projectAutoSyncOverrides };

    if (options?.projectId) {
      if (isGuestProjectId(options.projectId)) {
        this.guestOverrides.delete(options.projectId);
        this.guestConcurrencyOverrides.delete(options.projectId);
        this.guestTerminalProfileOverrides.delete(options.projectId);
        this.guestAutoSyncOverrides.delete(options.projectId);
      } else {
        delete nextOverrides[options.projectId];
        delete nextConcurrencyOverrides[options.projectId];
        delete nextTerminalProfileOverrides[options.projectId];
        delete nextAutoSyncOverrides[options.projectId];
      }
    }
    if (options?.clearAllOverrides) {
      this.guestOverrides.clear();
      this.guestConcurrencyOverrides.clear();
      this.guestTerminalProfileOverrides.clear();
      this.guestAutoSyncOverrides.clear();
    }

    this.state = {
      schemaVersion: 1,
      ...DEFAULT_RUNTIME_EXECUTION_SETTINGS,
      projectOverrides: nextOverrides,
      projectConcurrencyOverrides: nextConcurrencyOverrides,
      projectTerminalProfileOverrides: nextTerminalProfileOverrides,
      projectAutoSyncOverrides: nextAutoSyncOverrides,
      updatedAt: Date.now(),
    };
    this.persist();
    this.notify();
    return this.state;
  }

  /** Test helper to force re-hydration after directly modifying localStorage. */
  public reloadFromStorage(): PersistedRuntimeExecutionState {
    this.hydrated = true;
    this.guestOverrides.clear();
    this.guestConcurrencyOverrides.clear();
    this.guestTerminalProfileOverrides.clear();
    this.guestAutoSyncOverrides.clear();
    this.loadFromStorage();
    this.notify(false);
    return this.state;
  }
}

export const runtimeExecutionSettingsStore = new RuntimeExecutionSettingsStore();

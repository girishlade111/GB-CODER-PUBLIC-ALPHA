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

export interface GlobalRuntimeExecutionSettings {
  startupMode: RuntimeStartupMode;
  autoInstallDependencies: boolean;
  autoStartDevServer: boolean;
  reuseHealthyRuntime: boolean;
}

export interface PersistedRuntimeExecutionState extends GlobalRuntimeExecutionSettings {
  schemaVersion: 1;
  projectOverrides: Record<string, ProjectStartupModeOverride>;
  updatedAt: number;
}

export interface EffectiveStartupModeResult {
  effectiveMode: RuntimeStartupMode;
  globalMode: RuntimeStartupMode;
  projectOverride: ProjectStartupModeOverride;
  source: 'project-override' | 'global';
}

export const DEFAULT_RUNTIME_EXECUTION_SETTINGS: Readonly<GlobalRuntimeExecutionSettings> = {
  startupMode: 'smart-auto',
  autoInstallDependencies: true,
  autoStartDevServer: true,
  reuseHealthyRuntime: true,
};

const VALID_STARTUP_MODES = new Set<RuntimeStartupMode>(['smart-auto', 'automatic', 'manual']);
const VALID_PROJECT_OVERRIDES = new Set<ProjectStartupModeOverride>([
  'inherit',
  'smart-auto',
  'automatic',
  'manual',
]);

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
      autoStartDevServer: DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoStartDevServer,
      reuseHealthyRuntime: DEFAULT_RUNTIME_EXECUTION_SETTINGS.reuseHealthyRuntime,
      projectOverrides: {},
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

  return {
    schemaVersion: 1,
    startupMode: sanitizeStartupMode(obj.startupMode, defaultMode),
    autoInstallDependencies:
      typeof obj.autoInstallDependencies === 'boolean'
        ? obj.autoInstallDependencies
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoInstallDependencies,
    autoStartDevServer:
      typeof obj.autoStartDevServer === 'boolean'
        ? obj.autoStartDevServer
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.autoStartDevServer,
    reuseHealthyRuntime:
      typeof obj.reuseHealthyRuntime === 'boolean'
        ? obj.reuseHealthyRuntime
        : DEFAULT_RUNTIME_EXECUTION_SETTINGS.reuseHealthyRuntime,
    projectOverrides,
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
      const payload: PersistedRuntimeExecutionState = {
        ...this.state,
        projectOverrides: safeOverrides,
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
      autoStartDevServer: this.state.autoStartDevServer,
      reuseHealthyRuntime: this.state.reuseHealthyRuntime,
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
      autoStartDevServer:
        typeof partial.autoStartDevServer === 'boolean'
          ? partial.autoStartDevServer
          : this.state.autoStartDevServer,
      reuseHealthyRuntime:
        typeof partial.reuseHealthyRuntime === 'boolean'
          ? partial.reuseHealthyRuntime
          : this.state.reuseHealthyRuntime,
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
      // Re-create top-level object reference so useSyncExternalStore notifies consumers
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

  public clearProjectOverride(projectId: string): void {
    this.setProjectOverride(projectId, 'inherit');
  }

  public resetDefaults(options?: {
    projectId?: string | null;
    clearAllOverrides?: boolean;
  }): PersistedRuntimeExecutionState {
    this.ensureHydrated();
    const nextOverrides = options?.clearAllOverrides
      ? {}
      : { ...this.state.projectOverrides };

    if (options?.projectId) {
      if (isGuestProjectId(options.projectId)) {
        this.guestOverrides.delete(options.projectId);
      } else {
        delete nextOverrides[options.projectId];
      }
    }
    if (options?.clearAllOverrides) {
      this.guestOverrides.clear();
    }

    this.state = {
      schemaVersion: 1,
      ...DEFAULT_RUNTIME_EXECUTION_SETTINGS,
      projectOverrides: nextOverrides,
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
    this.loadFromStorage();
    this.notify(false);
    return this.state;
  }
}

export const runtimeExecutionSettingsStore = new RuntimeExecutionSettingsStore();

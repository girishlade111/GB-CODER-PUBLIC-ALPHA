/**
 * Persistent Runtime Preferences (MR-03).
 *
 * Scoped hierarchically:
 *   runTarget override > subproject override > project override
 *
 * Preferences never bypass hard compatibility, licensing, or trust gates.
 * Stored in `localStorage` matching `runtimeTrustRegistry` conventions.
 */

export type PreferenceScope = 'project' | 'subproject' | 'target';

export interface StoredRuntimePreference {
  engineId: string;
  scope: PreferenceScope;
  projectId: string;
  subprojectId?: string;
  targetId?: string;
  configHash?: string;
  source: 'user-manual' | 'user-override';
  updatedAt: number;
}

export interface PreferenceLookupResult {
  preference: StoredRuntimePreference | null;
  stale: boolean;
  reason?: string;
}

const PREFERENCES_STORAGE_KEY = 'gb-coder-runtime-preferences-v1';

function buildPreferenceKey(scope: {
  projectId: string;
  subprojectId?: string;
  targetId?: string;
}): string {
  if (scope.targetId) {
    return `target::${scope.projectId}::${scope.subprojectId ?? '*'}::${scope.targetId}`;
  }
  if (scope.subprojectId) {
    return `subproject::${scope.projectId}::${scope.subprojectId}`;
  }
  return `project::${scope.projectId}`;
}

export class RuntimePreferencesStore {
  private entries = new Map<string, StoredRuntimePreference>();
  private listeners = new Set<() => void>();
  private hydrated = false;

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem(PREFERENCES_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, StoredRuntimePreference>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.engineId === 'string' && typeof v.projectId === 'string') {
          this.entries.set(k, v);
        }
      }
    } catch {
      // Ignore malformed storage data
    }
  }

  private persist(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const obj: Record<string, StoredRuntimePreference> = {};
      for (const [k, v] of this.entries.entries()) {
        obj[k] = v;
      }
      window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // Ignore quota/private-browsing errors
    }
  }

  public setPreference(input: {
    projectId: string;
    subprojectId?: string;
    targetId?: string;
    engineId: string;
    configHash?: string;
    source?: 'user-manual' | 'user-override';
  }): StoredRuntimePreference {
    this.ensureHydrated();
    const scope: PreferenceScope = input.targetId
      ? 'target'
      : input.subprojectId
        ? 'subproject'
        : 'project';
    const key = buildPreferenceKey(input);
    const record: StoredRuntimePreference = {
      engineId: input.engineId,
      scope,
      projectId: input.projectId,
      ...(input.subprojectId ? { subprojectId: input.subprojectId } : {}),
      ...(input.targetId ? { targetId: input.targetId } : {}),
      ...(input.configHash ? { configHash: input.configHash } : {}),
      source: input.source ?? 'user-manual',
      updatedAt: Date.now(),
    };
    this.entries.set(key, record);
    this.persist();
    this.notify();
    return { ...record };
  }

  public resetPreference(scope: {
    projectId: string;
    subprojectId?: string;
    targetId?: string;
  }): boolean {
    this.ensureHydrated();
    const key = buildPreferenceKey(scope);
    const deleted = this.entries.delete(key);
    if (deleted) {
      this.persist();
      this.notify();
    }
    return deleted;
  }

  public clearProject(projectId: string): void {
    this.ensureHydrated();
    let changed = false;
    for (const [key, value] of this.entries.entries()) {
      if (value.projectId === projectId) {
        this.entries.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.persist();
      this.notify();
    }
  }

  public clearAll(): void {
    this.ensureHydrated();
    this.entries.clear();
    this.persist();
    this.notify();
  }

  /**
   * Resolves the highest-specificity preference (target > subproject > project)
   * and flags staleness if `currentConfigHash` changed since it was recorded.
   */
  public resolvePreference(scope: {
    projectId: string;
    subprojectId?: string;
    targetId?: string;
    currentConfigHash?: string;
  }): PreferenceLookupResult {
    this.ensureHydrated();

    const candidates: string[] = [];
    if (scope.targetId) {
      candidates.push(
        buildPreferenceKey({
          projectId: scope.projectId,
          subprojectId: scope.subprojectId,
          targetId: scope.targetId,
        }),
      );
    }
    if (scope.subprojectId) {
      candidates.push(
        buildPreferenceKey({
          projectId: scope.projectId,
          subprojectId: scope.subprojectId,
        }),
      );
    }
    candidates.push(buildPreferenceKey({ projectId: scope.projectId }));

    for (const key of candidates) {
      const found = this.entries.get(key);
      if (!found) continue;
      if (
        scope.currentConfigHash &&
        found.configHash &&
        found.configHash !== scope.currentConfigHash
      ) {
        return {
          preference: null,
          stale: true,
          reason: `Saved runtime preference "${found.engineId}" (${found.scope}) was invalidated because project configuration changed.`,
        };
      }
      return { preference: { ...found }, stale: false };
    }

    return { preference: null, stale: false };
  }
}

export const runtimePreferencesStore = new RuntimePreferencesStore();

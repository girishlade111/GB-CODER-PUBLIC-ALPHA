import type { ProjectFile } from '../../types/files';

/**
 * Runtime Execution Trust Boundary
 *
 * Distinguishes trusted workspace/starter projects from untrusted imported
 * repositories (e.g. Phase 09 public GitHub imports) and flags npm lifecycle
 * scripts that run arbitrary code during installation.
 *
 * Untrusted projects must not auto-install, run dev/install scripts, or execute
 * fallback preview JavaScript without explicit user consent. Consent is scoped
 * to a project ID, source revision, and execution configuration fingerprint, and
 * persists across reloads and project switches.
 */

export type ProjectTrustLevel = 'trusted' | 'untrusted';

export interface ProjectTrustState {
  level: ProjectTrustLevel;
  source?: string;
  sourceRevision?: string;
  executionConfigHash?: string;
  userConsented: boolean;
  updatedAt: number;
}

export interface LifecycleHookInspection {
  hasLifecycleHooks: boolean;
  hooks: Array<{ path: string; scriptName: string; command: string }>;
  parseError?: string;
}

export interface AutoExecutionPolicy {
  trustLevel: ProjectTrustLevel;
  canAutoInstall: boolean;
  canAutoStart: boolean;
  requiresConsent: boolean;
  useIgnoreScripts: boolean;
  detectedHooks: LifecycleHookInspection['hooks'];
  reason?: string;
}

const TRUST_STORAGE_KEY = 'gb-coder-runtime-trust-v1';

const INSTALL_LIFECYCLE_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepack',
  'prepublishOnly',
] as const;

export function inspectPackageLifecycleHooks(files: ProjectFile[]): LifecycleHookInspection {
  const hooks: Array<{ path: string; scriptName: string; command: string }> = [];
  let parseError: string | undefined;

  for (const file of files || []) {
    const cleanPath = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (cleanPath !== 'package.json' && !cleanPath.endsWith('/package.json')) {
      continue;
    }
    try {
      const parsed = JSON.parse(file.content || '{}') as { scripts?: Record<string, unknown> };
      const scripts = parsed?.scripts;
      if (!scripts || typeof scripts !== 'object') continue;
      for (const hookName of INSTALL_LIFECYCLE_SCRIPTS) {
        const val = scripts[hookName];
        if (typeof val === 'string' && val.trim().length > 0) {
          hooks.push({
            path: cleanPath,
            scriptName: hookName,
            command: val.trim(),
          });
        }
      }
    } catch (err) {
      if (cleanPath === 'package.json') {
        parseError = err instanceof Error ? err.message : 'Invalid package.json';
      }
    }
  }

  return {
    hasLifecycleHooks: hooks.length > 0,
    hooks,
    parseError,
  };
}

/**
 * Deterministic hash of execution-relevant configuration (manifests, lockfiles,
 * Vite/Astro/Next/Angular configs, and static HTML script structure). Material
 * changes invalidate prior execution consent for untrusted projects.
 */
export function computeExecutionConfigHash(files: ProjectFile[]): string {
  const relevantEntries: Array<[string, string]> = [];
  for (const file of files || []) {
    const clean = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const lower = clean.toLowerCase();
    if (
      lower === 'package.json' ||
      lower.endsWith('/package.json') ||
      lower === 'package-lock.json' ||
      lower.endsWith('/package-lock.json') ||
      lower === 'pnpm-lock.yaml' ||
      lower.endsWith('/pnpm-lock.yaml') ||
      lower === 'pnpm-lock.yml' ||
      lower.endsWith('/pnpm-lock.yml') ||
      lower === 'yarn.lock' ||
      lower.endsWith('/yarn.lock') ||
      lower === '.npmrc' ||
      lower === '.yarnrc.yml' ||
      lower === 'pyproject.toml' ||
      lower.endsWith('/pyproject.toml') ||
      lower === 'requirements.txt' ||
      lower.endsWith('/requirements.txt') ||
      lower === 'pipfile' ||
      lower.endsWith('/pipfile') ||
      lower === 'setup.py' ||
      lower.endsWith('/setup.py') ||
      lower === 'composer.json' ||
      lower.endsWith('/composer.json') ||
      lower === 'gemfile' ||
      lower.endsWith('/gemfile') ||
      lower === 'blueprint.json' ||
      lower === 'micropython.json' ||
      lower.endsWith('/micropython.json') ||
      /^(?:[^/]+\/)*(?:vite|next|astro|svelte)\.config\.(js|mjs|cjs|ts)$/i.test(lower) ||
      /(?:^|\/)angular\.json$/i.test(lower)
    ) {
      relevantEntries.push([clean, file.content || '']);
    }
  }

  if (relevantEntries.length === 0) {
    // Static project: capture root HTML and JS paths/contents hash so adding or
    // altering scripts triggers reevaluation if untrusted.
    for (const file of files || []) {
      const clean = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (/\.(html?|m?js)$/i.test(clean)) {
        relevantEntries.push([clean, file.content || '']);
      }
    }
  }

  relevantEntries.sort((a, b) => a[0].localeCompare(b[0]));
  const serialized = JSON.stringify(relevantEntries);
  let h1 = 5381;
  let h2 = 2166136261;
  for (let i = 0; i < serialized.length; i += 1) {
    const c = serialized.charCodeAt(i);
    h1 = ((h1 << 5) + h1) ^ c;
    h2 = Math.imul(h2 ^ c, 16777619);
  }
  return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}-${serialized.length}`;
}

export function evaluateAutoExecutionPolicy(options: {
  files: ProjectFile[];
  trustLevel?: ProjectTrustLevel;
  userConsented?: boolean;
  expectedSourceRevision?: string;
  consentedSourceRevision?: string;
  expectedExecutionConfigHash?: string;
  consentedExecutionConfigHash?: string;
}): AutoExecutionPolicy {
  const trustLevel: ProjectTrustLevel = options.trustLevel ?? 'trusted';
  const hookInfo = inspectPackageLifecycleHooks(options.files);

  if (trustLevel === 'trusted') {
    return {
      trustLevel: 'trusted',
      canAutoInstall: true,
      canAutoStart: true,
      requiresConsent: false,
      useIgnoreScripts: false,
      detectedHooks: hookInfo.hooks,
    };
  }

  let userConsented = Boolean(options.userConsented);

  if (
    userConsented &&
    options.expectedSourceRevision &&
    options.consentedSourceRevision !== options.expectedSourceRevision
  ) {
    userConsented = false;
  }

  if (
    userConsented &&
    options.expectedExecutionConfigHash &&
    options.consentedExecutionConfigHash !== options.expectedExecutionConfigHash
  ) {
    userConsented = false;
  }

  if (!userConsented) {
    const hookSummary =
      hookInfo.hooks.length > 0
        ? ` Detected install hooks: ${hookInfo.hooks.map((h) => h.scriptName).join(', ')}.`
        : '';
    return {
      trustLevel: 'untrusted',
      canAutoInstall: false,
      canAutoStart: false,
      requiresConsent: true,
      useIgnoreScripts: true,
      detectedHooks: hookInfo.hooks,
      reason: `Untrusted imported project requires explicit user consent before automatic dependency installation or server execution.${hookSummary}`,
    };
  }

  return {
    trustLevel: 'untrusted',
    canAutoInstall: true,
    canAutoStart: true,
    requiresConsent: false,
    useIgnoreScripts: false,
    detectedHooks: hookInfo.hooks,
  };
}

class RuntimeTrustRegistry {
  private entries = new Map<string, ProjectTrustState>();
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
        // Ignore subscriber errors
      }
    }
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem(TRUST_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, ProjectTrustState>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [id, state] of Object.entries(parsed)) {
        if (state && (state.level === 'trusted' || state.level === 'untrusted')) {
          this.entries.set(id, {
            level: state.level,
            source: state.source,
            sourceRevision: state.sourceRevision,
            executionConfigHash: state.executionConfigHash,
            userConsented: Boolean(state.userConsented),
            updatedAt: Number(state.updatedAt) || 0,
          });
        }
      }
    } catch {
      // Ignore malformed localStorage entries
    }
  }

  private persist(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const serialized: Record<string, ProjectTrustState> = {};
      for (const [id, state] of this.entries.entries()) {
        if (id.startsWith('guest-')) continue;
        serialized[id] = state;
      }
      window.localStorage.setItem(TRUST_STORAGE_KEY, JSON.stringify(serialized));
    } catch {
      // Ignore storage quota/private browsing errors
    }
  }

  public getTrust(projectId: string | null | undefined): ProjectTrustState {
    this.ensureHydrated();
    if (!projectId) {
      return { level: 'trusted', userConsented: true, updatedAt: 0 };
    }
    return (
      this.entries.get(projectId) ?? {
        level: 'trusted',
        userConsented: false,
        updatedAt: 0,
      }
    );
  }

  public setTrust(
    projectId: string,
    level: ProjectTrustLevel,
    options?: {
      source?: string;
      sourceRevision?: string;
      executionConfigHash?: string;
      userConsented?: boolean;
    },
  ): ProjectTrustState {
    this.ensureHydrated();
    const state: ProjectTrustState = {
      level,
      source: options?.source,
      sourceRevision: options?.sourceRevision,
      executionConfigHash: options?.executionConfigHash,
      userConsented: options?.userConsented ?? (level === 'trusted'),
      updatedAt: Date.now(),
    };
    this.entries.set(projectId, state);
    this.persist();
    this.notify();
    return state;
  }

  public canExecute(projectId: string | null | undefined): { allowed: boolean; reason?: string } {
    this.ensureHydrated();
    if (!projectId) {
      return { allowed: true };
    }
    const state = this.getTrust(projectId);
    if (state.level === 'untrusted' && !state.userConsented) {
      return {
        allowed: false,
        reason:
          'Execution blocked: this imported repository is untrusted (Import Only). Approve "Trust & Run" in Repository Trust controls before running scripts, installs, or terminal commands.',
      };
    }
    return { allowed: true };
  }

  /**
   * Reconciles in-memory/localStorage trust state against a persisted project record
   * and its current files. Ensures reloads and project switches cannot bypass the
   * trust boundary, and reevaluates consent if source revision or execution config changed.
   */
  public syncProjectTrust(options: {
    projectId: string;
    recordTrustLevel?: ProjectTrustLevel;
    source?: string;
    sourceRevision?: string;
    files: ProjectFile[];
  }): ProjectTrustState {
    this.ensureHydrated();
    const existing = this.entries.get(options.projectId);
    const currentConfigHash = computeExecutionConfigHash(options.files);

    if (options.recordTrustLevel === 'untrusted') {
      if (!existing) {
        return this.setTrust(options.projectId, 'untrusted', {
          source: options.source,
          sourceRevision: options.sourceRevision,
          executionConfigHash: currentConfigHash,
          userConsented: false,
        });
      }

      const sourceChanged =
        (options.source && existing.source && existing.source !== options.source) ||
        (options.sourceRevision && existing.sourceRevision !== options.sourceRevision);
      const configChanged =
        Boolean(existing.executionConfigHash) && existing.executionConfigHash !== currentConfigHash;

      if (sourceChanged || configChanged) {
        return this.setTrust(options.projectId, 'untrusted', {
          source: options.source ?? existing.source,
          sourceRevision: options.sourceRevision ?? existing.sourceRevision,
          executionConfigHash: currentConfigHash,
          userConsented: false,
        });
      }

      if (existing.level !== 'untrusted') {
        return this.setTrust(options.projectId, 'untrusted', {
          source: options.source ?? existing.source,
          sourceRevision: options.sourceRevision ?? existing.sourceRevision,
          executionConfigHash: currentConfigHash,
          userConsented: false,
        });
      }

      return existing;
    }

    if (existing) {
      if (
        existing.level === 'untrusted' &&
        ((options.source && existing.source && existing.source !== options.source) ||
          (options.sourceRevision && existing.sourceRevision !== options.sourceRevision) ||
          (existing.executionConfigHash && existing.executionConfigHash !== currentConfigHash))
      ) {
        return this.setTrust(options.projectId, 'untrusted', {
          source: options.source ?? existing.source,
          sourceRevision: options.sourceRevision ?? existing.sourceRevision,
          executionConfigHash: currentConfigHash,
          userConsented: false,
        });
      }
      return existing;
    }

    return {
      level: 'trusted',
      userConsented: true,
      updatedAt: 0,
    };
  }

  public grantConsent(
    projectId: string,
    options?: {
      source?: string;
      sourceRevision?: string;
      executionConfigHash?: string;
    },
  ): ProjectTrustState {
    this.ensureHydrated();
    const current = this.getTrust(projectId);
    const next: ProjectTrustState = {
      ...current,
      ...(options?.source ? { source: options.source } : {}),
      ...(options?.sourceRevision ? { sourceRevision: options.sourceRevision } : {}),
      ...(options?.executionConfigHash ? { executionConfigHash: options.executionConfigHash } : {}),
      userConsented: true,
      updatedAt: Date.now(),
    };
    this.entries.set(projectId, next);
    this.persist();
    this.notify();
    return next;
  }

  public revokeConsent(projectId: string): ProjectTrustState {
    this.ensureHydrated();
    const current = this.getTrust(projectId);
    const next: ProjectTrustState = {
      ...current,
      level: 'untrusted',
      userConsented: false,
      updatedAt: Date.now(),
    };
    this.entries.set(projectId, next);
    this.persist();
    this.notify();
    return next;
  }

  public clear(projectId?: string): void {
    this.ensureHydrated();
    if (projectId) {
      this.entries.delete(projectId);
    } else {
      this.entries.clear();
    }
    this.persist();
    this.notify();
  }
}

export const runtimeTrustRegistry = new RuntimeTrustRegistry();

import type { ProjectFile } from '../../types/files';

/**
 * Runtime Execution Trust Boundary
 *
 * Distinguishes trusted workspace/starter projects from untrusted imported
 * repositories (e.g. Phase 09 public GitHub imports) and flags npm lifecycle
 * scripts that run arbitrary code during installation.
 *
 * Untrusted projects must not auto-install or execute dev/install scripts
 * without explicit user consent.
 */

export type ProjectTrustLevel = 'trusted' | 'untrusted';

export interface ProjectTrustState {
  level: ProjectTrustLevel;
  source?: string;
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

export function evaluateAutoExecutionPolicy(options: {
  files: ProjectFile[];
  trustLevel?: ProjectTrustLevel;
  userConsented?: boolean;
}): AutoExecutionPolicy {
  const trustLevel: ProjectTrustLevel = options.trustLevel ?? 'trusted';
  const userConsented = Boolean(options.userConsented);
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

  public getTrust(projectId: string | null | undefined): ProjectTrustState {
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
    options?: { source?: string; userConsented?: boolean },
  ): ProjectTrustState {
    const state: ProjectTrustState = {
      level,
      source: options?.source,
      userConsented: options?.userConsented ?? (level === 'trusted'),
      updatedAt: Date.now(),
    };
    this.entries.set(projectId, state);
    return state;
  }

  public grantConsent(projectId: string): ProjectTrustState {
    const current = this.getTrust(projectId);
    const next: ProjectTrustState = {
      ...current,
      userConsented: true,
      updatedAt: Date.now(),
    };
    this.entries.set(projectId, next);
    return next;
  }

  public revokeConsent(projectId: string): ProjectTrustState {
    const current = this.getTrust(projectId);
    const next: ProjectTrustState = {
      ...current,
      level: 'untrusted',
      userConsented: false,
      updatedAt: Date.now(),
    };
    this.entries.set(projectId, next);
    return next;
  }

  public clear(projectId?: string): void {
    if (projectId) {
      this.entries.delete(projectId);
    } else {
      this.entries.clear();
    }
  }
}

export const runtimeTrustRegistry = new RuntimeTrustRegistry();

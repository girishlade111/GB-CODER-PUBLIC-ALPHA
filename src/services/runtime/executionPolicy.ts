import type { ProjectFile } from '../../types/files';
import {
  computeExecutionConfigHash,
  evaluateAutoExecutionPolicy,
  runtimeTrustRegistry,
  type ProjectTrustLevel,
} from '../webcontainer/runtimeTrust';

/**
 * Permanent Browser-Only Execution Policy (MR-00 Foundation).
 *
 * All user project code executes locally on the user's device inside supported
 * browser runtimes (WebContainer, Web Workers, sandboxed iframes). Remote
 * user-code execution, cloud VMs, Docker backends, and automatic remote
 * fallbacks are permanently disabled.
 */

export const EXECUTION_MODE = 'browser-only' as const;
export const REMOTE_EXECUTION_ALLOWED = false as const;

export type RuntimePolicyErrorCode =
  | 'REMOTE_EXECUTION_DISABLED'
  | 'EXECUTION_DENIED_UNTRUSTED'
  | 'EXECUTION_DENIED_CONSENT_STALE'
  | 'EXECUTION_DENIED_UNAUTHORIZED_PATH'
  | 'UNSUPPORTED_RUNTIME'
  | 'RUNTIME_UNAVAILABLE'
  | 'SECRET_EXPOSURE_BLOCKED';

export interface RuntimePolicyErrorDetails {
  code: RuntimePolicyErrorCode;
  runtimeId?: string;
  recoverable: boolean;
  userAction?: string;
}

export class RuntimePolicyError extends Error {
  public readonly code: RuntimePolicyErrorCode;
  public readonly runtimeId?: string;
  public readonly recoverable: boolean;
  public readonly userAction?: string;

  constructor(message: string, details: RuntimePolicyErrorDetails) {
    super(message);
    this.name = 'RuntimePolicyError';
    this.code = details.code;
    this.runtimeId = details.runtimeId;
    this.recoverable = details.recoverable;
    this.userAction = details.userAction;
  }
}

export type ExecutionIntent =
  | 'auto-detect'
  | 'auto-start'
  | 'user-run'
  | 'install'
  | 'terminal'
  | 'ai-terminal'
  | 'native-init'
  | 'native-run'
  | 'native-reset'
  | 'remote-exec';

export interface ExecutionAuthorizationRequest {
  projectId: string | null | undefined;
  intent: ExecutionIntent;
  files?: ProjectFile[];
  trustLevel?: ProjectTrustLevel;
  importSource?: {
    repoFullName?: string;
    commitSha?: string;
  };
  targetPath?: string;
  requestedRuntime?: string;
}

export interface ExecutionAuthorizationResult {
  allowed: boolean;
  executionMode: typeof EXECUTION_MODE;
  errorCode?: RuntimePolicyErrorCode;
  reason?: string;
  useIgnoreScripts?: boolean;
}

export interface RuntimeLicenseMetadata {
  runtimeId: string;
  upstreamSource: string;
  pinnedVersion: string;
  licenseSpdx: string;
  commercialUseStatus: 'approved' | 'review-required' | 'restricted';
  redistributionStatus: 'approved' | 'review-required' | 'restricted' | 'cdn-fetched';
  browserCompatibility: string[];
  limitations: string[];
  integrityRequirement: string;
}

export const RUNTIME_LICENSING_POLICY_NOTES = {
  policyVersion: 'MR-00',
  rules: [
    'Every future runtime must reference an official upstream source.',
    'Runtime assets must be version-pinned (no floating trunk/latest tags).',
    'License metadata (SPDX) must be recorded before integration.',
    'Commercial use and redistribution must be reviewed independently of free download availability.',
    'Browser compatibility evidence and capability limitations must be documented.',
    'External runtime assets must satisfy integrity requirements (SHA-256 / pinned immutable URLs).',
  ],
  unresolvedReviews: [
    {
      dependency: '@webcontainer/api',
      pinnedVersion: '^1.6.4',
      status: 'review-required',
      note: 'Verify current official StackBlitz WebContainer commercial-use licensing terms before commercial distribution.',
    },
  ],
} as const;

/**
 * Validates required licensing and provenance metadata for future runtime integrations.
 */
export function validateRuntimeRegistrationMetadata(
  meta: Partial<RuntimeLicenseMetadata>,
): { valid: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!meta.runtimeId?.trim()) missing.push('runtimeId');
  if (!meta.upstreamSource?.trim()) missing.push('upstreamSource');
  if (!meta.pinnedVersion?.trim()) missing.push('pinnedVersion');
  if (!meta.licenseSpdx?.trim()) missing.push('licenseSpdx');
  if (!meta.commercialUseStatus) missing.push('commercialUseStatus');
  if (!meta.redistributionStatus) missing.push('redistributionStatus');
  if (!Array.isArray(meta.browserCompatibility) || meta.browserCompatibility.length === 0) {
    missing.push('browserCompatibility');
  }
  if (!Array.isArray(meta.limitations) || meta.limitations.length === 0) {
    missing.push('limitations');
  }
  if (!meta.integrityRequirement?.trim()) missing.push('integrityRequirement');
  return { valid: missing.length === 0, missing };
}

const REMOTE_EXECUTION_ENDPOINT_PATTERNS: readonly RegExp[] = [
  /^\/?api\/sandbox(?:\/|$)/i,
  /^https?:\/\/[^/]+\/api\/sandbox(?:\/|$)/i,
  /^https?:\/\/(?:[a-z0-9-]+\.)*e2b\.dev(?:\/|$)/i,
];

/**
 * Returns true if the URL or path targets a removed remote execution endpoint.
 */
export function isRemoteExecutionEndpoint(urlOrPath: string): boolean {
  const normalized = String(urlOrPath || '').trim();
  if (!normalized) return false;
  return REMOTE_EXECUTION_ENDPOINT_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function createRemoteExecutionDisabledError(operation: string): RuntimePolicyError {
  return new RuntimePolicyError(
    `Remote execution is permanently disabled (${operation}). GB Coder runs user project code exclusively inside the browser.`,
    {
      code: 'REMOTE_EXECUTION_DISABLED',
      recoverable: false,
      userAction: 'Use a supported local browser runtime (WebContainer or isolated WASM worker).',
    },
  );
}

/**
 * Hard guard ensuring no code path attempts remote user-code execution.
 */
export function assertBrowserOnlyExecution(operation: string): void {
  throw createRemoteExecutionDisabledError(operation);
}

export function createUnsupportedRuntimeError(
  target: string,
  reason?: string,
): RuntimePolicyError {
  return new RuntimePolicyError(
    reason ||
      `Unsupported runtime "${target}". GB Coder does not fall back to remote servers for unsupported languages or frameworks.`,
    {
      code: 'UNSUPPORTED_RUNTIME',
      runtimeId: target,
      recoverable: false,
      userAction: 'Switch to a browser-supported runtime (WebContainer, Pyodide, PHP, WordPress, or jq WASM) or run locally on your machine.',
    },
  );
}

export function createRuntimeUnavailableError(
  runtimeId: string,
  reason: string,
  userAction?: string,
): RuntimePolicyError {
  return new RuntimePolicyError(reason, {
    code: 'RUNTIME_UNAVAILABLE',
    runtimeId,
    recoverable: true,
    userAction: userAction || 'Check browser compatibility (HTTPS, COOP/COEP cross-origin isolation) and retry locally.',
  });
}

/**
 * Validates that a workspace-relative execution path cannot escape the project tree.
 */
export function isAuthorizedWorkspacePath(rawPath: string | undefined): boolean {
  if (rawPath === undefined || rawPath === '') return true;
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed) return true;
  if (trimmed === '.' || trimmed === './') return true;
  if (trimmed.includes('\0')) return false;
  if (/^[a-zA-Z]:|^[/\\]/.test(trimmed)) return false;
  const segments = trimmed.replace(/\\/g, '/').split('/');
  if (segments.some((seg) => seg === '..')) return false;
  return true;
}

const SENSITIVE_RUNTIME_ENV_KEY_PATTERN =
  /(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|auth|cookie|credential|service[_-]?role|e2b|supabase|github[_-]?pat|aws[_-]?access|aws[_-]?secret)/i;

/**
 * Strips credentials, tokens, and host app secrets from environment maps passed to runtimes.
 */
export function sanitizeRuntimeEnv(
  env?: Record<string, string | undefined>,
): Record<string, string> {
  if (!env || typeof env !== 'object') return {};
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SENSITIVE_RUNTIME_ENV_KEY_PATTERN.test(key)) continue;
    clean[key] = String(value);
  }
  return clean;
}

/**
 * Redacts common host credentials, GitHub tokens, AI API keys, and legacy E2B keys.
 */
export function redactRuntimeSecrets(text: string): string {
  if (!text) return '';
  return text
    .replace(/\b(?:gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{22,})\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{20,}|AIzaSy[A-Za-z0-9_-]{30,}|gsk_[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:npm_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|e2b_[A-Za-z0-9]{8,})\b/g, '[REDACTED_SECRET]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/([a-zA-Z0-9_-]{20,}):([a-zA-Z0-9_-]{20,})@/g, '[REDACTED_SECRET]@')
    .replace(/([?&](?:token|key|api_key|npm_auth_token|password)=)[^&\s"'`]+/gi, '$1[REDACTED]');
}

/**
 * Single unified execution authorization check across WebContainer, native WASM
 * workers, terminals, and AI agent tools. Reuses `runtimeTrustRegistry` directly
 * so there is never a competing trust store.
 */
export function authorizeExecution(
  request: ExecutionAuthorizationRequest,
): ExecutionAuthorizationResult {
  if (request.intent === 'remote-exec') {
    const err = createRemoteExecutionDisabledError(request.requestedRuntime || 'remote sandbox');
    return {
      allowed: false,
      executionMode: EXECUTION_MODE,
      errorCode: err.code,
      reason: err.message,
    };
  }

  if (request.intent === 'auto-detect') {
    return {
      allowed: false,
      executionMode: EXECUTION_MODE,
      errorCode: 'EXECUTION_DENIED_UNTRUSTED',
      reason: 'Passive project detection never executes user code.',
    };
  }

  if (request.targetPath !== undefined && !isAuthorizedWorkspacePath(request.targetPath)) {
    return {
      allowed: false,
      executionMode: EXECUTION_MODE,
      errorCode: 'EXECUTION_DENIED_UNAUTHORIZED_PATH',
      reason: `Unauthorized path rejected: "${request.targetPath}". Execution paths must remain relative to the project root.`,
    };
  }

  if (request.files && request.projectId) {
    const previous = runtimeTrustRegistry.getTrust(request.projectId);
    const hadPriorConsent = previous.level === 'untrusted' && previous.userConsented;
    const synced = runtimeTrustRegistry.syncProjectTrust({
      projectId: request.projectId,
      recordTrustLevel: request.trustLevel,
      source: request.importSource?.repoFullName,
      sourceRevision: request.importSource?.commitSha,
      files: request.files,
    });
    const policy = evaluateAutoExecutionPolicy({
      files: request.files,
      trustLevel: synced.level,
      userConsented: synced.userConsented,
      expectedSourceRevision: request.importSource?.commitSha,
      consentedSourceRevision: synced.sourceRevision,
      expectedExecutionConfigHash: computeExecutionConfigHash(request.files),
      consentedExecutionConfigHash: synced.executionConfigHash,
    });

    if (policy.requiresConsent) {
      return {
        allowed: false,
        executionMode: EXECUTION_MODE,
        errorCode: hadPriorConsent ? 'EXECUTION_DENIED_CONSENT_STALE' : 'EXECUTION_DENIED_UNTRUSTED',
        reason:
          policy.reason ||
          'Execution blocked until this imported repository is explicitly trusted.',
        useIgnoreScripts: policy.useIgnoreScripts,
      };
    }

    return {
      allowed: true,
      executionMode: EXECUTION_MODE,
      useIgnoreScripts: policy.useIgnoreScripts,
    };
  }

  if (request.trustLevel === 'untrusted') {
    const existing = request.projectId ? runtimeTrustRegistry.getTrust(request.projectId) : null;
    if (!existing || !existing.userConsented) {
      return {
        allowed: false,
        executionMode: EXECUTION_MODE,
        errorCode: 'EXECUTION_DENIED_UNTRUSTED',
        reason:
          'Execution blocked: untrusted imported project requires explicit user consent before execution.',
        useIgnoreScripts: true,
      };
    }
  }

  const trustCheck = runtimeTrustRegistry.canExecute(request.projectId);
  if (!trustCheck.allowed) {
    return {
      allowed: false,
      executionMode: EXECUTION_MODE,
      errorCode: 'EXECUTION_DENIED_UNTRUSTED',
      reason: trustCheck.reason,
      useIgnoreScripts: true,
    };
  }

  return {
    allowed: true,
    executionMode: EXECUTION_MODE,
    useIgnoreScripts: false,
  };
}

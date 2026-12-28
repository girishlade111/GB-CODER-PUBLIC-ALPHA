/**
 * Local Workspace Secret Scanner (#88).
 *
 * Reuses `detectPotentialSecrets` from `shareExportService.ts` and adds
 * deterministic line/column scanning with STRICT masking so raw secret values
 * never enter findings, logs, localStorage, IndexedDB, or exported summaries.
 *
 * Heuristic scanning cannot guarantee the absence of secrets. It never
 * transmits project content externally and never modifies source automatically.
 */

import type { ProjectFile } from '../../types/files';
import { detectPotentialSecrets } from '../shareExportService';

export type SecretConfidence = 'confirmed-format' | 'suspected';
export type SecretSeverity = 'high' | 'medium' | 'low';

export interface SecretRuleDef {
  id: string;
  label: string;
  confidence: SecretConfidence;
  severity: SecretSeverity;
  pattern: RegExp;
  remediation: string;
  envOnly?: boolean;
}

const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'wasm', 'pdf', 'zip', 'gz', 'tar',
  'mp3', 'mp4', 'wav', 'webm', 'ogg', 'mov',
]);

export const SECRET_SCAN_RULES: SecretRuleDef[] = [
  {
    id: 'google-api-key',
    label: 'Google API key',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\bAIza[0-9A-Za-z\-_]{32,}\b/g,
    remediation: 'Revoke this key in Google Cloud Console, restrict HTTP referrers/APIs, and load it from a server-side env variable.',
  },
  {
    id: 'api-secret-key',
    label: 'API secret key',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\bsk-[0-9A-Za-z\-_]{20,}\b/g,
    remediation: 'Rotate this key immediately in your provider dashboard and move API calls behind a backend proxy.',
  },
  {
    id: 'github-token',
    label: 'GitHub token',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,})\b/g,
    remediation: 'Revoke this token under GitHub Settings > Developer settings and issue a scoped replacement.',
  },
  {
    id: 'aws-access-key',
    label: 'AWS access key',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    remediation: 'Deactivate this IAM access key in AWS Console and prefer short-lived IAM roles or STS credentials.',
  },
  {
    id: 'slack-token',
    label: 'Slack token',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    remediation: 'Rotate the Slack app token immediately and inject it via runtime environment variables.',
  },
  {
    id: 'private-key',
    label: 'Private key block',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g,
    remediation: 'Remove the private key from source, rotate the corresponding key pair/certificate, and store keys outside the repo.',
  },
  {
    id: 'jwt-token',
    label: 'JWT token',
    confidence: 'confirmed-format',
    severity: 'medium',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    remediation: 'Do not commit signed JWTs. Use short-lived tokens generated at runtime and revoke leaked sessions.',
  },
  {
    id: 'bearer-token',
    label: 'Bearer token',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\bBearer\s+[A-Za-z0-9\-._~+/=]{24,}\b/g,
    remediation: 'Replace hardcoded Bearer tokens with runtime auth headers fetched securely after sign-in.',
  },
  {
    id: 'auth-header',
    label: 'Authorization header',
    confidence: 'suspected',
    severity: 'medium',
    pattern: /\bAuthorization\s*[:=]\s*['"]?(?:(?:Basic|Bearer|Token|Digest)\s+)?([A-Za-z0-9._~+/=-]{12,})['"]?/gi,
    remediation: 'Move Authorization credentials to runtime configuration or server-side proxy headers.',
  },
  {
    id: 'cookie-header',
    label: 'Cookie header',
    confidence: 'suspected',
    severity: 'medium',
    pattern: /\b(?:Set-)?Cookie\s*[:=]\s*['"]?([^\s;"'\r\n]{8,})/gi,
    remediation: 'Remove hardcoded session cookies and let the browser/HTTP client manage cookies at runtime.',
  },
  {
    id: 'api-key-header',
    label: 'API key header',
    confidence: 'suspected',
    severity: 'high',
    pattern: /\b(?:x-goog-api-key|x-api-key|anthropic-api-key)\s*[:=]\s*['"]?([A-Za-z0-9._-]{8,})['"]?/gi,
    remediation: 'Inject API key headers only from a trusted backend service or user-supplied BYOK storage.',
  },
  {
    id: 'db-connection-uri',
    label: 'Database connection credentials',
    confidence: 'confirmed-format',
    severity: 'high',
    pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis):\/\/[^:\s/'"]+:([^@\s/'"]{4,})@/gi,
    remediation: 'Rotate the database password and supply connection URIs via server-side environment variables only.',
  },
  {
    id: 'token-assignment',
    label: 'Access or refresh token assignment',
    confidence: 'suspected',
    severity: 'medium',
    pattern: /\b(?:access_token|refresh_token|auth_token)\s*[:=]\s*['"]?([A-Za-z0-9\-._~+/=]{12,})['"]?/gi,
    remediation: 'Avoid hardcoding tokens in source; obtain tokens dynamically at runtime.',
  },
  {
    id: 'password-assignment',
    label: 'Password or secret assignment',
    confidence: 'suspected',
    severity: 'medium',
    pattern: /\b(?:password|passwd|client_secret|db_password|auth_secret|api_secret)\s*[:=]\s*['"]?([A-Za-z0-9!@#$%^&*._\-+/=]{8,})['"]?/gi,
    remediation: 'Move passwords and client secrets to environment variables or a secret manager, and rotate exposed values.',
  },
  {
    id: 'env-credential',
    label: 'Environment file credential',
    confidence: 'suspected',
    severity: 'medium',
    envOnly: true,
    pattern: /^[ \t]*([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|DSN|URI)[A-Z0-9_]*)\s*=\s*['"]?([^\s'"#]{8,})['"]?/gm,
    remediation: 'Keep .env files local and gitignored. Provide a .env.example with placeholder values only.',
  },
];

export interface SecretExclusion {
  id: string;
  projectId: string;
  path: string; // exact normalized path or '*' for rule-only within project
  ruleId: string;
  reason: string;
  createdAt: number;
}

export interface SecretFinding {
  id: string;
  ruleId: string;
  category: string;
  confidence: SecretConfidence;
  severity: SecretSeverity;
  remediation: string;
  filePath: string;
  line: number;
  column: number;
  maskedPreview: string;
  excluded: boolean;
  exclusionId?: string;
}

export interface WorkspaceSecretScanResult {
  scannedFiles: number;
  skippedBinaryFiles: number;
  activeCount: number;
  excludedCount: number;
  confirmedCount: number;
  suspectedCount: number;
  highCount: number;
  findings: SecretFinding[];
  legacyShareCategories: string[];
  cancelled?: boolean;
  durationMs: number;
  scannedAt: number;
}

export function maskSecretValue(raw: string, ruleId: string): string {
  if (ruleId === 'private-key') return '[REDACTED PRIVATE KEY HEADER]';
  const trimmed = raw.trim();
  // Never expose more than ~25% of short secrets.
  if (trimmed.length <= 12) return '*'.repeat(Math.max(8, trimmed.length));
  if (trimmed.length < 20) {
    return `${trimmed.slice(0, 2)}${'*'.repeat(Math.min(14, trimmed.length - 2))}`;
  }
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-2);
  return `${prefix}${'*'.repeat(Math.min(16, Math.max(6, trimmed.length - 6)))}${suffix}`;
}

export function isBinaryProjectFile(file: ProjectFile): boolean {
  if (file.encoding === 'base64') return true;
  const content = file.content || '';
  if (content.startsWith('data:image/')) return true;
  const base = file.path.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  if (BINARY_EXTS.has(ext)) return true;
  const sample = content.slice(0, 1024);
  return sample.includes('\0');
}

function isEnvFilePath(filePath: string): boolean {
  const base = (filePath.split('/').pop() ?? '').toLowerCase();
  return base === '.env' || (base.startsWith('.env.') && !base.endsWith('.example') && !base.endsWith('.sample'));
}

function isObviousPlaceholder(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  if (/^(example|changeme|placeholder|your[_-]|replace[_-]?me|dummy|todo|tbd|none|null|undefined|xxxxxxxx|\*{4,})/i.test(v)) {
    return true;
  }
  if (/^<[^>]+>$/.test(v) || /^\$\{[^}]+\}$/.test(v) || /^(process\.env\.|import\.meta\.env\.)/.test(v)) {
    return true;
  }
  return false;
}

function scanSingleFile(
  file: ProjectFile,
  exclusions: SecretExclusion[],
  projectId: string,
  legacySet: Set<string>,
  findings: SecretFinding[],
): void {
  const content = file.content || '';
  if (!content) return;

  for (const label of detectPotentialSecrets(content)) {
    legacySet.add(label);
  }

  const normPath = file.path.replace(/\\/g, '/');
  const isEnv = isEnvFilePath(normPath);
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const seenKeys = new Set<string>();

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const lineText = lines[lineIdx];
    if (!lineText) continue;
    for (const rule of SECRET_SCAN_RULES) {
      if (rule.envOnly && !isEnv) continue;
      const re = new RegExp(rule.pattern.source, rule.pattern.flags);
      let m: RegExpExecArray | null;
      while ((m = re.exec(lineText)) !== null) {
        if (m[0].length === 0) break;
        const captureValue =
          rule.id === 'env-credential' && m[2]
            ? m[2]
            : (rule.id === 'password-assignment' ||
                rule.id === 'token-assignment' ||
                rule.id === 'auth-header' ||
                rule.id === 'cookie-header' ||
                rule.id === 'api-key-header' ||
                rule.id === 'db-connection-uri') &&
                m[1]
              ? m[1]
              : m[0];

        if (rule.confidence === 'suspected' && isObviousPlaceholder(captureValue)) {
          continue;
        }
        // Avoid double-reporting an env key already caught as a specific confirmed rule on same line
        const col = m.index + 1;
        const dedupKey = `${lineIdx + 1}:${col}:${rule.id}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        const matchingExcl = exclusions.find(
          (ex) =>
            (!projectId || ex.projectId === projectId) &&
            (ex.path === normPath || ex.path === '*') &&
            ex.ruleId === rule.id,
        );
        findings.push({
          id: `${normPath}:${lineIdx + 1}:${col}:${rule.id}`,
          ruleId: rule.id,
          category: rule.label,
          confidence: rule.confidence,
          severity: rule.severity,
          remediation: rule.remediation,
          filePath: normPath,
          line: lineIdx + 1,
          column: col,
          maskedPreview: maskSecretValue(captureValue, rule.id),
          excluded: Boolean(matchingExcl),
          exclusionId: matchingExcl?.id,
        });
      }
    }
  }
}

function finalizeResult(
  scannedFiles: number,
  skippedBinaryFiles: number,
  findings: SecretFinding[],
  legacySet: Set<string>,
  t0: number,
  cancelled = false,
): WorkspaceSecretScanResult {
  const active = findings.filter((f) => !f.excluded);
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    scannedFiles,
    skippedBinaryFiles,
    activeCount: active.length,
    excludedCount: findings.length - active.length,
    confirmedCount: active.filter((f) => f.confidence === 'confirmed-format').length,
    suspectedCount: active.filter((f) => f.confidence === 'suspected').length,
    highCount: active.filter((f) => f.severity === 'high').length,
    findings,
    legacyShareCategories: Array.from(legacySet),
    cancelled,
    durationMs: Math.round((t1 - t0) * 100) / 100,
    scannedAt: Date.now(),
  };
}

export function scanWorkspaceForSecrets(
  files: ProjectFile[],
  exclusions: SecretExclusion[] = [],
  projectId = '',
): WorkspaceSecretScanResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const findings: SecretFinding[] = [];
  const legacySet = new Set<string>();
  let scannedFiles = 0;
  let skippedBinaryFiles = 0;

  for (const file of files) {
    if (isBinaryProjectFile(file)) {
      skippedBinaryFiles++;
      continue;
    }
    if (!file.content) continue;
    scannedFiles++;
    scanSingleFile(file, exclusions, projectId, legacySet, findings);
  }

  return finalizeResult(scannedFiles, skippedBinaryFiles, findings, legacySet, t0, false);
}

/**
 * Chunked async workspace scanner with progress callbacks and cancellation so
 * large workspaces never freeze the editor UI.
 */
export async function scanWorkspaceForSecretsAsync(
  files: ProjectFile[],
  exclusions: SecretExclusion[] = [],
  projectId = '',
  options?: {
    signal?: AbortSignal;
    chunkSize?: number;
    onProgress?: (processed: number, total: number) => void;
  },
): Promise<WorkspaceSecretScanResult> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const findings: SecretFinding[] = [];
  const legacySet = new Set<string>();
  const chunkSize = Math.max(10, options?.chunkSize ?? 25);
  let scannedFiles = 0;
  let skippedBinaryFiles = 0;

  for (let i = 0; i < files.length; i++) {
    if (options?.signal?.aborted) {
      return finalizeResult(scannedFiles, skippedBinaryFiles, findings, legacySet, t0, true);
    }
    const file = files[i];
    if (isBinaryProjectFile(file)) {
      skippedBinaryFiles++;
    } else if (file.content) {
      scannedFiles++;
      scanSingleFile(file, exclusions, projectId, legacySet, findings);
    }
    if ((i + 1) % chunkSize === 0 || i === files.length - 1) {
      options?.onProgress?.(i + 1, files.length);
      if (i < files.length - 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  }

  return finalizeResult(scannedFiles, skippedBinaryFiles, findings, legacySet, t0, false);
}

/**
 * Produces a strictly masked exportable scan summary containing zero raw secret values.
 */
export function buildMaskedSecretReport(result: WorkspaceSecretScanResult): string {
  return JSON.stringify(
    {
      reportType: 'gb-coder-secret-scan-masked-summary',
      disclaimer:
        'Heuristic local pattern matching cannot guarantee the absence of secrets. Raw values are never stored or exported.',
      scannedAt: new Date(result.scannedAt).toISOString(),
      scannedFiles: result.scannedFiles,
      skippedBinaryFiles: result.skippedBinaryFiles,
      activeCount: result.activeCount,
      excludedCount: result.excludedCount,
      confirmedCount: result.confirmedCount,
      suspectedCount: result.suspectedCount,
      highCount: result.highCount,
      findings: result.findings.map((f) => ({
        ruleId: f.ruleId,
        category: f.category,
        confidence: f.confidence,
        severity: f.severity,
        filePath: f.filePath,
        line: f.line,
        column: f.column,
        maskedPreview: f.maskedPreview,
        remediation: f.remediation,
        excluded: f.excluded,
      })),
    },
    null,
    2,
  );
}

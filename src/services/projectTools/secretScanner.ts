/**
 * Local Workspace Secret Scanner (#88).
 *
 * Reuses `detectPotentialSecrets` from `shareExportService.ts` and adds
 * deterministic line/column scanning with STRICT masking so raw secret values
 * never enter findings, logs, localStorage, IndexedDB, or exported summaries.
 */

import type { ProjectFile } from '../../types/files';
import { detectPotentialSecrets } from '../shareExportService';

export type SecretConfidence = 'confirmed-format' | 'suspected';

export interface SecretRuleDef {
  id: string;
  label: string;
  confidence: SecretConfidence;
  pattern: RegExp;
}

const SCAN_RULES: SecretRuleDef[] = [
  { id: 'google-api-key', label: 'Google API key', confidence: 'confirmed-format', pattern: /\bAIza[0-9A-Za-z\-_]{32,}\b/g },
  { id: 'api-secret-key', label: 'API secret key', confidence: 'confirmed-format', pattern: /\bsk-[0-9A-Za-z\-_]{20,}\b/g },
  { id: 'github-token', label: 'GitHub token', confidence: 'confirmed-format', pattern: /\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,})\b/g },
  { id: 'aws-access-key', label: 'AWS access key', confidence: 'confirmed-format', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'slack-token', label: 'Slack token', confidence: 'confirmed-format', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { id: 'private-key', label: 'Private key block', confidence: 'confirmed-format', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'bearer-token', label: 'Bearer token', confidence: 'confirmed-format', pattern: /\bBearer\s+[A-Za-z0-9\-._~+/=]{24,}\b/g },
  {
    id: 'password-assignment',
    label: 'Password or secret assignment',
    confidence: 'suspected',
    pattern: /\b(?:password|passwd|client_secret|db_password|auth_secret|api_secret)\s*[:=]\s*['"]?([A-Za-z0-9!@#$%^&*._\-+/=]{8,})['"]?/gi,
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
  filePath: string;
  line: number;
  column: number;
  maskedPreview: string;
  excluded: boolean;
  exclusionId?: string;
}

export interface WorkspaceSecretScanResult {
  scannedFiles: number;
  activeCount: number;
  excludedCount: number;
  confirmedCount: number;
  suspectedCount: number;
  findings: SecretFinding[];
  legacyShareCategories: string[];
  scannedAt: number;
}

export function maskSecretValue(raw: string, ruleId: string): string {
  if (ruleId === 'private-key') return '[REDACTED PRIVATE KEY HEADER]';
  const trimmed = raw.trim();
  if (trimmed.length <= 8) return '*'.repeat(Math.max(4, trimmed.length));
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-2);
  return `${prefix}${'*'.repeat(Math.min(16, Math.max(4, trimmed.length - 6)))}${suffix}`;
}

export function scanWorkspaceForSecrets(
  files: ProjectFile[],
  exclusions: SecretExclusion[] = [],
  projectId = '',
): WorkspaceSecretScanResult {
  const findings: SecretFinding[] = [];
  const legacySet = new Set<string>();
  let scannedFiles = 0;

  for (const file of files) {
    if (file.encoding === 'base64') continue;
    const content = file.content || '';
    if (!content) continue;
    scannedFiles++;

    for (const label of detectPotentialSecrets(content)) {
      legacySet.add(label);
    }

    const lines = content.replace(/\r\n/g, '\n').split('\n');
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineText = lines[lineIdx];
      for (const rule of SCAN_RULES) {
        const re = new RegExp(rule.pattern.source, rule.pattern.flags);
        let m: RegExpExecArray | null;
        while ((m = re.exec(lineText)) !== null) {
          const matchedText = rule.id === 'password-assignment' && m[1] ? m[1] : m[0];
          // Skip obvious placeholder examples
          if (rule.confidence === 'suspected' && /^(example|changeme|placeholder|your[_-]?password|xxxxxxxx)/i.test(matchedText)) {
            continue;
          }
          const col = m.index + 1;
          const normPath = file.path.replace(/\\/g, '/');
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
            filePath: normPath,
            line: lineIdx + 1,
            column: col,
            maskedPreview: maskSecretValue(matchedText, rule.id),
            excluded: Boolean(matchingExcl),
            exclusionId: matchingExcl?.id,
          });
        }
      }
    }
  }

  const active = findings.filter((f) => !f.excluded);
  return {
    scannedFiles,
    activeCount: active.length,
    excludedCount: findings.length - active.length,
    confirmedCount: active.filter((f) => f.confidence === 'confirmed-format').length,
    suspectedCount: active.filter((f) => f.confidence === 'suspected').length,
    findings,
    legacyShareCategories: Array.from(legacySet),
    scannedAt: Date.now(),
  };
}

/**
 * Produces a strictly masked exportable scan summary containing zero raw secret values.
 */
export function buildMaskedSecretReport(result: WorkspaceSecretScanResult): string {
  return JSON.stringify(
    {
      reportType: 'gb-coder-secret-scan-masked-summary',
      scannedAt: new Date(result.scannedAt).toISOString(),
      scannedFiles: result.scannedFiles,
      activeCount: result.activeCount,
      excludedCount: result.excludedCount,
      confirmedCount: result.confirmedCount,
      suspectedCount: result.suspectedCount,
      findings: result.findings.map((f) => ({
        ruleId: f.ruleId,
        category: f.category,
        confidence: f.confidence,
        filePath: f.filePath,
        line: f.line,
        column: f.column,
        maskedPreview: f.maskedPreview,
        excluded: f.excluded,
      })),
    },
    null,
    2,
  );
}

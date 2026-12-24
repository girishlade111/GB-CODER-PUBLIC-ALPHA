/**
 * Project-Scoped Environment Variable Store (Phase 07B / Issue #167).
 *
 * Security & isolation guarantees:
 * - Every environment variable is strictly keyed by `projectId`.
 * - Project B can never read, inherit, or overwrite Project A's env vars.
 * - Defaults to volatile in-memory storage (dies on reload / clear).
 * - Never writes environment values into workspace layout metadata
 *   (`gb-coder-multi-project-workspace-v1`) or logs secret values.
 * - `listProjectEnvKeys` returns key names and metadata without exposing values.
 */
import { sanitizeRuntimeEnv } from '../runtime/executionPolicy.ts';

export interface ProjectEnvEntrySummary {
  key: string;
  isSecretLike: boolean;
  updatedAt: number;
}

interface StoredEnvEntry {
  value: string;
  updatedAt: number;
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_KEY_PATTERN = /(SECRET|TOKEN|KEY|PASSWORD|CREDENTIAL|AUTH|PRIVATE|WEBHOOK|DSN)/i;

const projectEnvMap = new Map<string, Map<string, StoredEnvEntry>>();

function assertValidProjectId(projectId: string): string {
  const trimmed = (projectId ?? '').trim();
  if (!trimmed) {
    throw new Error('Environment variable operations require a non-empty projectId.');
  }
  return trimmed;
}

export function isValidEnvVarName(key: string): boolean {
  return ENV_KEY_PATTERN.test((key ?? '').trim());
}

export function isSecretEnvVarName(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key ?? '');
}

/**
 * Sets an environment variable strictly for `projectId` in volatile memory.
 */
export function setProjectEnvVar(projectId: string, key: string, value: string): void {
  const pid = assertValidProjectId(projectId);
  const cleanKey = (key ?? '').trim();
  if (!isValidEnvVarName(cleanKey)) {
    throw new Error(`Invalid environment variable name: "${cleanKey}".`);
  }
  let bucket = projectEnvMap.get(pid);
  if (!bucket) {
    bucket = new Map();
    projectEnvMap.set(pid, bucket);
  }
  bucket.set(cleanKey, { value: String(value ?? ''), updatedAt: Date.now() });
}

/**
 * Reads a single environment variable strictly owned by `projectId`.
 * Returns `null` if absent; never inherits another project's value.
 */
export function getProjectEnvVar(projectId: string, key: string): string | null {
  const pid = assertValidProjectId(projectId);
  const bucket = projectEnvMap.get(pid);
  if (!bucket) return null;
  const entry = bucket.get((key ?? '').trim());
  return entry ? entry.value : null;
}

/**
 * Returns a sanitized environment record strictly for `projectId` suitable for
 * passing to a browser runtime spawn (runs through existing `sanitizeRuntimeEnv`).
 */
export function getSanitizedProjectRuntimeEnv(projectId: string): Record<string, string> {
  const pid = assertValidProjectId(projectId);
  const bucket = projectEnvMap.get(pid);
  if (!bucket || bucket.size === 0) return {};
  const raw: Record<string, string> = {};
  for (const [k, entry] of bucket.entries()) {
    raw[k] = entry.value;
  }
  return sanitizeRuntimeEnv(raw);
}

/**
 * Lists environment variable metadata for `projectId` without revealing values.
 */
export function listProjectEnvKeys(projectId: string): ProjectEnvEntrySummary[] {
  const pid = assertValidProjectId(projectId);
  const bucket = projectEnvMap.get(pid);
  if (!bucket) return [];
  return Array.from(bucket.entries())
    .map(([key, entry]) => ({
      key,
      isSecretLike: isSecretEnvVarName(key),
      updatedAt: entry.updatedAt,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export function deleteProjectEnvVar(projectId: string, key: string): boolean {
  const pid = assertValidProjectId(projectId);
  const bucket = projectEnvMap.get(pid);
  if (!bucket) return false;
  const removed = bucket.delete((key ?? '').trim());
  if (bucket.size === 0) projectEnvMap.delete(pid);
  return removed;
}

/**
 * Clears all volatile environment variables for `projectId` ONLY.
 */
export function clearProjectEnv(projectId: string): number {
  const pid = (projectId ?? '').trim();
  if (!pid) return 0;
  const bucket = projectEnvMap.get(pid);
  if (!bucket) return 0;
  const count = bucket.size;
  projectEnvMap.delete(pid);
  return count;
}

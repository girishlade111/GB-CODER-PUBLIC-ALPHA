import {
  isBinaryFilePath,
  isIgnoredBuildPath,
  isSensitiveFilePath,
} from '../ai/contextBuilder';
import { validateAndNormalizeArchivePath } from '../backup/backupCrypto';
import { detectPotentialSecrets } from '../shareExportService';
import type { CheckpointProjectFileInput } from './checkpointTypes';

const EXTRA_SENSITIVE_PATTERN = /(^|\/)\.git-credentials$/i;

/**
 * Validates and normalizes a workspace-relative path for checkpoint storage and restore.
 * Rejects absolute paths, drive prefixes, traversal (`..`), null bytes, and prototype keys.
 */
export function validateCheckpointPath(rawPath: string): string {
  return validateAndNormalizeArchivePath(rawPath);
}

/**
 * Determines whether a path should be excluded from checkpoints by default
 * (credentials, private keys, environment files, dependency/build caches).
 */
export function isCheckpointExcludedByDefault(filePath: string): boolean {
  const normalized = (filePath || '').replace(/\\/g, '/').trim();
  if (!normalized) return true;
  if (isSensitiveFilePath(normalized) || EXTRA_SENSITIVE_PATTERN.test(normalized)) {
    return true;
  }
  if (isIgnoredBuildPath(normalized)) {
    return true;
  }
  return false;
}

export function isCheckpointBinaryFile(file: CheckpointProjectFileInput): boolean {
  if (file.encoding === 'base64') return true;
  return isBinaryFilePath(file.path);
}

export interface CheckpointFileClassification {
  included: Array<CheckpointProjectFileInput & { path: string; isBinary: boolean }>;
  excluded: string[];
  secretWarningPaths: string[];
}

/**
 * Partitions project files into checkpointed vs excluded lists using existing
 * sensitive-file and build-artifact rules. Never logs or returns secret values.
 */
export function classifyCheckpointFiles(
  files: CheckpointProjectFileInput[],
  options: {
    excludeSensitive?: boolean;
    includeExcludedPaths?: string[];
  } = {},
): CheckpointFileClassification {
  const excludeSensitive = options.excludeSensitive !== false;
  const allowSet = new Set(
    (options.includeExcludedPaths ?? []).map((p) => {
      try {
        return validateCheckpointPath(p);
      } catch {
        return '';
      }
    }).filter(Boolean),
  );

  const included: Array<CheckpointProjectFileInput & { path: string; isBinary: boolean }> = [];
  const excluded: string[] = [];
  const secretWarningPaths: string[] = [];

  for (const file of files) {
    let cleanPath: string;
    try {
      cleanPath = validateCheckpointPath(file.path);
    } catch {
      excluded.push(String(file.path || '(invalid path)'));
      continue;
    }

    const excludedByRule = isCheckpointExcludedByDefault(cleanPath);
    if (excludeSensitive && excludedByRule && !allowSet.has(cleanPath)) {
      excluded.push(cleanPath);
      continue;
    }

    const isBinary = isCheckpointBinaryFile(file);
    if (!isBinary && file.content) {
      // Detect potential secrets by path ONLY; never expose matched secret values.
      if (detectPotentialSecrets(file.content).length > 0) {
        secretWarningPaths.push(cleanPath);
      }
    }

    included.push({
      ...file,
      path: cleanPath,
      encoding: file.encoding === 'base64' ? 'base64' : 'utf-8',
      content: typeof file.content === 'string' ? file.content : '',
      isBinary,
    });
  }

  return {
    included,
    excluded: Array.from(new Set(excluded)).sort(),
    secretWarningPaths: Array.from(new Set(secretWarningPaths)).sort(),
  };
}

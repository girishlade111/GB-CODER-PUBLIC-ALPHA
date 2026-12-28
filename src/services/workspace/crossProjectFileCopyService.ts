/**
 * Explicit Cross-Project File Copy Service (Phase 07C / Issue #167).
 *
 * Guarantees:
 * - Strictly copy-only: never deletes or modifies the source project/file.
 * - Requires distinct sourceProjectId and destinationProjectId.
 * - Validates destination path using Phase 06 `normalizeWorkspaceRelativePath`.
 * - Blocks sensitive/secret/credential/env paths from implicit cross-project copy.
 * - Supports both UTF-8 text and base64-encoded binary assets.
 * - Detects stale source or destination changes after preview confirmation.
 * - Creates a recovery checkpoint via `checkpointStore` BEFORE any approved
 *   destructive overwrite of an existing destination file.
 * - Persists strictly to `destinationProjectId` via `projectDatabase` and
 *   verifies exact destination content after write.
 */
import type { ProjectFile } from '../../types/files.ts';
import { languageForPath } from '../../types/files.ts';
import { normalizeWorkspaceRelativePath } from '../../utils/workspacePath.ts';
import { isSensitiveSearchPath } from '../search/workspaceSearchService.ts';
import { readProjectFiles, saveProjectFiles, snapshotOf } from '../projects/projectDatabase.ts';
import { checkpointStore } from '../checkpoints/checkpointStore.ts';

export type CrossProjectCopyErrorCode =
  | 'SAME_PROJECT'
  | 'INVALID_PATH'
  | 'SENSITIVE_FILE'
  | 'SOURCE_NOT_FOUND'
  | 'CONFLICT_EXISTS'
  | 'STALE_PREVIEW'
  | 'CHECKPOINT_FAILED'
  | 'PERSISTENCE_FAILED'
  | 'VERIFY_FAILED';

export interface CrossProjectCopyRequest {
  sourceProjectId: string;
  sourcePath: string;
  destinationProjectId: string;
  destinationPath: string;
  sourceVersion: 'working' | 'saved';
  workingSourceFile?: ProjectFile | null;
  allowOverwrite: boolean;
  expectedSourceContent?: string;
  expectedDestinationExisted?: boolean;
  expectedDestinationContent?: string;
}

export interface CrossProjectCopyResult {
  ok: boolean;
  errorCode?: CrossProjectCopyErrorCode;
  error?: string;
  destinationProjectId?: string;
  destinationPath?: string;
  copiedFile?: ProjectFile;
  checkpointId?: string;
  overwrote?: boolean;
}

export function suggestAlternateCopyPath(
  desiredPath: string,
  existingPaths: Iterable<string>,
): string {
  const existing = new Set(existingPaths);
  const clean = normalizeWorkspaceRelativePath(desiredPath) ?? desiredPath;
  if (!existing.has(clean)) return clean;

  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx === -1 ? '' : clean.slice(0, slashIdx + 1);
  const base = slashIdx === -1 ? clean : clean.slice(slashIdx + 1);
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  for (let i = 1; i <= 999; i += 1) {
    const suffix = i === 1 ? '-copy' : `-copy-${i}`;
    const candidate = `${dir}${stem}${suffix}${ext}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${dir}${stem}-${Date.now()}${ext}`;
}

export async function copyFileAcrossProjects(
  request: CrossProjectCopyRequest,
): Promise<CrossProjectCopyResult> {
  const srcPid = (request.sourceProjectId ?? '').trim();
  const dstPid = (request.destinationProjectId ?? '').trim();

  if (!srcPid || !dstPid || srcPid === dstPid) {
    return {
      ok: false,
      errorCode: 'SAME_PROJECT',
      error: 'Source and destination must be two different open projects.',
    };
  }

  const cleanSourcePath = normalizeWorkspaceRelativePath(request.sourcePath);
  const cleanDestPath = normalizeWorkspaceRelativePath(request.destinationPath);
  if (!cleanSourcePath || !cleanDestPath) {
    return {
      ok: false,
      errorCode: 'INVALID_PATH',
      error: 'Source or destination path is invalid or attempts path traversal.',
    };
  }

  if (isSensitiveSearchPath(cleanSourcePath) || isSensitiveSearchPath(cleanDestPath)) {
    return {
      ok: false,
      errorCode: 'SENSITIVE_FILE',
      error: 'Sensitive credential, key, or environment files cannot be copied across projects.',
    };
  }

  // Resolve authoritative source file content based on explicit user choice.
  let sourceFile: ProjectFile | undefined;
  if (request.sourceVersion === 'working' && request.workingSourceFile) {
    sourceFile = request.workingSourceFile;
  } else {
    const sourceDbFiles = await readProjectFiles(srcPid);
    sourceFile = sourceDbFiles.find((f) => normalizeWorkspaceRelativePath(f.path) === cleanSourcePath);
  }

  if (!sourceFile) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_FOUND',
      error: `Source file "${cleanSourcePath}" could not be found.`,
    };
  }

  if (
    request.expectedSourceContent !== undefined &&
    sourceFile.content !== request.expectedSourceContent
  ) {
    return {
      ok: false,
      errorCode: 'STALE_PREVIEW',
      error: 'Source file changed after the copy preview was opened. Please review and try again.',
    };
  }

  // Inspect destination project files from IndexedDB.
  const destFiles = await readProjectFiles(dstPid);
  const existingDest = destFiles.find((f) => normalizeWorkspaceRelativePath(f.path) === cleanDestPath);
  const destExists = Boolean(existingDest);

  if (
    request.expectedDestinationExisted !== undefined &&
    destExists !== request.expectedDestinationExisted
  ) {
    return {
      ok: false,
      errorCode: 'STALE_PREVIEW',
      error: 'Destination conflict state changed after preview. Please review and try again.',
    };
  }

  if (
    destExists &&
    request.expectedDestinationContent !== undefined &&
    existingDest!.content !== request.expectedDestinationContent
  ) {
    return {
      ok: false,
      errorCode: 'STALE_PREVIEW',
      error: 'Destination file changed after preview. Please review and try again.',
    };
  }

  if (destExists && !request.allowOverwrite) {
    return {
      ok: false,
      errorCode: 'CONFLICT_EXISTS',
      error: `Destination file "${cleanDestPath}" already exists. Choose an alternate filename or explicitly approve overwrite.`,
    };
  }

  // Mandatory recovery checkpoint before any approved destructive overwrite.
  let checkpointId: string | undefined;
  if (destExists && request.allowOverwrite) {
    try {
      const cp = await checkpointStore.createCheckpoint({
        projectId: dstPid,
        name: `Before copy overwrite: ${cleanDestPath}`,
        description: `Automatic recovery checkpoint before overwriting "${cleanDestPath}" via cross-project copy.`,
        trigger: 'auto:pre-restore',
        files: destFiles.map((f) => ({
          path: f.path,
          content: f.content,
          language: f.language,
          encoding: f.encoding,
        })),
        protected: false,
      });
      checkpointId = cp.checkpoint.id;
    } catch (err) {
      return {
        ok: false,
        errorCode: 'CHECKPOINT_FAILED',
        error:
          err instanceof Error
            ? `Recovery checkpoint failed before overwrite: ${err.message}`
            : 'Recovery checkpoint failed before overwrite.',
      };
    }
  }

  const copiedFile: ProjectFile = {
    path: cleanDestPath,
    content: sourceFile.content,
    language: sourceFile.language || languageForPath(cleanDestPath),
    ...(sourceFile.encoding ? { encoding: sourceFile.encoding } : {}),
  };

  const nextDestFiles = destExists
    ? destFiles.map((f) =>
        normalizeWorkspaceRelativePath(f.path) === cleanDestPath ? copiedFile : f,
      )
    : [...destFiles, copiedFile];

  const saveRes = await saveProjectFiles(dstPid, nextDestFiles, snapshotOf(destFiles));
  if (!saveRes.persisted) {
    if (saveRes.conflicts && saveRes.conflicts.length > 0) {
      return {
        ok: false,
        errorCode: 'PERSISTENCE_FAILED',
        error: `Copy blocked: ${saveRes.conflicts.join(', ')} changed concurrently in destination project.`,
      };
    }
    return {
      ok: false,
      errorCode: 'PERSISTENCE_FAILED',
      error: saveRes.projectMissing
        ? 'Copy blocked: destination project no longer exists.'
        : 'Failed to persist copied file to the destination project.',
    };
  }

  // Exact post-write verification.
  const verifiedFiles = await readProjectFiles(dstPid);
  const verifiedMatch = verifiedFiles.find(
    (f) => normalizeWorkspaceRelativePath(f.path) === cleanDestPath,
  );
  if (
    !verifiedMatch ||
    verifiedMatch.content !== copiedFile.content ||
    verifiedMatch.encoding !== copiedFile.encoding
  ) {
    return {
      ok: false,
      errorCode: 'VERIFY_FAILED',
      error: 'Copied file could not be verified accurately in destination storage.',
    };
  }

  return {
    ok: true,
    destinationProjectId: dstPid,
    destinationPath: cleanDestPath,
    copiedFile,
    checkpointId,
    overwrote: destExists,
  };
}

/**
 * GB Coder — Safe Project Backup Restore & Verification Service
 *
 * Implements safe, non-destructive restoration of projects from GB Coder
 * backup archives with SHA-256 cryptographic integrity verification,
 * ZIP-slip and ZIP-bomb defenses, conflict resolution, and staged verification.
 */

import { loadJSZip } from '../../utils/chunkRecovery';
import { getProject, listProjects, readProjectFiles, restoreProject, sanitizeFolderPaths, type EditorStyle, type ProjectRecord } from '../projects/projectDatabase';
import { listCollections, restoreCollectionsBatch } from '../collections/collectionDatabase';
import {
  sanitizeCollectionColor,
  sanitizeCollectionDescription,
  sanitizeCollectionIcon,
  type CollectionMembershipRecord,
  type CollectionRecord,
} from '../collections/collectionTypes';
import { saveWorkspace, type StoredWorkspace } from '../vscodeWorkspaceStore';
import {
  ALLOWLISTED_PREFERENCE_KEYS,
  BACKUP_FORMAT_NAME,
  BACKUP_FORMAT_VERSION,
  BACKUP_MAX_ENTRY_SIZE_BYTES,
  BACKUP_MAX_FILES_COUNT,
  BACKUP_MAX_UNCOMPRESSED_BYTES,
  type BackupChecksums,
  type BackupCollectionsPayload,
  type BackupData,
  type BackupManifest,
  type BackupProjectPayload,
  type RestoreAnalysis,
  type RestoreExecutionResult,
  type RestorePlan,
  type RestorePlanProject,
} from './backupTypes';
import {
  BackupDecryptionError,
  BackupPassphraseRequiredError,
  computeSha256,
  decryptBytesWithPassphrase,
  isEncryptedBackupEnvelope,
  safeJsonParse,
  validateAndNormalizeArchivePath,
} from './backupCrypto';
import { languageForPath, type ProjectFile, type ProjectType } from '../../types/files';
import { sanitizeExternalLibrariesWithReport } from '../externalLibraryValidation';
import {
  CHECKPOINT_BACKUP_PATH,
  CHECKPOINT_BUNDLE_FORMAT,
  CHECKPOINT_BUNDLE_VERSION,
  type CheckpointBundle,
} from '../checkpoints/checkpointTypes';

/** Custom event dispatched when projects have been restored to trigger UI refreshes. */
export const PROJECTS_RESTORED_EVENT = 'gb-coder:projects-updated';

/**
 * Generates a unique project identifier.
 */
function createNewId(): string {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
  } catch {
    // fallback
  }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Analyzes and validates an uploaded backup archive file or buffer.
 * Performs deep security checks, manifest schema validation, cryptographic checksum
 * verification, and creates a non-destructive restoration plan with conflict detection.
 */
export interface AnalyzeBackupOptions {
  /** Passphrase required only when opening an encrypted backup envelope. */
  passphrase?: string;
}

/**
 * Analyzes and validates an uploaded backup archive file or buffer.
 * Supports both legacy/standard unencrypted `.zip` archives and passphrase-protected
 * `.enc.json` envelopes. Throws `BackupPassphraseRequiredError` or
 * `BackupDecryptionError` before touching any local project data.
 */
export async function analyzeBackupArchive(
  fileOrBuffer: Blob | File | ArrayBuffer | Uint8Array,
  options: AnalyzeBackupOptions = {},
): Promise<RestoreAnalysis> {
  const warnings: string[] = [];

  // Detect optional encrypted backup envelope before attempting ZIP parsing.
  const rawBytes =
    fileOrBuffer instanceof Uint8Array
      ? fileOrBuffer
      : fileOrBuffer instanceof ArrayBuffer
        ? new Uint8Array(fileOrBuffer)
        : new Uint8Array(await fileOrBuffer.arrayBuffer());

  let zipSourceBytes: Uint8Array = rawBytes;
  let wasEncrypted = false;

  // Encrypted envelopes are JSON objects beginning with '{' (0x7b) after optional whitespace.
  let firstNonWs = 0;
  while (
    firstNonWs < rawBytes.byteLength &&
    (rawBytes[firstNonWs] === 0x20 ||
      rawBytes[firstNonWs] === 0x09 ||
      rawBytes[firstNonWs] === 0x0a ||
      rawBytes[firstNonWs] === 0x0d)
  ) {
    firstNonWs++;
  }
  if (firstNonWs < rawBytes.byteLength && rawBytes[firstNonWs] === 0x7b) {
    let parsedEnvelope: unknown;
    try {
      parsedEnvelope = safeJsonParse<unknown>(new TextDecoder('utf-8', { fatal: true }).decode(rawBytes));
    } catch {
      throw new BackupDecryptionError('Invalid or corrupted encrypted backup file.');
    }
    if (!isEncryptedBackupEnvelope(parsedEnvelope)) {
      throw new Error('Unrecognized backup JSON format. Expected a GB Coder .zip or encrypted .enc.json archive.');
    }
    if (!options.passphrase) {
      throw new BackupPassphraseRequiredError();
    }
    zipSourceBytes = await decryptBytesWithPassphrase(parsedEnvelope, options.passphrase);
    wasEncrypted = true;
  }

  // Dynamically load JSZip
  const { default: JSZip } = await loadJSZip();
  const zip = new JSZip();

  let loadedZip: InstanceType<typeof JSZip>;
  try {
    loadedZip = await zip.loadAsync(zipSourceBytes);
  } catch (err) {
    throw new Error(`Corrupted or unreadable ZIP archive: ${(err as Error).message}`);
  }

  // 1. Security Check: File count and path traversal (ZIP Slip)
  const entries = Object.keys(loadedZip.files);
  if (entries.length === 0) {
    throw new Error('Archive is empty: no files found.');
  }

  if (entries.length > BACKUP_MAX_FILES_COUNT) {
    throw new Error(`Archive exceeds maximum allowed entries limit (${entries.length} > ${BACKUP_MAX_FILES_COUNT}).`);
  }

  let totalUncompressedEstimate = 0;
  for (const entryName of entries) {
    const zipEntry = loadedZip.files[entryName];
    const unsafeOriginal = (zipEntry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName;
    if (typeof unsafeOriginal === 'string' && unsafeOriginal.length > 0) {
      validateAndNormalizeArchivePath(unsafeOriginal);
    }
    if (zipEntry.dir) {
      // Reject root '/' and any absolute or traversal directory entry (JSZip rewrites leading '../' to '/').
      if (entryName.startsWith('/') || entryName.startsWith('\\')) {
        validateAndNormalizeArchivePath(entryName);
      }
      const trimmedDir = entryName.replace(/\/+$/, '');
      if (trimmedDir) validateAndNormalizeArchivePath(trimmedDir);
      continue;
    }

    // Validate path against ZIP-slip and dangerous characters
    validateAndNormalizeArchivePath(entryName);

    // Approximate size check
    const entryData = (zipEntry as unknown as { _data?: { uncompressedSize?: number } })._data;
    if (entryData?.uncompressedSize) {
      if (entryData.uncompressedSize > BACKUP_MAX_ENTRY_SIZE_BYTES) {
        throw new Error(`Archive entry "${entryName}" exceeds maximum file size limit.`);
      }
      totalUncompressedEstimate += entryData.uncompressedSize;
    }
  }

  if (totalUncompressedEstimate > BACKUP_MAX_UNCOMPRESSED_BYTES) {
    throw new Error('Decompressed archive size exceeds safety threshold (100 MB).');
  }

  // 2. Read and validate manifest.json
  const manifestEntry = loadedZip.file('manifest.json');
  if (!manifestEntry) {
    throw new Error('Missing "manifest.json": This file is not a valid GB Coder backup archive.');
  }

  const manifestRaw = await manifestEntry.async('string');
  let manifest: BackupManifest;
  try {
    manifest = safeJsonParse<BackupManifest>(manifestRaw);
  } catch (err) {
    throw new Error(`Invalid manifest.json: ${(err as Error).message}`);
  }

  if (manifest.format !== BACKUP_FORMAT_NAME) {
    throw new Error(`Unsupported archive format "${manifest.format}". Expected "${BACKUP_FORMAT_NAME}".`);
  }

  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported backup format version ${manifest.formatVersion}. Expected version ${BACKUP_FORMAT_VERSION}.`);
  }

  if (!Array.isArray(manifest.projects)) {
    throw new Error('Malformed manifest: projects list is missing or invalid.');
  }

  // 3. Read and verify integrity/checksums.json
  const checksumsEntry = loadedZip.file('integrity/checksums.json');
  let checksums: BackupChecksums = {};
  if (checksumsEntry) {
    try {
      const checksumsRaw = await checksumsEntry.async('string');
      checksums = safeJsonParse<BackupChecksums>(checksumsRaw);
    } catch {
      warnings.push('Integrity checksums file could not be parsed; continuing with entry validation.');
    }
  } else {
    warnings.push('Archive does not contain integrity/checksums.json; cryptographic verification skipped.');
  }

  // Cryptographic checksum verification for recorded entries
  for (const [relPath, expectedHash] of Object.entries(checksums)) {
    const fileInZip = loadedZip.file(relPath);
    if (!fileInZip) {
      throw new Error(`Archive verification failed: missing file listed in checksums: "${relPath}"`);
    }
    const content = await fileInZip.async('string');
    const computedHash = await computeSha256(content);
    if (computedHash.toLowerCase() !== expectedHash.toLowerCase()) {
      throw new Error(`Cryptographic integrity failure: file "${relPath}" checksum mismatch.`);
    }
  }

  // 4. Extract Project Payloads
  const projectPayloads: BackupProjectPayload[] = [];
  for (const projMeta of manifest.projects) {
    const projDir = `projects/${projMeta.id}`;
    const filesDir = `${projDir}/files/`;
    const files: ProjectFile[] = [];
    const zipDirCandidates: string[] = [];

    for (const [entryPath, entry] of Object.entries(loadedZip.files)) {
      if (!entryPath.startsWith(filesDir)) continue;
      const relPath = entryPath.slice(filesDir.length);
      if (entry.dir) {
        const trimmedRel = relPath.replace(/\/+$/, '');
        if (trimmedRel) {
          zipDirCandidates.push(validateAndNormalizeArchivePath(trimmedRel));
        }
        continue;
      }

      const cleanFilePath = validateAndNormalizeArchivePath(relPath);
      const content = await entry.async('string');
      const isBase64 = projMeta.fileEncodings?.[cleanFilePath] === 'base64';

      files.push({
        path: cleanFilePath,
        content,
        language: languageForPath(cleanFilePath),
        ...(isBase64 ? { encoding: 'base64' as const } : {}),
      });
    }

    // Compute directories occupied by actual files or deeper subdirectories so JSZip's
    // implicit parent entries are not promoted into explicit empty folders.
    const metaFolders = Array.isArray(projMeta.folders) ? projMeta.folders : [];
    const occupiedPrefixes = new Set<string>();
    for (const f of files) {
      const parts = f.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        occupiedPrefixes.add(parts.slice(0, i).join('/').toLowerCase());
      }
    }
    for (const d of zipDirCandidates) {
      const parts = d.split('/');
      for (let i = 1; i < parts.length; i++) {
        occupiedPrefixes.add(parts.slice(0, i).join('/').toLowerCase());
      }
    }
    const leafEmptyZipDirs = zipDirCandidates.filter((d) => !occupiedPrefixes.has(d.toLowerCase()));
    const combinedFolders = sanitizeFolderPaths([...metaFolders, ...leafEmptyZipDirs]);

    projectPayloads.push({
      metadata: {
        ...projMeta,
        ...(combinedFolders.length > 0 ? { folders: combinedFolders } : {}),
      },
      files,
    });
    if (combinedFolders.length === 0) {
      delete projectPayloads[projectPayloads.length - 1].metadata.folders;
    }
  }

  // 5. Extract optional workspace
  let workspace: StoredWorkspace | null = null;
  const wsEntry = loadedZip.file('workspace/state.json');
  if (wsEntry) {
    try {
      const wsRaw = await wsEntry.async('string');
      workspace = safeJsonParse<StoredWorkspace>(wsRaw);
    } catch {
      warnings.push('Optional workspace state was present but invalid; skipped.');
    }
  }

  // 6. Extract optional preferences
  let preferences: Record<string, string> | undefined;
  const prefEntry = loadedZip.file('preferences/settings.json');
  if (prefEntry) {
    try {
      const prefRaw = await prefEntry.async('string');
      const parsedPrefs = safeJsonParse<Record<string, unknown>>(prefRaw);
      preferences = {};
      for (const key of ALLOWLISTED_PREFERENCE_KEYS) {
        if (typeof parsedPrefs[key] === 'string') {
          preferences[key] = parsedPrefs[key] as string;
        }
      }
    } catch {
      warnings.push('Optional preferences file was invalid; skipped.');
    }
  }

  // 6b. Extract optional collections index
  let collectionsPayload: BackupCollectionsPayload | null = null;
  const collectionsEntry = loadedZip.file('collections/index.json');
  if (collectionsEntry) {
    try {
      const colRaw = await collectionsEntry.async('string');
      const parsedCols = safeJsonParse<Partial<BackupCollectionsPayload>>(colRaw);
      if (Array.isArray(parsedCols.collections) && Array.isArray(parsedCols.items)) {
        collectionsPayload = {
          version: 1,
          collections: parsedCols.collections,
          items: parsedCols.items,
        };
      } else {
        warnings.push('Optional collections index had invalid shape; skipped.');
      }
    } catch {
      warnings.push('Optional collections index was invalid; skipped.');
    }
  }

  // 6c. Extract optional project checkpoint bundle (legacy backups without it remain valid)
  let checkpointsBundle: CheckpointBundle | null = null;
  const checkpointsEntry = loadedZip.file(CHECKPOINT_BACKUP_PATH);
  if (checkpointsEntry) {
    const cpRaw = await checkpointsEntry.async('string');
    const parsedCp = safeJsonParse<Partial<CheckpointBundle>>(cpRaw);
    if (
      parsedCp.format !== CHECKPOINT_BUNDLE_FORMAT ||
      parsedCp.version !== CHECKPOINT_BUNDLE_VERSION ||
      !Array.isArray(parsedCp.checkpoints) ||
      !Array.isArray(parsedCp.blobs)
    ) {
      throw new Error('Malformed checkpoint history bundle in backup archive.');
    }
    // Verify every blob hash and reference before returning a valid restore plan.
    const blobHashes = new Set<string>();
    for (const rawBlob of parsedCp.blobs) {
      if (!rawBlob || typeof rawBlob.hash !== 'string' || typeof rawBlob.content !== 'string') {
        throw new Error('Invalid content blob in checkpoint backup bundle.');
      }
      const encoding = rawBlob.encoding === 'base64' ? 'base64' : 'utf-8';
      const actualHash = await computeSha256(`${encoding}:${rawBlob.content}`);
      if (actualHash !== rawBlob.hash) {
        throw new Error(`Checkpoint backup integrity failure for blob ${rawBlob.hash.slice(0, 12)}.`);
      }
      blobHashes.add(rawBlob.hash);
    }
    for (const cp of parsedCp.checkpoints) {
      if (!cp || typeof cp.id !== 'string' || typeof cp.projectId !== 'string' || !Array.isArray(cp.files)) {
        throw new Error('Malformed checkpoint record in backup archive.');
      }
      for (const f of cp.files) {
        validateAndNormalizeArchivePath(f.path);
        if (!blobHashes.has(f.hash)) {
          throw new Error(`Checkpoint "${cp.name}" references missing blob for "${f.path}".`);
        }
      }
    }
    checkpointsBundle = parsedCp as CheckpointBundle;
  }

  const rawArchiveData: BackupData = {
    manifest,
    projects: projectPayloads,
    collections: collectionsPayload,
    checkpointsBundle,
    workspace,
    preferences,
    checksums,
  };

  // 7. Check for conflicts against existing projects in IndexedDB
  const existingProjects = await listProjects();
  const existingIdSet = new Set(existingProjects.map((p) => p.id));
  const existingNameSet = new Set(existingProjects.map((p) => p.name.trim().toLowerCase()));

  const planProjects: RestorePlanProject[] = [];
  let conflictsCount = 0;
  let totalFilesToRestore = 0;

  for (const payload of projectPayloads) {
    const originalId = payload.metadata.id;
    const isConflict = existingIdSet.has(originalId);

    let targetId = originalId;
    let targetName = payload.metadata.name;
    let action: RestorePlanProject['action'] = 'create_new';

    if (isConflict) {
      conflictsCount++;
      // Non-destructive conflict resolution: allocate fresh UUID and append (Restored)
      targetId = createNewId();
      let candidateName = `${payload.metadata.name} (Restored)`;
      let counter = 2;
      while (existingNameSet.has(candidateName.toLowerCase())) {
        candidateName = `${payload.metadata.name} (Restored ${counter})`;
        counter++;
      }
      targetName = candidateName;
      action = 'create_copy';
    }

    totalFilesToRestore += payload.files.length;

    const editorStyle: EditorStyle =
      payload.metadata.editorStyle === 'vscode' ? 'vscode' : 'plain';
    const projectType: ProjectType =
      payload.metadata.projectType === 'react' || payload.metadata.projectType === 'vue'
        ? payload.metadata.projectType
        : 'plain';

    planProjects.push({
      originalId,
      targetId,
      name: payload.metadata.name,
      targetName,
      fileCount: payload.files.length,
      projectType,
      editorStyle,
      action,
      conflict: isConflict,
      files: payload.files,
      metadata: payload.metadata,
    });
  }

  const plan: RestorePlan = {
    manifest,
    projects: planProjects,
    hasWorkspace: Boolean(workspace && workspace.files && workspace.files.length > 0),
    restoreWorkspace: false, // Default: keep existing workspace untouched
    hasPreferences: Boolean(preferences && Object.keys(preferences).length > 0),
    restorePreferences: false, // Default: keep existing preferences untouched
    hasCollections: Boolean(collectionsPayload && collectionsPayload.collections.length > 0),
    exportedCollectionCount: collectionsPayload?.collections.length ?? 0,
    hasCheckpoints: Boolean(checkpointsBundle && checkpointsBundle.checkpoints.length > 0),
    exportedCheckpointCount: checkpointsBundle?.checkpoints.length ?? 0,
    totalFilesToRestore,
    conflictsCount,
  };

  return {
    valid: true,
    warnings,
    plan,
    rawArchiveData,
    encrypted: wasEncrypted,
  };
}

export interface RestoreOptions {
  restoreWorkspace?: boolean;
  restorePreferences?: boolean;
  restoreCollections?: boolean;
  restoreCheckpoints?: boolean;
}

/**
 * Executes a planned restore operation using transactional writes and post-restore verification.
 */
export async function executeRestorePlan(
  analysis: RestoreAnalysis,
  options: RestoreOptions = {},
): Promise<RestoreExecutionResult> {
  const { plan, rawArchiveData } = analysis;
  const errors: string[] = [];
  const restoredProjects: Array<{ id: string; name: string }> = [];
  const projectIdRemap = new Map<string, string>();
  const skippedProjectIds = new Set<string>();
  let totalFilesRestored = 0;

  // 1. Restore projects to IndexedDB in isolated transactions
  for (const planProj of plan.projects) {
    if (planProj.action === 'skip') {
      skippedProjectIds.add(planProj.originalId);
      continue;
    }

    const now = Date.now();
    const sanitizedLibs =
      planProj.metadata.externalLibraries !== undefined
        ? sanitizeExternalLibrariesWithReport(planProj.metadata.externalLibraries)
        : null;
    if (sanitizedLibs && sanitizedLibs.droppedCount > 0) {
      console.warn(
        `[backupRestoreService] Ignored ${sanitizedLibs.droppedCount} invalid external library record(s) in "${planProj.targetName}".`,
      );
    }
    const expectedFolders = sanitizeFolderPaths(planProj.metadata.folders);
    const recordToInsert: ProjectRecord = {
      ...planProj.metadata,
      id: planProj.targetId,
      name: planProj.targetName,
      createdAt: planProj.metadata.createdAt || now,
      lastOpenedAt: now,
      editorStyle: planProj.editorStyle,
      projectType: planProj.projectType,
      entry: planProj.metadata.entry,
      fileCount: planProj.files.length,
      ...(expectedFolders.length > 0 ? { folders: expectedFolders } : {}),
      ...(sanitizedLibs ? { externalLibraries: sanitizedLibs.libraries } : {}),
    };
    if (expectedFolders.length === 0) {
      delete recordToInsert.folders;
    }

    const saved = await restoreProject(recordToInsert, planProj.files);
    if (!saved) {
      errors.push(`Failed to save project "${planProj.targetName}" to local database.`);
      continue;
    }

    // Staged post-restore verification: read back from IndexedDB
    const verifiedRecord = await getProject(planProj.targetId);
    const verifiedFiles = await readProjectFiles(planProj.targetId);
    const verifiedFolders = sanitizeFolderPaths(verifiedRecord?.folders);

    if (
      !verifiedRecord ||
      verifiedFiles.length !== planProj.files.length ||
      verifiedFolders.length !== expectedFolders.length ||
      expectedFolders.some((dir, idx) => verifiedFolders[idx] !== dir)
    ) {
      errors.push(`Verification mismatch for restored project "${planProj.targetName}".`);
      continue;
    }

    restoredProjects.push({ id: verifiedRecord.id, name: verifiedRecord.name });
    projectIdRemap.set(planProj.originalId, verifiedRecord.id);
    totalFilesRestored += verifiedFiles.length;
  }

  // 1b. Restore local collections (if included in archive) with remapped project IDs
  let restoredCollectionCount = 0;
  if (
    options.restoreCollections !== false &&
    rawArchiveData.collections &&
    rawArchiveData.collections.collections.length > 0
  ) {
    try {
      const existingCollections = await listCollections();
      const existingColIds = new Set(existingCollections.map((c) => c.id));
      const existingColNames = new Set(
        existingCollections.map((c) => c.name.trim().toLowerCase()),
      );

      const colIdRemap = new Map<string, string>();
      const colsToRestore: CollectionRecord[] = [];
      const now = Date.now();

      for (const rawCol of rawArchiveData.collections.collections) {
        if (!rawCol || typeof rawCol.id !== 'string' || typeof rawCol.name !== 'string') continue;
        const isConflict = existingColIds.has(rawCol.id);
        let targetColId = rawCol.id;
        let targetName = rawCol.name.trim() || 'Restored Collection';

        if (isConflict) {
          targetColId = createNewId();
          let candidateName = `${targetName} (Restored)`;
          let counter = 2;
          while (existingColNames.has(candidateName.toLowerCase())) {
            candidateName = `${targetName} (Restored ${counter})`;
            counter += 1;
          }
          targetName = candidateName;
        }

        existingColIds.add(targetColId);
        existingColNames.add(targetName.toLowerCase());
        colIdRemap.set(rawCol.id, targetColId);

        colsToRestore.push({
          id: targetColId,
          name: targetName,
          description: sanitizeCollectionDescription(rawCol.description ?? ''),
          icon: sanitizeCollectionIcon(rawCol.icon),
          color: sanitizeCollectionColor(rawCol.color),
          visibility: 'private',
          publicSlug: null,
          cloudId: null,
          lastSyncedAt: null,
          createdAt: typeof rawCol.createdAt === 'number' ? rawCol.createdAt : now,
          updatedAt: now,
        });
      }

      const itemsToRestore: CollectionMembershipRecord[] = [];
      for (const rawItem of rawArchiveData.collections.items) {
        if (!rawItem || typeof rawItem.collectionId !== 'string' || typeof rawItem.projectId !== 'string') {
          continue;
        }
        const mappedCollectionId = colIdRemap.get(rawItem.collectionId);
        if (!mappedCollectionId || skippedProjectIds.has(rawItem.projectId)) continue;
        const mappedProjectId = projectIdRemap.get(rawItem.projectId) ?? rawItem.projectId;
        itemsToRestore.push({
          collectionId: mappedCollectionId,
          projectId: mappedProjectId,
          addedAt: typeof rawItem.addedAt === 'number' ? rawItem.addedAt : now,
          position: typeof rawItem.position === 'number' ? rawItem.position : 0,
          publishable: false,
        });
      }

      if (colsToRestore.length > 0) {
        const ok = await restoreCollectionsBatch(colsToRestore, itemsToRestore);
        if (ok) {
          restoredCollectionCount = colsToRestore.length;
        } else {
          errors.push('Failed to restore collections to local database.');
        }
      }
    } catch (err) {
      errors.push(`Failed to restore collections: ${(err as Error).message}`);
    }
  }

  // 1c. Optional: Restore project checkpoint history with remapped project IDs (never overwrites other projects)
  let restoredCheckpointCount = 0;
  if (
    options.restoreCheckpoints !== false &&
    rawArchiveData.checkpointsBundle &&
    rawArchiveData.checkpointsBundle.checkpoints.length > 0
  ) {
    try {
      // Skip checkpoints belonging to skipped projects.
      const filteredCheckpoints = rawArchiveData.checkpointsBundle.checkpoints.filter(
        (cp) => !skippedProjectIds.has(cp.projectId),
      );
      if (filteredCheckpoints.length > 0) {
        const neededHashes = new Set<string>();
        for (const cp of filteredCheckpoints) {
          for (const f of cp.files) neededHashes.add(f.hash);
        }
        const filteredBundle: CheckpointBundle = {
          ...rawArchiveData.checkpointsBundle,
          checkpoints: filteredCheckpoints,
          blobs: rawArchiveData.checkpointsBundle.blobs.filter((b) => neededHashes.has(b.hash)),
        };
        const { checkpointStore } = await import('../checkpoints/checkpointStore');
        const cpRes = await checkpointStore.validateAndImportCheckpointsBundle(
          filteredBundle,
          projectIdRemap,
        );
        restoredCheckpointCount = cpRes.importedCount;
      }
    } catch (err) {
      errors.push(`Failed to restore checkpoints: ${(err as Error).message}`);
    }
  }

  // 2. Optional: Restore VS Code workspace
  let restoredWorkspace = false;
  if (options.restoreWorkspace && plan.hasWorkspace && rawArchiveData.workspace) {
    try {
      const ws = rawArchiveData.workspace;
      const wsProject = {
        projectType: ws.projectType,
        files: ws.files,
        entry: ws.entry,
      };
      await saveWorkspace(wsProject, ws.returnTo);
      restoredWorkspace = true;
    } catch (err) {
      errors.push(`Failed to restore workspace: ${(err as Error).message}`);
    }
  }

  // 3. Optional: Restore allowlisted preferences
  let restoredPreferences = false;
  if (options.restorePreferences && plan.hasPreferences && rawArchiveData.preferences && typeof window !== 'undefined') {
    try {
      for (const [key, val] of Object.entries(rawArchiveData.preferences)) {
        if (ALLOWLISTED_PREFERENCE_KEYS.includes(key as typeof ALLOWLISTED_PREFERENCE_KEYS[number])) {
          window.localStorage.setItem(key, val);
        }
      }
      restoredPreferences = true;
    } catch (err) {
      errors.push(`Failed to restore preferences: ${(err as Error).message}`);
    }
  }

  // 4. Dispatch event to notify dashboard of project updates
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(PROJECTS_RESTORED_EVENT, { detail: { count: restoredProjects.length } }));
    } catch {
      // Ignored in non-window environments
    }
  }

  return {
    success: errors.length === 0,
    restoredProjectCount: restoredProjects.length,
    restoredCollectionCount,
    restoredCheckpointCount,
    restoredFileCount: totalFilesRestored,
    restoredProjects,
    restoredWorkspace,
    restoredPreferences,
    errors: errors.length > 0 ? errors : undefined,
  };
}

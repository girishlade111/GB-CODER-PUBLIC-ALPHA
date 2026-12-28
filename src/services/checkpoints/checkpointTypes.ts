import type { ProjectFile } from '../../types/files';

export const CHECKPOINT_DB_NAME = 'gb-coder-checkpoints' as const;
export const CHECKPOINT_DB_VERSION = 1 as const;
export const CHECKPOINT_BLOBS_STORE = 'blobs' as const;
export const CHECKPOINT_RECORDS_STORE = 'checkpoints' as const;
export const CHECKPOINT_JOURNAL_STORE = 'journal' as const;
export const CHECKPOINT_MIGRATIONS_STORE = 'migrations' as const;
export const CHECKPOINT_SETTINGS_KEY = 'gbcoder_checkpoint_settings' as const;
export const TIMELINE_SETTINGS_KEY = 'gbcoder_timeline_settings' as const;
export const CHECKPOINT_BACKUP_PATH = 'checkpoints/bundle.json' as const;
export const CHECKPOINT_BUNDLE_FORMAT = 'gb-coder-checkpoints-bundle' as const;
export const CHECKPOINT_BUNDLE_VERSION = 1 as const;

export const MAX_DIFF_TEXT_BYTES = 1024 * 1024; // 1 MB diff safety limit

export type CheckpointTrigger =
  | 'manual'
  | 'auto:interval'
  | 'auto:pre-restore'
  | 'auto:destructive'
  | 'auto:multi-file-edit'
  | 'auto:ai-edit'
  | 'auto:visual-edit'
  | 'legacy-snapshot';

export type CheckpointEncoding = 'utf-8' | 'base64';

export interface CheckpointBlobRecord {
  hash: string;
  content: string;
  encoding: CheckpointEncoding;
  sizeBytes: number;
  createdAt: number;
}

export interface CheckpointFileEntry {
  path: string;
  hash: string;
  sizeBytes: number;
  encoding: CheckpointEncoding;
  language?: string;
  isBinary: boolean;
}

export interface CheckpointRecord {
  schemaVersion: 1;
  id: string;
  projectId: string;
  name: string;
  description?: string;
  trigger: CheckpointTrigger;
  createdAt: number;
  updatedAt: number;
  protected: boolean;
  files: CheckpointFileEntry[];
  excludedPaths: string[];
  totalLogicalBytes: number;
  contentSignature: string;
  legacySourceId?: string;
}

export interface CheckpointSettings {
  autoEnabled: boolean;
  autoIntervalMinutes: number;
  maxCheckpointsPerProject: number;
  maxStorageBytes: number;
  excludeSensitiveByDefault: boolean;
}

export const DEFAULT_CHECKPOINT_SETTINGS: Readonly<CheckpointSettings> = {
  autoEnabled: false, // Opt-in per Phase 03 specification
  autoIntervalMinutes: 10,
  maxCheckpointsPerProject: 30,
  maxStorageBytes: 50 * 1024 * 1024, // 50 MB unique blob budget
  excludeSensitiveByDefault: true,
};

export interface CheckpointStorageStats {
  checkpointCount: number;
  logicalBytes: number;
  uniqueBlobBytes: number;
  uniqueBlobCount: number;
  dedupSavedBytes: number;
}

export interface RestoreJournalRecord {
  id: string; // Equals projectId (at most one active journal per project)
  projectId: string;
  targetCheckpointId: string;
  preRestoreCheckpointId: string;
  status: 'pending' | 'applying' | 'completed' | 'failed';
  startedAt: number;
  updatedAt: number;
  appliedPaths: string[];
  lastError?: string;
}

export type CheckpointDiffKind = 'added' | 'modified' | 'deleted' | 'unchanged' | 'preserved-excluded';

export interface CheckpointDiffEntry {
  path: string;
  kind: CheckpointDiffKind;
  isBinary: boolean;
  tooLargeForDiff?: boolean;
  currentContent: string;
  checkpointContent: string;
  currentEncoding: CheckpointEncoding;
  checkpointEncoding: CheckpointEncoding;
  currentBytes: number;
  checkpointBytes: number;
  language?: string;
}

export interface CheckpointDiffResult {
  checkpointId: string;
  projectId: string;
  checkpointName: string;
  entries: CheckpointDiffEntry[];
  addedCount: number; // In current, absent in checkpoint (removed on restore)
  modifiedCount: number;
  deletedCount: number; // In checkpoint, absent in current (restored on restore)
  unchangedCount: number;
  preservedExcludedCount: number;
}

export interface CheckpointBundle {
  format: typeof CHECKPOINT_BUNDLE_FORMAT;
  version: typeof CHECKPOINT_BUNDLE_VERSION;
  exportedAt: string;
  checkpoints: CheckpointRecord[];
  blobs: CheckpointBlobRecord[];
}

export interface LegacyMigrationResult {
  migratedCount: number;
  skippedDuplicateCount: number;
  unassignedCount: number;
  invalidCount: number;
  errors: string[];
}

/** Future #148 reusable per-file Timeline interfaces (no UI built in Phase 03). */
export interface FileRevisionSummary {
  checkpointId: string;
  checkpointName: string;
  description?: string;
  trigger: CheckpointTrigger;
  createdAt: number;
  protected: boolean;
  path: string;
  hash: string;
  sizeBytes: number;
  encoding: CheckpointEncoding;
  isBinary: boolean;
}

export interface FileRevisionContent extends FileRevisionSummary {
  content: string;
}

export interface TimelineSettings {
  sortOrder: 'newest' | 'oldest';
  compareMode: 'side-by-side' | 'inline';
  autoRefresh: boolean;
  showIdenticalRevisions: boolean;
}

export const DEFAULT_TIMELINE_SETTINGS: Readonly<TimelineSettings> = {
  sortOrder: 'newest',
  compareMode: 'side-by-side',
  autoRefresh: true,
  showIdenticalRevisions: true,
};

export type SingleFileRestoreResult =
  | {
      ok: true;
      restoredFile: ProjectFile;
      recreated: boolean;
      preRestoreCheckpointId?: string;
    }
  | {
      ok: false;
      conflict: true;
      reason: string;
    };

export interface CheckpointCompareResult {
  projectId: string;
  fromCheckpointId: string;
  fromCheckpointName: string;
  toCheckpointId: string;
  toCheckpointName: string;
  entries: CheckpointDiffEntry[];
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  unchangedCount: number;
}

export interface CheckpointProjectFileInput {
  path: string;
  content: string;
  encoding?: CheckpointEncoding;
  language?: string;
}

export function normalizeProjectFileForCheckpoint(file: ProjectFile): CheckpointProjectFileInput {
  return {
    path: file.path,
    content: typeof file.content === 'string' ? file.content : '',
    encoding: file.encoding === 'base64' ? 'base64' : 'utf-8',
    language: file.language,
  };
}

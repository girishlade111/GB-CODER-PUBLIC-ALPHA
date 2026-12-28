import { languageForPath, type ProjectFile } from '../../types/files';
import { computeSha256, safeJsonParse } from '../backup/backupCrypto';
import { isGuestProjectId } from '../guest/guestIdentity';
import {
  CHECKPOINT_BLOBS_STORE,
  CHECKPOINT_BUNDLE_FORMAT,
  CHECKPOINT_BUNDLE_VERSION,
  CHECKPOINT_DB_NAME,
  CHECKPOINT_DB_VERSION,
  CHECKPOINT_JOURNAL_STORE,
  CHECKPOINT_MIGRATIONS_STORE,
  CHECKPOINT_RECORDS_STORE,
  CHECKPOINT_SETTINGS_KEY,
  DEFAULT_CHECKPOINT_SETTINGS,
  DEFAULT_TIMELINE_SETTINGS,
  MAX_DIFF_TEXT_BYTES,
  TIMELINE_SETTINGS_KEY,
  type CheckpointBlobRecord,
  type CheckpointBundle,
  type CheckpointCompareResult,
  type CheckpointDiffEntry,
  type CheckpointDiffResult,
  type CheckpointEncoding,
  type CheckpointFileEntry,
  type CheckpointProjectFileInput,
  type CheckpointRecord,
  type CheckpointSettings,
  type CheckpointStorageStats,
  type CheckpointTrigger,
  type FileRevisionContent,
  type FileRevisionSummary,
  type LegacyMigrationResult,
  type RestoreJournalRecord,
  type SingleFileRestoreResult,
  type TimelineSettings,
  normalizeProjectFileForCheckpoint,
} from './checkpointTypes';
import {
  classifyCheckpointFiles,
  isCheckpointBinaryFile,
  isCheckpointExcludedByDefault,
  validateCheckpointPath,
} from './checkpointPrivacy';

export const CHECKPOINTS_UPDATED_EVENT = 'gb-coder:checkpoints-updated';
const LEGACY_SNAPSHOTS_KEY = 'gbcoder_snapshots';
const LEGACY_MIGRATION_ID = 'legacy-snapshots-v1';

interface MigrationRecord {
  id: string;
  migratedLegacyIds: string[];
  lastRunAt: number;
}

function byteLengthOf(content: string, encoding: CheckpointEncoding): number {
  if (encoding === 'base64') {
    const clean = content.replace(/\s+/g, '');
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }
  return new TextEncoder().encode(content).byteLength;
}

function makeCheckpointId(prefix = 'cp'): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch {
    // fallback below
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function notifyCheckpointsUpdated(projectId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(CHECKPOINTS_UPDATED_EVENT, { detail: { projectId } }));
  } catch {
    // ignore in non-DOM tests
  }
}

export function loadCheckpointSettings(): CheckpointSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_CHECKPOINT_SETTINGS };
    const raw = localStorage.getItem(CHECKPOINT_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_CHECKPOINT_SETTINGS };
    const parsed = safeJsonParse<Partial<CheckpointSettings>>(raw);
    return sanitizeCheckpointSettings(parsed);
  } catch {
    return { ...DEFAULT_CHECKPOINT_SETTINGS };
  }
}

export function sanitizeCheckpointSettings(raw: Partial<CheckpointSettings> | null | undefined): CheckpointSettings {
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback;
  return {
    autoEnabled: typeof raw?.autoEnabled === 'boolean' ? raw.autoEnabled : DEFAULT_CHECKPOINT_SETTINGS.autoEnabled,
    autoIntervalMinutes: num(raw?.autoIntervalMinutes, DEFAULT_CHECKPOINT_SETTINGS.autoIntervalMinutes, 1, 180),
    maxCheckpointsPerProject: num(raw?.maxCheckpointsPerProject, DEFAULT_CHECKPOINT_SETTINGS.maxCheckpointsPerProject, 5, 200),
    maxStorageBytes: num(raw?.maxStorageBytes, DEFAULT_CHECKPOINT_SETTINGS.maxStorageBytes, 1024 * 1024, 500 * 1024 * 1024),
    excludeSensitiveByDefault:
      typeof raw?.excludeSensitiveByDefault === 'boolean'
        ? raw.excludeSensitiveByDefault
        : DEFAULT_CHECKPOINT_SETTINGS.excludeSensitiveByDefault,
  };
}

export function saveCheckpointSettings(partial: Partial<CheckpointSettings>): CheckpointSettings {
  const next = sanitizeCheckpointSettings({ ...loadCheckpointSettings(), ...partial });
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(CHECKPOINT_SETTINGS_KEY, JSON.stringify(next));
  }
  return next;
}

export function resetCheckpointSettings(): CheckpointSettings {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(CHECKPOINT_SETTINGS_KEY);
  }
  return { ...DEFAULT_CHECKPOINT_SETTINGS };
}

export function sanitizeTimelineSettings(
  raw: Partial<TimelineSettings> | null | undefined,
): TimelineSettings {
  return {
    sortOrder: raw?.sortOrder === 'oldest' ? 'oldest' : 'newest',
    compareMode: raw?.compareMode === 'inline' ? 'inline' : 'side-by-side',
    autoRefresh:
      typeof raw?.autoRefresh === 'boolean'
        ? raw.autoRefresh
        : DEFAULT_TIMELINE_SETTINGS.autoRefresh,
    showIdenticalRevisions:
      typeof raw?.showIdenticalRevisions === 'boolean'
        ? raw.showIdenticalRevisions
        : DEFAULT_TIMELINE_SETTINGS.showIdenticalRevisions,
  };
}

export function loadTimelineSettings(): TimelineSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_TIMELINE_SETTINGS };
    const raw = localStorage.getItem(TIMELINE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_TIMELINE_SETTINGS };
    return sanitizeTimelineSettings(safeJsonParse<Partial<TimelineSettings>>(raw));
  } catch {
    return { ...DEFAULT_TIMELINE_SETTINGS };
  }
}

export function saveTimelineSettings(partial: Partial<TimelineSettings>): TimelineSettings {
  const next = sanitizeTimelineSettings({ ...loadTimelineSettings(), ...partial });
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(TIMELINE_SETTINGS_KEY, JSON.stringify(next));
  }
  return next;
}

export function resetTimelineSettings(): TimelineSettings {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(TIMELINE_SETTINGS_KEY);
  }
  return { ...DEFAULT_TIMELINE_SETTINGS };
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

class CheckpointStore {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly activeRestores = new Set<string>();
  private readonly activeFileRestores = new Set<string>();

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable in this environment.'));
        return;
      }
      const req = indexedDB.open(CHECKPOINT_DB_NAME, CHECKPOINT_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CHECKPOINT_BLOBS_STORE)) {
          db.createObjectStore(CHECKPOINT_BLOBS_STORE, { keyPath: 'hash' });
        }
        if (!db.objectStoreNames.contains(CHECKPOINT_RECORDS_STORE)) {
          const store = db.createObjectStore(CHECKPOINT_RECORDS_STORE, { keyPath: 'id' });
          store.createIndex('by_project', 'projectId', { unique: false });
          store.createIndex('by_project_time', ['projectId', 'createdAt'], { unique: false });
        }
        if (!db.objectStoreNames.contains(CHECKPOINT_JOURNAL_STORE)) {
          db.createObjectStore(CHECKPOINT_JOURNAL_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CHECKPOINT_MIGRATIONS_STORE)) {
          db.createObjectStore(CHECKPOINT_MIGRATIONS_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open checkpoint database.'));
      };
      req.onblocked = () => {
        this.dbPromise = null;
        reject(new Error('Checkpoint database upgrade blocked by another tab.'));
      };
    });
    return this.dbPromise;
  }

  /** Closes the cached IDB connection (useful for clean test teardown). */
  public async close(): Promise<void> {
    if (!this.dbPromise) return;
    try {
      const db = await this.dbPromise;
      db.close();
    } catch {
      // ignore
    } finally {
      this.dbPromise = null;
    }
  }

  public async createCheckpoint(options: {
    projectId: string;
    name: string;
    description?: string;
    trigger?: CheckpointTrigger;
    files: CheckpointProjectFileInput[];
    protected?: boolean;
    excludeSensitive?: boolean;
    includeExcludedPaths?: string[];
    skipIfUnchanged?: boolean;
    legacySourceId?: string;
    createdAt?: number;
  }): Promise<{ created: boolean; checkpoint: CheckpointRecord; excludedPaths: string[]; secretWarningPaths: string[] }> {
    const projectId = String(options.projectId || '').trim();
    if (!projectId) {
      throw new Error('A stable projectId is required to create a checkpoint.');
    }
    if (isGuestProjectId(projectId)) {
      throw new Error('Checkpoints are disabled inside disposable guest sessions.');
    }
    const cleanName = String(options.name || '').trim() || `Checkpoint ${new Date().toLocaleString()}`;
    const trigger: CheckpointTrigger = options.trigger ?? 'manual';

    const settings = loadCheckpointSettings();
    const { included, excluded, secretWarningPaths } = classifyCheckpointFiles(options.files, {
      excludeSensitive: options.excludeSensitive ?? settings.excludeSensitiveByDefault,
      includeExcludedPaths: options.includeExcludedPaths,
    });

    const entries: CheckpointFileEntry[] = [];
    const blobCandidates = new Map<string, CheckpointBlobRecord>();
    let totalLogicalBytes = 0;
    const now = options.createdAt ?? Date.now();

    for (const file of included) {
      const encoding: CheckpointEncoding = file.encoding === 'base64' ? 'base64' : 'utf-8';
      const hashInput = `${encoding}:${file.content}`;
      const hash = await computeSha256(hashInput);
      const sizeBytes = byteLengthOf(file.content, encoding);
      totalLogicalBytes += sizeBytes;
      entries.push({
        path: file.path,
        hash,
        sizeBytes,
        encoding,
        language: file.language,
        isBinary: file.isBinary,
      });
      if (!blobCandidates.has(hash)) {
        blobCandidates.set(hash, {
          hash,
          content: file.content,
          encoding,
          sizeBytes,
          createdAt: now,
        });
      }
    }

    entries.sort((a, b) => a.path.localeCompare(b.path));
    const signatureSource = entries.map((e) => `${e.path}|${e.encoding}|${e.hash}`).join('\n');
    const contentSignature = await computeSha256(signatureSource);

    if (options.skipIfUnchanged) {
      const existing = await this.listCheckpoints(projectId);
      if (existing.length > 0 && existing[0].contentSignature === contentSignature) {
        return {
          created: false,
          checkpoint: existing[0],
          excludedPaths: excluded,
          secretWarningPaths,
        };
      }
    }

    const db = await this.openDb();
    const record: CheckpointRecord = {
      schemaVersion: 1,
      id: makeCheckpointId('cp'),
      projectId,
      name: cleanName,
      description: options.description?.trim() || undefined,
      trigger,
      createdAt: now,
      updatedAt: now,
      protected: Boolean(options.protected),
      files: entries,
      excludedPaths: excluded,
      totalLogicalBytes,
      contentSignature,
      legacySourceId: options.legacySourceId,
    };

    const tx = db.transaction([CHECKPOINT_BLOBS_STORE, CHECKPOINT_RECORDS_STORE], 'readwrite');
    const blobStore = tx.objectStore(CHECKPOINT_BLOBS_STORE);
    const recStore = tx.objectStore(CHECKPOINT_RECORDS_STORE);

    // Issue all existence checks synchronously within the transaction, then put missing blobs.
    await Promise.all(
      Array.from(blobCandidates.values()).map((blob) =>
        new Promise<void>((resolve, reject) => {
          const getReq = blobStore.getKey(blob.hash);
          getReq.onsuccess = () => {
            if (getReq.result === undefined) {
              blobStore.put(blob);
            }
            resolve();
          };
          getReq.onerror = () => reject(getReq.error ?? new Error('Blob check failed.'));
        }),
      ),
    );
    recStore.put(record);
    await txDone(tx);

    notifyCheckpointsUpdated(projectId);
    return {
      created: true,
      checkpoint: record,
      excludedPaths: excluded,
      secretWarningPaths,
    };
  }

  public async listCheckpoints(projectId: string): Promise<CheckpointRecord[]> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_RECORDS_STORE, 'readonly');
    const index = tx.objectStore(CHECKPOINT_RECORDS_STORE).index('by_project');
    const records = (await reqToPromise(index.getAll(projectId))) as CheckpointRecord[];
    await txDone(tx);
    return records.sort((a, b) => {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return b.id.localeCompare(a.id);
    });
  }

  public async listAllCheckpoints(): Promise<CheckpointRecord[]> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_RECORDS_STORE, 'readonly');
    const records = (await reqToPromise(tx.objectStore(CHECKPOINT_RECORDS_STORE).getAll())) as CheckpointRecord[];
    await txDone(tx);
    return records.sort((a, b) => {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return b.id.localeCompare(a.id);
    });
  }

  public async getCheckpoint(projectId: string, checkpointId: string): Promise<CheckpointRecord | null> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_RECORDS_STORE, 'readonly');
    const rec = (await reqToPromise(tx.objectStore(CHECKPOINT_RECORDS_STORE).get(checkpointId))) as CheckpointRecord | undefined;
    await txDone(tx);
    if (!rec || rec.projectId !== projectId) return null;
    return rec;
  }

  public async updateCheckpointMeta(
    projectId: string,
    checkpointId: string,
    patch: { name?: string; description?: string; protected?: boolean },
  ): Promise<CheckpointRecord> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_RECORDS_STORE, 'readwrite');
    const store = tx.objectStore(CHECKPOINT_RECORDS_STORE);
    const existing = (await reqToPromise(store.get(checkpointId))) as CheckpointRecord | undefined;
    if (!existing || existing.projectId !== projectId) {
      throw new Error('Checkpoint not found for this project.');
    }
    const updated: CheckpointRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      description: patch.description !== undefined ? patch.description.trim() || undefined : existing.description,
      protected: patch.protected !== undefined ? patch.protected : existing.protected,
      updatedAt: Date.now(),
    };
    store.put(updated);
    await txDone(tx);
    notifyCheckpointsUpdated(projectId);
    return updated;
  }

  public async readCheckpointFiles(projectId: string, checkpointId: string): Promise<ProjectFile[]> {
    const checkpoint = await this.getCheckpoint(projectId, checkpointId);
    if (!checkpoint) {
      throw new Error('Checkpoint not found for this project.');
    }
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_BLOBS_STORE, 'readonly');
    const blobStore = tx.objectStore(CHECKPOINT_BLOBS_STORE);
    const fetched: Array<{ entry: CheckpointFileEntry; safePath: string; blob: CheckpointBlobRecord | undefined }> = [];

    // Issue all IDB reads synchronously within the active transaction before any Web Crypto await.
    const readPromises = checkpoint.files.map(async (entry) => {
      const safePath = validateCheckpointPath(entry.path);
      const blob = (await reqToPromise(blobStore.get(entry.hash))) as CheckpointBlobRecord | undefined;
      return { entry, safePath, blob };
    });
    fetched.push(...(await Promise.all(readPromises)));
    await txDone(tx);

    const out: ProjectFile[] = [];
    for (const { entry, safePath, blob } of fetched) {
      if (!blob) {
        throw new Error(`Checkpoint integrity failure: missing content blob for "${safePath}".`);
      }
      const actualHash = await computeSha256(`${blob.encoding}:${blob.content}`);
      if (actualHash !== entry.hash) {
        throw new Error(`Checkpoint integrity failure: hash mismatch for "${safePath}".`);
      }
      out.push({
        path: safePath,
        content: blob.content,
        encoding: blob.encoding === 'base64' ? 'base64' : 'utf-8',
        language: (entry.language as ProjectFile['language']) ?? 'plaintext',
      });
    }

    return out;
  }

  private hasActiveRestoreForProject(projectId: string): boolean {
    if (this.activeRestores.has(projectId)) return true;
    const prefix = `${projectId}:`;
    for (const key of this.activeFileRestores) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  }

  public async deleteCheckpoint(
    projectId: string,
    checkpointId: string,
    options: { allowProtected?: boolean } = {},
  ): Promise<{ deleted: boolean; gcRemovedBlobs: number }> {
    const existing = await this.getCheckpoint(projectId, checkpointId);
    if (!existing) return { deleted: false, gcRemovedBlobs: 0 };
    if (this.hasActiveRestoreForProject(projectId)) {
      throw new Error('Cannot delete checkpoints while a restore is in progress for this project.');
    }
    const journal = await this.getRestoreJournal(projectId);
    if (
      journal &&
      journal.status !== 'completed' &&
      (journal.preRestoreCheckpointId === checkpointId || journal.targetCheckpointId === checkpointId) &&
      !options.allowProtected
    ) {
      throw new Error('This checkpoint is referenced by an incomplete restore journal and is required for recovery.');
    }
    if (existing.protected && !options.allowProtected) {
      throw new Error('Protected checkpoints cannot be deleted until unprotected.');
    }
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_RECORDS_STORE, 'readwrite');
    tx.objectStore(CHECKPOINT_RECORDS_STORE).delete(checkpointId);
    await txDone(tx);

    const gcRemovedBlobs = await this.garbageCollectUnreferencedBlobs();
    notifyCheckpointsUpdated(projectId);
    return { deleted: true, gcRemovedBlobs };
  }

  /**
   * Deletes only blobs no longer referenced by ANY checkpoint across ALL projects.
   */
  public async garbageCollectUnreferencedBlobs(): Promise<number> {
    const db = await this.openDb();
    const allRecords = await this.listAllCheckpoints();
    const referenced = new Set<string>();
    for (const rec of allRecords) {
      for (const f of rec.files) {
        referenced.add(f.hash);
      }
    }

    const tx = db.transaction(CHECKPOINT_BLOBS_STORE, 'readwrite');
    const store = tx.objectStore(CHECKPOINT_BLOBS_STORE);
    const allKeys = (await reqToPromise(store.getAllKeys())) as string[];
    let removed = 0;
    for (const key of allKeys) {
      if (!referenced.has(key)) {
        store.delete(key);
        removed += 1;
      }
    }
    await txDone(tx);
    return removed;
  }

  public async getStorageStats(projectId?: string): Promise<CheckpointStorageStats> {
    const db = await this.openDb();
    const records = projectId ? await this.listCheckpoints(projectId) : await this.listAllCheckpoints();
    const logicalBytes = records.reduce((s, r) => s + r.totalLogicalBytes, 0);
    const referenced = new Set<string>();
    for (const r of records) {
      for (const f of r.files) referenced.add(f.hash);
    }

    const tx = db.transaction(CHECKPOINT_BLOBS_STORE, 'readonly');
    const store = tx.objectStore(CHECKPOINT_BLOBS_STORE);
    let uniqueBlobBytes = 0;
    let uniqueBlobCount = 0;
    for (const hash of referenced) {
      const blob = (await reqToPromise(store.get(hash))) as CheckpointBlobRecord | undefined;
      if (blob) {
        uniqueBlobBytes += blob.sizeBytes;
        uniqueBlobCount += 1;
      }
    }
    await txDone(tx);

    return {
      checkpointCount: records.length,
      logicalBytes,
      uniqueBlobBytes,
      uniqueBlobCount,
      dedupSavedBytes: Math.max(0, logicalBytes - uniqueBlobBytes),
    };
  }

  /**
   * Dry-run retention cleanup: never deletes protected checkpoints, never deletes
   * checkpoints referenced by an active/incomplete restore journal, and prunes
   * automatic non-recovery checkpoints oldest-first ahead of manual ones.
   */
  public async previewRetentionCleanup(
    projectId: string,
    settings: CheckpointSettings = loadCheckpointSettings(),
  ): Promise<CheckpointRecord[]> {
    if (this.hasActiveRestoreForProject(projectId)) {
      return [];
    }
    const [all, journal] = await Promise.all([
      this.listCheckpoints(projectId), // newest first
      this.getRestoreJournal(projectId),
    ]);
    const pinnedByJournal = new Set<string>();
    if (journal && journal.status !== 'completed') {
      if (journal.preRestoreCheckpointId) pinnedByJournal.add(journal.preRestoreCheckpointId);
      if (journal.targetCheckpointId) pinnedByJournal.add(journal.targetCheckpointId);
    }

    const candidatesToPrune: CheckpointRecord[] = [];
    const unprotected = all.filter((r) => !r.protected && !pinnedByJournal.has(r.id));

    if (all.length > settings.maxCheckpointsPerProject) {
      let excess = all.length - settings.maxCheckpointsPerProject;
      const byOldest = (a: CheckpointRecord, b: CheckpointRecord) =>
        a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id);
      // Prune automatic unprotected checkpoints oldest-first before manual ones.
      const autoOldestFirst = unprotected
        .filter((r) => r.trigger.startsWith('auto:') && r.trigger !== 'auto:pre-restore')
        .sort(byOldest);
      for (const rec of autoOldestFirst) {
        if (excess <= 0) break;
        candidatesToPrune.push(rec);
        excess -= 1;
      }
      if (excess > 0) {
        const otherOldestFirst = unprotected
          .filter((r) => !candidatesToPrune.some((c) => c.id === r.id) && r.trigger !== 'auto:pre-restore')
          .sort(byOldest);
        for (const rec of otherOldestFirst) {
          if (excess <= 0) break;
          candidatesToPrune.push(rec);
          excess -= 1;
        }
      }
      // Keep the most recent pre-restore recovery checkpoint even under pressure.
      if (excess > 0) {
        const preRestoreOldest = unprotected
          .filter((r) => !candidatesToPrune.some((c) => c.id === r.id) && r.trigger === 'auto:pre-restore')
          .sort(byOldest);
        for (let i = 0; i < preRestoreOldest.length - 1 && excess > 0; i += 1) {
          candidatesToPrune.push(preRestoreOldest[i]);
          excess -= 1;
        }
      }
    }

    return candidatesToPrune;
  }

  public async applyRetentionCleanup(
    projectId: string,
    settings: CheckpointSettings = loadCheckpointSettings(),
  ): Promise<{ prunedCount: number; gcRemovedBlobs: number; skippedActiveRestore?: boolean }> {
    if (this.hasActiveRestoreForProject(projectId)) {
      return { prunedCount: 0, gcRemovedBlobs: 0, skippedActiveRestore: true };
    }
    const targets = await this.previewRetentionCleanup(projectId, settings);
    if (targets.length === 0) return { prunedCount: 0, gcRemovedBlobs: 0 };

    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_RECORDS_STORE, 'readwrite');
    const store = tx.objectStore(CHECKPOINT_RECORDS_STORE);
    for (const t of targets) {
      store.delete(t.id);
    }
    await txDone(tx);

    const gcRemovedBlobs = await this.garbageCollectUnreferencedBlobs();
    notifyCheckpointsUpdated(projectId);
    return { prunedCount: targets.length, gcRemovedBlobs };
  }

  // ---------------------------------------------------------------------------
  // Restore Journal (recoverable multi-store safety)
  // ---------------------------------------------------------------------------

  public async writeRestoreJournal(journal: RestoreJournalRecord): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_JOURNAL_STORE, 'readwrite');
    tx.objectStore(CHECKPOINT_JOURNAL_STORE).put({ ...journal, updatedAt: Date.now() });
    await txDone(tx);
  }

  public async getRestoreJournal(projectId: string): Promise<RestoreJournalRecord | null> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_JOURNAL_STORE, 'readonly');
    const rec = (await reqToPromise(tx.objectStore(CHECKPOINT_JOURNAL_STORE).get(projectId))) as RestoreJournalRecord | undefined;
    await txDone(tx);
    return rec ?? null;
  }

  public async clearRestoreJournal(projectId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_JOURNAL_STORE, 'readwrite');
    tx.objectStore(CHECKPOINT_JOURNAL_STORE).delete(projectId);
    await txDone(tx);
  }

  // ---------------------------------------------------------------------------
  // Real Diff Preview & Safe Multi-File Restoration
  // ---------------------------------------------------------------------------

  public async diffProjectAgainstCheckpoint(
    projectId: string,
    checkpointId: string,
    currentFiles: ProjectFile[],
    options: { excludeSensitive?: boolean } = {},
  ): Promise<CheckpointDiffResult> {
    const checkpoint = await this.getCheckpoint(projectId, checkpointId);
    if (!checkpoint) {
      throw new Error('Checkpoint not found for this project.');
    }
    const checkpointFiles = await this.readCheckpointFiles(projectId, checkpointId);
    const excludeSensitive = options.excludeSensitive ?? loadCheckpointSettings().excludeSensitiveByDefault;

    const currentMap = new Map<string, CheckpointProjectFileInput>();
    for (const f of currentFiles) {
      try {
        const clean = validateCheckpointPath(f.path);
        currentMap.set(clean, { ...normalizeProjectFileForCheckpoint(f), path: clean });
      } catch {
        // skip invalid paths from diff display
      }
    }

    const cpMap = new Map<string, CheckpointProjectFileInput>();
    for (const f of checkpointFiles) {
      cpMap.set(f.path, normalizeProjectFileForCheckpoint(f));
    }

    const allPaths = Array.from(new Set([...currentMap.keys(), ...cpMap.keys()])).sort();
    const entries: CheckpointDiffEntry[] = [];
    let addedCount = 0;
    let modifiedCount = 0;
    let deletedCount = 0;
    let unchangedCount = 0;
    let preservedExcludedCount = 0;

    for (const path of allPaths) {
      const cur = currentMap.get(path);
      const cp = cpMap.get(path);
      const curEnc: CheckpointEncoding = cur?.encoding === 'base64' ? 'base64' : 'utf-8';
      const cpEnc: CheckpointEncoding = cp?.encoding === 'base64' ? 'base64' : 'utf-8';
      const curBytes = cur ? byteLengthOf(cur.content, curEnc) : 0;
      const cpBytes = cp ? byteLengthOf(cp.content, cpEnc) : 0;
      const isBinary = Boolean(
        (cur && isCheckpointBinaryFile(cur)) || (cp && isCheckpointBinaryFile(cp)),
      );
      const tooLargeForDiff = !isBinary && (curBytes > MAX_DIFF_TEXT_BYTES || cpBytes > MAX_DIFF_TEXT_BYTES);

      if (cur && !cp) {
        if (excludeSensitive && isCheckpointExcludedByDefault(path)) {
          preservedExcludedCount += 1;
          entries.push({
            path,
            kind: 'preserved-excluded',
            isBinary,
            tooLargeForDiff,
            currentContent: tooLargeForDiff ? '' : cur.content,
            checkpointContent: '',
            currentEncoding: curEnc,
            checkpointEncoding: 'utf-8',
            currentBytes: curBytes,
            checkpointBytes: 0,
            language: cur.language,
          });
        } else {
          addedCount += 1;
          entries.push({
            path,
            kind: 'added',
            isBinary,
            tooLargeForDiff,
            currentContent: tooLargeForDiff ? '' : cur.content,
            checkpointContent: '',
            currentEncoding: curEnc,
            checkpointEncoding: 'utf-8',
            currentBytes: curBytes,
            checkpointBytes: 0,
            language: cur.language,
          });
        }
      } else if (!cur && cp) {
        deletedCount += 1;
        entries.push({
          path,
          kind: 'deleted',
          isBinary,
          tooLargeForDiff,
          currentContent: '',
          checkpointContent: tooLargeForDiff ? '' : cp.content,
          currentEncoding: 'utf-8',
          checkpointEncoding: cpEnc,
          currentBytes: 0,
          checkpointBytes: cpBytes,
          language: cp.language,
        });
      } else if (cur && cp) {
        const same = cur.content === cp.content && curEnc === cpEnc;
        if (same) {
          unchangedCount += 1;
        } else {
          modifiedCount += 1;
        }
        entries.push({
          path,
          kind: same ? 'unchanged' : 'modified',
          isBinary,
          tooLargeForDiff,
          currentContent: tooLargeForDiff ? '' : cur.content,
          checkpointContent: tooLargeForDiff ? '' : cp.content,
          currentEncoding: curEnc,
          checkpointEncoding: cpEnc,
          currentBytes: curBytes,
          checkpointBytes: cpBytes,
          language: cp.language ?? cur.language,
        });
      }
    }

    return {
      checkpointId,
      projectId,
      checkpointName: checkpoint.name,
      entries,
      addedCount,
      modifiedCount,
      deletedCount,
      unchangedCount,
      preservedExcludedCount,
    };
  }

  /**
   * Compares two checkpoints belonging to the same project file-by-file.
   */
  public async diffTwoCheckpoints(
    projectId: string,
    fromCheckpointId: string,
    toCheckpointId: string,
  ): Promise<CheckpointCompareResult> {
    const [fromCp, toCp] = await Promise.all([
      this.getCheckpoint(projectId, fromCheckpointId),
      this.getCheckpoint(projectId, toCheckpointId),
    ]);
    if (!fromCp || !toCp) {
      throw new Error('One or both checkpoints were not found for this project.');
    }
    const [fromFiles, toFiles] = await Promise.all([
      this.readCheckpointFiles(projectId, fromCheckpointId),
      this.readCheckpointFiles(projectId, toCheckpointId),
    ]);

    const fromMap = new Map(fromFiles.map((f) => [f.path, normalizeProjectFileForCheckpoint(f)]));
    const toMap = new Map(toFiles.map((f) => [f.path, normalizeProjectFileForCheckpoint(f)]));
    const allPaths = Array.from(new Set([...fromMap.keys(), ...toMap.keys()])).sort();
    const entries: CheckpointDiffEntry[] = [];
    let addedCount = 0;
    let modifiedCount = 0;
    let deletedCount = 0;
    let unchangedCount = 0;

    for (const path of allPaths) {
      const a = fromMap.get(path);
      const b = toMap.get(path);
      const aEnc: CheckpointEncoding = a?.encoding === 'base64' ? 'base64' : 'utf-8';
      const bEnc: CheckpointEncoding = b?.encoding === 'base64' ? 'base64' : 'utf-8';
      const aBytes = a ? byteLengthOf(a.content, aEnc) : 0;
      const bBytes = b ? byteLengthOf(b.content, bEnc) : 0;
      const isBinary = Boolean((a && isCheckpointBinaryFile(a)) || (b && isCheckpointBinaryFile(b)));
      const tooLargeForDiff = !isBinary && (aBytes > MAX_DIFF_TEXT_BYTES || bBytes > MAX_DIFF_TEXT_BYTES);

      if (!a && b) {
        addedCount += 1;
        entries.push({
          path,
          kind: 'added',
          isBinary,
          tooLargeForDiff,
          currentContent: '',
          checkpointContent: tooLargeForDiff ? '' : b.content,
          currentEncoding: 'utf-8',
          checkpointEncoding: bEnc,
          currentBytes: 0,
          checkpointBytes: bBytes,
          language: b.language,
        });
      } else if (a && !b) {
        deletedCount += 1;
        entries.push({
          path,
          kind: 'deleted',
          isBinary,
          tooLargeForDiff,
          currentContent: tooLargeForDiff ? '' : a.content,
          checkpointContent: '',
          currentEncoding: aEnc,
          checkpointEncoding: 'utf-8',
          currentBytes: aBytes,
          checkpointBytes: 0,
          language: a.language,
        });
      } else if (a && b) {
        const same = a.content === b.content && aEnc === bEnc;
        if (same) unchangedCount += 1;
        else modifiedCount += 1;
        entries.push({
          path,
          kind: same ? 'unchanged' : 'modified',
          isBinary,
          tooLargeForDiff,
          currentContent: tooLargeForDiff ? '' : a.content,
          checkpointContent: tooLargeForDiff ? '' : b.content,
          currentEncoding: aEnc,
          checkpointEncoding: bEnc,
          currentBytes: aBytes,
          checkpointBytes: bBytes,
          language: b.language ?? a.language,
        });
      }
    }

    return {
      projectId,
      fromCheckpointId,
      fromCheckpointName: fromCp.name,
      toCheckpointId,
      toCheckpointName: toCp.name,
      entries,
      addedCount,
      modifiedCount,
      deletedCount,
      unchangedCount,
    };
  }

  /**
   * Executes a recoverable, journaled multi-file rollback with strict project
   * isolation, path validation, hash verification, and pre-restore undo checkpoint.
   */
  public async executeSafeRestore(options: {
    projectId: string;
    checkpointId: string;
    currentFiles: ProjectFile[];
    previewBaseline?: Map<string, string>;
    createPreRestoreCheckpoint?: boolean;
    excludeSensitive?: boolean;
    signal?: AbortSignal;
    applyProjectFiles: (
      nextFiles: ProjectFile[],
      meta: {
        projectId: string;
        preRestoreCheckpointId?: string;
        previewBaseline?: Map<string, string>;
      },
    ) => Promise<void>;
  }): Promise<{
    ok: true;
    restoredFiles: ProjectFile[];
    preRestoreCheckpointId?: string;
    preservedExcludedPaths: string[];
    removedPaths: string[];
  }> {
    const { projectId, checkpointId, currentFiles, applyProjectFiles, signal } = options;
    if (this.activeRestores.has(projectId)) {
      throw new Error('Another restore operation is already in progress for this project.');
    }
    this.activeRestores.add(projectId);

    let preRestoreCheckpointId: string | undefined;

    try {
      if (signal?.aborted) {
        throw new Error('Restore cancelled before starting.');
      }

      const checkpoint = await this.getCheckpoint(projectId, checkpointId);
      if (!checkpoint) {
        throw new Error('Checkpoint not found or belongs to a different project.');
      }

      const checkpointFiles = await this.readCheckpointFiles(projectId, checkpointId);
      const excludeSensitive = options.excludeSensitive ?? loadCheckpointSettings().excludeSensitiveByDefault;

      // Preserve excluded sensitive files present in current project even if absent from checkpoint.
      const cpPathSet = new Set(checkpointFiles.map((f) => f.path));
      const preservedFiles: ProjectFile[] = [];
      const removedPaths: string[] = [];

      for (const cur of currentFiles) {
        let cleanPath: string;
        try {
          cleanPath = validateCheckpointPath(cur.path);
        } catch {
          continue;
        }
        if (!cpPathSet.has(cleanPath)) {
          if (excludeSensitive && isCheckpointExcludedByDefault(cleanPath)) {
            preservedFiles.push({ ...cur, path: cleanPath });
          } else {
            removedPaths.push(cleanPath);
          }
        }
      }

      const nextFiles: ProjectFile[] = [
        ...checkpointFiles,
        ...preservedFiles,
      ].sort((a, b) => a.path.localeCompare(b.path));

      if (signal?.aborted) {
        throw new Error('Restore cancelled before modifying files.');
      }

      if (options.createPreRestoreCheckpoint !== false) {
        const pre = await this.createCheckpoint({
          projectId,
          name: `Before restore: ${checkpoint.name}`,
          description: `Automatic recovery checkpoint created before rolling back to "${checkpoint.name}".`,
          trigger: 'auto:pre-restore',
          files: currentFiles.map(normalizeProjectFileForCheckpoint),
          protected: false,
          excludeSensitive,
        });
        preRestoreCheckpointId = pre.checkpoint.id;
      }

      const journal: RestoreJournalRecord = {
        id: projectId,
        projectId,
        targetCheckpointId: checkpointId,
        preRestoreCheckpointId: preRestoreCheckpointId ?? '',
        status: 'applying',
        startedAt: Date.now(),
        updatedAt: Date.now(),
        appliedPaths: nextFiles.map((f) => f.path),
      };
      await this.writeRestoreJournal(journal);

      try {
        await applyProjectFiles(nextFiles, {
          projectId,
          preRestoreCheckpointId,
          previewBaseline: options.previewBaseline,
        });
        await this.writeRestoreJournal({ ...journal, status: 'completed' });
        await this.clearRestoreJournal(projectId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isBlockedBeforeWrite = /blocked:|changed in another tab|deleted in another tab/i.test(msg);
        await this.writeRestoreJournal({
          ...journal,
          status: 'failed',
          lastError: msg,
        });
        if (isBlockedBeforeWrite) {
          throw new Error(msg);
        }
        throw new Error(
          `Restore failed midway: ${msg}. ${
            preRestoreCheckpointId
              ? 'A pre-restore recovery checkpoint is available to roll back safely.'
              : 'Original state may need manual recovery.'
          }`,
        );
      }

      notifyCheckpointsUpdated(projectId);
      return {
        ok: true,
        restoredFiles: nextFiles,
        preRestoreCheckpointId,
        preservedExcludedPaths: preservedFiles.map((f) => f.path),
        removedPaths,
      };
    } finally {
      this.activeRestores.delete(projectId);
    }
  }

  // ---------------------------------------------------------------------------
  // Non-Destructive Legacy Snapshot Migration (`localStorage['gbcoder_snapshots']`)
  // ---------------------------------------------------------------------------

  public async migrateLegacySnapshots(activeProjectId?: string): Promise<LegacyMigrationResult> {
    const result: LegacyMigrationResult = {
      migratedCount: 0,
      skippedDuplicateCount: 0,
      unassignedCount: 0,
      invalidCount: 0,
      errors: [],
    };
    if (typeof localStorage === 'undefined') return result;

    let raw: string | null = null;
    try {
      raw = localStorage.getItem(LEGACY_SNAPSHOTS_KEY);
    } catch {
      result.errors.push('Could not read legacy snapshots from localStorage.');
      return result;
    }
    if (!raw) return result;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      result.errors.push('Legacy snapshots JSON is malformed; original data was preserved intact.');
      return result;
    }
    if (!Array.isArray(parsed)) {
      result.errors.push('Legacy snapshots payload is not an array; original data was preserved intact.');
      return result;
    }

    const db = await this.openDb();
    const migTx = db.transaction(CHECKPOINT_MIGRATIONS_STORE, 'readonly');
    const existingMig = (await reqToPromise(migTx.objectStore(CHECKPOINT_MIGRATIONS_STORE).get(LEGACY_MIGRATION_ID))) as MigrationRecord | undefined;
    await txDone(migTx);

    const migratedIds = new Set<string>(existingMig?.migratedLegacyIds ?? []);

    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        result.invalidCount += 1;
        continue;
      }
      const snap = item as Record<string, unknown>;
      const legacyId = typeof snap.id === 'string' && snap.id.trim() ? snap.id.trim() : '';
      const name = typeof snap.name === 'string' && snap.name.trim() ? snap.name.trim() : 'Legacy Snapshot';
      const ts = typeof snap.timestamp === 'string' ? new Date(snap.timestamp).getTime() : NaN;
      const state = snap.projectState as Record<string, unknown> | undefined;
      const project = state?.project as Record<string, unknown> | undefined;
      const files = project?.files;

      if (!legacyId || !Array.isArray(files)) {
        result.invalidCount += 1;
        continue;
      }

      if (migratedIds.has(legacyId)) {
        result.skippedDuplicateCount += 1;
        continue;
      }

      // Only migrate when project ownership is reliably encoded inside the snapshot.
      const embeddedProjectId =
        typeof project?.id === 'string' && project.id.trim() ? project.id.trim() : null;
      if (!embeddedProjectId) {
        result.unassignedCount += 1;
        continue;
      }
      if (activeProjectId && embeddedProjectId !== activeProjectId) {
        continue;
      }

      const validFiles: CheckpointProjectFileInput[] = [];
      for (const f of files) {
        if (f && typeof f === 'object' && typeof (f as ProjectFile).path === 'string' && typeof (f as ProjectFile).content === 'string') {
          validFiles.push(normalizeProjectFileForCheckpoint(f as ProjectFile));
        }
      }
      if (validFiles.length === 0) {
        result.invalidCount += 1;
        continue;
      }

      try {
        const created = await this.createCheckpoint({
          projectId: embeddedProjectId,
          name,
          description: 'Migrated from legacy localStorage snapshot.',
          trigger: 'legacy-snapshot',
          files: validFiles,
          legacySourceId: legacyId,
          createdAt: Number.isFinite(ts) ? ts : Date.now(),
        });
        // Verify readback integrity before recording migration completion.
        await this.readCheckpointFiles(embeddedProjectId, created.checkpoint.id);
        migratedIds.add(legacyId);
        result.migratedCount += 1;
      } catch (err) {
        result.errors.push(
          `Failed migrating legacy snapshot "${name}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Persist migration ledger WITHOUT deleting original localStorage snapshots.
    const writeTx = db.transaction(CHECKPOINT_MIGRATIONS_STORE, 'readwrite');
    writeTx.objectStore(CHECKPOINT_MIGRATIONS_STORE).put({
      id: LEGACY_MIGRATION_ID,
      migratedLegacyIds: Array.from(migratedIds),
      lastRunAt: Date.now(),
    } satisfies MigrationRecord);
    await txDone(writeTx);

    return result;
  }

  // ---------------------------------------------------------------------------
  // Reusable Per-File Timeline Query Interfaces (for future Issue #148)
  // ---------------------------------------------------------------------------

  public async listFileRevisions(projectId: string, filePath: string): Promise<FileRevisionSummary[]> {
    const cleanPath = validateCheckpointPath(filePath);
    const checkpoints = await this.listCheckpoints(projectId);
    const revisions: FileRevisionSummary[] = [];

    for (const cp of checkpoints) {
      const entry = cp.files.find((f) => f.path === cleanPath);
      if (!entry) continue;
      revisions.push({
        checkpointId: cp.id,
        checkpointName: cp.name,
        description: cp.description,
        trigger: cp.trigger,
        createdAt: cp.createdAt,
        protected: cp.protected,
        path: entry.path,
        hash: entry.hash,
        sizeBytes: entry.sizeBytes,
        encoding: entry.encoding,
        isBinary: entry.isBinary,
      });
    }

    return revisions;
  }

  public async readFileAtCheckpoint(
    projectId: string,
    checkpointId: string,
    filePath: string,
  ): Promise<FileRevisionContent | null> {
    const cleanPath = validateCheckpointPath(filePath);
    const cp = await this.getCheckpoint(projectId, checkpointId);
    if (!cp) return null;
    const entry = cp.files.find((f) => f.path === cleanPath);
    if (!entry) return null;

    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_BLOBS_STORE, 'readonly');
    const blob = (await reqToPromise(tx.objectStore(CHECKPOINT_BLOBS_STORE).get(entry.hash))) as CheckpointBlobRecord | undefined;
    await txDone(tx);
    if (!blob) {
      throw new Error(`Missing blob for "${cleanPath}" in checkpoint "${cp.name}".`);
    }
    const actualHash = await computeSha256(`${blob.encoding}:${blob.content}`);
    if (actualHash !== entry.hash) {
      throw new Error(`Integrity check failed for "${cleanPath}" in checkpoint "${cp.name}".`);
    }

    return {
      checkpointId: cp.id,
      checkpointName: cp.name,
      description: cp.description,
      trigger: cp.trigger,
      createdAt: cp.createdAt,
      protected: cp.protected,
      path: entry.path,
      hash: entry.hash,
      sizeBytes: entry.sizeBytes,
      encoding: entry.encoding,
      isBinary: entry.isBinary,
      content: blob.content,
    };
  }

  /**
   * Restores exactly ONE file from a verified checkpoint revision without
   * performing a whole-project rollback. Detects post-preview conflicts,
   * supports explicit deleted-file recreation, creates a pre-restore recovery
   * checkpoint, and preserves all unrelated files and dirty buffers.
   */
  public async executeSingleFileRestore(options: {
    projectId: string;
    checkpointId: string;
    filePath: string;
    currentFiles: ProjectFile[];
    expectedExisted: boolean;
    expectedCurrentContent?: string;
    recreateIfMissing?: boolean;
    createPreRestoreCheckpoint?: boolean;
    signal?: AbortSignal;
    applySingleFile: (
      restoredFile: ProjectFile,
      meta: {
        projectId: string;
        path: string;
        recreated: boolean;
        preRestoreCheckpointId?: string;
        expectedExisted?: boolean;
        expectedCurrentContent?: string;
      },
    ) => Promise<void>;
  }): Promise<SingleFileRestoreResult> {
    const projectId = String(options.projectId || '').trim();
    if (!projectId) {
      throw new Error('A valid projectId is required for single-file restore.');
    }
    if (isGuestProjectId(projectId)) {
      throw new Error('File Timeline restores are disabled inside disposable guest sessions.');
    }
    const cleanPath = validateCheckpointPath(options.filePath);
    const lockKey = `${projectId}:${cleanPath}`;

    if (this.activeRestores.has(projectId)) {
      throw new Error('A project-wide restore is currently in progress. Please wait and retry.');
    }
    if (this.activeFileRestores.has(lockKey)) {
      throw new Error(`A restore is already in progress for "${cleanPath}".`);
    }
    this.activeFileRestores.add(lockKey);

    try {
      if (options.signal?.aborted) {
        throw new Error('Single-file restore cancelled before starting.');
      }

      const revision = await this.readFileAtCheckpoint(projectId, options.checkpointId, cleanPath);
      if (!revision) {
        throw new Error('Selected file revision was not found in this project.');
      }

      const existingFile = options.currentFiles.find((f) => {
        try {
          return validateCheckpointPath(f.path) === cleanPath;
        } catch {
          return false;
        }
      });
      const currentlyExists = Boolean(existingFile);

      // Guard against concurrent changes made after the user opened the diff preview.
      if (currentlyExists !== options.expectedExisted) {
        return {
          ok: false,
          conflict: true,
          reason: currentlyExists
            ? `"${cleanPath}" was created after the diff preview opened. Reload the comparison before restoring.`
            : `"${cleanPath}" was deleted after the diff preview opened. Reload the comparison before restoring.`,
        };
      }
      if (
        currentlyExists &&
        options.expectedCurrentContent !== undefined &&
        existingFile?.content !== options.expectedCurrentContent
      ) {
        return {
          ok: false,
          conflict: true,
          reason: `"${cleanPath}" changed after the diff preview opened. Reload the comparison to review the latest edits before restoring.`,
        };
      }

      if (!currentlyExists && !options.recreateIfMissing) {
        throw new Error(`"${cleanPath}" does not exist in the current workspace. Confirm recreation to restore it.`);
      }

      if (options.signal?.aborted) {
        throw new Error('Single-file restore cancelled before modifying files.');
      }

      let preRestoreCheckpointId: string | undefined;
      if (options.createPreRestoreCheckpoint !== false) {
        const pre = await this.createCheckpoint({
          projectId,
          name: `Before file restore: ${cleanPath}`,
          description: `Automatic recovery checkpoint before restoring "${cleanPath}" from "${revision.checkpointName}".`,
          trigger: 'auto:pre-restore',
          files: options.currentFiles.map(normalizeProjectFileForCheckpoint),
          protected: false,
        });
        preRestoreCheckpointId = pre.checkpoint.id;
      }

      const checkpointRecord = await this.getCheckpoint(projectId, options.checkpointId);
      const cpEntry = checkpointRecord?.files.find((f) => f.path === cleanPath);
      const restoredFile: ProjectFile = {
        path: cleanPath,
        content: revision.content,
        encoding: revision.encoding === 'base64' ? 'base64' : 'utf-8',
        language:
          existingFile?.language ??
          ((cpEntry?.language as ProjectFile['language'] | undefined) ?? languageForPath(cleanPath)),
      };

      try {
        await options.applySingleFile(restoredFile, {
          projectId,
          path: cleanPath,
          recreated: !currentlyExists,
          preRestoreCheckpointId,
          expectedExisted: options.expectedExisted,
          expectedCurrentContent: options.expectedCurrentContent,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/changed in another tab|conflict/i.test(msg)) {
          return {
            ok: false,
            conflict: true,
            reason: msg,
          };
        }
        throw new Error(
          `Could not restore "${cleanPath}": ${msg}.${
            preRestoreCheckpointId
              ? ' A pre-restore recovery checkpoint is available.'
              : ''
          }`,
        );
      }

      notifyCheckpointsUpdated(projectId);
      return {
        ok: true,
        restoredFile,
        recreated: !currentlyExists,
        preRestoreCheckpointId,
      };
    } finally {
      this.activeFileRestores.delete(lockKey);
    }
  }

  // ---------------------------------------------------------------------------
  // Backup Export & Verified Import Integration
  // ---------------------------------------------------------------------------

  public async exportCheckpointsBundle(projectIds?: string[]): Promise<CheckpointBundle> {
    const filterSet = projectIds ? new Set(projectIds) : null;
    const allRecords = await this.listAllCheckpoints();
    const checkpoints = filterSet
      ? allRecords.filter((r) => filterSet.has(r.projectId))
      : allRecords;

    const referenced = new Set<string>();
    for (const cp of checkpoints) {
      for (const f of cp.files) referenced.add(f.hash);
    }

    const db = await this.openDb();
    const tx = db.transaction(CHECKPOINT_BLOBS_STORE, 'readonly');
    const store = tx.objectStore(CHECKPOINT_BLOBS_STORE);
    const blobs: CheckpointBlobRecord[] = [];
    for (const hash of referenced) {
      const blob = (await reqToPromise(store.get(hash))) as CheckpointBlobRecord | undefined;
      if (blob) blobs.push(blob);
    }
    await txDone(tx);

    return {
      format: CHECKPOINT_BUNDLE_FORMAT,
      version: CHECKPOINT_BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      checkpoints,
      blobs,
    };
  }

  public async validateAndImportCheckpointsBundle(
    bundle: unknown,
    projectIdMap?: Map<string, string>,
  ): Promise<{ importedCount: number; skippedCount: number }> {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
      throw new Error('Invalid checkpoints bundle.');
    }
    const b = bundle as Partial<CheckpointBundle>;
    if (b.format !== CHECKPOINT_BUNDLE_FORMAT || b.version !== CHECKPOINT_BUNDLE_VERSION) {
      throw new Error('Unsupported checkpoint bundle format or version.');
    }
    if (!Array.isArray(b.checkpoints) || !Array.isArray(b.blobs)) {
      throw new Error('Malformed checkpoint bundle: missing checkpoints or blobs array.');
    }

    // 1. Validate EVERY blob SHA-256 hash BEFORE writing anything to IndexedDB.
    const verifiedBlobs = new Map<string, CheckpointBlobRecord>();
    for (const rawBlob of b.blobs) {
      if (!rawBlob || typeof rawBlob.hash !== 'string' || typeof rawBlob.content !== 'string') {
        throw new Error('Invalid blob record inside checkpoint bundle.');
      }
      const encoding: CheckpointEncoding = rawBlob.encoding === 'base64' ? 'base64' : 'utf-8';
      const actualHash = await computeSha256(`${encoding}:${rawBlob.content}`);
      if (actualHash !== rawBlob.hash) {
        throw new Error(`Checkpoint backup integrity check failed for blob ${rawBlob.hash.slice(0, 12)}.`);
      }
      verifiedBlobs.set(rawBlob.hash, {
        hash: rawBlob.hash,
        content: rawBlob.content,
        encoding,
        sizeBytes: byteLengthOf(rawBlob.content, encoding),
        createdAt: typeof rawBlob.createdAt === 'number' ? rawBlob.createdAt : Date.now(),
      });
    }

    // 2. Validate EVERY checkpoint record and confirm every referenced blob exists.
    const validCheckpoints: CheckpointRecord[] = [];
    for (const cp of b.checkpoints) {
      if (!cp || typeof cp.id !== 'string' || typeof cp.projectId !== 'string' || !Array.isArray(cp.files)) {
        throw new Error('Malformed checkpoint entry in backup bundle.');
      }
      const targetProjectId = projectIdMap?.get(cp.projectId) ?? cp.projectId;
      for (const f of cp.files) {
        validateCheckpointPath(f.path);
        if (!verifiedBlobs.has(f.hash)) {
          throw new Error(`Checkpoint "${cp.name}" references missing blob for "${f.path}".`);
        }
      }
      validCheckpoints.push({ ...cp, projectId: targetProjectId });
    }

    // 3. Write validated blobs & non-conflicting checkpoints.
    const db = await this.openDb();
    const tx = db.transaction([CHECKPOINT_BLOBS_STORE, CHECKPOINT_RECORDS_STORE], 'readwrite');
    const blobStore = tx.objectStore(CHECKPOINT_BLOBS_STORE);
    const recStore = tx.objectStore(CHECKPOINT_RECORDS_STORE);

    let importedCount = 0;
    let skippedCount = 0;

    await Promise.all(
      Array.from(verifiedBlobs.values()).map(
        (blob) =>
          new Promise<void>((resolve, reject) => {
            const getReq = blobStore.getKey(blob.hash);
            getReq.onsuccess = () => {
              if (getReq.result === undefined) blobStore.put(blob);
              resolve();
            };
            getReq.onerror = () => reject(getReq.error ?? new Error('Blob check failed.'));
          }),
      ),
    );

    for (const cp of validCheckpoints) {
      await new Promise<void>((resolve, reject) => {
        const getReq = recStore.get(cp.id);
        getReq.onsuccess = () => {
          const existing = getReq.result as CheckpointRecord | undefined;
          if (existing) {
            if (existing.projectId === cp.projectId && existing.contentSignature === cp.contentSignature) {
              skippedCount += 1;
              resolve();
              return;
            }
            recStore.put({ ...cp, id: makeCheckpointId('cp') });
          } else {
            recStore.put(cp);
          }
          importedCount += 1;
          resolve();
        };
        getReq.onerror = () => reject(getReq.error ?? new Error('Checkpoint lookup failed.'));
      });
    }

    await txDone(tx);
    notifyCheckpointsUpdated();
    return { importedCount, skippedCount };
  }
}

export const checkpointStore = new CheckpointStore();

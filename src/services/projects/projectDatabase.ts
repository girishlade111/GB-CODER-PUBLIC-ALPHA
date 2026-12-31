/**
 * Project storage.
 *
 * IndexedDB holds anything that can grow: the project records and, separately,
 * every project's files. localStorage holds only the pointer to which project is
 * active, because that has to be readable synchronously during the first render
 * and is a single short string.
 *
 * ## Why files live in their own store
 *
 * The obvious shape is one record per project with a `files` array inside it. That
 * makes every keystroke rewrite the entire project: a 40 MB import would be
 * re-serialised on each autosave. Files are therefore keyed by
 * `[projectId, path]`, so saving an edit writes one small record and leaves the
 * rest of the tree untouched. `saveProjectFiles` diffs against the caller's last
 * snapshot to work out that minimum set.
 *
 * The project record deliberately does *not* carry a copy of the file tree. The
 * tree is derivable from `projectFiles`, and storing it twice would mean two
 * sources of truth that can disagree. It carries `fileCount` instead, which is
 * what the dashboard actually needs to render a list without reading any files.
 *
 * ## Failure behaviour
 *
 * Nothing here rejects. IndexedDB can be refused outright — private browsing, a
 * blocked upgrade, a storage-pressure eviction — and none of that is a reason to
 * fail a render. Reads resolve `null`/`[]` and writes resolve quietly, so the app
 * degrades to "this session is not being remembered" rather than breaking.
 *
 * Contains no legacy remote sandbox vocabulary: this is imported eagerly so the first
 * render can decide between the dashboard and the editor, and
 * `scripts/measure-initial-bundle.mjs` fails the build if full-stack marker
 * strings reach the initial payload.
 */
import type { ProjectFile, ProjectType } from '../../types/files';
import { languageForPath } from '../../types/files';
import { removeProjectFromAllCollections } from '../collections/collectionDatabase';
import {
  type ExternalLibrary,
  sanitizeExternalLibraries,
} from '../externalLibraryValidation';
import { isGuestProjectId } from '../guest/guestIdentity';

export const STORAGE_WARNING_EVENT = 'gb-coder:storage-warning';

export type StorageErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_QUOTA_EXCEEDED'
  | 'STORAGE_TRANSACTION_FAILED'
  | 'STORAGE_DATABASE_OPEN_FAILED'
  | 'STORAGE_OPERATION_ABORTED';

export class StorageError extends Error {
  public readonly code: StorageErrorCode;
  public readonly quotaExceeded: boolean;

  constructor(code: StorageErrorCode, message: string, quotaExceeded = false) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.quotaExceeded = quotaExceeded;
  }
}

let lastStorageError: StorageError | null = null;
export const getLastStorageError = (): StorageError | null => lastStorageError;
export const clearLastStorageError = (): void => {
  lastStorageError = null;
};

export interface StorageWarningDetail {
  reason: string;
  quotaExceeded?: boolean;
  code?: StorageErrorCode;
}

const dispatchStorageWarning = (
  reason: string,
  quotaExceeded = false,
  code?: StorageErrorCode,
): void => {
  const resolvedCode =
    code || (quotaExceeded ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_TRANSACTION_FAILED');
  lastStorageError = new StorageError(resolvedCode, reason, quotaExceeded);
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent<StorageWarningDetail>(STORAGE_WARNING_EVENT, {
          detail: { reason, quotaExceeded, code: resolvedCode },
        }),
      );
    } catch {
      // Ignored in non-window / test environments
    }
  }
};

const DB_NAME = 'gb-coder-projects-db';
const DB_VERSION = 1;
const PROJECTS_STORE = 'projects';
const FILES_STORE = 'projectFiles';
const LAST_OPENED_INDEX = 'lastOpenedAt';
const PROJECT_ID_INDEX = 'projectId';

/**
 * Which editor a project opens in.
 *
 * Distinct from `ProjectType` (`plain | react | vue`), which describes the code.
 * A React project can be opened in either editor, so the two are stored
 * separately rather than one being inferred from the other.
 */
export type EditorStyle = 'plain' | 'vscode';

export type ProjectTrustLevel = 'trusted' | 'untrusted';

export interface ProjectImportSource {
  provider: 'github-public' | 'github' | 'archive' | 'local';
  importKind:
    | 'public-snapshot'
    | 'authenticated-snapshot'
    | 'authenticated-clone'
    | 'authenticated-pull'
    | 'archive'
    | 'local';
  repoUrl?: string;
  repoFullName?: string;
  repoOwner?: string;
  defaultBranch?: string;
  ref?: string;
  commitSha?: string;
  subdirectory?: string;
  isPrivate?: boolean;
  importedAt: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  /** Epoch ms. Numbers rather than ISO strings so the index sorts numerically. */
  createdAt: number;
  lastOpenedAt: number;
  editorStyle: EditorStyle;
  /** Preserved so a React or Vue project reopens as itself. */
  projectType: ProjectType;
  entry?: string;
  /** Denormalised so the dashboard can list projects without reading files. */
  fileCount: number;
  /** Optional explicit directory paths (supports genuine empty folders without .gitkeep). */
  folders?: string[];
  /** Provenance metadata for externally imported repositories. */
  importSource?: ProjectImportSource;
  /** Explicit execution trust level persisted across reloads. */
  trustLevel?: ProjectTrustLevel;
  /** Project-scoped external CSS/JS CDN libraries (plain HTML/CSS/JS projects). */
  externalLibraries?: ExternalLibrary[];
}

export interface NewProjectInput {
  name: string;
  editorStyle: EditorStyle;
  projectType: ProjectType;
  entry?: string;
  files: ProjectFile[];
  folders?: string[];
  importSource?: ProjectImportSource;
  trustLevel?: ProjectTrustLevel;
  externalLibraries?: ExternalLibrary[];
}

/** A file record. The compound key is `[projectId, path]`. */
interface StoredFile extends ProjectFile {
  projectId: string;
}

/**
 * What was last written, so the next save can send only the difference.
 * Path to content.
 */
export type FileSnapshot = Map<string, string>;

export const snapshotOf = (files: ProjectFile[]): FileSnapshot =>
  new Map(files.map((file) => [file.path, file.content]));

/** localStorage key for the active-project pointer. */
export const ACTIVE_PROJECT_KEY = 'gb-coder-active-project-id';

export const readActiveProjectId = (): string | null => {
  try {
    return window.localStorage.getItem(ACTIVE_PROJECT_KEY);
  } catch {
    return null;
  }
};

export const writeActiveProjectId = (id: string | null): void => {
  if (isGuestProjectId(id)) return;
  try {
    if (id === null) window.localStorage.removeItem(ACTIVE_PROJECT_KEY);
    else window.localStorage.setItem(ACTIVE_PROJECT_KEY, id);
  } catch {
    // Not remembering which project was open is survivable; the dashboard is the
    // fallback and nothing is lost.
  }
};

const createId = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    // Non-secure contexts have no randomUUID. Uniqueness within one browser's
    // own database is all that is needed here.
    return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
};

const openDatabase = (): Promise<IDBDatabase | null> =>
  new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      dispatchStorageWarning('IndexedDB unavailable or blocked', false, 'STORAGE_UNAVAILABLE');
      resolve(null);
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      dispatchStorageWarning('IndexedDB open threw error', false, 'STORAGE_DATABASE_OPEN_FAILED');
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        const projects = db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
        // Indexed so the dashboard's "most recent first" ordering is the
        // database's job rather than a sort over every record.
        projects.createIndex(LAST_OPENED_INDEX, 'lastOpenedAt');
      }

      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const files = db.createObjectStore(FILES_STORE, { keyPath: ['projectId', 'path'] });
        // Needed to read or delete one project's files without scanning others'.
        files.createIndex(PROJECT_ID_INDEX, 'projectId');
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dispatchStorageWarning('Failed to open database', false, 'STORAGE_DATABASE_OPEN_FAILED');
      resolve(null);
    };
    request.onblocked = () => {
      dispatchStorageWarning('Database open blocked', false, 'STORAGE_DATABASE_OPEN_FAILED');
      resolve(null);
    };
  });

/**
 * Serialises operations.
 *
 * Deleting a project and a debounced save of that same project can otherwise
 * interleave, and the save landing second would leave orphaned file records
 * behind a deleted project.
 */
let pending: Promise<unknown> = Promise.resolve();

const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
  // Both handlers run the operation, so one failure cannot stall the queue.
  const result = pending.then(operation, operation);
  pending = result.catch(() => undefined);
  return result;
};

const awaitRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/**
 * Runs `work` inside one transaction and resolves once it has *committed*.
 *
 * Resolving on commit rather than on the last request matters: a caller that
 * reloads immediately after saving would otherwise race the commit and read back
 * stale data.
 */
const withTransaction = <T>(
  storeNames: string[],
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction) => Promise<T>,
): Promise<T | null> =>
  openDatabase().then((db) => {
    if (!db) {
      dispatchStorageWarning('IndexedDB unavailable or blocked', false, 'STORAGE_UNAVAILABLE');
      return null;
    }

    return new Promise<T | null>((resolve) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(storeNames, mode);
      } catch (err) {
        const isQuota = (err as Error)?.name === 'QuotaExceededError';
        dispatchStorageWarning(
          isQuota ? 'Storage quota exceeded' : 'Transaction failed',
          isQuota,
          isQuota ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_TRANSACTION_FAILED',
        );
        db.close();
        resolve(null);
        return;
      }

      let value: T | null = null;
      let settled = false;
      const settle = (result: T | null) => {
        if (settled) return;
        settled = true;
        db.close();
        resolve(result);
      };

      transaction.oncomplete = () => settle(value);
      transaction.onerror = () => {
        const error = transaction.error;
        const isQuota = error?.name === 'QuotaExceededError';
        dispatchStorageWarning(
          isQuota ? 'Storage quota exceeded' : (error?.message || 'Storage write failed'),
          isQuota,
          isQuota ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_TRANSACTION_FAILED',
        );
        settle(null);
      };
      transaction.onabort = () => {
        dispatchStorageWarning('Transaction aborted', false, 'STORAGE_OPERATION_ABORTED');
        settle(null);
      };

      work(transaction).then(
        (result) => {
          value = result;
        },
        () => {
          try {
            transaction.abort();
          } catch {
            settle(null);
          }
        },
      );
    });
  });

/** Every project, most recently opened first. */
export const listProjects = (): Promise<ProjectRecord[]> =>
  enqueue(() =>
    withTransaction<ProjectRecord[]>([PROJECTS_STORE], 'readonly', async (transaction) => {
      const index = transaction.objectStore(PROJECTS_STORE).index(LAST_OPENED_INDEX);
      const records = await awaitRequest(index.getAll() as IDBRequest<ProjectRecord[]>);
      // getAll on an index returns ascending order; the dashboard wants newest first.
      return records.reverse();
    }),
  ).then((records) => records ?? []);

export const getProject = (id: string): Promise<ProjectRecord | null> =>
  enqueue(() =>
    withTransaction<ProjectRecord | null>([PROJECTS_STORE], 'readonly', async (transaction) => {
      const record = await awaitRequest(
        transaction.objectStore(PROJECTS_STORE).get(id) as IDBRequest<ProjectRecord | undefined>,
      );
      return record ?? null;
    }),
  ).then((record) => record ?? null);

/** Normalizes, validates, deduplicates, and sorts explicit workspace folder paths. */
export const sanitizeFolderPaths = (folders?: string[]): string[] => {
  if (!Array.isArray(folders) || folders.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of folders) {
    if (typeof raw !== 'string') continue;
    const normalized = raw
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/+/g, '/');
    if (!normalized || normalized === '.') continue;
    if (/^[a-zA-Z]:/.test(normalized)) continue;
    // Reject ASCII control chars (0x00-0x1F, 0x7F) and OS-reserved path chars
    const hasForbiddenChar = Array.from(normalized).some((ch) => {
      const code = ch.charCodeAt(0);
      return code <= 31 || code === 127 || '<>:"|?*'.includes(ch);
    });
    if (hasForbiddenChar) continue;
    const segments = normalized.split('/');
    if (
      segments.some(
        (seg) =>
          !seg ||
          seg === '..' ||
          seg === '.' ||
          seg === '__proto__' ||
          seg === 'constructor' ||
          seg === 'prototype',
      )
    ) {
      continue;
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out.sort((a, b) => a.localeCompare(b));
};

/**
 * Persists explicit project folder metadata without touching `fileCount` or `projectFiles`.
 * Guards against guest IDs and deleted/missing project records (BUG-005).
 */
export const saveProjectFolders = (
  projectId: string,
  folders: string[],
): Promise<boolean> => {
  if (!projectId || isGuestProjectId(projectId)) return Promise.resolve(false);
  const cleanFolders = sanitizeFolderPaths(folders);
  return enqueue(() =>
    withTransaction<boolean>([PROJECTS_STORE], 'readwrite', async (transaction) => {
      const store = transaction.objectStore(PROJECTS_STORE);
      const record = await awaitRequest(
        store.get(projectId) as IDBRequest<ProjectRecord | undefined>,
      );
      if (!record) return false;
      const updated: ProjectRecord = {
        ...record,
        ...(cleanFolders.length > 0 ? { folders: cleanFolders } : {}),
      };
      if (cleanFolders.length === 0) delete updated.folders;
      store.put(updated);
      return true;
    }),
  ).then((res) => Boolean(res));
};

/** Creates a project and writes its starter files in one transaction. */
export const createProject = (input: NewProjectInput): Promise<ProjectRecord | null> => {
  const now = Date.now();
  const cleanFolders = sanitizeFolderPaths(input.folders);
  const record: ProjectRecord = {
    id: createId(),
    name: input.name,
    createdAt: now,
    lastOpenedAt: now,
    editorStyle: input.editorStyle === 'vscode' ? 'vscode' : 'plain',
    projectType:
      input.projectType === 'react' || input.projectType === 'vue' ? input.projectType : 'plain',
    entry: input.entry,
    fileCount: input.files.length,
    ...(cleanFolders.length > 0 ? { folders: cleanFolders } : {}),
    ...(input.importSource ? { importSource: input.importSource } : {}),
    ...(input.trustLevel ? { trustLevel: input.trustLevel } : {}),
    ...(input.externalLibraries
      ? { externalLibraries: sanitizeExternalLibraries(input.externalLibraries) }
      : {}),
  };

  return enqueue(() =>
    withTransaction<ProjectRecord>(
      [PROJECTS_STORE, FILES_STORE],
      'readwrite',
      async (transaction) => {
        transaction.objectStore(PROJECTS_STORE).put(record);
        const files = transaction.objectStore(FILES_STORE);
        for (const file of input.files) {
          const stored: StoredFile = { ...file, projectId: record.id };
          files.put(stored);
        }
        return record;
      },
    ),
  ).then((res) => {
    if (res) notifyProjectsUpdated();
    return res;
  });
};

/**
 * Safely inserts or restores a project record and all its associated files
 * in a single atomic transaction. Preserves the exact specified ID and timestamps.
 */
export const restoreProject = (
  record: ProjectRecord,
  files: ProjectFile[],
): Promise<ProjectRecord | null> => {
  const cleanFolders = sanitizeFolderPaths(record.folders);
  const sanitizedRecord: ProjectRecord = {
    ...record,
    editorStyle: record.editorStyle === 'vscode' ? 'vscode' : 'plain',
    projectType:
      record.projectType === 'react' || record.projectType === 'vue' ? record.projectType : 'plain',
    ...(cleanFolders.length > 0 ? { folders: cleanFolders } : {}),
    ...(record.externalLibraries !== undefined
      ? { externalLibraries: sanitizeExternalLibraries(record.externalLibraries) }
      : {}),
  };
  if (cleanFolders.length === 0) {
    delete sanitizedRecord.folders;
  }
  return enqueue(() =>
    withTransaction<ProjectRecord>(
      [PROJECTS_STORE, FILES_STORE],
      'readwrite',
      async (transaction) => {
        transaction.objectStore(PROJECTS_STORE).put(sanitizedRecord);
        const filesStore = transaction.objectStore(FILES_STORE);
        for (const file of files) {
          const stored: StoredFile = { ...file, projectId: sanitizedRecord.id };
          filesStore.put(stored);
        }
        return sanitizedRecord;
      },
    ),
  );
};

export type ReadProjectFilesResult =
  | { ok: true; files: ProjectFile[] }
  | { ok: false; error: string; code?: StorageErrorCode };

/**
 * Reads project files while distinguishing an explicit empty project
 * (`{ ok: true, files: [] }`) from an IndexedDB transaction/open failure
 * (`{ ok: false, error }`).
 */
export const readProjectFilesStrict = async (
  projectId: string,
): Promise<ReadProjectFilesResult> => {
  const prevErr = lastStorageError;
  const result = await enqueue(() =>
    withTransaction<ProjectFile[]>([FILES_STORE], 'readonly', async (transaction) => {
      const index = transaction.objectStore(FILES_STORE).index(PROJECT_ID_INDEX);
      const stored = await awaitRequest(
        index.getAll(projectId) as IDBRequest<StoredFile[]>,
      );
      // Filter out any corrupted records and ensure valid paths and contents
      return stored
        .filter(
          (file) =>
            Boolean(file) &&
            typeof file.path === 'string' &&
            typeof file.content === 'string' &&
            file.path.trim().length > 0,
        )
        .map(({ path, content, language, encoding }) => ({
          path,
          content,
          language: language || languageForPath(path),
          ...(encoding ? { encoding } : {}),
        }));
    }),
  );
  if (result === null) {
    const err = lastStorageError !== prevErr ? lastStorageError : null;
    return {
      ok: false,
      error: err?.message || 'Could not read project files from browser storage.',
      code: err?.code ?? 'STORAGE_TRANSACTION_FAILED',
    };
  }
  return { ok: true, files: result };
};

export const readProjectFiles = (projectId: string): Promise<ProjectFile[]> =>
  readProjectFilesStrict(projectId).then((res) => (res.ok ? res.files : []));

/**
 * Writes only what changed since `previous`.
 *
 * Passing `previous` as `null` writes every file, which is what a first save or a
 * freshly loaded project needs. Returns the snapshot the caller should hold for
 * the next call, plus whether the transaction committed: on failure the
 * previous snapshot is returned with `persisted: false` so pending changes stay
 * retryable and no caller can mistake the outcome for a successful save.
 */
export interface SaveProjectFilesResult {
  snapshot: FileSnapshot;
  persisted: boolean;
  /** Paths modified/created/deleted by another tab since `previous`. */
  conflicts?: string[];
  /** True when the owning project record no longer exists (e.g. deleted in another tab). */
  projectMissing?: boolean;
}

/**
 * Per-tab record of the last content committed by THIS browser tab for each
 * `[projectId, path]` (`null` denotes a deletion committed by this tab).
 *
 * Prevents false self-conflicts when `App.tsx` autosave and `VSCodeMode` manual
 * Ctrl+S share the same tab while holding slightly different snapshot baselines,
 * without weakening cross-tab conflict detection (each tab has its own module map).
 */
const lastCommittedByThisTab = new Map<string, Map<string, string | null>>();

const getTabCommitted = (projectId: string, path: string): { known: boolean; value: string | null } => {
  const projMap = lastCommittedByThisTab.get(projectId);
  if (!projMap || !projMap.has(path)) return { known: false, value: null };
  return { known: true, value: projMap.get(path) ?? null };
};

const recordTabCommit = (
  projectId: string,
  changed: ProjectFile[],
  removed: string[],
): void => {
  let projMap = lastCommittedByThisTab.get(projectId);
  if (!projMap) {
    projMap = new Map<string, string | null>();
    lastCommittedByThisTab.set(projectId, projMap);
  }
  for (const file of changed) projMap.set(file.path, file.content);
  for (const path of removed) projMap.set(path, null);
};

export const saveProjectFiles = (
  projectId: string,
  files: ProjectFile[],
  previous: FileSnapshot | null = null,
  options?: { force?: boolean },
): Promise<SaveProjectFilesResult> => {
  if (isGuestProjectId(projectId)) {
    return Promise.resolve({ snapshot: previous ?? snapshotOf(files), persisted: false });
  }
  const isDiff = Boolean(previous);
  const changed = files.filter(
    (file) => !isDiff || previous!.get(file.path) !== file.content,
  );
  const currentPaths = new Set(files.map((file) => file.path));
  const removed = !isDiff ? [] : [...previous!.keys()].filter((path) => !currentPaths.has(path));
  const next = snapshotOf(files);

  // Nothing to do — avoids opening a transaction on every debounce tick when the
  // user is reading rather than typing.
  if (changed.length === 0 && removed.length === 0) {
    return Promise.resolve({ snapshot: next, persisted: true });
  }

  return enqueue(() =>
    withTransaction<{ status: 'ok' } | { status: 'missing' } | { status: 'conflict'; conflicts: string[] }>(
      [PROJECTS_STORE, FILES_STORE],
      'readwrite',
      async (transaction) => {
        /*
         * Verify the owning project record still exists BEFORE mutating files.
         * Prevents a stale tab from resurrecting orphan projectFiles rows after
         * another tab deleted the project.
         */
        const projects = transaction.objectStore(PROJECTS_STORE);
        const record = await awaitRequest(
          projects.get(projectId) as IDBRequest<ProjectRecord | undefined>,
        );
        if (!record) {
          return { status: 'missing' };
        }

        const fileStore = transaction.objectStore(FILES_STORE);

        // Optimistic multi-tab conflict detection: refuse to silently overwrite
        // files that another tab modified, created, or deleted since `previous`.
        if (isDiff && !options?.force) {
          const conflicts: string[] = [];
          for (const file of changed) {
            const existing = await awaitRequest(
              fileStore.get([projectId, file.path]) as IDBRequest<StoredFile | undefined>,
            );
            const expected = previous!.get(file.path);
            const tabLocal = getTabCommitted(projectId, file.path);
            const existingVal = existing?.content ?? null;
            const matchesTabLocal = tabLocal.known && tabLocal.value === existingVal;
            if (expected === undefined) {
              if (existing && existing.content !== file.content && !matchesTabLocal) {
                conflicts.push(file.path);
              }
            } else if ((!existing || existing.content !== expected) && !matchesTabLocal) {
              conflicts.push(file.path);
            }
          }
          for (const path of removed) {
            const existing = await awaitRequest(
              fileStore.get([projectId, path]) as IDBRequest<StoredFile | undefined>,
            );
            const expected = previous!.get(path);
            const tabLocal = getTabCommitted(projectId, path);
            const existingVal = existing?.content ?? null;
            const matchesTabLocal = tabLocal.known && tabLocal.value === existingVal;
            if (existing && existing.content !== expected && !matchesTabLocal) {
              conflicts.push(path);
            }
          }
          if (conflicts.length > 0) {
            return { status: 'conflict', conflicts };
          }
        }

        for (const file of changed) {
          const stored: StoredFile = { ...file, projectId };
          fileStore.put(stored);
        }
        for (const path of removed) {
          fileStore.delete([projectId, path]);
        }

        // Compute true persisted count so concurrent distinct-file edits keep fileCount accurate.
        const countReq = fileStore.index(PROJECT_ID_INDEX).count(projectId);
        const actualCount = await awaitRequest(countReq as IDBRequest<number>);
        if (record.fileCount !== actualCount) {
          projects.put({ ...record, fileCount: actualCount });
        }
        return { status: 'ok' };
      },
    ),
  ).then((res) => {
    if (!res) {
      return { snapshot: previous ?? next, persisted: false };
    }
    if (res.status === 'missing') {
      return { snapshot: previous ?? next, persisted: false, projectMissing: true };
    }
    if (res.status === 'conflict') {
      return { snapshot: previous ?? next, persisted: false, conflicts: res.conflicts };
    }
    recordTabCommit(projectId, changed, removed);
    return { snapshot: next, persisted: true };
  });
};

/** Patches a project's metadata, leaving its files alone.
 *
 * The patch is allowlisted at runtime: `id`, `createdAt` and the derived
 * `fileCount` are internally controlled and can never be overwritten through
 * this entry point, even via an untyped caller. Legitimate updates (name,
 * last-opened, editor preference, project type, entry) pass through, with
 * enum fields re-sanitized the same way creation does.
 */
export const updateProject = (
  id: string,
  patch: Partial<Pick<ProjectRecord, 'name' | 'lastOpenedAt' | 'editorStyle' | 'projectType' | 'entry' | 'externalLibraries'>>,
): Promise<ProjectRecord | null> => {
  if (isGuestProjectId(id)) return Promise.resolve(null);
  return enqueue(() =>
    withTransaction<ProjectRecord | null>(
      [PROJECTS_STORE],
      'readwrite',
      async (transaction) => {
        const projects = transaction.objectStore(PROJECTS_STORE);
        const record = await awaitRequest(
          projects.get(id) as IDBRequest<ProjectRecord | undefined>,
        );
        if (!record) return null;

        const safePatch: Partial<ProjectRecord> = {};
        if (typeof patch.name === 'string') safePatch.name = patch.name;
        if (typeof patch.lastOpenedAt === 'number') safePatch.lastOpenedAt = patch.lastOpenedAt;
        if (typeof patch.entry === 'string') safePatch.entry = patch.entry;
        if (patch.editorStyle !== undefined) {
          safePatch.editorStyle = patch.editorStyle === 'vscode' ? 'vscode' : 'plain';
        }
        if (patch.projectType !== undefined) {
          safePatch.projectType =
            patch.projectType === 'react' || patch.projectType === 'vue'
              ? patch.projectType
              : 'plain';
        }
        if (patch.externalLibraries !== undefined) {
          safePatch.externalLibraries = sanitizeExternalLibraries(patch.externalLibraries);
        }

        const updated: ProjectRecord = { ...record, ...safePatch };
        projects.put(updated);
        return updated;
      },
    ),
  );
};

/** Marks a project as just opened, which is what orders the dashboard list. */
export const touchProject = (id: string): Promise<ProjectRecord | null> =>
  updateProject(id, { lastOpenedAt: Date.now() });

/**
 * Removes a project and every file belonging to it.
 *
 * Both stores in one transaction: a half-deleted project would leave file records
 * that nothing can ever reach or clean up.
 *
 * The active-project pointer (`gb-coder-active-project-id`) is cleared only
 * after the delete transaction has committed, and only when it still names
 * this project. A failed or aborted transaction resolves `null` and preserves
 * the pointer; a pointer naming any other project is left untouched.
 */
export const deleteProject = (id: string): Promise<boolean> =>
  enqueue(() =>
    withTransaction<boolean>([PROJECTS_STORE, FILES_STORE], 'readwrite', async (transaction) => {
      transaction.objectStore(PROJECTS_STORE).delete(id);

      const index = transaction.objectStore(FILES_STORE).index(PROJECT_ID_INDEX);
      const keys = await awaitRequest(index.getAllKeys(id) as IDBRequest<IDBValidKey[]>);
      const files = transaction.objectStore(FILES_STORE);
      for (const key of keys) files.delete(key);
      return true;
    }),
  ).then(async (res) => {
    // withTransaction resolves its work value (true) on commit and null
    // on any failure — never treat failure as a successful deletion.
    if (res !== null) {
      lastCommittedByThisTab.delete(id);
      if (readActiveProjectId() === id) writeActiveProjectId(null);
      await removeProjectFromAllCollections(id).catch(() => 0);
      notifyProjectsUpdated();
      return true;
    }
    return false;
  });

/**
 * Suggests the next default name, e.g. `Untitled Project 3`.
 *
 * Counts from the highest existing number rather than the project total, so
 * deleting "Untitled Project 2" does not make the next one collide with an
 * "Untitled Project 3" that is still there.
 */
export const suggestProjectName = (existing: ProjectRecord[]): string => {
  const used = existing
    .map((project) => /^Untitled Project (\d+)$/.exec(project.name)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number);

  const next = used.length === 0 ? 1 : Math.max(...used) + 1;
  return `Untitled Project ${next}`;
};

/**
 * Updates a project's persisted editor style preference ('plain' or 'vscode')
 * atomically in IndexedDB without modifying files or other metadata.
 */
export const updateProjectEditorPreference = (
  id: string,
  editorStyle: EditorStyle | string,
): Promise<ProjectRecord | null> => {
  const sanitized: EditorStyle = editorStyle === 'vscode' ? 'vscode' : 'plain';
  return updateProject(id, { editorStyle: sanitized });
};

/**
 * Atomically persists converted workspace files and flips `editorStyle` to `'vscode'`
 * inside one IndexedDB transaction, preserving original project ID, name, timestamps,
 * `projectType`, `entry`, and any non-conflicting existing files.
 */
export const migrateProjectRecordToVSCode = (
  id: string,
  convertedFiles: ProjectFile[],
): Promise<ProjectRecord | null> =>
  enqueue(() =>
    withTransaction<ProjectRecord | null>(
      [PROJECTS_STORE, FILES_STORE],
      'readwrite',
      async (transaction) => {
        const projects = transaction.objectStore(PROJECTS_STORE);
        const record = await awaitRequest(
          projects.get(id) as IDBRequest<ProjectRecord | undefined>,
        );
        if (!record) return null;

        const fileStore = transaction.objectStore(FILES_STORE);
        const index = fileStore.index(PROJECT_ID_INDEX);
        const existingStored = await awaitRequest(
          index.getAll(id) as IDBRequest<StoredFile[]>,
        );
        const existingPaths = new Set(existingStored.map((f) => f.path));

        for (const file of convertedFiles) {
          const stored: StoredFile = { ...file, projectId: id };
          fileStore.put(stored);
          existingPaths.add(file.path);
        }

        const updated: ProjectRecord = {
          ...record,
          editorStyle: 'vscode',
          fileCount: existingPaths.size,
        };
        projects.put(updated);
        return updated;
      },
    ),
  ).then((res) => {
    if (res) notifyProjectsUpdated();
    return res;
  });

/**
 * Duplicates an existing project under a fresh UUID, copying all its files
 * and preserving its editorStyle, projectType, and other metadata.
 *
 * The read of the original record, the read of its files, and the write of the
 * copy all happen inside ONE readwrite transaction over both stores. A delete
 * racing the duplicate therefore either commits first (the duplicate then
 * sees nothing and creates nothing) or lands after the copy is complete —
 * never in between, so an incomplete file-less copy can no longer resurrect
 * a deleted project.
 */
export const duplicateProject = (
  id: string,
  newName?: string,
): Promise<ProjectRecord | null> =>
  enqueue(() =>
    withTransaction<ProjectRecord | null>(
      [PROJECTS_STORE, FILES_STORE],
      'readwrite',
      async (transaction) => {
        const projects = transaction.objectStore(PROJECTS_STORE);
        const original = await awaitRequest(
          projects.get(id) as IDBRequest<ProjectRecord | undefined>,
        );
        // Deleted (or never existed) before our turn: create nothing.
        if (!original) return null;

        const index = transaction.objectStore(FILES_STORE).index(PROJECT_ID_INDEX);
        const stored = await awaitRequest(
          index.getAll(id) as IDBRequest<StoredFile[]>,
        );

        // Synchronous ID generation only — no async gap may separate the
        // reads above from the writes below, or the transaction goes idle.
        const newId = createId();
        const now = Date.now();
        const duplicatedRecord: ProjectRecord = {
          ...original,
          id: newId,
          name: newName || `${original.name} (Copy)`,
          createdAt: now,
          lastOpenedAt: now,
          fileCount: stored.length,
          editorStyle: original.editorStyle === 'vscode' ? 'vscode' : 'plain',
          projectType:
            original.projectType === 'react' || original.projectType === 'vue'
              ? original.projectType
              : 'plain',
          ...(original.externalLibraries !== undefined
            ? {
                externalLibraries: sanitizeExternalLibraries(original.externalLibraries).map(
                  (lib) => ({ ...lib }),
                ),
              }
            : {}),
          ...(original.folders !== undefined
            ? { folders: sanitizeFolderPaths(original.folders) }
            : {}),
        };
        projects.put(duplicatedRecord);
        const files = transaction.objectStore(FILES_STORE);
        for (const file of stored) {
          files.put({ ...file, projectId: newId });
        }
        return duplicatedRecord;
      },
    ),
  ).then((record) => {
    if (record) notifyProjectsUpdated();
    return record ?? null;
  });

/**
 * Dispatches a projects-updated event across the window so all listeners refresh.
 */
export const notifyProjectsUpdated = (): void => {
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('gb-coder:projects-updated'));
    } catch {
      // Ignored in non-window / test environments
    }
  }
};

/**
 * Validates a project name.
 */
export const validateProjectName = (
  name: string,
  existingProjects: ProjectRecord[] = [],
  currentProjectId?: string,
): { valid: boolean; error?: string; isDuplicate?: boolean } => {
  const trimmed = (name ?? '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Project name cannot be empty.' };
  }
  if (trimmed.length > 100) {
    return { valid: false, error: 'Project name must be 100 characters or fewer.' };
  }
  // Check for ASCII control characters (C0 control codes 0x00-0x1F and 0x7F DEL) without no-control-regex lint error
  const hasControlChar = Array.from(trimmed).some((c) => {
    const code = c.charCodeAt(0);
    return (code >= 0 && code <= 31) || code === 127;
  });
  if (hasControlChar) {
    return { valid: false, error: 'Project name contains invalid control characters.' };
  }
  const isDuplicate = existingProjects.some(
    (p) => p.id !== currentProjectId && p.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (isDuplicate) {
    return { valid: true, isDuplicate: true, error: 'A project with this name already exists.' };
  }
  return { valid: true };
};

/**
 * Safely renames an existing project and notifies listeners.
 */
export const renameProject = async (
  id: string,
  newName: string,
): Promise<ProjectRecord | null> => {
  const trimmed = (newName ?? '').trim();
  if (!trimmed) return null;
  const updated = await updateProject(id, { name: trimmed });
  if (updated) {
    notifyProjectsUpdated();
  }
  return updated;
};


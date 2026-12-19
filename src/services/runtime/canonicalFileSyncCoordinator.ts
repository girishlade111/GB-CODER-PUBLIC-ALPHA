import { isAuthorizedWorkspacePath } from './executionPolicy';
import { RuntimeError } from './contracts';

/**
 * Canonical File Sync Coordinator (MR-05).
 *
 * Maintains a single authoritative in-memory projection of the workspace
 * filesystem per project, synchronized incrementally with mounted runtime
 * projections (WebContainer, Pyodide, PHP, WordPress, jq).
 *
 * Does NOT duplicate IndexedDB project storage: callers attach optional
 * persistence hooks (`onPersistFile` / `onDeleteFile`) to mirror updates into
 * the existing project database.
 */

export type FileEncoding = 'utf-8' | 'base64';

export type FileSyncOrigin = 'editor' | 'canonical' | 'import' | `runtime:${string}`;

export interface CanonicalFileEntry {
  path: string;
  content: string;
  encoding: FileEncoding;
  contentHash: string;
  revision: number;
  updatedAt: number;
  updatedByOrigin: FileSyncOrigin;
  isDirectory?: boolean;
}

export interface FileSyncEvent {
  eventId: string;
  projectId: string;
  type: 'create' | 'write' | 'delete' | 'rename' | 'mkdir' | 'conflict' | 'rollback';
  path: string;
  oldPath?: string;
  revision: number;
  contentHash?: string;
  encoding?: FileEncoding;
  origin: FileSyncOrigin;
  at: number;
}

export interface FileSyncConflict {
  id: string;
  projectId: string;
  path: string;
  baseRevision: number;
  currentRevision: number;
  currentOrigin: FileSyncOrigin;
  incomingOrigin: FileSyncOrigin;
  currentContent: string;
  incomingContent: string;
  encoding: FileEncoding;
  detectedAt: number;
  resolved: boolean;
}

export interface RuntimeMountProjection {
  mountId: string;
  projectId: string;
  engineId: string;
  /** Optional relative subdirectory scope projected to this runtime ('' for root). */
  scopePrefix?: string;
  /** Paths writable back to canonical fs from this runtime (default ['**']). */
  writablePaths?: string[];
  /** Paths strictly read-only for this runtime (e.g. ['node_modules/', 'vendor/']). */
  readOnlyPaths?: string[];
  syncWrite: (relPath: string, content: string, encoding: FileEncoding) => Promise<void>;
  syncDelete: (relPath: string) => Promise<void>;
  syncRename?: (oldRelPath: string, newRelPath: string) => Promise<void>;
}

export interface BatchOperation {
  op: 'write' | 'delete' | 'rename' | 'mkdir';
  path: string;
  content?: string;
  encoding?: FileEncoding;
  newPath?: string;
  expectedRevision?: number;
}

export interface WriteResult {
  ok: boolean;
  entry?: CanonicalFileEntry;
  deduplicated?: boolean;
  conflict?: FileSyncConflict;
  error?: RuntimeError;
}

export interface SyncDiagnostics {
  projectId: string | null;
  workspaceRevision: number;
  fileCount: number;
  mountCount: number;
  queueDepth: number;
  activeConflicts: number;
  deduplicatedWrites: number;
  blockedSecretCount: number;
  blockedTraversalCount: number;
}

export const MAX_SYNC_QUEUE_SIZE = 256;

const SECRET_FILE_PATTERN =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.npmrc|\.yarnrc\.yml|\.pypirc|id_rsa|id_ed25519|credentials\.json|service[-_]?account.*\.json)$/i;
const SECRET_EXT_PATTERN = /\.(?:pem|key|p12|pfx|keystore)$/i;

const DEFAULT_READ_ONLY_PREFIXES = ['node_modules/', '.git/', 'vendor/'];

function normalizePath(rawPath: string): string | null {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  if (!isAuthorizedWorkspacePath(rawPath)) return null;
  const clean = rawPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  return clean || null;
}

function isSecretPath(cleanPath: string): boolean {
  return SECRET_FILE_PATTERN.test(cleanPath) || SECRET_EXT_PATTERN.test(cleanPath);
}

function computeContentHash(content: string, encoding: FileEncoding): string {
  let h = 2166136261;
  const len = content.length;
  for (let i = 0; i < len; i += 1) {
    h ^= content.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${encoding}:${len}:${(h >>> 0).toString(16)}`;
}

function matchesPrefixRule(path: string, rule: string): boolean {
  if (rule === '**' || rule === '*' || rule === '') return true;
  const cleanRule = rule.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleanRule.endsWith('/')) {
    return path.startsWith(cleanRule) || `${path}/` === cleanRule;
  }
  return path === cleanRule || path.startsWith(`${cleanRule}/`);
}

function isPathWritableByMount(path: string, mount: RuntimeMountProjection): boolean {
  const readOnly = mount.readOnlyPaths ?? DEFAULT_READ_ONLY_PREFIXES;
  if (readOnly.some((rule) => matchesPrefixRule(path, rule))) return false;
  const writable = mount.writablePaths ?? ['**'];
  return writable.some((rule) => matchesPrefixRule(path, rule));
}

function projectPathForMount(cleanPath: string, mount: RuntimeMountProjection): string | null {
  const prefix = (mount.scopePrefix ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!prefix) return cleanPath;
  if (cleanPath === prefix) return '';
  if (cleanPath.startsWith(`${prefix}/`)) {
    return cleanPath.slice(prefix.length + 1);
  }
  return null;
}

export interface CanonicalFileSyncOptions {
  onPersistFile?: (projectId: string, entry: CanonicalFileEntry) => Promise<void>;
  onDeleteFile?: (projectId: string, path: string) => Promise<void>;
}

interface ProjectWorkspaceState {
  revision: number;
  files: Map<string, CanonicalFileEntry>;
  mounts: Map<string, RuntimeMountProjection>;
  deduplicatedWrites: number;
  blockedSecretCount: number;
  blockedTraversalCount: number;
  dirtyFlusher?: () => Promise<void>;
}

export class CanonicalFileSyncCoordinator {
  private readonly projects = new Map<string, ProjectWorkspaceState>();
  private readonly conflicts = new Map<string, FileSyncConflict>();
  private readonly listeners = new Set<(event: FileSyncEvent) => void>();
  private readonly inFlightQueue = new Set<Promise<void>>();
  private onPersistFile?: CanonicalFileSyncOptions['onPersistFile'];
  private onDeleteFile?: CanonicalFileSyncOptions['onDeleteFile'];
  private seq = 0;

  constructor(options: CanonicalFileSyncOptions = {}) {
    this.onPersistFile = options.onPersistFile;
    this.onDeleteFile = options.onDeleteFile;
  }

  public setPersistenceHooks(options: CanonicalFileSyncOptions): void {
    this.onPersistFile = options.onPersistFile;
    this.onDeleteFile = options.onDeleteFile;
  }

  public clearPersistenceHooks(): void {
    this.onPersistFile = undefined;
    this.onDeleteFile = undefined;
  }

  private getOrCreateProject(projectId: string): ProjectWorkspaceState {
    let state = this.projects.get(projectId);
    if (!state) {
      state = {
        revision: 0,
        files: new Map(),
        mounts: new Map(),
        deduplicatedWrites: 0,
        blockedSecretCount: 0,
        blockedTraversalCount: 0,
      };
      this.projects.set(projectId, state);
    }
    return state;
  }

  public subscribe(listener: (event: FileSyncEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: Omit<FileSyncEvent, 'eventId' | 'at'>): void {
    const full: FileSyncEvent = {
      ...event,
      eventId: `fse-${++this.seq}`,
      at: Date.now(),
    };
    for (const listener of this.listeners) {
      try {
        listener(full);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  public registerDirtyBufferFlusher(projectId: string, flusher: () => Promise<void>): void {
    this.getOrCreateProject(projectId).dirtyFlusher = flusher;
  }

  public async flushBeforeExecution(projectId: string): Promise<void> {
    const state = this.projects.get(projectId);
    if (state?.dirtyFlusher) {
      await state.dirtyFlusher();
    }
    if (this.inFlightQueue.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightQueue));
    }
  }

  public registerMount(mount: RuntimeMountProjection): void {
    const state = this.getOrCreateProject(mount.projectId);
    state.mounts.set(mount.mountId, mount);
  }

  public unregisterMount(projectId: string, mountId: string): boolean {
    const state = this.projects.get(projectId);
    if (!state) return false;
    return state.mounts.delete(mountId);
  }

  public hydrateProject(
    projectId: string,
    files: Array<{ path: string; content: string; encoding?: FileEncoding }>,
    origin: FileSyncOrigin = 'import',
  ): { loaded: number; blockedSecrets: number; blockedTraversals: number } {
    const state = this.getOrCreateProject(projectId);
    state.files.clear();
    let loaded = 0;
    let blockedSecrets = 0;
    let blockedTraversals = 0;

    for (const file of files) {
      const clean = normalizePath(file.path);
      if (!clean) {
        state.blockedTraversalCount += 1;
        blockedTraversals += 1;
        continue;
      }
      if (isSecretPath(clean)) {
        state.blockedSecretCount += 1;
        blockedSecrets += 1;
        continue;
      }
      const encoding: FileEncoding = file.encoding ?? 'utf-8';
      const contentHash = computeContentHash(file.content, encoding);
      state.revision += 1;
      state.files.set(clean, {
        path: clean,
        content: file.content,
        encoding,
        contentHash,
        revision: state.revision,
        updatedAt: Date.now(),
        updatedByOrigin: origin,
      });
      loaded += 1;
    }

    return { loaded, blockedSecrets, blockedTraversals };
  }

  public readFile(projectId: string, rawPath: string): CanonicalFileEntry | undefined {
    const clean = normalizePath(rawPath);
    if (!clean) return undefined;
    const entry = this.projects.get(projectId)?.files.get(clean);
    return entry ? { ...entry } : undefined;
  }

  public listFiles(projectId: string): CanonicalFileEntry[] {
    const state = this.projects.get(projectId);
    if (!state) return [];
    return Array.from(state.files.values())
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((e) => ({ ...e }));
  }

  public getSnapshot(projectId: string): {
    projectId: string;
    revision: number;
    files: CanonicalFileEntry[];
  } {
    const state = this.projects.get(projectId);
    return {
      projectId,
      revision: state?.revision ?? 0,
      files: this.listFiles(projectId),
    };
  }

  /**
   * Writes a file into the canonical workspace with traversal protection,
   * secret exclusion, mount permission checks, deduplication, optimistic
   * conflict detection, and origin-tagged fan-out (loop-free).
   */
  public async writeFile(input: {
    projectId: string;
    path: string;
    content: string;
    encoding?: FileEncoding;
    origin: FileSyncOrigin;
    expectedRevision?: number;
  }): Promise<WriteResult> {
    if (this.inFlightQueue.size >= MAX_SYNC_QUEUE_SIZE) {
      return {
        ok: false,
        error: new RuntimeError(
          `Sync queue capacity reached (${MAX_SYNC_QUEUE_SIZE}). Retry once pending writes settle.`,
          {
            code: 'EXECUTION_FAILED',
            operation: 'writeFile',
            recoverable: true,
          },
        ),
      };
    }

    const state = this.getOrCreateProject(input.projectId);
    const clean = normalizePath(input.path);
    if (!clean) {
      state.blockedTraversalCount += 1;
      return {
        ok: false,
        error: new RuntimeError(`Unauthorized path rejected: "${input.path}".`, {
          code: 'EXECUTION_DENIED_UNAUTHORIZED_PATH',
          operation: 'writeFile',
          recoverable: false,
        }),
      };
    }

    if (isSecretPath(clean)) {
      state.blockedSecretCount += 1;
      return {
        ok: false,
        error: new RuntimeError(
          `Secret/credential file "${clean}" is blocked from runtime filesystem sync.`,
          {
            code: 'SECRET_EXPOSURE_BLOCKED',
            operation: 'writeFile',
            recoverable: false,
          },
        ),
      };
    }

    // Check writable/read-only permission if write originated from a mounted runtime
    if (input.origin.startsWith('runtime:')) {
      const mountId = input.origin.slice('runtime:'.length);
      const sourceMount = state.mounts.get(mountId);
      if (sourceMount && !isPathWritableByMount(clean, sourceMount)) {
        return {
          ok: false,
          error: new RuntimeError(
            `Runtime mount "${mountId}" cannot write read-only path "${clean}".`,
            {
              code: 'EXECUTION_DENIED_UNAUTHORIZED_PATH',
              runtimeId: sourceMount.engineId,
              operation: 'writeFile',
              recoverable: false,
            },
          ),
        };
      }
    }

    const encoding: FileEncoding = input.encoding ?? 'utf-8';
    const contentHash = computeContentHash(input.content, encoding);
    const existing = state.files.get(clean);

    // Deduplicate identical writes (also breaks echo/sync loops)
    if (existing && existing.contentHash === contentHash && existing.encoding === encoding) {
      state.deduplicatedWrites += 1;
      return { ok: true, entry: { ...existing }, deduplicated: true };
    }

    // Conflict detection: never silently overwrite stale revisions!
    if (
      existing &&
      input.expectedRevision !== undefined &&
      input.expectedRevision !== existing.revision
    ) {
      const conflict: FileSyncConflict = {
        id: `conflict-${++this.seq}`,
        projectId: input.projectId,
        path: clean,
        baseRevision: input.expectedRevision,
        currentRevision: existing.revision,
        currentOrigin: existing.updatedByOrigin,
        incomingOrigin: input.origin,
        currentContent: existing.content,
        incomingContent: input.content,
        encoding,
        detectedAt: Date.now(),
        resolved: false,
      };
      this.conflicts.set(conflict.id, conflict);
      this.emit({
        projectId: input.projectId,
        type: 'conflict',
        path: clean,
        revision: existing.revision,
        origin: input.origin,
      });
      return { ok: false, conflict: { ...conflict } };
    }

    const prevSnapshot = existing ? { ...existing } : undefined;
    const isNew = !existing;
    state.revision += 1;
    const nextEntry: CanonicalFileEntry = {
      path: clean,
      content: input.content,
      encoding,
      contentHash,
      revision: state.revision,
      updatedAt: Date.now(),
      updatedByOrigin: input.origin,
    };

    state.files.set(clean, nextEntry);

    const task = (async () => {
      try {
        if (this.onPersistFile) {
          await this.onPersistFile(input.projectId, { ...nextEntry });
        }

        // Propagate to other mounts in the same project (skip origin mount to prevent loops!)
        for (const mount of state.mounts.values()) {
          if (input.origin === `runtime:${mount.mountId}`) continue;
          const relPath = projectPathForMount(clean, mount);
          if (relPath === null) continue;
          if (!isPathWritableByMount(clean, mount) && mount.readOnlyPaths?.some((r) => matchesPrefixRule(clean, r))) {
            continue;
          }
          await mount.syncWrite(relPath, nextEntry.content, nextEntry.encoding);
        }
      } catch (err) {
        // Atomic rollback on propagation/persistence failure
        if (prevSnapshot) state.files.set(clean, prevSnapshot);
        else state.files.delete(clean);
        this.emit({
          projectId: input.projectId,
          type: 'rollback',
          path: clean,
          revision: state.revision,
          origin: 'canonical',
        });
        throw err;
      }
    })();

    this.inFlightQueue.add(task);
    try {
      await task;
      this.emit({
        projectId: input.projectId,
        type: isNew ? 'create' : 'write',
        path: clean,
        revision: nextEntry.revision,
        contentHash: nextEntry.contentHash,
        encoding: nextEntry.encoding,
        origin: input.origin,
      });
      return { ok: true, entry: { ...nextEntry } };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof RuntimeError
            ? err
            : new RuntimeError(err instanceof Error ? err.message : String(err), {
                code: 'EXECUTION_FAILED',
                operation: 'writeFile',
                recoverable: true,
                cause: err,
              }),
      };
    } finally {
      this.inFlightQueue.delete(task);
    }
  }

  public async ensureDirectory(
    projectId: string,
    rawPath: string,
    origin: FileSyncOrigin,
  ): Promise<WriteResult> {
    const clean = normalizePath(rawPath);
    if (!clean) {
      return {
        ok: false,
        error: new RuntimeError(`Unauthorized directory path rejected: "${rawPath}".`, {
          code: 'EXECUTION_DENIED_UNAUTHORIZED_PATH',
          operation: 'ensureDirectory',
          recoverable: false,
        }),
      };
    }
    const state = this.getOrCreateProject(projectId);
    const existing = state.files.get(clean);
    if (existing?.isDirectory) {
      return { ok: true, entry: { ...existing }, deduplicated: true };
    }
    state.revision += 1;
    const entry: CanonicalFileEntry = {
      path: clean,
      content: '',
      encoding: 'utf-8',
      contentHash: 'dir:0',
      revision: state.revision,
      updatedAt: Date.now(),
      updatedByOrigin: origin,
      isDirectory: true,
    };
    state.files.set(clean, entry);
    this.emit({
      projectId,
      type: 'mkdir',
      path: clean,
      revision: entry.revision,
      origin,
    });
    return { ok: true, entry: { ...entry } };
  }

  public async deleteFile(
    projectId: string,
    rawPath: string,
    origin: FileSyncOrigin,
  ): Promise<{ ok: boolean; error?: RuntimeError }> {
    const state = this.getOrCreateProject(projectId);
    const clean = normalizePath(rawPath);
    if (!clean) {
      state.blockedTraversalCount += 1;
      return {
        ok: false,
        error: new RuntimeError(`Unauthorized delete path rejected: "${rawPath}".`, {
          code: 'EXECUTION_DENIED_UNAUTHORIZED_PATH',
          operation: 'deleteFile',
          recoverable: false,
        }),
      };
    }

    const prev = state.files.get(clean);
    if (!prev) return { ok: true };

    state.files.delete(clean);
    state.revision += 1;

    try {
      if (this.onDeleteFile) {
        await this.onDeleteFile(projectId, clean);
      }
      for (const mount of state.mounts.values()) {
        if (origin === `runtime:${mount.mountId}`) continue;
        const relPath = projectPathForMount(clean, mount);
        if (relPath === null) continue;
        await mount.syncDelete(relPath);
      }
      this.emit({
        projectId,
        type: 'delete',
        path: clean,
        revision: state.revision,
        origin,
      });
      return { ok: true };
    } catch (err) {
      state.files.set(clean, prev);
      this.emit({
        projectId,
        type: 'rollback',
        path: clean,
        revision: state.revision,
        origin: 'canonical',
      });
      return {
        ok: false,
        error: new RuntimeError(err instanceof Error ? err.message : String(err), {
          code: 'EXECUTION_FAILED',
          operation: 'deleteFile',
          recoverable: true,
          cause: err,
        }),
      };
    }
  }

  public async renameFile(
    projectId: string,
    rawOldPath: string,
    rawNewPath: string,
    origin: FileSyncOrigin,
  ): Promise<{ ok: boolean; error?: RuntimeError }> {
    const oldClean = normalizePath(rawOldPath);
    const newClean = normalizePath(rawNewPath);
    if (!oldClean || !newClean) {
      return {
        ok: false,
        error: new RuntimeError(`Unauthorized rename path rejected: "${rawOldPath}" -> "${rawNewPath}".`, {
          code: 'EXECUTION_DENIED_UNAUTHORIZED_PATH',
          operation: 'renameFile',
          recoverable: false,
        }),
      };
    }
    if (isSecretPath(newClean)) {
      return {
        ok: false,
        error: new RuntimeError(`Cannot rename into blocked secret path "${newClean}".`, {
          code: 'SECRET_EXPOSURE_BLOCKED',
          operation: 'renameFile',
          recoverable: false,
        }),
      };
    }

    const state = this.getOrCreateProject(projectId);
    const existing = state.files.get(oldClean);
    if (!existing) {
      return {
        ok: false,
        error: new RuntimeError(`Source file not found: "${oldClean}".`, {
          code: 'EXECUTION_FAILED',
          operation: 'renameFile',
          recoverable: false,
        }),
      };
    }

    state.revision += 1;
    const moved: CanonicalFileEntry = {
      ...existing,
      path: newClean,
      revision: state.revision,
      updatedAt: Date.now(),
      updatedByOrigin: origin,
    };

    state.files.delete(oldClean);
    state.files.set(newClean, moved);

    try {
      for (const mount of state.mounts.values()) {
        if (origin === `runtime:${mount.mountId}`) continue;
        const oldRel = projectPathForMount(oldClean, mount);
        const newRel = projectPathForMount(newClean, mount);
        if (oldRel === null || newRel === null) continue;
        if (mount.syncRename) {
          await mount.syncRename(oldRel, newRel);
        } else {
          await mount.syncWrite(newRel, moved.content, moved.encoding);
          await mount.syncDelete(oldRel);
        }
      }
      this.emit({
        projectId,
        type: 'rename',
        path: newClean,
        oldPath: oldClean,
        revision: state.revision,
        origin,
      });
      return { ok: true };
    } catch (err) {
      // Rollback rename on failure
      state.files.delete(newClean);
      state.files.set(oldClean, existing);
      this.emit({
        projectId,
        type: 'rollback',
        path: oldClean,
        revision: state.revision,
        origin: 'canonical',
      });
      return {
        ok: false,
        error: new RuntimeError(err instanceof Error ? err.message : String(err), {
          code: 'EXECUTION_FAILED',
          operation: 'renameFile',
          recoverable: true,
          cause: err,
        }),
      };
    }
  }

  /**
   * Executes a batch of mutations atomically: snapshots pre-batch state and
   * rolls back the entire canonical map if any operation fails.
   */
  public async applyBatch(
    projectId: string,
    operations: BatchOperation[],
    origin: FileSyncOrigin,
  ): Promise<{ ok: boolean; error?: RuntimeError }> {
    const state = this.getOrCreateProject(projectId);
    const snapshot = new Map(
      Array.from(state.files.entries(), ([k, v]) => [k, { ...v }]),
    );
    const snapshotRev = state.revision;

    for (const item of operations) {
      let ok = true;
      let err: RuntimeError | undefined;

      if (item.op === 'write') {
        const res = await this.writeFile({
          projectId,
          path: item.path,
          content: item.content ?? '',
          encoding: item.encoding,
          origin,
          expectedRevision: item.expectedRevision,
        });
        ok = res.ok;
        err = res.error ?? (res.conflict ? new RuntimeError(`Conflict on "${item.path}".`, { code: 'EXECUTION_FAILED', operation: 'applyBatch', recoverable: true }) : undefined);
      } else if (item.op === 'delete') {
        const res = await this.deleteFile(projectId, item.path, origin);
        ok = res.ok;
        err = res.error;
      } else if (item.op === 'rename') {
        const res = await this.renameFile(projectId, item.path, item.newPath ?? '', origin);
        ok = res.ok;
        err = res.error;
      } else if (item.op === 'mkdir') {
        const res = await this.ensureDirectory(projectId, item.path, origin);
        ok = res.ok;
        err = res.error;
      }

      if (!ok) {
        state.files = snapshot;
        state.revision = snapshotRev;
        this.emit({
          projectId,
          type: 'rollback',
          path: item.path,
          revision: snapshotRev,
          origin: 'canonical',
        });
        return { ok: false, error: err };
      }
    }

    return { ok: true };
  }

  public getConflicts(projectId?: string): FileSyncConflict[] {
    const all = Array.from(this.conflicts.values()).filter((c) => !c.resolved);
    const filtered = projectId ? all.filter((c) => c.projectId === projectId) : all;
    return filtered.map((c) => ({ ...c }));
  }

  public async resolveConflict(
    conflictId: string,
    strategy: 'keep-canonical' | 'accept-incoming' | 'manual',
    manualContent?: string,
  ): Promise<WriteResult> {
    const conflict = this.conflicts.get(conflictId);
    if (!conflict) {
      return {
        ok: false,
        error: new RuntimeError(`Conflict "${conflictId}" not found.`, {
          code: 'EXECUTION_FAILED',
          operation: 'resolveConflict',
          recoverable: false,
        }),
      };
    }

    conflict.resolved = true;
    if (strategy === 'keep-canonical') {
      const current = this.readFile(conflict.projectId, conflict.path);
      return { ok: true, entry: current };
    }

    const content = strategy === 'accept-incoming' ? conflict.incomingContent : (manualContent ?? '');
    return this.writeFile({
      projectId: conflict.projectId,
      path: conflict.path,
      content,
      encoding: conflict.encoding,
      origin: 'editor',
    });
  }

  public getDiagnostics(projectId?: string): SyncDiagnostics {
    const state = projectId ? this.projects.get(projectId) : undefined;
    return {
      projectId: projectId ?? null,
      workspaceRevision: state?.revision ?? 0,
      fileCount: state?.files.size ?? 0,
      mountCount: state?.mounts.size ?? 0,
      queueDepth: this.inFlightQueue.size,
      activeConflicts: this.getConflicts(projectId).length,
      deduplicatedWrites: state?.deduplicatedWrites ?? 0,
      blockedSecretCount: state?.blockedSecretCount ?? 0,
      blockedTraversalCount: state?.blockedTraversalCount ?? 0,
    };
  }

  public clearProject(projectId: string): void {
    this.projects.delete(projectId);
    for (const [id, c] of this.conflicts.entries()) {
      if (c.projectId === projectId) this.conflicts.delete(id);
    }
  }

  public clearAll(): void {
    this.projects.clear();
    this.conflicts.clear();
  }
}

export const canonicalFileSyncCoordinator = new CanonicalFileSyncCoordinator();

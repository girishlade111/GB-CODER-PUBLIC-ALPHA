/**
 * Safe Local Folder Editing service (#102).
 *
 * Uses the browser File System Access API (`showDirectoryPicker`) strictly on
 * explicit user action. Handles stay strictly in memory (never persisted for
 * guest sessions, cleared on disconnect or termination, never auto-requesting
 * write permission on page load).
 *
 * Before writing or renaming:
 * - Validates session identity and granted readwrite permission.
 * - Verifies target path stays inside the granted directory scope.
 * - Re-reads disk content to detect external modifications/deletions and
 *   refuses silent overwrite.
 * - Aborts partial writable streams on error so disk files are not truncated.
 *
 * Limitation: The browser File System Access API cannot provide atomic
 * cross-application locks or rename transactions across external processes.
 */

export const MAX_LOCAL_FOLDER_FILES = 200;
export const DEFAULT_SKIP_DIRS = ['node_modules', '.git', 'dist', 'build', '.next', '.cache'] as const;
const SUPPORTED_TEXT_EXT = new Set([
  'html', 'htm', 'css', 'scss', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'tsx',
  'vue', 'json', 'md', 'mdx', 'svg', 'txt', 'xml', 'yml', 'yaml', 'py', 'sql',
]);

export type FolderPermissionMode = 'readwrite' | 'read' | 'prompt' | 'denied';
export type FileSaveStatus = 'saved' | 'conflict' | 'error' | 'read-only';

export interface MinimalFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<{ lastModified: number; size: number; text: () => Promise<string> }>;
  createWritable: () => Promise<{
    write: (data: string) => Promise<void>;
    close: () => Promise<void>;
    abort?: () => Promise<void>;
  }>;
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface MinimalDirHandle {
  kind: 'directory';
  name: string;
  values: () => AsyncIterable<MinimalFileHandle | MinimalDirHandle>;
  getDirectoryHandle?: (name: string, opts?: { create?: boolean }) => Promise<MinimalDirHandle>;
  getFileHandle?: (name: string, opts?: { create?: boolean }) => Promise<MinimalFileHandle>;
  removeEntry?: (name: string) => Promise<void>;
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface LocalFolderFileSnapshot {
  path: string;
  handle: MinimalFileHandle;
  baselineLastModified: number;
  baselineHash: string;
  lastSaveStatus?: FileSaveStatus;
  lastSaveError?: string;
}

export interface LocalFolderSession {
  projectId: string;
  folderName: string;
  dirHandle: MinimalDirHandle;
  connectedAt: number;
  lastScannedAt: number;
  permissionRevoked: boolean;
  permissionMode: FolderPermissionMode;
  extraSkipDirs: string[];
  skippedErrors: Array<{ path: string; error: string }>;
  files: Map<string, LocalFolderFileSnapshot>;
}

export interface ExternalChangeItem {
  path: string;
  status: 'modified-externally' | 'deleted-externally' | 'permission-revoked' | 'read-error';
  diskLastModified?: number;
  externalContent?: string;
  error?: string;
}

export interface LocalWriteResult {
  ok: boolean;
  conflict?: boolean;
  deleted?: boolean;
  revoked?: boolean;
  readOnly?: boolean;
  externalContent?: string;
  error?: string;
}

const sessions = new Map<string, LocalFolderSession>();

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

function quickHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

export function isSafeRelativeFolderPath(relPath: string): boolean {
  if (!relPath || typeof relPath !== 'string') return false;
  if (relPath.startsWith('/') || relPath.includes('\\') || /^[A-Za-z]:/.test(relPath)) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(relPath)) return false;
  const parts = relPath.split('/');
  return parts.every((p) => p.length > 0 && p !== '.' && p !== '..' && !p.endsWith(' ') && !p.endsWith('.'));
}

export function getLocalFolderSession(projectId: string): LocalFolderSession | null {
  return sessions.get(projectId) ?? null;
}

export function disconnectLocalFolder(projectId: string): void {
  sessions.delete(projectId);
}

export function clearGuestLocalFolder(projectId: string): void {
  sessions.delete(projectId);
}

function buildSkipSet(extraSkipDirs: string[] = []): Set<string> {
  const set = new Set<string>(DEFAULT_SKIP_DIRS);
  for (const d of extraSkipDirs) {
    const clean = d.trim();
    if (clean) set.add(clean);
  }
  return set;
}

async function resolvePermissionMode(handle: MinimalDirHandle | MinimalFileHandle): Promise<FolderPermissionMode> {
  if (!handle.queryPermission) return 'readwrite';
  try {
    const rw = await handle.queryPermission({ mode: 'readwrite' });
    if (rw === 'granted') return 'readwrite';
    const ro = await handle.queryPermission({ mode: 'read' });
    if (ro === 'granted') return 'read';
    return rw === 'denied' ? 'denied' : 'prompt';
  } catch {
    return 'prompt';
  }
}

async function walkDir(
  dir: MinimalDirHandle,
  prefix: string,
  skipSet: Set<string>,
  out: Array<{ path: string; handle: MinimalFileHandle; content: string; lastModified: number }>,
  skippedErrors: Array<{ path: string; error: string }>,
): Promise<void> {
  if (out.length >= MAX_LOCAL_FOLDER_FILES) return;
  for await (const entry of dir.values()) {
    if (out.length >= MAX_LOCAL_FOLDER_FILES) return;
    if (entry.kind === 'directory') {
      if (skipSet.has(entry.name) || entry.name === '.' || entry.name === '..') continue;
      await walkDir(entry, prefix ? `${prefix}/${entry.name}` : entry.name, skipSet, out, skippedErrors);
    } else if (entry.kind === 'file') {
      const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
      if (!SUPPORTED_TEXT_EXT.has(ext)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!isSafeRelativeFolderPath(rel)) continue;
      try {
        const file = await entry.getFile();
        if (file.size > 512 * 1024) continue;
        const content = await file.text();
        out.push({ path: rel, handle: entry, content, lastModified: file.lastModified });
      } catch (err) {
        skippedErrors.push({
          path: rel,
          error: err instanceof Error ? err.message : 'Unable to read file.',
        });
      }
    }
  }
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name || '';
  const msg = (err as { message?: string }).message || '';
  return name === 'NotFoundError' || /not found|could not be found|no such file/i.test(msg);
}

export async function bindLocalDirectoryHandle(
  projectId: string,
  dirHandle: MinimalDirHandle,
  options?: { extraSkipDirs?: string[] },
): Promise<{
  session: LocalFolderSession;
  importedFiles: Array<{ path: string; content: string }>;
}> {
  const extraSkipDirs = options?.extraSkipDirs ?? [];
  const skipSet = buildSkipSet(extraSkipDirs);
  const collected: Array<{ path: string; handle: MinimalFileHandle; content: string; lastModified: number }> = [];
  const skippedErrors: Array<{ path: string; error: string }> = [];
  await walkDir(dirHandle, '', skipSet, collected, skippedErrors);
  const permissionMode = await resolvePermissionMode(dirHandle);
  const files = new Map<string, LocalFolderFileSnapshot>();
  for (const item of collected) {
    files.set(item.path, {
      path: item.path,
      handle: item.handle,
      baselineLastModified: item.lastModified,
      baselineHash: quickHash(item.content),
    });
  }
  const now = Date.now();
  const session: LocalFolderSession = {
    projectId,
    folderName: dirHandle.name || 'local-folder',
    dirHandle,
    connectedAt: now,
    lastScannedAt: now,
    permissionRevoked: permissionMode === 'denied',
    permissionMode,
    extraSkipDirs: [...extraSkipDirs],
    skippedErrors,
    files,
  };
  sessions.set(projectId, session);
  return {
    session,
    importedFiles: collected.map((c) => ({ path: c.path, content: c.content })),
  };
}

export async function connectLocalFolder(
  projectId: string,
  options?: { mode?: 'read' | 'readwrite'; extraSkipDirs?: string[] },
): Promise<{
  ok: boolean;
  session?: LocalFolderSession;
  importedFiles?: Array<{ path: string; content: string }>;
  error?: string;
}> {
  if (!isFileSystemAccessSupported()) {
    return {
      ok: false,
      error: 'Direct local folder editing requires the File System Access API (not supported in this browser). Use ZIP import/export fallback.',
    };
  }
  try {
    const picker = (window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<MinimalDirHandle>;
    }).showDirectoryPicker;
    const handle = await picker({ mode: options?.mode ?? 'readwrite' });
    const bound = await bindLocalDirectoryHandle(projectId, handle, {
      extraSkipDirs: options?.extraSkipDirs,
    });
    return { ok: true, session: bound.session, importedFiles: bound.importedFiles };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: /abort|cancel/i.test(msg) ? 'Folder selection cancelled.' : msg };
  }
}

export async function rescanLocalFolder(
  projectId: string,
  extraSkipDirs?: string[],
): Promise<{ ok: boolean; added: string[]; removed: string[]; changes: ExternalChangeItem[]; error?: string }> {
  const session = sessions.get(projectId);
  if (!session) return { ok: false, added: [], removed: [], changes: [], error: 'No connected local folder session.' };
  const nextSkip = extraSkipDirs ?? session.extraSkipDirs;
  const skipSet = buildSkipSet(nextSkip);
  const collected: Array<{ path: string; handle: MinimalFileHandle; content: string; lastModified: number }> = [];
  const skippedErrors: Array<{ path: string; error: string }> = [];
  try {
    await walkDir(session.dirHandle, '', skipSet, collected, skippedErrors);
  } catch (err) {
    session.permissionRevoked = true;
    return {
      ok: false,
      added: [],
      removed: [],
      changes: [],
      error: err instanceof Error ? err.message : 'Unable to scan local folder.',
    };
  }
  const seen = new Set<string>();
  const added: string[] = [];
  const changes: ExternalChangeItem[] = [];
  for (const item of collected) {
    seen.add(item.path);
    const existing = session.files.get(item.path);
    if (!existing) {
      added.push(item.path);
      session.files.set(item.path, {
        path: item.path,
        handle: item.handle,
        baselineLastModified: item.lastModified,
        baselineHash: quickHash(item.content),
      });
    } else {
      existing.handle = item.handle;
      if (quickHash(item.content) !== existing.baselineHash) {
        changes.push({
          path: item.path,
          status: 'modified-externally',
          diskLastModified: item.lastModified,
          externalContent: item.content,
        });
      }
    }
  }
  const removed: string[] = [];
  for (const oldPath of Array.from(session.files.keys())) {
    if (!seen.has(oldPath)) {
      removed.push(oldPath);
      changes.push({ path: oldPath, status: 'deleted-externally', error: 'File was deleted or moved outside GB Coder.' });
    }
  }
  session.extraSkipDirs = [...nextSkip];
  session.skippedErrors = skippedErrors;
  session.lastScannedAt = Date.now();
  session.permissionMode = await resolvePermissionMode(session.dirHandle);
  session.permissionRevoked = session.permissionMode === 'denied';
  return { ok: true, added, removed, changes };
}

export async function detectExternalChanges(projectId: string): Promise<ExternalChangeItem[]> {
  const session = sessions.get(projectId);
  if (!session) return [];
  const findings: ExternalChangeItem[] = [];

  for (const snap of session.files.values()) {
    try {
      if (snap.handle.queryPermission) {
        const p = await snap.handle.queryPermission({ mode: 'read' });
        if (p !== 'granted') {
          session.permissionRevoked = true;
          session.permissionMode = p === 'denied' ? 'denied' : 'prompt';
          findings.push({ path: snap.path, status: 'permission-revoked', error: 'Read permission revoked.' });
          continue;
        }
      }
      const f = await snap.handle.getFile();
      const text = await f.text();
      if (quickHash(text) !== snap.baselineHash) {
        findings.push({
          path: snap.path,
          status: 'modified-externally',
          diskLastModified: f.lastModified,
          externalContent: text,
        });
      }
    } catch (err) {
      if (isNotFoundError(err)) {
        findings.push({
          path: snap.path,
          status: 'deleted-externally',
          error: 'File was deleted or renamed outside GB Coder.',
        });
      } else {
        findings.push({
          path: snap.path,
          status: 'read-error',
          error: err instanceof Error ? err.message : 'Unable to read file from disk.',
        });
      }
    }
  }
  return findings;
}

export function acknowledgeDiskBaseline(projectId: string, path: string, diskContent: string): void {
  const session = sessions.get(projectId);
  const snap = session?.files.get(path);
  if (!snap) return;
  snap.baselineHash = quickHash(diskContent);
  snap.baselineLastModified = Date.now();
  snap.lastSaveStatus = 'saved';
  snap.lastSaveError = undefined;
}

export async function writeFileToLocalFolder(params: {
  projectId: string;
  path: string;
  content: string;
  forceOverwrite?: boolean;
}): Promise<LocalWriteResult> {
  const session = sessions.get(params.projectId);
  if (!session) return { ok: false, error: 'No local folder is connected for this project.' };
  if (!isSafeRelativeFolderPath(params.path)) {
    return { ok: false, error: 'Refused write outside granted directory scope.' };
  }
  const snap = session.files.get(params.path);
  if (!snap) {
    return { ok: false, error: `File "${params.path}" is not tracked inside the connected folder scope.` };
  }

  try {
    if (snap.handle.queryPermission) {
      const perm = await snap.handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        const ro = await snap.handle.queryPermission({ mode: 'read' });
        session.permissionMode = ro === 'granted' ? 'read' : perm === 'denied' ? 'denied' : 'prompt';
        session.permissionRevoked = ro !== 'granted';
        snap.lastSaveStatus = ro === 'granted' ? 'read-only' : 'error';
        snap.lastSaveError = 'Write permission not granted.';
        return {
          ok: false,
          revoked: ro !== 'granted',
          readOnly: ro === 'granted',
          error:
            ro === 'granted'
              ? 'Folder is connected in read-only mode. Request write permission or export ZIP.'
              : 'Folder write permission was revoked. Unsaved editor buffers were preserved. Reauthorize or export ZIP.',
        };
      }
    }

    let diskText: string;
    try {
      const diskFile = await snap.handle.getFile();
      diskText = await diskFile.text();
    } catch (err) {
      if (isNotFoundError(err)) {
        snap.lastSaveStatus = 'conflict';
        snap.lastSaveError = 'File deleted externally.';
        return {
          ok: false,
          conflict: true,
          deleted: true,
          error: `File "${params.path}" was deleted or moved outside GB Coder. Local edits were preserved.`,
        };
      }
      throw err;
    }

    const diskHash = quickHash(diskText);
    if (!params.forceOverwrite && diskHash !== snap.baselineHash) {
      snap.lastSaveStatus = 'conflict';
      snap.lastSaveError = 'External modification detected.';
      return {
        ok: false,
        conflict: true,
        externalContent: diskText,
        error: `External modification detected on "${params.path}". Silent overwrite blocked.`,
      };
    }

    const writable = await snap.handle.createWritable();
    try {
      await writable.write(params.content);
      await writable.close();
    } catch (writeErr) {
      try {
        await writable.abort?.();
      } catch {
        // ignore abort cleanup failure
      }
      throw writeErr;
    }

    snap.baselineHash = quickHash(params.content);
    snap.baselineLastModified = Date.now();
    snap.lastSaveStatus = 'saved';
    snap.lastSaveError = undefined;
    session.permissionRevoked = false;
    session.permissionMode = 'readwrite';
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const revoked = /notallowed|permission|denied/i.test(msg);
    if (revoked) {
      session.permissionRevoked = true;
      session.permissionMode = 'denied';
    }
    snap.lastSaveStatus = 'error';
    snap.lastSaveError = msg;
    return {
      ok: false,
      revoked,
      error: revoked
        ? 'Write blocked because folder permission was revoked. Unsaved buffers preserved.'
        : msg,
    };
  }
}

async function resolveParentDir(
  root: MinimalDirHandle,
  relPath: string,
  create: boolean,
): Promise<{ parent: MinimalDirHandle; name: string } | null> {
  const parts = relPath.split('/');
  const name = parts.pop()!;
  let cur = root;
  for (const dirName of parts) {
    if (!cur.getDirectoryHandle) return null;
    cur = await cur.getDirectoryHandle(dirName, { create });
  }
  return { parent: cur, name };
}

export async function createFileInLocalFolder(params: {
  projectId: string;
  path: string;
  content: string;
}): Promise<LocalWriteResult> {
  const session = sessions.get(params.projectId);
  if (!session) return { ok: false, error: 'No local folder is connected for this project.' };
  if (!isSafeRelativeFolderPath(params.path)) {
    return { ok: false, error: 'Refused to create file outside granted directory scope.' };
  }
  if (session.files.has(params.path)) {
    return { ok: false, conflict: true, error: `File "${params.path}" already exists in connected folder.` };
  }
  if (!session.dirHandle.getFileHandle) {
    return { ok: false, error: 'Browser handle does not support creating new files.' };
  }
  if (session.dirHandle.queryPermission) {
    const perm = await session.dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      return { ok: false, readOnly: true, error: 'Write permission required to create files in local folder.' };
    }
  }
  try {
    const resolved = await resolveParentDir(session.dirHandle, params.path, true);
    if (!resolved || !resolved.parent.getFileHandle) {
      return { ok: false, error: 'Nested directory creation is not supported by this folder handle.' };
    }
    const handle = await resolved.parent.getFileHandle(resolved.name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(params.content);
      await writable.close();
    } catch (writeErr) {
      try {
        await writable.abort?.();
      } catch {
        // ignore
      }
      throw writeErr;
    }
    session.files.set(params.path, {
      path: params.path,
      handle,
      baselineLastModified: Date.now(),
      baselineHash: quickHash(params.content),
      lastSaveStatus: 'saved',
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to create local file.' };
  }
}

export async function renameFileInLocalFolder(params: {
  projectId: string;
  oldPath: string;
  newPath: string;
}): Promise<LocalWriteResult> {
  const session = sessions.get(params.projectId);
  if (!session) return { ok: false, error: 'No local folder is connected for this project.' };
  if (!isSafeRelativeFolderPath(params.oldPath) || !isSafeRelativeFolderPath(params.newPath)) {
    return { ok: false, error: 'Refused rename outside granted directory scope.' };
  }
  if (params.oldPath === params.newPath) return { ok: true };
  const snap = session.files.get(params.oldPath);
  if (!snap) return { ok: false, error: `Source "${params.oldPath}" is not tracked in connected folder.` };
  if (session.files.has(params.newPath)) {
    return { ok: false, conflict: true, error: `Target "${params.newPath}" already exists in connected folder.` };
  }
  if (!session.dirHandle.getFileHandle) {
    return { ok: false, error: 'Browser handle does not support renaming files.' };
  }
  if (session.dirHandle.queryPermission) {
    const perm = await session.dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      return { ok: false, readOnly: true, error: 'Write permission required to rename files in local folder.' };
    }
  }
  try {
    const oldFile = await snap.handle.getFile();
    const content = await oldFile.text();
    if (quickHash(content) !== snap.baselineHash) {
      return {
        ok: false,
        conflict: true,
        externalContent: content,
        error: `External modification detected on "${params.oldPath}". Rename blocked to prevent data loss.`,
      };
    }
    const created = await createFileInLocalFolder({
      projectId: params.projectId,
      path: params.newPath,
      content,
    });
    if (!created.ok) return created;

    const oldParent = await resolveParentDir(session.dirHandle, params.oldPath, false);
    if (oldParent?.parent.removeEntry) {
      await oldParent.parent.removeEntry(oldParent.name);
      session.files.delete(params.oldPath);
      return { ok: true };
    }
    return {
      ok: true,
      error: `Copied to "${params.newPath}", but old file "${params.oldPath}" could not be removed automatically.`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Rename failed.' };
  }
}

export async function reauthorizeLocalFolder(projectId: string): Promise<{ ok: boolean; error?: string }> {
  const session = sessions.get(projectId);
  if (!session) return { ok: false, error: 'No connected folder session.' };
  if (!session.dirHandle.requestPermission) {
    return { ok: false, error: 'Browser does not support permission re-request on this handle.' };
  }
  const result = await session.dirHandle.requestPermission({ mode: 'readwrite' });
  if (result === 'granted') {
    session.permissionRevoked = false;
    session.permissionMode = 'readwrite';
    return { ok: true };
  }
  const ro = session.dirHandle.queryPermission
    ? await session.dirHandle.queryPermission({ mode: 'read' }).catch(() => 'prompt')
    : 'prompt';
  session.permissionMode = ro === 'granted' ? 'read' : result === 'denied' ? 'denied' : 'prompt';
  session.permissionRevoked = ro !== 'granted';
  return { ok: false, error: `Permission status: ${result}.` };
}

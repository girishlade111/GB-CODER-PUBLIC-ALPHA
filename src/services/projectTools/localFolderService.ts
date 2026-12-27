/**
 * Safe Local Folder Editing service (#102).
 *
 * Uses the browser File System Access API (`showDirectoryPicker`) strictly on
 * explicit user action. Handles stay strictly in memory (never persisted for
 * guest sessions, cleared on disconnect or termination).
 *
 * Before writing:
 * - Validates session identity and granted readwrite permission.
 * - Verifies target path stays inside the granted directory scope.
 * - Re-reads disk content to detect external modifications and refuses silent
 *   overwrite.
 */

export const MAX_LOCAL_FOLDER_FILES = 200;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache']);
const SUPPORTED_TEXT_EXT = new Set([
  'html', 'htm', 'css', 'scss', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'tsx',
  'vue', 'json', 'md', 'mdx', 'svg', 'txt', 'xml', 'yml', 'yaml', 'py', 'sql',
]);

export interface MinimalFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<{ lastModified: number; size: number; text: () => Promise<string> }>;
  createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface MinimalDirHandle {
  kind: 'directory';
  name: string;
  values: () => AsyncIterable<MinimalFileHandle | MinimalDirHandle>;
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface LocalFolderFileSnapshot {
  path: string;
  handle: MinimalFileHandle;
  baselineLastModified: number;
  baselineHash: string;
}

export interface LocalFolderSession {
  projectId: string;
  folderName: string;
  dirHandle: MinimalDirHandle;
  connectedAt: number;
  permissionRevoked: boolean;
  files: Map<string, LocalFolderFileSnapshot>;
}

export interface ExternalChangeItem {
  path: string;
  status: 'modified-externally' | 'permission-revoked' | 'read-error';
  diskLastModified?: number;
  externalContent?: string;
  error?: string;
}

export interface LocalWriteResult {
  ok: boolean;
  conflict?: boolean;
  revoked?: boolean;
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
  if (!relPath || relPath.startsWith('/') || relPath.includes('\\')) return false;
  const parts = relPath.split('/');
  return parts.every((p) => p.length > 0 && p !== '.' && p !== '..');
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

async function walkDir(
  dir: MinimalDirHandle,
  prefix: string,
  out: Array<{ path: string; handle: MinimalFileHandle; content: string; lastModified: number }>,
): Promise<void> {
  if (out.length >= MAX_LOCAL_FOLDER_FILES) return;
  for await (const entry of dir.values()) {
    if (out.length >= MAX_LOCAL_FOLDER_FILES) return;
    if (entry.kind === 'directory') {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walkDir(entry, prefix ? `${prefix}/${entry.name}` : entry.name, out);
    } else if (entry.kind === 'file') {
      const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
      if (!SUPPORTED_TEXT_EXT.has(ext)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!isSafeRelativeFolderPath(rel)) continue;
      const file = await entry.getFile();
      if (file.size > 512 * 1024) continue;
      const content = await file.text();
      out.push({ path: rel, handle: entry, content, lastModified: file.lastModified });
    }
  }
}

export async function bindLocalDirectoryHandle(
  projectId: string,
  dirHandle: MinimalDirHandle,
): Promise<{
  session: LocalFolderSession;
  importedFiles: Array<{ path: string; content: string }>;
}> {
  const collected: Array<{ path: string; handle: MinimalFileHandle; content: string; lastModified: number }> = [];
  await walkDir(dirHandle, '', collected);
  const files = new Map<string, LocalFolderFileSnapshot>();
  for (const item of collected) {
    files.set(item.path, {
      path: item.path,
      handle: item.handle,
      baselineLastModified: item.lastModified,
      baselineHash: quickHash(item.content),
    });
  }
  const session: LocalFolderSession = {
    projectId,
    folderName: dirHandle.name || 'local-folder',
    dirHandle,
    connectedAt: Date.now(),
    permissionRevoked: false,
    files,
  };
  sessions.set(projectId, session);
  return {
    session,
    importedFiles: collected.map((c) => ({ path: c.path, content: c.content })),
  };
}

export async function connectLocalFolder(projectId: string): Promise<{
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
    const handle = await picker({ mode: 'readwrite' });
    const bound = await bindLocalDirectoryHandle(projectId, handle);
    return { ok: true, session: bound.session, importedFiles: bound.importedFiles };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: /abort|cancel/i.test(msg) ? 'Folder selection cancelled.' : msg };
  }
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
      findings.push({
        path: snap.path,
        status: 'read-error',
        error: err instanceof Error ? err.message : 'Unable to read file from disk.',
      });
    }
  }
  return findings;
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
        session.permissionRevoked = true;
        return {
          ok: false,
          revoked: true,
          error: 'Folder write permission was revoked. Unsaved editor buffers were preserved. Reauthorize or export ZIP.',
        };
      }
    }

    const diskFile = await snap.handle.getFile();
    const diskText = await diskFile.text();
    const diskHash = quickHash(diskText);
    if (!params.forceOverwrite && diskHash !== snap.baselineHash) {
      return {
        ok: false,
        conflict: true,
        externalContent: diskText,
        error: `External modification detected on "${params.path}". Silent overwrite blocked.`,
      };
    }

    const writable = await snap.handle.createWritable();
    await writable.write(params.content);
    await writable.close();

    snap.baselineHash = quickHash(params.content);
    snap.baselineLastModified = Date.now();
    session.permissionRevoked = false;
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const revoked = /notallowed|permission|denied/i.test(msg);
    if (revoked) session.permissionRevoked = true;
    return {
      ok: false,
      revoked,
      error: revoked
        ? 'Write blocked because folder permission was revoked. Unsaved buffers preserved.'
        : msg,
    };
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
    return { ok: true };
  }
  session.permissionRevoked = true;
  return { ok: false, error: `Permission status: ${result}.` };
}

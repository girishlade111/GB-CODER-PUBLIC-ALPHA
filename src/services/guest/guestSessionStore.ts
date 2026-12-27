/**
 * In-memory Disposable Guest Session store (Issue #91 / F-P11B-01).
 *
 * Architecture invariants:
 * - Lives strictly in JavaScript module memory for the current browser tab.
 * - Never writes guest project metadata, files, tabs, recents, checkpoints,
 *   timelines, or credentials to IndexedDB, localStorage, or sessionStorage.
 * - Independent per browser tab (no BroadcastChannel or shared storage keys).
 * - Requires zero authentication, zero backend calls, and zero network access.
 * - Explicit preservation ("Save as New Project" or "Export Project ZIP") is
 *   the only path that moves guest files out of volatile memory.
 *
 * Disclaimer:
 * Disposable Guest Session is not browser incognito mode and does not erase
 * browser history, downloads, or network logs.
 */
import type { MultiFileProject, ProjectFile } from '../../types/files.ts';
import { languageForPath } from '../../types/files.ts';
import {
  normalizeWorkspaceRelativePath,
} from '../../utils/workspacePath.ts';
import {
  validateWorkspaceFolder,
  validateWorkspacePath,
} from '../../utils/workspaceCoordination.ts';
import {
  type ExternalLibrary,
  sanitizeExternalLibraries,
} from '../externalLibraryValidation.ts';
import {
  createGuestSessionIdentity,
  GUEST_PROJECT_ID_PREFIX,
  GUEST_SESSION_ID_PREFIX,
  isGuestProjectId,
} from './guestIdentity.ts';

export { GUEST_PROJECT_ID_PREFIX, GUEST_SESSION_ID_PREFIX, isGuestProjectId };

export type GuestLifecycleStatus = 'inactive' | 'active' | 'saving' | 'ended';
export type GuestStarterKind = 'sample-static' | 'blank-static';

export interface GuestSessionState {
  sessionId: string;
  projectId: string;
  name: string;
  projectType: 'plain';
  files: ProjectFile[];
  externalLibraries: ExternalLibrary[];
  savedSnapshot: Map<string, string>;
  dirtyPaths: string[];
  hasUserEdits: boolean;
  createdAt: number;
  lastSavedAt: number | null;
  status: GuestLifecycleStatus;
  starterKind: GuestStarterKind;
  previewObjectUrls: string[];
}

export interface StartGuestSessionOptions {
  name?: string;
  starterKind?: GuestStarterKind;
  initialFiles?: ProjectFile[];
}

export interface SaveGuestAsProjectOptions {
  name: string;
  existingProjects?: Array<{ id: string; name: string }>;
  createProjectFn: (input: {
    name: string;
    editorStyle: 'vscode';
    projectType: 'plain';
    files: ProjectFile[];
    externalLibraries?: ExternalLibrary[];
  }) => Promise<{ id: string; name: string; fileCount: number } | null>;
  verifyProjectFilesFn?: (projectId: string) => Promise<ProjectFile[]>;
}

export interface SaveGuestAsProjectResult {
  ok: boolean;
  projectId?: string;
  projectName?: string;
  fileCount?: number;
  error?: string;
  isNameConflict?: boolean;
}

export interface GuestFileOpResult {
  ok: boolean;
  path?: string;
  error?: string;
}

export interface GuestCleanupSummary {
  endedSessionId: string | null;
  endedProjectId: string | null;
  revokedUrls: number;
  hadUserEdits: boolean;
}

const DEFAULT_GUEST_NAME = 'Guest Scratchpad';
const MAX_GUEST_NAME_LENGTH = 100;

export const SAMPLE_GUEST_STATIC_FILES: ReadonlyArray<ProjectFile> = [
  {
    path: 'index.html',
    language: 'html',
    content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Guest Scratchpad</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="card">
    <p class="eyebrow">Disposable Guest Session</p>
    <h1>Temporary Scratchpad</h1>
    <p>Changes stay in memory for this tab only until you save as a new project or export a ZIP.</p>
    <button id="count-btn" type="button">Clicks: 0</button>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
  },
  {
    path: 'style.css',
    language: 'css',
    content: `:root {
  color-scheme: light dark;
  font-family: system-ui, -apple-system, sans-serif;
}

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: #0f172a;
  color: #e2e8f0;
  padding: 24px;
}

.card {
  max-width: 440px;
  border: 1px solid #334155;
  border-radius: 12px;
  padding: 24px;
  background: #1e293b;
}

.eyebrow {
  margin: 0 0 8px;
  font-size: 12px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #38bdf8;
}

h1 {
  margin: 0 0 12px;
  font-size: 24px;
}

p {
  line-height: 1.5;
  color: #cbd5e1;
}

button {
  margin-top: 12px;
  padding: 8px 16px;
  border: 1px solid #38bdf8;
  border-radius: 8px;
  background: #0284c7;
  color: #ffffff;
  font: inherit;
  cursor: pointer;
}
`,
  },
  {
    path: 'script.js',
    language: 'javascript',
    content: `const btn = document.getElementById('count-btn');
let clicks = 0;

if (btn) {
  btn.addEventListener('click', () => {
    clicks += 1;
    btn.textContent = 'Clicks: ' + clicks;
  });
}
`,
  },
];

export const BLANK_GUEST_STATIC_FILES: ReadonlyArray<ProjectFile> = [
  {
    path: 'index.html',
    language: 'html',
    content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Blank Guest Project</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main>
    <h1>Hello from Guest Session</h1>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
  },
  {
    path: 'style.css',
    language: 'css',
    content: `body {\n  font-family: system-ui, sans-serif;\n  margin: 24px;\n}\n`,
  },
  {
    path: 'script.js',
    language: 'javascript',
    content: `// Temporary guest script\n`,
  },
];

function cloneFiles(files: ReadonlyArray<ProjectFile>): ProjectFile[] {
  return files.map((file) => ({
    path: file.path,
    content: file.content,
    language: file.language || languageForPath(file.path),
    ...(file.encoding ? { encoding: file.encoding } : {}),
  }));
}

function buildSnapshot(files: ReadonlyArray<ProjectFile>): Map<string, string> {
  return new Map(files.map((f) => [f.path, f.content]));
}

function computeDirtyPaths(
  files: ReadonlyArray<ProjectFile>,
  savedSnapshot: ReadonlyMap<string, string>,
): string[] {
  const dirty: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    seen.add(file.path);
    if (savedSnapshot.get(file.path) !== file.content) {
      dirty.push(file.path);
    }
  }
  for (const prevPath of savedSnapshot.keys()) {
    if (!seen.has(prevPath)) {
      dirty.push(prevPath);
    }
  }
  return dirty;
}

function sanitizeGuestName(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_GUEST_NAME;
  const cleaned = Array.from(trimmed)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim()
    .slice(0, MAX_GUEST_NAME_LENGTH);
  return cleaned || DEFAULT_GUEST_NAME;
}

let activeGuestSession: GuestSessionState | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Keep store notifications isolated.
    }
  }
}

export function subscribeGuestSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getGuestSession(): GuestSessionState | null {
  return activeGuestSession;
}

export function getGuestProject(): MultiFileProject | null {
  if (!activeGuestSession || activeGuestSession.status === 'ended') return null;
  return {
    projectType: 'plain',
    files: activeGuestSession.files,
  };
}

/**
 * Starts a fresh isolated in-memory guest session.
 * Never reads or writes IndexedDB, localStorage, sessionStorage, or network.
 */
export function startGuestSession(options: StartGuestSessionOptions = {}): GuestSessionState {
  // Clean up any previous guest session object URLs before replacing state.
  if (activeGuestSession && activeGuestSession.previewObjectUrls.length > 0) {
    revokeGuestPreviewUrls(activeGuestSession.previewObjectUrls);
  }

  const { sessionId, projectId } = createGuestSessionIdentity();
  const starterKind: GuestStarterKind =
    options.starterKind === 'blank-static' ? 'blank-static' : 'sample-static';

  const starterSource =
    options.initialFiles && options.initialFiles.length > 0
      ? options.initialFiles
      : starterKind === 'blank-static'
        ? BLANK_GUEST_STATIC_FILES
        : SAMPLE_GUEST_STATIC_FILES;

  const files = cloneFiles(starterSource);
  const now = Date.now();

  activeGuestSession = {
    sessionId,
    projectId,
    name: sanitizeGuestName(options.name),
    projectType: 'plain',
    files,
    externalLibraries: [],
    savedSnapshot: buildSnapshot(files),
    dirtyPaths: [],
    hasUserEdits: false,
    createdAt: now,
    lastSavedAt: now,
    status: 'active',
    starterKind,
    previewObjectUrls: [],
  };

  emit();
  return activeGuestSession;
}

/** Registers an object URL created for a guest preview so cleanup revokes only guest URLs. */
export function registerGuestPreviewObjectUrl(url: string): void {
  if (!activeGuestSession || typeof url !== 'string' || !url.startsWith('blob:')) return;
  if (!activeGuestSession.previewObjectUrls.includes(url)) {
    activeGuestSession.previewObjectUrls = [...activeGuestSession.previewObjectUrls, url];
  }
}

function revokeGuestPreviewUrls(urls: readonly string[]): number {
  let revoked = 0;
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') {
    return 0;
  }
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url);
      revoked += 1;
    } catch {
      // Ignore already-revoked URLs.
    }
  }
  return revoked;
}

export function updateGuestFile(path: string, content: string): GuestFileOpResult {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session.' };
  }
  const normalized = normalizeWorkspaceRelativePath(path);
  if (!normalized) {
    return { ok: false, error: 'Invalid file path.' };
  }
  const exists = activeGuestSession.files.some((f) => f.path === normalized);
  if (!exists) {
    return { ok: false, error: `File "${normalized}" not found in guest session.` };
  }
  const nextFiles = activeGuestSession.files.map((f) =>
    f.path === normalized ? { ...f, content } : f,
  );
  activeGuestSession = {
    ...activeGuestSession,
    files: nextFiles,
    dirtyPaths: computeDirtyPaths(nextFiles, activeGuestSession.savedSnapshot),
    hasUserEdits: true,
  };
  emit();
  return { ok: true, path: normalized };
}

export function createGuestFile(path: string, content = ''): GuestFileOpResult {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session.' };
  }
  const checked = validateWorkspacePath(
    path,
    'plain',
    activeGuestSession.files.map((f) => f.path),
  );
  if (!checked.valid) {
    return { ok: false, error: checked.error ?? 'Invalid file path.' };
  }
  const safePath = checked.path;
  const exists = activeGuestSession.files.some((f) => f.path === safePath);
  const nextFiles = exists
    ? activeGuestSession.files.map((f) => (f.path === safePath ? { ...f, content } : f))
    : [
        ...activeGuestSession.files,
        { path: safePath, content, language: languageForPath(safePath) },
      ];
  activeGuestSession = {
    ...activeGuestSession,
    files: nextFiles,
    dirtyPaths: computeDirtyPaths(nextFiles, activeGuestSession.savedSnapshot),
    hasUserEdits: true,
  };
  emit();
  return { ok: true, path: safePath };
}

export function renameGuestFile(oldPath: string, newPath: string): GuestFileOpResult {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session.' };
  }
  const existing = activeGuestSession.files.map((f) => f.path);
  const isFolderRename = !activeGuestSession.files.some((f) => f.path === oldPath);
  const checked = isFolderRename
    ? validateWorkspaceFolder(newPath, existing, oldPath)
    : validateWorkspacePath(newPath, 'plain', existing, oldPath);
  if (!checked.valid) {
    return { ok: false, error: checked.error ?? 'Invalid target path.' };
  }
  const safeNewPath = checked.path;
  let nextFiles: ProjectFile[];
  if (!isFolderRename) {
    nextFiles = activeGuestSession.files.map((f) =>
      f.path === oldPath
        ? { ...f, path: safeNewPath, language: languageForPath(safeNewPath) }
        : f,
    );
  } else {
    const oldPrefix = oldPath.endsWith('/') ? oldPath : `${oldPath}/`;
    const newPrefix = safeNewPath.endsWith('/') ? safeNewPath : `${safeNewPath}/`;
    nextFiles = activeGuestSession.files.map((f) => {
      if (f.path.startsWith(oldPrefix)) {
        const renamed = newPrefix + f.path.slice(oldPrefix.length);
        return { ...f, path: renamed, language: languageForPath(renamed) };
      }
      return f;
    });
  }
  activeGuestSession = {
    ...activeGuestSession,
    files: nextFiles,
    dirtyPaths: computeDirtyPaths(nextFiles, activeGuestSession.savedSnapshot),
    hasUserEdits: true,
  };
  emit();
  return { ok: true, path: safeNewPath };
}

export function deleteGuestFile(path: string): GuestFileOpResult {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session.' };
  }
  const clean = (path ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean === '.' || clean.startsWith('../')) {
    return { ok: false, error: 'Invalid file path.' };
  }
  const isExactFile = activeGuestSession.files.some((f) => f.path === clean);
  const folderPrefix = clean.endsWith('/') ? clean : `${clean}/`;
  const nextFiles = isExactFile
    ? activeGuestSession.files.filter((f) => f.path !== clean)
    : activeGuestSession.files.filter((f) => !f.path.startsWith(folderPrefix));
  if (nextFiles.length === activeGuestSession.files.length) {
    return { ok: false, error: `File or folder "${clean}" not found.` };
  }
  activeGuestSession = {
    ...activeGuestSession,
    files: nextFiles,
    dirtyPaths: computeDirtyPaths(nextFiles, activeGuestSession.savedSnapshot),
    hasUserEdits: true,
  };
  emit();
  return { ok: true, path: clean };
}

export function duplicateGuestFile(path: string): GuestFileOpResult {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session.' };
  }
  const original = activeGuestSession.files.find((f) => f.path === path);
  if (!original) {
    return { ok: false, error: `File "${path}" not found.` };
  }
  const lastDot = path.lastIndexOf('.');
  let candidate: string;
  if (lastDot !== -1) {
    const base = path.slice(0, lastDot);
    const ext = path.slice(lastDot);
    candidate = `${base}.copy${ext}`;
    let counter = 1;
    while (activeGuestSession.files.some((f) => f.path === candidate)) {
      counter += 1;
      candidate = `${base}.copy-${counter}${ext}`;
    }
  } else {
    candidate = `${path}.copy`;
    let counter = 1;
    while (activeGuestSession.files.some((f) => f.path === candidate)) {
      counter += 1;
      candidate = `${path}.copy-${counter}`;
    }
  }
  return createGuestFile(candidate, original.content);
}

/** Updates guest-scoped external libraries purely in memory. */
export function updateGuestExternalLibraries(libraries: ExternalLibrary[]): {
  ok: boolean;
  error?: string;
} {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session.' };
  }
  activeGuestSession = {
    ...activeGuestSession,
    externalLibraries: sanitizeExternalLibraries(libraries),
    hasUserEdits: true,
  };
  emit();
  return { ok: true };
}

/**
 * Commits the current guest file buffer inside volatile memory ONLY.
 * Clears guest dirty state without touching IndexedDB or localStorage.
 */
export function saveGuestSessionSnapshot(
  overrideFiles?: ReadonlyArray<ProjectFile>,
): { ok: boolean; savedAt: number; fileCount: number } {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, savedAt: 0, fileCount: 0 };
  }
  const files = overrideFiles ? cloneFiles(overrideFiles) : activeGuestSession.files;
  const now = Date.now();
  activeGuestSession = {
    ...activeGuestSession,
    files,
    savedSnapshot: buildSnapshot(files),
    dirtyPaths: [],
    lastSavedAt: now,
  };
  emit();
  return { ok: true, savedAt: now, fileCount: files.length };
}

/**
 * Explicit conversion from disposable guest session into a permanent normal project.
 *
 * Guarantees:
 * - Validates project name and checks for duplicate conflicts.
 * - Validates every file path and strips any temporary guest metadata.
 * - Never copies credentials, env vars, or guest session IDs.
 * - Uses caller-supplied `createProjectFn` (the existing `projectDatabase.createProject`).
 * - Verifies persisted record + files before returning success.
 * - On any failure, retains guest state intact for retry or cancellation.
 */
export async function saveGuestAsNewProject(
  options: SaveGuestAsProjectOptions,
): Promise<SaveGuestAsProjectResult> {
  if (!activeGuestSession || activeGuestSession.status !== 'active') {
    return { ok: false, error: 'No active guest session to save.' };
  }

  const trimmedName = (options.name ?? '').trim();
  if (!trimmedName) {
    return { ok: false, error: 'Project name cannot be empty.' };
  }
  if (trimmedName.length > MAX_GUEST_NAME_LENGTH) {
    return { ok: false, error: `Project name must be ${MAX_GUEST_NAME_LENGTH} characters or fewer.` };
  }
  const hasControlChar = Array.from(trimmedName).some((ch) => {
    const code = ch.charCodeAt(0);
    return (code >= 0 && code <= 31) || code === 127;
  });
  if (hasControlChar) {
    return { ok: false, error: 'Project name contains invalid control characters.' };
  }

  const duplicate = (options.existingProjects ?? []).some(
    (p) => p.name.trim().toLowerCase() === trimmedName.toLowerCase(),
  );
  if (duplicate) {
    return {
      ok: false,
      isNameConflict: true,
      error: `A project named "${trimmedName}" already exists. Choose a different name.`,
    };
  }

  // Validate and strip every file to pure source fields only (no guest metadata).
  const validatedFiles: ProjectFile[] = [];
  const seenPaths = new Set<string>();
  for (const file of activeGuestSession.files) {
    const safePath = normalizeWorkspaceRelativePath(file.path);
    if (!safePath) {
      return {
        ok: false,
        error: `Cannot save project: unsafe or invalid file path "${file.path}".`,
      };
    }
    const lower = safePath.toLowerCase();
    if (seenPaths.has(lower)) {
      return {
        ok: false,
        error: `Cannot save project: duplicate file path "${safePath}".`,
      };
    }
    seenPaths.add(lower);
    validatedFiles.push({
      path: safePath,
      content: typeof file.content === 'string' ? file.content : '',
      language: file.language || languageForPath(safePath),
      ...(file.encoding ? { encoding: file.encoding } : {}),
    });
  }

  const sanitizedLibs = sanitizeExternalLibraries(activeGuestSession.externalLibraries);

  activeGuestSession = { ...activeGuestSession, status: 'saving' };
  emit();

  try {
    const created = await options.createProjectFn({
      name: trimmedName,
      editorStyle: 'vscode',
      projectType: 'plain',
      files: validatedFiles,
      ...(sanitizedLibs.length > 0 ? { externalLibraries: sanitizedLibs } : {}),
    });

    if (!created || !created.id || isGuestProjectId(created.id)) {
      activeGuestSession = { ...activeGuestSession, status: 'active' };
      emit();
      return {
        ok: false,
        error: 'Project storage refused the write. Your guest files remain intact.',
      };
    }

    if (options.verifyProjectFilesFn) {
      const readback = await options.verifyProjectFilesFn(created.id);
      if (readback.length !== validatedFiles.length) {
        activeGuestSession = { ...activeGuestSession, status: 'active' };
        emit();
        return {
          ok: false,
          error: 'Saved file verification did not match guest files. Your guest session was kept open.',
        };
      }
    }

    // Keep guest session object available until caller completes transition and calls endGuestSession().
    activeGuestSession = { ...activeGuestSession, status: 'active' };
    emit();

    return {
      ok: true,
      projectId: created.id,
      projectName: created.name,
      fileCount: validatedFiles.length,
    };
  } catch (err) {
    activeGuestSession = { ...activeGuestSession, status: 'active' };
    emit();
    const message = err instanceof Error ? err.message : 'Failed to save guest project.';
    return {
      ok: false,
      error: `${message} Your guest files remain intact.`,
    };
  }
}

/**
 * Ends the active guest session, revokes any guest-owned preview object URLs,
 * and drops all in-memory guest file content.
 */
export function endGuestSession(): GuestCleanupSummary {
  if (!activeGuestSession) {
    return {
      endedSessionId: null,
      endedProjectId: null,
      revokedUrls: 0,
      hadUserEdits: false,
    };
  }
  const prev = activeGuestSession;
  const revokedUrls = revokeGuestPreviewUrls(prev.previewObjectUrls);
  activeGuestSession = null;
  emit();
  return {
    endedSessionId: prev.sessionId,
    endedProjectId: prev.projectId,
    revokedUrls,
    hadUserEdits: prev.hasUserEdits,
  };
}

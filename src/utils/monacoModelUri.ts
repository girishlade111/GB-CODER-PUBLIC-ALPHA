/**
 * Project-scoped Monaco model URI helpers.
 *
 * Ensures identical relative file paths across different open projects
 * (e.g. Project A `index.html` vs Project B `index.html`) ALWAYS map to
 * distinct Monaco models, buffers, undo/redo stacks, and diagnostic markers.
 *
 * Reuses Phase 06 shared workspace-relative path normalization so unsafe
 * traversal segments or control characters cannot escape a project namespace.
 */
import { normalizeWorkspaceRelativePath } from './workspacePath.ts';

export const PROJECT_MODEL_URI_PREFIX = '__gb_projects__';
export const DEFAULT_PROJECT_MODEL_ID = 'default-project';

export interface ParsedProjectModelUri {
  projectId: string;
  path: string;
}

function sanitizeProjectId(projectId?: string | null): string {
  const trimmed = (projectId ?? '').trim();
  if (!trimmed) return DEFAULT_PROJECT_MODEL_ID;
  return encodeURIComponent(trimmed);
}

/**
 * Normalizes a project file path for URI construction.
 * Accepts optional leading `/` (common inside legacy Monaco paths), then
 * delegates to `normalizeWorkspaceRelativePath` for strict safety checks.
 */
export function normalizeModelRelativePath(filePath: string): string {
  const withoutLeadingSlash = (filePath ?? '').replace(/^\/+/, '');
  const safe = normalizeWorkspaceRelativePath(withoutLeadingSlash);
  if (safe) return safe;
  // Fallback preserves non-empty identity without allowing traversal escapes.
  return withoutLeadingSlash
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
}

/**
 * Builds a deterministic, collision-free Monaco model URI string owned by
 * `(projectId, relativePath)`.
 *
 * Uses `file:///__gb_projects__/<encodedProjectId>/<relativePath>` so Monaco
 * language workers (TS/JS/CSS/HTML/JSON) resolve relative imports inside the
 * owning project namespace and never across projects.
 */
export function buildProjectModelUriPath(
  projectId: string | null | undefined,
  filePath: string,
): string {
  const encodedProjectId = sanitizeProjectId(projectId);
  const relative = normalizeModelRelativePath(filePath);
  return `file:///${PROJECT_MODEL_URI_PREFIX}/${encodedProjectId}/${relative}`;
}

/**
 * Parses a Monaco model URI string or `uri.path` back into its owning
 * `{ projectId, path }`, or returns `null` if it is not a project-scoped URI.
 */
export function parseProjectModelUriPath(
  uriOrPath: string | null | undefined,
): ParsedProjectModelUri | null {
  if (!uriOrPath || typeof uriOrPath !== 'string') return null;

  let pathPart = uriOrPath;
  // Strip scheme + optional authority if full URI string was supplied.
  const schemeMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*(.*)$/.exec(pathPart);
  if (schemeMatch) {
    pathPart = schemeMatch[1];
  }

  const trimmed = pathPart.replace(/^\/+/, '');
  const prefix = `${PROJECT_MODEL_URI_PREFIX}/`;
  if (!trimmed.startsWith(prefix)) return null;

  const rest = trimmed.slice(prefix.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) return null;

  const encodedProjectId = rest.slice(0, slashIdx);
  const relativePath = rest.slice(slashIdx + 1);
  if (!relativePath) return null;

  try {
    return {
      projectId: decodeURIComponent(encodedProjectId),
      path: relativePath,
    };
  } catch {
    return {
      projectId: encodedProjectId,
      path: relativePath,
    };
  }
}

/**
 * Checks whether a Monaco model URI or `uri.path` belongs to `projectId`.
 */
export function isModelOwnedByProject(
  uriOrPath: string | null | undefined,
  projectId: string | null | undefined,
): boolean {
  if (!projectId) return false;
  const parsed = parseProjectModelUriPath(uriOrPath);
  return parsed !== null && parsed.projectId === projectId;
}

/**
 * Extracts the project-relative path if owned by `projectId`, else returns `null`.
 */
export function getRelativePathForProjectModel(
  uriOrPath: string | null | undefined,
  projectId: string | null | undefined,
): string | null {
  const parsed = parseProjectModelUriPath(uriOrPath);
  if (!parsed) return null;
  if (projectId && parsed.projectId !== projectId) return null;
  return parsed.path;
}

/**
 * Builds a stable string key for in-memory view-state and echo maps.
 */
export function makeProjectFileKey(
  projectId: string | null | undefined,
  filePath: string,
): string {
  const owner = (projectId ?? '').trim() || DEFAULT_PROJECT_MODEL_ID;
  return `${owner}::${normalizeModelRelativePath(filePath)}`;
}

interface DisposableModelLike {
  uri?: { path?: string; toString?: () => string };
  isDisposed?: () => boolean;
  dispose?: () => void;
}

interface MonacoEditorLike {
  getModel?: () => DisposableModelLike | null;
  setModel?: (model: DisposableModelLike | null) => void;
}

interface MonacoModelsLike {
  editor?: {
    getModels?: () => DisposableModelLike[];
    getEditors?: () => MonacoEditorLike[];
  };
}

/**
 * Detaches any live Monaco editor currently displaying a model owned by `projectId`.
 * Calling this before model disposal prevents in-flight editor/worker RPCs from
 * rejecting with unhandled `Canceled` errors on a disposed model.
 */
export function detachProjectMonacoEditors(
  monaco: MonacoModelsLike | null | undefined,
  projectId: string,
  extraEditor?: MonacoEditorLike | null,
): number {
  const seen = new Set<MonacoEditorLike>();
  const editors: MonacoEditorLike[] = [];
  if (extraEditor) {
    seen.add(extraEditor);
    editors.push(extraEditor);
  }
  const getEditors = monaco?.editor?.getEditors;
  if (typeof getEditors === 'function') {
    try {
      for (const ed of getEditors()) {
        if (ed && !seen.has(ed)) {
          seen.add(ed);
          editors.push(ed);
        }
      }
    } catch {
      // Ignore editor enumeration errors during teardown.
    }
  }

  let detached = 0;
  for (const editor of editors) {
    try {
      const model = editor.getModel?.();
      const uriString = model?.uri?.toString?.() ?? model?.uri?.path ?? '';
      if (model && isModelOwnedByProject(uriString, projectId)) {
        editor.setModel?.(null);
        detached += 1;
      }
    } catch {
      // Editor already disposed or detached.
    }
  }
  return detached;
}

/**
 * Safely disposes all Monaco models owned by `projectId` ONLY.
 * Detaches any live editor viewing those models first and leaves every other
 * open project's models, dirty buffers, and undo stacks untouched.
 */
export function disposeProjectMonacoModels(
  monaco: MonacoModelsLike | null | undefined,
  projectId: string,
  extraEditor?: MonacoEditorLike | null,
): number {
  const getModels = monaco?.editor?.getModels;
  if (typeof getModels !== 'function') return 0;

  detachProjectMonacoEditors(monaco, projectId, extraEditor);

  let disposedCount = 0;
  for (const model of getModels()) {
    const uriString = model.uri?.toString?.() ?? model.uri?.path ?? '';
    if (!isModelOwnedByProject(uriString, projectId)) continue;
    if (model.isDisposed?.()) continue;
    try {
      model.dispose?.();
      disposedCount += 1;
    } catch {
      // Already disposed or detached; continue cleaning remaining models.
    }
  }
  return disposedCount;
}

/**
 * Safely disposes a single Monaco model belonging to `(projectId, filePath)`.
 */
export function disposeFileMonacoModel(
  monaco: MonacoModelsLike | null | undefined,
  projectId: string,
  filePath: string,
): boolean {
  const getModels = monaco?.editor?.getModels;
  if (typeof getModels !== 'function') return false;

  const targetRelative = normalizeModelRelativePath(filePath);
  for (const model of getModels()) {
    const uriString = model.uri?.toString?.() ?? model.uri?.path ?? '';
    const parsed = parseProjectModelUriPath(uriString);
    if (!parsed || parsed.projectId !== projectId) continue;
    if (normalizeModelRelativePath(parsed.path) !== targetRelative) continue;
    if (model.isDisposed?.()) return false;
    try {
      model.dispose?.();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

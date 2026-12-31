/**
 * Pure types and helpers for project-scoped TypeScript semantic navigation
 * (`Go to Implementation` and `Go to Type Definition`).
 *
 * Intentionally free of `typescript` and `monaco-editor` runtime imports so it
 * can be unit-tested directly in Node without affecting the initial bundle.
 */

import {
  buildProjectModelUriPath,
  isModelOwnedByProject,
  normalizeModelRelativePath,
  parseProjectModelUriPath,
} from '../../utils/monacoModelUri.ts';

export type TsNavKind = 'implementation' | 'typeDefinition';

export interface TsNavFileEntry {
  path: string;
  content: string;
}

export interface TsNavFileSnapshot {
  uri: string;
  path: string;
  content: string;
}

export interface TsNavRange {
  uri: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface TsNavQueryRequest {
  type: 'query';
  requestId: number;
  projectId: string;
  kind: TsNavKind;
  targetUri: string;
  offset: number;
  files: TsNavFileSnapshot[];
}

export interface TsNavResetRequest {
  type: 'reset';
  projectId?: string;
}

export type TsNavWorkerRequest = TsNavQueryRequest | TsNavResetRequest;

export interface TsNavWorkerResponse {
  requestId: number;
  projectId: string;
  locations: TsNavRange[];
  error?: string;
}

const TS_NAV_EXTENSIONS = /\.(?:[cm]?[tj]s|[tj]sx|d\.[cm]?ts)$/i;

/** Returns true for files that should be indexed by the TS semantic worker. */
export function isTsNavFilePath(filePath: string): boolean {
  const normalized = normalizeModelRelativePath(filePath);
  if (!normalized) return false;
  if (/(^|\/)node_modules\//i.test(normalized)) return false;
  if (/(^|\/)tsconfig(?:\.[^/]+)?\.json$/i.test(normalized)) return true;
  return TS_NAV_EXTENSIONS.test(normalized);
}

/**
 * Builds a project-scoped virtual file snapshot by combining workspace files
 * with live (possibly unsaved) Monaco model contents strictly owned by `projectId`.
 */
export function buildProjectTsFiles(
  projectId: string,
  workspaceFiles: readonly TsNavFileEntry[],
  liveModelOverlays: readonly { uri: string; content: string }[] = [],
): TsNavFileSnapshot[] {
  if (!projectId) return [];

  const byPath = new Map<string, TsNavFileSnapshot>();

  for (const file of workspaceFiles) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') continue;
    if (!isTsNavFilePath(file.path)) continue;
    const normalized = normalizeModelRelativePath(file.path);
    if (!normalized) continue;
    byPath.set(normalized, {
      uri: buildProjectModelUriPath(projectId, normalized),
      path: normalized,
      content: file.content,
    });
  }

  for (const overlay of liveModelOverlays) {
    if (!overlay || !isModelOwnedByProject(overlay.uri, projectId)) continue;
    const parsed = parseProjectModelUriPath(overlay.uri);
    if (!parsed?.path || !isTsNavFilePath(parsed.path)) continue;
    const normalized = normalizeModelRelativePath(parsed.path);
    if (!normalized) continue;
    byPath.set(normalized, {
      uri: buildProjectModelUriPath(projectId, normalized),
      path: normalized,
      content: overlay.content,
    });
  }

  return Array.from(byPath.values());
}

/**
 * Converts a 0-based UTF-16 offset into a 1-based `{ lineNumber, column }`
 * position, handling `\n`, `\r\n`, and EOF cleanly.
 */
export function offsetToLineColumn(content: string, rawOffset: number): { lineNumber: number; column: number } {
  const offset = Math.max(0, Math.min(rawOffset, content.length));
  let lineNumber = 1;
  let lineStart = 0;

  for (let i = 0; i < offset; i++) {
    const ch = content.charCodeAt(i);
    if (ch === 10) {
      // LF
      lineNumber += 1;
      lineStart = i + 1;
    } else if (ch === 13) {
      // CR or CRLF
      if (i + 1 < offset && content.charCodeAt(i + 1) === 10) {
        i += 1;
      }
      lineNumber += 1;
      lineStart = i + 1;
    }
  }

  return { lineNumber, column: offset - lineStart + 1 };
}

/** Converts a TypeScript TextSpan (`start`, `length`) to a 1-based Monaco range. */
export function textSpanToMonacoRange(
  uri: string,
  content: string,
  start: number,
  length: number,
): TsNavRange {
  const safeStart = Math.max(0, Math.min(start, content.length));
  const safeEnd = Math.max(safeStart, Math.min(safeStart + Math.max(0, length), content.length));
  const startPos = offsetToLineColumn(content, safeStart);
  const endPos = offsetToLineColumn(content, safeEnd);
  return {
    uri,
    startLineNumber: startPos.lineNumber,
    startColumn: startPos.column,
    endLineNumber: endPos.lineNumber,
    endColumn: endPos.column,
  };
}

/** Guards navigation results so locations outside the expected project never leak. */
export function isTsNavResultOwnedByProject(uri: string, expectedProjectId: string): boolean {
  if (!expectedProjectId || !uri) return false;
  return isModelOwnedByProject(uri, expectedProjectId);
}

/** Deduplicates identical navigation ranges while preserving result order. */
export function dedupeTsNavLocations(locations: readonly TsNavRange[]): TsNavRange[] {
  const seen = new Set<string>();
  const out: TsNavRange[] = [];
  for (const loc of locations) {
    const key = `${loc.uri}:${loc.startLineNumber}:${loc.startColumn}:${loc.endLineNumber}:${loc.endColumn}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(loc);
  }
  return out;
}

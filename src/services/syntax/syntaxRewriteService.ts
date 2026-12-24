/**
 * Syntax-Aware Code Search & Rewrite Service (#107).
 *
 * Uses the existing lazily imported TypeScript compiler API (`import('typescript')`)
 * matching `jsDebugAdapter.ts` so AST tooling adds ZERO bytes to the initial bundle.
 *
 * Supported languages: JavaScript (.js/.mjs/.cjs), TypeScript (.ts/.mts/.cts),
 * JSX (.jsx), and TSX (.tsx). Unsupported files, binaries, ignored build folders,
 * and sensitive files are reported honestly and never modified.
 *
 * Scope honesty: performs AST-based structural matching and source-range edits.
 * It does NOT perform cross-file type-checked semantic symbol renaming and NEVER
 * falls back to unsafe global regex/string replacement.
 */

import type { ProjectFile } from '../../types/files';
import { normalizeWorkspaceRelativePath } from '../../utils/workspacePath';
import {
  isCheckpointBinaryFile,
  isCheckpointExcludedByDefault,
} from '../checkpoints/checkpointPrivacy';
import { normalizeProjectFileForCheckpoint } from '../checkpoints/checkpointTypes';
import { computeSha256 } from '../backup/backupCrypto';
import { checkpointStore } from '../checkpoints/checkpointStore';
import { editorConflictService } from '../editor/editorConflictService';

type TsModule = typeof import('typescript');

export const SYNTAX_REWRITE_SETTINGS_KEY = 'gbcoder_syntax_rewrite_settings';

export type SyntaxRewriteOperation =
  | 'jsx-attribute-rename'
  | 'identifier-rewrite'
  | 'import-specifier-rename'
  | 'structural-search';

export type StructuralSearchKind =
  | 'jsx-attribute'
  | 'identifier'
  | 'import-declaration'
  | 'call-expression';

export type SyntaxRewriteScope = 'current-file' | 'folder' | 'project';

export interface SyntaxRewriteSettings {
  defaultScope: SyntaxRewriteScope;
  maxFileSizeKb: number;
  includeMemberAccess: boolean;
  defaultDiffMode: 'side-by-side' | 'inline';
  excludeIgnoredAndSensitive: boolean;
}

export const DEFAULT_SYNTAX_REWRITE_SETTINGS: Readonly<SyntaxRewriteSettings> = {
  defaultScope: 'project',
  maxFileSizeKb: 512,
  includeMemberAccess: false,
  defaultDiffMode: 'side-by-side',
  excludeIgnoredAndSensitive: true,
};

export interface SyntaxRewriteQuery {
  operation: SyntaxRewriteOperation;
  search: string;
  replacement?: string;
  /** Optional JSX element tag filter for `jsx-attribute-rename` (e.g. `Button`). */
  jsxTagFilter?: string;
  /** Sub-mode for `structural-search`. */
  searchKind?: StructuralSearchKind;
  /** When true for `identifier-rewrite`, also matches property names in `obj.foo`. */
  includeMemberAccess?: boolean;
  scope: SyntaxRewriteScope;
  activeFilePath?: string | null;
  folderPath?: string;
  maxFileSizeKb?: number;
  excludeIgnoredAndSensitive?: boolean;
}

export interface SyntaxMatchItem {
  id: string;
  path: string;
  nodeKind: string;
  start: number;
  end: number;
  line: number;
  column: number;
  originalText: string;
  replacementText: string;
  snippet: string;
  selected: boolean;
}

export interface SyntaxSkippedFile {
  path: string;
  reason: 'unsupported-language' | 'binary' | 'excluded-policy' | 'too-large' | 'parse-error' | 'invalid-path';
  message: string;
}

export interface SyntaxFileAnalysis {
  path: string;
  originalContent: string;
  originalHash: string;
  language: ProjectFile['language'];
  matches: SyntaxMatchItem[];
}

export interface SyntaxAnalysisResult {
  projectId: string;
  query: SyntaxRewriteQuery;
  files: SyntaxFileAnalysis[];
  skipped: SyntaxSkippedFile[];
  totalMatches: number;
  cancelled: boolean;
}

export interface SyntaxApplyResult {
  ok: boolean;
  appliedFiles: string[];
  appliedEditCount: number;
  skippedFiles: Array<{ path: string; reason: string }>;
  preRewriteCheckpointId?: string;
  preRewriteCheckpointName?: string;
  error?: string;
}

let cachedTsPromise: Promise<TsModule> | null = null;

async function loadTs(): Promise<TsModule> {
  if (!cachedTsPromise) {
    cachedTsPromise = import('typescript')
      .then((mod) => (mod.default ?? mod) as TsModule)
      .catch((err) => {
        cachedTsPromise = null;
        throw err;
      });
  }
  return cachedTsPromise;
}

export function sanitizeSyntaxRewriteSettings(
  raw: Partial<SyntaxRewriteSettings> | null | undefined,
): SyntaxRewriteSettings {
  const scope: SyntaxRewriteScope =
    raw?.defaultScope === 'current-file' || raw?.defaultScope === 'folder' || raw?.defaultScope === 'project'
      ? raw.defaultScope
      : DEFAULT_SYNTAX_REWRITE_SETTINGS.defaultScope;
  const maxKbRaw =
    typeof raw?.maxFileSizeKb === 'number' && Number.isFinite(raw.maxFileSizeKb)
      ? Math.floor(raw.maxFileSizeKb)
      : DEFAULT_SYNTAX_REWRITE_SETTINGS.maxFileSizeKb;
  return {
    defaultScope: scope,
    maxFileSizeKb: Math.min(2048, Math.max(64, maxKbRaw)),
    includeMemberAccess:
      typeof raw?.includeMemberAccess === 'boolean'
        ? raw.includeMemberAccess
        : DEFAULT_SYNTAX_REWRITE_SETTINGS.includeMemberAccess,
    defaultDiffMode: raw?.defaultDiffMode === 'inline' ? 'inline' : 'side-by-side',
    excludeIgnoredAndSensitive:
      typeof raw?.excludeIgnoredAndSensitive === 'boolean'
        ? raw.excludeIgnoredAndSensitive
        : DEFAULT_SYNTAX_REWRITE_SETTINGS.excludeIgnoredAndSensitive,
  };
}

export function loadSyntaxRewriteSettings(): SyntaxRewriteSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_SYNTAX_REWRITE_SETTINGS };
    const raw = localStorage.getItem(SYNTAX_REWRITE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SYNTAX_REWRITE_SETTINGS };
    return sanitizeSyntaxRewriteSettings(JSON.parse(raw) as Partial<SyntaxRewriteSettings>);
  } catch {
    return { ...DEFAULT_SYNTAX_REWRITE_SETTINGS };
  }
}

export function saveSyntaxRewriteSettings(
  partial: Partial<SyntaxRewriteSettings>,
): SyntaxRewriteSettings {
  const next = sanitizeSyntaxRewriteSettings({ ...loadSyntaxRewriteSettings(), ...partial });
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(SYNTAX_REWRITE_SETTINGS_KEY, JSON.stringify(next));
  }
  return next;
}

export function resetSyntaxRewriteSettings(): SyntaxRewriteSettings {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(SYNTAX_REWRITE_SETTINGS_KEY);
  }
  return { ...DEFAULT_SYNTAX_REWRITE_SETTINGS };
}

const VALID_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const VALID_JSX_ATTR_RE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;

export function validateSyntaxQuery(query: SyntaxRewriteQuery): { valid: boolean; error?: string } {
  const search = (query.search ?? '').trim();
  if (!search) {
    return { valid: false, error: 'Search pattern cannot be empty.' };
  }

  if (query.operation === 'jsx-attribute-rename') {
    if (!VALID_JSX_ATTR_RE.test(search)) {
      return { valid: false, error: 'Invalid JSX attribute name.' };
    }
    const rep = (query.replacement ?? '').trim();
    if (!rep || !VALID_JSX_ATTR_RE.test(rep)) {
      return { valid: false, error: 'Replacement must be a valid JSX attribute name.' };
    }
    if (search === rep) {
      return { valid: false, error: 'Replacement attribute name must differ from search name.' };
    }
  } else if (query.operation === 'identifier-rewrite') {
    if (!VALID_IDENTIFIER_RE.test(search)) {
      return { valid: false, error: 'Search must be a valid JavaScript/TypeScript identifier.' };
    }
    const rep = (query.replacement ?? '').trim();
    if (!rep || !VALID_IDENTIFIER_RE.test(rep)) {
      return { valid: false, error: 'Replacement must be a valid JavaScript/TypeScript identifier.' };
    }
    if (search === rep) {
      return { valid: false, error: 'Replacement identifier must differ from search identifier.' };
    }
  } else if (query.operation === 'import-specifier-rename') {
    const rep = (query.replacement ?? '').trim();
    if (!rep) {
      return { valid: false, error: 'Replacement import path or symbol cannot be empty.' };
    }
    if (search === rep) {
      return { valid: false, error: 'Replacement must differ from search value.' };
    }
  }
  return { valid: true };
}

function getScriptKindForPath(ts: TsModule, filePath: string): import('typescript').ScriptKind | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return null;
}

function hasParseDiagnostics(sf: import('typescript').SourceFile): string | null {
  const diags = (sf as unknown as {
    parseDiagnostics?: Array<{ messageText: string | { messageText: string }; start?: number }>;
  }).parseDiagnostics;
  if (!diags || diags.length === 0) return null;
  const first = diags[0];
  const msg = typeof first.messageText === 'string' ? first.messageText : first.messageText.messageText;
  const pos = typeof first.start === 'number' ? sf.getLineAndCharacterOfPosition(first.start) : null;
  return pos ? `${msg} (line ${pos.line + 1}, col ${pos.character + 1})` : msg;
}

function makeSnippet(source: string, line: number): string {
  const lines = source.split(/\r?\n/);
  const target = lines[line - 1] ?? '';
  return target.trim().slice(0, 140);
}

/**
 * Checks whether any two selected edits overlap in source offsets.
 */
export function hasOverlappingEdits(edits: Array<{ start: number; end: number }>): boolean {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) return true;
  }
  return false;
}

/**
 * Applies selected non-overlapping offset edits preserving all unrelated
 * whitespace, comments, and line endings verbatim.
 */
export function applyOffsetEdits(
  originalContent: string,
  edits: Array<{ start: number; end: number; replacementText: string }>,
): string {
  if (edits.length === 0) return originalContent;
  if (hasOverlappingEdits(edits)) {
    throw new Error('Cannot apply overlapping AST edit ranges.');
  }
  const sortedDesc = [...edits].sort((a, b) => b.start - a.start);
  let output = originalContent;
  for (const edit of sortedDesc) {
    if (edit.start < 0 || edit.end > originalContent.length || edit.start > edit.end) {
      throw new Error('AST edit range is out of bounds.');
    }
    output = output.slice(0, edit.start) + edit.replacementText + output.slice(edit.end);
  }
  return output;
}

function fileMatchesScope(cleanPath: string, query: SyntaxRewriteQuery): boolean {
  if (query.scope === 'current-file') {
    if (!query.activeFilePath) return false;
    const normActive = normalizeWorkspaceRelativePath(query.activeFilePath);
    return normActive === cleanPath;
  }
  if (query.scope === 'folder') {
    const rawFolder = (query.folderPath ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (!rawFolder) return true;
    const normFolder = normalizeWorkspaceRelativePath(rawFolder);
    if (!normFolder) return false;
    return cleanPath === normFolder || cleanPath.startsWith(`${normFolder}/`);
  }
  return true;
}

/**
 * Parses candidate workspace files using TypeScript's real AST compiler API.
 * Comments and unrelated string literals are ignored for syntax node matches.
 */
export async function analyzeSyntaxRewrite(
  projectId: string,
  files: ProjectFile[],
  query: SyntaxRewriteQuery,
  signal?: AbortSignal,
): Promise<SyntaxAnalysisResult> {
  const validation = validateSyntaxQuery(query);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid syntax rewrite query.');
  }

  const ts = await loadTs();
  const maxBytes = (query.maxFileSizeKb ?? DEFAULT_SYNTAX_REWRITE_SETTINGS.maxFileSizeKb) * 1024;
  const excludePolicy = query.excludeIgnoredAndSensitive !== false;
  const search = query.search.trim();
  const replacement = (query.replacement ?? '').trim();
  const tagFilter = (query.jsxTagFilter ?? '').trim();
  const searchKind: StructuralSearchKind = query.searchKind ?? 'jsx-attribute';

  const fileAnalyses: SyntaxFileAnalysis[] = [];
  const skipped: SyntaxSkippedFile[] = [];
  let totalMatches = 0;

  for (const file of files) {
    if (signal?.aborted) {
      return {
        projectId,
        query,
        files: fileAnalyses,
        skipped,
        totalMatches,
        cancelled: true,
      };
    }

    const cleanPath = normalizeWorkspaceRelativePath(file.path);
    if (!cleanPath) {
      skipped.push({
        path: String(file.path || '(invalid)'),
        reason: 'invalid-path',
        message: 'Path rejected by workspace safety normalization.',
      });
      continue;
    }

    if (!fileMatchesScope(cleanPath, query)) continue;

    if (excludePolicy && isCheckpointExcludedByDefault(cleanPath)) {
      skipped.push({
        path: cleanPath,
        reason: 'excluded-policy',
        message: 'Excluded by sensitive-file or build-directory policy.',
      });
      continue;
    }

    if (isCheckpointBinaryFile(normalizeProjectFileForCheckpoint(file))) {
      skipped.push({
        path: cleanPath,
        reason: 'binary',
        message: 'Binary file skipped.',
      });
      continue;
    }

    const scriptKind = getScriptKindForPath(ts, cleanPath);
    if (scriptKind === null) {
      skipped.push({
        path: cleanPath,
        reason: 'unsupported-language',
        message: 'Only JS, TS, JSX, and TSX files are supported for AST analysis.',
      });
      continue;
    }

    const byteLen = new TextEncoder().encode(file.content).byteLength;
    if (byteLen > maxBytes) {
      skipped.push({
        path: cleanPath,
        reason: 'too-large',
        message: `File exceeds ${Math.round(maxBytes / 1024)} KB analysis limit.`,
      });
      continue;
    }

    const sf = ts.createSourceFile(
      cleanPath,
      file.content,
      ts.ScriptTarget.Latest,
      true,
      scriptKind,
    );

    const parseErr = hasParseDiagnostics(sf);
    if (parseErr) {
      skipped.push({
        path: cleanPath,
        reason: 'parse-error',
        message: `Syntax error: ${parseErr}. File skipped safely.`,
      });
      continue;
    }

    const matches: SyntaxMatchItem[] = [];
    const addMatch = (node: import('typescript').Node, nodeKind: string, repText: string) => {
      const start = node.getStart(sf);
      const end = node.getEnd();
      const pos = sf.getLineAndCharacterOfPosition(start);
      matches.push({
        id: `${cleanPath}:${start}:${end}`,
        path: cleanPath,
        nodeKind,
        start,
        end,
        line: pos.line + 1,
        column: pos.character + 1,
        originalText: file.content.slice(start, end),
        replacementText: repText,
        snippet: makeSnippet(file.content, pos.line + 1),
        selected: query.operation !== 'structural-search',
      });
    };

    const visit = (node: import('typescript').Node) => {
      if (query.operation === 'jsx-attribute-rename') {
        if (ts.isJsxAttribute(node) && node.name.getText(sf) === search) {
          let tagMatches = true;
          if (tagFilter) {
            const attrs = node.parent;
            const elem = attrs?.parent;
            if (elem && (ts.isJsxOpeningElement(elem) || ts.isJsxSelfClosingElement(elem))) {
              tagMatches = elem.tagName.getText(sf) === tagFilter;
            } else {
              tagMatches = false;
            }
          }
          if (tagMatches) {
            addMatch(node.name, 'JsxAttribute', replacement);
          }
        }
      } else if (query.operation === 'identifier-rewrite') {
        if (ts.isIdentifier(node) && node.text === search) {
          const parent = node.parent;
          const isJsxAttrName = parent && ts.isJsxAttribute(parent) && parent.name === node;
          const isPropAccessName =
            parent && ts.isPropertyAccessExpression(parent) && parent.name === node;
          const isObjPropKey =
            parent && ts.isPropertyAssignment(parent) && parent.name === node;
          const isImportMod = parent && ts.isImportDeclaration(parent);
          if (
            !isJsxAttrName &&
            !isImportMod &&
            (!isPropAccessName || query.includeMemberAccess) &&
            (!isObjPropKey || query.includeMemberAccess)
          ) {
            addMatch(node, isPropAccessName ? 'PropertyAccess' : 'Identifier', replacement);
          }
        }
      } else if (query.operation === 'import-specifier-rename') {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          if (node.moduleSpecifier.text === search) {
            const quote = file.content[node.moduleSpecifier.getStart(sf)] === "'" ? "'" : '"';
            addMatch(node.moduleSpecifier, 'ImportModuleSpecifier', `${quote}${replacement}${quote}`);
          }
        } else if (ts.isImportSpecifier(node)) {
          if (node.name.text === search && !node.propertyName) {
            addMatch(node.name, 'ImportSpecifier', replacement);
          } else if (node.propertyName && node.propertyName.text === search) {
            addMatch(node.propertyName, 'ImportSpecifier', replacement);
          }
        }
      } else if (query.operation === 'structural-search') {
        if (searchKind === 'jsx-attribute' && ts.isJsxAttribute(node) && node.name.getText(sf) === search) {
          addMatch(node.name, 'JsxAttribute', node.name.getText(sf));
        } else if (searchKind === 'identifier' && ts.isIdentifier(node) && node.text === search) {
          addMatch(node, 'Identifier', node.text);
        } else if (
          searchKind === 'import-declaration' &&
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text.includes(search)
        ) {
          addMatch(node.moduleSpecifier, 'ImportDeclaration', node.moduleSpecifier.getText(sf));
        } else if (
          searchKind === 'call-expression' &&
          ts.isCallExpression(node) &&
          node.expression.getText(sf) === search
        ) {
          addMatch(node.expression, 'CallExpression', node.expression.getText(sf));
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);

    if (matches.length > 0) {
      const originalHash = await computeSha256(`utf-8:${file.content}`);
      fileAnalyses.push({
        path: cleanPath,
        originalContent: file.content,
        originalHash,
        language: file.language,
        matches,
      });
      totalMatches += matches.length;
    }
  }

  return {
    projectId,
    query,
    files: fileAnalyses,
    skipped,
    totalMatches,
    cancelled: false,
  };
}

/**
 * Re-parses transformed source with TypeScript's parser to guarantee that no
 * syntax errors are introduced before writing files to the workspace.
 */
export async function buildValidatedTransformedFile(
  filePath: string,
  originalContent: string,
  selectedMatches: SyntaxMatchItem[],
): Promise<{ valid: boolean; transformedContent: string; error?: string }> {
  if (selectedMatches.length === 0) {
    return { valid: true, transformedContent: originalContent };
  }
  const transformedContent = applyOffsetEdits(originalContent, selectedMatches);
  const ts = await loadTs();
  const scriptKind = getScriptKindForPath(ts, filePath);
  if (scriptKind === null) {
    return { valid: false, transformedContent: originalContent, error: 'Unsupported file type.' };
  }
  const sf = ts.createSourceFile(filePath, transformedContent, ts.ScriptTarget.Latest, true, scriptKind);
  const parseErr = hasParseDiagnostics(sf);
  if (parseErr) {
    return {
      valid: false,
      transformedContent: originalContent,
      error: `Post-transform syntax check failed: ${parseErr}`,
    };
  }
  return { valid: true, transformedContent };
}

/**
 * Safely applies approved AST edits across files with:
 * - Strict workspace path revalidation
 * - Stale source hash revalidation (blocks overwrite if file changed after analysis)
 * - Active editor conflict check
 * - Post-transform re-parse validation
 * - Mandatory pre-rewrite checkpoint (blocks write if checkpoint creation fails)
 * - Selective persistence that leaves unrelated files & unsaved buffers untouched
 */
export async function applySyntaxRewriteBatch(options: {
  projectId: string;
  activeProjectId: string;
  analysis: SyntaxAnalysisResult;
  selectedMatchIds: Set<string>;
  currentFiles: ProjectFile[];
  applyFiles: (
    updates: Array<{ path: string; content: string }>,
    meta: { projectId: string; preRewriteCheckpointId: string },
  ) => Promise<void>;
}): Promise<SyntaxApplyResult> {
  const {
    projectId,
    activeProjectId,
    analysis,
    selectedMatchIds,
    currentFiles,
    applyFiles,
  } = options;

  if (projectId !== activeProjectId || analysis.projectId !== activeProjectId) {
    return {
      ok: false,
      appliedFiles: [],
      appliedEditCount: 0,
      skippedFiles: [],
      error: 'Active project changed after analysis. Re-analyze the current project before applying.',
    };
  }

  const updates: Array<{ path: string; content: string }> = [];
  const skippedFiles: Array<{ path: string; reason: string }> = [];
  let appliedEditCount = 0;

  for (const fileEntry of analysis.files) {
    const chosen = fileEntry.matches.filter((m) => selectedMatchIds.has(m.id));
    if (chosen.length === 0) continue;

    const cleanPath = normalizeWorkspaceRelativePath(fileEntry.path);
    if (!cleanPath) {
      skippedFiles.push({ path: fileEntry.path, reason: 'Invalid workspace path.' });
      continue;
    }

    const current = currentFiles.find((f) => normalizeWorkspaceRelativePath(f.path) === cleanPath);
    if (!current) {
      skippedFiles.push({ path: cleanPath, reason: 'File was deleted or renamed after analysis.' });
      continue;
    }

    const currentHash = await computeSha256(`utf-8:${current.content}`);
    if (currentHash !== fileEntry.originalHash) {
      skippedFiles.push({
        path: cleanPath,
        reason: 'Source changed after analysis (stale preview). Re-analyze before applying.',
      });
      continue;
    }

    if (editorConflictService.hasConflict(activeProjectId, cleanPath)) {
      skippedFiles.push({
        path: cleanPath,
        reason: 'Active external file conflict must be resolved first.',
      });
      continue;
    }

    const built = await buildValidatedTransformedFile(cleanPath, current.content, chosen);
    if (!built.valid) {
      skippedFiles.push({ path: cleanPath, reason: built.error || 'Post-transform parse failed.' });
      continue;
    }

    if (built.transformedContent !== current.content) {
      updates.push({ path: cleanPath, content: built.transformedContent });
      appliedEditCount += chosen.length;
    }
  }

  if (updates.length === 0) {
    return {
      ok: false,
      appliedFiles: [],
      appliedEditCount: 0,
      skippedFiles,
      error:
        skippedFiles.length > 0
          ? 'No edits could be applied due to stale files, conflicts, or validation failures.'
          : 'No changes selected.',
    };
  }

  // Mandatory recoverable pre-rewrite checkpoint (blocks writes if it cannot be created).
  let preCheckpointId: string;
  const preCheckpointName = `Before syntax rewrite (${analysis.query.operation}: ${analysis.query.search})`;
  try {
    const created = await checkpointStore.createCheckpoint({
      projectId: activeProjectId,
      name: preCheckpointName,
      description: `Automatic safety checkpoint created before applying ${appliedEditCount} AST edit(s) across ${updates.length} file(s).`,
      trigger: 'auto:multi-file-edit',
      files: currentFiles.map(normalizeProjectFileForCheckpoint),
      protected: false,
    });
    preCheckpointId = created.checkpoint.id;
  } catch (err) {
    return {
      ok: false,
      appliedFiles: [],
      appliedEditCount: 0,
      skippedFiles,
      error: `Blocked rewrite because pre-rewrite checkpoint could not be created: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  try {
    await applyFiles(updates, {
      projectId: activeProjectId,
      preRewriteCheckpointId: preCheckpointId,
    });
    return {
      ok: true,
      appliedFiles: updates.map((u) => u.path),
      appliedEditCount,
      skippedFiles,
      preRewriteCheckpointId: preCheckpointId,
      preRewriteCheckpointName: preCheckpointName,
    };
  } catch (err) {
    return {
      ok: false,
      appliedFiles: [],
      appliedEditCount: 0,
      skippedFiles,
      preRewriteCheckpointId: preCheckpointId,
      preRewriteCheckpointName: preCheckpointName,
      error: `Rewrite failed: ${
        err instanceof Error ? err.message : String(err)
      }. Recover original files from checkpoint "${preCheckpointName}" in Project Time Machine.`,
    };
  }
}

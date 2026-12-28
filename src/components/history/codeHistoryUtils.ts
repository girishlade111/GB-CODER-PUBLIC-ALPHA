import type { HistoryItem } from '../../types';

export const CODE_HISTORY_STORAGE_KEY = 'gb-coder-history';
export const CODE_HISTORY_PINS_KEY = 'gb-coder-history-pins';
export const CODE_HISTORY_SETTINGS_KEY = 'gb-coder-history-settings';
export const DEFAULT_HISTORY_MAX_ENTRIES = 500;
export const HISTORY_INLINE_PREVIEW_CHAR_LIMIT = 200_000;

export type HistoryDateFilter = 'all' | 'today' | '7d' | '30d';

export type CodeHistoryLanguage = 'html' | 'css' | 'javascript';

export interface CodeFile {
  id: string;
  title: string;
  language: CodeHistoryLanguage;
  code_content: string;
  created_at: string;
}

export interface HistoryLoadResult {
  files: CodeFile[];
  invalidEntryCount: number;
  hasMalformedStorage: boolean;
  storageWarning: string | null;
}

export const HISTORY_EXTENSION_BY_LANGUAGE: Record<CodeHistoryLanguage, string> = {
  html: '.html',
  css: '.css',
  javascript: '.js',
};

export const HISTORY_MIME_BY_LANGUAGE: Record<CodeHistoryLanguage, string> = {
  html: 'text/html;charset=utf-8',
  css: 'text/css;charset=utf-8',
  javascript: 'text/javascript;charset=utf-8',
};

const KNOWN_EXTENSIONS_BY_LANGUAGE: Record<CodeHistoryLanguage, readonly string[]> = {
  html: ['.html'],
  css: ['.css'],
  javascript: ['.javascript', '.js'],
};

const SUPPORTED_LANGUAGES = new Set<string>(['html', 'css', 'javascript']);

export function isSupportedHistoryLanguage(value: unknown): value is CodeHistoryLanguage {
  return typeof value === 'string' && SUPPORTED_LANGUAGES.has(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Runtime guard for persisted Code History records (`gb-coder-history`).
 * Mirrors the non-destructive validation convention used by `isValidSnapshotState`.
 */
export function isValidCodeFile(value: unknown): value is CodeFile {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id.trim().length === 0) return false;
  if (typeof value.title !== 'string') return false;
  if (!isSupportedHistoryLanguage(value.language)) return false;
  if (typeof value.code_content !== 'string') return false;
  if (typeof value.created_at !== 'string' || value.created_at.trim().length === 0) return false;
  return true;
}

/**
 * Runtime guard for AI selection history items rendered in the AI Operations tab.
 */
export function isValidHistoryItem(value: unknown): value is HistoryItem {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id.trim().length === 0) return false;
  if (typeof value.timestamp !== 'number' || !Number.isFinite(value.timestamp)) return false;
  if (typeof value.operation !== 'string') return false;
  if (typeof value.language !== 'string') return false;
  if (typeof value.codePreview !== 'string') return false;
  if (!isPlainRecord(value.result) || typeof value.result.explanation !== 'string') return false;
  return true;
}

/**
 * Safely parses raw `localStorage['gb-coder-history']` contents without mutating storage.
 * Preserves valid entries from mixed arrays and surfaces non-blocking recovery warnings.
 */
export function parseCodeHistoryRaw(raw: string | null): HistoryLoadResult {
  if (raw === null) {
    return {
      files: [],
      invalidEntryCount: 0,
      hasMalformedStorage: false,
      storageWarning: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      files: [],
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Saved Code History data could not be parsed as JSON. The original raw data has been left intact in browser storage for recovery.',
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      files: [],
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Saved Code History data has an unexpected format (expected a list). The original data has been left intact in browser storage for recovery.',
    };
  }

  const files: CodeFile[] = [];
  let invalidEntryCount = 0;

  for (const entry of parsed) {
    if (isValidCodeFile(entry)) {
      files.push(entry);
    } else {
      invalidEntryCount += 1;
    }
  }

  if (invalidEntryCount > 0) {
    const noun = invalidEntryCount === 1 ? 'entry was' : 'entries were';
    return {
      files,
      invalidEntryCount,
      hasMalformedStorage: false,
      storageWarning: `${invalidEntryCount} invalid history ${noun} skipped while loading. Valid entries remain available, and original data is preserved in browser storage.`,
    };
  }

  return {
    files,
    invalidEntryCount: 0,
    hasMalformedStorage: false,
    storageWarning: null,
  };
}

/**
 * Removes a single valid record by id from a raw serialized history array while
 * keeping any unparsed/invalid sibling records intact for recovery.
 */
export function removeCodeFileFromRawHistory(
  raw: string | null,
  idToDelete: string,
): { ok: true; nextRaw: string } | { ok: false; error: string } {
  if (raw === null) {
    return { ok: false, error: 'Saved history is unavailable.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: 'Cannot delete while saved history JSON is malformed. Original data was preserved.',
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'Cannot delete while saved history has an unexpected format. Original data was preserved.',
    };
  }

  let removed = false;
  const next = parsed.filter((entry) => {
    if (!removed && isValidCodeFile(entry) && entry.id === idToDelete) {
      removed = true;
      return false;
    }
    return true;
  });

  if (!removed) {
    return { ok: false, error: 'The selected history entry could not be found.' };
  }

  return { ok: true, nextRaw: JSON.stringify(next) };
}

/**
 * Safely returns a sortable timestamp in milliseconds, returning 0 for invalid dates.
 */
export function getHistoryTimestamp(value: string | number): number {
  const time = typeof value === 'number' ? value : new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

/**
 * Formats a history timestamp defensively so invalid dates never throw.
 */
export function formatHistoryDate(value: string | number): string {
  const time = getHistoryTimestamp(value);
  if (time === 0 && value !== 0 && value !== '1970-01-01T00:00:00.000Z') {
    return 'Unknown date';
  }
  return new Date(time).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Clamps a 1-based page number to valid bounds for the given item count.
 */
export function clampHistoryPage(page: number, totalItems: number, itemsPerPage: number): number {
  const safeSize = Math.max(1, itemsPerPage);
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalItems) / safeSize));
  const safePage = Number.isFinite(page) ? Math.floor(page) : 1;
  return Math.min(Math.max(1, safePage), totalPages);
}

/**
 * Strips unsafe filename characters and normalizes the extension for a history download.
 * Guarantees exactly one canonical extension (`.html`, `.css`, or `.js`), preventing
 * `.javascript` and duplicate suffixes such as `.js.javascript` or `.CSS.css`.
 */
export function getHistoryDownloadFilename(title: string, language: CodeHistoryLanguage): string {
  const ext = HISTORY_EXTENSION_BY_LANGUAGE[language];
  const knownExts = KNOWN_EXTENSIONS_BY_LANGUAGE[language];

  let base = Array.from(String(title ?? ''), (ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || '\\/:*?"<>|'.includes(ch) ? '-' : ch;
  })
    .join('')
    .replace(/-+/g, '-')
    .trim();

  // Strip any trailing known extension(s) for this language case-insensitively
  // so inputs like `debounce.js`, `debounce.JS`, `debounce.javascript`, and
  // `debounce.js.javascript` all normalize cleanly to `debounce.js`.
  let stripped = true;
  while (stripped && base.length > 0) {
    stripped = false;
    const lower = base.toLowerCase();
    for (const candidate of knownExts) {
      if (lower.endsWith(candidate)) {
        base = base.slice(0, base.length - candidate.length).trim();
        stripped = true;
        break;
      }
    }
  }

  // Remove trailing dots/spaces left after sanitization or stripping.
  base = base.replace(/[.\s]+$/g, '').trim();

  if (!base) {
    base = 'snippet';
  }

  return `${base}${ext}`;
}

export function getHistoryMimeType(language: CodeHistoryLanguage): string {
  return HISTORY_MIME_BY_LANGUAGE[language];
}

/**
 * Removes multiple valid records by id from a raw serialized history array while
 * keeping any unparsed/invalid sibling records intact for recovery.
 */
export function removeCodeFilesFromRawHistory(
  raw: string | null,
  idsToDelete: ReadonlyArray<string>,
): { ok: true; nextRaw: string; removedEntries: CodeFile[] } | { ok: false; error: string } {
  if (raw === null) {
    return { ok: false, error: 'Saved history is unavailable.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: 'Cannot delete while saved history JSON is malformed. Original data was preserved.',
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'Cannot delete while saved history has an unexpected format. Original data was preserved.',
    };
  }
  const wanted = new Set(idsToDelete);
  const removedIds = new Set<string>();
  const removedEntries: CodeFile[] = [];
  const next = parsed.filter((entry) => {
    if (isValidCodeFile(entry) && wanted.has(entry.id) && !removedIds.has(entry.id)) {
      removedIds.add(entry.id);
      removedEntries.push(entry);
      return false;
    }
    return true;
  });
  if (removedEntries.length === 0) {
    return { ok: false, error: 'None of the selected history entries could be found.' };
  }
  return { ok: true, nextRaw: JSON.stringify(next), removedEntries };
}

/**
 * Restores previously deleted valid records back into raw history storage without
 * discarding any malformed sibling records or duplicating existing IDs.
 */
export function restoreCodeFilesIntoRawHistory(
  raw: string | null,
  entriesToRestore: ReadonlyArray<CodeFile>,
): { ok: true; nextRaw: string; restoredCount: number } | { ok: false; error: string } {
  let parsed: unknown[] = [];
  if (raw !== null) {
    let candidate: unknown;
    try {
      candidate = JSON.parse(raw);
    } catch {
      return {
        ok: false,
        error: 'Cannot restore while saved history JSON is malformed. Original data was preserved.',
      };
    }
    if (!Array.isArray(candidate)) {
      return {
        ok: false,
        error: 'Cannot restore while saved history has an unexpected format. Original data was preserved.',
      };
    }
    parsed = candidate;
  }
  const existingIds = new Set<string>();
  for (const entry of parsed) {
    if (isValidCodeFile(entry)) existingIds.add(entry.id);
  }
  const toAdd = entriesToRestore.filter((e) => isValidCodeFile(e) && !existingIds.has(e.id));
  if (toAdd.length === 0) {
    return { ok: true, nextRaw: JSON.stringify(parsed), restoredCount: 0 };
  }
  return { ok: true, nextRaw: JSON.stringify([...toAdd, ...parsed]), restoredCount: toAdd.length };
}

export function matchesHistoryDateFilter(
  timestampMs: number,
  dateFilter: HistoryDateFilter,
  nowMs: number = Date.now(),
): boolean {
  if (dateFilter === 'all') return true;
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return false;
  const windowMs =
    dateFilter === 'today'
      ? 24 * 60 * 60 * 1000
      : dateFilter === '7d'
        ? 7 * 24 * 60 * 60 * 1000
        : 30 * 24 * 60 * 60 * 1000;
  return timestampMs >= nowMs - windowMs;
}

export function formatCodeHistorySize(content: string): string {
  const bytes = new TextEncoder().encode(content).byteLength;
  const lines = content.length === 0 ? 0 : content.split('\n').length;
  const sizeLabel =
    bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${sizeLabel} (${lines} line${lines === 1 ? '' : 's'})`;
}

/**
 * Computes windowed pagination controls so large collections (e.g. 1,000+ entries)
 * render a compact page bar instead of 100+ buttons.
 */
export function getHistoryPaginationItems(
  currentPage: number,
  totalPages: number,
  siblingCount = 1,
): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const safeCurrent = Math.min(Math.max(1, currentPage), totalPages);
  const left = Math.max(2, safeCurrent - siblingCount);
  const right = Math.min(totalPages - 1, safeCurrent + siblingCount);
  const items: Array<number | 'ellipsis'> = [1];
  if (left > 2) items.push('ellipsis');
  for (let p = left; p <= right; p += 1) items.push(p);
  if (right < totalPages - 1) items.push('ellipsis');
  items.push(totalPages);
  return items;
}

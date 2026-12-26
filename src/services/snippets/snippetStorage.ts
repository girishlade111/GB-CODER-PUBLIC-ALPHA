/**
 * Validated user-level snippet storage using the documented `gb-coder-snippets` key
 * (CookiePolicyPage.tsx). Non-destructive on malformed JSON, handles QuotaExceededError
 * gracefully, and treats all snippet contents strictly as plain text.
 */
import type { CodeSnippet, SnippetScope, SnippetType } from '../../types';
import { migrateSnippet } from '../../utils/snippetUtils';

export const SNIPPETS_STORAGE_KEY = 'gb-coder-snippets';
export const MAX_SNIPPETS = 200;

export interface SnippetsLoadResult {
  snippets: CodeSnippet[];
  invalidEntryCount: number;
  hasMalformedStorage: boolean;
  storageWarning: string | null;
}

export interface SnippetsWriteResult {
  ok: boolean;
  quotaExceeded?: boolean;
  error?: string;
}

const VALID_TYPES = new Set<string>(['full', 'html', 'css', 'javascript']);
const VALID_SCOPES = new Set<string>(['private', 'public']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidCodeSnippet(value: unknown): value is CodeSnippet {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id.trim().length === 0) return false;
  if (typeof value.name !== 'string' || value.name.trim().length === 0) return false;
  if (typeof value.html !== 'string') return false;
  if (typeof value.css !== 'string') return false;
  if (typeof value.javascript !== 'string') return false;
  if (typeof value.createdAt !== 'string' || value.createdAt.trim().length === 0) return false;
  if (value.updatedAt !== undefined && typeof value.updatedAt !== 'string') return false;
  if (value.description !== undefined && typeof value.description !== 'string') return false;
  if (value.category !== undefined && typeof value.category !== 'string') return false;
  if (value.tags !== undefined && (!Array.isArray(value.tags) || !value.tags.every((t) => typeof t === 'string'))) {
    return false;
  }
  if (value.type !== undefined && (typeof value.type !== 'string' || !VALID_TYPES.has(value.type))) {
    return false;
  }
  if (value.scope !== undefined && (typeof value.scope !== 'string' || !VALID_SCOPES.has(value.scope))) {
    return false;
  }
  return true;
}

function getStorage(storageOverride?: Storage | null): Storage | null {
  if (storageOverride !== undefined) return storageOverride;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

/**
 * Loads and idempotently normalizes user-level snippets without mutating storage.
 */
export function loadSnippets(storageOverride?: Storage | null): SnippetsLoadResult {
  const storage = getStorage(storageOverride);
  if (!storage) {
    return { snippets: [], invalidEntryCount: 0, hasMalformedStorage: false, storageWarning: null };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(SNIPPETS_STORAGE_KEY);
  } catch {
    return {
      snippets: [],
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning: 'Browser storage could not be read. Saved snippets were not modified.',
    };
  }

  if (raw === null) {
    return { snippets: [], invalidEntryCount: 0, hasMalformedStorage: false, storageWarning: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      snippets: [],
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Saved snippets could not be parsed as JSON. Original raw data was left intact in browser storage.',
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      snippets: [],
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Saved snippets have an unexpected format (expected a list). Original data was left intact in browser storage.',
    };
  }

  const seenIds = new Set<string>();
  const valid: CodeSnippet[] = [];
  let invalidEntryCount = 0;

  for (const entry of parsed) {
    if (isValidCodeSnippet(entry) && !seenIds.has(entry.id)) {
      seenIds.add(entry.id);
      valid.push(migrateSnippet(entry));
    } else {
      invalidEntryCount += 1;
    }
  }

  const storageWarning =
    invalidEntryCount > 0
      ? `${invalidEntryCount} invalid or duplicate snippet ${invalidEntryCount === 1 ? 'entry was' : 'entries were'} skipped while loading.`
      : null;

  return {
    snippets: valid,
    invalidEntryCount,
    hasMalformedStorage: false,
    storageWarning,
  };
}

/**
 * Persists validated snippets non-destructively (refuses to overwrite malformed raw JSON).
 */
export function saveSnippets(
  snippets: readonly CodeSnippet[],
  storageOverride?: Storage | null,
): SnippetsWriteResult {
  const storage = getStorage(storageOverride);
  if (!storage) {
    return { ok: false, error: 'Browser storage unavailable.' };
  }

  const existing = loadSnippets(storage);
  if (existing.hasMalformedStorage) {
    return { ok: false, error: existing.storageWarning || 'Existing snippets storage is unreadable.' };
  }

  try {
    const clean = snippets.slice(0, MAX_SNIPPETS).map((s) => migrateSnippet(s));
    storage.setItem(SNIPPETS_STORAGE_KEY, JSON.stringify(clean));
    return { ok: true };
  } catch (err) {
    const isQuota =
      err instanceof Error && (err.name === 'QuotaExceededError' || /quota/i.test(err.message));
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota
        ? 'Browser storage quota exceeded. Existing snippets were preserved.'
        : 'Failed to save snippets in browser storage.',
    };
  }
}

export function createSnippetId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `snip-${crypto.randomUUID()}`;
    }
  } catch {
    // fallback
  }
  return `snip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function buildSnippetRecord(input: {
  name: string;
  html: string;
  css: string;
  javascript: string;
  description?: string;
  tags?: string[];
  category?: string;
  type?: SnippetType;
  scope?: SnippetScope;
}): CodeSnippet {
  const now = new Date().toISOString();
  return migrateSnippet({
    id: createSnippetId(),
    name: input.name.trim(),
    html: input.html,
    css: input.css,
    javascript: input.javascript,
    description: input.description?.trim() || undefined,
    tags: input.tags?.map((t) => t.trim()).filter(Boolean),
    category: input.category?.trim() || undefined,
    type: input.type,
    scope: input.scope || 'private',
    createdAt: now,
    updatedAt: now,
  });
}

export interface SnippetMutationScope {
  originProjectId: string;
  targetPath: string;
  modelUri?: string | null;
}

export interface SnippetMutationLiveState {
  activeProjectId: string;
  activePath?: string | null;
  availablePaths?: readonly string[];
  requireActivePathMatch?: boolean;
  modelUri?: string | null;
  isModelDisposed?: boolean;
}

export interface SnippetMutationValidationResult {
  allowed: boolean;
  reason?: 'project-mismatch' | 'missing-target' | 'active-file-mismatch' | 'model-disposed' | 'model-uri-mismatch';
  message?: string;
}

/**
 * Validates that a snippet insert or file-replace mutation still targets the
 * exact project, file, and non-disposed editor model captured when initiated.
 */
export function validateSnippetMutationScope(
  scope: SnippetMutationScope,
  live: SnippetMutationLiveState,
): SnippetMutationValidationResult {
  if (!scope.originProjectId || scope.originProjectId !== live.activeProjectId) {
    return {
      allowed: false,
      reason: 'project-mismatch',
      message: 'Snippet action cancelled because the active project changed.',
    };
  }

  if (!scope.targetPath || !scope.targetPath.trim()) {
    return {
      allowed: false,
      reason: 'missing-target',
      message: 'Snippet action cancelled because no target file is selected.',
    };
  }

  if (live.requireActivePathMatch && scope.targetPath !== live.activePath) {
    return {
      allowed: false,
      reason: 'active-file-mismatch',
      message: 'Snippet action cancelled because the active file changed.',
    };
  }

  if (live.isModelDisposed) {
    return {
      allowed: false,
      reason: 'model-disposed',
      message: 'Snippet action cancelled because the editor model was closed.',
    };
  }

  if (scope.modelUri && live.modelUri && scope.modelUri !== live.modelUri) {
    return {
      allowed: false,
      reason: 'model-uri-mismatch',
      message: 'Snippet action cancelled because the editor buffer changed.',
    };
  }

  return { allowed: true };
}

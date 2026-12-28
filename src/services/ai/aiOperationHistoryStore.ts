/**
 * Bounded, project-scoped AI Operations metadata store (GB-QA-006 / QA-FOLLOWUP-01).
 *
 * Records verifiable metadata about actual GB Coder AI execution events
 * (Ask, Code, Agent, edit apply/reject, tool execution/deny, Vision-to-Code)
 * without persisting API keys, tokens, headers, raw prompts, responses,
 * system prompts, or full source code contents.
 *
 * Zero dependencies on provider SDKs so importing this store from history UI
 * adds no AI runtime code to the initial bundle.
 */

export const AI_OPS_HISTORY_STORAGE_KEY = 'gb-coder-ai-ops-history-v1';
export const MAX_OPERATIONS_PER_PROJECT = 100;
export const MAX_PROJECTS_TRACKED = 50;

export const AI_OPERATION_TYPES = [
  'assist_ask',
  'assist_code',
  'agent_task',
  'edit_apply',
  'edit_reject',
  'tool_execute',
  'tool_deny',
  'vision_to_code',
] as const;

export type AiOperationType = (typeof AI_OPERATION_TYPES)[number];

export const AI_OPERATION_STATUSES = [
  'started',
  'completed',
  'failed',
  'cancelled',
] as const;

export type AiOperationStatus = (typeof AI_OPERATION_STATUSES)[number];

export const AI_OPERATION_TYPE_LABELS: Record<AiOperationType, string> = {
  assist_ask: 'GB Assist: Ask',
  assist_code: 'GB Assist: Code',
  agent_task: 'GB Assist: Agent Task',
  edit_apply: 'Edit Proposal Applied',
  edit_reject: 'Edit Proposal Rejected',
  tool_execute: 'Tool Execution',
  tool_deny: 'Tool Call Denied',
  vision_to_code: 'Vision-to-Code',
};

export interface AiOperationRecord {
  id: string;
  projectId: string;
  operationType: AiOperationType;
  status: AiOperationStatus;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  providerId?: string;
  providerName?: string;
  modelId?: string;
  fileRef?: string;
  summary: string;
  errorSummary?: string;
}

export interface AiOpsHistoryLoadResult {
  records: AiOperationRecord[];
  invalidEntryCount: number;
  hasMalformedStorage: boolean;
  storageWarning: string | null;
}

export interface AiOpsWriteResult {
  ok: boolean;
  quotaExceeded?: boolean;
  skippedDuplicate?: boolean;
  error?: string;
}

type HistoryMap = Record<string, AiOperationRecord[]>;

const VALID_TYPES = new Set<string>(AI_OPERATION_TYPES);
const VALID_STATUSES = new Set<string>(AI_OPERATION_STATUSES);
const TERMINAL_STATUSES = new Set<string>(['completed', 'failed', 'cancelled']);

const MAX_ID_LEN = 128;
const MAX_PROJECT_ID_LEN = 128;
const MAX_PROVIDER_ID_LEN = 64;
const MAX_PROVIDER_NAME_LEN = 64;
const MAX_MODEL_ID_LEN = 96;
const MAX_FILE_REF_LEN = 180;
const MAX_SUMMARY_LEN = 240;
const MAX_ERROR_LEN = 180;

const FORBIDDEN_SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]'],
  [/Authorization\s*[:=]\s*(?:(?:Basic|Bearer|Token)\s+)?['"]?[^,\s;"']+['"]?/gi, 'Authorization: [REDACTED]'],
  [/(?:Set-)?Cookie\s*[:=]\s*[^;\r\n]+/gi, 'Cookie: [REDACTED]'],
  [/(?:x-goog-api-key|x-api-key|anthropic-api-key)\s*[:=]\s*['"]?[A-Za-z0-9_.*+-]{4,}['"]?/gi, '[REDACTED_KEY]'],
  [/([?&](?:key|api_key|token|access_token|secret|client_secret|password)=)[^&\s"'`]+/gi, '$1[REDACTED]'],
  [/\b(?:api[_-]?key|auth[_-]?token|client[_-]?secret|password|secret)\s*[:=]\s*['"]?[A-Za-z0-9_.*+-]{4,}['"]?/gi, '[REDACTED_SECRET]'],
  [/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]'],
  [/sk-or-v1-[A-Za-z0-9_.*-]{4,}/gi, '[REDACTED_KEY]'],
  [/sk-[A-Za-z0-9_.*-]{4,}/gi, '[REDACTED_KEY]'],
  [/AIza[0-9A-Za-z_.*-]{8,}/g, '[REDACTED_KEY]'],
  [/gsk_[A-Za-z0-9_.*-]{4,}/gi, '[REDACTED_KEY]'],
  [/ghp_[A-Za-z0-9_]{8,}/g, '[REDACTED_TOKEN]'],
  [/github_pat_[A-Za-z0-9_]{8,}/g, '[REDACTED_TOKEN]'],
  [/xox[baprs]-[A-Za-z0-9-]{8,}/gi, '[REDACTED_TOKEN]'],
];

/**
 * Pure secret-redaction and length-bounding sanitizer with zero SDK imports.
 */
export function sanitizeAiOpText(
  input: unknown,
  maxLength: number,
  extraSecrets?: readonly string[],
): string {
  if (input === null || input === undefined) return '';
  let text = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input);
  // Collapse control characters and excessive whitespace.
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!text) return '';

  if (Array.isArray(extraSecrets)) {
    for (const secret of extraSecrets) {
      if (typeof secret === 'string' && secret.trim().length >= 6) {
        text = text.split(secret.trim()).join('[REDACTED_KEY]');
      }
    }
  }

  for (const [pattern, replacement] of FORBIDDEN_SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  if (text.length > maxLength) {
    return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
  }
  return text;
}

function sanitizeOptionalId(input: unknown, maxLength: number): string | undefined {
  if (typeof input !== 'string') return undefined;
  const cleaned = sanitizeAiOpText(input, maxLength);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeFileRef(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const trimmed = input.replace(/\\/g, '/').replace(/[\r\n\t]+/g, '').trim();
  if (!trimmed) return undefined;
  // Strip any query string or fragment that could carry tokens.
  const withoutQuery = trimmed.split(/[?#]/)[0];
  if (!withoutQuery) return undefined;
  const redacted = sanitizeAiOpText(withoutQuery, MAX_FILE_REF_LEN);
  return redacted.length > 0 ? redacted : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidProjectId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_PROJECT_ID_LEN &&
    value !== '__proto__' &&
    value !== 'constructor' &&
    value !== 'prototype'
  );
}

export function isValidAiOperationRecord(value: unknown): value is AiOperationRecord {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id.trim().length === 0 || value.id.length > MAX_ID_LEN) {
    return false;
  }
  if (!isValidProjectId(value.projectId)) return false;
  if (typeof value.operationType !== 'string' || !VALID_TYPES.has(value.operationType)) return false;
  if (typeof value.status !== 'string' || !VALID_STATUSES.has(value.status)) return false;
  if (typeof value.startedAt !== 'number' || !Number.isFinite(value.startedAt) || value.startedAt < 0) {
    return false;
  }
  if (value.completedAt !== undefined && (typeof value.completedAt !== 'number' || !Number.isFinite(value.completedAt))) {
    return false;
  }
  if (value.durationMs !== undefined && (typeof value.durationMs !== 'number' || !Number.isFinite(value.durationMs) || value.durationMs < 0)) {
    return false;
  }
  if (typeof value.summary !== 'string') return false;
  if (value.errorSummary !== undefined && typeof value.errorSummary !== 'string') return false;
  if (value.providerId !== undefined && typeof value.providerId !== 'string') return false;
  if (value.providerName !== undefined && typeof value.providerName !== 'string') return false;
  if (value.modelId !== undefined && typeof value.modelId !== 'string') return false;
  if (value.fileRef !== undefined && typeof value.fileRef !== 'string') return false;
  return true;
}

export function isTerminalAiOperationStatus(status: AiOperationStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function getStorage(storageOverride?: Storage | null): Storage | null {
  if (storageOverride !== undefined) return storageOverride;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  }
  return null;
}

function dispatchHistoryChanged(): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('local-storage-change', {
        detail: { key: AI_OPS_HISTORY_STORAGE_KEY },
      }),
    );
  } catch {
    // Non-fatal in restricted environments
  }
}

function readRawMap(storage: Storage | null): {
  map: HistoryMap;
  invalidEntryCount: number;
  hasMalformedStorage: boolean;
  storageWarning: string | null;
} {
  if (!storage) {
    return {
      map: {},
      invalidEntryCount: 0,
      hasMalformedStorage: false,
      storageWarning: null,
    };
  }

  let raw: string | null;
  try {
    raw = storage.getItem(AI_OPS_HISTORY_STORAGE_KEY);
  } catch {
    return {
      map: {},
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning: 'Browser storage could not be read. AI operation history was not modified.',
    };
  }

  if (raw === null) {
    return { map: {}, invalidEntryCount: 0, hasMalformedStorage: false, storageWarning: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      map: {},
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Saved AI operation history could not be parsed as JSON. Original raw data was left intact in browser storage.',
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      map: {},
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Saved AI operation history has an unexpected format. Original raw data was left intact in browser storage.',
    };
  }

  const map: HistoryMap = Object.create(null) as HistoryMap;
  let invalidEntryCount = 0;

  for (const [projectId, entries] of Object.entries(parsed)) {
    if (!isValidProjectId(projectId) || !Array.isArray(entries)) {
      invalidEntryCount += 1;
      continue;
    }
    const valid: AiOperationRecord[] = [];
    for (const entry of entries) {
      if (isValidAiOperationRecord(entry) && entry.projectId === projectId) {
        valid.push(entry);
      } else {
        invalidEntryCount += 1;
      }
    }
    if (valid.length > 0) {
      map[projectId] = valid;
    }
  }

  const storageWarning =
    invalidEntryCount > 0
      ? `${invalidEntryCount} invalid AI operation ${invalidEntryCount === 1 ? 'entry was' : 'entries were'} skipped while loading.`
      : null;

  return {
    map,
    invalidEntryCount,
    hasMalformedStorage: false,
    storageWarning,
  };
}

function writeRawMap(map: HistoryMap, storage: Storage | null): AiOpsWriteResult {
  if (!storage) {
    return { ok: false, error: 'Browser storage unavailable.' };
  }
  try {
    // Enforce global project cap by keeping most recently updated projects.
    const projectEntries = Object.entries(map);
    if (projectEntries.length > MAX_PROJECTS_TRACKED) {
      projectEntries.sort((a, b) => {
        const aMax = a[1][0]?.startedAt ?? 0;
        const bMax = b[1][0]?.startedAt ?? 0;
        return bMax - aMax;
      });
      const trimmed: HistoryMap = {};
      for (const [pid, list] of projectEntries.slice(0, MAX_PROJECTS_TRACKED)) {
        trimmed[pid] = list;
      }
      storage.setItem(AI_OPS_HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
    } else {
      storage.setItem(AI_OPS_HISTORY_STORAGE_KEY, JSON.stringify(map));
    }
    dispatchHistoryChanged();
    return { ok: true };
  } catch (err) {
    const isQuota =
      err instanceof Error &&
      (err.name === 'QuotaExceededError' || /quota/i.test(err.message));
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota
        ? 'Browser storage quota exceeded. Existing history was preserved.'
        : 'Failed to persist AI operation history.',
    };
  }
}

export function createAiOperationId(prefix = 'aiop'): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch {
    // Fallback for non-secure contexts
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface RecordAiOperationInput {
  id: string;
  projectId: string;
  operationType: AiOperationType;
  status: AiOperationStatus;
  startedAt?: number;
  completedAt?: number;
  providerId?: string;
  providerName?: string;
  modelId?: string;
  fileRef?: string;
  summary: string;
  errorSummary?: string;
  extraSecrets?: readonly string[];
}

export interface CompleteAiOperationInput {
  id: string;
  projectId: string;
  status: Exclude<AiOperationStatus, 'started'>;
  completedAt?: number;
  summary?: string;
  errorSummary?: string;
  fileRef?: string;
  extraSecrets?: readonly string[];
}

function buildSanitizedRecord(input: RecordAiOperationInput): AiOperationRecord | null {
  const id = sanitizeOptionalId(input.id, MAX_ID_LEN);
  if (!id || !isValidProjectId(input.projectId)) return null;
  if (!VALID_TYPES.has(input.operationType) || !VALID_STATUSES.has(input.status)) return null;

  const startedAt =
    typeof input.startedAt === 'number' && Number.isFinite(input.startedAt) && input.startedAt >= 0
      ? Math.round(input.startedAt)
      : Date.now();
  const completedAt =
    typeof input.completedAt === 'number' && Number.isFinite(input.completedAt)
      ? Math.max(startedAt, Math.round(input.completedAt))
      : undefined;
  const durationMs =
    completedAt !== undefined ? Math.max(0, completedAt - startedAt) : undefined;

  const record: AiOperationRecord = {
    id,
    projectId: input.projectId,
    operationType: input.operationType,
    status: input.status,
    startedAt,
    summary:
      sanitizeAiOpText(input.summary, MAX_SUMMARY_LEN, input.extraSecrets) ||
      AI_OPERATION_TYPE_LABELS[input.operationType],
  };

  if (completedAt !== undefined) record.completedAt = completedAt;
  if (durationMs !== undefined) record.durationMs = durationMs;

  const providerId = sanitizeOptionalId(input.providerId, MAX_PROVIDER_ID_LEN);
  const providerName = sanitizeOptionalId(input.providerName, MAX_PROVIDER_NAME_LEN);
  const modelId = sanitizeOptionalId(input.modelId, MAX_MODEL_ID_LEN);
  const fileRef = sanitizeFileRef(input.fileRef);
  const errorSummary = input.errorSummary
    ? sanitizeAiOpText(input.errorSummary, MAX_ERROR_LEN, input.extraSecrets)
    : undefined;

  if (providerId) record.providerId = providerId;
  if (providerName) record.providerName = providerName;
  if (modelId) record.modelId = modelId;
  if (fileRef) record.fileRef = fileRef;
  if (errorSummary) record.errorSummary = errorSummary;

  return record;
}

/**
 * Records a new operation (or updates an existing non-terminal record with the same ID).
 * Never overwrites malformed raw storage and never throws.
 */
export function recordAiOperation(
  input: RecordAiOperationInput,
  storageOverride?: Storage | null,
): AiOpsWriteResult {
  if (typeof input?.projectId === 'string' && input.projectId.trim().startsWith('guest-')) {
    return { ok: true };
  }
  const sanitized = buildSanitizedRecord(input);
  if (!sanitized) {
    return { ok: false, error: 'Invalid AI operation metadata or project scope.' };
  }

  const storage = getStorage(storageOverride);
  const loaded = readRawMap(storage);
  if (loaded.hasMalformedStorage) {
    return { ok: false, error: loaded.storageWarning || 'Existing history storage is unreadable.' };
  }

  const list = loaded.map[sanitized.projectId] ? [...loaded.map[sanitized.projectId]] : [];
  const existingIdx = list.findIndex((r) => r.id === sanitized.id);

  if (existingIdx !== -1) {
    const existing = list[existingIdx];
    // Idempotency: once terminal, ignore duplicate writes for the same operation id.
    if (isTerminalAiOperationStatus(existing.status)) {
      return { ok: true, skippedDuplicate: true };
    }
    list[existingIdx] = sanitized;
  } else {
    list.unshift(sanitized);
  }

  list.sort((a, b) => b.startedAt - a.startedAt);
  loaded.map[sanitized.projectId] = list.slice(0, MAX_OPERATIONS_PER_PROJECT);
  return writeRawMap(loaded.map, storage);
}

/**
 * Transitions an existing operation record to a terminal state in its originating project scope.
 * Idempotent: duplicate completion/failure/cancel calls for the same id are ignored.
 */
export function completeAiOperation(
  input: CompleteAiOperationInput,
  storageOverride?: Storage | null,
): AiOpsWriteResult {
  if (typeof input?.projectId === 'string' && input.projectId.trim().startsWith('guest-')) {
    return { ok: true };
  }
  const id = sanitizeOptionalId(input.id, MAX_ID_LEN);
  if (!id || !isValidProjectId(input.projectId)) {
    return { ok: false, error: 'Invalid AI operation completion scope.' };
  }

  const storage = getStorage(storageOverride);
  const loaded = readRawMap(storage);
  if (loaded.hasMalformedStorage) {
    return { ok: false, error: loaded.storageWarning || 'Existing history storage is unreadable.' };
  }

  const list = loaded.map[input.projectId];
  if (!list) {
    return { ok: false, error: 'Originating AI operation record not found.' };
  }

  const idx = list.findIndex((r) => r.id === id);
  if (idx === -1) {
    return { ok: false, error: 'Originating AI operation record not found.' };
  }

  const existing = list[idx];
  if (isTerminalAiOperationStatus(existing.status)) {
    return { ok: true, skippedDuplicate: true };
  }

  const completedAt =
    typeof input.completedAt === 'number' && Number.isFinite(input.completedAt)
      ? Math.max(existing.startedAt, Math.round(input.completedAt))
      : Math.max(existing.startedAt, Date.now());

  const updated: AiOperationRecord = {
    ...existing,
    status: input.status,
    completedAt,
    durationMs: Math.max(0, completedAt - existing.startedAt),
    summary: input.summary
      ? sanitizeAiOpText(input.summary, MAX_SUMMARY_LEN, input.extraSecrets) || existing.summary
      : existing.summary,
  };

  if (input.fileRef) {
    const cleanedRef = sanitizeFileRef(input.fileRef);
    if (cleanedRef) updated.fileRef = cleanedRef;
  }

  if (input.errorSummary) {
    const cleanedErr = sanitizeAiOpText(input.errorSummary, MAX_ERROR_LEN, input.extraSecrets);
    if (cleanedErr) updated.errorSummary = cleanedErr;
  }

  const nextList = [...list];
  nextList[idx] = updated;
  loaded.map[input.projectId] = nextList;
  return writeRawMap(loaded.map, storage);
}

/**
 * Loads validated AI operation history for either a single project or all projects.
 * Records are returned newest-first. Never mutates storage on read.
 */
export function loadAiOperationHistory(
  projectId?: string | null,
  storageOverride?: Storage | null,
): AiOpsHistoryLoadResult {
  const storage = getStorage(storageOverride);
  const loaded = readRawMap(storage);

  if (projectId !== undefined && projectId !== null) {
    if (!isValidProjectId(projectId) || projectId.trim().startsWith('guest-')) {
      return {
        records: [],
        invalidEntryCount: loaded.invalidEntryCount,
        hasMalformedStorage: loaded.hasMalformedStorage,
        storageWarning: loaded.storageWarning,
      };
    }
    const scoped = loaded.map[projectId] ? [...loaded.map[projectId]] : [];
    scoped.sort((a, b) => b.startedAt - a.startedAt);
    return {
      records: scoped,
      invalidEntryCount: loaded.invalidEntryCount,
      hasMalformedStorage: loaded.hasMalformedStorage,
      storageWarning: loaded.storageWarning,
    };
  }

  const all: AiOperationRecord[] = [];
  for (const entries of Object.values(loaded.map)) {
    all.push(...entries);
  }
  all.sort((a, b) => b.startedAt - a.startedAt);
  return {
    records: all,
    invalidEntryCount: loaded.invalidEntryCount,
    hasMalformedStorage: loaded.hasMalformedStorage,
    storageWarning: loaded.storageWarning,
  };
}

/**
 * Deletes only the specified AI operation record IDs belonging to `projectId`.
 * Leaves unselected records and all other projects untouched.
 */
export function deleteAiOperationsByIds(
  projectId: string,
  ids: ReadonlyArray<string>,
  storageOverride?: Storage | null,
): { ok: boolean; removedIds: string[]; failedIds: string[]; error?: string } {
  if (!isValidProjectId(projectId)) {
    return { ok: false, removedIds: [], failedIds: [...ids], error: 'Invalid project id.' };
  }
  if (projectId.trim().startsWith('guest-')) {
    return { ok: false, removedIds: [], failedIds: [...ids], error: 'Guest sessions have no persistent AI operation history.' };
  }
  const storage = getStorage(storageOverride);
  const loaded = readRawMap(storage);
  if (loaded.hasMalformedStorage) {
    return {
      ok: false,
      removedIds: [],
      failedIds: [...ids],
      error: loaded.storageWarning || 'Existing history storage is unreadable.',
    };
  }
  const current = loaded.map[projectId] ? [...loaded.map[projectId]] : [];
  const wanted = new Set(ids);
  const remaining = current.filter((r) => !wanted.has(r.id));
  const removedIds = current.filter((r) => wanted.has(r.id)).map((r) => r.id);
  const removedSet = new Set(removedIds);
  const failedIds = ids.filter((id) => !removedSet.has(id));
  if (removedIds.length === 0) {
    return { ok: true, removedIds: [], failedIds };
  }
  if (remaining.length === 0) {
    delete loaded.map[projectId];
  } else {
    loaded.map[projectId] = remaining;
  }
  const res = writeRawMap(loaded.map, storage);
  if (!res.ok) {
    return { ok: false, removedIds: [], failedIds: [...ids], error: res.error };
  }
  return { ok: true, removedIds, failedIds };
}

/**
 * Deletes AI operation history strictly for the specified projectId.
 */
export function deleteAiOperationsForProject(
  projectId: string,
  storageOverride?: Storage | null,
): AiOpsWriteResult {
  if (!isValidProjectId(projectId)) {
    return { ok: false, error: 'Invalid project id.' };
  }
  if (projectId.trim().startsWith('guest-')) {
    return { ok: true };
  }
  const storage = getStorage(storageOverride);
  const loaded = readRawMap(storage);
  if (loaded.hasMalformedStorage) {
    return { ok: false, error: loaded.storageWarning || 'Existing history storage is unreadable.' };
  }
  if (!(projectId in loaded.map)) {
    return { ok: true };
  }
  delete loaded.map[projectId];
  return writeRawMap(loaded.map, storage);
}

/**
 * Clears all AI operation history records across projects (explicit user action only).
 * Does not touch saved files (`gb-coder-history`) or project records.
 */
export function clearAllAiOperations(storageOverride?: Storage | null): AiOpsWriteResult {
  const storage = getStorage(storageOverride);
  if (!storage) return { ok: false, error: 'Browser storage unavailable.' };
  try {
    storage.removeItem(AI_OPS_HISTORY_STORAGE_KEY);
    dispatchHistoryChanged();
    return { ok: true };
  } catch {
    return { ok: false, error: 'Failed to clear AI operation history.' };
  }
}

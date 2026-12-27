/**
 * Browser Storage State Lab Store (Issue #69 / F-P11B-02).
 *
 * Security & architecture invariants:
 * - Static previews use `sandbox="allow-scripts"` WITHOUT `allow-same-origin`.
 *   Parent code therefore does NOT access arbitrary preview-origin storage, and
 *   this module never weakens the iframe sandbox, CSP, COOP, or COEP.
 * - Simulated storage types (`localStorage`, `sessionStorage`, `cookies`) are
 *   explicitly labeled `SIMULATED` and operate in isolated lab collections ONLY.
 * - Never reads or writes real parent `document.cookie`, unrelated
 *   `localStorage` keys, IndexedDB databases, or CacheStorage caches.
 * - Never calls `localStorage.clear()`.
 * - Unsupported preview-origin types (`indexedDB`, `cacheStorage`) are reported
 *   honestly as `unavailable`.
 * - Normal-project simulated `localStorage` & persistent simulated cookies use
 *   a project-scoped key `gb-coder-storage-lab-v1:<encodedProjectId>`.
 * - Simulated `sessionStorage` and session cookies stay in volatile tab memory.
 * - Guest-session lab state (`isGuestProjectId(contextId)`) stays strictly in
 *   volatile tab memory and is wiped on `clearGuestStorageLab(projectId)`.
 */
import { isGuestProjectId } from '../guest/guestIdentity.ts';

export const STORAGE_LAB_KEY_PREFIX = 'gb-coder-storage-lab-v1:';
export const STORAGE_LAB_SCHEMA_VERSION = 1;
export const MAX_LAB_ENTRIES_PER_COLLECTION = 100;
export const MAX_LAB_KEY_LENGTH = 128;
export const MAX_LAB_VALUE_LENGTH = 16 * 1024; // 16 KiB
export const MAX_LAB_IMPORT_BYTES = 256 * 1024; // 256 KiB

export type LabStorageKind =
  | 'localStorage'
  | 'sessionStorage'
  | 'cookies'
  | 'indexedDB'
  | 'cacheStorage';

export type SupportedLabStorageKind = 'localStorage' | 'sessionStorage' | 'cookies';
export type LabCapabilityMode = 'simulated' | 'unavailable';
export type LabValueFormat = 'text' | 'json';
export type LabImportConflictStrategy = 'skip' | 'overwrite';

export interface LabStorageCapability {
  kind: LabStorageKind;
  label: string;
  mode: LabCapabilityMode;
  access: 'read-write' | 'unavailable';
  persistence: 'project-scoped' | 'session-only' | 'none';
  simulated: boolean;
  reason: string;
}

export interface LabEntry {
  key: string;
  value: string;
  format: LabValueFormat;
  updatedAt: number;
  /** Cookie-only optional attributes (simulated). */
  cookiePath?: string;
  cookiePersistent?: boolean;
}

export interface LabOperationResult {
  ok: boolean;
  error?: string;
  quotaExceeded?: boolean;
  entries?: LabEntry[];
}

export interface LabExportPayload {
  schemaVersion: typeof STORAGE_LAB_SCHEMA_VERSION;
  storageKind: SupportedLabStorageKind;
  simulated: true;
  contextKind: 'project' | 'guest';
  contextLabel: string;
  exportedAt: number;
  entries: LabEntry[];
}

export interface LabImportResult {
  ok: boolean;
  error?: string;
  addedCount: number;
  overwrittenCount: number;
  skippedCount: number;
  entries?: LabEntry[];
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const STORAGE_LAB_CAPABILITIES: ReadonlyArray<LabStorageCapability> = [
  {
    kind: 'localStorage',
    label: 'localStorage',
    mode: 'simulated',
    access: 'read-write',
    persistence: 'project-scoped',
    simulated: true,
    reason:
      'SIMULATED virtual key-value store isolated per project (in-memory only for guest sessions). Does not expose parent application localStorage.',
  },
  {
    kind: 'sessionStorage',
    label: 'sessionStorage',
    mode: 'simulated',
    access: 'read-write',
    persistence: 'session-only',
    simulated: true,
    reason:
      'SIMULATED virtual tab-session key-value store. Resets on browser reload or guest session end. Does not expose parent sessionStorage.',
  },
  {
    kind: 'cookies',
    label: 'Cookies',
    mode: 'simulated',
    access: 'read-write',
    persistence: 'project-scoped',
    simulated: true,
    reason:
      'SIMULATED virtual cookie jar with path and session/persistent metadata. Never reads or writes real browser cookies or auth tokens.',
  },
  {
    kind: 'indexedDB',
    label: 'IndexedDB',
    mode: 'unavailable',
    access: 'unavailable',
    persistence: 'none',
    simulated: false,
    reason:
      'Real preview-origin IndexedDB inspection is unavailable because static previews run inside an opaque sandbox ("allow-scripts" without "allow-same-origin"). Use Storage Footprint Explorer for application-level database accounting.',
  },
  {
    kind: 'cacheStorage',
    label: 'CacheStorage',
    mode: 'unavailable',
    access: 'unavailable',
    persistence: 'none',
    simulated: false,
    reason:
      'Real preview-origin CacheStorage inspection is unavailable under the opaque sandbox boundary. Use Storage Footprint Explorer for safe app-owned cache inspection and cleanup.',
  },
];

export function isSupportedLabStorageKind(kind: string): kind is SupportedLabStorageKind {
  return kind === 'localStorage' || kind === 'sessionStorage' || kind === 'cookies';
}

export function getLabCapability(kind: LabStorageKind): LabStorageCapability {
  return (
    STORAGE_LAB_CAPABILITIES.find((c) => c.kind === kind) ?? STORAGE_LAB_CAPABILITIES[0]
  );
}

// Volatile tab-memory stores:
// - Session storage (all contexts)
// - Guest storage (all kinds for guest-* IDs)
const memoryStores = new Map<string, Map<string, LabEntry>>();

function memoryKey(contextId: string, kind: SupportedLabStorageKind): string {
  return `${contextId}::${kind}`;
}

function persistedKey(contextId: string): string {
  return `${STORAGE_LAB_KEY_PREFIX}${encodeURIComponent(contextId)}`;
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validateLabKey(rawKey: string): { ok: boolean; key?: string; error?: string } {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) {
    return { ok: false, error: 'Key cannot be empty.' };
  }
  if (key.length > MAX_LAB_KEY_LENGTH) {
    return { ok: false, error: `Key must be ${MAX_LAB_KEY_LENGTH} characters or fewer.` };
  }
  if (hasControlChars(key)) {
    return { ok: false, error: 'Key cannot contain control characters.' };
  }
  if (DANGEROUS_KEYS.has(key)) {
    return { ok: false, error: `Key "${key}" is reserved and disallowed for safety.` };
  }
  return { ok: true, key };
}

export function validateLabValue(
  rawValue: string,
  format: LabValueFormat,
): { ok: boolean; value?: string; error?: string } {
  if (typeof rawValue !== 'string') {
    return { ok: false, error: 'Value must be a string.' };
  }
  if (rawValue.length > MAX_LAB_VALUE_LENGTH) {
    return {
      ok: false,
      error: `Value exceeds the ${MAX_LAB_VALUE_LENGTH} character lab limit.`,
    };
  }
  if (format === 'json') {
    try {
      JSON.parse(rawValue);
    } catch {
      return { ok: false, error: 'Invalid JSON syntax.' };
    }
  }
  return { ok: true, value: rawValue };
}

function sanitizeCookiePath(rawPath?: string): string {
  const trimmed = (rawPath ?? '/').trim();
  if (!trimmed || !trimmed.startsWith('/') || hasControlChars(trimmed)) return '/';
  return trimmed.slice(0, 64);
}

interface PersistedLabBucket {
  schemaVersion: 1;
  localStorage: LabEntry[];
  cookies: LabEntry[];
}

function sanitizeLoadedEntries(raw: unknown): LabEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LabEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<LabEntry>;
    const keyCheck = validateLabKey(typeof rec.key === 'string' ? rec.key : '');
    if (!keyCheck.ok || !keyCheck.key || seen.has(keyCheck.key)) continue;
    const format: LabValueFormat = rec.format === 'json' ? 'json' : 'text';
    if (typeof rec.value !== 'string' || rec.value.length > MAX_LAB_VALUE_LENGTH) continue;
    seen.add(keyCheck.key);
    out.push({
      key: keyCheck.key,
      value: rec.value,
      format,
      updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
      ...(rec.cookiePath !== undefined ? { cookiePath: sanitizeCookiePath(rec.cookiePath) } : {}),
      ...(typeof rec.cookiePersistent === 'boolean' ? { cookiePersistent: rec.cookiePersistent } : {}),
    });
    if (out.length >= MAX_LAB_ENTRIES_PER_COLLECTION) break;
  }
  return out;
}

function readPersistedBucket(contextId: string): { bucket: PersistedLabBucket; warning?: string } {
  const empty: PersistedLabBucket = {
    schemaVersion: 1,
    localStorage: [],
    cookies: [],
  };
  if (isGuestProjectId(contextId) || typeof localStorage === 'undefined') {
    return { bucket: empty };
  }
  try {
    const raw = localStorage.getItem(persistedKey(contextId));
    if (!raw) return { bucket: empty };
    const parsed = JSON.parse(raw) as Partial<PersistedLabBucket>;
    if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1) {
      return {
        bucket: empty,
        warning: 'Existing lab data had an invalid schema and was ignored.',
      };
    }
    return {
      bucket: {
        schemaVersion: 1,
        localStorage: sanitizeLoadedEntries(parsed.localStorage),
        cookies: sanitizeLoadedEntries(parsed.cookies),
      },
    };
  } catch {
    return {
      bucket: empty,
      warning: 'Could not read persisted lab state (corrupted or blocked storage).',
    };
  }
}

function writePersistedBucket(
  contextId: string,
  bucket: PersistedLabBucket,
): { ok: boolean; quotaExceeded?: boolean; error?: string } {
  if (isGuestProjectId(contextId)) return { ok: true };
  if (typeof localStorage === 'undefined') {
    return { ok: false, error: 'Browser storage is unavailable in this environment.' };
  }
  try {
    const serialized = JSON.stringify(bucket);
    if (bucket.localStorage.length === 0 && bucket.cookies.length === 0) {
      localStorage.removeItem(persistedKey(contextId));
    } else {
      localStorage.setItem(persistedKey(contextId), serialized);
    }
    return { ok: true };
  } catch (err) {
    const isQuota =
      (err as { name?: string })?.name === 'QuotaExceededError' ||
      (err as { code?: number })?.code === 22;
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota
        ? 'Browser storage quota exceeded while saving simulated lab state.'
        : (err instanceof Error ? err.message : 'Failed to persist simulated lab state.'),
    };
  }
}

function getMemoryMap(contextId: string, kind: SupportedLabStorageKind): Map<string, LabEntry> {
  const k = memoryKey(contextId, kind);
  let map = memoryStores.get(k);
  if (!map) {
    map = new Map<string, LabEntry>();
    memoryStores.set(k, map);
  }
  return map;
}

function sortEntries(entries: LabEntry[]): LabEntry[] {
  return [...entries].sort((a, b) => a.key.localeCompare(b.key));
}

export function listLabEntries(
  contextId: string,
  kind: SupportedLabStorageKind,
): { entries: LabEntry[]; warning?: string } {
  if (!contextId) return { entries: [] };
  if (isGuestProjectId(contextId) || kind === 'sessionStorage') {
    return { entries: sortEntries(Array.from(getMemoryMap(contextId, kind).values())) };
  }
  const { bucket, warning } = readPersistedBucket(contextId);
  if (kind === 'localStorage') {
    return { entries: sortEntries(bucket.localStorage), warning };
  }
  // Cookies: merge persisted cookies and session-only cookies from tab memory.
  const sessionCookies = Array.from(getMemoryMap(contextId, 'cookies').values());
  const byKey = new Map<string, LabEntry>();
  for (const c of bucket.cookies) byKey.set(c.key, c);
  for (const c of sessionCookies) byKey.set(c.key, c);
  return { entries: sortEntries(Array.from(byKey.values())), warning };
}

function saveCollection(
  contextId: string,
  kind: SupportedLabStorageKind,
  nextEntries: LabEntry[],
): LabOperationResult {
  if (nextEntries.length > MAX_LAB_ENTRIES_PER_COLLECTION) {
    return {
      ok: false,
      error: `Collection limit reached (${MAX_LAB_ENTRIES_PER_COLLECTION} entries).`,
    };
  }
  if (isGuestProjectId(contextId) || kind === 'sessionStorage') {
    const map = getMemoryMap(contextId, kind);
    map.clear();
    for (const entry of nextEntries) {
      map.set(entry.key, entry);
    }
    return { ok: true, entries: sortEntries(nextEntries) };
  }

  const { bucket } = readPersistedBucket(contextId);
  if (kind === 'localStorage') {
    const writeRes = writePersistedBucket(contextId, {
      ...bucket,
      localStorage: nextEntries,
    });
    if (!writeRes.ok) return { ok: false, error: writeRes.error, quotaExceeded: writeRes.quotaExceeded };
    return { ok: true, entries: sortEntries(nextEntries) };
  }

  // Cookies: persistent cookies write to project bucket; session cookies live in tab memory.
  const persistentCookies = nextEntries.filter((e) => e.cookiePersistent !== false);
  const sessionCookies = nextEntries.filter((e) => e.cookiePersistent === false);
  const writeRes = writePersistedBucket(contextId, {
    ...bucket,
    cookies: persistentCookies,
  });
  if (!writeRes.ok) return { ok: false, error: writeRes.error, quotaExceeded: writeRes.quotaExceeded };
  const mem = getMemoryMap(contextId, 'cookies');
  mem.clear();
  for (const entry of sessionCookies) {
    mem.set(entry.key, entry);
  }
  return { ok: true, entries: sortEntries(nextEntries) };
}

export function addLabEntry(
  contextId: string,
  kind: SupportedLabStorageKind,
  input: {
    key: string;
    value: string;
    format: LabValueFormat;
    cookiePath?: string;
    cookiePersistent?: boolean;
  },
): LabOperationResult {
  if (!contextId) return { ok: false, error: 'No active project or guest context.' };
  const keyCheck = validateLabKey(input.key);
  if (!keyCheck.ok || !keyCheck.key) return { ok: false, error: keyCheck.error };
  const valCheck = validateLabValue(input.value, input.format);
  if (!valCheck.ok || valCheck.value === undefined) return { ok: false, error: valCheck.error };

  const current = listLabEntries(contextId, kind).entries;
  if (current.some((e) => e.key === keyCheck.key)) {
    return {
      ok: false,
      error: `Key "${keyCheck.key}" already exists. Edit the existing entry instead.`,
    };
  }
  if (current.length >= MAX_LAB_ENTRIES_PER_COLLECTION) {
    return {
      ok: false,
      error: `Maximum of ${MAX_LAB_ENTRIES_PER_COLLECTION} entries reached for ${kind}.`,
    };
  }

  const nextEntry: LabEntry = {
    key: keyCheck.key,
    value: valCheck.value,
    format: input.format,
    updatedAt: Date.now(),
    ...(kind === 'cookies'
      ? {
          cookiePath: sanitizeCookiePath(input.cookiePath),
          cookiePersistent: input.cookiePersistent !== false,
        }
      : {}),
  };

  return saveCollection(contextId, kind, [...current, nextEntry]);
}

export function updateLabEntry(
  contextId: string,
  kind: SupportedLabStorageKind,
  originalKey: string,
  input: {
    value: string;
    format: LabValueFormat;
    cookiePath?: string;
    cookiePersistent?: boolean;
  },
): LabOperationResult {
  if (!contextId) return { ok: false, error: 'No active project or guest context.' };
  const valCheck = validateLabValue(input.value, input.format);
  if (!valCheck.ok || valCheck.value === undefined) return { ok: false, error: valCheck.error };

  const current = listLabEntries(contextId, kind).entries;
  const idx = current.findIndex((e) => e.key === originalKey);
  if (idx === -1) {
    return { ok: false, error: `Entry "${originalKey}" no longer exists.` };
  }

  const updated: LabEntry = {
    ...current[idx],
    value: valCheck.value,
    format: input.format,
    updatedAt: Date.now(),
    ...(kind === 'cookies'
      ? {
          cookiePath: sanitizeCookiePath(input.cookiePath ?? current[idx].cookiePath),
          cookiePersistent:
            input.cookiePersistent !== undefined
              ? input.cookiePersistent
              : current[idx].cookiePersistent !== false,
        }
      : {}),
  };

  const next = [...current];
  next[idx] = updated;
  return saveCollection(contextId, kind, next);
}

export function removeLabEntry(
  contextId: string,
  kind: SupportedLabStorageKind,
  key: string,
): LabOperationResult {
  if (!contextId) return { ok: false, error: 'No active project or guest context.' };
  const current = listLabEntries(contextId, kind).entries;
  const next = current.filter((e) => e.key !== key);
  if (next.length === current.length) {
    return { ok: false, error: `Entry "${key}" not found.` };
  }
  return saveCollection(contextId, kind, next);
}

/**
 * Clears ONLY the selected lab-owned collection for `contextId`.
 * Never calls `localStorage.clear()` and never affects other projects or app keys.
 */
export function clearLabCollection(
  contextId: string,
  kind: SupportedLabStorageKind,
): LabOperationResult {
  if (!contextId) return { ok: false, error: 'No active project or guest context.' };
  return saveCollection(contextId, kind, []);
}

/** Clears all volatile guest-scoped lab collections on guest session end. */
export function clearGuestStorageLab(projectId: string | null | undefined): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  for (const kind of ['localStorage', 'sessionStorage', 'cookies'] as const) {
    memoryStores.delete(memoryKey(projectId, kind));
  }
}

export function exportLabStateJson(
  contextId: string,
  contextLabel: string,
  kind: SupportedLabStorageKind,
): string {
  const { entries } = listLabEntries(contextId, kind);
  const payload: LabExportPayload = {
    schemaVersion: STORAGE_LAB_SCHEMA_VERSION,
    storageKind: kind,
    simulated: true,
    contextKind: isGuestProjectId(contextId) ? 'guest' : 'project',
    contextLabel,
    exportedAt: Date.now(),
    entries,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Imports a validated JSON lab-state document into `(contextId, kind)`.
 * Rejects malformed JSON, unsupported schema versions, mismatched storage types,
 * oversized payloads, dangerous object keys, and invalid entries without
 * mutating existing entries.
 */
export function importLabStateJson(
  contextId: string,
  kind: SupportedLabStorageKind,
  rawJson: string,
  conflictStrategy: LabImportConflictStrategy = 'skip',
): LabImportResult {
  if (!contextId) {
    return { ok: false, error: 'No active project or guest context.', addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
  }
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, error: 'Import payload is empty.', addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
  }
  if (rawJson.length > MAX_LAB_IMPORT_BYTES) {
    return {
      ok: false,
      error: `Import payload exceeds the ${MAX_LAB_IMPORT_BYTES} byte safety limit.`,
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson, (k, v) => {
      if (DANGEROUS_KEYS.has(k)) {
        throw new Error(`Disallowed key "${k}" detected in import payload.`);
      }
      return v;
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `Invalid import JSON: ${err.message}` : 'Invalid import JSON.',
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Import payload must be a JSON object.', addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
  }

  const obj = parsed as Partial<LabExportPayload>;
  if (obj.schemaVersion !== STORAGE_LAB_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported schemaVersion "${String(obj.schemaVersion)}". Expected ${STORAGE_LAB_SCHEMA_VERSION}.`,
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }
  if (!obj.storageKind || obj.storageKind !== kind) {
    return {
      ok: false,
      error: `Import storageKind "${String(obj.storageKind)}" does not match active collection "${kind}".`,
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }
  if (!Array.isArray(obj.entries)) {
    return { ok: false, error: 'Import payload is missing an entries array.', addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
  }
  if (obj.entries.length > MAX_LAB_ENTRIES_PER_COLLECTION) {
    return {
      ok: false,
      error: `Import contains ${obj.entries.length} entries (limit is ${MAX_LAB_ENTRIES_PER_COLLECTION}).`,
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }

  const validatedIncoming: LabEntry[] = [];
  const seenIncoming = new Set<string>();
  for (let i = 0; i < obj.entries.length; i += 1) {
    const raw = obj.entries[i] as Partial<LabEntry> | null;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: `Entry #${i + 1} is malformed.`, addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
    }
    const keyCheck = validateLabKey(typeof raw.key === 'string' ? raw.key : '');
    if (!keyCheck.ok || !keyCheck.key) {
      return { ok: false, error: `Entry #${i + 1}: ${keyCheck.error}`, addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
    }
    if (seenIncoming.has(keyCheck.key)) {
      return { ok: false, error: `Duplicate key "${keyCheck.key}" in import payload.`, addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
    }
    seenIncoming.add(keyCheck.key);
    const format: LabValueFormat = raw.format === 'json' ? 'json' : 'text';
    const valCheck = validateLabValue(typeof raw.value === 'string' ? raw.value : '', format);
    if (!valCheck.ok || valCheck.value === undefined) {
      return { ok: false, error: `Entry "${keyCheck.key}": ${valCheck.error}`, addedCount: 0, overwrittenCount: 0, skippedCount: 0 };
    }
    validatedIncoming.push({
      key: keyCheck.key,
      value: valCheck.value,
      format,
      updatedAt: Date.now(),
      ...(kind === 'cookies'
        ? {
            cookiePath: sanitizeCookiePath(raw.cookiePath),
            cookiePersistent: raw.cookiePersistent !== false,
          }
        : {}),
    });
  }

  const currentMap = new Map<string, LabEntry>();
  for (const e of listLabEntries(contextId, kind).entries) {
    currentMap.set(e.key, e);
  }

  let addedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;
  for (const inc of validatedIncoming) {
    if (currentMap.has(inc.key)) {
      if (conflictStrategy === 'overwrite') {
        currentMap.set(inc.key, inc);
        overwrittenCount += 1;
      } else {
        skippedCount += 1;
      }
    } else {
      currentMap.set(inc.key, inc);
      addedCount += 1;
    }
  }

  if (currentMap.size > MAX_LAB_ENTRIES_PER_COLLECTION) {
    return {
      ok: false,
      error: `Import would exceed the ${MAX_LAB_ENTRIES_PER_COLLECTION} entry limit.`,
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }

  const saved = saveCollection(contextId, kind, Array.from(currentMap.values()));
  if (!saved.ok) {
    return {
      ok: false,
      error: saved.error,
      addedCount: 0,
      overwrittenCount: 0,
      skippedCount: 0,
    };
  }

  return {
    ok: true,
    addedCount,
    overwrittenCount,
    skippedCount,
    entries: saved.entries,
  };
}

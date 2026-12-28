/**
 * Project-scoped Debug & Run Lab Store
 * (Issues #51, #122, #52, #53, #123, #126).
 *
 * Isolation & safety invariants:
 * - Normal projects persist bounded records in dedicated IndexedDB
 *   `gb-coder-debug-lab` (never large outputs in localStorage).
 * - Guest sessions (`isGuestProjectId(projectId)`) live STRICTLY in volatile
 *   in-memory Maps and are wiped completely by `clearGuestDebugLab(projectId)`.
 * - Every mutating operation enforces project ownership and bounds retention.
 * - Persistence writes are coalesced per project so error storms never spawn
 *   unbounded IndexedDB transactions.
 * - Secret scrubbing is applied automatically to stored error messages,
 *   stacks, captured outputs, and exported comparisons.
 */
import { isGuestProjectId } from '../guest/guestIdentity.ts';
import {
  DEBUG_LAB_DB_NAME,
  DEBUG_LAB_DB_VERSION,
  DEBUG_LAB_MAX_BUILDS,
  DEBUG_LAB_MAX_COMPARISONS,
  DEBUG_LAB_MAX_DETERMINISM_PRESETS,
  DEBUG_LAB_MAX_ERRORS,
  DEBUG_LAB_MAX_RUNS,
  DEBUG_LAB_MAX_TESTS,
  DEBUG_LAB_MAX_TEXT_BYTES,
  DEBUG_LAB_MAX_VARIANTS,
  DEFAULT_DETERMINISM_CONFIG,
  type BuildTrailRecord,
  type DeterminismConfig,
  type DeterminismPreset,
  type ErrorSeverity,
  type ErrorTimelineEntry,
  type ErrorTimelineSource,
  type GeneratedTestRecord,
  type InputVariantRecord,
  type OutputComparisonRecord,
  type RunDiagnostic,
  type RunRecord,
} from './debugLabTypes.ts';
import { redactCommonSecrets } from './outputCompare.ts';

export interface ProjectDebugLabState {
  runs: RunRecord[];
  errors: ErrorTimelineEntry[];
  builds: BuildTrailRecord[];
  comparisons: OutputComparisonRecord[];
  variants: InputVariantRecord[];
  tests: GeneratedTestRecord[];
  determinism: DeterminismConfig;
  collectionPaused: boolean;
}

function emptyProjectState(): ProjectDebugLabState {
  return {
    runs: [],
    errors: [],
    builds: [],
    comparisons: [],
    variants: [],
    tests: [],
    determinism: { ...DEFAULT_DETERMINISM_CONFIG, presets: [] },
    collectionPaused: false,
  };
}

function makeId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
    }
  } catch {
    // fallback
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function capText(text: string): string {
  const safe = redactCommonSecrets(text ?? '');
  if (safe.length <= DEBUG_LAB_MAX_TEXT_BYTES) return safe;
  return `${safe.slice(0, DEBUG_LAB_MAX_TEXT_BYTES)}\n... [truncated]`;
}

function capStack(stack?: string): string | undefined {
  if (!stack || typeof stack !== 'string') return undefined;
  const trimmed = redactCommonSecrets(stack).trim();
  if (!trimmed) return undefined;
  return trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}\n... [truncated]` : trimmed;
}

export function buildErrorFingerprint(input: {
  source: ErrorTimelineSource;
  severity: ErrorSeverity;
  message: string;
  path?: string;
  line?: number;
  column?: number;
  code?: string | number;
}): string {
  const normMsg = input.message.trim().slice(0, 240);
  // Editor and compiler syntax errors on different lines represent distinct issues
  const includeLine = input.source === 'editor' || input.source === 'compiler';
  const linePart = includeLine && input.line !== undefined ? `:${input.line}` : '';
  return `${input.source}|${input.severity}|${input.path ?? ''}${linePart}|${input.code ?? ''}|${normMsg}`;
}

const STORE_NAME = 'projectStates';
const PERSIST_DEBOUNCE_MS = 60;
const memoryCache = new Map<string, ProjectDebugLabState>();
const loadedProjects = new Set<string>();
const listeners = new Set<() => void>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
let dbPromise: Promise<IDBDatabase> | null = null;
let lastPersistError: string | null = null;

export function getLastDebugLabPersistError(): string | null {
  return lastPersistError;
}

function notify(): void {
  for (const l of listeners) {
    try {
      l();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeDebugLab(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getOrCreateCache(projectId: string): ProjectDebugLabState {
  let state = memoryCache.get(projectId);
  if (!state) {
    state = emptyProjectState();
    memoryCache.set(projectId, state);
  }
  return state;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DEBUG_LAB_DB_NAME, DEBUG_LAB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'projectId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open debug lab database'));
    };
  });
  return dbPromise;
}

async function persistProjectStateNow(projectId: string): Promise<void> {
  if (!projectId || isGuestProjectId(projectId)) return;
  const state = memoryCache.get(projectId);
  if (!state) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      tx.objectStore(STORE_NAME).put({ projectId, ...state });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    lastPersistError = null;
  } catch (err) {
    lastPersistError = err instanceof Error ? err.message : String(err);
  }
}

function schedulePersistProjectState(projectId: string): void {
  if (!projectId || isGuestProjectId(projectId)) return;
  const existing = persistTimers.get(projectId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    persistTimers.delete(projectId);
    void persistProjectStateNow(projectId);
  }, PERSIST_DEBOUNCE_MS);
  persistTimers.set(projectId, timer);
}

export async function flushDebugLabPersistence(projectId?: string): Promise<void> {
  if (projectId) {
    const existing = persistTimers.get(projectId);
    if (existing) {
      clearTimeout(existing);
      persistTimers.delete(projectId);
    }
    await persistProjectStateNow(projectId);
    return;
  }
  const pending = Array.from(persistTimers.keys());
  for (const pid of pending) {
    const t = persistTimers.get(pid);
    if (t) clearTimeout(t);
    persistTimers.delete(pid);
    await persistProjectStateNow(pid);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void flushDebugLabPersistence();
  });
}

export async function closeDebugLabDb(): Promise<void> {
  for (const t of persistTimers.values()) clearTimeout(t);
  persistTimers.clear();
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db.close();
  } catch {
    // ignore
  } finally {
    dbPromise = null;
  }
}

function isValidObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeErrors(raw: unknown): ErrorTimelineEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is ErrorTimelineEntry => isValidObject(e) && typeof e.id === 'string' && typeof e.message === 'string' && typeof e.fingerprint === 'string')
    .slice(0, DEBUG_LAB_MAX_ERRORS)
    .map((e) => ({
      ...e,
      occurrenceCount: typeof e.occurrenceCount === 'number' && Number.isFinite(e.occurrenceCount) ? Math.max(1, e.occurrenceCount) : 1,
      firstSeenAt: typeof e.firstSeenAt === 'number' && Number.isFinite(e.firstSeenAt) ? e.firstSeenAt : Date.now(),
      lastSeenAt: typeof e.lastSeenAt === 'number' && Number.isFinite(e.lastSeenAt) ? e.lastSeenAt : Date.now(),
      timestamps: Array.isArray(e.timestamps) ? e.timestamps.filter((t) => typeof t === 'number' && Number.isFinite(t)).slice(-20) : [],
    }));
}

function sanitizeRuns(raw: unknown): RunRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is RunRecord => isValidObject(r) && typeof r.runId === 'string' && typeof r.projectId === 'string')
    .slice(0, DEBUG_LAB_MAX_RUNS)
    .map((r) => ({
      ...r,
      inputText: typeof r.inputText === 'string' ? r.inputText : '',
      stdout: typeof r.stdout === 'string' ? r.stdout : '',
      stderr: typeof r.stderr === 'string' ? r.stderr : '',
      output: typeof r.output === 'string' ? r.output : '',
      diagnostics: Array.isArray(r.diagnostics) ? r.diagnostics.filter((d) => isValidObject(d) && typeof d.message === 'string') : [],
    }));
}

function sanitizeBuilds(raw: unknown): BuildTrailRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((b): b is BuildTrailRecord => isValidObject(b) && typeof b.buildId === 'string' && typeof b.projectId === 'string')
    .slice(0, DEBUG_LAB_MAX_BUILDS)
    .map((b) => ({
      ...b,
      diagnostics: Array.isArray(b.diagnostics) ? b.diagnostics.filter((d) => isValidObject(d) && typeof d.message === 'string') : [],
      errorCount: typeof b.errorCount === 'number' && Number.isFinite(b.errorCount) ? b.errorCount : 0,
      warningCount: typeof b.warningCount === 'number' && Number.isFinite(b.warningCount) ? b.warningCount : 0,
      durationMs: typeof b.durationMs === 'number' && Number.isFinite(b.durationMs) ? Math.max(0, b.durationMs) : 0,
    }));
}

function sanitizePresets(raw: unknown): DeterminismPreset[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (p): p is DeterminismPreset =>
        isValidObject(p) &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        typeof p.fixedIsoDate === 'string' &&
        typeof p.seed === 'string' &&
        Number.isFinite(Date.parse(p.fixedIsoDate)),
    )
    .slice(0, DEBUG_LAB_MAX_DETERMINISM_PRESETS);
}

export async function hydrateDebugLabProject(projectId: string): Promise<ProjectDebugLabState> {
  if (!projectId) return emptyProjectState();
  if (isGuestProjectId(projectId)) {
    loadedProjects.add(projectId);
    return getOrCreateCache(projectId);
  }
  if (loadedProjects.has(projectId)) {
    return getOrCreateCache(projectId);
  }
  try {
    const db = await openDb();
    const row = await new Promise<(ProjectDebugLabState & { projectId: string }) | undefined>(
      (resolve, reject) => {
        const tx = db.transaction([STORE_NAME], 'readonly');
        const req = tx.objectStore(STORE_NAME).get(projectId);
        req.onsuccess = () => resolve(req.result as (ProjectDebugLabState & { projectId: string }) | undefined);
        req.onerror = () => reject(req.error);
      },
    );
    const rawDet = isValidObject(row?.determinism) ? row.determinism : undefined;
    const detIso =
      rawDet && typeof rawDet.fixedIsoDate === 'string' && Number.isFinite(Date.parse(rawDet.fixedIsoDate))
        ? rawDet.fixedIsoDate
        : DEFAULT_DETERMINISM_CONFIG.fixedIsoDate;
    const merged: ProjectDebugLabState = {
      runs: sanitizeRuns(row?.runs),
      errors: sanitizeErrors(row?.errors),
      builds: sanitizeBuilds(row?.builds),
      comparisons: Array.isArray(row?.comparisons)
        ? row.comparisons.filter((c) => isValidObject(c) && typeof c.id === 'string').slice(0, DEBUG_LAB_MAX_COMPARISONS)
        : [],
      variants: Array.isArray(row?.variants)
        ? row.variants.filter((v) => isValidObject(v) && typeof v.id === 'string' && typeof v.name === 'string').slice(0, DEBUG_LAB_MAX_VARIANTS)
        : [],
      tests: Array.isArray(row?.tests)
        ? row.tests.filter((t) => isValidObject(t) && typeof t.id === 'string' && Array.isArray(t.assertions)).slice(0, DEBUG_LAB_MAX_TESTS)
        : [],
      determinism: {
        enabled: Boolean(rawDet?.enabled),
        fixedIsoDate: detIso,
        seed: rawDet && typeof rawDet.seed === 'string' && rawDet.seed.trim() ? rawDet.seed.trim().slice(0, 80) : DEFAULT_DETERMINISM_CONFIG.seed,
        updatedAt: rawDet && typeof rawDet.updatedAt === 'number' ? rawDet.updatedAt : 0,
        presets: sanitizePresets(rawDet?.presets),
      },
      collectionPaused: Boolean(row?.collectionPaused),
    };
    // Preserve any events collected before hydration completed
    const existing = memoryCache.get(projectId);
    if (existing) {
      const seenErr = new Set(merged.errors.map((e) => e.id));
      for (const e of existing.errors) {
        if (!seenErr.has(e.id)) merged.errors.unshift(e);
      }
      merged.errors = merged.errors.slice(0, DEBUG_LAB_MAX_ERRORS);
      const seenRuns = new Set(merged.runs.map((r) => r.runId));
      for (const r of existing.runs) {
        if (!seenRuns.has(r.runId)) merged.runs.unshift(r);
      }
      merged.runs = merged.runs.slice(0, DEBUG_LAB_MAX_RUNS);
      const seenBuilds = new Set(merged.builds.map((b) => b.buildId));
      for (const b of existing.builds) {
        if (!seenBuilds.has(b.buildId)) merged.builds.unshift(b);
      }
      merged.builds = merged.builds.slice(0, DEBUG_LAB_MAX_BUILDS);
    }
    memoryCache.set(projectId, merged);
    loadedProjects.add(projectId);
    notify();
    return merged;
  } catch {
    loadedProjects.add(projectId);
    return getOrCreateCache(projectId);
  }
}

export function getDebugLabState(projectId: string | null | undefined): ProjectDebugLabState {
  if (!projectId) return emptyProjectState();
  return getOrCreateCache(projectId);
}

export function clearGuestDebugLab(projectId: string | null | undefined): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  const t = persistTimers.get(projectId);
  if (t) {
    clearTimeout(t);
    persistTimers.delete(projectId);
  }
  memoryCache.delete(projectId);
  loadedProjects.delete(projectId);
  notify();
}

// ============================================================================
// #51 Error Timeline
// ============================================================================

export function setErrorCollectionPaused(projectId: string, paused: boolean): void {
  if (!projectId) return;
  const state = getOrCreateCache(projectId);
  state.collectionPaused = paused;
  notify();
  void flushDebugLabPersistence(projectId);
}

export interface ErrorTimelineEventInput {
  projectId: string;
  source: ErrorTimelineSource;
  runId: string;
  severity: ErrorSeverity;
  message: string;
  path?: string;
  line?: number;
  column?: number;
  code?: string | number;
  stack?: string;
  origin?: string;
  timestamp?: number;
}

function applyErrorEvent(state: ProjectDebugLabState, input: ErrorTimelineEventInput): ErrorTimelineEntry {
  const ts = input.timestamp ?? Date.now();
  const safeMsg = redactCommonSecrets(String(input.message || 'Unknown error')).slice(0, 1000);
  const safeStack = capStack(input.stack);
  const fingerprint = buildErrorFingerprint({
    source: input.source,
    severity: input.severity,
    message: safeMsg,
    path: input.path,
    line: input.line,
    column: input.column,
    code: input.code,
  });

  const existing = state.errors.find((e) => e.fingerprint === fingerprint && e.runId === input.runId);
  if (existing) {
    existing.occurrenceCount += 1;
    existing.lastSeenAt = ts;
    existing.resolved = false;
    existing.resolvedAt = undefined;
    if (safeStack && !existing.stack) existing.stack = safeStack;
    if (input.origin && !existing.origin) existing.origin = input.origin;
    existing.timestamps = [...existing.timestamps.slice(-19), ts];
    state.errors = [existing, ...state.errors.filter((e) => e.id !== existing.id)];
    return existing;
  }

  const entry: ErrorTimelineEntry = {
    id: makeId('err'),
    projectId: input.projectId,
    source: input.source,
    runId: input.runId,
    severity: input.severity,
    message: safeMsg,
    fingerprint,
    path: input.path,
    line: input.line,
    column: input.column,
    code: input.code,
    stack: safeStack,
    origin: input.origin,
    resolved: false,
    firstSeenAt: ts,
    lastSeenAt: ts,
    occurrenceCount: 1,
    timestamps: [ts],
  };

  state.errors = [entry, ...state.errors].slice(0, DEBUG_LAB_MAX_ERRORS);
  return entry;
}

export function recordErrorTimelineEvent(input: ErrorTimelineEventInput): ErrorTimelineEntry | null {
  if (!input.projectId) return null;
  const state = getOrCreateCache(input.projectId);
  if (state.collectionPaused) return null;
  const entry = applyErrorEvent(state, input);
  notify();
  schedulePersistProjectState(input.projectId);
  return entry;
}

/** High-throughput batched ingestion preventing render/IDB storms during error bursts. */
export function recordErrorTimelineBatch(
  projectId: string,
  events: Array<Omit<ErrorTimelineEventInput, 'projectId'>>,
): number {
  if (!projectId || events.length === 0) return 0;
  const state = getOrCreateCache(projectId);
  if (state.collectionPaused) return 0;
  let processed = 0;
  for (const ev of events) {
    applyErrorEvent(state, { ...ev, projectId });
    processed++;
  }
  notify();
  schedulePersistProjectState(projectId);
  return processed;
}

/**
 * Mirrors current Monaco editor markers into the Error Timeline (#51):
 * adds/updates active editor diagnostics and marks previously active editor
 * entries that are no longer present as resolved (preserving timeline history).
 */
export function syncEditorTimelineMarkers(
  projectId: string,
  markers: Array<{
    severity: ErrorSeverity;
    message: string;
    path?: string;
    line?: number;
    column?: number;
    code?: string | number;
  }>,
  timestamp?: number,
): void {
  if (!projectId) return;
  const state = getOrCreateCache(projectId);
  if (state.collectionPaused) return;
  const now = timestamp ?? Date.now();
  const activeFingerprints = new Set<string>();
  let changed = false;

  for (const m of markers) {
    if (m.severity !== 'error' && m.severity !== 'warning') continue;
    const safeMsg = redactCommonSecrets(String(m.message || 'Editor diagnostic')).slice(0, 1000);
    const fp = buildErrorFingerprint({
      source: 'editor',
      severity: m.severity,
      message: safeMsg,
      path: m.path,
      line: m.line,
      column: m.column,
      code: m.code,
    });
    activeFingerprints.add(fp);

    const existing = state.errors.find((e) => e.source === 'editor' && e.fingerprint === fp);
    if (existing) {
      if (existing.resolved) {
        existing.resolved = false;
        existing.resolvedAt = undefined;
        existing.lastSeenAt = now;
        existing.occurrenceCount += 1;
        existing.timestamps = [...existing.timestamps.slice(-19), now];
        changed = true;
      }
    } else {
      const entry: ErrorTimelineEntry = {
        id: makeId('err'),
        projectId,
        source: 'editor',
        runId: 'monaco-live',
        severity: m.severity,
        message: safeMsg,
        fingerprint: fp,
        path: m.path,
        line: m.line,
        column: m.column,
        code: m.code,
        origin: 'monaco',
        resolved: false,
        firstSeenAt: now,
        lastSeenAt: now,
        occurrenceCount: 1,
        timestamps: [now],
      };
      state.errors = [entry, ...state.errors].slice(0, DEBUG_LAB_MAX_ERRORS);
      changed = true;
    }
  }

  for (const e of state.errors) {
    if (e.source === 'editor' && !e.resolved && !activeFingerprints.has(e.fingerprint)) {
      e.resolved = true;
      e.resolvedAt = now;
      changed = true;
    }
  }

  if (changed) {
    notify();
    schedulePersistProjectState(projectId);
  }
}

export function resolveErrorsBySource(
  projectId: string,
  source: ErrorTimelineSource,
  timestamp?: number,
): number {
  if (!projectId) return 0;
  const state = getOrCreateCache(projectId);
  const now = timestamp ?? Date.now();
  let count = 0;
  for (const e of state.errors) {
    if (e.source === source && !e.resolved) {
      e.resolved = true;
      e.resolvedAt = now;
      count++;
    }
  }
  if (count > 0) {
    notify();
    schedulePersistProjectState(projectId);
  }
  return count;
}

export function clearErrorTimeline(projectId: string, sourceFilter?: ErrorTimelineSource | 'all'): void {
  if (!projectId) return;
  const state = getOrCreateCache(projectId);
  if (!sourceFilter || sourceFilter === 'all') {
    state.errors = [];
  } else {
    state.errors = state.errors.filter((e) => e.source !== sourceFilter);
  }
  notify();
  void flushDebugLabPersistence(projectId);
}

// ============================================================================
// #122 Compiler Error Trail
// ============================================================================

export function recordBuildTrail(input: {
  projectId: string;
  buildId?: string;
  toolchainId: string;
  language: string;
  label: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  startedAt: number;
  completedAt: number;
  durationMs?: number;
  diagnostics: RunDiagnostic[];
  summary: string;
}): BuildTrailRecord {
  const buildId = input.buildId ?? makeId('bld');
  const safeDiags = input.diagnostics.map((d) => ({
    ...d,
    message: redactCommonSecrets(d.message).slice(0, 1000),
  }));
  const record: BuildTrailRecord = {
    buildId,
    projectId: input.projectId,
    toolchainId: input.toolchainId,
    language: input.language,
    label: input.label,
    status: input.status,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    durationMs:
      typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
        ? Math.max(0, input.durationMs)
        : Math.max(0, input.completedAt - input.startedAt),
    errorCount: safeDiags.filter((d) => d.severity === 'error').length,
    warningCount: safeDiags.filter((d) => d.severity === 'warning').length,
    diagnostics: safeDiags,
    summary: redactCommonSecrets(input.summary),
  };

  const state = getOrCreateCache(input.projectId);
  state.builds = [record, ...state.builds].slice(0, DEBUG_LAB_MAX_BUILDS);

  // Mark prior compiler errors resolved when a newer build succeeds (or omits them)
  if (!state.collectionPaused) {
    const currentFingerprints = new Set<string>();
    for (const d of safeDiags) {
      if (d.severity === 'error' || d.severity === 'warning') {
        const entry = applyErrorEvent(state, {
          projectId: input.projectId,
          source: 'compiler',
          runId: buildId,
          severity: d.severity,
          message: d.message,
          path: d.path,
          line: d.line,
          column: d.column,
          code: d.code,
          origin: input.toolchainId,
          timestamp: input.completedAt,
        });
        currentFingerprints.add(entry.fingerprint);
      }
    }
    if (input.status !== 'cancelled') {
      for (const e of state.errors) {
        if (e.source === 'compiler' && !e.resolved && !currentFingerprints.has(e.fingerprint)) {
          e.resolved = true;
          e.resolvedAt = input.completedAt;
        }
      }
    }
  }

  notify();
  void flushDebugLabPersistence(input.projectId);

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('gb-coder:build-completed', {
          detail: { projectId: record.projectId, buildId: record.buildId, status: record.status },
        }),
      );
    } catch {
      // Ignore non-window dispatch errors
    }
  }
  return record;
}

// ============================================================================
// Shared Run Records
// ============================================================================

export function recordRun(input: Omit<RunRecord, 'runId'> & { runId?: string }): RunRecord {
  const runId = input.runId ?? makeId('run');
  const record: RunRecord = {
    ...input,
    runId,
    inputText: capText(input.inputText),
    stdout: capText(input.stdout),
    stderr: capText(input.stderr),
    output: capText(input.output),
    diagnostics: input.diagnostics.map((d) => ({
      ...d,
      message: redactCommonSecrets(d.message).slice(0, 1000),
      stack: capStack(d.stack),
    })),
  };

  const state = getOrCreateCache(input.projectId);
  state.runs = [record, ...state.runs.filter((r) => r.runId !== runId)].slice(0, DEBUG_LAB_MAX_RUNS);

  if (!state.collectionPaused) {
    for (const d of record.diagnostics) {
      if (d.severity === 'error' || d.severity === 'warning') {
        applyErrorEvent(state, {
          projectId: input.projectId,
          source: d.source,
          runId,
          severity: d.severity,
          message: d.message,
          path: d.path,
          line: d.line,
          column: d.column,
          code: d.code,
          stack: d.stack,
          origin: record.runtimeId,
          timestamp: record.completedAt ?? record.startedAt,
        });
      }
    }
  }

  notify();
  void flushDebugLabPersistence(input.projectId);
  return record;
}

export function getRunById(projectId: string, runId: string): RunRecord | null {
  const state = getOrCreateCache(projectId);
  const found = state.runs.find((r) => r.runId === runId && r.projectId === projectId);
  return found ?? null;
}

// ============================================================================
// #52 Expected vs Actual Comparisons
// ============================================================================

export function saveOutputComparison(
  input: Omit<OutputComparisonRecord, 'id' | 'createdAt'>,
): OutputComparisonRecord {
  const record: OutputComparisonRecord = {
    ...input,
    id: makeId('cmp'),
    expectedText: capText(input.expectedText),
    actualText: capText(input.actualText),
    createdAt: Date.now(),
  };
  const state = getOrCreateCache(input.projectId);
  state.comparisons = [record, ...state.comparisons].slice(0, DEBUG_LAB_MAX_COMPARISONS);
  notify();
  void flushDebugLabPersistence(input.projectId);
  return record;
}

export function deleteOutputComparison(projectId: string, comparisonId: string): boolean {
  const state = getOrCreateCache(projectId);
  const before = state.comparisons.length;
  state.comparisons = state.comparisons.filter((c) => !(c.id === comparisonId && c.projectId === projectId));
  if (state.comparisons.length === before) return false;
  notify();
  void flushDebugLabPersistence(projectId);
  return true;
}

// ============================================================================
// #53 Determinism Config (Strictly per-project!)
// ============================================================================

export function getDeterminismConfig(projectId: string | null | undefined): DeterminismConfig {
  if (!projectId) return { ...DEFAULT_DETERMINISM_CONFIG, presets: [] };
  const det = getOrCreateCache(projectId).determinism;
  return { ...det, presets: det.presets ? [...det.presets] : [] };
}

export function saveDeterminismConfig(
  projectId: string,
  patch: Partial<DeterminismConfig>,
): DeterminismConfig {
  const state = getOrCreateCache(projectId);
  if (patch.fixedIsoDate !== undefined) {
    const parsed = Date.parse(patch.fixedIsoDate);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid ISO-8601 date/time: "${patch.fixedIsoDate}".`);
    }
  }
  const next: DeterminismConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : state.determinism.enabled,
    fixedIsoDate:
      patch.fixedIsoDate !== undefined
        ? new Date(Date.parse(patch.fixedIsoDate)).toISOString()
        : state.determinism.fixedIsoDate,
    seed:
      typeof patch.seed === 'string' && patch.seed.trim()
        ? patch.seed.trim().slice(0, 80)
        : state.determinism.seed,
    updatedAt: Date.now(),
    presets: patch.presets ? sanitizePresets(patch.presets) : (state.determinism.presets ?? []),
  };
  state.determinism = next;
  notify();
  void flushDebugLabPersistence(projectId);
  return { ...next, presets: [...(next.presets ?? [])] };
}

export function saveDeterminismPreset(
  projectId: string,
  preset: { name: string; fixedIsoDate: string; seed: string },
): DeterminismPreset {
  const parsed = Date.parse(preset.fixedIsoDate);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid ISO-8601 date/time: "${preset.fixedIsoDate}".`);
  }
  const cleanSeed = preset.seed.trim().slice(0, 80);
  if (!cleanSeed) {
    throw new Error('Preset seed cannot be empty.');
  }
  const state = getOrCreateCache(projectId);
  const created: DeterminismPreset = {
    id: makeId('detp'),
    name: preset.name.trim().slice(0, 60) || `Preset ${(state.determinism.presets?.length ?? 0) + 1}`,
    fixedIsoDate: new Date(parsed).toISOString(),
    seed: cleanSeed,
    createdAt: Date.now(),
  };
  const nextPresets = [created, ...(state.determinism.presets ?? [])].slice(0, DEBUG_LAB_MAX_DETERMINISM_PRESETS);
  state.determinism = { ...state.determinism, presets: nextPresets, updatedAt: Date.now() };
  notify();
  void flushDebugLabPersistence(projectId);
  return created;
}

export function deleteDeterminismPreset(projectId: string, presetId: string): boolean {
  const state = getOrCreateCache(projectId);
  const current = state.determinism.presets ?? [];
  const next = current.filter((p) => p.id !== presetId);
  if (next.length === current.length) return false;
  state.determinism = { ...state.determinism, presets: next, updatedAt: Date.now() };
  notify();
  void flushDebugLabPersistence(projectId);
  return true;
}

export function resetDeterminismConfig(projectId: string): DeterminismConfig {
  const state = getOrCreateCache(projectId);
  const preservedPresets = state.determinism.presets ?? [];
  state.determinism = { ...DEFAULT_DETERMINISM_CONFIG, presets: preservedPresets, updatedAt: Date.now() };
  notify();
  void flushDebugLabPersistence(projectId);
  return { ...state.determinism, presets: [...preservedPresets] };
}

// ============================================================================
// #123 Input Variants
// ============================================================================

export function saveInputVariant(input: {
  id?: string;
  projectId: string;
  sourceRunId: string;
  name: string;
  entryFile?: string;
  sourceContentHash?: string;
  originalInputText?: string;
  inputText: string;
  inputFormat: 'json' | 'text';
  lastRunId?: string;
  lastOutput?: string;
  lastStdout?: string;
  lastStderr?: string;
  lastExitCode?: number | null;
  lastStatus?: InputVariantRecord['lastStatus'];
  lastDurationMs?: number;
}): InputVariantRecord {
  const now = Date.now();
  const state = getOrCreateCache(input.projectId);
  const existing = input.id ? state.variants.find((v) => v.id === input.id && v.projectId === input.projectId) : undefined;
  const record: InputVariantRecord = {
    id: existing?.id ?? makeId('var'),
    projectId: input.projectId,
    sourceRunId: input.sourceRunId,
    name: input.name.trim().slice(0, 80) || 'Unnamed Variant',
    entryFile: input.entryFile ?? existing?.entryFile,
    sourceContentHash: input.sourceContentHash ?? existing?.sourceContentHash,
    originalInputText: input.originalInputText !== undefined ? capText(input.originalInputText) : existing?.originalInputText,
    inputText: capText(input.inputText),
    inputFormat: input.inputFormat,
    lastRunId: input.lastRunId ?? existing?.lastRunId,
    lastOutput: input.lastOutput !== undefined ? capText(input.lastOutput) : existing?.lastOutput,
    lastStdout: input.lastStdout !== undefined ? capText(input.lastStdout) : existing?.lastStdout,
    lastStderr: input.lastStderr !== undefined ? capText(input.lastStderr) : existing?.lastStderr,
    lastExitCode: input.lastExitCode !== undefined ? input.lastExitCode : existing?.lastExitCode,
    lastStatus: input.lastStatus ?? existing?.lastStatus,
    lastDurationMs: input.lastDurationMs ?? existing?.lastDurationMs,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  state.variants = [record, ...state.variants.filter((v) => v.id !== record.id)].slice(
    0,
    DEBUG_LAB_MAX_VARIANTS,
  );
  notify();
  void flushDebugLabPersistence(input.projectId);
  return record;
}

export function renameInputVariant(projectId: string, variantId: string, newName: string): InputVariantRecord | null {
  const state = getOrCreateCache(projectId);
  const found = state.variants.find((v) => v.id === variantId && v.projectId === projectId);
  if (!found) return null;
  const cleaned = newName.trim().slice(0, 80);
  if (!cleaned) return null;
  found.name = cleaned;
  found.updatedAt = Date.now();
  notify();
  void flushDebugLabPersistence(projectId);
  return { ...found };
}

export function duplicateInputVariant(projectId: string, variantId: string): InputVariantRecord | null {
  const state = getOrCreateCache(projectId);
  const found = state.variants.find((v) => v.id === variantId && v.projectId === projectId);
  if (!found) return null;
  return saveInputVariant({
    projectId,
    sourceRunId: found.sourceRunId,
    name: `${found.name} (Copy)`,
    entryFile: found.entryFile,
    sourceContentHash: found.sourceContentHash,
    originalInputText: found.originalInputText,
    inputText: found.inputText,
    inputFormat: found.inputFormat,
  });
}

export function deleteInputVariant(projectId: string, variantId: string): boolean {
  const state = getOrCreateCache(projectId);
  const before = state.variants.length;
  state.variants = state.variants.filter((v) => !(v.id === variantId && v.projectId === projectId));
  if (state.variants.length === before) return false;
  notify();
  void flushDebugLabPersistence(projectId);
  return true;
}

// ============================================================================
// #126 Generated Tests
// ============================================================================

export function saveGeneratedTest(
  input: Omit<GeneratedTestRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
): GeneratedTestRecord {
  const now = Date.now();
  const state = getOrCreateCache(input.projectId);
  const existing = input.id ? state.tests.find((t) => t.id === input.id && t.projectId === input.projectId) : undefined;
  const record: GeneratedTestRecord = {
    ...input,
    id: existing?.id ?? makeId('tst'),
    name: input.name.trim().slice(0, 80) || 'Generated Run Test',
    inputText: capText(input.inputText),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  state.tests = [record, ...state.tests.filter((t) => t.id !== record.id)].slice(0, DEBUG_LAB_MAX_TESTS);
  notify();
  void flushDebugLabPersistence(input.projectId);
  return record;
}

export function deleteGeneratedTest(projectId: string, testId: string): boolean {
  const state = getOrCreateCache(projectId);
  const before = state.tests.length;
  state.tests = state.tests.filter((t) => !(t.id === testId && t.projectId === projectId));
  if (state.tests.length === before) return false;
  notify();
  void flushDebugLabPersistence(projectId);
  return true;
}

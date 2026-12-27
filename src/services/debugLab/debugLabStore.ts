/**
 * Project-scoped Debug & Run Lab Store
 * (Fast-Track Batch 01: Issues #51, #122, #52, #53, #123, #126).
 *
 * Isolation & safety invariants:
 * - Normal projects persist bounded records in dedicated IndexedDB
 *   `gb-coder-debug-lab` (never large outputs in localStorage).
 * - Guest sessions (`isGuestProjectId(projectId)`) live STRICTLY in volatile
 *   in-memory Maps and are wiped completely by `clearGuestDebugLab(projectId)`.
 * - Every mutating operation enforces project ownership and bounds retention.
 * - Secret scrubbing is applied automatically to stored error messages and
 *   exported comparisons.
 */
import { isGuestProjectId } from '../guest/guestIdentity.ts';
import {
  DEBUG_LAB_DB_NAME,
  DEBUG_LAB_DB_VERSION,
  DEBUG_LAB_MAX_BUILDS,
  DEBUG_LAB_MAX_COMPARISONS,
  DEBUG_LAB_MAX_ERRORS,
  DEBUG_LAB_MAX_RUNS,
  DEBUG_LAB_MAX_TESTS,
  DEBUG_LAB_MAX_TEXT_BYTES,
  DEBUG_LAB_MAX_VARIANTS,
  DEFAULT_DETERMINISM_CONFIG,
  type BuildTrailRecord,
  type DeterminismConfig,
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
    determinism: { ...DEFAULT_DETERMINISM_CONFIG },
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
  // Group identical errors within the same source/file/code/run regardless of call-site line
  return `${input.source}|${input.severity}|${input.path ?? ''}|${input.code ?? ''}|${normMsg}`;
}

const STORE_NAME = 'projectStates';
const memoryCache = new Map<string, ProjectDebugLabState>();
const loadedProjects = new Set<string>();
const listeners = new Set<() => void>();
let dbPromise: Promise<IDBDatabase> | null = null;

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

export async function closeDebugLabDb(): Promise<void> {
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

async function persistProjectState(projectId: string): Promise<void> {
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
  } catch {
    // Non-fatal in restricted/test environments
  }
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
    const merged: ProjectDebugLabState = {
      runs: Array.isArray(row?.runs) ? row.runs.slice(0, DEBUG_LAB_MAX_RUNS) : [],
      errors: Array.isArray(row?.errors) ? row.errors.slice(0, DEBUG_LAB_MAX_ERRORS) : [],
      builds: Array.isArray(row?.builds) ? row.builds.slice(0, DEBUG_LAB_MAX_BUILDS) : [],
      comparisons: Array.isArray(row?.comparisons) ? row.comparisons.slice(0, DEBUG_LAB_MAX_COMPARISONS) : [],
      variants: Array.isArray(row?.variants) ? row.variants.slice(0, DEBUG_LAB_MAX_VARIANTS) : [],
      tests: Array.isArray(row?.tests) ? row.tests.slice(0, DEBUG_LAB_MAX_TESTS) : [],
      determinism: row?.determinism
        ? { ...DEFAULT_DETERMINISM_CONFIG, ...row.determinism }
        : { ...DEFAULT_DETERMINISM_CONFIG },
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
  void persistProjectState(projectId);
}

export function recordErrorTimelineEvent(input: {
  projectId: string;
  source: ErrorTimelineSource;
  runId: string;
  severity: ErrorSeverity;
  message: string;
  path?: string;
  line?: number;
  column?: number;
  code?: string | number;
  timestamp?: number;
}): ErrorTimelineEntry | null {
  if (!input.projectId) return null;
  const state = getOrCreateCache(input.projectId);
  if (state.collectionPaused) return null;

  const ts = input.timestamp ?? Date.now();
  const safeMsg = redactCommonSecrets(String(input.message || 'Unknown error')).slice(0, 1000);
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
    existing.timestamps = [...existing.timestamps.slice(-19), ts];
    // Move to top for chronological recency
    state.errors = [existing, ...state.errors.filter((e) => e.id !== existing.id)];
    notify();
    void persistProjectState(input.projectId);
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
    firstSeenAt: ts,
    lastSeenAt: ts,
    occurrenceCount: 1,
    timestamps: [ts],
  };

  state.errors = [entry, ...state.errors].slice(0, DEBUG_LAB_MAX_ERRORS);
  notify();
  void persistProjectState(input.projectId);
  return entry;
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
  void persistProjectState(projectId);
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
    durationMs: Math.max(0, input.completedAt - input.startedAt),
    errorCount: safeDiags.filter((d) => d.severity === 'error').length,
    warningCount: safeDiags.filter((d) => d.severity === 'warning').length,
    diagnostics: safeDiags,
    summary: redactCommonSecrets(input.summary),
  };

  const state = getOrCreateCache(input.projectId);
  state.builds = [record, ...state.builds].slice(0, DEBUG_LAB_MAX_BUILDS);
  notify();
  void persistProjectState(input.projectId);

  // Mirror real build diagnostics into Error Timeline (#51)
  for (const d of safeDiags) {
    if (d.severity === 'error' || d.severity === 'warning') {
      recordErrorTimelineEvent({
        projectId: input.projectId,
        source: 'compiler',
        runId: buildId,
        severity: d.severity,
        message: d.message,
        path: d.path,
        line: d.line,
        column: d.column,
        code: d.code,
        timestamp: input.completedAt,
      });
    }
  }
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
    })),
  };

  const state = getOrCreateCache(input.projectId);
  state.runs = [record, ...state.runs.filter((r) => r.runId !== runId)].slice(0, DEBUG_LAB_MAX_RUNS);
  notify();
  void persistProjectState(input.projectId);

  for (const d of record.diagnostics) {
    if (d.severity === 'error' || d.severity === 'warning') {
      recordErrorTimelineEvent({
        projectId: input.projectId,
        source: d.source,
        runId,
        severity: d.severity,
        message: d.message,
        path: d.path,
        line: d.line,
        column: d.column,
        code: d.code,
        timestamp: record.completedAt ?? record.startedAt,
      });
    }
  }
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
    createdAt: Date.now(),
  };
  const state = getOrCreateCache(input.projectId);
  state.comparisons = [record, ...state.comparisons].slice(0, DEBUG_LAB_MAX_COMPARISONS);
  notify();
  void persistProjectState(input.projectId);
  return record;
}

// ============================================================================
// #53 Determinism Config (Strictly per-project!)
// ============================================================================

export function getDeterminismConfig(projectId: string | null | undefined): DeterminismConfig {
  if (!projectId) return { ...DEFAULT_DETERMINISM_CONFIG };
  return { ...getOrCreateCache(projectId).determinism };
}

export function saveDeterminismConfig(
  projectId: string,
  patch: Partial<DeterminismConfig>,
): DeterminismConfig {
  const state = getOrCreateCache(projectId);
  const next: DeterminismConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : state.determinism.enabled,
    fixedIsoDate:
      patch.fixedIsoDate && Number.isFinite(Date.parse(patch.fixedIsoDate))
        ? new Date(Date.parse(patch.fixedIsoDate)).toISOString()
        : state.determinism.fixedIsoDate,
    seed:
      typeof patch.seed === 'string' && patch.seed.trim()
        ? patch.seed.trim().slice(0, 80)
        : state.determinism.seed,
    updatedAt: Date.now(),
  };
  state.determinism = next;
  notify();
  void persistProjectState(projectId);
  return { ...next };
}

export function resetDeterminismConfig(projectId: string): DeterminismConfig {
  const state = getOrCreateCache(projectId);
  state.determinism = { ...DEFAULT_DETERMINISM_CONFIG, updatedAt: Date.now() };
  notify();
  void persistProjectState(projectId);
  return { ...state.determinism };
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
  void persistProjectState(input.projectId);
  return record;
}

export function deleteInputVariant(projectId: string, variantId: string): boolean {
  const state = getOrCreateCache(projectId);
  const before = state.variants.length;
  state.variants = state.variants.filter((v) => !(v.id === variantId && v.projectId === projectId));
  if (state.variants.length === before) return false;
  notify();
  void persistProjectState(projectId);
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
  void persistProjectState(input.projectId);
  return record;
}

export function deleteGeneratedTest(projectId: string, testId: string): boolean {
  const state = getOrCreateCache(projectId);
  const before = state.tests.length;
  state.tests = state.tests.filter((t) => !(t.id === testId && t.projectId === projectId));
  if (state.tests.length === before) return false;
  notify();
  void persistProjectState(projectId);
  return true;
}

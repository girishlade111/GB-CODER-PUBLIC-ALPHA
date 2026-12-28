/**
 * Project-scoped Visual Regression Store (Issues #163 & #71 / Phase 12).
 *
 * Persistence & isolation invariants:
 * - Normal projects store scenarios, images, and results in a dedicated
 *   IndexedDB database `gb-coder-visual-regression` (never large screenshots
 *   in `localStorage`).
 * - Disposable Guest Sessions (`isGuestProjectId(projectId)`) live strictly in
 *   volatile in-memory Maps with ZERO IndexedDB or `localStorage` writes, and
 *   are wiped completely by `clearGuestVisualRegression(projectId)`.
 * - Every read/write/approve/delete enforces `projectId` ownership at the
 *   service boundary and rejects mismatched `expectedProjectId`.
 * - Approved baselines are immutable during comparisons and only replaced via
 *   explicit `approveResultAsBaseline()` checking `expectedBaselineRevision`.
 * - Approving one scenario/viewport never modifies any other baseline, scenario,
 *   viewport, project, or project source file.
 */
import { isGuestProjectId } from '../guest/guestIdentity.ts';
import {
  DEFAULT_VISUAL_SETTINGS,
  MAX_RESULTS_PER_SCENARIO,
  MAX_SCENARIOS_PER_PROJECT,
  MAX_VISUAL_IMAGE_BYTES,
  VISUAL_IMAGES_STORE,
  VISUAL_REGRESSION_DB_NAME,
  VISUAL_REGRESSION_DB_VERSION,
  VISUAL_RESULTS_STORE,
  VISUAL_SCENARIOS_STORE,
  VISUAL_SETTINGS_KEY,
  type VisualComparisonResultRecord,
  type VisualImageRecord,
  type VisualRegressionSettings,
  type VisualScenarioRecord,
} from './visualRegressionTypes.ts';
import {
  clampAllowedDiffPercent,
  clampPixelTolerance,
} from './visualComparisonCore.ts';
import type { ResponsivePresetId, ViewportOrientation } from '../preview/responsivePreviewStore.ts';
import { stopAllActiveVisualCaptureStreams } from './visualCaptureService.ts';
import { terminateVisualComparisonWorker } from './visualComparisonService.ts';

function makeId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch {
    // fallback below
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ============================================================================
// Settings (non-sensitive preferences only; never screenshots)
// ============================================================================

export function sanitizeVisualSettings(
  raw?: Partial<VisualRegressionSettings> | null,
): VisualRegressionSettings {
  const debounce = Number(raw?.debounceMs);
  const maxResults = Number(raw?.maxResultsPerScenario);
  const maxBytes = Number(raw?.maxStoredImageBytes);
  return {
    autoCompareEnabled: Boolean(raw?.autoCompareEnabled),
    debounceMs: Number.isFinite(debounce)
      ? Math.min(10000, Math.max(400, Math.round(debounce)))
      : DEFAULT_VISUAL_SETTINGS.debounceMs,
    pixelTolerance: clampPixelTolerance(raw?.pixelTolerance ?? DEFAULT_VISUAL_SETTINGS.pixelTolerance),
    allowedDiffPercent: clampAllowedDiffPercent(
      raw?.allowedDiffPercent ?? DEFAULT_VISUAL_SETTINGS.allowedDiffPercent,
    ),
    maxResultsPerScenario: Number.isFinite(maxResults)
      ? Math.min(30, Math.max(2, Math.round(maxResults)))
      : DEFAULT_VISUAL_SETTINGS.maxResultsPerScenario,
    maxStoredImageBytes: Number.isFinite(maxBytes)
      ? Math.min(MAX_VISUAL_IMAGE_BYTES, Math.max(256 * 1024, Math.round(maxBytes)))
      : DEFAULT_VISUAL_SETTINGS.maxStoredImageBytes,
  };
}

export function loadVisualSettings(): VisualRegressionSettings {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_VISUAL_SETTINGS };
  try {
    const raw = localStorage.getItem(VISUAL_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_VISUAL_SETTINGS };
    return sanitizeVisualSettings(JSON.parse(raw) as Partial<VisualRegressionSettings>);
  } catch {
    return { ...DEFAULT_VISUAL_SETTINGS };
  }
}

export function saveVisualSettings(
  patch: Partial<VisualRegressionSettings>,
): VisualRegressionSettings {
  const next = sanitizeVisualSettings({ ...loadVisualSettings(), ...patch });
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(VISUAL_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // non-fatal under quota
    }
  }
  return next;
}

export function resetVisualSettings(): VisualRegressionSettings {
  const defaults = { ...DEFAULT_VISUAL_SETTINGS };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(VISUAL_SETTINGS_KEY);
    } catch {
      // non-fatal
    }
  }
  return defaults;
}

// ============================================================================
// Guest volatile in-memory bucket (ZERO permanent persistence)
// ============================================================================

interface GuestBucket {
  scenarios: Map<string, VisualScenarioRecord>;
  images: Map<string, VisualImageRecord>;
  results: Map<string, VisualComparisonResultRecord>;
}

const guestBuckets = new Map<string, GuestBucket>();

function getOrCreateGuestBucket(projectId: string): GuestBucket {
  let bucket = guestBuckets.get(projectId);
  if (!bucket) {
    bucket = {
      scenarios: new Map(),
      images: new Map(),
      results: new Map(),
    };
    guestBuckets.set(projectId, bucket);
  }
  return bucket;
}

export function clearGuestVisualRegression(projectId: string | null | undefined): void {
  stopAllActiveVisualCaptureStreams();
  terminateVisualComparisonWorker();
  if (!projectId) return;
  const bucket = guestBuckets.get(projectId);
  if (bucket) {
    bucket.scenarios.clear();
    bucket.images.clear();
    bucket.results.clear();
    guestBuckets.delete(projectId);
  }
}

// ============================================================================
// Ownership guard
// ============================================================================

function validateProjectOwner(
  projectId: string | null | undefined,
  expectedProjectId?: string | null,
): { ok: boolean; error?: string } {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : '';
  if (!trimmed) return { ok: false, error: 'A valid projectId is required.' };
  if (expectedProjectId !== undefined && expectedProjectId !== null && expectedProjectId.trim() !== trimmed) {
    return {
      ok: false,
      error: 'Project ownership mismatch: operation rejected because the active project changed.',
    };
  }
  return { ok: true };
}

// ============================================================================
// IndexedDB helpers (normal projects only)
// ============================================================================

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const req = indexedDB.open(VISUAL_REGRESSION_DB_NAME, VISUAL_REGRESSION_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VISUAL_SCENARIOS_STORE)) {
        const s = db.createObjectStore(VISUAL_SCENARIOS_STORE, { keyPath: 'id' });
        s.createIndex('by_project', 'projectId', { unique: false });
      }
      if (!db.objectStoreNames.contains(VISUAL_IMAGES_STORE)) {
        const i = db.createObjectStore(VISUAL_IMAGES_STORE, { keyPath: 'id' });
        i.createIndex('by_project', 'projectId', { unique: false });
      }
      if (!db.objectStoreNames.contains(VISUAL_RESULTS_STORE)) {
        const r = db.createObjectStore(VISUAL_RESULTS_STORE, { keyPath: 'id' });
        r.createIndex('by_project', 'projectId', { unique: false });
        r.createIndex('by_scenario', 'scenarioId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open visual regression database.'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('Visual regression database upgrade blocked.'));
    };
  });
  return dbPromise;
}

export async function closeVisualRegressionDb(): Promise<void> {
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

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

// ============================================================================
// CRUD Operations
// ============================================================================

export async function listProjectScenarios(
  projectId: string,
  expectedProjectId?: string | null,
): Promise<{ ok: boolean; scenarios: VisualScenarioRecord[]; error?: string }> {
  const owner = validateProjectOwner(projectId, expectedProjectId);
  if (!owner.ok) return { ok: false, scenarios: [], error: owner.error };

  if (isGuestProjectId(projectId)) {
    const bucket = getOrCreateGuestBucket(projectId);
    const list = Array.from(bucket.scenarios.values())
      .filter((s) => s.projectId === projectId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { ok: true, scenarios: list };
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_SCENARIOS_STORE], 'readonly');
    const idx = tx.objectStore(VISUAL_SCENARIOS_STORE).index('by_project');
    const rows = (await reqPromise(idx.getAll(projectId))) as VisualScenarioRecord[];
    return {
      ok: true,
      scenarios: rows
        .filter((s) => s && s.projectId === projectId)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    };
  } catch (err) {
    return {
      ok: false,
      scenarios: [],
      error: err instanceof Error ? err.message : 'Failed to load visual scenarios.',
    };
  }
}

export async function getVisualImage(
  projectId: string,
  imageId: string | null | undefined,
  expectedProjectId?: string | null,
): Promise<VisualImageRecord | null> {
  if (!imageId) return null;
  const owner = validateProjectOwner(projectId, expectedProjectId);
  if (!owner.ok) return null;

  if (isGuestProjectId(projectId)) {
    const img = getOrCreateGuestBucket(projectId).images.get(imageId) ?? null;
    return img && img.projectId === projectId ? img : null;
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_IMAGES_STORE], 'readonly');
    const img = (await reqPromise(tx.objectStore(VISUAL_IMAGES_STORE).get(imageId))) as
      | VisualImageRecord
      | undefined;
    return img && img.projectId === projectId ? img : null;
  } catch {
    return null;
  }
}

export async function listScenarioResults(
  projectId: string,
  scenarioId: string,
  expectedProjectId?: string | null,
): Promise<VisualComparisonResultRecord[]> {
  const owner = validateProjectOwner(projectId, expectedProjectId);
  if (!owner.ok) return [];

  if (isGuestProjectId(projectId)) {
    return Array.from(getOrCreateGuestBucket(projectId).results.values())
      .filter((r) => r.projectId === projectId && r.scenarioId === scenarioId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_RESULTS_STORE], 'readonly');
    const idx = tx.objectStore(VISUAL_RESULTS_STORE).index('by_scenario');
    const rows = (await reqPromise(idx.getAll(scenarioId))) as VisualComparisonResultRecord[];
    return rows
      .filter((r) => r && r.projectId === projectId && r.scenarioId === scenarioId)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function createVisualScenario(input: {
  projectId: string;
  name: string;
  viewportId: ResponsivePresetId;
  viewportLabel: string;
  viewportWidth: number;
  viewportHeight: number;
  orientation: ViewportOrientation;
  expectedProjectId?: string | null;
}): Promise<{ ok: boolean; scenario?: VisualScenarioRecord; error?: string }> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };

  const cleanName = input.name.trim().slice(0, 80);
  if (!cleanName) return { ok: false, error: 'Scenario name is required.' };
  if (
    !Number.isFinite(input.viewportWidth) ||
    !Number.isFinite(input.viewportHeight) ||
    input.viewportWidth < 200 ||
    input.viewportWidth > 3840 ||
    input.viewportHeight < 200 ||
    input.viewportHeight > 3840
  ) {
    return { ok: false, error: 'Viewport dimensions must be between 200 and 3840 px.' };
  }

  const existing = await listProjectScenarios(input.projectId, input.expectedProjectId);
  if (existing.scenarios.length >= MAX_SCENARIOS_PER_PROJECT) {
    return { ok: false, error: `Maximum of ${MAX_SCENARIOS_PER_PROJECT} scenarios per project reached.` };
  }

  const now = Date.now();
  const scenario: VisualScenarioRecord = {
    id: makeId('vscen'),
    projectId: input.projectId,
    name: cleanName,
    viewportId: input.viewportId,
    viewportLabel: input.viewportLabel.trim().slice(0, 40) || `${input.viewportWidth}x${input.viewportHeight}`,
    viewportWidth: Math.round(input.viewportWidth),
    viewportHeight: Math.round(input.viewportHeight),
    orientation: input.orientation,
    approvedBaselineId: null,
    currentCaptureId: null,
    latestResultId: null,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };

  if (isGuestProjectId(input.projectId)) {
    getOrCreateGuestBucket(input.projectId).scenarios.set(scenario.id, scenario);
    return { ok: true, scenario };
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_SCENARIOS_STORE], 'readwrite');
    tx.objectStore(VISUAL_SCENARIOS_STORE).put(scenario);
    await txDone(tx);
    return { ok: true, scenario };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to persist visual scenario.',
    };
  }
}

export async function saveScenarioCapture(input: {
  projectId: string;
  scenarioId: string;
  role: 'baseline' | 'current';
  image: Omit<VisualImageRecord, 'id' | 'projectId' | 'scenarioId' | 'role' | 'createdAt'>;
  expectedProjectId?: string | null;
}): Promise<{ ok: boolean; scenario?: VisualScenarioRecord; imageRecord?: VisualImageRecord; error?: string }> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };
  if (input.image.bytes > MAX_VISUAL_IMAGE_BYTES) {
    return { ok: false, error: 'Image exceeds maximum allowed byte size.' };
  }

  const now = Date.now();
  const imageRecord: VisualImageRecord = {
    ...input.image,
    id: makeId(input.role === 'baseline' ? 'vbase' : 'vcurr'),
    projectId: input.projectId,
    scenarioId: input.scenarioId,
    role: input.role,
    createdAt: now,
  };

  if (isGuestProjectId(input.projectId)) {
    const bucket = getOrCreateGuestBucket(input.projectId);
    const scen = bucket.scenarios.get(input.scenarioId);
    if (!scen || scen.projectId !== input.projectId) {
      return { ok: false, error: 'Scenario not found for this guest session.' };
    }
    bucket.images.set(imageRecord.id, imageRecord);
    const updated: VisualScenarioRecord = {
      ...scen,
      ...(input.role === 'baseline'
        ? { approvedBaselineId: imageRecord.id, revision: scen.revision + 1 }
        : { currentCaptureId: imageRecord.id }),
      updatedAt: now,
    };
    bucket.scenarios.set(updated.id, updated);
    return { ok: true, scenario: updated, imageRecord };
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_SCENARIOS_STORE, VISUAL_IMAGES_STORE], 'readwrite');
    const scenStore = tx.objectStore(VISUAL_SCENARIOS_STORE);
    const scen = (await reqPromise(scenStore.get(input.scenarioId))) as
      | VisualScenarioRecord
      | undefined;
    if (!scen || scen.projectId !== input.projectId) {
      tx.abort();
      return { ok: false, error: 'Scenario not found for this project.' };
    }
    tx.objectStore(VISUAL_IMAGES_STORE).put(imageRecord);
    const updated: VisualScenarioRecord = {
      ...scen,
      ...(input.role === 'baseline'
        ? { approvedBaselineId: imageRecord.id, revision: scen.revision + 1 }
        : { currentCaptureId: imageRecord.id }),
      updatedAt: now,
    };
    scenStore.put(updated);
    await txDone(tx);
    return { ok: true, scenario: updated, imageRecord };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to save screenshot image.',
    };
  }
}

export async function saveComparisonResult(input: {
  projectId: string;
  scenarioId: string;
  result: Omit<VisualComparisonResultRecord, 'id' | 'projectId' | 'scenarioId' | 'diffImageId' | 'createdAt'>;
  diffImage?: {
    dataUrl: string;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
    sha256: string;
    bytes: number;
  } | null;
  expectedProjectId?: string | null;
}): Promise<{
  ok: boolean;
  resultRecord?: VisualComparisonResultRecord;
  diffImageRecord?: VisualImageRecord | null;
  error?: string;
}> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };

  const now = Date.now();
  const diffImageRecord: VisualImageRecord | null = input.diffImage
    ? {
        id: makeId('vdiff'),
        projectId: input.projectId,
        scenarioId: input.scenarioId,
        role: 'diff',
        dataUrl: input.diffImage.dataUrl,
        mimeType: 'image/png',
        width: input.diffImage.width,
        height: input.diffImage.height,
        viewportWidth: input.diffImage.viewportWidth,
        viewportHeight: input.diffImage.viewportHeight,
        devicePixelRatio: 1,
        source: 'diff-engine',
        sha256: input.diffImage.sha256,
        bytes: input.diffImage.bytes,
        createdAt: now,
      }
    : null;

  const resultRecord: VisualComparisonResultRecord = {
    ...input.result,
    id: makeId('vres'),
    projectId: input.projectId,
    scenarioId: input.scenarioId,
    diffImageId: diffImageRecord?.id ?? null,
    createdAt: now,
  };

  if (isGuestProjectId(input.projectId)) {
    const bucket = getOrCreateGuestBucket(input.projectId);
    const scen = bucket.scenarios.get(input.scenarioId);
    if (!scen || scen.projectId !== input.projectId) {
      return { ok: false, error: 'Scenario not found for this guest session.' };
    }
    if (diffImageRecord) bucket.images.set(diffImageRecord.id, diffImageRecord);
    bucket.results.set(resultRecord.id, resultRecord);
    // Keep approvedBaselineId untouched!
    bucket.scenarios.set(scen.id, { ...scen, latestResultId: resultRecord.id, updatedAt: now });
    return { ok: true, resultRecord, diffImageRecord };
  }

  try {
    const db = await openDb();
    const tx = db.transaction(
      [VISUAL_SCENARIOS_STORE, VISUAL_IMAGES_STORE, VISUAL_RESULTS_STORE],
      'readwrite',
    );
    const scenStore = tx.objectStore(VISUAL_SCENARIOS_STORE);
    const scen = (await reqPromise(scenStore.get(input.scenarioId))) as
      | VisualScenarioRecord
      | undefined;
    if (!scen || scen.projectId !== input.projectId) {
      tx.abort();
      return { ok: false, error: 'Scenario not found for this project.' };
    }
    if (diffImageRecord) tx.objectStore(VISUAL_IMAGES_STORE).put(diffImageRecord);
    const resStore = tx.objectStore(VISUAL_RESULTS_STORE);
    resStore.put(resultRecord);
    // Never modifies approvedBaselineId or revision!
    scenStore.put({ ...scen, latestResultId: resultRecord.id, updatedAt: now });

    // Bounded retention per scenario (never delete active approved baseline or latest result)
    const allForScenario = (await reqPromise(
      resStore.index('by_scenario').getAll(input.scenarioId),
    )) as VisualComparisonResultRecord[];
    const sorted = allForScenario
      .filter((r) => r.projectId === input.projectId)
      .sort((a, b) => b.createdAt - a.createdAt);
    const limit = MAX_RESULTS_PER_SCENARIO;
    if (sorted.length > limit) {
      const imgStore = tx.objectStore(VISUAL_IMAGES_STORE);
      for (const stale of sorted.slice(limit)) {
        resStore.delete(stale.id);
        if (stale.diffImageId) imgStore.delete(stale.diffImageId);
      }
    }

    await txDone(tx);
    return { ok: true, resultRecord, diffImageRecord };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to save comparison result.',
    };
  }
}

/**
 * Explicitly approves ONE comparison result, promoting its current capture into
 * a brand-new baseline record for ONLY that scenario.
 *
 * Rejects stale requests when `scenario.revision !== expectedBaselineRevision`
 * or `projectId !== expectedProjectId`.
 */
export async function approveResultAsBaseline(input: {
  projectId: string;
  scenarioId: string;
  resultId: string;
  expectedBaselineRevision: number;
  expectedProjectId?: string | null;
}): Promise<{
  ok: boolean;
  scenario?: VisualScenarioRecord;
  newBaseline?: VisualImageRecord;
  result?: VisualComparisonResultRecord;
  error?: string;
}> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };
  const now = Date.now();

  const performApproval = (
    scen: VisualScenarioRecord | undefined,
    res: VisualComparisonResultRecord | undefined,
    currImg: VisualImageRecord | undefined,
  ): {
    ok: boolean;
    error?: string;
    newBaseline?: VisualImageRecord;
    updatedScen?: VisualScenarioRecord;
    updatedRes?: VisualComparisonResultRecord;
  } => {
    if (!scen || scen.projectId !== input.projectId) {
      return { ok: false, error: 'Scenario not found or owned by another project.' };
    }
    if (!res || res.projectId !== input.projectId || res.scenarioId !== input.scenarioId) {
      return { ok: false, error: 'Comparison result not found or owned by another project.' };
    }
    if (scen.revision !== input.expectedBaselineRevision) {
      return {
        ok: false,
        error: 'Stale approval rejected: this baseline was updated after the comparison ran. Re-run comparison first.',
      };
    }
    if (!res.currentCaptureId || !currImg || currImg.projectId !== input.projectId) {
      return { ok: false, error: 'Current screenshot image is missing and cannot become the baseline.' };
    }
    const newBaseline: VisualImageRecord = {
      ...currImg,
      id: makeId('vbase'),
      role: 'baseline',
      createdAt: now,
    };
    const updatedScen: VisualScenarioRecord = {
      ...scen,
      approvedBaselineId: newBaseline.id,
      revision: scen.revision + 1,
      updatedAt: now,
    };
    const updatedRes: VisualComparisonResultRecord = {
      ...res,
      status: 'approved',
      approvalState: 'approved',
      approvedAt: now,
    };
    return { ok: true, newBaseline, updatedScen, updatedRes };
  };

  if (isGuestProjectId(input.projectId)) {
    const bucket = getOrCreateGuestBucket(input.projectId);
    const scen = bucket.scenarios.get(input.scenarioId);
    const res = bucket.results.get(input.resultId);
    const currImg = res?.currentCaptureId ? bucket.images.get(res.currentCaptureId) : undefined;
    const out = performApproval(scen, res, currImg);
    if (!out.ok || !out.newBaseline || !out.updatedScen || !out.updatedRes) {
      return { ok: false, error: out.error };
    }
    bucket.images.set(out.newBaseline.id, out.newBaseline);
    bucket.scenarios.set(out.updatedScen.id, out.updatedScen);
    bucket.results.set(out.updatedRes.id, out.updatedRes);
    return {
      ok: true,
      scenario: out.updatedScen,
      newBaseline: out.newBaseline,
      result: out.updatedRes,
    };
  }

  try {
    const db = await openDb();
    const tx = db.transaction(
      [VISUAL_SCENARIOS_STORE, VISUAL_IMAGES_STORE, VISUAL_RESULTS_STORE],
      'readwrite',
    );
    const scenStore = tx.objectStore(VISUAL_SCENARIOS_STORE);
    const imgStore = tx.objectStore(VISUAL_IMAGES_STORE);
    const resStore = tx.objectStore(VISUAL_RESULTS_STORE);

    const scen = (await reqPromise(scenStore.get(input.scenarioId))) as
      | VisualScenarioRecord
      | undefined;
    const res = (await reqPromise(resStore.get(input.resultId))) as
      | VisualComparisonResultRecord
      | undefined;
    const currImg = res?.currentCaptureId
      ? ((await reqPromise(imgStore.get(res.currentCaptureId))) as VisualImageRecord | undefined)
      : undefined;

    const out = performApproval(scen, res, currImg);
    if (!out.ok || !out.newBaseline || !out.updatedScen || !out.updatedRes) {
      tx.abort();
      return { ok: false, error: out.error };
    }

    imgStore.put(out.newBaseline);
    scenStore.put(out.updatedScen);
    resStore.put(out.updatedRes);
    await txDone(tx);

    return {
      ok: true,
      scenario: out.updatedScen,
      newBaseline: out.newBaseline,
      result: out.updatedRes,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to approve baseline update.',
    };
  }
}

export async function rejectComparisonResult(input: {
  projectId: string;
  scenarioId: string;
  resultId: string;
  expectedProjectId?: string | null;
}): Promise<{ ok: boolean; result?: VisualComparisonResultRecord; error?: string }> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };

  if (isGuestProjectId(input.projectId)) {
    const bucket = getOrCreateGuestBucket(input.projectId);
    const res = bucket.results.get(input.resultId);
    if (!res || res.projectId !== input.projectId || res.scenarioId !== input.scenarioId) {
      return { ok: false, error: 'Comparison result not found for this project.' };
    }
    const updated: VisualComparisonResultRecord = { ...res, approvalState: 'rejected' };
    bucket.results.set(updated.id, updated);
    return { ok: true, result: updated };
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_RESULTS_STORE], 'readwrite');
    const store = tx.objectStore(VISUAL_RESULTS_STORE);
    const res = (await reqPromise(store.get(input.resultId))) as
      | VisualComparisonResultRecord
      | undefined;
    if (!res || res.projectId !== input.projectId || res.scenarioId !== input.scenarioId) {
      tx.abort();
      return { ok: false, error: 'Comparison result not found for this project.' };
    }
    const updated: VisualComparisonResultRecord = { ...res, approvalState: 'rejected' };
    store.put(updated);
    await txDone(tx);
    return { ok: true, result: updated };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to reject result.' };
  }
}

export async function deleteVisualScenario(input: {
  projectId: string;
  scenarioId: string;
  expectedProjectId?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };

  if (isGuestProjectId(input.projectId)) {
    const bucket = getOrCreateGuestBucket(input.projectId);
    const scen = bucket.scenarios.get(input.scenarioId);
    if (!scen || scen.projectId !== input.projectId) {
      return { ok: false, error: 'Scenario not found for this guest session.' };
    }
    bucket.scenarios.delete(scen.id);
    for (const [id, img] of Array.from(bucket.images.entries())) {
      if (img.projectId === input.projectId && img.scenarioId === scen.id) bucket.images.delete(id);
    }
    for (const [id, res] of Array.from(bucket.results.entries())) {
      if (res.projectId === input.projectId && res.scenarioId === scen.id) bucket.results.delete(id);
    }
    return { ok: true };
  }

  try {
    const db = await openDb();
    const tx = db.transaction(
      [VISUAL_SCENARIOS_STORE, VISUAL_IMAGES_STORE, VISUAL_RESULTS_STORE],
      'readwrite',
    );
    const scenStore = tx.objectStore(VISUAL_SCENARIOS_STORE);
    const scen = (await reqPromise(scenStore.get(input.scenarioId))) as
      | VisualScenarioRecord
      | undefined;
    if (!scen || scen.projectId !== input.projectId) {
      tx.abort();
      return { ok: false, error: 'Scenario not found for this project.' };
    }
    scenStore.delete(scen.id);
    const imgStore = tx.objectStore(VISUAL_IMAGES_STORE);
    const imgs = (await reqPromise(imgStore.index('by_project').getAll(input.projectId))) as VisualImageRecord[];
    for (const img of imgs) {
      if (img.scenarioId === scen.id) imgStore.delete(img.id);
    }
    const resStore = tx.objectStore(VISUAL_RESULTS_STORE);
    const ress = (await reqPromise(resStore.index('by_project').getAll(input.projectId))) as VisualComparisonResultRecord[];
    for (const r of ress) {
      if (r.scenarioId === scen.id) resStore.delete(r.id);
    }
    await txDone(tx);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to delete scenario.' };
  }
}

export async function renameVisualScenario(input: {
  projectId: string;
  scenarioId: string;
  name: string;
  expectedProjectId?: string | null;
}): Promise<{ ok: boolean; scenario?: VisualScenarioRecord; error?: string }> {
  const owner = validateProjectOwner(input.projectId, input.expectedProjectId);
  if (!owner.ok) return { ok: false, error: owner.error };
  const cleanName = input.name.trim().slice(0, 80);
  if (!cleanName) return { ok: false, error: 'Scenario name is required.' };

  if (isGuestProjectId(input.projectId)) {
    const bucket = getOrCreateGuestBucket(input.projectId);
    const scen = bucket.scenarios.get(input.scenarioId);
    if (!scen || scen.projectId !== input.projectId) {
      return { ok: false, error: 'Scenario not found for this guest session.' };
    }
    const updated: VisualScenarioRecord = { ...scen, name: cleanName, updatedAt: Date.now() };
    bucket.scenarios.set(updated.id, updated);
    return { ok: true, scenario: updated };
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_SCENARIOS_STORE], 'readwrite');
    const store = tx.objectStore(VISUAL_SCENARIOS_STORE);
    const scen = (await reqPromise(store.get(input.scenarioId))) as VisualScenarioRecord | undefined;
    if (!scen || scen.projectId !== input.projectId) {
      tx.abort();
      return { ok: false, error: 'Scenario not found for this project.' };
    }
    const updated: VisualScenarioRecord = { ...scen, name: cleanName, updatedAt: Date.now() };
    store.put(updated);
    await txDone(tx);
    return { ok: true, scenario: updated };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to rename scenario.' };
  }
}

export async function getProjectVisualStorageBytes(
  projectId: string,
  expectedProjectId?: string | null,
): Promise<number> {
  const owner = validateProjectOwner(projectId, expectedProjectId);
  if (!owner.ok) return 0;

  if (isGuestProjectId(projectId)) {
    let total = 0;
    for (const img of getOrCreateGuestBucket(projectId).images.values()) {
      if (img.projectId === projectId) total += img.bytes || 0;
    }
    return total;
  }

  try {
    const db = await openDb();
    const tx = db.transaction([VISUAL_IMAGES_STORE], 'readonly');
    const imgs = (await reqPromise(
      tx.objectStore(VISUAL_IMAGES_STORE).index('by_project').getAll(projectId),
    )) as VisualImageRecord[];
    return imgs.reduce((sum, img) => sum + (img.projectId === projectId ? img.bytes || 0 : 0), 0);
  } catch {
    return 0;
  }
}

/**
 * Removes all visual scenarios, stored images, and comparison results for a deleted project.
 */
export async function deleteProjectVisualRegression(
  projectId: string | null | undefined,
): Promise<{ ok: boolean; error?: string }> {
  if (!projectId) return { ok: true };
  if (isGuestProjectId(projectId)) {
    clearGuestVisualRegression(projectId);
    return { ok: true };
  }

  try {
    const db = await openDb();
    const tx = db.transaction(
      [VISUAL_SCENARIOS_STORE, VISUAL_IMAGES_STORE, VISUAL_RESULTS_STORE],
      'readwrite',
    );
    const stores = [VISUAL_SCENARIOS_STORE, VISUAL_IMAGES_STORE, VISUAL_RESULTS_STORE] as const;
    for (const name of stores) {
      const store = tx.objectStore(name);
      const keys = (await reqPromise(store.index('by_project').getAllKeys(projectId))) as IDBValidKey[];
      for (const k of keys) store.delete(k);
    }
    await txDone(tx);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to clean up visual regression records.',
    };
  }
}

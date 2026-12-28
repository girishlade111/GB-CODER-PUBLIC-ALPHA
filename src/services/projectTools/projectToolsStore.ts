/**
 * Project Tools store (#95 Project Walkthrough + #88 Secret Scanner Exclusions).
 *
 * - Project-scoped persistence in IndexedDB (`gb-coder-project-tools`).
 * - Disposable guest sessions (`isGuestProjectId(projectId)`) live STRICTLY in
 *   volatile in-memory Maps and are wiped by `clearGuestProjectTools(projectId)`.
 * - Permanent project deletion removes IndexedDB records via
 *   `deleteProjectToolsState(projectId)`.
 * - Validates and sanitizes persisted and imported records so malformed data
 *   never crashes the UI.
 */

import { isGuestProjectId } from '../guest/guestIdentity.ts';
import type { SecretExclusion } from './secretScanner.ts';

export interface WalkthroughStep {
  id: string;
  title: string;
  description: string;
  filePath: string;
  startLine: number;
  endLine: number;
}

export interface ProjectWalkthrough {
  id: string;
  name: string;
  description?: string;
  activeStepIndex: number;
  completedStepIds?: string[];
  steps: WalkthroughStep[];
  updatedAt: number;
  lastVisitedAt?: number;
}

export interface ProjectToolsState {
  projectId: string;
  walkthroughs: ProjectWalkthrough[];
  secretExclusions: SecretExclusion[];
  updatedAt: number;
}

export interface StepValidationResult {
  stepId: string;
  status: 'valid' | 'missing-file' | 'invalid-range' | 'invalid-path';
  reason?: string;
}

const DB_NAME = 'gb-coder-project-tools';
const DB_VERSION = 1;
const STORE_NAME = 'projectToolsStates';
const MAX_WALKTHROUGHS = 30;
const MAX_STEPS = 60;
const MAX_EXCLUSIONS = 120;

const cache = new Map<string, ProjectToolsState>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let lastPersistError: string | null = null;

export function getLastProjectToolsPersistError(): string | null {
  return lastPersistError;
}

export function clearLastProjectToolsPersistError(): void {
  lastPersistError = null;
}

function emptyState(projectId: string): ProjectToolsState {
  return { projectId, walkthroughs: [], secretExclusions: [], updatedAt: Date.now() };
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function isSafeWalkthroughPath(rawPath: string): boolean {
  const clean = (rawPath || '').replace(/\\/g, '/').trim();
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(clean)) return false;
  return clean.split('/').every((p) => p.length > 0 && p !== '.' && p !== '..');
}

function sanitizeStep(raw: unknown): WalkthroughStep | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const filePath = typeof r.filePath === 'string' ? r.filePath.replace(/\\/g, '/').trim() : '';
  if (!filePath) return null;
  const startLine = Math.max(1, Math.floor(Number(r.startLine) || 1));
  const endLine = Math.max(startLine, Math.floor(Number(r.endLine) || startLine));
  return {
    id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : makeId('step'),
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 160) : 'Step',
    description: typeof r.description === 'string' ? r.description.trim().slice(0, 4000) : '',
    filePath: filePath.slice(0, 300),
    startLine,
    endLine,
  };
}

function sanitizeWalkthrough(raw: unknown): ProjectWalkthrough | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawSteps = Array.isArray(r.steps) ? r.steps : [];
  const steps: WalkthroughStep[] = [];
  for (const rs of rawSteps) {
    if (steps.length >= MAX_STEPS) break;
    const s = sanitizeStep(rs);
    if (s) steps.push(s);
  }
  const stepIds = new Set(steps.map((s) => s.id));
  const completedStepIds = Array.isArray(r.completedStepIds)
    ? r.completedStepIds.filter((id): id is string => typeof id === 'string' && stepIds.has(id))
    : [];
  const activeIdxRaw = Math.floor(Number(r.activeStepIndex) || 0);
  const activeStepIndex = Math.max(0, Math.min(Math.max(0, steps.length - 1), activeIdxRaw));
  return {
    id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : makeId('wt'),
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 160) : 'Untitled Walkthrough',
    description: typeof r.description === 'string' ? r.description.trim().slice(0, 1000) : '',
    activeStepIndex,
    completedStepIds,
    steps,
    updatedAt: Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : Date.now(),
    lastVisitedAt: Number.isFinite(Number(r.lastVisitedAt)) ? Number(r.lastVisitedAt) : undefined,
  };
}

function sanitizeExclusion(raw: unknown, projectId: string): SecretExclusion | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ruleId !== 'string' || !r.ruleId.trim()) return null;
  const path = typeof r.path === 'string' && r.path.trim() ? r.path.replace(/\\/g, '/').trim() : '*';
  return {
    id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : makeId('excl'),
    projectId: typeof r.projectId === 'string' && r.projectId.trim() ? r.projectId.trim() : projectId,
    path,
    ruleId: r.ruleId.trim(),
    reason: typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim().slice(0, 300) : 'User-scoped exclusion',
    createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : Date.now(),
  };
}

function sanitizeState(raw: unknown, projectId: string): ProjectToolsState {
  if (!raw || typeof raw !== 'object') return emptyState(projectId);
  const r = raw as Record<string, unknown>;
  const walkthroughs: ProjectWalkthrough[] = [];
  if (Array.isArray(r.walkthroughs)) {
    for (const w of r.walkthroughs) {
      if (walkthroughs.length >= MAX_WALKTHROUGHS) break;
      const clean = sanitizeWalkthrough(w);
      if (clean) walkthroughs.push(clean);
    }
  }
  const secretExclusions: SecretExclusion[] = [];
  if (Array.isArray(r.secretExclusions)) {
    for (const ex of r.secretExclusions) {
      if (secretExclusions.length >= MAX_EXCLUSIONS) break;
      const clean = sanitizeExclusion(ex, projectId);
      if (clean) secretExclusions.push(clean);
    }
  }
  return {
    projectId,
    walkthroughs,
    secretExclusions,
    updatedAt: Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : Date.now(),
  };
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'projectId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        lastPersistError = req.error?.message || 'Unable to open project tools database.';
        resolve(null);
      };
    } catch (err) {
      dbPromise = null;
      lastPersistError = err instanceof Error ? err.message : 'Unable to open project tools database.';
      resolve(null);
    }
  });
  return dbPromise;
}

export async function closeProjectToolsDb(): Promise<void> {
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db?.close();
  } catch {
    // ignore
  } finally {
    dbPromise = null;
  }
}

async function persistState(state: ProjectToolsState): Promise<boolean> {
  if (!state.projectId || isGuestProjectId(state.projectId)) return true;
  const db = await openDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state);
      tx.oncomplete = () => {
        lastPersistError = null;
        resolve(true);
      };
      tx.onerror = () => {
        lastPersistError = tx.error?.message || 'Failed to persist project tools state.';
        resolve(false);
      };
      tx.onabort = () => {
        lastPersistError = tx.error?.message || 'Project tools persistence aborted (possibly quota exceeded).';
        resolve(false);
      };
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : 'Failed to persist project tools state.';
      resolve(false);
    }
  });
}

export async function hydrateProjectToolsState(projectId: string): Promise<ProjectToolsState> {
  if (!projectId) return emptyState('');
  if (isGuestProjectId(projectId)) {
    const existing = cache.get(projectId) ?? emptyState(projectId);
    cache.set(projectId, existing);
    return existing;
  }
  const db = await openDb();
  if (!db) {
    const fallback = cache.get(projectId) ?? emptyState(projectId);
    cache.set(projectId, fallback);
    return fallback;
  }
  const loaded = await new Promise<unknown>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(projectId);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  const state = loaded !== null
    ? sanitizeState(loaded, projectId)
    : cache.get(projectId) ?? emptyState(projectId);
  cache.set(projectId, state);
  return state;
}

export function getProjectToolsState(projectId: string): ProjectToolsState {
  if (!projectId) return emptyState('');
  let existing = cache.get(projectId);
  if (!existing) {
    existing = emptyState(projectId);
    cache.set(projectId, existing);
  }
  return existing;
}

export function clearGuestProjectTools(projectId: string): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  cache.delete(projectId);
}

/**
 * Deletes persisted Project Tools state (walkthroughs and secret exclusions)
 * when a project is permanently deleted.
 */
export async function deleteProjectToolsState(projectId: string): Promise<boolean> {
  if (!projectId) return false;
  cache.delete(projectId);
  if (isGuestProjectId(projectId)) return true;
  const db = await openDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(projectId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function commit(state: ProjectToolsState): ProjectToolsState {
  state.updatedAt = Date.now();
  cache.set(state.projectId, { ...state });
  void persistState(state);
  return cache.get(state.projectId)!;
}

/* ---------------- #95 Walkthrough helpers ---------------- */

export function createWalkthrough(projectId: string, name: string, description = ''): ProjectWalkthrough {
  const st = getProjectToolsState(projectId);
  const now = Date.now();
  const wt: ProjectWalkthrough = {
    id: makeId('wt'),
    name: name.trim() || 'Untitled Walkthrough',
    description: description.trim(),
    activeStepIndex: 0,
    completedStepIds: [],
    steps: [],
    updatedAt: now,
    lastVisitedAt: now,
  };
  st.walkthroughs = [wt, ...st.walkthroughs].slice(0, MAX_WALKTHROUGHS);
  commit(st);
  return wt;
}

export function updateWalkthroughMeta(
  projectId: string,
  walkthroughId: string,
  patch: { name?: string; description?: string },
): boolean {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt) return false;
  const nextWt: ProjectWalkthrough = {
    ...wt,
    name: patch.name !== undefined ? patch.name.trim() || 'Untitled Walkthrough' : wt.name,
    description: patch.description !== undefined ? patch.description.trim() : wt.description,
    updatedAt: Date.now(),
  };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return true;
}

export function deleteWalkthrough(projectId: string, walkthroughId: string): boolean {
  const st = getProjectToolsState(projectId);
  const before = st.walkthroughs.length;
  st.walkthroughs = st.walkthroughs.filter((w) => w.id !== walkthroughId);
  if (st.walkthroughs.length === before) return false;
  commit(st);
  return true;
}

export function addWalkthroughStep(
  projectId: string,
  walkthroughId: string,
  step: Omit<WalkthroughStep, 'id'>,
): WalkthroughStep | null {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt || wt.steps.length >= MAX_STEPS) return null;
  const startLine = Math.max(1, Math.floor(step.startLine || 1));
  const created: WalkthroughStep = {
    id: makeId('step'),
    title: step.title.trim() || 'Step',
    description: step.description.trim(),
    filePath: step.filePath.replace(/\\/g, '/').trim(),
    startLine,
    endLine: Math.max(startLine, Math.floor(step.endLine || startLine)),
  };
  const nextWt: ProjectWalkthrough = {
    ...wt,
    steps: [...wt.steps, created],
    updatedAt: Date.now(),
  };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return created;
}

export function duplicateWalkthroughStep(
  projectId: string,
  walkthroughId: string,
  stepId: string,
): WalkthroughStep | null {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt || wt.steps.length >= MAX_STEPS) return null;
  const idx = wt.steps.findIndex((s) => s.id === stepId);
  if (idx < 0) return null;
  const src = wt.steps[idx];
  const copy: WalkthroughStep = {
    ...src,
    id: makeId('step'),
    title: `${src.title} (Copy)`.slice(0, 160),
  };
  const next = [...wt.steps];
  next.splice(idx + 1, 0, copy);
  const nextWt: ProjectWalkthrough = { ...wt, steps: next, updatedAt: Date.now() };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return copy;
}

export function updateWalkthroughStep(
  projectId: string,
  walkthroughId: string,
  stepId: string,
  patch: Partial<Omit<WalkthroughStep, 'id'>>,
): boolean {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt) return false;
  const idx = wt.steps.findIndex((s) => s.id === stepId);
  if (idx < 0) return false;
  const cur = wt.steps[idx];
  const nextStart = patch.startLine !== undefined ? Math.max(1, Math.floor(patch.startLine)) : cur.startLine;
  const nextEnd = patch.endLine !== undefined ? Math.max(nextStart, Math.floor(patch.endLine)) : Math.max(nextStart, cur.endLine);
  const nextSteps = wt.steps.map((s, i) =>
    i === idx
      ? {
          ...s,
          ...patch,
          title: patch.title !== undefined ? patch.title.trim() || 'Step' : s.title,
          description: patch.description !== undefined ? patch.description.trim() : s.description,
          filePath: (patch.filePath ?? s.filePath).replace(/\\/g, '/').trim(),
          startLine: nextStart,
          endLine: nextEnd,
        }
      : s,
  );
  const nextWt: ProjectWalkthrough = { ...wt, steps: nextSteps, updatedAt: Date.now() };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return true;
}

export function reorderWalkthroughSteps(
  projectId: string,
  walkthroughId: string,
  fromIndex: number,
  toIndex: number,
): boolean {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt) return false;
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= wt.steps.length ||
    toIndex >= wt.steps.length ||
    fromIndex === toIndex
  ) {
    return false;
  }
  const next = [...wt.steps];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  const nextWt: ProjectWalkthrough = { ...wt, steps: next, updatedAt: Date.now() };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return true;
}

export function removeWalkthroughStep(
  projectId: string,
  walkthroughId: string,
  stepId: string,
): boolean {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt) return false;
  const next = wt.steps.filter((s) => s.id !== stepId);
  if (next.length === wt.steps.length) return false;
  const nextWt: ProjectWalkthrough = {
    ...wt,
    steps: next,
    completedStepIds: (wt.completedStepIds ?? []).filter((id) => id !== stepId),
    activeStepIndex: Math.max(0, Math.min(wt.activeStepIndex, Math.max(0, next.length - 1))),
    updatedAt: Date.now(),
  };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return true;
}

export function toggleWalkthroughStepCompleted(
  projectId: string,
  walkthroughId: string,
  stepId: string,
): boolean {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt || !wt.steps.some((s) => s.id === stepId)) return false;
  const cur = new Set(wt.completedStepIds ?? []);
  if (cur.has(stepId)) cur.delete(stepId);
  else cur.add(stepId);
  const nextWt: ProjectWalkthrough = {
    ...wt,
    completedStepIds: Array.from(cur),
    updatedAt: Date.now(),
  };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return true;
}

export function setWalkthroughActiveStep(
  projectId: string,
  walkthroughId: string,
  index: number,
): boolean {
  const st = getProjectToolsState(projectId);
  const wt = st.walkthroughs.find((w) => w.id === walkthroughId);
  if (!wt) return false;
  const nextWt: ProjectWalkthrough = {
    ...wt,
    activeStepIndex: Math.max(0, Math.min(Math.max(0, wt.steps.length - 1), index)),
    lastVisitedAt: Date.now(),
    updatedAt: Date.now(),
  };
  st.walkthroughs = st.walkthroughs.map((w) => (w.id === walkthroughId ? nextWt : w));
  commit(st);
  return true;
}

export function validateWalkthroughSteps(
  steps: WalkthroughStep[],
  files: Array<{ path: string; content: string }>,
): StepValidationResult[] {
  const byPath = new Map<string, string>();
  for (const f of files) {
    byPath.set(f.path.replace(/\\/g, '/'), f.content ?? '');
  }
  return steps.map((step) => {
    const clean = step.filePath.replace(/\\/g, '/').trim();
    if (!isSafeWalkthroughPath(clean)) {
      return {
        stepId: step.id,
        status: 'invalid-path',
        reason: `Unsafe or invalid file path "${clean}".`,
      };
    }
    if (!byPath.has(clean)) {
      return {
        stepId: step.id,
        status: 'missing-file',
        reason: `File "${clean}" was renamed or deleted.`,
      };
    }
    const lineCount = Math.max(1, byPath.get(clean)!.replace(/\r\n/g, '\n').split('\n').length);
    if (step.startLine > lineCount || step.endLine > lineCount) {
      return {
        stepId: step.id,
        status: 'invalid-range',
        reason: `Range ${step.startLine}-${step.endLine} exceeds file length (${lineCount} lines).`,
      };
    }
    return { stepId: step.id, status: 'valid' };
  });
}

export function exportWalkthroughJson(wt: ProjectWalkthrough): string {
  return JSON.stringify(
    {
      format: 'gb-coder-walkthrough-v1',
      name: wt.name,
      description: wt.description ?? '',
      steps: wt.steps.map((s) => ({
        title: s.title,
        description: s.description,
        filePath: s.filePath,
        startLine: s.startLine,
        endLine: s.endLine,
      })),
    },
    null,
    2,
  );
}

export function importWalkthroughJson(
  projectId: string,
  rawJson: string,
): { ok: boolean; walkthrough?: ProjectWalkthrough; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON file.' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Walkthrough JSON must be an object.' };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== undefined && obj.format !== 'gb-coder-walkthrough-v1') {
    return { ok: false, error: `Unsupported walkthrough format "${String(obj.format)}".` };
  }
  if (!Array.isArray(obj.steps)) {
    return { ok: false, error: 'Walkthrough JSON must contain a "steps" array.' };
  }
  const validSteps: Omit<WalkthroughStep, 'id'>[] = [];
  for (let i = 0; i < obj.steps.length; i++) {
    if (validSteps.length >= MAX_STEPS) break;
    const s = sanitizeStep(obj.steps[i]);
    if (!s) {
      return { ok: false, error: `Step ${i + 1} is invalid or missing filePath.` };
    }
    if (!isSafeWalkthroughPath(s.filePath)) {
      return { ok: false, error: `Step ${i + 1} contains unsafe file path "${s.filePath}".` };
    }
    validSteps.push({
      title: s.title,
      description: s.description,
      filePath: s.filePath,
      startLine: s.startLine,
      endLine: s.endLine,
    });
  }
  const wt = createWalkthrough(
    projectId,
    typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Imported Walkthrough',
    typeof obj.description === 'string' ? obj.description : '',
  );
  for (const s of validSteps) {
    addWalkthroughStep(projectId, wt.id, s);
  }
  const updated = getProjectToolsState(projectId).walkthroughs.find((w) => w.id === wt.id) ?? wt;
  return { ok: true, walkthrough: updated };
}

/* ---------------- #88 Secret Exclusion helpers ---------------- */

export function addSecretExclusion(
  projectId: string,
  input: { path: string; ruleId: string; reason: string },
): SecretExclusion {
  const st = getProjectToolsState(projectId);
  const excl: SecretExclusion = {
    id: makeId('excl'),
    projectId,
    path: (input.path || '*').replace(/\\/g, '/').trim(),
    ruleId: input.ruleId,
    reason: input.reason.trim() || 'User-scoped exclusion',
    createdAt: Date.now(),
  };
  st.secretExclusions = [excl, ...st.secretExclusions].slice(0, MAX_EXCLUSIONS);
  commit(st);
  return excl;
}

export function removeSecretExclusion(projectId: string, exclusionId: string): boolean {
  const st = getProjectToolsState(projectId);
  const before = st.secretExclusions.length;
  st.secretExclusions = st.secretExclusions.filter((e) => e.id !== exclusionId);
  if (st.secretExclusions.length === before) return false;
  commit(st);
  return true;
}

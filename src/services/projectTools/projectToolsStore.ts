/**
 * Project Tools store (#95 Project Walkthrough + #88 Secret Scanner Exclusions).
 *
 * - Project-scoped persistence in IndexedDB (`gb-coder-project-tools`).
 * - Disposable guest sessions (`isGuestProjectId(projectId)`) live STRICTLY in
 *   volatile in-memory Maps and are wiped by `clearGuestProjectTools(projectId)`.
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
  activeStepIndex: number;
  steps: WalkthroughStep[];
  updatedAt: number;
}

export interface ProjectToolsState {
  projectId: string;
  walkthroughs: ProjectWalkthrough[];
  secretExclusions: SecretExclusion[];
  updatedAt: number;
}

export interface StepValidationResult {
  stepId: string;
  status: 'valid' | 'missing-file' | 'invalid-range';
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

function emptyState(projectId: string): ProjectToolsState {
  return { projectId, walkthroughs: [], secretExclusions: [], updatedAt: Date.now() };
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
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
      req.onerror = () => resolve(null);
    } catch {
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

async function persistState(state: ProjectToolsState): Promise<void> {
  if (!state.projectId || isGuestProjectId(state.projectId)) return;
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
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
  const loaded = await new Promise<ProjectToolsState | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(projectId);
      req.onsuccess = () => resolve((req.result as ProjectToolsState) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  const state = loaded ?? cache.get(projectId) ?? emptyState(projectId);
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

function commit(state: ProjectToolsState): ProjectToolsState {
  state.updatedAt = Date.now();
  cache.set(state.projectId, { ...state });
  void persistState(state);
  return cache.get(state.projectId)!;
}

/* ---------------- #95 Walkthrough helpers ---------------- */

export function createWalkthrough(projectId: string, name: string): ProjectWalkthrough {
  const st = getProjectToolsState(projectId);
  const wt: ProjectWalkthrough = {
    id: makeId('wt'),
    name: name.trim() || 'Untitled Walkthrough',
    activeStepIndex: 0,
    steps: [],
    updatedAt: Date.now(),
  };
  st.walkthroughs = [wt, ...st.walkthroughs].slice(0, MAX_WALKTHROUGHS);
  commit(st);
  return wt;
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
  const created: WalkthroughStep = {
    id: makeId('step'),
    title: step.title.trim() || 'Step',
    description: step.description.trim(),
    filePath: step.filePath.replace(/\\/g, '/').trim(),
    startLine: Math.max(1, Math.floor(step.startLine || 1)),
    endLine: Math.max(Math.max(1, Math.floor(step.startLine || 1)), Math.floor(step.endLine || step.startLine || 1)),
  };
  wt.steps = [...wt.steps, created];
  wt.updatedAt = Date.now();
  commit(st);
  return created;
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
  wt.steps = wt.steps.map((s, i) =>
    i === idx
      ? {
          ...s,
          ...patch,
          filePath: (patch.filePath ?? s.filePath).replace(/\\/g, '/').trim(),
          startLine: nextStart,
          endLine: nextEnd,
        }
      : s,
  );
  wt.updatedAt = Date.now();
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
  wt.steps = next;
  wt.updatedAt = Date.now();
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
  wt.steps = next;
  wt.activeStepIndex = Math.max(0, Math.min(wt.activeStepIndex, Math.max(0, next.length - 1)));
  wt.updatedAt = Date.now();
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
  wt.activeStepIndex = Math.max(0, Math.min(Math.max(0, wt.steps.length - 1), index));
  wt.updatedAt = Date.now();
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
    const clean = step.filePath.replace(/\\/g, '/');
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

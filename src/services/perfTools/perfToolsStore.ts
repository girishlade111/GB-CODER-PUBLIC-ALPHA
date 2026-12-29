/**
 * Performance Tools Store (Batch 05: #121, #109, #57).
 *
 * - Project-scoped persistence in IndexedDB (`gb-coder-perf-tools`).
 * - Guest sessions (`isGuestProjectId(projectId)`) stay strictly in volatile
 *   memory and are wiped by `clearGuestPerfTools(projectId)`.
 */

import { isGuestProjectId } from '../guest/guestIdentity.ts';
import type { ProjectFile } from '../../types/files.ts';
import type { BuildOutputRecord } from './buildOutputExplorer.ts';
import { evaluateRouteAssetBudgets, type RouteBudgetConfig } from './routeAssetBudgets.ts';
import { DEFAULT_RUNTIME_THRESHOLDS, type RuntimeBudgetThresholds } from './runtimeBudget.ts';

export interface AutoRouteBudgetSummary {
  buildId: string;
  status: 'succeeded' | 'skipped';
  checkedAt: number;
  routeCount: number;
  exceededCount: number;
  warningCount: number;
}

export interface RuntimeRunSummary {
  runId: string;
  at: number;
  elapsedMs: number;
  outputBytes: number;
  messageCount: number;
  errorCount: number;
  warningCount: number;
  stoppedByBudget: boolean;
  stopReason: string | null;
}

export interface ProjectPerfState {
  projectId: string;
  builds: BuildOutputRecord[];
  routeBudgets: Record<string, RouteBudgetConfig>;
  autoCheckAfterBuild: boolean;
  lastAutoRouteBudgetCheck: AutoRouteBudgetSummary | null;
  autoRouteBudgetHistory?: AutoRouteBudgetSummary[];
  runtimeThresholds: RuntimeBudgetThresholds;
  runtimeHistory?: RuntimeRunSummary[];
  updatedAt: number;
}

const DB_NAME = 'gb-coder-perf-tools';
const DB_VERSION = 1;
const STORE_NAME = 'projectPerfStates';
const MAX_BUILDS = 20;
const MAX_AUTO_HISTORY = 20;
const MAX_RUNTIME_HISTORY = 20;

const cache = new Map<string, ProjectPerfState>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function emptyState(projectId: string): ProjectPerfState {
  return {
    projectId,
    builds: [],
    routeBudgets: {},
    autoCheckAfterBuild: false,
    lastAutoRouteBudgetCheck: null,
    autoRouteBudgetHistory: [],
    runtimeThresholds: { ...DEFAULT_RUNTIME_THRESHOLDS },
    runtimeHistory: [],
    updatedAt: Date.now(),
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
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function closePerfToolsDb(): Promise<void> {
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

async function persist(state: ProjectPerfState): Promise<void> {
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

export async function hydratePerfToolsState(projectId: string): Promise<ProjectPerfState> {
  if (!projectId) return emptyState('');
  if (isGuestProjectId(projectId)) {
    const st = cache.get(projectId) ?? emptyState(projectId);
    cache.set(projectId, st);
    return st;
  }
  const db = await openDb();
  if (!db) {
    const fallback = cache.get(projectId) ?? emptyState(projectId);
    cache.set(projectId, fallback);
    return fallback;
  }
  const loaded = await new Promise<ProjectPerfState | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(projectId);
      req.onsuccess = () => resolve((req.result as ProjectPerfState) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  const base = loaded ?? cache.get(projectId) ?? emptyState(projectId);
  const state: ProjectPerfState = {
    ...emptyState(projectId),
    ...base,
    runtimeThresholds: { ...DEFAULT_RUNTIME_THRESHOLDS, ...(base.runtimeThresholds ?? {}) },
    autoRouteBudgetHistory: Array.isArray(base.autoRouteBudgetHistory) ? base.autoRouteBudgetHistory : [],
    runtimeHistory: Array.isArray(base.runtimeHistory) ? base.runtimeHistory : [],
  };
  cache.set(projectId, state);
  return state;
}

export function getPerfToolsState(projectId: string): ProjectPerfState {
  if (!projectId) return emptyState('');
  let existing = cache.get(projectId);
  if (!existing) {
    existing = emptyState(projectId);
    cache.set(projectId, existing);
  }
  return existing;
}

export function clearGuestPerfTools(projectId: string): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  cache.delete(projectId);
}

function commit(state: ProjectPerfState): ProjectPerfState {
  const next: ProjectPerfState = { ...state, updatedAt: Date.now() };
  cache.set(next.projectId, next);
  void persist(next);
  return next;
}

export function saveBuildOutputRecord(projectId: string, record: BuildOutputRecord): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  return commit({
    ...st,
    builds: [record, ...st.builds.filter((b) => b.buildId !== record.buildId)].slice(0, MAX_BUILDS),
  });
}

export function saveRouteBudgetConfig(projectId: string, config: RouteBudgetConfig): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  return commit({
    ...st,
    routeBudgets: { ...st.routeBudgets, [config.routeId]: config },
  });
}

export function deleteRouteBudgetConfig(projectId: string, routeId: string): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  const nextBudgets = { ...st.routeBudgets };
  delete nextBudgets[routeId];
  return commit({ ...st, routeBudgets: nextBudgets });
}

export function resetRouteBudgets(projectId: string): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  return commit({ ...st, routeBudgets: {}, lastAutoRouteBudgetCheck: null, autoRouteBudgetHistory: [] });
}

export function setAutoCheckAfterBuild(projectId: string, enabled: boolean): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  return commit({ ...st, autoCheckAfterBuild: enabled });
}

export function saveRuntimeThresholds(projectId: string, thresholds: RuntimeBudgetThresholds): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  return commit({ ...st, runtimeThresholds: { ...DEFAULT_RUNTIME_THRESHOLDS, ...thresholds } });
}

export function saveRuntimeRunSummary(projectId: string, summary: RuntimeRunSummary): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  const prev = Array.isArray(st.runtimeHistory) ? st.runtimeHistory : [];
  return commit({
    ...st,
    runtimeHistory: [summary, ...prev.filter((r) => r.runId !== summary.runId)].slice(0, MAX_RUNTIME_HISTORY),
  });
}

/**
 * Opt-in post-build Route Asset Budget check (#109).
 * Runs ONLY when `autoCheckAfterBuild` is enabled, `buildStatus === 'succeeded'`,
 * and `buildId` has not already been evaluated.
 */
export function runPostBuildRouteBudgetCheck(
  projectId: string,
  buildId: string,
  buildStatus: 'succeeded' | 'failed' | 'cancelled',
  files: ProjectFile[],
): AutoRouteBudgetSummary | null {
  if (!projectId || !buildId || buildStatus !== 'succeeded') return null;
  const st = getPerfToolsState(projectId);
  if (!st.autoCheckAfterBuild) return null;
  if (st.lastAutoRouteBudgetCheck?.buildId === buildId) return null;
  const results = evaluateRouteAssetBudgets(files, st.routeBudgets);
  const summary: AutoRouteBudgetSummary = {
    buildId,
    status: 'succeeded',
    checkedAt: Date.now(),
    routeCount: results.length,
    exceededCount: results.filter((r) => r.status === 'exceeded').length,
    warningCount: results.filter((r) => r.status === 'warning').length,
  };
  const prevHist = Array.isArray(st.autoRouteBudgetHistory) ? st.autoRouteBudgetHistory : [];
  commit({
    ...st,
    lastAutoRouteBudgetCheck: summary,
    autoRouteBudgetHistory: [summary, ...prevHist.filter((h) => h.buildId !== buildId)].slice(0, MAX_AUTO_HISTORY),
  });
  return summary;
}

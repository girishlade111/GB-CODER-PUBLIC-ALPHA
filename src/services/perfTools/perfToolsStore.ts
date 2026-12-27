/**
 * Performance Tools Store (Batch 05: #121, #109, #57).
 *
 * - Project-scoped persistence in IndexedDB (`gb-coder-perf-tools`).
 * - Guest sessions (`isGuestProjectId(projectId)`) stay strictly in volatile
 *   memory and are wiped by `clearGuestPerfTools(projectId)`.
 */

import { isGuestProjectId } from '../guest/guestIdentity.ts';
import type { BuildOutputRecord } from './buildOutputExplorer.ts';
import type { RouteBudgetConfig } from './routeAssetBudgets.ts';
import { DEFAULT_RUNTIME_THRESHOLDS, type RuntimeBudgetThresholds } from './runtimeBudget.ts';

export interface ProjectPerfState {
  projectId: string;
  builds: BuildOutputRecord[];
  routeBudgets: Record<string, RouteBudgetConfig>;
  autoCheckAfterBuild: boolean;
  runtimeThresholds: RuntimeBudgetThresholds;
  updatedAt: number;
}

const DB_NAME = 'gb-coder-perf-tools';
const DB_VERSION = 1;
const STORE_NAME = 'projectPerfStates';
const MAX_BUILDS = 20;

const cache = new Map<string, ProjectPerfState>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function emptyState(projectId: string): ProjectPerfState {
  return {
    projectId,
    builds: [],
    routeBudgets: {},
    autoCheckAfterBuild: false,
    runtimeThresholds: { ...DEFAULT_RUNTIME_THRESHOLDS },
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
  const state = loaded ?? cache.get(projectId) ?? emptyState(projectId);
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
  state.updatedAt = Date.now();
  cache.set(state.projectId, { ...state });
  void persist(state);
  return cache.get(state.projectId)!;
}

export function saveBuildOutputRecord(projectId: string, record: BuildOutputRecord): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  st.builds = [record, ...st.builds.filter((b) => b.buildId !== record.buildId)].slice(0, MAX_BUILDS);
  return commit(st);
}

export function saveRouteBudgetConfig(projectId: string, config: RouteBudgetConfig): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  st.routeBudgets = { ...st.routeBudgets, [config.routeId]: config };
  return commit(st);
}

export function setAutoCheckAfterBuild(projectId: string, enabled: boolean): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  st.autoCheckAfterBuild = enabled;
  return commit(st);
}

export function saveRuntimeThresholds(projectId: string, thresholds: RuntimeBudgetThresholds): ProjectPerfState {
  const st = getPerfToolsState(projectId);
  st.runtimeThresholds = { ...thresholds };
  return commit(st);
}

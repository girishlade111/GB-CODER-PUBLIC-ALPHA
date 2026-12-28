/**
 * Project-scoped Design & Preview Lab Store (Batch 02: #70, #73, #74).
 *
 * - Normal projects persist in dedicated IndexedDB `gb-coder-design-lab`.
 * - Guest sessions (`isGuestProjectId(projectId)`) stay strictly in volatile
 *   in-memory Maps and wipe cleanly on `clearGuestDesignLab(projectId)`.
 * - Also discovers real project Web Components & HTML/template components
 *   honestly without claiming unsupported React/Vue SFC compilation.
 */
import { isGuestProjectId } from '../guest/guestIdentity.ts';
import type { ProjectFile } from '../../types/files';
import {
  DEFAULT_LOCALIZATION_CONFIG,
  type LocalizationStressConfig,
} from './previewDesignBridge.ts';

export const DESIGN_LAB_DB_NAME = 'gb-coder-design-lab' as const;
export const DESIGN_LAB_DB_VERSION = 1 as const;
const STORE_NAME = 'projectDesignStates';

export interface DiscoveredComponent {
  id: string;
  name: string;
  kind: 'web-component' | 'html-component' | 'unsupported-framework';
  filePath: string;
  tagName?: string;
  props: Array<{ name: string; type: 'string' | 'number' | 'boolean'; defaultValue: string }>;
  note?: string;
}

export interface ComponentVariantRecord {
  id: string;
  projectId: string;
  componentId: string;
  componentName: string;
  name: string;
  propsValues: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

export interface A11yObservationRecord {
  id: string;
  projectId: string;
  selector: string;
  note: string;
  createdAt: number;
}

export interface ProjectDesignLabState {
  localization: LocalizationStressConfig;
  variants: ComponentVariantRecord[];
  observations: A11yObservationRecord[];
}

function emptyState(): ProjectDesignLabState {
  return {
    localization: { ...DEFAULT_LOCALIZATION_CONFIG },
    variants: [],
    observations: [],
  };
}

function makeId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID().slice(0, 10)}`;
    }
  } catch {
    // fallback
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const cache = new Map<string, ProjectDesignLabState>();
const hydrated = new Set<string>();
const listeners = new Set<() => void>();
let dbPromise: Promise<IDBDatabase> | null = null;

function notify(): void {
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeDesignLab(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getBucket(projectId: string): ProjectDesignLabState {
  let st = cache.get(projectId);
  if (!st) {
    st = emptyState();
    cache.set(projectId, st);
  }
  return st;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DESIGN_LAB_DB_NAME, DESIGN_LAB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'projectId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open design lab DB'));
    };
  });
  return dbPromise;
}

export async function closeDesignLabDb(): Promise<void> {
  if (!dbPromise) return;
  try {
    (await dbPromise).close();
  } catch { /* ignore */ } finally {
    dbPromise = null;
  }
}

async function persist(projectId: string): Promise<void> {
  if (!projectId || isGuestProjectId(projectId)) return;
  const st = cache.get(projectId);
  if (!st) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      tx.objectStore(STORE_NAME).put({ projectId, ...st });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Non-fatal in restricted environments
  }
}

export async function hydrateDesignLabProject(projectId: string): Promise<ProjectDesignLabState> {
  if (!projectId) return emptyState();
  if (isGuestProjectId(projectId)) {
    hydrated.add(projectId);
    return getBucket(projectId);
  }
  if (hydrated.has(projectId)) return getBucket(projectId);
  try {
    const db = await openDb();
    const row = await new Promise<(ProjectDesignLabState & { projectId: string }) | undefined>(
      (resolve, reject) => {
        const tx = db.transaction([STORE_NAME], 'readonly');
        const req = tx.objectStore(STORE_NAME).get(projectId);
        req.onsuccess = () => resolve(req.result as (ProjectDesignLabState & { projectId: string }) | undefined);
        req.onerror = () => reject(req.error);
      },
    );
    const merged: ProjectDesignLabState = {
      localization: row?.localization
        ? { ...DEFAULT_LOCALIZATION_CONFIG, ...row.localization }
        : { ...DEFAULT_LOCALIZATION_CONFIG },
      variants: Array.isArray(row?.variants) ? row.variants.slice(0, 40) : [],
      observations: Array.isArray(row?.observations) ? row.observations.slice(0, 60) : [],
    };
    cache.set(projectId, merged);
    hydrated.add(projectId);
    notify();
    return merged;
  } catch {
    hydrated.add(projectId);
    return getBucket(projectId);
  }
}

export function getDesignLabState(projectId: string | null | undefined): ProjectDesignLabState {
  if (!projectId) return emptyState();
  return getBucket(projectId);
}

export function clearGuestDesignLab(projectId: string | null | undefined): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  cache.delete(projectId);
  hydrated.delete(projectId);
  notify();
}

export async function deleteProjectDesignLab(projectId: string | null | undefined): Promise<void> {
  if (!projectId) return;
  cache.delete(projectId);
  hydrated.delete(projectId);
  notify();
  if (isGuestProjectId(projectId)) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      tx.objectStore(STORE_NAME).delete(projectId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Non-fatal in restricted environments
  }
}

export function renameComponentVariant(
  projectId: string,
  variantId: string,
  newName: string,
): ComponentVariantRecord | null {
  const clean = newName.trim().slice(0, 60);
  if (!clean) return null;
  const st = getBucket(projectId);
  const idx = st.variants.findIndex((v) => v.id === variantId && v.projectId === projectId);
  if (idx === -1) return null;
  const updated: ComponentVariantRecord = {
    ...st.variants[idx],
    name: clean,
    updatedAt: Date.now(),
  };
  st.variants = st.variants.map((v, i) => (i === idx ? updated : v));
  notify();
  void persist(projectId);
  return updated;
}

export function duplicateComponentVariant(
  projectId: string,
  variantId: string,
): ComponentVariantRecord | null {
  const st = getBucket(projectId);
  const orig = st.variants.find((v) => v.id === variantId && v.projectId === projectId);
  if (!orig) return null;
  return saveComponentVariant({
    projectId,
    componentId: orig.componentId,
    componentName: orig.componentName,
    name: `${orig.name} (Copy)`.slice(0, 60),
    propsValues: { ...orig.propsValues },
  });
}

export function saveLocalizationConfig(
  projectId: string,
  patch: Partial<LocalizationStressConfig>,
): LocalizationStressConfig {
  const st = getBucket(projectId);
  st.localization = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : st.localization.enabled,
    expansionPercent:
      patch.expansionPercent !== undefined
        ? Math.max(0, Math.min(200, Math.round(Number(patch.expansionPercent) || 0)))
        : st.localization.expansionPercent,
    pseudoLocalize:
      patch.pseudoLocalize !== undefined
        ? Boolean(patch.pseudoLocalize)
        : st.localization.pseudoLocalize,
    rtl: patch.rtl !== undefined ? Boolean(patch.rtl) : st.localization.rtl,
    longWordStress:
      patch.longWordStress !== undefined
        ? Boolean(patch.longWordStress)
        : Boolean(st.localization.longWordStress),
    multilineStress:
      patch.multilineStress !== undefined
        ? Boolean(patch.multilineStress)
        : Boolean(st.localization.multilineStress),
  };
  notify();
  void persist(projectId);
  return { ...st.localization };
}

export function saveComponentVariant(input: {
  id?: string;
  projectId: string;
  componentId: string;
  componentName: string;
  name: string;
  propsValues: Record<string, string>;
}): ComponentVariantRecord {
  const st = getBucket(input.projectId);
  const now = Date.now();
  const existing = input.id ? st.variants.find((v) => v.id === input.id && v.projectId === input.projectId) : undefined;
  const rec: ComponentVariantRecord = {
    id: existing?.id ?? makeId('cvar'),
    projectId: input.projectId,
    componentId: input.componentId,
    componentName: input.componentName,
    name: input.name.trim().slice(0, 60) || 'Unnamed Variant',
    propsValues: { ...input.propsValues },
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  st.variants = [rec, ...st.variants.filter((v) => v.id !== rec.id)].slice(0, 40);
  notify();
  void persist(input.projectId);
  return rec;
}

export function deleteComponentVariant(projectId: string, variantId: string): boolean {
  const st = getBucket(projectId);
  const before = st.variants.length;
  st.variants = st.variants.filter((v) => !(v.id === variantId && v.projectId === projectId));
  if (st.variants.length === before) return false;
  notify();
  void persist(projectId);
  return true;
}

export function addA11yObservation(input: {
  projectId: string;
  selector: string;
  note: string;
}): A11yObservationRecord | null {
  const cleanNote = input.note.trim().slice(0, 400);
  if (!cleanNote) return null;
  const st = getBucket(input.projectId);
  const rec: A11yObservationRecord = {
    id: makeId('obs'),
    projectId: input.projectId,
    selector: input.selector.trim() || 'document',
    note: cleanNote,
    createdAt: Date.now(),
  };
  st.observations = [rec, ...st.observations].slice(0, 60);
  notify();
  void persist(input.projectId);
  return rec;
}

export function deleteA11yObservation(projectId: string, id: string): void {
  const st = getBucket(projectId);
  st.observations = st.observations.filter((o) => !(o.id === id && o.projectId === projectId));
  notify();
  void persist(projectId);
}

/**
 * Discovers real browser-renderable components in project files:
 * - Native Web Components (`customElements.define('tag-name', ...)`)
 * - HTML components under `components/*.html` or `<template id="...">`
 * - Honestly lists React/Vue/Svelte files as unsupported for isolated static rendering.
 */
export function discoverProjectComponents(files: ProjectFile[]): DiscoveredComponent[] {
  const found: DiscoveredComponent[] = [];
  for (const file of files) {
    const p = (file.path || '').replace(/\\/g, '/');
    const text = file.content ?? '';

    if (/\.(?:m?js)$/i.test(p)) {
      const defRe = /customElements\.define\s*\(\s*['"]([a-z][a-z0-9-]*-[a-z0-9-]*)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = defRe.exec(text)) !== null) {
        const tagName = m[1];
        const attrMatch = /observedAttributes\s*\(\s*\)\s*\{\s*return\s*\[([^\]]*)\]/.exec(text);
        const props: DiscoveredComponent['props'] = [];
        if (attrMatch) {
          const itemRe = /['"]([a-zA-Z0-9_-]+)['"]/g;
          let am: RegExpExecArray | null;
          while ((am = itemRe.exec(attrMatch[1])) !== null) {
            props.push({ name: am[1], type: 'string', defaultValue: '' });
          }
        }
        found.push({
          id: `wc:${p}:${tagName}`,
          name: `<${tagName}>`,
          kind: 'web-component',
          filePath: p,
          tagName,
          props: props.length > 0 ? props : [{ name: 'label', type: 'string', defaultValue: 'Button' }],
        });
      }
    } else if (/\.html?$/i.test(p) && /(?:^|\/)components\//i.test(p)) {
      const propsSet = new Set<string>();
      const phRe = /\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g;
      let pm: RegExpExecArray | null;
      while ((pm = phRe.exec(text)) !== null) propsSet.add(pm[1]);
      const base = p.split('/').pop()?.replace(/\.html?$/i, '') || p;
      found.push({
        id: `html:${p}`,
        name: base,
        kind: 'html-component',
        filePath: p,
        props: Array.from(propsSet).map((name) => ({ name, type: 'string', defaultValue: '' })),
      });
    } else if (/\.(?:tsx|jsx|vue|svelte)$/i.test(p) && /(?:^|\/)components\//i.test(p)) {
      found.push({
        id: `unsup:${p}`,
        name: p.split('/').pop() || p,
        kind: 'unsupported-framework',
        filePath: p,
        props: [],
        note: 'Requires framework bundler (WebContainer dev server). Isolated static Component States supports native Web Components and components/*.html files.',
      });
    }
  }
  return found;
}

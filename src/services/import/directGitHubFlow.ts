/**
 * Direct GitHub URL Import Flow Coordinator (Phase 10).
 *
 * Provides:
 * - Request-key normalization and existing local-project matching to prevent
 *   duplicate imports across refreshes, React StrictMode double mounts, and
 *   repeated navigation without overwriting user edits.
 * - Single-flight deduplication and cancellation management.
 * - Interrupted-import session marker recovery.
 * - Atomic local IndexedDB project creation with default untrusted state.
 */

import {
  createProject,
  suggestProjectName,
  validateProjectName,
  type EditorStyle,
  type ProjectRecord,
} from '../projects/projectDatabase';
import { runtimeTrustRegistry } from '../webcontainer/runtimeTrust';
import type {
  PublicGitHubImportResult,
  PublicGitHubRepoInfo,
} from './publicGitHubImport';

const INFLIGHT_STORAGE_KEY = 'gb_coder_direct_import_inflight_v1';

export interface DirectImportTargetKeyInput {
  repoFullName: string;
  ref?: string;
  commitSha?: string;
  subdirectory?: string;
}

export function normalizeDirectSubdir(subdirectory?: string): string {
  return (subdirectory || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim();
}

export function buildDirectImportRequestKey(target: DirectImportTargetKeyInput): string {
  const repo = target.repoFullName.trim().toLowerCase();
  const ref = (target.ref || target.commitSha || '').trim();
  const subdir = normalizeDirectSubdir(target.subdirectory).toLowerCase();
  return `${repo}::${ref}::${subdir}`;
}

/**
 * Finds an existing local project imported from the same repository, ref/commit,
 * and subdirectory so repeated opens or refreshes reuse the local copy instead
 * of duplicating or overwriting user edits.
 */
export function findMatchingImportedProject(
  projects: ProjectRecord[],
  target: DirectImportTargetKeyInput,
): ProjectRecord | null {
  const normalizedRepo = target.repoFullName.trim().toLowerCase();
  const normalizedSubdir = normalizeDirectSubdir(target.subdirectory).toLowerCase();
  const requestedRef = target.ref?.trim() || '';
  const requestedSha = target.commitSha?.trim() || '';

  const candidates = projects.filter((project) => {
    const src = project.importSource;
    if (!src?.repoFullName) return false;
    if (src.repoFullName.trim().toLowerCase() !== normalizedRepo) return false;
    const srcSubdir = normalizeDirectSubdir(src.subdirectory).toLowerCase();
    if (srcSubdir !== normalizedSubdir) return false;

    if (requestedSha && src.commitSha) {
      return src.commitSha.trim() === requestedSha;
    }
    if (requestedRef) {
      return (
        src.ref?.trim() === requestedRef ||
        src.commitSha?.trim() === requestedRef
      );
    }
    return true;
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.lastOpenedAt || b.createdAt) - (a.lastOpenedAt || a.createdAt));
  return candidates[0];
}

export interface InFlightSessionMarker {
  key: string;
  repoFullName: string;
  startedAt: number;
}

export function markDirectImportInFlight(key: string, repoFullName: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const payload: InFlightSessionMarker = {
      key,
      repoFullName,
      startedAt: Date.now(),
    };
    sessionStorage.setItem(INFLIGHT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore restricted sessionStorage environments
  }
}

export function clearDirectImportInFlight(key?: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (!key) {
      sessionStorage.removeItem(INFLIGHT_STORAGE_KEY);
      return;
    }
    const raw = sessionStorage.getItem(INFLIGHT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<InFlightSessionMarker>;
    if (parsed.key === key) {
      sessionStorage.removeItem(INFLIGHT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage parse errors
  }
}

export function readInterruptedDirectImport(key: string): InFlightSessionMarker | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(INFLIGHT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<InFlightSessionMarker>;
    if (
      parsed &&
      typeof parsed.key === 'string' &&
      parsed.key === key &&
      typeof parsed.repoFullName === 'string' &&
      typeof parsed.startedAt === 'number'
    ) {
      return parsed as InFlightSessionMarker;
    }
  } catch {
    // Ignore storage parse errors
  }
  return null;
}

interface FlightEntry<T> {
  key: string;
  controller: AbortController;
  promise: Promise<T>;
  subscribers: number;
  settled: boolean;
}

/**
 * Deduplicates concurrent in-flight requests per target key and tolerates
 * React StrictMode synchronous unmount/remount cycles via microtask lease release.
 */
export class SingleFlightDirectImportController<T> {
  private flights = new Map<string, FlightEntry<T>>();

  public run(
    key: string,
    task: (signal: AbortSignal) => Promise<T>,
  ): { promise: Promise<T>; release: () => void; abortNow: () => void } {
    let entry = this.flights.get(key);
    if (!entry || entry.controller.signal.aborted) {
      const controller = new AbortController();
      const createdEntry: FlightEntry<T> = {
        key,
        controller,
        subscribers: 0,
        settled: false,
        promise: Promise.resolve() as Promise<T>,
      };
      createdEntry.promise = task(controller.signal).finally(() => {
        createdEntry.settled = true;
        if (this.flights.get(key) === createdEntry) {
          this.flights.delete(key);
        }
      });
      this.flights.set(key, createdEntry);
      entry = createdEntry;
    }

    entry.subscribers += 1;
    let released = false;

    const release = () => {
      if (released) return;
      released = true;
      entry!.subscribers = Math.max(0, entry!.subscribers - 1);
      // Defer abort by a microtask so StrictMode unmount+remount keeps subscribers > 0
      queueMicrotask(() => {
        const current = this.flights.get(key);
        if (current === entry && entry!.subscribers === 0 && !entry!.settled) {
          entry!.controller.abort();
          this.flights.delete(key);
        }
      });
    };

    const abortNow = () => {
      released = true;
      entry!.subscribers = 0;
      if (!entry!.settled) {
        entry!.controller.abort();
      }
      if (this.flights.get(key) === entry) {
        this.flights.delete(key);
      }
    };

    return {
      promise: entry.promise,
      release,
      abortNow,
    };
  }

  public cancelKey(key: string): void {
    const entry = this.flights.get(key);
    if (!entry) return;
    entry.subscribers = 0;
    if (!entry.settled) {
      entry.controller.abort();
    }
    this.flights.delete(key);
  }

  public activeCount(): number {
    return this.flights.size;
  }
}

export const sharedInspectFlightController =
  new SingleFlightDirectImportController<PublicGitHubRepoInfo>();
export const sharedImportFlightController =
  new SingleFlightDirectImportController<PublicGitHubImportResult>();

export function buildNonCollidingImportName(
  desiredName: string,
  existingProjects: ProjectRecord[],
): string {
  const base = validateProjectName(desiredName) ? desiredName.trim() : 'github-project';
  const taken = new Set(existingProjects.map((p) => p.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) {
    return base;
  }
  let suffix = 2;
  while (suffix < 200) {
    const candidate = `${base} (${suffix})`;
    if (!taken.has(candidate.toLowerCase()) && validateProjectName(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
  return suggestProjectName(existingProjects);
}

export interface FinalizeDirectImportParams {
  importResult: PublicGitHubImportResult;
  existingProjects: ProjectRecord[];
  projectNameOverride?: string;
  trustChoice: 'import_only' | 'trust_and_run';
  createProjectFn?: typeof createProject;
}

/**
 * Persists a completed public GitHub import into local IndexedDB and applies
 * the chosen initial trust boundary without triggering any remote cloud sync.
 */
export async function finalizeDirectGitHubProject(
  params: FinalizeDirectImportParams,
): Promise<{ record: ProjectRecord; editorStyle: EditorStyle }> {
  const {
    importResult,
    existingProjects,
    projectNameOverride,
    trustChoice,
    createProjectFn = createProject,
  } = params;

  const baseName =
    projectNameOverride?.trim() || importResult.projectName || importResult.repoInfo.repo;
  const finalName = buildNonCollidingImportName(baseName, existingProjects);

  const created = await createProjectFn({
    name: finalName,
    editorStyle: 'vscode',
    projectType: importResult.projectType,
    entry: importResult.entry,
    files: importResult.files,
    trustLevel: 'untrusted',
    importSource: {
      provider: 'github-public',
      importKind: 'public-snapshot',
      repoUrl: importResult.repoInfo.canonicalRepoUrl,
      repoFullName: importResult.repoInfo.fullName,
      ref: importResult.repoInfo.selectedRef,
      commitSha: importResult.repoInfo.commitSha,
      subdirectory: importResult.repoInfo.subdirectory || undefined,
      importedAt: Date.now(),
    },
  });

  if (!created) {
    throw new Error(
      'Could not save imported project to local IndexedDB storage. No partial project was created.',
    );
  }

  runtimeTrustRegistry.setTrust(created.id, 'untrusted', {
    source: importResult.repoInfo.fullName,
    sourceRevision: importResult.repoInfo.commitSha,
    executionConfigHash: importResult.executionConfigHash,
    userConsented: trustChoice === 'trust_and_run',
  });

  return {
    record: created,
    editorStyle: 'vscode',
  };
}

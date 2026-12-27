/**
 * Multi-Project Workspace State & Persistence Manager (Phase 07 / Issue #167).
 *
 * Design rules:
 * - Reuses existing `projectDatabase` (`gb-coder-projects-db`) as the sole
 *   source of truth for project records and file contents. No duplicate DB.
 * - Persists lightweight workspace metadata ONLY in `localStorage` under
 *   `gb-coder-multi-project-workspace-v1`: open project IDs, active project ID,
 *   open tabs per project, active file per project, and split view references.
 *   Never persists file trees, terminal scrollback, or credentials.
 * - Backward-compatible with legacy single-project keys
 *   (`gb-coder-active-project-id` and `gb-coder-vscode-view`). Never overwrites
 *   or destroys legacy records during reads.
 * - Pure TypeScript with zero heavy/runtime imports so it is safe to import
 *   eagerly from `App.tsx` without violating initial-bundle assertions.
 */
import { makeProjectFileKey } from '../../utils/monacoModelUri.ts';
import type { ProjectFile } from '../../types/files.ts';
import { isGuestProjectId } from '../guest/guestIdentity.ts';

export const MULTI_PROJECT_WORKSPACE_KEY = 'gb-coder-multi-project-workspace-v1';
export const MULTI_PROJECT_SETTINGS_KEY = 'gb-coder-multi-project-settings-v1';
export const LEGACY_ACTIVE_PROJECT_KEY = 'gb-coder-active-project-id';
export const LEGACY_VIEW_STATE_KEY = 'gb-coder-vscode-view';

export const MIN_OPEN_PROJECTS_LIMIT = 1;
export const MAX_OPEN_PROJECTS_LIMIT = 10;
export const DEFAULT_MAX_OPEN_PROJECTS = 5;
export const LOW_MEMORY_MAX_OPEN_PROJECTS = 3;
export const MOBILE_DEFAULT_MAX_OPEN_PROJECTS = 1;

export type InactiveRuntimePolicy = 'stop-and-restart' | 'manual';

export interface MultiProjectWorkspaceSettings {
  /** Enables multi-project tab bar and simultaneous open-project state. */
  enabled: boolean;
  /** Offers to restore previously open projects after a browser reload. */
  restorePreviousSession: boolean;
  /** Maximum open project tabs allowed (clamped to 2..10). */
  maxOpenProjects: number;
  /**
   * Honest lifecycle policy for singleton runtimes (e.g. WebContainer) when
   * switching away from a project. Never fakes runtime suspension.
   */
  inactiveRuntimePolicy: InactiveRuntimePolicy;
  /** Shows the compact multi-project tab bar when enabled. */
  showProjectTabBar: boolean;
}

export const DEFAULT_MULTI_PROJECT_SETTINGS: Readonly<MultiProjectWorkspaceSettings> = {
  enabled: true,
  restorePreviousSession: true,
  maxOpenProjects: DEFAULT_MAX_OPEN_PROJECTS,
  inactiveRuntimePolicy: 'stop-and-restart',
  showProjectTabBar: true,
};

export interface ProjectTabViewState {
  openPaths: string[];
  activePath: string | null;
  splitOpenPaths?: string[];
  splitActivePath?: string | null;
}

export interface PersistedMultiProjectWorkspace {
  schemaVersion: 1;
  openProjectIds: string[];
  activeProjectId: string | null;
  tabsByProject: Record<string, ProjectTabViewState>;
  updatedAt: number;
}

export interface WorkspacePersistenceResult {
  ok: boolean;
  quotaExceeded?: boolean;
  error?: string;
}

export function isMobileViewport(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string') {
    if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      return true;
    }
  }
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 768) {
    return true;
  }
  return false;
}

export function isLowMemoryOrMobileDevice(): boolean {
  if (isMobileViewport()) return true;
  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & { deviceMemory?: number };
    if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) {
      return true;
    }
  }
  return false;
}

export function getRecommendedMaxOpenProjects(): number {
  if (isMobileViewport()) return MOBILE_DEFAULT_MAX_OPEN_PROJECTS;
  if (isLowMemoryOrMobileDevice()) return LOW_MEMORY_MAX_OPEN_PROJECTS;
  return DEFAULT_MAX_OPEN_PROJECTS;
}

export function sanitizeMultiProjectSettings(
  input?: Partial<MultiProjectWorkspaceSettings> | null,
): MultiProjectWorkspaceSettings {
  const defaultLimit = getRecommendedMaxOpenProjects();

  const rawMax =
    typeof input?.maxOpenProjects === 'number' && Number.isFinite(input.maxOpenProjects)
      ? Math.round(input.maxOpenProjects)
      : defaultLimit;

  const clampedMax = Math.min(
    MAX_OPEN_PROJECTS_LIMIT,
    Math.max(MIN_OPEN_PROJECTS_LIMIT, rawMax),
  );

  const policy: InactiveRuntimePolicy =
    input?.inactiveRuntimePolicy === 'manual' ? 'manual' : 'stop-and-restart';

  return {
    enabled: typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_MULTI_PROJECT_SETTINGS.enabled,
    restorePreviousSession:
      typeof input?.restorePreviousSession === 'boolean'
        ? input.restorePreviousSession
        : DEFAULT_MULTI_PROJECT_SETTINGS.restorePreviousSession,
    maxOpenProjects: clampedMax,
    inactiveRuntimePolicy: policy,
    showProjectTabBar:
      typeof input?.showProjectTabBar === 'boolean'
        ? input.showProjectTabBar
        : DEFAULT_MULTI_PROJECT_SETTINGS.showProjectTabBar,
  };
}

export function loadMultiProjectSettings(): MultiProjectWorkspaceSettings {
  if (typeof localStorage === 'undefined') {
    return sanitizeMultiProjectSettings(DEFAULT_MULTI_PROJECT_SETTINGS);
  }
  try {
    const raw = localStorage.getItem(MULTI_PROJECT_SETTINGS_KEY);
    if (!raw) return sanitizeMultiProjectSettings(DEFAULT_MULTI_PROJECT_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<MultiProjectWorkspaceSettings>;
    return sanitizeMultiProjectSettings(parsed);
  } catch {
    return sanitizeMultiProjectSettings(DEFAULT_MULTI_PROJECT_SETTINGS);
  }
}

export function saveMultiProjectSettings(
  patch: Partial<MultiProjectWorkspaceSettings>,
): { settings: MultiProjectWorkspaceSettings; persisted: boolean; error?: string } {
  const current = loadMultiProjectSettings();
  const next = sanitizeMultiProjectSettings({ ...current, ...patch });
  if (typeof localStorage === 'undefined') {
    return { settings: next, persisted: false, error: 'localStorage unavailable' };
  }
  try {
    localStorage.setItem(MULTI_PROJECT_SETTINGS_KEY, JSON.stringify(next));
    return { settings: next, persisted: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save workspace settings';
    return { settings: next, persisted: false, error: msg };
  }
}

export function resetMultiProjectSettings(): MultiProjectWorkspaceSettings {
  const defaults = sanitizeMultiProjectSettings(DEFAULT_MULTI_PROJECT_SETTINGS);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(MULTI_PROJECT_SETTINGS_KEY, JSON.stringify(defaults));
    } catch {
      // Non-fatal
    }
  }
  return defaults;
}

function emptyPersistedWorkspace(): PersistedMultiProjectWorkspace {
  return {
    schemaVersion: 1,
    openProjectIds: [],
    activeProjectId: null,
    tabsByProject: {},
    updatedAt: Date.now(),
  };
}

function sanitizeTabViewState(input: unknown): ProjectTabViewState {
  const obj = (input && typeof input === 'object' ? input : {}) as Partial<ProjectTabViewState>;
  const openPaths = Array.isArray(obj.openPaths)
    ? Array.from(new Set(obj.openPaths.filter((p): p is string => typeof p === 'string' && p.length > 0)))
    : [];
  const activePath =
    typeof obj.activePath === 'string' && obj.activePath.length > 0 ? obj.activePath : null;
  const splitOpenPaths = Array.isArray(obj.splitOpenPaths)
    ? Array.from(new Set(obj.splitOpenPaths.filter((p): p is string => typeof p === 'string' && p.length > 0)))
    : undefined;
  const splitActivePath =
    typeof obj.splitActivePath === 'string' && obj.splitActivePath.length > 0
      ? obj.splitActivePath
      : null;

  return {
    openPaths,
    activePath: activePath && openPaths.includes(activePath) ? activePath : (openPaths[0] ?? null),
    ...(splitOpenPaths ? { splitOpenPaths, splitActivePath } : {}),
  };
}

/**
 * Reads persisted multi-project workspace metadata.
 * Falls back non-destructively to legacy single-project localStorage pointers
 * when `gb-coder-multi-project-workspace-v1` does not yet exist.
 */
export function loadMultiProjectWorkspace(): PersistedMultiProjectWorkspace {
  if (typeof localStorage === 'undefined') {
    return emptyPersistedWorkspace();
  }

  try {
    const raw = localStorage.getItem(MULTI_PROJECT_WORKSPACE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedMultiProjectWorkspace>;
      if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.openProjectIds)) {
        const seen = new Set<string>();
        const openProjectIds: string[] = [];
        for (const id of parsed.openProjectIds) {
          if (typeof id === 'string' && id.trim().length > 0 && !seen.has(id)) {
            seen.add(id);
            openProjectIds.push(id);
          }
        }

        const tabsByProject: Record<string, ProjectTabViewState> = {};
        if (parsed.tabsByProject && typeof parsed.tabsByProject === 'object') {
          for (const id of openProjectIds) {
            if (Object.prototype.hasOwnProperty.call(parsed.tabsByProject, id)) {
              tabsByProject[id] = sanitizeTabViewState(parsed.tabsByProject[id]);
            }
          }
        }

        const activeProjectId =
          typeof parsed.activeProjectId === 'string' && openProjectIds.includes(parsed.activeProjectId)
            ? parsed.activeProjectId
            : (openProjectIds[0] ?? null);

        return {
          schemaVersion: 1,
          openProjectIds,
          activeProjectId,
          tabsByProject,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        };
      }
    }
  } catch {
    // Fall through to legacy read without overwriting potentially recoverable data.
  }

  // Non-destructive legacy single-workspace read.
  try {
    const legacyId = localStorage.getItem(LEGACY_ACTIVE_PROJECT_KEY);
    if (!legacyId || legacyId.trim().length === 0) {
      return emptyPersistedWorkspace();
    }
    const tabsByProject: Record<string, ProjectTabViewState> = {};
    const legacyViewRaw = localStorage.getItem(LEGACY_VIEW_STATE_KEY);
    if (legacyViewRaw) {
      try {
        tabsByProject[legacyId] = sanitizeTabViewState(JSON.parse(legacyViewRaw));
      } catch {
        // Ignore malformed legacy view state
      }
    }
    return {
      schemaVersion: 1,
      openProjectIds: [legacyId],
      activeProjectId: legacyId,
      tabsByProject,
      updatedAt: Date.now(),
    };
  } catch {
    return emptyPersistedWorkspace();
  }
}

export function saveMultiProjectWorkspace(
  state: Pick<PersistedMultiProjectWorkspace, 'openProjectIds' | 'activeProjectId' | 'tabsByProject'>,
): WorkspacePersistenceResult {
  if (typeof localStorage === 'undefined') {
    return { ok: false, error: 'localStorage unavailable' };
  }

  // Deduplicate open project IDs, strip guest IDs, and strip tabs for closed projects.
  const uniqueIds = Array.from(
    new Set(
      state.openProjectIds.filter(
        (id) => typeof id === 'string' && id.trim().length > 0 && !isGuestProjectId(id),
      ),
    ),
  );
  const tabsByProject: Record<string, ProjectTabViewState> = {};
  for (const id of uniqueIds) {
    if (state.tabsByProject[id]) {
      tabsByProject[id] = sanitizeTabViewState(state.tabsByProject[id]);
    }
  }

  const payload: PersistedMultiProjectWorkspace = {
    schemaVersion: 1,
    openProjectIds: uniqueIds,
    activeProjectId:
      state.activeProjectId && uniqueIds.includes(state.activeProjectId)
        ? state.activeProjectId
        : (uniqueIds[0] ?? null),
    tabsByProject,
    updatedAt: Date.now(),
  };

  try {
    localStorage.setItem(MULTI_PROJECT_WORKSPACE_KEY, JSON.stringify(payload));
    return { ok: true };
  } catch (err) {
    const isQuota =
      (err as { name?: string })?.name === 'QuotaExceededError' ||
      (err as { code?: number })?.code === 22;
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota
        ? 'Browser storage quota exceeded while saving workspace metadata.'
        : (err instanceof Error ? err.message : 'Failed to save workspace metadata.'),
    };
  }
}

export function readProjectTabViewState(projectId: string | null | undefined): ProjectTabViewState | null {
  if (!projectId) return null;
  const ws = loadMultiProjectWorkspace();
  return ws.tabsByProject[projectId] ?? null;
}

export function writeProjectTabViewState(
  projectId: string | null | undefined,
  tabState: ProjectTabViewState,
): WorkspacePersistenceResult {
  if (!projectId) return { ok: false, error: 'No project ID provided.' };
  if (isGuestProjectId(projectId)) return { ok: true };
  const ws = loadMultiProjectWorkspace();
  const openProjectIds = ws.openProjectIds.includes(projectId)
    ? ws.openProjectIds
    : [...ws.openProjectIds, projectId];
  return saveMultiProjectWorkspace({
    openProjectIds,
    activeProjectId: ws.activeProjectId ?? projectId,
    tabsByProject: {
      ...ws.tabsByProject,
      [projectId]: sanitizeTabViewState(tabState),
    },
  });
}

/**
 * Removes only the persisted tab view state (`tabsByProject[projectId]`) for the
 * given project while preserving `openProjectIds`, `activeProjectId`, and every
 * other project's tab state.
 */
export function clearProjectTabViewState(
  projectId: string | null | undefined,
): WorkspacePersistenceResult {
  if (!projectId) return { ok: false, error: 'No project ID provided.' };
  if (isGuestProjectId(projectId)) return { ok: true };
  const ws = loadMultiProjectWorkspace();
  if (!Object.prototype.hasOwnProperty.call(ws.tabsByProject, projectId)) {
    return { ok: true };
  }
  const nextTabs = { ...ws.tabsByProject };
  delete nextTabs[projectId];
  return saveMultiProjectWorkspace({
    openProjectIds: ws.openProjectIds,
    activeProjectId: ws.activeProjectId,
    tabsByProject: nextTabs,
  });
}

export function reconcileProjectTabViewState(
  tabState: ProjectTabViewState | null | undefined,
  files: ProjectFile[],
): ProjectTabViewState {
  if (!tabState) return { openPaths: [], activePath: null };
  const known = new Set(files.map((f) => f.path));
  const openPaths = tabState.openPaths.filter((p) => known.has(p));
  const activePath =
    tabState.activePath && openPaths.includes(tabState.activePath)
      ? tabState.activePath
      : (openPaths[0] ?? null);
  const splitOpenPaths = tabState.splitOpenPaths?.filter((p) => known.has(p));
  const splitActivePath =
    tabState.splitActivePath && splitOpenPaths?.includes(tabState.splitActivePath)
      ? tabState.splitActivePath
      : (splitOpenPaths?.[0] ?? null);
  return {
    openPaths,
    activePath,
    ...(splitOpenPaths ? { splitOpenPaths, splitActivePath } : {}),
  };
}

/**
 * Removes missing or deleted project IDs during workspace restoration without
 * throwing or corrupting surviving entries.
 */
export function reconcileOpenProjects(
  persisted: PersistedMultiProjectWorkspace,
  existingProjectIds: Iterable<string>,
): { workspace: PersistedMultiProjectWorkspace; missingProjectIds: string[] } {
  const existingSet = new Set(existingProjectIds);
  const missingProjectIds: string[] = [];
  const validIds: string[] = [];
  const tabsByProject: Record<string, ProjectTabViewState> = {};

  for (const id of persisted.openProjectIds) {
    if (existingSet.has(id)) {
      validIds.push(id);
      if (persisted.tabsByProject[id]) {
        tabsByProject[id] = persisted.tabsByProject[id];
      }
    } else {
      missingProjectIds.push(id);
    }
  }

  const activeProjectId =
    persisted.activeProjectId && validIds.includes(persisted.activeProjectId)
      ? persisted.activeProjectId
      : (validIds[0] ?? null);

  return {
    workspace: {
      schemaVersion: 1,
      openProjectIds: validIds,
      activeProjectId,
      tabsByProject,
      updatedAt: Date.now(),
    },
    missingProjectIds,
  };
}

export interface ProjectOpenResult {
  openProjectIds: string[];
  activeProjectId: string;
  alreadyOpen: boolean;
  limitReached: boolean;
  maxOpenProjects: number;
}

/**
 * Pure helper to add or focus a project tab while preventing duplicates and
 * enforcing `maxOpenProjects`.
 */
export function addOrFocusOpenProject(
  currentOpenIds: string[],
  targetProjectId: string,
  maxOpenProjects: number,
): ProjectOpenResult {
  const clampedMax = Math.min(
    MAX_OPEN_PROJECTS_LIMIT,
    Math.max(MIN_OPEN_PROJECTS_LIMIT, maxOpenProjects),
  );
  const uniqueCurrent = Array.from(new Set(currentOpenIds));
  if (uniqueCurrent.includes(targetProjectId)) {
    return {
      openProjectIds: uniqueCurrent,
      activeProjectId: targetProjectId,
      alreadyOpen: true,
      limitReached: false,
      maxOpenProjects: clampedMax,
    };
  }
  if (uniqueCurrent.length >= clampedMax) {
    return {
      openProjectIds: uniqueCurrent,
      activeProjectId: uniqueCurrent[0] ?? targetProjectId,
      alreadyOpen: false,
      limitReached: true,
      maxOpenProjects: clampedMax,
    };
  }
  return {
    openProjectIds: [...uniqueCurrent, targetProjectId],
    activeProjectId: targetProjectId,
    alreadyOpen: false,
    limitReached: false,
    maxOpenProjects: clampedMax,
  };
}

/**
 * Pure helper to close a project tab and pick the next active project safely.
 */
export function removeOpenProject(
  currentOpenIds: string[],
  currentActiveId: string | null,
  closingProjectId: string,
): { openProjectIds: string[]; activeProjectId: string | null } {
  const index = currentOpenIds.indexOf(closingProjectId);
  if (index === -1) {
    return { openProjectIds: currentOpenIds, activeProjectId: currentActiveId };
  }
  const nextOpen = currentOpenIds.filter((id) => id !== closingProjectId);
  if (currentActiveId !== closingProjectId) {
    return { openProjectIds: nextOpen, activeProjectId: currentActiveId };
  }
  if (nextOpen.length === 0) {
    return { openProjectIds: [], activeProjectId: null };
  }
  const fallbackIndex = Math.min(index, nextOpen.length - 1);
  return { openProjectIds: nextOpen, activeProjectId: nextOpen[fallbackIndex] };
}

/**
 * Session-scoped in-memory editor view state (cursor, selection, scroll) and
 * generation guard registry. Not persisted to localStorage (Monaco undo/redo
 * histories and view states are strictly in-memory for the current session).
 */
class WorkspaceSessionRegistry {
  private viewStates = new Map<string, unknown>();
  private cursors = new Map<string, { line: number; column: number }>();
  private generations = new Map<string, number>();

  public saveEditorViewState(
    projectId: string | null | undefined,
    filePath: string,
    viewState: unknown,
  ): void {
    if (!projectId || !filePath || viewState == null) return;
    this.viewStates.set(makeProjectFileKey(projectId, filePath), viewState);
  }

  public getEditorViewState(
    projectId: string | null | undefined,
    filePath: string,
  ): unknown | null {
    if (!projectId || !filePath) return null;
    return this.viewStates.get(makeProjectFileKey(projectId, filePath)) ?? null;
  }

  public saveCursor(
    projectId: string | null | undefined,
    filePath: string,
    cursor: { line: number; column: number },
  ): void {
    if (!projectId || !filePath) return;
    this.cursors.set(makeProjectFileKey(projectId, filePath), cursor);
  }

  public getCursor(
    projectId: string | null | undefined,
    filePath: string,
  ): { line: number; column: number } | null {
    if (!projectId || !filePath) return null;
    return this.cursors.get(makeProjectFileKey(projectId, filePath)) ?? null;
  }

  public getGeneration(projectId: string): number {
    return this.generations.get(projectId) ?? 0;
  }

  public bumpGeneration(projectId: string): number {
    const next = (this.generations.get(projectId) ?? 0) + 1;
    this.generations.set(projectId, next);
    return next;
  }

  public isCurrentGeneration(projectId: string, generation: number): boolean {
    return this.getGeneration(projectId) === generation;
  }

  public clearProject(projectId: string): void {
    const prefix = `${projectId}::`;
    for (const key of Array.from(this.viewStates.keys())) {
      if (key.startsWith(prefix)) this.viewStates.delete(key);
    }
    for (const key of Array.from(this.cursors.keys())) {
      if (key.startsWith(prefix)) this.cursors.delete(key);
    }
    this.bumpGeneration(projectId);
  }
}

export const workspaceSessionRegistry = new WorkspaceSessionRegistry();

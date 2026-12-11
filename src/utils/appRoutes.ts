/**
 * Client-side routes.
 *
 * There is no router library in this app: the top level is a ladder of early
 * returns in `App`, and the one existing URL-driven view (`/preview/:id`) reads
 * `window.location` by hand. These helpers follow that established approach
 * rather than pulling in a router dependency for a single extra path.
 *
 * Deploys already serve `index.html` for unknown paths — `vercel.json` rewrites
 * `/(.*)` — so a new route needs no infrastructure change.
 */

/** The base mount point for the GB Coder application. */
export const APP_BASE_ROUTE = '/app';

/**
 * The standard plain / React / Vue editor / Dashboard.
 *
 * `/app` is the Projects Dashboard (project-first entry). The Static Editor
 * lives at {@link STATIC_EDITOR_ROUTE}; see below.
 */
export const EDITOR_ROUTE = '/app';

/**
 * Projects Dashboard — the first-class entry screen.
 *
 * `/app` and `/app/projects` (optional trailing slash) both address it.
 * Landing-page CTAs point here; it never auto-opens a project.
 */
export const PROJECTS_ROUTE = '/app/projects';

/**
 * Static Editor — plain HTML/CSS/JS (and simple multi-file) projects.
 *
 * An explicit selected project is required: arriving here with no valid
 * project falls back to the dashboard rather than inventing content.
 */
export const STATIC_EDITOR_ROUTE = '/app/editor';

/**
 * Canonical project URL segments (Stage R1).
 *
 * Every meaningful app screen has a stable address carrying the project's own
 * stable ID — never a filesystem path or file content. No router library: the
 * App ladder + History API pattern continues, these builders keep every
 * navigation site spelling URLs identically.
 */
export const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** True when `id` is safe to embed in a route path. */
export const isValidProjectId = (id: string): boolean => PROJECT_ID_PATTERN.test(id);

/** Canonical editor URL for an explicitly opened project. */
export const projectEditorUrl = (projectId: string): string =>
  `${PROJECTS_ROUTE}/${encodeURIComponent(projectId)}/editor`;

/** Canonical IDE URL for an explicitly opened project. */
export const projectIdeUrl = (projectId: string): string =>
  `${PROJECTS_ROUTE}/${encodeURIComponent(projectId)}/ide`;

/** Canonical project URL (no editor suffix): resolves to the right editor. */
export const projectUrl = (projectId: string): string =>
  `${PROJECTS_ROUTE}/${encodeURIComponent(projectId)}`;

/** Project creation screen. Opening it never creates anything by itself. */
export const NEW_PROJECT_ROUTE = '/app/projects/new';

/** Authentication OAuth PKCE callback endpoint. */
export const AUTH_CALLBACK_ROUTE = '/app/auth/callback';

/** Account and profile settings screen. */
export const ACCOUNT_ROUTE = '/app/account';

/** Dashboard shell section routes (Phase 06 & Phase 07). */
export const COLLECTIONS_ROUTE = '/app/collections';
export const PUBLIC_COLLECTION_PREFIX = '/app/collections/public';
export const TEMPLATES_ROUTE = '/app/templates';
export const SETTINGS_ROUTE = '/app/settings';
export const DOCS_ROUTE = '/app/docs';

export const COLLECTION_SLUG_ROUTE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

export const isValidCollectionId = (id: string): boolean => PROJECT_ID_PATTERN.test(id);
export const isValidCollectionSlug = (slug: string): boolean =>
  COLLECTION_SLUG_ROUTE_PATTERN.test(slug);

export const collectionDetailUrl = (collectionId: string): string =>
  `${COLLECTIONS_ROUTE}/${encodeURIComponent(collectionId)}`;

export const publicCollectionUrl = (slug: string): string =>
  `${PUBLIC_COLLECTION_PREFIX}/${encodeURIComponent(slug)}`;

export type DashboardSection = 'home' | 'projects' | 'collections' | 'templates' | 'settings' | 'docs';

export type ParsedAppRoute =
  | { kind: 'auth-callback' }
  | { kind: 'account' }
  | { kind: 'dashboard' }
  | { kind: 'collections' }
  | { kind: 'collection-detail'; collectionId: string }
  | { kind: 'public-collection'; slug: string }
  | { kind: 'collection-invalid'; rawId: string }
  | { kind: 'templates' }
  | { kind: 'settings' }
  | { kind: 'docs' }
  | { kind: 'new' }
  | { kind: 'project'; projectId: string }
  | { kind: 'editor'; projectId: string }
  | { kind: 'ide'; projectId: string }
  | { kind: 'legacy-editor' }
  | { kind: 'legacy-ide' }
  | { kind: 'invalid'; rawId: string }
  | { kind: 'unknown-app' };

/**
 * Resolves an /app/* pathname to its logical screen.
 *
 * Trailing slashes tolerated everywhere. Anything project-shaped under
 * /app/projects/ that is not `new` and not a valid id/editor pair is
 * 'invalid' (safe recovery screen — never another project, never an editor).
 * Anything else unrecognized under /app is 'unknown-app' (dashboard).
 * '/app/dashboard' never existed; it resolves as unknown-app → dashboard.
 */
export const parseAppRoute = (pathname?: string): ParsedAppRoute => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return { kind: 'unknown-app' };
  const clean = path.endsWith('/') && path.length > 1 ? path.slice(0, -1) : path;

  if (
    clean === APP_BASE_ROUTE ||
    clean === PROJECTS_ROUTE
  ) {
    return { kind: 'dashboard' };
  }
  if (clean === NEW_PROJECT_ROUTE) return { kind: 'new' };
  if (clean === COLLECTIONS_ROUTE) return { kind: 'collections' };
  const collectionsPrefix = `${COLLECTIONS_ROUTE}/`;
  if (clean.startsWith(collectionsPrefix)) {
    const rest = clean.slice(collectionsPrefix.length);
    const segments = rest.split('/');
    if (segments[0] === 'public') {
      if (segments.length !== 2 || !segments[1]) {
        return { kind: 'collection-invalid', rawId: rest };
      }
      let slug: string;
      try {
        slug = decodeURIComponent(segments[1]);
      } catch {
        return { kind: 'collection-invalid', rawId: segments[1] };
      }
      if (!isValidCollectionSlug(slug)) {
        return { kind: 'collection-invalid', rawId: segments[1] };
      }
      return { kind: 'public-collection', slug };
    }
    if (segments.length !== 1 || !segments[0]) {
      return { kind: 'collection-invalid', rawId: rest };
    }
    let collectionId: string;
    try {
      collectionId = decodeURIComponent(segments[0]);
    } catch {
      return { kind: 'collection-invalid', rawId: segments[0] };
    }
    if (!isValidCollectionId(collectionId)) {
      return { kind: 'collection-invalid', rawId: segments[0] };
    }
    return { kind: 'collection-detail', collectionId };
  }
  if (clean === TEMPLATES_ROUTE) return { kind: 'templates' };
  if (clean === SETTINGS_ROUTE) return { kind: 'settings' };
  if (clean === DOCS_ROUTE) return { kind: 'docs' };
  if (clean === AUTH_CALLBACK_ROUTE) return { kind: 'auth-callback' };
  if (clean === ACCOUNT_ROUTE) return { kind: 'account' };
  if (clean === STATIC_EDITOR_ROUTE) return { kind: 'legacy-editor' };
  if (clean === VSCODE_ROUTE || clean === LEGACY_VSCODE_ROUTE) return { kind: 'legacy-ide' };

  const projectsPrefix = `${PROJECTS_ROUTE}/`;
  if (clean === PROJECTS_ROUTE || clean.startsWith(projectsPrefix)) {
    const rest = clean.slice(projectsPrefix.length);
    if (rest.length === 0) return { kind: 'dashboard' };
    const [rawId, sub, extra] = rest.split('/');
    let projectId: string;
    try {
      projectId = decodeURIComponent(rawId);
    } catch {
      return { kind: 'invalid', rawId };
    }
    if (!isValidProjectId(projectId)) return { kind: 'invalid', rawId };
    if (sub === undefined) return { kind: 'project', projectId };
    if (sub === 'editor' && extra === undefined) return { kind: 'editor', projectId };
    if (sub === 'ide' && extra === undefined) return { kind: 'ide', projectId };
    return { kind: 'invalid', rawId: rest };
  }

  return { kind: 'unknown-app' };
};

/**
 * VS Code mode.
 *
 * It needs an address of its own because it is a separate workspace, not a panel
 * of the editor. While it shared the editor's URL, refreshing the page dropped
 * the user back into the standard editor with the imported project gone.
 * Primary route is /app/ide; legacy /ide remains fully supported for backward compatibility.
 */
export const VSCODE_ROUTE = '/app/ide';
export const LEGACY_VSCODE_ROUTE = '/ide';

/**
 * Detached Live Preview popout tab.
 */
export const PREVIEW_POPOUT_ROUTE = '/preview-popout';

/**
 * True when `pathname` addresses the Projects Dashboard.
 *
 * Both `/app` (canonical, legacy) and `/app/projects` land here, with an
 * optional trailing slash. The dashboard never auto-opens a project: the
 * stored active-project pointer is only honoured on editor routes.
 */
export const isDashboardPath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return (
    path === APP_BASE_ROUTE ||
    path === `${APP_BASE_ROUTE}/` ||
    path === PROJECTS_ROUTE ||
    path === `${PROJECTS_ROUTE}/`
  );
};

/**
 * Resolves the active Dashboard Shell section from a pathname.
 */
export const getDashboardSection = (pathname?: string): DashboardSection => {
  const path = pathname ?? currentPathname();
  if (!path) return 'home';
  const clean = path.endsWith('/') && path.length > 1 ? path.slice(0, -1) : path;
  if (clean === PROJECTS_ROUTE || clean === NEW_PROJECT_ROUTE) return 'projects';
  if (clean === COLLECTIONS_ROUTE || clean.startsWith(`${COLLECTIONS_ROUTE}/`)) return 'collections';
  if (clean === TEMPLATES_ROUTE) return 'templates';
  if (clean === SETTINGS_ROUTE) return 'settings';
  if (clean === DOCS_ROUTE) return 'docs';
  return 'home';
};

/**
 * Returns the canonical URL for a Dashboard Shell section.
 */
export const routeForDashboardSection = (section: DashboardSection): string => {
  switch (section) {
    case 'projects':
      return PROJECTS_ROUTE;
    case 'collections':
      return COLLECTIONS_ROUTE;
    case 'templates':
      return TEMPLATES_ROUTE;
    case 'settings':
      return SETTINGS_ROUTE;
    case 'docs':
      return DOCS_ROUTE;
    case 'home':
    default:
      return APP_BASE_ROUTE;
  }
};

/**
 * True when `pathname` addresses the Static Editor.
 *
 * The trailing-slash form counts too: a hand-typed or copied URL may carry one.
 * Supports /app/editor, /app/editor/.
 */
export const isStaticEditorPath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return path === STATIC_EDITOR_ROUTE || path === `${STATIC_EDITOR_ROUTE}/`;
};

/**
 * True when `pathname` addresses either editor (static or VS Code mode).
 *
 * This is the condition under which the stored active-project pointer may be
 * honoured on a cold start. Dashboard arrivals always land on the dashboard.
 */
export const isEditorRoutePath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return isStaticEditorPath(path) || isVSCodeModePath(path);
};
/**
 * Current browser path, or `undefined` outside a browser (SSR / tests).
 *
 * The route helpers stay pure when given an explicit pathname, so they are
 * unit-testable in Node; the `window` read happens only for the live-URL
 * default.
 */
const currentPathname = (): string | undefined => {
  if (typeof window === 'undefined') return undefined;
  return window.location.pathname;
};

/**
 * True when `pathname` addresses VS Code mode.
 *
 * The trailing-slash form counts too: a hand-typed or copied URL may carry one.
 * Supports /app/ide, /app/ide/, /ide, /ide/.
 */
export const isVSCodeModePath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return (
    path === VSCODE_ROUTE ||
    path === `${VSCODE_ROUTE}/` ||
    path === LEGACY_VSCODE_ROUTE ||
    path === `${LEGACY_VSCODE_ROUTE}/`
  );
};

/**
 * True when `pathname` addresses the detached live preview window.
 */
export const isPreviewPopoutPath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return (
    path === PREVIEW_POPOUT_ROUTE ||
    path === `${PREVIEW_POPOUT_ROUTE}/` ||
    path.startsWith('/preview-popout') ||
    path.startsWith('/app/preview-popout')
  );
};

/**
 * Adds a history entry for `path`.
 *
 * The query string is intentionally dropped rather than carried across. It holds
 * one-shot instructions — `?fork=<id>` loads a shared preview on mount — so
 * preserving it would re-run that import on every refresh of the new route.
 *
 * A no-op when already at `path`, so entering a mode twice cannot stack
 * duplicate entries that Back would then have to be pressed through twice.
 */
export const navigateTo = (path: string): void => {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === path) return;
  window.history.pushState({}, '', path);
};

/**
 * Replaces the current history entry with `path`.
 *
 * For corrections the router itself makes — a dead project id in the URL, a
 * popstate the app resolved internally — where pushing would stack a duplicate
 * entry the user then has to press Back through twice. A no-op when already
 * at `path`.
 */
export const navigateReplace = (path: string): void => {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === path) return;
  window.history.replaceState({}, '', path);
};

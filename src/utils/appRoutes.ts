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
export const DIRECT_GITHUB_PREFIX = '/github';
const GITHUB_OWNER_REPO_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;

export interface ParsedDirectGitHubRoute {
  owner: string;
  repo: string;
  repoFullName: string;
  sourceUrl: string;
  ref?: string;
  subdirectory?: string;
  rawPath: string;
}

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
  | { kind: 'github-import'; target: ParsedDirectGitHubRoute }
  | { kind: 'github-invalid'; rawPath: string; reason: string }
  | { kind: 'invalid'; rawId: string }
  | { kind: 'unknown-app' };

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

const sanitizeDirectSubdirectory = (raw: string): string | null => {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!normalized) return '';
  if (normalized.length > 300 || hasControlChars(normalized)) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..')) return null;
  return parts.join('/');
};

const sanitizeDirectRef = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || hasControlChars(trimmed) || trimmed.includes('\\')) return null;
  if (trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('..') || /\s/.test(trimmed)) {
    return null;
  }
  return trimmed;
};

/**
 * Parses direct GitHub import URLs:
 * - `/github/owner/repo`
 * - `/github/owner/repo.git`
 * - `/github/owner/repo/tree/<branch-or-ref-and-optional-subdir>`
 * - `/github/owner/repo?ref=<branch|tag|commitSHA>&path=<subdir>`
 *
 * Security: URL query parameters never carry or grant execution consent.
 */
export const parseDirectGitHubRoute = (
  pathname?: string,
  search?: string,
): ParsedAppRoute | null => {
  const rawPathname = pathname ?? currentPathname();
  if (rawPathname === undefined) return null;
  const clean =
    rawPathname.endsWith('/') && rawPathname.length > 1 ? rawPathname.slice(0, -1) : rawPathname;

  if (clean !== DIRECT_GITHUB_PREFIX && !clean.startsWith(`${DIRECT_GITHUB_PREFIX}/`)) {
    return null;
  }

  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
      ? window.location.search
      : '';
  const fullRaw = `${clean}${rawSearch}`;
  const rest = clean.slice(DIRECT_GITHUB_PREFIX.length).replace(/^\/+/, '');
  if (!rest) {
    return {
      kind: 'github-invalid',
      rawPath: fullRaw,
      reason: 'Missing GitHub owner and repository in URL. Expected /github/owner/repo.',
    };
  }

  const rawSegments = rest.split('/');
  if (rawSegments.length < 2) {
    return {
      kind: 'github-invalid',
      rawPath: fullRaw,
      reason: 'Incomplete GitHub path. Expected /github/owner/repo.',
    };
  }

  let owner: string;
  let repoRaw: string;
  try {
    owner = decodeURIComponent(rawSegments[0]).trim();
    repoRaw = decodeURIComponent(rawSegments[1]).trim();
  } catch {
    return {
      kind: 'github-invalid',
      rawPath: fullRaw,
      reason: 'Malformed URL encoding in GitHub owner or repository name.',
    };
  }

  const repo = repoRaw.replace(/\.git$/i, '');
  if (
    !GITHUB_OWNER_REPO_SEGMENT_RE.test(owner) ||
    !GITHUB_OWNER_REPO_SEGMENT_RE.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    return {
      kind: 'github-invalid',
      rawPath: fullRaw,
      reason: 'Invalid GitHub owner or repository name.',
    };
  }

  let treeRefFromPath: string | undefined;
  let subdirFromPath: string | undefined;
  let hasEncodedSlashRef = false;
  let rawTreeSegmentsDecoded: string[] = [];

  if (rawSegments.length > 2) {
    if (rawSegments[2] !== 'tree' || rawSegments.length < 4) {
      return {
        kind: 'github-invalid',
        rawPath: fullRaw,
        reason: 'Unsupported GitHub path shape. Use /github/owner/repo or /github/owner/repo/tree/<ref>.',
      };
    }

    const tailSegments = rawSegments.slice(3);
    if (tailSegments.some((seg) => !seg)) {
      return {
        kind: 'github-invalid',
        rawPath: fullRaw,
        reason: 'GitHub ref path contains empty segments.',
      };
    }

    try {
      rawTreeSegmentsDecoded = tailSegments.map((seg) => decodeURIComponent(seg));
    } catch {
      return {
        kind: 'github-invalid',
        rawPath: fullRaw,
        reason: 'Malformed URL encoding in branch or subdirectory path.',
      };
    }

    if (
      rawTreeSegmentsDecoded.some(
        (seg) =>
          seg === '.' ||
          seg === '..' ||
          hasControlChars(seg) ||
          seg.includes('\\') ||
          seg.trim() === '',
      )
    ) {
      return {
        kind: 'github-invalid',
        rawPath: fullRaw,
        reason: 'Unsafe or invalid path segment in GitHub URL.',
      };
    }

    // If the first segment after `/tree/` had an encoded slash (e.g. `feat%2Fauth`),
    // it unambiguously names the branch/tag ref, with any trailing segments as subdirectory.
    if (/%2f/i.test(tailSegments[0])) {
      const checkedRef = sanitizeDirectRef(rawTreeSegmentsDecoded[0]);
      if (!checkedRef) {
        return {
          kind: 'github-invalid',
          rawPath: fullRaw,
          reason: 'Invalid branch or ref name in GitHub URL.',
        };
      }
      hasEncodedSlashRef = true;
      treeRefFromPath = checkedRef;
      if (rawTreeSegmentsDecoded.length > 1) {
        const checkedSub = sanitizeDirectSubdirectory(rawTreeSegmentsDecoded.slice(1).join('/'));
        if (checkedSub === null) {
          return {
            kind: 'github-invalid',
            rawPath: fullRaw,
            reason: 'Unsafe or invalid subdirectory path in GitHub URL.',
          };
        }
        if (checkedSub) subdirFromPath = checkedSub;
      }
    }
  }

  let queryRef: string | undefined;
  let queryPath: string | undefined;
  if (rawSearch) {
    try {
      const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
      const rawRefParam = params.get('ref');
      if (rawRefParam !== null && rawRefParam.trim() !== '') {
        const checkedRef = sanitizeDirectRef(rawRefParam);
        if (!checkedRef) {
          return {
            kind: 'github-invalid',
            rawPath: fullRaw,
            reason: 'Invalid ref query parameter in GitHub URL.',
          };
        }
        queryRef = checkedRef;
      }
      const rawPathParam = params.get('path');
      if (rawPathParam !== null && rawPathParam.trim() !== '') {
        const checkedSub = sanitizeDirectSubdirectory(rawPathParam);
        if (checkedSub === null) {
          return {
            kind: 'github-invalid',
            rawPath: fullRaw,
            reason: 'Unsafe or invalid path query parameter in GitHub URL.',
          };
        }
        if (checkedSub) queryPath = checkedSub;
      }
    } catch {
      return {
        kind: 'github-invalid',
        rawPath: fullRaw,
        reason: 'Malformed query string in GitHub URL.',
      };
    }
  }

  const repoFullName = `${owner}/${repo}`;
  const effectiveRef = queryRef ?? treeRefFromPath;
  const effectiveSubdirectory = queryPath ?? subdirFromPath;

  // When `/tree/...` had multi-segment unencoded path and no overriding query `?ref=`/`?path=`,
  // pass the full GitHub tree URL so Phase 09 longest-matching-ref resolution splits branch/subdir.
  const sourceUrl =
    rawTreeSegmentsDecoded.length > 0 && !hasEncodedSlashRef && !queryRef && !queryPath
      ? `https://github.com/${owner}/${repo}/tree/${rawTreeSegmentsDecoded.map((s) => encodeURIComponent(s)).join('/')}`
      : `https://github.com/${owner}/${repo}`;

  return {
    kind: 'github-import',
    target: {
      owner,
      repo,
      repoFullName,
      sourceUrl,
      ref: effectiveRef,
      subdirectory: effectiveSubdirectory,
      rawPath: fullRaw,
    },
  };
};

/**
 * Resolves an /app/* pathname to its logical screen.
 *
 * Trailing slashes tolerated everywhere. Anything project-shaped under
 * /app/projects/ that is not `new` and not a valid id/editor pair is
 * 'invalid' (safe recovery screen — never another project, never an editor).
 * Anything else unrecognized under /app is 'unknown-app' (dashboard).
 * '/app/dashboard' never existed; it resolves as unknown-app → dashboard.
 */
export const parseAppRoute = (pathname?: string, search?: string): ParsedAppRoute => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return { kind: 'unknown-app' };
  const directGitHub = parseDirectGitHubRoute(path, search);
  if (directGitHub) return directGitHub;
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
  const current = path.includes('?')
    ? `${window.location.pathname}${window.location.search}`
    : window.location.pathname;
  if (current === path && (path.includes('?') || !window.location.search)) return;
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
  const current = path.includes('?')
    ? `${window.location.pathname}${window.location.search}`
    : window.location.pathname;
  if (current === path && (path.includes('?') || !window.location.search)) return;
  window.history.replaceState({}, '', path);
};

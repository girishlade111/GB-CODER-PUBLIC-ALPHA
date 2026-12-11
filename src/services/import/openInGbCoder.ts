/**
 * Open in GB Coder link and README badge helpers (Phase 10).
 *
 * Generates direct shareable URLs, Markdown badges, and HTML badges pointing to
 * the configurable GB Coder public origin (default: https://code.ladestack.in).
 * Distinguishes floating latest-branch/tag links from pinned commit-SHA links.
 */

export const DEFAULT_PUBLIC_ORIGIN = 'https://code.ladestack.in';
export const OPEN_IN_GBCODER_BADGE_PATH = '/badges/open-in-gbcoder.svg';

export type OpenInGbCoderLinkMode = 'latest' | 'pinned';

export interface OpenInGbCoderLinkOptions {
  repoFullName?: string;
  repoUrl?: string;
  ref?: string;
  commitSha?: string;
  subdirectory?: string;
  isPrivate?: boolean;
  mode?: OpenInGbCoderLinkMode;
  origin?: string;
  badgeLabel?: string;
}

export interface OpenInGbCoderSnippets {
  url: string;
  badgeUrl: string;
  mode: OpenInGbCoderLinkMode;
  effectiveRef?: string;
  subdirectory?: string;
  markdownBadge: string;
  htmlBadge: string;
}

/**
 * Resolves the configured public origin for generated Open in GB Coder links and badges.
 * Falls back safely to https://code.ladestack.in when env overrides are absent or invalid.
 */
export function resolvePublicOrigin(overrideOrigin?: string): string {
  const envOrigin =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
          ?.VITE_PUBLIC_ORIGIN
      : undefined;
  const candidate = (overrideOrigin || envOrigin || DEFAULT_PUBLIC_ORIGIN).trim();
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin.replace(/\/+$/, '');
    }
  } catch {
    // Fall back cleanly to canonical production origin
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

function normalizeOwnerRepo(repoFullName?: string, repoUrl?: string): { owner: string; repo: string } {
  if (repoFullName) {
    const parts = repoFullName.trim().split('/').filter(Boolean);
    if (parts.length === 2) {
      return {
        owner: parts[0],
        repo: parts[1].replace(/\.git$/i, ''),
      };
    }
  }
  if (repoUrl) {
    const parsed = new URL(repoUrl.trim());
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return {
        owner: parts[0],
        repo: parts[1].replace(/\.git$/i, ''),
      };
    }
  }
  throw new Error('A valid GitHub owner/repo or repository URL is required to build a GB Coder link.');
}

function normalizeSubdirectory(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!cleaned) return undefined;
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..')) {
    throw new Error('Invalid subdirectory path for Open in GB Coder link.');
  }
  return parts.join('/');
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeMarkdownText(value: string): string {
  return value.replace(/[[\]()]/g, '\\$&');
}

/**
 * Builds the direct `/github/owner/repo` link for a repository, preserving ref/commit and subdirectory.
 */
export function buildOpenInGbCoderUrl(options: OpenInGbCoderLinkOptions): string {
  if (options.isPrivate) {
    throw new Error(
      'Open in GB Coder public links and README badges are not available for private repositories.',
    );
  }
  const origin = resolvePublicOrigin(options.origin);
  const { owner, repo } = normalizeOwnerRepo(options.repoFullName, options.repoUrl);
  const mode: OpenInGbCoderLinkMode =
    options.mode === 'pinned' && options.commitSha?.trim() ? 'pinned' : 'latest';
  const effectiveRef =
    mode === 'pinned' ? options.commitSha?.trim() : options.ref?.trim() || undefined;
  const subdirectory = normalizeSubdirectory(options.subdirectory);

  const params = new URLSearchParams();
  if (effectiveRef) {
    params.set('ref', effectiveRef);
  }
  if (subdirectory) {
    params.set('path', subdirectory);
  }
  const query = params.toString();
  const basePath = `${origin}/github/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  return query ? `${basePath}?${query}` : basePath;
}

export function buildOpenInGbCoderBadgeUrl(origin?: string): string {
  return `${resolvePublicOrigin(origin)}${OPEN_IN_GBCODER_BADGE_PATH}`;
}

export function buildOpenInGbCoderSnippets(options: OpenInGbCoderLinkOptions): OpenInGbCoderSnippets {
  const mode: OpenInGbCoderLinkMode =
    options.mode === 'pinned' && options.commitSha?.trim() ? 'pinned' : 'latest';
  const effectiveRef =
    mode === 'pinned' ? options.commitSha?.trim() : options.ref?.trim() || undefined;
  const subdirectory = normalizeSubdirectory(options.subdirectory);
  const url = buildOpenInGbCoderUrl({ ...options, mode });
  const badgeUrl = buildOpenInGbCoderBadgeUrl(options.origin);
  const label = (options.badgeLabel || 'Open in GB Coder').trim() || 'Open in GB Coder';

  const markdownBadge = `[![${escapeMarkdownText(label)}](${badgeUrl})](${url})`;
  const htmlBadge = `<a href="${escapeHtmlAttr(url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtmlAttr(badgeUrl)}" alt="${escapeHtmlAttr(label)}" /></a>`;

  return {
    url,
    badgeUrl,
    mode,
    effectiveRef,
    subdirectory,
    markdownBadge,
    htmlBadge,
  };
}

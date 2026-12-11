/**
 * Authenticated GitHub Repository Browser Service (Phase 11).
 *
 * Provides a unified, account-isolated repository browsing API over both:
 * - GitHub App proxy (`github-app-git-proxy`) with server-held encrypted tokens
 * - Personal Access Tokens (`api.github.com`)
 *
 * Security & Privacy:
 * - Enforces strict account-scoped in-memory cache keys to prevent cross-account
 *   cache leakage across disconnects, account switches, or sign-outs.
 * - Never exposes tokens in URLs, errors, logs, or cache keys.
 * - Parses and surfaces SAML SSO (`X-GitHub-SSO`), organization OAuth restrictions,
 *   revoked tokens, expired installations, and rate limits cleanly.
 */

import { getSupabaseClient } from '../auth/supabaseClient';
import {
  parseGitHubSsoHeader,
  type GitHubSsoInfo,
} from '../git/gitGitHubAppService';

const GITHUB_API_BASE = 'https://api.github.com';
const DEFAULT_PER_PAGE = 30;
const CACHE_TTL_MS = 60_000;

export type GitHubBrowserAuth =
  | {
      mode: 'github-app';
      supabaseUserId: string;
      supabaseAccessToken?: string;
      githubUsername?: string;
      proxyBaseUrl?: string;
    }
  | {
      mode: 'pat';
      token: string;
      supabaseUserId?: string;
      githubUsername?: string;
    };

export type GitHubBrowserErrorCode =
  | 'UNAUTHENTICATED'
  | 'REVOKED_OR_EXPIRED'
  | 'SSO_REQUIRED'
  | 'ORG_RESTRICTED'
  | 'INSTALLATION_EXPIRED'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'NOT_FOUND'
  | 'CANCELLED'
  | 'NETWORK_ERROR'
  | 'UPSTREAM_ERROR';

export class GitHubBrowserError extends Error {
  public readonly code: GitHubBrowserErrorCode;
  public readonly status?: number;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number;
  public readonly ssoUrl?: string;
  public readonly needsReconnect?: boolean;

  constructor(
    message: string,
    options: {
      code: GitHubBrowserErrorCode;
      status?: number;
      retryable?: boolean;
      retryAfterSeconds?: number;
      ssoUrl?: string;
      needsReconnect?: boolean;
    },
  ) {
    super(message);
    this.name = 'GitHubBrowserError';
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.ssoUrl = options.ssoUrl;
    this.needsReconnect = options.needsReconnect;
  }
}

export interface GitHubBrowserViewer {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
}

export interface GitHubBrowserOrg {
  id: number;
  login: string;
  avatarUrl?: string;
  description?: string | null;
}

export interface GitHubBrowserRepoItem {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  ownerType: 'User' | 'Organization';
  ownerAvatarUrl?: string;
  private: boolean;
  language: string | null;
  description: string | null;
  defaultBranch: string;
  updatedAt: string;
  pushedAt: string | null;
  htmlUrl: string;
  sizeKB: number;
  archived: boolean;
  canPush: boolean;
  permissions: {
    admin: boolean;
    push: boolean;
    pull: boolean;
  };
}

export type RepoVisibilityFilter = 'all' | 'public' | 'private';
export type RepoSortField = 'updated' | 'pushed' | 'full_name' | 'created';
export type RepoSortDirection = 'asc' | 'desc';

export interface ListBrowserReposParams {
  page?: number;
  perPage?: number;
  visibility?: RepoVisibilityFilter;
  /** `'all'`, `'personal'`, or an organization login. */
  organization?: string;
  sort?: RepoSortField;
  direction?: RepoSortDirection;
  bypassCache?: boolean;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

export interface GitHubRateLimitMeta {
  limit?: number;
  remaining?: number;
  resetAt?: number;
}

export interface ListBrowserReposResult {
  repos: GitHubBrowserRepoItem[];
  page: number;
  perPage: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  lastPage?: number;
  ssoWarning?: GitHubSsoInfo | null;
  rateLimit?: GitHubRateLimitMeta;
  fromCache: boolean;
}

export interface ListRepoRefsResult {
  branches: string[];
  tags: string[];
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const accountScopedCaches = new Map<string, Map<string, CacheEntry<unknown>>>();

function fnv1aHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Derives a non-reversible, account-isolated cache namespace so cached private
 * repositories from one account or auth session can never leak to another.
 */
export function buildAccountCacheKey(auth: GitHubBrowserAuth): string {
  const userScope = auth.supabaseUserId?.trim() || 'guest';
  if (auth.mode === 'github-app') {
    const login = (auth.githubUsername || 'app-user').trim().toLowerCase();
    return `${userScope}::github-app::${login}`;
  }
  const login = (auth.githubUsername || 'pat-user').trim().toLowerCase();
  const tokenFingerprint = fnv1aHash(auth.token.trim());
  return `${userScope}::pat::${login}::${tokenFingerprint}`;
}

export function clearAccountBrowserCache(accountKey?: string): void {
  if (accountKey) {
    accountScopedCaches.delete(accountKey);
  } else {
    accountScopedCaches.clear();
  }
}

function getScopedCache(accountKey: string): Map<string, CacheEntry<unknown>> {
  let bucket = accountScopedCaches.get(accountKey);
  if (!bucket) {
    bucket = new Map();
    accountScopedCaches.set(accountKey, bucket);
  }
  return bucket;
}

function readCache<T>(accountKey: string, entryKey: string): T | null {
  const bucket = accountScopedCaches.get(accountKey);
  if (!bucket) return null;
  const hit = bucket.get(entryKey);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    bucket.delete(entryKey);
    return null;
  }
  return hit.value as T;
}

function writeCache<T>(accountKey: string, entryKey: string, value: T): void {
  const bucket = getScopedCache(accountKey);
  if (bucket.size > 100) {
    bucket.clear();
  }
  bucket.set(entryKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    value,
  });
}

function getDefaultProxyBaseUrl(): string {
  const supabaseUrl = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SUPABASE_URL : '';
  return `${supabaseUrl}/functions/v1/github-app-git-proxy`;
}

async function resolveSupabaseToken(auth: Extract<GitHubBrowserAuth, { mode: 'github-app' }>): Promise<string> {
  const client = getSupabaseClient();
  if (client) {
    const { data: { session } } = await client.auth.getSession();
    if (session?.access_token) {
      return session.access_token;
    }
    if (!auth.supabaseAccessToken) {
      throw new GitHubBrowserError('Your GB Coder session has expired. Please sign in again.', {
        code: 'REVOKED_OR_EXPIRED',
        needsReconnect: true,
      });
    }
  }
  if (auth.supabaseAccessToken) {
    return auth.supabaseAccessToken;
  }
  throw new GitHubBrowserError('Supabase authentication is not configured.', {
    code: 'UNAUTHENTICATED',
  });
}

function parseLinkPagination(linkHeader: string | null | undefined): {
  hasNextPage: boolean;
  hasPrevPage: boolean;
  lastPage?: number;
} {
  if (!linkHeader) {
    return { hasNextPage: false, hasPrevPage: false };
  }
  let hasNextPage = false;
  let hasPrevPage = false;
  let lastPage: number | undefined;

  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="([^"]+)"/.exec(part.trim());
    if (!match) continue;
    const [, urlStr, rel] = match;
    if (rel === 'next') hasNextPage = true;
    if (rel === 'prev') hasPrevPage = true;
    if (rel === 'last') {
      try {
        const parsed = new URL(urlStr);
        const pageNum = Number(parsed.searchParams.get('page'));
        if (Number.isFinite(pageNum) && pageNum > 0) {
          lastPage = pageNum;
        }
      } catch {
        // Ignore malformed Link URL
      }
    }
  }

  return { hasNextPage, hasPrevPage, lastPage };
}

function parseRateLimitHeaders(headers: Headers): GitHubRateLimitMeta | undefined {
  const limitRaw = headers?.get?.('x-ratelimit-limit');
  const remRaw = headers?.get?.('x-ratelimit-remaining');
  const resetRaw = headers?.get?.('x-ratelimit-reset');
  if (limitRaw == null && remRaw == null && resetRaw == null) return undefined;
  return {
    limit: limitRaw != null ? Number(limitRaw) : undefined,
    remaining: remRaw != null ? Number(remRaw) : undefined,
    resetAt: resetRaw != null ? Number(resetRaw) : undefined,
  };
}

function computeRetryAfterSeconds(headers: Headers): number | undefined {
  const retryAfter = headers?.get?.('retry-after');
  if (retryAfter) {
    const num = Number(retryAfter);
    if (Number.isFinite(num) && num >= 0) return Math.ceil(num);
  }
  const resetRaw = headers?.get?.('x-ratelimit-reset');
  if (resetRaw) {
    const epoch = Number(resetRaw);
    if (Number.isFinite(epoch)) {
      return Math.max(1, epoch - Math.floor(Date.now() / 1000));
    }
  }
  return undefined;
}

export async function performAuthenticatedGitHubFetch(
  auth: GitHubBrowserAuth,
  apiPath: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    fetchFn?: typeof fetch;
    signal?: AbortSignal;
    accept?: string;
    context?: string;
  } = {},
): Promise<Response> {
  const fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  const method = options.method ?? 'GET';
  const accept = options.accept ?? 'application/vnd.github+json';
  const context = options.context ?? 'query GitHub';

  if (options.signal?.aborted) {
    throw new GitHubBrowserError('GitHub request was cancelled.', { code: 'CANCELLED' });
  }

  let targetUrl: string;
  const headers: Record<string, string> = {
    Accept: accept,
  };

  if (auth.mode === 'github-app') {
    const supabaseToken = await resolveSupabaseToken(auth);
    const proxyBase = auth.proxyBaseUrl || getDefaultProxyBaseUrl();
    const proxyUrl = new URL(proxyBase);
    proxyUrl.searchParams.set('path', apiPath);
    targetUrl = proxyUrl.toString();
    headers.Authorization = `Bearer ${supabaseToken}`;
  } else {
    const cleanToken = auth.token.trim();
    if (!cleanToken) {
      throw new GitHubBrowserError('GitHub Personal Access Token is required.', {
        code: 'UNAUTHENTICATED',
      });
    }
    targetUrl = `${GITHUB_API_BASE}${apiPath}`;
    headers.Authorization = `Bearer ${cleanToken}`;
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }

  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetchFn(targetUrl, {
      method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new GitHubBrowserError('GitHub request was cancelled.', { code: 'CANCELLED' });
    }
    throw new GitHubBrowserError(
      'Network error communicating with GitHub. Check your connection and try again.',
      { code: 'NETWORK_ERROR', retryable: true },
    );
  }

  if (!response.ok) {
    let payload: { message?: string; error?: string; code?: string; needsReconnect?: boolean } = {};
    try {
      payload = (await response.clone().json()) as typeof payload;
    } catch {
      // Non-JSON error response
    }
    const rawDetail = (payload.message || payload.error || '').slice(0, 240);
    const lower = rawDetail.toLowerCase();
    const ssoInfo = parseGitHubSsoHeader(response.headers?.get?.('x-github-sso'));

    if (response.status === 401 || payload.code === 'GITHUB_TOKEN_REVOKED') {
      throw new GitHubBrowserError(
        'GitHub authorization has expired or been revoked. Reconnect your account or supply a new token.',
        {
          code: 'REVOKED_OR_EXPIRED',
          status: 401,
          needsReconnect: true,
        },
      );
    }

    const remaining = response.headers?.get?.('x-ratelimit-remaining');
    if (response.status === 429 || (response.status === 403 && remaining === '0')) {
      const retryAfterSeconds = computeRetryAfterSeconds(response.headers);
      const waitMsg = retryAfterSeconds
        ? ` Try again in about ${Math.max(1, Math.ceil(retryAfterSeconds / 60))} minute(s).`
        : '';
      throw new GitHubBrowserError(`GitHub API rate limit reached.${waitMsg}`, {
        code: 'RATE_LIMITED',
        status: response.status,
        retryable: true,
        retryAfterSeconds,
      });
    }

    if (
      response.status === 403 &&
      (ssoInfo?.required || lower.includes('saml') || lower.includes('sso'))
    ) {
      throw new GitHubBrowserError(
        'This organization enforces SAML Single Sign-On (SSO). Authorize your GitHub session for the organization and retry.',
        {
          code: 'SSO_REQUIRED',
          status: 403,
          ssoUrl: ssoInfo?.authorizationUrl,
        },
      );
    }

    if (
      response.status === 403 &&
      (lower.includes('oauth app access restrictions') ||
        lower.includes('organization has enabled oauth') ||
        lower.includes('third-party application access'))
    ) {
      throw new GitHubBrowserError(
        'Organization OAuth App access restrictions blocked this request. Request organization owner approval or install the GB Coder GitHub App for that organization.',
        {
          code: 'ORG_RESTRICTED',
          status: 403,
        },
      );
    }

    if (
      (response.status === 403 || response.status === 404 || response.status === 410) &&
      (lower.includes('installation') || lower.includes('suspended'))
    ) {
      throw new GitHubBrowserError(
        'Your GitHub App installation is expired, suspended, or missing repository access. Reconfigure the installation on GitHub.',
        {
          code: 'INSTALLATION_EXPIRED',
          status: response.status,
          needsReconnect: true,
        },
      );
    }

    if (response.status === 403) {
      throw new GitHubBrowserError(
        rawDetail || `Permission denied while trying to ${context}.`,
        {
          code: 'PERMISSION_DENIED',
          status: 403,
        },
      );
    }

    if (response.status === 404) {
      throw new GitHubBrowserError(
        `Resource not found or inaccessible while trying to ${context}.`,
        {
          code: 'NOT_FOUND',
          status: 404,
        },
      );
    }

    throw new GitHubBrowserError(
      rawDetail || `GitHub returned HTTP ${response.status} while trying to ${context}.`,
      {
        code: 'UPSTREAM_ERROR',
        status: response.status,
        retryable: response.status >= 500,
      },
    );
  }

  return response;
}

export async function performAuthenticatedGitHubJson<T>(
  auth: GitHubBrowserAuth,
  apiPath: string,
  options: {
    fetchFn?: typeof fetch;
    signal?: AbortSignal;
    context?: string;
  } = {},
): Promise<{
  data: T;
  headers: Headers;
  ssoWarning: GitHubSsoInfo | null;
  rateLimit?: GitHubRateLimitMeta;
}> {
  const response = await performAuthenticatedGitHubFetch(auth, apiPath, options);
  const data = (await response.json()) as T;
  const ssoWarning = parseGitHubSsoHeader(response.headers?.get?.('x-github-sso'));
  const rateLimit = parseRateLimitHeaders(response.headers);
  return {
    data,
    headers: response.headers,
    ssoWarning,
    rateLimit,
  };
}

interface RawGitHubUser {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
}

export async function fetchAuthenticatedViewer(
  auth: GitHubBrowserAuth,
  options: { fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<GitHubBrowserViewer> {
  const { data } = await performAuthenticatedGitHubJson<RawGitHubUser>(auth, '/user', {
    ...options,
    context: 'verify GitHub account',
  });
  return {
    id: data.id,
    login: data.login,
    name: data.name ?? null,
    avatarUrl: data.avatar_url,
  };
}

interface RawGitHubRepo {
  id: number;
  name: string;
  full_name: string;
  owner?: {
    login?: string;
    type?: string;
    avatar_url?: string;
  };
  private: boolean;
  language?: string | null;
  description?: string | null;
  default_branch?: string;
  updated_at?: string;
  pushed_at?: string | null;
  html_url?: string;
  size?: number;
  archived?: boolean;
  permissions?: {
    admin?: boolean;
    push?: boolean;
    maintain?: boolean;
    pull?: boolean;
  };
}

function mapRawRepo(raw: RawGitHubRepo): GitHubBrowserRepoItem {
  const ownerLogin = raw.owner?.login || raw.full_name.split('/')[0] || '';
  const ownerType = raw.owner?.type === 'Organization' ? 'Organization' : 'User';
  const admin = Boolean(raw.permissions?.admin);
  const push = Boolean(raw.permissions?.push || raw.permissions?.maintain || admin);
  const pull = raw.permissions?.pull !== false;
  return {
    id: raw.id,
    name: raw.name,
    fullName: raw.full_name,
    owner: ownerLogin,
    ownerType,
    ownerAvatarUrl: raw.owner?.avatar_url,
    private: Boolean(raw.private),
    language: raw.language ?? null,
    description: raw.description ?? null,
    defaultBranch: raw.default_branch || 'main',
    updatedAt: raw.updated_at || raw.pushed_at || new Date(0).toISOString(),
    pushedAt: raw.pushed_at ?? null,
    htmlUrl: raw.html_url || `https://github.com/${raw.full_name}`,
    sizeKB: Number(raw.size ?? 0),
    archived: Boolean(raw.archived),
    canPush: push,
    permissions: { admin, push, pull },
  };
}

export async function listBrowserOrganizations(
  auth: GitHubBrowserAuth,
  options: { bypassCache?: boolean; fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ orgs: GitHubBrowserOrg[]; ssoWarning: GitHubSsoInfo | null }> {
  const accountKey = buildAccountCacheKey(auth);
  const cacheKey = 'orgs';
  if (!options.bypassCache) {
    const cached = readCache<{ orgs: GitHubBrowserOrg[]; ssoWarning: GitHubSsoInfo | null }>(
      accountKey,
      cacheKey,
    );
    if (cached) return cached;
  }

  const { data, ssoWarning } = await performAuthenticatedGitHubJson<
    Array<{ id: number; login: string; avatar_url?: string; description?: string | null }>
  >(auth, '/user/orgs?per_page=100', {
    fetchFn: options.fetchFn,
    signal: options.signal,
    context: 'list organizations',
  });

  const result = {
    orgs: (Array.isArray(data) ? data : []).map((org) => ({
      id: org.id,
      login: org.login,
      avatarUrl: org.avatar_url,
      description: org.description ?? null,
    })),
    ssoWarning,
  };
  writeCache(accountKey, cacheKey, result);
  return result;
}

export async function listBrowserRepositories(
  auth: GitHubBrowserAuth,
  params: ListBrowserReposParams = {},
): Promise<ListBrowserReposResult> {
  const page = Math.max(1, params.page ?? 1);
  const perPage = Math.min(100, Math.max(1, params.perPage ?? DEFAULT_PER_PAGE));
  const visibility: RepoVisibilityFilter = params.visibility ?? 'all';
  const organization = params.organization?.trim() || 'all';
  const sort: RepoSortField = params.sort ?? 'updated';
  const direction: RepoSortDirection = params.direction ?? (sort === 'full_name' ? 'asc' : 'desc');

  const accountKey = buildAccountCacheKey(auth);
  const entryKey = `repos:${page}:${perPage}:${visibility}:${organization}:${sort}:${direction}`;

  if (!params.bypassCache) {
    const cached = readCache<ListBrowserReposResult>(accountKey, entryKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  let apiPath: string;
  if (organization !== 'all' && organization !== 'personal') {
    const orgType = visibility === 'all' ? 'all' : visibility;
    apiPath = `/orgs/${encodeURIComponent(organization)}/repos?type=${encodeURIComponent(orgType)}&sort=${encodeURIComponent(sort)}&direction=${encodeURIComponent(direction)}&per_page=${perPage}&page=${page}`;
  } else {
    const affiliation =
      organization === 'personal' ? 'owner' : 'owner,collaborator,organization_member';
    apiPath = `/user/repos?visibility=${encodeURIComponent(visibility)}&affiliation=${encodeURIComponent(affiliation)}&sort=${encodeURIComponent(sort)}&direction=${encodeURIComponent(direction)}&per_page=${perPage}&page=${page}`;
  }

  const { data, headers, ssoWarning, rateLimit } = await performAuthenticatedGitHubJson<
    RawGitHubRepo[]
  >(auth, apiPath, {
    fetchFn: params.fetchFn,
    signal: params.signal,
    context: 'list repositories',
  });

  const repos = (Array.isArray(data) ? data : []).map(mapRawRepo);
  const linkInfo = parseLinkPagination(headers?.get?.('link'));

  const result: ListBrowserReposResult = {
    repos,
    page,
    perPage,
    hasNextPage: linkInfo.hasNextPage || repos.length === perPage,
    hasPrevPage: linkInfo.hasPrevPage || page > 1,
    lastPage: linkInfo.lastPage,
    ssoWarning,
    rateLimit,
    fromCache: false,
  };

  writeCache(accountKey, entryKey, result);
  return result;
}

export async function listRepositoryRefs(
  auth: GitHubBrowserAuth,
  owner: string,
  repo: string,
  options: { bypassCache?: boolean; fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ListRepoRefsResult> {
  const accountKey = buildAccountCacheKey(auth);
  const entryKey = `refs:${owner.toLowerCase()}/${repo.toLowerCase()}`;
  if (!options.bypassCache) {
    const cached = readCache<ListRepoRefsResult>(accountKey, entryKey);
    if (cached) return cached;
  }

  const encodedOwner = encodeURIComponent(owner);
  const encodedRepo = encodeURIComponent(repo);

  const [branchesRes, tagsRes] = await Promise.all([
    performAuthenticatedGitHubJson<Array<{ name?: string }>>(
      auth,
      `/repos/${encodedOwner}/${encodedRepo}/branches?per_page=100`,
      { fetchFn: options.fetchFn, signal: options.signal, context: 'list branches' },
    ),
    performAuthenticatedGitHubJson<Array<{ name?: string }>>(
      auth,
      `/repos/${encodedOwner}/${encodedRepo}/tags?per_page=100`,
      { fetchFn: options.fetchFn, signal: options.signal, context: 'list tags' },
    ).catch((err) => {
      if (err instanceof GitHubBrowserError && err.code === 'CANCELLED') throw err;
      return { data: [] as Array<{ name?: string }> };
    }),
  ]);

  const result: ListRepoRefsResult = {
    branches: (Array.isArray(branchesRes.data) ? branchesRes.data : [])
      .map((b) => b.name)
      .filter((n): n is string => Boolean(n)),
    tags: (Array.isArray(tagsRes.data) ? tagsRes.data : [])
      .map((t) => t.name)
      .filter((n): n is string => Boolean(n)),
  };

  writeCache(accountKey, entryKey, result);
  return result;
}

/**
 * Public GitHub Repository Import Engine (Phase 09 — No-Login Import).
 *
 * Imports public GitHub repositories by URL without authentication:
 * - Parses repo URLs, .git URLs, SSH URLs, owner/repo shorthand, branch/tree,
 *   blob, tag, commit SHA, and subdirectory URLs.
 * - Resolves branch names containing slashes accurately via GitHub matching-refs
 *   and commits APIs.
 * - Prefers single-request archive snapshot import via the narrowly scoped
 *   `/api/preview?githubArchive=1` relay, with justified browser-side fallback to
 *   GitHub Git Trees + `raw.githubusercontent.com` (e.g. subdirectory imports on
 *   large monorepos or when archive relay hits platform payload limits).
 * - Enforces strict SSRF, redirect, path traversal, ZIP slip, symlink, archive
 *   bomb, duplicate path, file count, and byte-size bounds.
 * - Preserves text files, binary assets (base64), nested directories, manifests,
 *   lockfiles, configs, and LICENSE files.
 * - Detects Git LFS pointers and Git submodules honestly.
 * - Never executes imported repository scripts during import or inspection.
 */

import {
  languageForPath,
  normalizePath,
  type ProjectFile,
  type ProjectType,
} from '../../types/files';
import {
  detectProject,
  type DetectionResult,
  type ManifestEntry,
} from './projectDetection';
import {
  detectProjectCommands,
  type ProjectCommandInfo,
} from '../webcontainer/projectCommandDetection';
import {
  computeExecutionConfigHash,
  inspectPackageLifecycleHooks,
  type LifecycleHookInspection,
} from '../webcontainer/runtimeTrust';
import { loadJSZip } from '../../utils/chunkRecovery';

export const PUBLIC_GITHUB_MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
export const PUBLIC_GITHUB_MAX_EXTRACTED_BYTES = 50 * 1024 * 1024;
export const PUBLIC_GITHUB_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const PUBLIC_GITHUB_MAX_RAW_ENTRIES = 6000;
export const PUBLIC_GITHUB_MAX_IMPORT_FILES = 1500;
export const PUBLIC_GITHUB_MAX_REPO_KB = 300 * 1024; // 300 MB Git object cap when importing whole repo
export const PUBLIC_GITHUB_WARN_REPO_KB = 50 * 1024;

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com';
const ARCHIVE_RELAY_BASE = '/api/preview';
export const SUBDIR_TREE_PREFERENCE_KB = 2048; // > 2 MB repo with subdirectory prefers targeted tree+raw
const MAX_PATH_LENGTH = 300;
const RAW_FETCH_CONCURRENCY = 6;

const VALID_OWNER_RE = /^[A-Za-z0-9._-]{1,100}$/;
const VALID_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  '.turbo',
  '__pycache__',
  '.venv',
  'venv',
  '__macosx',
  '.pnpm-store',
  '.yarn',
]);

const JUNK_FILES = new Set(['.ds_store', 'thumbs.db', 'npm-debug.log', 'yarn-error.log']);

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'avif',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
  'wasm', 'bin', 'exe', 'dll', 'so', 'dylib',
  'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'avi',
]);

export type PublicGitHubErrorCode =
  | 'INVALID_URL'
  | 'UNTRUSTED_HOST'
  | 'NOT_FOUND_OR_PRIVATE'
  | 'PRIVATE_REPO'
  | 'INVALID_REF'
  | 'RATE_LIMITED'
  | 'OVERSIZED_REPO'
  | 'ARCHIVE_BOMB'
  | 'EMPTY_RESULT'
  | 'EMPTY_REPO'
  | 'NETWORK_ERROR'
  | 'CANCELLED'
  | 'UPSTREAM_ERROR'
  | 'MODULE_LOAD';

export class PublicGitHubImportError extends Error {
  public readonly code: PublicGitHubErrorCode;
  public readonly status?: number;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    options: {
      code: PublicGitHubErrorCode;
      status?: number;
      retryable?: boolean;
      retryAfterSeconds?: number;
    },
  ) {
    super(message);
    this.name = 'PublicGitHubImportError';
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export type ParsedGitHubUrlKind = 'repo' | 'tree' | 'blob' | 'commit' | 'tag';

export interface ParsedPublicGitHubUrl {
  owner: string;
  repo: string;
  fullName: string;
  canonicalRepoUrl: string;
  urlKind: ParsedGitHubUrlKind;
  /** Unsplit ref+subdir path after /tree/ or /blob/, or raw ref/sha for /commit/ or /releases/tag/. */
  rawRefAndPath?: string;
  originalInput: string;
}

export interface PublicGitHubRepoInfo {
  owner: string;
  repo: string;
  fullName: string;
  canonicalRepoUrl: string;
  description: string | null;
  defaultBranch: string;
  selectedRef: string;
  commitSha: string;
  subdirectory: string;
  /** True when URL pointed directly to a file (`/blob/...`), whose parent folder was scoped. */
  blobFileNotice?: string;
  sizeKB: number;
  isPrivate: boolean;
  isArchived: boolean;
  licenseName: string | null;
  language: string | null;
  stargazersCount: number;
  branches: string[];
  availableTags: string[];
  /**
   * True when the repository exists but has no commits yet (GitHub answers 409
   * "Git Repository is empty"). Such a repo is importable as an empty editable
   * workspace: there are no files to fetch, but the user can still open it and
   * start writing. `commitSha` is empty in that case.
   */
  isEmpty?: boolean;
}

export type ImportStage = 'resolving' | 'downloading' | 'extracting' | 'inspecting';

export interface ImportProgressEvent {
  stage: ImportStage;
  message: string;
  percent?: number;
  loadedFiles?: number;
  totalFiles?: number;
}

export interface PublicGitHubImportWarning {
  code:
    | 'PATH_TRAVERSAL'
    | 'SYMLINK_SKIPPED'
    | 'DUPLICATE_PATH'
    | 'OVERSIZED_FILE'
    | 'ENTRY_LIMIT'
    | 'GIT_LFS_POINTER'
    | 'GIT_SUBMODULE'
    | 'TRUNCATED_TREE'
    | 'MONOREPO_NESTED'
    | 'BLOB_PARENT_SCOPE'
    | 'ENV_LOCAL_ONLY'
    | 'PARTIAL_FILE_SKIPPED'
    | 'EMPTY_REPO';
  file?: string;
  message: string;
}

const INCOMPLETE_IMPORT_WARNING_CODES = new Set([
  'PARTIAL_FILE_SKIPPED',
  'OVERSIZED_FILE',
  'GIT_LFS_POINTER',
  'GIT_SUBMODULE',
  'TRUNCATED_TREE',
]);

/** Summarizes missing/skipped files and incomplete-import status from warnings. */
export function summarizeIncompleteImport(
  warnings: Array<{ code?: string; file?: string; message: string }>,
): { missingFiles: string[]; isIncomplete: boolean } {
  const missingFiles = Array.from(
    new Set(
      warnings
        .filter((w) => w.code && INCOMPLETE_IMPORT_WARNING_CODES.has(w.code))
        .map((w) => w.file)
        .filter((f): f is string => Boolean(f)),
    ),
  );
  const isIncomplete =
    missingFiles.length > 0 || warnings.some((w) => w.code === 'TRUNCATED_TREE');
  return { missingFiles, isIncomplete };
}

export interface PublicGitHubImportResult {
  repoInfo: PublicGitHubRepoInfo;
  projectName: string;
  projectType: ProjectType;
  entry?: string;
  files: ProjectFile[];
  detection: DetectionResult;
  commandInfo: ProjectCommandInfo;
  lifecycleHooks: LifecycleHookInspection;
  executionConfigHash: string;
  warnings: PublicGitHubImportWarning[];
  missingFiles: string[];
  isIncomplete: boolean;
  skippedGroups: Array<{ name: string; count: number }>;
  retrievalMethod: 'archive' | 'tree-raw' | 'empty';
  importKind: 'public-snapshot';
  archiveBytes?: number;
  extractedBytes: number;
  lfsPointers: string[];
  submodules: string[];
}

export type FetchLike = typeof fetch;

const getDefaultFetch = (): FetchLike => globalThis.fetch.bind(globalThis);

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

function isValidOwnerOrRepo(val: string, re: RegExp): boolean {
  if (!val || !re.test(val)) return false;
  if (val === '.' || val === '..' || val.includes('..')) return false;
  return true;
}

/**
 * Parses and validates user-pasted GitHub URLs or `owner/repo` shorthands.
 * Rejects non-GitHub hosts, credentials in URLs, unsafe schemes, and traversal.
 */
export function parsePublicGitHubUrl(rawInput: string): ParsedPublicGitHubUrl {
  const trimmed = (rawInput ?? '').trim();
  if (!trimmed) {
    throw new PublicGitHubImportError('Enter a public GitHub repository URL or owner/repo.', {
      code: 'INVALID_URL',
    });
  }

  // Reject embedded control characters or whitespace
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new PublicGitHubImportError('GitHub URL cannot contain spaces or control characters.', {
      code: 'INVALID_URL',
    });
  }

  // SSH format: git@github.com:owner/repo(.git)
  const sshMatch = /^git@([^:]+):(.+)$/i.exec(trimmed);
  if (sshMatch) {
    const host = sshMatch[1].toLowerCase();
    if (host !== 'github.com') {
      throw new PublicGitHubImportError(
        `Unsupported Git host "${host}". Only public github.com repositories are supported.`,
        { code: 'UNTRUSTED_HOST' },
      );
    }
    const repoPath = sshMatch[2].replace(/\/+$/, '').replace(/\.git$/i, '');
    const parts = repoPath.split('/').filter(Boolean);
    if (parts.length !== 2 || !isValidOwnerOrRepo(parts[0], VALID_OWNER_RE) || !isValidOwnerOrRepo(parts[1], VALID_REPO_RE)) {
      throw new PublicGitHubImportError('Invalid SSH GitHub repository path. Expected git@github.com:owner/repo.git.', {
        code: 'INVALID_URL',
      });
    }
    const [owner, repo] = parts;
    return {
      owner,
      repo,
      fullName: `${owner}/${repo}`,
      canonicalRepoUrl: `https://github.com/${owner}/${repo}`,
      urlKind: 'repo',
      originalInput: rawInput,
    };
  }

  // Shorthand: owner/repo (no protocol, no host prefix)
  if (!trimmed.includes('://') && !trimmed.startsWith('github.com') && !trimmed.startsWith('www.github.com')) {
    if (trimmed.includes(':')) {
      throw new PublicGitHubImportError('Only https://github.com repository URLs are supported.', {
        code: 'INVALID_URL',
      });
    }
    const cleaned = trimmed.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    const parts = cleaned.split('/');
    if (parts.length !== 2 || !isValidOwnerOrRepo(parts[0], VALID_OWNER_RE) || !isValidOwnerOrRepo(parts[1], VALID_REPO_RE)) {
      throw new PublicGitHubImportError('Enter a valid GitHub URL like https://github.com/owner/repo or owner/repo.', {
        code: 'INVALID_URL',
      });
    }
    const [owner, repo] = parts;
    return {
      owner,
      repo,
      fullName: `${owner}/${repo}`,
      canonicalRepoUrl: `https://github.com/${owner}/${repo}`,
      urlKind: 'repo',
      originalInput: rawInput,
    };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new PublicGitHubImportError('That does not look like a valid GitHub repository URL.', {
      code: 'INVALID_URL',
    });
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new PublicGitHubImportError('Only HTTPS GitHub URLs are supported.', {
      code: 'INVALID_URL',
    });
  }

  if (parsed.username || parsed.password) {
    throw new PublicGitHubImportError('Do not include credentials in the repository URL.', {
      code: 'INVALID_URL',
    });
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new PublicGitHubImportError(
      `Unsupported host "${host}". Only public github.com repositories are supported.`,
      { code: 'UNTRUSTED_HOST' },
    );
  }

  const decodedSegments = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        throw new PublicGitHubImportError('Malformed percent-encoding in GitHub URL.', {
          code: 'INVALID_URL',
        });
      }
    });

  if (decodedSegments.some((seg) => seg === '..' || seg === '.' || seg.includes('\\'))) {
    throw new PublicGitHubImportError('Invalid path segment in GitHub URL.', {
      code: 'INVALID_URL',
    });
  }

  if (decodedSegments.length < 2) {
    throw new PublicGitHubImportError('URL must include both repository owner and name (github.com/owner/repo).', {
      code: 'INVALID_URL',
    });
  }

  const owner = decodedSegments[0];
  const rawRepo = decodedSegments[1];
  const repo = rawRepo.replace(/\.git$/i, '');

  if (!isValidOwnerOrRepo(owner, VALID_OWNER_RE) || !isValidOwnerOrRepo(repo, VALID_REPO_RE)) {
    throw new PublicGitHubImportError('Invalid GitHub owner or repository name.', {
      code: 'INVALID_URL',
    });
  }

  const canonicalRepoUrl = `https://github.com/${owner}/${repo}`;
  const fullName = `${owner}/${repo}`;

  if (decodedSegments.length === 2) {
    return {
      owner,
      repo,
      fullName,
      canonicalRepoUrl,
      urlKind: 'repo',
      originalInput: rawInput,
    };
  }

  const marker = decodedSegments[2].toLowerCase();
  const rest = decodedSegments.slice(3);

  if (marker === 'tree' && rest.length > 0) {
    return {
      owner,
      repo,
      fullName,
      canonicalRepoUrl,
      urlKind: 'tree',
      rawRefAndPath: rest.join('/'),
      originalInput: rawInput,
    };
  }

  if (marker === 'blob' && rest.length > 0) {
    return {
      owner,
      repo,
      fullName,
      canonicalRepoUrl,
      urlKind: 'blob',
      rawRefAndPath: rest.join('/'),
      originalInput: rawInput,
    };
  }

  if (marker === 'commit' && rest.length >= 1) {
    const sha = rest[0];
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
      throw new PublicGitHubImportError('Invalid commit SHA in GitHub URL.', {
        code: 'INVALID_REF',
      });
    }
    return {
      owner,
      repo,
      fullName,
      canonicalRepoUrl,
      urlKind: 'commit',
      rawRefAndPath: sha,
      originalInput: rawInput,
    };
  }

  if (marker === 'releases' && rest[0]?.toLowerCase() === 'tag' && rest.length >= 2) {
    return {
      owner,
      repo,
      fullName,
      canonicalRepoUrl,
      urlKind: 'tag',
      rawRefAndPath: rest.slice(1).join('/'),
      originalInput: rawInput,
    };
  }

  throw new PublicGitHubImportError(
    `Unsupported GitHub URL path "/${decodedSegments.slice(2).join('/')}". Use a repo, /tree/<ref>, /commit/<sha>, or /releases/tag/<tag> URL.`,
    { code: 'INVALID_URL' },
  );
}

export function parseRateLimitSeconds(response: Response): number | undefined {
  const retryAfter = response.headers?.get?.('retry-after');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs);
  }
  const resetHeader = response.headers?.get?.('x-ratelimit-reset');
  if (resetHeader) {
    const resetEpoch = Number(resetHeader);
    if (Number.isFinite(resetEpoch)) {
      return Math.max(1, resetEpoch - Math.floor(Date.now() / 1000));
    }
  }
  return undefined;
}

const DEFAULT_GITHUB_API_TIMEOUT_MS = 15_000;
const DEFAULT_GITHUB_RAW_TIMEOUT_MS = 20_000;
const DEFAULT_ARCHIVE_RELAY_TIMEOUT_MS = 30_000;

async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  callerSignal?: AbortSignal,
  timeoutMs = DEFAULT_GITHUB_API_TIMEOUT_MS,
): Promise<{ response: Response; timedOut: boolean }> {
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(url, { ...init, signal: controller.signal });
    return { response, timedOut };
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw Object.assign(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`), {
        name: 'TimeoutError',
        isRequestTimeout: true,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

async function readZipEntryBytesBounded(
  entry: import('jszip').JSZipObject,
  maxFileBytes: number,
  remainingBudgetBytes: number,
): Promise<Uint8Array> {
  const hardLimit = Math.min(maxFileBytes, remainingBudgetBytes);
  const internalStream = (entry as unknown as {
    internalStream?: (type: 'uint8array') => {
      on: (event: string, cb: (...args: unknown[]) => void) => unknown;
      resume: () => void;
      pause?: () => void;
    };
  }).internalStream;

  if (typeof internalStream !== 'function') {
    const buf = await entry.async('uint8array');
    if (buf.byteLength > remainingBudgetBytes) {
      throw new PublicGitHubImportError(
        `Extracted repository exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit (possible archive bomb).`,
        { code: 'ARCHIVE_BOMB' },
      );
    }
    return buf;
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    const stream = (entry as unknown as {
      internalStream: (type: 'uint8array') => {
        on: (event: string, cb: (...args: unknown[]) => void) => unknown;
        resume: () => void;
        pause?: () => void;
      };
    }).internalStream('uint8array');
    stream.on('data', (arg: unknown) => {
      const chunk = arg as Uint8Array;
      if (settled) return;
      total += chunk.byteLength;
      if (total > remainingBudgetBytes) {
        settled = true;
        try { stream.pause?.(); } catch { /* ignored */ }
        reject(
          new PublicGitHubImportError(
            `Extracted repository exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit (possible archive bomb).`,
            { code: 'ARCHIVE_BOMB' },
          ),
        );
        return;
      }
      if (total > hardLimit) {
        settled = true;
        try { stream.pause?.(); } catch { /* ignored */ }
        reject(new Error('ENTRY_EXCEEDS_FILE_CAP'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      resolve(out);
    });
    stream.resume();
  });
}

async function readGitHubJson<T>(
  url: string,
  fetchFn: FetchLike,
  signal?: AbortSignal,
  context = 'query GitHub',
): Promise<T> {
  let response: Response;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      url,
      {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
      signal,
      DEFAULT_GITHUB_API_TIMEOUT_MS,
    );
    response = res.response;
  } catch (err) {
    if (signal?.aborted || (!((err as { isRequestTimeout?: boolean })?.isRequestTimeout) && isAbortError(err))) {
      throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
    }
    throw new PublicGitHubImportError(
      (err as { isRequestTimeout?: boolean })?.isRequestTimeout
        ? `GitHub timed out while trying to ${context}. Try again or import a subdirectory.`
        : 'Network error reaching GitHub. Check your internet connection and try again.',
      { code: 'NETWORK_ERROR', retryable: true },
    );
  }

  if (response.status === 404) {
    throw new PublicGitHubImportError(
      'Repository or ref not found on GitHub (or it may be private). Public URL import works for accessible public repositories without login; use the Authenticated GitHub Browser for private repositories.',
      { code: 'NOT_FOUND_OR_PRIVATE', status: 404 },
    );
  }

  const remaining = response.headers?.get?.('x-ratelimit-remaining');
  if (response.status === 429 || (response.status === 403 && remaining === '0')) {
    const retryAfterSeconds = parseRateLimitSeconds(response);
    const waitText = retryAfterSeconds
      ? ` Try again in about ${Math.max(1, Math.ceil(retryAfterSeconds / 60))} minute(s).`
      : '';
    throw new PublicGitHubImportError(
      `GitHub unauthenticated API rate limit reached (60 requests/hour per IP).${waitText}`,
      { code: 'RATE_LIMITED', status: response.status, retryable: true, retryAfterSeconds },
    );
  }

  if (response.status === 403) {
    throw new PublicGitHubImportError(
      `Access denied while trying to ${context}. If this is a private repository, use the Authenticated GitHub Browser.`,
      { code: 'PRIVATE_REPO', status: 403 },
    );
  }

  if (!response.ok) {
    throw new PublicGitHubImportError(
      `GitHub returned status ${response.status} while trying to ${context}.`,
      { code: 'UPSTREAM_ERROR', status: response.status, retryable: response.status >= 500 },
    );
  }

  return (await response.json()) as T;
}

export function encodeRefSegments(ref: string): string {
  return ref
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

/**
 * Matches the longest ref name on segment boundaries against a slash-joined path
 * (e.g. ref `feature/auth/v2` inside `feature/auth/v2/apps/web`).
 */
export function matchLongestRefPrefix(
  rawRefAndPath: string,
  knownRefs: string[],
): { ref: string; restPath: string } | null {
  const clean = rawRefAndPath.replace(/^\/+|\/+$/g, '');
  if (!clean) return null;

  const sorted = [...new Set(knownRefs)].sort((a, b) => b.length - a.length);
  for (const candidate of sorted) {
    if (clean === candidate) {
      return { ref: candidate, restPath: '' };
    }
    if (clean.startsWith(`${candidate}/`)) {
      return { ref: candidate, restPath: clean.slice(candidate.length + 1) };
    }
  }
  return null;
}

async function resolveMatchingRefs(
  owner: string,
  repo: string,
  kind: 'heads' | 'tags',
  prefix: string,
  fetchFn: FetchLike,
  signal?: AbortSignal,
): Promise<string[]> {
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/matching-refs/${kind}/${encodeURIComponent(prefix)}`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{ ref?: string }>;
    if (!Array.isArray(data)) return [];
    const stripPrefix = kind === 'heads' ? 'refs/heads/' : 'refs/tags/';
    return data
      .map((item) => item.ref || '')
      .filter((r) => r.startsWith(stripPrefix))
      .map((r) => r.slice(stripPrefix.length));
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
    }
    return [];
  }
}

async function tryResolveCommitSha(
  owner: string,
  repo: string,
  ref: string,
  fetchFn: FetchLike,
  signal?: AbortSignal,
): Promise<string | null> {
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeRefSegments(ref)}`;
  try {
    const { response: res } = await fetchWithTimeout(
      fetchFn,
      url,
      {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
      signal,
      DEFAULT_GITHUB_API_TIMEOUT_MS,
    );
    if (res.status === 429 || (res.status === 403 && res.headers?.get?.('x-ratelimit-remaining') === '0')) {
      const retryAfterSeconds = parseRateLimitSeconds(res);
      throw new PublicGitHubImportError(
        'GitHub unauthenticated API rate limit reached while resolving ref.',
        { code: 'RATE_LIMITED', status: res.status, retryable: true, retryAfterSeconds },
      );
    }
    if (res.status === 409) {
      // GitHub answers 409 "Git Repository is empty" when a repository has no commits.
      // Not an error: an empty repository is importable as an empty editable workspace.
      throw new PublicGitHubImportError(
        `Repository "${owner}/${repo}" has no commits yet.`,
        { code: 'EMPTY_REPO', status: 409 },
      );
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { sha?: string };
    return typeof data?.sha === 'string' ? data.sha : null;
  } catch (err) {
    if (err instanceof PublicGitHubImportError) throw err;
    if (signal?.aborted || (!((err as { isRequestTimeout?: boolean })?.isRequestTimeout) && isAbortError(err))) {
      throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
    }
    throw new PublicGitHubImportError(
      'Network error reaching GitHub while resolving ref.',
      { code: 'NETWORK_ERROR', retryable: true },
    );
  }
}

/**
 * Inspects a public GitHub repository, resolves its branches/ref (including
 * branches containing slashes), subdirectory, and commit SHA without any auth.
 */
export async function inspectPublicGitHubRepo(
  rawUrlOrParsed: string | ParsedPublicGitHubUrl,
  options: {
    refOverride?: string;
    subdirectoryOverride?: string;
    fetchFn?: FetchLike;
    signal?: AbortSignal;
  } = {},
): Promise<PublicGitHubRepoInfo> {
  const fetchFn = options.fetchFn ?? getDefaultFetch();
  const parsed =
    typeof rawUrlOrParsed === 'string' ? parsePublicGitHubUrl(rawUrlOrParsed) : rawUrlOrParsed;

  const repoMeta = await readGitHubJson<{
    name?: string;
    full_name?: string;
    private?: boolean;
    archived?: boolean;
    description?: string | null;
    default_branch?: string;
    size?: number;
    language?: string | null;
    stargazers_count?: number;
    license?: { spdx_id?: string; name?: string } | null;
  }>(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`,
    fetchFn,
    options.signal,
    'fetch repository metadata',
  );

  if (repoMeta.private) {
    throw new PublicGitHubImportError(
      `Repository "${parsed.fullName}" is private. Use the Authenticated GitHub Browser to import private repositories.`,
      { code: 'PRIVATE_REPO', status: 403 },
    );
  }

  const defaultBranch = repoMeta.default_branch || 'main';
  const sizeKB = Number(repoMeta.size ?? 0);

  // Fetch up to 100 branches (and optionally tags if needed) for selector and ref resolution
  let branches: string[] = [defaultBranch];
  try {
    const branchList = await readGitHubJson<Array<{ name?: string }>>(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/branches?per_page=100`,
      fetchFn,
      options.signal,
      'list branches',
    );
    const names = branchList.map((b) => b.name).filter((n): n is string => Boolean(n));
    if (names.length > 0) {
      branches = names.includes(defaultBranch) ? names : [defaultBranch, ...names];
    }
  } catch (err) {
    if (err instanceof PublicGitHubImportError && (err.code === 'CANCELLED' || err.code === 'RATE_LIMITED')) {
      throw err;
    }
    // Non-fatal if branches listing fails for an empty/unusual repo
  }

  let selectedRef = options.refOverride?.trim() || defaultBranch;
  let subdirectory = options.subdirectoryOverride?.trim() || '';
  let blobFileNotice: string | undefined;
  let resolvedCommitSha: string | null = null;
  const availableTags: string[] = [];

  if (!options.refOverride && parsed.rawRefAndPath) {
    if (parsed.urlKind === 'commit') {
      selectedRef = parsed.rawRefAndPath;
      subdirectory = options.subdirectoryOverride?.trim() || '';
    } else if (parsed.urlKind === 'tag') {
      selectedRef = parsed.rawRefAndPath;
      availableTags.push(selectedRef);
    } else if (parsed.urlKind === 'tree' || parsed.urlKind === 'blob') {
      const segments = parsed.rawRefAndPath.split('/').filter(Boolean);
      const firstSegment = segments[0];

      // 1. Check loaded branches first
      let matched = matchLongestRefPrefix(parsed.rawRefAndPath, branches);

      // 2. Check matching-refs for branches or tags containing slashes beyond page 1
      if (!matched && firstSegment) {
        const [matchingHeads, matchingTags] = await Promise.all([
          resolveMatchingRefs(parsed.owner, parsed.repo, 'heads', firstSegment, fetchFn, options.signal),
          resolveMatchingRefs(parsed.owner, parsed.repo, 'tags', firstSegment, fetchFn, options.signal),
        ]);
        for (const h of matchingHeads) {
          if (!branches.includes(h)) branches.push(h);
        }
        availableTags.push(...matchingTags);
        matched = matchLongestRefPrefix(parsed.rawRefAndPath, [...matchingHeads, ...matchingTags]);
      }

      if (matched) {
        selectedRef = matched.ref;
        subdirectory = options.subdirectoryOverride?.trim() || matched.restPath;
      } else {
        // 3. Probe commit/tag/branch prefix longest-to-shortest (for raw commit SHA + subdir)
        const probeLimit = Math.min(segments.length, 5);
        for (let len = probeLimit; len >= 1; len -= 1) {
          const candidateRef = segments.slice(0, len).join('/');
          const sha = await tryResolveCommitSha(parsed.owner, parsed.repo, candidateRef, fetchFn, options.signal);
          if (sha) {
            selectedRef = candidateRef;
            resolvedCommitSha = sha;
            subdirectory = options.subdirectoryOverride?.trim() || segments.slice(len).join('/');
            break;
          }
        }

        if (!resolvedCommitSha) {
          throw new PublicGitHubImportError(
            `Branch, tag, or commit "${parsed.rawRefAndPath}" was not found in "${parsed.fullName}".`,
            { code: 'INVALID_REF', status: 404 },
          );
        }
      }

      if (parsed.urlKind === 'blob' && subdirectory) {
        const lastSlash = subdirectory.lastIndexOf('/');
        const parentDir = lastSlash > 0 ? subdirectory.slice(0, lastSlash) : '';
        blobFileNotice = `URL pointed to file "${subdirectory}". Imported ${parentDir ? `directory "${parentDir}"` : 'repository root'} containing that file.`;
        subdirectory = parentDir;
      }
    }
  }

  // Validate subdirectory path safely
  if (subdirectory) {
    subdirectory = normalizePath(subdirectory).replace(/^\/+|\/+$/g, '');
    if (isUnsafePath(subdirectory)) {
      throw new PublicGitHubImportError('Invalid subdirectory path in GitHub URL.', {
        code: 'INVALID_URL',
      });
    }
  }

  let isEmptyRepo = false;
  if (!resolvedCommitSha) {
    try {
      resolvedCommitSha = await tryResolveCommitSha(
        parsed.owner,
        parsed.repo,
        selectedRef,
        fetchFn,
        options.signal,
      );
    } catch (err) {
      // An empty repository (no commits yet) is a valid import target: it opens
      // as an empty editable workspace instead of failing the whole import.
      if (err instanceof PublicGitHubImportError && err.code === 'EMPTY_REPO') {
        isEmptyRepo = true;
      } else {
        throw err;
      }
    }
  }

  if (isEmptyRepo) {
    return {
      owner: parsed.owner,
      repo: parsed.repo,
      fullName: parsed.fullName,
      canonicalRepoUrl: parsed.canonicalRepoUrl,
      description: repoMeta.description ?? null,
      defaultBranch,
      selectedRef,
      commitSha: '',
      subdirectory,
      blobFileNotice,
      sizeKB,
      isPrivate: Boolean(repoMeta.private),
      isArchived: Boolean(repoMeta.archived),
      licenseName: repoMeta.license?.spdx_id || repoMeta.license?.name || null,
      language: repoMeta.language ?? null,
      stargazersCount: Number(repoMeta.stargazers_count ?? 0),
      branches,
      availableTags,
      isEmpty: true,
    };
  }

  if (!resolvedCommitSha) {
    throw new PublicGitHubImportError(
      `Could not resolve branch, tag, or commit "${selectedRef}" in "${parsed.fullName}".`,
      { code: 'INVALID_REF', status: 404 },
    );
  }

  if (!subdirectory && sizeKB > PUBLIC_GITHUB_MAX_REPO_KB) {
    throw new PublicGitHubImportError(
      `Repository "${parsed.fullName}" is ${(sizeKB / 1024).toFixed(0)} MB, which exceeds the ${(PUBLIC_GITHUB_MAX_REPO_KB / 1024).toFixed(0)} MB browser import limit. Try importing a specific subdirectory (/tree/<branch>/<subdir>).`,
      { code: 'OVERSIZED_REPO' },
    );
  }

  return {
    owner: parsed.owner,
    repo: parsed.repo,
    fullName: parsed.fullName,
    canonicalRepoUrl: parsed.canonicalRepoUrl,
    description: repoMeta.description ?? null,
    defaultBranch,
    selectedRef,
    commitSha: resolvedCommitSha,
    subdirectory,
    blobFileNotice,
    sizeKB,
    isPrivate: Boolean(repoMeta.private),
    isArchived: Boolean(repoMeta.archived),
    licenseName: repoMeta.license?.spdx_id || repoMeta.license?.name || null,
    language: repoMeta.language ?? null,
    stargazersCount: Number(repoMeta.stargazers_count ?? 0),
    branches,
    availableTags,
  };
}

export function isUnsafePath(rawPath: string): boolean {
  if (!rawPath) return true;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(rawPath)) return true;
  const clean = rawPath.replace(/\\/g, '/').trim();
  if (!clean || clean.length > MAX_PATH_LENGTH) return true;
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) return true;
  const segments = clean.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') return true;
  }
  return false;
}

export function shouldSkipRepoPath(path: string): { skip: boolean; reason?: string } {
  const normalized = normalizePath(path).replace(/^\/+|\/+$/g, '');
  if (!normalized) return { skip: true, reason: 'empty' };
  const segments = normalized.toLowerCase().split('/');
  for (const seg of segments) {
    if (SKIPPED_DIRECTORIES.has(seg)) {
      return { skip: true, reason: seg };
    }
  }
  const base = segments[segments.length - 1] || '';
  if (JUNK_FILES.has(base)) {
    return { skip: true, reason: 'junk files' };
  }
  return { skip: false };
}

export function isGitLfsPointer(text: string): boolean {
  if (!text.startsWith('version https://git-lfs.github.com/spec/v1')) return false;
  return /\boid sha256:[0-9a-f]{64}\b/i.test(text);
}

export function parseGitmodulesPaths(content: string): string[] {
  const paths: string[] = [];
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
    if (match && match[1]) {
      paths.push(normalizePath(match[1]));
    }
  }
  return paths;
}

function isBinaryExtension(path: string): boolean {
  const clean = path.split('/').pop() ?? '';
  const dot = clean.lastIndexOf('.');
  if (dot <= 0) return false;
  return BINARY_EXTENSIONS.has(clean.slice(dot + 1).toLowerCase());
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function decodeArchiveBytesToProjectFile(
  path: string,
  bytes: Uint8Array,
): { file: ProjectFile; isLfs: boolean } {
  const binaryExt = isBinaryExtension(path);
  let containsNull = false;
  const sampleLimit = Math.min(bytes.length, 8192);
  for (let i = 0; i < sampleLimit; i += 1) {
    if (bytes[i] === 0) {
      containsNull = true;
      break;
    }
  }

  if (!containsNull && bytes.byteLength <= 1024) {
    try {
      const maybeText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (isGitLfsPointer(maybeText)) {
        return {
          file: {
            path,
            content: maybeText,
            language: languageForPath(path),
            encoding: 'utf-8',
          },
          isLfs: true,
        };
      }
    } catch {
      // Not UTF-8; fall through to binary handling
    }
  }

  if (binaryExt || containsNull) {
    return {
      file: {
        path,
        content: uint8ArrayToBase64(bytes),
        language: languageForPath(path),
        encoding: 'base64',
      },
      isLfs: false,
    };
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return {
      file: {
        path,
        content: text,
        language: languageForPath(path),
        encoding: 'utf-8',
      },
      isLfs: isGitLfsPointer(text),
    };
  } catch {
    return {
      file: {
        path,
        content: uint8ArrayToBase64(bytes),
        language: languageForPath(path),
        encoding: 'base64',
      },
      isLfs: false,
    };
  }
}

function isSymlinkZipEntry(entry: { unixPermissions?: number | string | null }): boolean {
  const perm = entry.unixPermissions;
  if (typeof perm !== 'number') return false;
  // POSIX S_IFMT (0o170000) == S_IFLNK (0o120000)
  return (perm & 0o170000) === 0o120000;
}

function stripSingleTopLevelArchiveDir(paths: string[]): string[] {
  if (paths.length === 0) return paths;
  const split = paths.map((p) => p.split('/'));
  if (split.some((parts) => parts.length < 2)) return paths;
  const top = split[0][0];
  if (!split.every((parts) => parts[0] === top)) return paths;
  return split.map((parts) => parts.slice(1).join('/'));
}

export function hasZipMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

/**
 * Extracts and validates a downloaded GitHub repository ZIP archive in memory.
 * Exposed for unit testing archive attacks (ZIP slip, bombs, symlinks, duplicates).
 */
export async function extractGitHubZipArchive(
  archiveBytes: Uint8Array,
  options: {
    subdirectory?: string;
    signal?: AbortSignal;
    onProgress?: (event: ImportProgressEvent) => void;
  } = {},
): Promise<{
  files: ProjectFile[];
  warnings: PublicGitHubImportWarning[];
  skippedGroups: Array<{ name: string; count: number }>;
  extractedBytes: number;
  lfsPointers: string[];
  submodules: string[];
}> {
  if (options.signal?.aborted) {
    throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
  }

  if (archiveBytes.byteLength > PUBLIC_GITHUB_MAX_ARCHIVE_BYTES) {
    throw new PublicGitHubImportError(
      `Archive exceeds ${(PUBLIC_GITHUB_MAX_ARCHIVE_BYTES / 1024 / 1024).toFixed(0)} MB safety limit.`,
      { code: 'OVERSIZED_REPO' },
    );
  }

  if (!hasZipMagicHeader(archiveBytes)) {
    throw new PublicGitHubImportError('Downloaded payload is not a valid ZIP archive.', {
      code: 'UPSTREAM_ERROR',
    });
  }

  const { default: JSZip } = await loadJSZip();
  const zip = await JSZip.loadAsync(archiveBytes);
  if (options.signal?.aborted) {
    throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
  }

  const rawEntries = Object.entries(zip.files);
  if (rawEntries.length > PUBLIC_GITHUB_MAX_RAW_ENTRIES) {
    throw new PublicGitHubImportError(
      `Archive contains ${rawEntries.length} entries, exceeding the ${PUBLIC_GITHUB_MAX_RAW_ENTRIES} entry safety limit.`,
      { code: 'ARCHIVE_BOMB' },
    );
  }

  const warnings: PublicGitHubImportWarning[] = [];
  const skippedCounts = new Map<string, number>();
  const bumpSkip = (name: string) => skippedCounts.set(name, (skippedCounts.get(name) ?? 0) + 1);

  const fileEntries: Array<{ rawPath: string; entry: import('jszip').JSZipObject }> = [];
  const allDirPaths: string[] = [];

  for (const [rawPath, entry] of rawEntries) {
    const originalEntryPath =
      (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName || rawPath;
    if (isUnsafePath(originalEntryPath) || isUnsafePath(rawPath)) {
      warnings.push({
        code: 'PATH_TRAVERSAL',
        file: originalEntryPath,
        message: `Blocked unsafe path "${originalEntryPath}" in archive.`,
      });
      continue;
    }
    if (entry.dir) {
      allDirPaths.push(rawPath.replace(/\/+$/, ''));
      continue;
    }
    if (isSymlinkZipEntry(entry as unknown as { unixPermissions?: number })) {
      warnings.push({
        code: 'SYMLINK_SKIPPED',
        file: rawPath,
        message: `Skipped symbolic link "${rawPath}" for workspace security.`,
      });
      continue;
    }
    fileEntries.push({ rawPath, entry });
  }

  // Strip GitHub's wrapper folder (<owner>-<repo>-<sha>/)
  const rawPaths = fileEntries.map((f) => f.rawPath);
  const strippedPaths = stripSingleTopLevelArchiveDir(rawPaths);
  const subdir = (options.subdirectory || '').replace(/^\/+|\/+$/g, '');

  const files: ProjectFile[] = [];
  const seenLowerPaths = new Set<string>();
  const lfsPointers: string[] = [];
  const submodules: string[] = [];
  let extractedBytes = 0;

  for (let i = 0; i < fileEntries.length; i += 1) {
    if (options.signal?.aborted) {
      throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
    }

    const { entry } = fileEntries[i];
    const cleanRepoPath = normalizePath(strippedPaths[i]);
    if (isUnsafePath(cleanRepoPath)) {
      warnings.push({
        code: 'PATH_TRAVERSAL',
        file: cleanRepoPath,
        message: `Blocked unsafe normalized path "${cleanRepoPath}".`,
      });
      continue;
    }

    // Apply subdirectory scoping if requested
    let scopedPath = cleanRepoPath;
    if (subdir) {
      if (cleanRepoPath === subdir) {
        scopedPath = cleanRepoPath.split('/').pop() || cleanRepoPath;
      } else if (cleanRepoPath.startsWith(`${subdir}/`)) {
        scopedPath = cleanRepoPath.slice(subdir.length + 1);
      } else {
        continue;
      }
    }

    const skipCheck = shouldSkipRepoPath(scopedPath);
    if (skipCheck.skip) {
      bumpSkip(skipCheck.reason || 'ignored');
      continue;
    }

    const lowerKey = scopedPath.toLowerCase();
    if (seenLowerPaths.has(lowerKey)) {
      warnings.push({
        code: 'DUPLICATE_PATH',
        file: scopedPath,
        message: `Skipped duplicate or case-conflicting path "${scopedPath}".`,
      });
      continue;
    }
    seenLowerPaths.add(lowerKey);

    if (files.length >= PUBLIC_GITHUB_MAX_IMPORT_FILES) {
      warnings.push({
        code: 'ENTRY_LIMIT',
        file: scopedPath,
        message: `Import reached ${PUBLIC_GITHUB_MAX_IMPORT_FILES} files limit; remaining files were omitted.`,
      });
      break;
    }

    // Pre-check uncompressed size metadata before inflating to bound allocation
    const metaSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
    if (typeof metaSize === 'number' && metaSize > PUBLIC_GITHUB_MAX_FILE_BYTES) {
      warnings.push({
        code: 'OVERSIZED_FILE',
        file: scopedPath,
        message: `Skipped "${scopedPath}" (${(metaSize / 1024 / 1024).toFixed(1)} MB exceeds 2 MB per-file cap).`,
      });
      continue;
    }
    if (
      typeof metaSize === 'number' &&
      metaSize >= 0 &&
      extractedBytes + metaSize > PUBLIC_GITHUB_MAX_EXTRACTED_BYTES
    ) {
      throw new PublicGitHubImportError(
        `Extracted repository exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit (possible archive bomb).`,
        { code: 'ARCHIVE_BOMB' },
      );
    }

    let bytes: Uint8Array;
    try {
      const remainingBudget = PUBLIC_GITHUB_MAX_EXTRACTED_BYTES - extractedBytes;
      if (remainingBudget <= 0) {
        throw new PublicGitHubImportError(
          `Extracted repository exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit (possible archive bomb).`,
          { code: 'ARCHIVE_BOMB' },
        );
      }
      bytes = await readZipEntryBytesBounded(entry, PUBLIC_GITHUB_MAX_FILE_BYTES, remainingBudget);
    } catch (err) {
      if (err instanceof PublicGitHubImportError) throw err;
      if (err instanceof Error && err.message === 'ENTRY_EXCEEDS_FILE_CAP') {
        warnings.push({
          code: 'OVERSIZED_FILE',
          file: scopedPath,
          message: `Skipped "${scopedPath}" (exceeds 2 MB per-file cap).`,
        });
        continue;
      }
      throw err;
    }

    extractedBytes += bytes.byteLength;
    if (extractedBytes > PUBLIC_GITHUB_MAX_EXTRACTED_BYTES) {
      throw new PublicGitHubImportError(
        `Extracted repository exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit (possible archive bomb).`,
        { code: 'ARCHIVE_BOMB' },
      );
    }

    if (bytes.byteLength > PUBLIC_GITHUB_MAX_FILE_BYTES) {
      warnings.push({
        code: 'OVERSIZED_FILE',
        file: scopedPath,
        message: `Skipped "${scopedPath}" (${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB exceeds 2 MB per-file cap).`,
      });
      continue;
    }

    const { file, isLfs } = decodeArchiveBytesToProjectFile(scopedPath, bytes);
    if (isLfs) {
      lfsPointers.push(scopedPath);
      warnings.push({
        code: 'GIT_LFS_POINTER',
        file: scopedPath,
        message: `"${scopedPath}" is a Git LFS pointer; actual LFS binary content is unavailable in snapshot import.`,
      });
    }

    if (scopedPath.toLowerCase() === '.gitmodules' && file.encoding === 'utf-8') {
      for (const smPath of parseGitmodulesPaths(file.content)) {
        if (!submodules.includes(smPath)) {
          submodules.push(smPath);
        }
      }
    }

    if (/^\.env(\..+)?$/i.test(scopedPath.split('/').pop() || '') && !/example|sample|template/i.test(scopedPath)) {
      warnings.push({
        code: 'ENV_LOCAL_ONLY',
        file: scopedPath,
        message: `"${scopedPath}" will remain in local browser storage only.`,
      });
    }

    files.push(file);
    if (files.length % 25 === 0 || i === fileEntries.length - 1) {
      options.onProgress?.({
        stage: 'extracting',
        message: `Extracted ${files.length} files...`,
        percent: Math.round(((i + 1) / Math.max(1, fileEntries.length)) * 100),
        loadedFiles: files.length,
        totalFiles: fileEntries.length,
      });
    }
  }

  for (const smPath of submodules) {
    warnings.push({
      code: 'GIT_SUBMODULE',
      file: smPath,
      message: `Git submodule "${smPath}" is referenced in .gitmodules; submodule contents are not included in snapshot imports.`,
    });
  }

  return {
    files,
    warnings,
    skippedGroups: [...skippedCounts.entries()].map(([name, count]) => ({ name, count })),
    extractedBytes,
    lfsPointers,
    submodules,
  };
}

async function fetchArchiveViaRelay(
  repoInfo: PublicGitHubRepoInfo,
  fetchFn: FetchLike,
  signal?: AbortSignal,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; fallbackToTree: boolean; error?: PublicGitHubImportError }> {
  const params = new URLSearchParams({
    githubArchive: '1',
    owner: repoInfo.owner,
    repo: repoInfo.repo,
    ref: repoInfo.commitSha || repoInfo.selectedRef,
  });
  const url = `${ARCHIVE_RELAY_BASE}?${params.toString()}`;

  let response: Response;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      url,
      {
        method: 'GET',
        cache: 'no-store',
      },
      signal,
      DEFAULT_ARCHIVE_RELAY_TIMEOUT_MS,
    );
    response = res.response;
  } catch (err) {
    if (signal?.aborted || (!((err as { isRequestTimeout?: boolean })?.isRequestTimeout) && isAbortError(err))) {
      return {
        ok: false,
        fallbackToTree: false,
        error: new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' }),
      };
    }
    return { ok: false, fallbackToTree: true };
  }

  /*
   * A 404 here is the relay endpoint missing, not the repository missing.
   *
   * `inspectPublicGitHubRepo` has already resolved the repository and commit SHA
   * through the GitHub API before this runs, so a 404 from `/api/preview` means
   * the function is not mounted (local dev, a preview build, or a deployment
   * without the function) rather than a bad repo. Falling back to the tree+raw
   * path is what makes import work in those environments; a genuinely missing
   * repository still fails there with NOT_FOUND_OR_PRIVATE.
   */
  if (response.status === 404) {
    return { ok: false, fallbackToTree: true };
  }

  if (response.status === 429) {
    return { ok: false, fallbackToTree: true };
  }

  // Fallback to browser tree+raw when relay hits serverless body size cap (413) or isn't mounted (404/5xx)
  if (!response.ok) {
    return { ok: false, fallbackToTree: true };
  }

  const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
  if (!contentType.includes('zip') && !contentType.includes('octet-stream')) {
    return { ok: false, fallbackToTree: true };
  }

  const arr = await response.arrayBuffer();
  const bytes = new Uint8Array(arr);
  if (!hasZipMagicHeader(bytes)) {
    return { ok: false, fallbackToTree: true };
  }

  return { ok: true, bytes };
}

interface GitTreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  size?: number;
  sha: string;
}

async function fetchViaTreeAndRaw(
  repoInfo: PublicGitHubRepoInfo,
  options: {
    fetchFn: FetchLike;
    signal?: AbortSignal;
    onProgress?: (event: ImportProgressEvent) => void;
  },
): Promise<{
  files: ProjectFile[];
  warnings: PublicGitHubImportWarning[];
  skippedGroups: Array<{ name: string; count: number }>;
  extractedBytes: number;
  lfsPointers: string[];
  submodules: string[];
}> {
  const { fetchFn, signal, onProgress } = options;
  const warnings: PublicGitHubImportWarning[] = [];
  const skippedCounts = new Map<string, number>();
  const bumpSkip = (name: string) => skippedCounts.set(name, (skippedCounts.get(name) ?? 0) + 1);

  const subdir = repoInfo.subdirectory ? repoInfo.subdirectory.replace(/^\/+|\/+$/g, '') : '';
  const treeUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/git/trees/${encodeURIComponent(repoInfo.commitSha)}?recursive=1`;
  let treeResp = await readGitHubJson<{ tree?: GitTreeItem[]; truncated?: boolean }>(
    treeUrl,
    fetchFn,
    signal,
    'fetch repository file tree',
  );

  let effectivePrefix = '';
  let items = Array.isArray(treeResp.tree) ? treeResp.tree : [];

  // Monorepo truncation recovery: if recursive root tree was truncated and a subdirectory
  // is targeted, walk non-recursive subtrees down to `subdir` and query only that subtree.
  if (treeResp.truncated && subdir) {
    try {
      let currentTreeSha = repoInfo.commitSha;
      const segments = subdir.split('/').filter(Boolean);
      let resolvedSubtreeSha: string | null = null;
      for (let s = 0; s < segments.length; s += 1) {
        const seg = segments[s];
        const segTreeUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/git/trees/${encodeURIComponent(currentTreeSha)}`;
        const segResp = await readGitHubJson<{ tree?: GitTreeItem[] }>(
          segTreeUrl,
          fetchFn,
          signal,
          `resolve monorepo directory "${seg}"`,
        );
        const match = (segResp.tree || []).find((entry) => entry.path === seg && entry.type === 'tree');
        if (!match) {
          resolvedSubtreeSha = null;
          break;
        }
        currentTreeSha = match.sha;
        if (s === segments.length - 1) {
          resolvedSubtreeSha = match.sha;
        }
      }
      if (resolvedSubtreeSha) {
        const subTreeUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/git/trees/${encodeURIComponent(resolvedSubtreeSha)}?recursive=1`;
        const subTreeResp = await readGitHubJson<{ tree?: GitTreeItem[]; truncated?: boolean }>(
          subTreeUrl,
          fetchFn,
          signal,
          'fetch monorepo subdirectory tree',
        );
        if (Array.isArray(subTreeResp.tree) && subTreeResp.tree.length > 0) {
          treeResp = subTreeResp;
          items = subTreeResp.tree;
          effectivePrefix = `${subdir}/`;
        }
      }
    } catch (err) {
      if (err instanceof PublicGitHubImportError && (err.code === 'CANCELLED' || err.code === 'RATE_LIMITED')) {
        throw err;
      }
      // Fall back to truncated root tree if subtree walk fails
    }
  }

  if (treeResp.truncated) {
    warnings.push({
      code: 'TRUNCATED_TREE',
      message: 'GitHub truncated the repository tree listing due to repository size; some deeply nested files may be missing.',
    });
  }

  const candidateBlobs: Array<{ repoPath: string; scopedPath: string; size?: number }> = [];
  const seenLower = new Set<string>();
  const submodules: string[] = [];

  for (const item of items) {
    if (!item?.path || isUnsafePath(item.path)) {
      if (item?.path) {
        warnings.push({
          code: 'PATH_TRAVERSAL',
          file: item.path,
          message: `Blocked unsafe path "${item.path}" in repository tree.`,
        });
      }
      continue;
    }

    const cleanRepoPath = normalizePath(`${effectivePrefix}${item.path}`);

    let scopedPath = cleanRepoPath;
    if (subdir) {
      if (cleanRepoPath === subdir) {
        scopedPath = cleanRepoPath.split('/').pop() || cleanRepoPath;
      } else if (cleanRepoPath.startsWith(`${subdir}/`)) {
        scopedPath = cleanRepoPath.slice(subdir.length + 1);
      } else {
        continue;
      }
    }

    if (item.type === 'commit' || item.mode === '160000') {
      submodules.push(scopedPath);
      warnings.push({
        code: 'GIT_SUBMODULE',
        file: scopedPath,
        message: `Git submodule "${scopedPath}" cannot be fetched in snapshot imports.`,
      });
      continue;
    }

    if (item.type !== 'blob') continue;

    if (item.mode === '120000') {
      warnings.push({
        code: 'SYMLINK_SKIPPED',
        file: scopedPath,
        message: `Skipped symbolic link "${scopedPath}" for workspace security.`,
      });
      continue;
    }

    const skipCheck = shouldSkipRepoPath(scopedPath);
    if (skipCheck.skip) {
      bumpSkip(skipCheck.reason || 'ignored');
      continue;
    }

    const lowerKey = scopedPath.toLowerCase();
    if (seenLower.has(lowerKey)) {
      warnings.push({
        code: 'DUPLICATE_PATH',
        file: scopedPath,
        message: `Skipped duplicate or case-conflicting path "${scopedPath}".`,
      });
      continue;
    }
    seenLower.add(lowerKey);

    if (typeof item.size === 'number' && item.size > PUBLIC_GITHUB_MAX_FILE_BYTES) {
      warnings.push({
        code: 'OVERSIZED_FILE',
        file: scopedPath,
        message: `Skipped "${scopedPath}" (${(item.size / 1024 / 1024).toFixed(1)} MB exceeds 2 MB per-file cap).`,
      });
      continue;
    }

    if (candidateBlobs.length >= PUBLIC_GITHUB_MAX_IMPORT_FILES) {
      warnings.push({
        code: 'ENTRY_LIMIT',
        file: scopedPath,
        message: `Import reached ${PUBLIC_GITHUB_MAX_IMPORT_FILES} files limit; remaining files were omitted.`,
      });
      break;
    }

    candidateBlobs.push({ repoPath: cleanRepoPath, scopedPath, size: item.size });
  }

  const files: ProjectFile[] = [];
  const lfsPointers: string[] = [];
  let extractedBytes = 0;
  let nextIndex = 0;
  let completed = 0;

  const worker = async () => {
    while (nextIndex < candidateBlobs.length) {
      if (signal?.aborted) {
        throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
      }
      const idx = nextIndex;
      nextIndex += 1;
      const target = candidateBlobs[idx];
      const encodedPath = target.repoPath.split('/').map((s) => encodeURIComponent(s)).join('/');
      const rawUrl = `${GITHUB_RAW_BASE}/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/${encodeURIComponent(repoInfo.commitSha)}/${encodedPath}`;

      let res: Response | null = null;
      let lastFetchErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const fetched = await fetchWithTimeout(
            fetchFn,
            rawUrl,
            { method: 'GET', cache: 'no-store' },
            signal,
            DEFAULT_GITHUB_RAW_TIMEOUT_MS,
          );
          res = fetched.response;
          if (res.status < 500) break;
        } catch (err) {
          lastFetchErr = err;
          if (signal?.aborted || (!((err as { isRequestTimeout?: boolean })?.isRequestTimeout) && isAbortError(err))) {
            throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
          }
        }
      }

      if (!res) {
        completed += 1;
        warnings.push({
          code: 'PARTIAL_FILE_SKIPPED',
          file: target.scopedPath,
          message: `Skipped "${target.scopedPath}" (${lastFetchErr instanceof Error ? lastFetchErr.message : 'network timeout'}).`,
        });
        onProgress?.({
          stage: 'downloading',
          message: `Downloading files (${completed}/${candidateBlobs.length})...`,
          percent: Math.round((completed / Math.max(1, candidateBlobs.length)) * 100),
          loadedFiles: completed,
          totalFiles: candidateBlobs.length,
        });
        continue;
      }

      if (!res.ok) {
        if (res.status === 429) {
          throw new PublicGitHubImportError('GitHub raw content rate limit reached.', {
            code: 'RATE_LIMITED',
            status: 429,
            retryable: true,
          });
        }
        completed += 1;
        warnings.push({
          code: 'PARTIAL_FILE_SKIPPED',
          file: target.scopedPath,
          message: `Skipped "${target.scopedPath}" (HTTP ${res.status}).`,
        });
        onProgress?.({
          stage: 'downloading',
          message: `Downloading files (${completed}/${candidateBlobs.length})...`,
          percent: Math.round((completed / Math.max(1, candidateBlobs.length)) * 100),
          loadedFiles: completed,
          totalFiles: candidateBlobs.length,
        });
        continue;
      }

      const buf = new Uint8Array(await res.arrayBuffer());
      extractedBytes += buf.byteLength;
      if (extractedBytes > PUBLIC_GITHUB_MAX_EXTRACTED_BYTES) {
        throw new PublicGitHubImportError(
          `Repository content exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit.`,
          { code: 'OVERSIZED_REPO' },
        );
      }
      if (buf.byteLength > PUBLIC_GITHUB_MAX_FILE_BYTES) {
        completed += 1;
        warnings.push({
          code: 'OVERSIZED_FILE',
          file: target.scopedPath,
          message: `Skipped "${target.scopedPath}" (${(buf.byteLength / 1024 / 1024).toFixed(1)} MB exceeds 2 MB cap).`,
        });
        onProgress?.({
          stage: 'downloading',
          message: `Downloading files (${completed}/${candidateBlobs.length})...`,
          percent: Math.round((completed / Math.max(1, candidateBlobs.length)) * 100),
          loadedFiles: completed,
          totalFiles: candidateBlobs.length,
        });
        continue;
      }

      const { file, isLfs } = decodeArchiveBytesToProjectFile(target.scopedPath, buf);
      if (isLfs) {
        lfsPointers.push(target.scopedPath);
        warnings.push({
          code: 'GIT_LFS_POINTER',
          file: target.scopedPath,
          message: `"${target.scopedPath}" is a Git LFS pointer; actual LFS binary content is unavailable in snapshot import.`,
        });
      }

      if (
        /^\.env(\..+)?$/i.test(target.scopedPath.split('/').pop() || '') &&
        !/example|sample|template/i.test(target.scopedPath)
      ) {
        warnings.push({
          code: 'ENV_LOCAL_ONLY',
          file: target.scopedPath,
          message: `"${target.scopedPath}" will remain in local browser storage only.`,
        });
      }

      files.push(file);
      completed += 1;
      onProgress?.({
        stage: 'downloading',
        message: `Downloading files (${completed}/${candidateBlobs.length})...`,
        percent: Math.round((completed / Math.max(1, candidateBlobs.length)) * 100),
        loadedFiles: completed,
        totalFiles: candidateBlobs.length,
      });
    }
  };

  const workerCount = Math.min(RAW_FETCH_CONCURRENCY, Math.max(1, candidateBlobs.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    files,
    warnings,
    skippedGroups: [...skippedCounts.entries()].map(([name, count]) => ({ name, count })),
    extractedBytes,
    lfsPointers,
    submodules,
  };
}

/**
 * Full public GitHub snapshot import pipeline:
 * 1. Parses and validates the URL.
 * 2. Inspects repository metadata, branch/tag/commit ref, and subdirectory.
 * 3. Downloads source snapshot (archive relay first; justified tree+raw fallback).
 * 4. Extracts & validates files securely in memory without executing any scripts.
 * 5. Detects framework, package manager, startup commands, and lifecycle hooks.
 */
export async function importPublicGitHubRepository(
  rawUrlOrInfo: string | PublicGitHubRepoInfo,
  options: {
    refOverride?: string;
    subdirectoryOverride?: string;
    projectNameOverride?: string;
    fetchFn?: FetchLike;
    signal?: AbortSignal;
    onProgress?: (event: ImportProgressEvent) => void;
  } = {},
): Promise<PublicGitHubImportResult> {
  const fetchFn = options.fetchFn ?? getDefaultFetch();
  const { signal, onProgress } = options;

  onProgress?.({
    stage: 'resolving',
    message: 'Resolving GitHub repository metadata and ref...',
    percent: 10,
  });

  const repoInfo =
    typeof rawUrlOrInfo === 'string'
      ? await inspectPublicGitHubRepo(rawUrlOrInfo, {
          refOverride: options.refOverride,
          subdirectoryOverride: options.subdirectoryOverride,
          fetchFn,
          signal,
        })
      : rawUrlOrInfo;

  if (signal?.aborted) {
    throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
  }

  /*
   * Empty repository (no commits yet): there is nothing to download, so skip the
   * archive/tree fetch entirely and hand back an empty, fully editable workspace.
   * Detection and command inspection still run on the empty file set so the UI
   * shows the honest "nothing to run" state rather than guessing.
   */
  if (repoInfo.isEmpty) {
    const emptyFiles: ProjectFile[] = [];
    const emptyDetection = detectProject([]);
    const emptyCommandInfo = detectProjectCommands(emptyFiles);
    const emptyLifecycleHooks = inspectPackageLifecycleHooks(emptyFiles);
    const emptyWarnings: PublicGitHubImportWarning[] = [
      {
        code: 'EMPTY_REPO',
        message: `"${repoInfo.fullName}" has no commits yet. Opened as an empty workspace — add files here, then push your first commit from GitHub.`,
      },
    ];
    onProgress?.({
      stage: 'inspecting',
      message: 'Empty repository ready as an editable workspace.',
      percent: 100,
    });
    return {
      repoInfo,
      projectName: options.projectNameOverride?.trim() || repoInfo.repo,
      projectType: 'plain',
      entry: undefined,
      files: emptyFiles,
      detection: emptyDetection,
      commandInfo: emptyCommandInfo,
      lifecycleHooks: emptyLifecycleHooks,
      executionConfigHash: computeExecutionConfigHash(emptyFiles),
      warnings: emptyWarnings,
      missingFiles: [],
      isIncomplete: false,
      skippedGroups: [],
      retrievalMethod: 'empty',
      importKind: 'public-snapshot',
      extractedBytes: 0,
      lfsPointers: [],
      submodules: [],
    };
  }

  const preferTargetedTree =
    Boolean(repoInfo.subdirectory) && repoInfo.sizeKB > SUBDIR_TREE_PREFERENCE_KB;

  let extracted: {
    files: ProjectFile[];
    warnings: PublicGitHubImportWarning[];
    skippedGroups: Array<{ name: string; count: number }>;
    extractedBytes: number;
    lfsPointers: string[];
    submodules: string[];
  };
  let retrievalMethod: 'archive' | 'tree-raw' = 'archive';
  let archiveBytesLen: number | undefined;

  if (!preferTargetedTree) {
    onProgress?.({
      stage: 'downloading',
      message: `Downloading snapshot archive for ${repoInfo.fullName} (${repoInfo.selectedRef})...`,
      percent: 35,
    });
    const archiveOutcome = await fetchArchiveViaRelay(repoInfo, fetchFn, signal);
    if (archiveOutcome.ok) {
      archiveBytesLen = archiveOutcome.bytes.byteLength;
      onProgress?.({
        stage: 'extracting',
        message: 'Validating and extracting repository files...',
        percent: 65,
      });
      extracted = await extractGitHubZipArchive(archiveOutcome.bytes, {
        subdirectory: repoInfo.subdirectory,
        signal,
        onProgress,
      });
      retrievalMethod = 'archive';
    } else if (!archiveOutcome.fallbackToTree && archiveOutcome.error) {
      throw archiveOutcome.error;
    } else {
      onProgress?.({
        stage: 'downloading',
        message: 'Fetching repository tree and raw files...',
        percent: 40,
      });
      extracted = await fetchViaTreeAndRaw(repoInfo, { fetchFn, signal, onProgress });
      retrievalMethod = 'tree-raw';
    }
  } else {
    onProgress?.({
      stage: 'downloading',
      message: `Fetching subdirectory "${repoInfo.subdirectory}" files...`,
      percent: 40,
    });
    extracted = await fetchViaTreeAndRaw(repoInfo, { fetchFn, signal, onProgress });
    retrievalMethod = 'tree-raw';
  }

  if (extracted.files.length === 0) {
    throw new PublicGitHubImportError(
      repoInfo.subdirectory
        ? `No importable files found under subdirectory "${repoInfo.subdirectory}".`
        : 'No importable files found in this repository snapshot.',
      { code: 'EMPTY_RESULT' },
    );
  }

  onProgress?.({
    stage: 'inspecting',
    message: 'Detecting framework, dependencies, and execution trust hooks...',
    percent: 90,
  });

  const warnings = [...extracted.warnings];
  if (repoInfo.blobFileNotice) {
    warnings.push({
      code: 'BLOB_PARENT_SCOPE',
      message: repoInfo.blobFileNotice,
    });
  }

  const manifestEntries: ManifestEntry[] = extracted.files.map((f) => ({
    path: f.path,
    content: f.encoding === 'base64' ? undefined : f.content,
  }));

  const detection = detectProject(manifestEntries);
  const commandInfo = detectProjectCommands(extracted.files);
  const lifecycleHooks = inspectPackageLifecycleHooks(extracted.files);
  const executionConfigHash = computeExecutionConfigHash(extracted.files);

  const hasRootPkg = extracted.files.some((f) => f.path.toLowerCase() === 'package.json');
  const nestedPkgs = extracted.files.filter(
    (f) => f.path.toLowerCase() !== 'package.json' && f.path.toLowerCase().endsWith('/package.json'),
  );
  if (!hasRootPkg && nestedPkgs.length > 0) {
    const firstNestedDir = nestedPkgs[0].path.slice(0, -'/package.json'.length);
    warnings.push({
      code: 'MONOREPO_NESTED',
      message: `No root package.json found; detected nested workspace package(s) such as "${firstNestedDir}". You can edit all files or import /tree/${repoInfo.selectedRef}/${firstNestedDir} directly to run it.`,
    });
  }

  const projectType: ProjectType =
    detection.kind === 'react' ? 'react' : detection.kind === 'vue' ? 'vue' : 'plain';

  const defaultName = repoInfo.subdirectory
    ? `${repoInfo.repo}-${repoInfo.subdirectory.split('/').pop() || 'subdir'}`
    : repoInfo.repo;

  onProgress?.({
    stage: 'inspecting',
    message: 'Repository snapshot ready for review.',
    percent: 100,
  });

  const { missingFiles, isIncomplete } = summarizeIncompleteImport(warnings);

  return {
    repoInfo,
    projectName: options.projectNameOverride?.trim() || defaultName,
    projectType,
    entry: detection.entry,
    files: extracted.files,
    detection,
    commandInfo,
    lifecycleHooks,
    executionConfigHash,
    warnings,
    missingFiles,
    isIncomplete,
    skippedGroups: extracted.skippedGroups,
    retrievalMethod,
    importKind: 'public-snapshot',
    archiveBytes: archiveBytesLen,
    extractedBytes: extracted.extractedBytes,
    lfsPointers: extracted.lfsPointers,
    submodules: extracted.submodules,
  };
}

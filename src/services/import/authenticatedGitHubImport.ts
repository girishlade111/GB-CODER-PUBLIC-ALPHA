/**
 * Authenticated GitHub Repository Import Engine (Phase 11).
 *
 * Imports public, private, and organization GitHub repositories for authenticated
 * users (GitHub App proxy or Personal Access Token):
 * - Supports branch, tag, commit SHA, and monorepo subdirectory selection.
 * - Reuses Phase 09 archive extraction, path traversal, symlink, archive bomb,
 *   actual decompressed-size limits, binary preservation, and trust inspection.
 * - Never routes private tokens or private repos through `/api/preview`.
 * - Distinguishes source snapshot imports (`authenticated-snapshot`) from full
 *   Git clones with remote tracking (`authenticated-clone`).
 * - Keeps all imported repositories untrusted until explicit user execution consent.
 * - Keeps private imports local and private by default.
 */

import * as git from 'isomorphic-git';
import {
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
  runtimeTrustRegistry,
  type LifecycleHookInspection,
} from '../webcontainer/runtimeTrust';
import {
  createProject,
  type EditorStyle,
  type ProjectRecord,
} from '../projects/projectDatabase';
import { createCloudProject } from '../projects/cloudProjectService';
import { buildNonCollidingImportName } from './directGitHubFlow';
import {
  decodeArchiveBytesToProjectFile,
  encodeRefSegments,
  extractGitHubZipArchive,
  hasZipMagicHeader,
  isUnsafePath,
  PUBLIC_GITHUB_MAX_EXTRACTED_BYTES,
  PUBLIC_GITHUB_MAX_FILE_BYTES,
  PUBLIC_GITHUB_MAX_IMPORT_FILES,
  PUBLIC_GITHUB_MAX_REPO_KB,
  PublicGitHubImportError,
  shouldSkipRepoPath,
  SUBDIR_TREE_PREFERENCE_KB,
  type ImportProgressEvent,
  type PublicGitHubImportWarning,
} from './publicGitHubImport';
import {
  GitHubBrowserError,
  performAuthenticatedGitHubFetch,
  performAuthenticatedGitHubJson,
  type GitHubBrowserAuth,
  type GitHubBrowserRepoItem,
} from './githubBrowserService';
import {
  ensureDir,
  getFS,
  getGitAuthor,
  getProjectDir,
  setBranchRef,
  setRemoteTrackingRef,
  syncWorkingTree,
  writeRemoteCommitObjects,
} from '../git/gitEngineService';
import { setRemoteConfig } from '../git/gitRemoteService';
import type { RemoteCommitPayload } from '../../types/git';

const BLOB_FETCH_CONCURRENCY = 6;

export type AuthenticatedImportMode = 'snapshot' | 'clone';
export type AuthenticatedRefKind = 'branch' | 'tag' | 'commit';

export interface AuthenticatedGitHubRepoSummary {
  id: number;
  owner: string;
  repo: string;
  fullName: string;
  canonicalRepoUrl: string;
  description: string | null;
  defaultBranch: string;
  selectedRef: string;
  refKind: AuthenticatedRefKind;
  commitSha: string;
  subdirectory: string;
  sizeKB: number;
  isPrivate: boolean;
  isArchived: boolean;
  language: string | null;
  licenseName: string | null;
  canPush: boolean;
}

export interface AuthenticatedGitHubImportResult {
  repoInfo: AuthenticatedGitHubRepoSummary;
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
  retrievalMethod: 'app-archive' | 'git-tree-blobs';
  importKind: 'authenticated-snapshot' | 'authenticated-clone';
  archiveBytes?: number;
  extractedBytes: number;
  lfsPointers: string[];
  submodules: string[];
  remoteCommits: RemoteCommitPayload[];
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

interface GitTreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  size?: number;
  sha: string;
}

async function fetchAuthenticatedZipArchive(
  auth: GitHubBrowserAuth,
  repoInfo: AuthenticatedGitHubRepoSummary,
  options: { fetchFn?: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; fallbackToTree: boolean }> {
  if (auth.mode !== 'github-app') {
    // PAT mode uses CORS-safe api.github.com git/trees + git/blobs directly instead of
    // codeload.github.com redirects, and never sends PATs to /api/preview.
    return { ok: false, fallbackToTree: true };
  }

  const refTarget = repoInfo.commitSha || repoInfo.selectedRef;
  const path = `/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/zipball/${encodeRefSegments(refTarget)}`;

  try {
    const res = await performAuthenticatedGitHubFetch(auth, path, {
      fetchFn: options.fetchFn,
      signal: options.signal,
      accept: 'application/vnd.github+json',
      context: 'download repository archive',
    });

    const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
    if (!contentType.includes('zip') && !contentType.includes('octet-stream')) {
      return { ok: false, fallbackToTree: true };
    }

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!hasZipMagicHeader(bytes)) {
      return { ok: false, fallbackToTree: true };
    }
    return { ok: true, bytes };
  } catch (err) {
    if (err instanceof GitHubBrowserError) {
      if (
        err.code === 'CANCELLED' ||
        err.code === 'REVOKED_OR_EXPIRED' ||
        err.code === 'SSO_REQUIRED' ||
        err.code === 'ORG_RESTRICTED' ||
        err.code === 'INSTALLATION_EXPIRED' ||
        err.code === 'RATE_LIMITED'
      ) {
        throw err;
      }
    }
    if (options.signal?.aborted || isAbortError(err)) {
      throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
    }
    return { ok: false, fallbackToTree: true };
  }
}

async function fetchAuthenticatedTreeAndBlobs(
  auth: GitHubBrowserAuth,
  repoInfo: AuthenticatedGitHubRepoSummary,
  options: {
    fetchFn?: typeof fetch;
    signal?: AbortSignal;
    onProgress?: (event: ImportProgressEvent) => void;
  },
): Promise<{
  files: ProjectFile[];
  warnings: PublicGitHubImportWarning[];
  missingFiles: string[];
  isIncomplete: boolean;
  skippedGroups: Array<{ name: string; count: number }>;
  extractedBytes: number;
  lfsPointers: string[];
  submodules: string[];
}> {
  const { fetchFn, signal, onProgress } = options;
  const warnings: PublicGitHubImportWarning[] = [];
  const skippedCounts = new Map<string, number>();
  const bumpSkip = (name: string) => skippedCounts.set(name, (skippedCounts.get(name) ?? 0) + 1);

  const treePath = `/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/git/trees/${encodeURIComponent(repoInfo.commitSha)}?recursive=1`;
  const { data: treeResp } = await performAuthenticatedGitHubJson<{
    tree?: GitTreeItem[];
    truncated?: boolean;
  }>(auth, treePath, {
    fetchFn,
    signal,
    context: 'fetch repository file tree',
  });

  if (treeResp.truncated) {
    warnings.push({
      code: 'TRUNCATED_TREE',
      message:
        'GitHub truncated the repository tree listing due to repository size; some deeply nested files may be missing.',
    });
  }

  const subdir = repoInfo.subdirectory ? repoInfo.subdirectory.replace(/^\/+|\/+$/g, '') : '';
  const items = Array.isArray(treeResp.tree) ? treeResp.tree : [];

  const candidateBlobs: Array<{
    sha: string;
    repoPath: string;
    scopedPath: string;
    size?: number;
  }> = [];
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

    const cleanRepoPath = normalizePath(item.path);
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

    candidateBlobs.push({
      sha: item.sha,
      repoPath: cleanRepoPath,
      scopedPath,
      size: item.size,
    });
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

      const blobPath = `/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/git/blobs/${encodeURIComponent(target.sha)}`;
      let blobData: { content?: string; encoding?: string; size?: number };
      try {
        const res = await performAuthenticatedGitHubJson<{
          content?: string;
          encoding?: string;
          size?: number;
        }>(auth, blobPath, {
          fetchFn,
          signal,
          context: `fetch file ${target.scopedPath}`,
        });
        blobData = res.data;
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) {
          throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
        }
        if (
          err instanceof GitHubBrowserError &&
          (err.code === 'CANCELLED' ||
            err.code === 'REVOKED_OR_EXPIRED' ||
            err.code === 'SSO_REQUIRED' ||
            err.code === 'ORG_RESTRICTED' ||
            err.code === 'INSTALLATION_EXPIRED' ||
            err.code === 'RATE_LIMITED' ||
            err.code === 'PERMISSION_DENIED')
        ) {
          throw err;
        }
        warnings.push({
          code: 'PARTIAL_FILE_SKIPPED',
          file: target.scopedPath,
          message: `Skipped "${target.scopedPath}" after blob fetch failure (${err instanceof Error ? err.message : 'unknown error'}).`,
        });
        completed += 1;
        continue;
      }

      const bytes =
        blobData.encoding === 'base64' && typeof blobData.content === 'string'
          ? base64ToUint8Array(blobData.content)
          : new TextEncoder().encode(blobData.content || '');

      extractedBytes += bytes.byteLength;
      if (extractedBytes > PUBLIC_GITHUB_MAX_EXTRACTED_BYTES) {
        throw new PublicGitHubImportError(
          `Repository content exceeded ${(PUBLIC_GITHUB_MAX_EXTRACTED_BYTES / 1024 / 1024).toFixed(0)} MB safety limit.`,
          { code: 'OVERSIZED_REPO' },
        );
      }

      if (bytes.byteLength > PUBLIC_GITHUB_MAX_FILE_BYTES) {
        warnings.push({
          code: 'OVERSIZED_FILE',
          file: target.scopedPath,
          message: `Skipped "${target.scopedPath}" (${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB exceeds 2 MB cap).`,
        });
        continue;
      }

      const { file, isLfs } = decodeArchiveBytesToProjectFile(target.scopedPath, bytes);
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

  const workerCount = Math.min(BLOB_FETCH_CONCURRENCY, Math.max(1, candidateBlobs.length));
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
 * Full authenticated repository import pipeline (never executes any scripts).
 */
export async function importAuthenticatedGitHubRepository(params: {
  auth: GitHubBrowserAuth;
  repo: GitHubBrowserRepoItem | { owner: string; name: string; fullName: string; id?: number; defaultBranch?: string; private?: boolean; description?: string | null; language?: string | null; sizeKB?: number; canPush?: boolean };
  ref: string;
  refKind?: AuthenticatedRefKind;
  subdirectory?: string;
  importMode?: AuthenticatedImportMode;
  projectNameOverride?: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (event: ImportProgressEvent) => void;
}): Promise<AuthenticatedGitHubImportResult> {
  const {
    auth,
    repo,
    ref,
    refKind = 'branch',
    importMode = 'snapshot',
    fetchFn,
    signal,
    onProgress,
  } = params;

  const owner = repo.owner;
  const repoName = repo.name;
  const fullName = repo.fullName || `${owner}/${repoName}`;
  const cleanRef = ref.trim() || repo.defaultBranch || 'main';
  let cleanSubdir = (params.subdirectory || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();

  if (cleanSubdir) {
    cleanSubdir = normalizePath(cleanSubdir).replace(/^\/+|\/+$/g, '');
    if (isUnsafePath(cleanSubdir)) {
      throw new PublicGitHubImportError('Invalid subdirectory path.', { code: 'INVALID_URL' });
    }
  }

  onProgress?.({
    stage: 'resolving',
    message: `Authorizing and resolving ${fullName} (${cleanRef})...`,
    percent: 10,
  });

  // 1. Verify authorization and fetch live repository metadata
  const { data: repoMeta } = await performAuthenticatedGitHubJson<{
    id?: number;
    name?: string;
    full_name?: string;
    private?: boolean;
    archived?: boolean;
    description?: string | null;
    default_branch?: string;
    size?: number;
    language?: string | null;
    license?: { spdx_id?: string; name?: string } | null;
    permissions?: { admin?: boolean; push?: boolean; maintain?: boolean; pull?: boolean };
  }>(auth, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`, {
    fetchFn,
    signal,
    context: `verify access to ${fullName}`,
  });

  const sizeKB = Number(repoMeta.size ?? repo.sizeKB ?? 0);
  if (!cleanSubdir && sizeKB > PUBLIC_GITHUB_MAX_REPO_KB) {
    throw new PublicGitHubImportError(
      `Repository "${fullName}" is ${(sizeKB / 1024).toFixed(0)} MB, which exceeds the ${(PUBLIC_GITHUB_MAX_REPO_KB / 1024).toFixed(0)} MB browser import limit. Enter a subdirectory path to import a single package.`,
      { code: 'OVERSIZED_REPO' },
    );
  }

  // 2. Resolve exact commit SHA for the selected branch, tag, or commit
  const { data: commitMeta } = await performAuthenticatedGitHubJson<{ sha?: string }>(
    auth,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/commits/${encodeRefSegments(cleanRef)}`,
    {
      fetchFn,
      signal,
      context: `resolve ref "${cleanRef}"`,
    },
  );

  if (!commitMeta?.sha) {
    throw new PublicGitHubImportError(
      `Could not resolve ref "${cleanRef}" in "${fullName}".`,
      { code: 'INVALID_REF', status: 404 },
    );
  }

  const repoInfo: AuthenticatedGitHubRepoSummary = {
    id: Number(repoMeta.id ?? repo.id ?? 0),
    owner,
    repo: repoMeta.name || repoName,
    fullName: repoMeta.full_name || fullName,
    canonicalRepoUrl: `https://github.com/${owner}/${repoMeta.name || repoName}`,
    description: repoMeta.description ?? repo.description ?? null,
    defaultBranch: repoMeta.default_branch || repo.defaultBranch || 'main',
    selectedRef: cleanRef,
    refKind,
    commitSha: commitMeta.sha,
    subdirectory: cleanSubdir,
    sizeKB,
    isPrivate: Boolean(repoMeta.private ?? repo.private),
    isArchived: Boolean(repoMeta.archived),
    language: repoMeta.language ?? repo.language ?? null,
    licenseName: repoMeta.license?.spdx_id || repoMeta.license?.name || null,
    canPush: Boolean(
      repoMeta.permissions?.push ||
        repoMeta.permissions?.maintain ||
        repoMeta.permissions?.admin ||
        repo.canPush,
    ),
  };

  if (signal?.aborted) {
    throw new PublicGitHubImportError('GitHub import was cancelled.', { code: 'CANCELLED' });
  }

  const preferTargetedTree = Boolean(cleanSubdir) && sizeKB > SUBDIR_TREE_PREFERENCE_KB;
  let extracted: {
    files: ProjectFile[];
    warnings: PublicGitHubImportWarning[];
    skippedGroups: Array<{ name: string; count: number }>;
    extractedBytes: number;
    lfsPointers: string[];
    submodules: string[];
  };
  let retrievalMethod: 'app-archive' | 'git-tree-blobs' = 'git-tree-blobs';
  let archiveBytesLen: number | undefined;

  if (auth.mode === 'github-app' && !preferTargetedTree) {
    onProgress?.({
      stage: 'downloading',
      message: `Downloading authenticated archive for ${repoInfo.fullName} (${cleanRef})...`,
      percent: 35,
    });
    const archiveOutcome = await fetchAuthenticatedZipArchive(auth, repoInfo, { fetchFn, signal });
    if (archiveOutcome.ok) {
      archiveBytesLen = archiveOutcome.bytes.byteLength;
      onProgress?.({
        stage: 'extracting',
        message: 'Validating and extracting repository files...',
        percent: 65,
      });
      extracted = await extractGitHubZipArchive(archiveOutcome.bytes, {
        subdirectory: cleanSubdir || undefined,
        signal,
        onProgress,
      });
      retrievalMethod = 'app-archive';
    } else {
      onProgress?.({
        stage: 'downloading',
        message: 'Fetching authenticated Git tree and blobs...',
        percent: 40,
      });
      extracted = await fetchAuthenticatedTreeAndBlobs(auth, repoInfo, {
        fetchFn,
        signal,
        onProgress,
      });
      retrievalMethod = 'git-tree-blobs';
    }
  } else {
    onProgress?.({
      stage: 'downloading',
      message: cleanSubdir
        ? `Fetching subdirectory "${cleanSubdir}" files...`
        : `Fetching ${repoInfo.fullName} tree and blobs...`,
      percent: 40,
    });
    extracted = await fetchAuthenticatedTreeAndBlobs(auth, repoInfo, {
      fetchFn,
      signal,
      onProgress,
    });
    retrievalMethod = 'git-tree-blobs';
  }

  if (extracted.files.length === 0) {
    throw new PublicGitHubImportError(
      cleanSubdir
        ? `No importable files found under subdirectory "${cleanSubdir}".`
        : 'No importable files found in this repository.',
      { code: 'EMPTY_RESULT' },
    );
  }

  const effectiveImportKind: 'authenticated-snapshot' | 'authenticated-clone' =
    importMode === 'clone' && refKind === 'branch' && !cleanSubdir
      ? 'authenticated-clone'
      : 'authenticated-snapshot';

  let remoteCommits: RemoteCommitPayload[] = [];
  if (effectiveImportKind === 'authenticated-clone') {
    onProgress?.({
      stage: 'inspecting',
      message: 'Fetching branch commit history for Git clone...',
      percent: 84,
    });
    try {
      const { data: rawCommits } = await performAuthenticatedGitHubJson<
        Array<{
          sha: string;
          commit: {
            message: string;
            author: { name: string; email: string; date: string };
            committer?: { name: string; email: string; date: string };
            tree?: { sha: string };
          };
          parents?: Array<{ sha?: string } | string>;
        }>
      >(
        auth,
        `/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/commits?sha=${encodeURIComponent(cleanRef)}&per_page=30`,
        { fetchFn, signal, context: 'fetch commit history' },
      );

      if (Array.isArray(rawCommits)) {
        remoteCommits = rawCommits.map((item) => ({
          sha: item.sha,
          message: item.commit.message,
          author: item.commit.author,
          committer: item.commit.committer,
          treeSha: item.commit.tree?.sha,
          parents: (item.parents || [])
            .map((p) => (typeof p === 'string' ? p : p.sha || ''))
            .filter(Boolean),
        }));
      }
    } catch {
      // Non-fatal: clone can fall back to initial commit at resolved commitSha
    }
  }

  onProgress?.({
    stage: 'inspecting',
    message: 'Detecting framework, dependencies, and execution trust hooks...',
    percent: 92,
  });

  const warnings = [...extracted.warnings];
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
      message: `No root package.json found; detected nested package(s) such as "${firstNestedDir}". Set Subdirectory to "${firstNestedDir}" to scope and run that package directly.`,
    });
  }

  const projectType: ProjectType =
    detection.kind === 'react' ? 'react' : detection.kind === 'vue' ? 'vue' : 'plain';

  const defaultName = cleanSubdir
    ? `${repoInfo.repo}-${cleanSubdir.split('/').pop() || 'subdir'}`
    : repoInfo.repo;

  onProgress?.({
    stage: 'inspecting',
    message: 'Repository ready for trust review.',
    percent: 100,
  });

  const missingFiles = Array.from(
    new Set(
      warnings
        .filter(
          (w) =>
            w.code === 'PARTIAL_FILE_SKIPPED' ||
            w.code === 'OVERSIZED_FILE' ||
            w.code === 'GIT_LFS_POINTER' ||
            w.code === 'SUBMODULE_SKIPPED',
        )
        .map((w) => w.file)
        .filter((f): f is string => Boolean(f)),
    ),
  );
  const isIncomplete =
    missingFiles.length > 0 || warnings.some((w) => w.code === 'TRUNCATED_TREE');

  return {
    repoInfo,
    projectName: params.projectNameOverride?.trim() || defaultName,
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
    importKind: effectiveImportKind,
    archiveBytes: archiveBytesLen,
    extractedBytes: extracted.extractedBytes,
    lfsPointers: extracted.lfsPointers,
    submodules: extracted.submodules,
    remoteCommits,
  };
}

async function initializeClonedGitRepository(
  projectId: string,
  result: AuthenticatedGitHubImportResult,
): Promise<void> {
  const fs = getFS();
  const pfs = fs.promises;
  const projectDir = getProjectDir(projectId);
  const branch = result.repoInfo.selectedRef || result.repoInfo.defaultBranch || 'main';

  await ensureDir(pfs, projectDir);
  await git.init({ fs, dir: projectDir, defaultBranch: branch });
  await syncWorkingTree(projectId, result.files);

  for (const f of result.files) {
    await git.add({ fs, dir: projectDir, filepath: f.path });
  }

  if (result.remoteCommits.length > 0) {
    const shaMap = await writeRemoteCommitObjects(projectId, result.remoteCommits);
    const newestRemote = result.remoteCommits[0];
    const headSha = shaMap.get(newestRemote.sha) || newestRemote.sha;
    await setBranchRef(projectId, branch, headSha);
    await setRemoteTrackingRef(projectId, 'origin', branch, headSha);
  } else {
    const headSha = await git.commit({
      fs,
      dir: projectDir,
      message: `Initial clone from ${result.repoInfo.fullName}@${branch}`,
      author: getGitAuthor(),
    });
    await setRemoteTrackingRef(projectId, 'origin', branch, headSha);
  }

  // Never store credentials or tokens in remote config
  setRemoteConfig(projectId, {
    name: 'origin',
    url: `${result.repoInfo.canonicalRepoUrl}.git`,
  });
}

export interface FinalizeAuthenticatedImportParams {
  importResult: AuthenticatedGitHubImportResult;
  existingProjects: ProjectRecord[];
  projectNameOverride?: string;
  trustChoice: 'import_only' | 'trust_and_run';
  destination?: 'local' | 'cloud';
  isUserAuthenticated?: boolean;
  createProjectFn?: typeof createProject;
  createCloudProjectFn?: typeof createCloudProject;
}

/**
 * Persists an authenticated GitHub import locally in IndexedDB, initializes
 * Git remote tracking when `importKind === 'authenticated-clone'`, enforces
 * the untrusted-by-default runtime trust boundary, and keeps private imports
 * local and private by default.
 */
export async function finalizeAuthenticatedGitHubProject(
  params: FinalizeAuthenticatedImportParams,
): Promise<{ record: ProjectRecord; editorStyle: EditorStyle; cloudSaved: boolean }> {
  const {
    importResult,
    existingProjects,
    projectNameOverride,
    trustChoice,
    destination = 'local',
    isUserAuthenticated = false,
    createProjectFn = createProject,
    createCloudProjectFn = createCloudProject,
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
      provider: 'github',
      importKind: importResult.importKind,
      repoUrl: importResult.repoInfo.canonicalRepoUrl,
      repoFullName: importResult.repoInfo.fullName,
      repoOwner: importResult.repoInfo.owner,
      defaultBranch: importResult.repoInfo.defaultBranch,
      ref: importResult.repoInfo.selectedRef,
      commitSha: importResult.repoInfo.commitSha,
      subdirectory: importResult.repoInfo.subdirectory || undefined,
      isPrivate: importResult.repoInfo.isPrivate,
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

  if (importResult.importKind === 'authenticated-clone') {
    try {
      await initializeClonedGitRepository(created.id, importResult);
    } catch (gitErr) {
      console.warn('[AuthenticatedGitHubImport] Git clone initialization notice:', gitErr);
    }
  }

  let cloudSaved = false;
  if (destination === 'cloud' && isUserAuthenticated) {
    await createCloudProjectFn({
      name: created.name,
      description:
        importResult.repoInfo.description ||
        `Imported from ${importResult.repoInfo.fullName} (${importResult.repoInfo.selectedRef})`,
      project_type: importResult.projectType,
      editor_style: 'vscode',
      source_provider: 'github',
      source_repo_full_name: importResult.repoInfo.fullName,
      source_repo_id: importResult.repoInfo.id || null,
      source_branch: importResult.repoInfo.selectedRef,
      entry: importResult.entry,
      files: importResult.files,
      isPrivateRepo: importResult.repoInfo.isPrivate,
    });
    cloudSaved = true;
  }

  return {
    record: created,
    editorStyle: 'vscode',
    cloudSaved,
  };
}

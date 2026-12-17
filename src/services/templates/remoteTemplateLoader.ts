import type { ProjectFile } from '../../types/files';
import { extractGitHubZipArchive } from '../import/publicGitHubImport';
import {
  getConfiguredTemplateCdnBaseUrl,
  getRemoteTemplateBaseUrls,
  isPinnedOfficialArtifact,
} from './pinnedRemoteManifest';
import {
  findOfflineCachedArchiveByTemplateId,
  getCachedTemplateArchive,
  putCachedTemplateArchive,
  saveCachedRemoteCatalog,
} from './remoteTemplateCache';
import type {
  RemoteLoadProgress,
  TemplateCategory,
  TemplateFramework,
  TemplateIconKey,
  TemplatePayload,
  TemplateRuntimeType,
  TemplateSupportStatus,
  TemplateVerificationStatus,
  UnifiedTemplateCategory,
  UnifiedTemplateDescriptor,
} from './templateTypes';
import { ALL_UNIFIED_CATEGORIES } from './templateTypes';

export const MAX_REMOTE_ARCHIVE_BYTES = 10 * 1024 * 1024; // 10 MB per starter ZIP
export const MAX_REMOTE_REDIRECTS = 3;
const DEFAULT_RETRY_DELAYS_MS = [250, 750] as const;

const DEFAULT_TRUSTED_ORIGINS = new Set<string>([
  'https://raw.githubusercontent.com',
  'https://cdn.jsdelivr.net',
  'https://girishlade111.github.io',
]);

const VALID_CATEGORIES = new Set<string>(ALL_UNIFIED_CATEGORIES);

export type RemoteTemplateErrorCode =
  | 'INVALID_DESCRIPTOR'
  | 'UNTRUSTED_ORIGIN'
  | 'UNTRUSTED_REDIRECT'
  | 'OFFLINE_NOT_CACHED'
  | 'CANCELLED'
  | 'HTTP_ERROR'
  | 'OVERSIZED_ARCHIVE'
  | 'SIZE_MISMATCH'
  | 'CHECKSUM_MISMATCH'
  | 'EXTRACTION_FAILED'
  | 'SCHEMA_INVALID';

export class RemoteTemplateError extends Error {
  public readonly code: RemoteTemplateErrorCode;
  public readonly status?: number;

  constructor(message: string, code: RemoteTemplateErrorCode, status?: number) {
    super(message);
    this.name = 'RemoteTemplateError';
    this.code = code;
    this.status = status;
  }
}

export interface RemoteCatalogSchemaEntry {
  id: string;
  version: string;
  aliases?: string[];
  name: string;
  title?: string;
  description: string;
  kind?: 'starter' | 'website';
  framework: string;
  language: string;
  languageVariant?: string;
  variants?: string[];
  variantGroup?: string;
  category?: string;
  categories: string[];
  websiteCategory?: string;
  difficulty?: 'beginner' | 'intermediate' | 'advanced';
  author?: string;
  supportStatus?: TemplateSupportStatus;
  verificationStatus?: TemplateVerificationStatus;
  runtimeType?: TemplateRuntimeType;
  projectType?: 'plain' | 'react' | 'vue';
  recommendedEditor?: 'plain' | 'vscode';
  packageManager?: 'npm' | 'pnpm' | 'yarn';
  entry: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  startupConfig: UnifiedTemplateDescriptor['startupConfig'];
  icon?: string;
  iconKey?: TemplateIconKey;
  badge?: string;
  tags?: string[];
  runtimeNotes?: string;
  archivePath: string;
  manifestPath?: string;
  sha256: string;
  archiveSize: number;
  uncompressedSize?: number;
  fileCount?: number;
}

export interface RemoteCatalogPayload {
  schemaVersion: number;
  catalogVersion?: string;
  repository?: string;
  commitSha?: string;
  templates: RemoteCatalogSchemaEntry[];
}

export interface RemoteLoadResult {
  payload: TemplatePayload;
  files: ProjectFile[];
  fromCache: boolean;
  verifiedSha256: string;
  version: string;
  archiveSize: number;
}

type FetchFn = typeof fetch;

const inFlightArchiveDownloads = new Map<
  string,
  {
    promise: Promise<{ bytes: Uint8Array; verifiedSha256: string; archiveSize: number }>;
    abortController: AbortController;
    waiters: number;
    progressListeners: Set<(event: RemoteLoadProgress) => void>;
  }
>();

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

export function isUnsafeRelativePath(path: string): boolean {
  if (!path || typeof path !== 'string') return true;
  if (path.includes('\0') || path.startsWith('/') || path.startsWith('\\') || /^[a-zA-Z]:/.test(path)) {
    return true;
  }
  const segments = path.replace(/\\/g, '/').split('/');
  return segments.some((seg) => seg === '..' || seg === '.');
}

export function getTrustedRemoteOrigins(extraOrigins: string[] = []): Set<string> {
  const origins = new Set<string>(DEFAULT_TRUSTED_ORIGINS);
  const configured = getConfiguredTemplateCdnBaseUrl();
  if (configured) {
    try {
      origins.add(new URL(configured).origin);
    } catch {
      // Ignore malformed env config
    }
  }
  for (const candidate of extraOrigins) {
    try {
      origins.add(new URL(candidate).origin);
    } catch {
      // Ignore invalid origin
    }
  }
  return origins;
}

export function assertTrustedRemoteUrl(rawUrl: string, extraOrigins: string[] = []): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new RemoteTemplateError(`Invalid template URL "${rawUrl}".`, 'UNTRUSTED_ORIGIN');
  }

  if (parsed.username || parsed.password) {
    throw new RemoteTemplateError('Credentials are not allowed in template artifact URLs.', 'UNTRUSTED_ORIGIN');
  }

  const isLocalHttp = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new RemoteTemplateError(
      `Blocked insecure protocol "${parsed.protocol}" for template download.`,
      'UNTRUSTED_ORIGIN',
    );
  }

  const allowed = getTrustedRemoteOrigins(extraOrigins);
  if (!allowed.has(parsed.origin)) {
    throw new RemoteTemplateError(
      `Blocked untrusted template origin "${parsed.origin}".`,
      'UNTRUSTED_ORIGIN',
    );
  }

  return parsed;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new RemoteTemplateError(
      'Web Crypto SHA-256 API is unavailable in this environment.',
      'CHECKSUM_MISMATCH',
    );
  }
  const normalized = new Uint8Array(bytes.byteLength);
  normalized.set(bytes);
  const digest = await subtle.digest('SHA-256', normalized.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError') ||
    (err instanceof RemoteTemplateError && err.code === 'CANCELLED')
  );
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new RemoteTemplateError('Template download was cancelled.', 'CANCELLED');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RemoteTemplateError('Template download was cancelled.', 'CANCELLED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchValidatedResponse(
  rawUrl: string,
  options: {
    fetchFn: FetchFn;
    signal?: AbortSignal;
    trustedOrigins: string[];
  },
): Promise<Response> {
  let currentUrl = assertTrustedRemoteUrl(rawUrl, options.trustedOrigins).toString();

  for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
    if (options.signal?.aborted) {
      throw new RemoteTemplateError('Template download was cancelled.', 'CANCELLED');
    }
    const response = await options.fetchFn(currentUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      redirect: 'manual',
      signal: options.signal,
    });

    if (response.type === 'opaqueredirect') {
      throw new RemoteTemplateError(
        'Blocked opaque HTTP redirect while fetching template artifact.',
        'UNTRUSTED_REDIRECT',
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new RemoteTemplateError(
          `HTTP ${response.status} redirect missing Location header.`,
          'UNTRUSTED_REDIRECT',
          response.status,
        );
      }
      if (hop >= MAX_REMOTE_REDIRECTS) {
        throw new RemoteTemplateError(
          'Exceeded maximum redirect hops while downloading template.',
          'UNTRUSTED_REDIRECT',
          response.status,
        );
      }
      const nextUrl = new URL(location, currentUrl).toString();
      assertTrustedRemoteUrl(nextUrl, options.trustedOrigins);
      currentUrl = nextUrl;
      continue;
    }

    return response;
  }

  throw new RemoteTemplateError('Too many redirects.', 'UNTRUSTED_REDIRECT');
}

async function readResponseBytesBounded(
  response: Response,
  maxBytes: number,
  expectedBytes: number | undefined,
  onChunk?: (loadedBytes: number, totalBytes?: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const headerLen = Number(response.headers.get('content-length') || 0);
  if (headerLen > maxBytes) {
    throw new RemoteTemplateError(
      `Remote template archive (${headerLen} bytes) exceeds ${maxBytes} byte safety limit.`,
      'OVERSIZED_ARCHIVE',
    );
  }

  const totalHint = expectedBytes && expectedBytes > 0 ? expectedBytes : headerLen > 0 ? headerLen : undefined;

  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new RemoteTemplateError(
        `Downloaded archive exceeds ${maxBytes} byte safety limit.`,
        'OVERSIZED_ARCHIVE',
      );
    }
    onChunk?.(buf.byteLength, totalHint ?? buf.byteLength);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new RemoteTemplateError('Template download was cancelled.', 'CANCELLED');
    }
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      if (loaded > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RemoteTemplateError(
          `Downloaded archive exceeded ${maxBytes} byte safety limit.`,
          'OVERSIZED_ARCHIVE',
        );
      }
      chunks.push(value);
      onChunk?.(loaded, totalHint);
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function downloadAndVerifyArchive(options: {
  urls: string[];
  expectedSha256: string;
  expectedArchiveSize: number;
  templateId: string;
  version: string;
  fetchFn: FetchFn;
  trustedOrigins: string[];
  signal?: AbortSignal;
  onProgress?: (event: RemoteLoadProgress) => void;
}): Promise<{ bytes: Uint8Array; verifiedSha256: string; archiveSize: number }> {
  let lastError: unknown;

  for (const url of options.urls) {
    for (let attempt = 0; attempt <= DEFAULT_RETRY_DELAYS_MS.length; attempt += 1) {
      if (options.signal?.aborted) {
        throw new RemoteTemplateError('Template download was cancelled.', 'CANCELLED');
      }

      try {
        const response = await fetchValidatedResponse(url, {
          fetchFn: options.fetchFn,
          signal: options.signal,
          trustedOrigins: options.trustedOrigins,
        });

        if (!response.ok) {
          const isRetryableStatus = response.status >= 500 || response.status === 429;
          const err = new RemoteTemplateError(
            `Failed to download template "${options.templateId}" (HTTP ${response.status}).`,
            'HTTP_ERROR',
            response.status,
          );
          if (!isRetryableStatus) {
            lastError = err;
            break; // try next mirror URL instead of retrying 404
          }
          throw err;
        }

        const bytes = await readResponseBytesBounded(
          response,
          MAX_REMOTE_ARCHIVE_BYTES,
          options.expectedArchiveSize,
          (loadedBytes, totalBytes) => {
            options.onProgress?.({
              templateId: options.templateId,
              stage: 'downloading',
              message: `Downloading ${options.templateId}@${options.version}...`,
              loadedBytes,
              totalBytes,
            });
          },
          options.signal,
        );

        if (options.expectedArchiveSize > 0 && bytes.byteLength !== options.expectedArchiveSize) {
          throw new RemoteTemplateError(
            `Archive size mismatch for "${options.templateId}": expected ${options.expectedArchiveSize} bytes, received ${bytes.byteLength} bytes.`,
            'SIZE_MISMATCH',
          );
        }

        options.onProgress?.({
          templateId: options.templateId,
          stage: 'verifying',
          message: `Verifying SHA-256 integrity for ${options.templateId}...`,
          loadedBytes: bytes.byteLength,
          totalBytes: bytes.byteLength,
        });

        const actualSha256 = await computeSha256Hex(bytes);
        if (actualSha256 !== options.expectedSha256.toLowerCase()) {
          throw new RemoteTemplateError(
            `SHA-256 checksum mismatch for "${options.templateId}@${options.version}". Refusing corrupted or tampered archive.`,
            'CHECKSUM_MISMATCH',
          );
        }

        return { bytes, verifiedSha256: actualSha256, archiveSize: bytes.byteLength };
      } catch (err) {
        if (isAbortError(err)) {
          throw new RemoteTemplateError('Template download was cancelled.', 'CANCELLED');
        }
        if (
          err instanceof RemoteTemplateError &&
          (err.code === 'CHECKSUM_MISMATCH' ||
            err.code === 'SIZE_MISMATCH' ||
            err.code === 'OVERSIZED_ARCHIVE' ||
            err.code === 'UNTRUSTED_ORIGIN' ||
            err.code === 'UNTRUSTED_REDIRECT')
        ) {
          throw err;
        }
        lastError = err;
        if (attempt < DEFAULT_RETRY_DELAYS_MS.length) {
          await sleepWithAbort(DEFAULT_RETRY_DELAYS_MS[attempt], options.signal);
        }
      }
    }
  }

  if (lastError instanceof RemoteTemplateError) {
    throw lastError;
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError || 'Unknown network error');
  throw new RemoteTemplateError(`Unable to download remote template "${options.templateId}": ${msg}`, 'HTTP_ERROR');
}

function sanitizeExtractedFiles(files: ProjectFile[], templateId: string): ProjectFile[] {
  if (!Array.isArray(files) || files.length === 0) {
    throw new RemoteTemplateError(
      `Remote template archive "${templateId}" did not extract any usable project files.`,
      'EXTRACTION_FAILED',
    );
  }
  const cleanFiles: ProjectFile[] = [];
  for (const file of files) {
    const cleanPath = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (isUnsafeRelativePath(cleanPath)) {
      throw new RemoteTemplateError(
        `Archive contained unsafe file path "${file.path}".`,
        'EXTRACTION_FAILED',
      );
    }
    cleanFiles.push({ ...file, path: cleanPath });
  }
  return cleanFiles;
}

/**
 * Loads, verifies, caches, and safely extracts a single selected remote template archive.
 * Guarantees no partial workspace creation if network, checksum, size, or ZIP extraction fails.
 */
export async function loadRemoteTemplatePayload(
  descriptor: UnifiedTemplateDescriptor,
  options: {
    signal?: AbortSignal;
    onProgress?: (event: RemoteLoadProgress) => void;
    bypassCache?: boolean;
    fetchFn?: FetchFn;
    baseUrls?: string[];
    trustedOrigins?: string[];
  } = {},
): Promise<RemoteLoadResult> {
  const meta = descriptor.remoteMetadata;
  if (!meta || !meta.archivePath || !meta.sha256 || !meta.version) {
    throw new RemoteTemplateError(
      `Template "${descriptor.id}" does not define remote archive metadata.`,
      'INVALID_DESCRIPTOR',
    );
  }
  if (isUnsafeRelativePath(meta.archivePath)) {
    throw new RemoteTemplateError(
      `Unsafe archivePath "${meta.archivePath}" for template "${descriptor.id}".`,
      'INVALID_DESCRIPTOR',
    );
  }

  if (options.signal?.aborted) {
    throw new RemoteTemplateError('Template download was cancelled.', 'CANCELLED');
  }

  const expectedSha256 = meta.sha256.toLowerCase();
  const dedupeKey = `${descriptor.id}@${meta.version}:${expectedSha256}`;

  options.onProgress?.({
    templateId: descriptor.id,
    stage: 'checking-cache',
    message: `Checking local cache for ${descriptor.name}...`,
  });

  // 1. Check exact SHA-pinned IndexedDB cache
  if (!options.bypassCache) {
    const cachedBytes = await getCachedTemplateArchive(descriptor.id, meta.version, expectedSha256);
    if (cachedBytes) {
      const actualHash = await computeSha256Hex(cachedBytes);
      if (actualHash === expectedSha256 && (meta.archiveSize <= 0 || cachedBytes.byteLength === meta.archiveSize)) {
        options.onProgress?.({
          templateId: descriptor.id,
          stage: 'extracting',
          message: `Extracting cached ${descriptor.name}...`,
          loadedBytes: cachedBytes.byteLength,
          totalBytes: cachedBytes.byteLength,
        });
        const extracted = await extractGitHubZipArchive(cachedBytes, { signal: options.signal });
        const files = sanitizeExtractedFiles(extracted.files, descriptor.id);
        options.onProgress?.({
          templateId: descriptor.id,
          stage: 'ready',
          message: `${descriptor.name} ready from cache.`,
          loadedBytes: cachedBytes.byteLength,
          totalBytes: cachedBytes.byteLength,
        });
        return {
          payload: {
            files: files.map((f) => ({ path: f.path, content: f.content })),
          },
          files,
          fromCache: true,
          verifiedSha256: actualHash,
          version: meta.version,
          archiveSize: cachedBytes.byteLength,
        };
      }
    }
  }

  // 2. Offline handling: check offline cache for template ID before failing cleanly
  const isOffline =
    typeof navigator !== 'undefined' &&
    typeof navigator.onLine === 'boolean' &&
    navigator.onLine === false;

  if (isOffline) {
    const offlineCached = await findOfflineCachedArchiveByTemplateId(descriptor.id);
    if (offlineCached) {
      const offlineHash = await computeSha256Hex(offlineCached.bytes);
      if (offlineHash === offlineCached.sha256.toLowerCase()) {
        const extracted = await extractGitHubZipArchive(offlineCached.bytes, { signal: options.signal });
        const files = sanitizeExtractedFiles(extracted.files, descriptor.id);
        return {
          payload: { files: files.map((f) => ({ path: f.path, content: f.content })) },
          files,
          fromCache: true,
          verifiedSha256: offlineHash,
          version: offlineCached.version,
          archiveSize: offlineCached.bytes.byteLength,
        };
      }
    }
    throw new RemoteTemplateError(
      `You are offline and "${descriptor.name}" is not cached locally. Connect to the internet or select an offline starter (Static HTML/CSS/JS, React JS, or Vue JS).`,
      'OFFLINE_NOT_CACHED',
    );
  }

  // 3. Download single selected template archive with deduplication
  const candidateBaseUrls = options.baseUrls?.length
    ? options.baseUrls
    : meta.cdnBaseUrl
      ? [meta.cdnBaseUrl, ...getRemoteTemplateBaseUrls().filter((u) => u !== meta.cdnBaseUrl)]
      : getRemoteTemplateBaseUrls();

  const trustedExtraOrigins = options.trustedOrigins ? [...options.trustedOrigins] : [];

  const downloadUrls = candidateBaseUrls.map((base) => {
    const cleanBase = base.replace(/\/+$/, '');
    const cleanRel = meta.archivePath.replace(/^\/+/, '');
    return `${cleanBase}/${cleanRel}`;
  });

  const fetchFn: FetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);

  let downloadResult: { bytes: Uint8Array; verifiedSha256: string; archiveSize: number };
  let entry = inFlightArchiveDownloads.get(dedupeKey);

  if (!entry) {
    const sharedAbort = new AbortController();
    const progressListeners = new Set<(event: RemoteLoadProgress) => void>();
    const sharedPromise = downloadAndVerifyArchive({
      urls: downloadUrls,
      expectedSha256,
      expectedArchiveSize: meta.archiveSize,
      templateId: descriptor.id,
      version: meta.version,
      fetchFn,
      trustedOrigins: trustedExtraOrigins,
      signal: sharedAbort.signal,
      onProgress: (ev) => {
        for (const listener of progressListeners) {
          try {
            listener(ev);
          } catch {
            // Ignore subscriber errors
          }
        }
      },
    }).finally(() => {
      inFlightArchiveDownloads.delete(dedupeKey);
    });
    entry = {
      promise: sharedPromise,
      abortController: sharedAbort,
      waiters: 0,
      progressListeners,
    };
    inFlightArchiveDownloads.set(dedupeKey, entry);
  }

  entry.waiters += 1;
  if (options.onProgress) {
    entry.progressListeners.add(options.onProgress);
  }

  try {
    if (options.signal) {
      const currentEntry = entry;
      let callerAborted = false;
      const onCallerAbort = () => {
        if (callerAborted) return;
        callerAborted = true;
        currentEntry.waiters = Math.max(0, currentEntry.waiters - 1);
        if (currentEntry.waiters === 0) {
          currentEntry.abortController.abort();
        }
      };
      options.signal.addEventListener('abort', onCallerAbort, { once: true });
      try {
        downloadResult = await Promise.race([
          entry.promise,
          new Promise<never>((_, reject) => {
            if (options.signal?.aborted) {
              onCallerAbort();
              reject(new RemoteTemplateError('Template download was cancelled.', 'CANCELLED'));
              return;
            }
            options.signal?.addEventListener(
              'abort',
              () => reject(new RemoteTemplateError('Template download was cancelled.', 'CANCELLED')),
              { once: true },
            );
          }),
        ]);
      } finally {
        options.signal.removeEventListener('abort', onCallerAbort);
      }
    } else {
      downloadResult = await entry.promise;
    }
  } catch (downloadErr) {
    // If all CDNs failed due to network/HTTP error (even when navigator.onLine is true),
    // try serving a previously verified cached archive before failing.
    const isNetworkOrHttpFailure =
      downloadErr instanceof RemoteTemplateError &&
      downloadErr.code === 'HTTP_ERROR';
    if (isNetworkOrHttpFailure) {
      const cachedFallback = await findOfflineCachedArchiveByTemplateId(descriptor.id);
      if (cachedFallback) {
        const cachedHash = await computeSha256Hex(cachedFallback.bytes);
        const matchesPinnedOrDeclared =
          cachedHash === cachedFallback.sha256.toLowerCase() &&
          (cachedHash === expectedSha256 ||
            isPinnedOfficialArtifact({
              id: descriptor.id,
              version: cachedFallback.version,
              sha256: cachedHash,
              archiveSize: cachedFallback.bytes.byteLength,
            }));
        if (matchesPinnedOrDeclared) {
          const extracted = await extractGitHubZipArchive(cachedFallback.bytes, { signal: options.signal });
          const files = sanitizeExtractedFiles(extracted.files, descriptor.id);
          return {
            payload: { files: files.map((f) => ({ path: f.path, content: f.content })) },
            files,
            fromCache: true,
            verifiedSha256: cachedHash,
            version: cachedFallback.version,
            archiveSize: cachedFallback.bytes.byteLength,
          };
        }
      }
    }
    throw downloadErr;
  } finally {
    if (options.onProgress) {
      entry.progressListeners.delete(options.onProgress);
    }
    entry.waiters = Math.max(0, entry.waiters - 1);
  }

  // 4. Extract ZIP safely before committing to cache & returning
  options.onProgress?.({
    templateId: descriptor.id,
    stage: 'extracting',
    message: `Extracting ${descriptor.name} files...`,
    loadedBytes: downloadResult.archiveSize,
    totalBytes: downloadResult.archiveSize,
  });

  const extracted = await extractGitHubZipArchive(downloadResult.bytes, { signal: options.signal });
  const files = sanitizeExtractedFiles(extracted.files, descriptor.id);

  await putCachedTemplateArchive({
    templateId: descriptor.id,
    version: meta.version,
    sha256: downloadResult.verifiedSha256,
    bytes: downloadResult.bytes,
  });

  options.onProgress?.({
    templateId: descriptor.id,
    stage: 'ready',
    message: `${descriptor.name} downloaded and cached.`,
    loadedBytes: downloadResult.archiveSize,
    totalBytes: downloadResult.archiveSize,
  });

  return {
    payload: {
      files: files.map((f) => ({ path: f.path, content: f.content })),
    },
    files,
    fromCache: false,
    verifiedSha256: downloadResult.verifiedSha256,
    version: meta.version,
    archiveSize: downloadResult.archiveSize,
  };
}

/**
 * Validates and converts raw catalog JSON into UnifiedTemplateDescriptors.
 * Never trusts self-declared verificationStatus or official trust flags unless the entry
 * matches the app-controlled pinned official manifest.
 */
export function validateAndNormalizeRemoteCatalog(
  rawCatalog: unknown,
  sourceOptions: { catalogUrl?: string; cdnBaseUrl?: string } = {},
): UnifiedTemplateDescriptor[] {
  if (!rawCatalog || typeof rawCatalog !== 'object') {
    throw new RemoteTemplateError('Remote catalog must be a JSON object.', 'SCHEMA_INVALID');
  }
  const catalog = rawCatalog as Partial<RemoteCatalogPayload>;
  if (typeof catalog.schemaVersion !== 'number' || catalog.schemaVersion < 1) {
    throw new RemoteTemplateError('Invalid catalog schemaVersion.', 'SCHEMA_INVALID');
  }
  if (!Array.isArray(catalog.templates)) {
    throw new RemoteTemplateError('Catalog templates must be an array.', 'SCHEMA_INVALID');
  }

  const normalized: UnifiedTemplateDescriptor[] = [];

  for (const item of catalog.templates) {
    if (!item || typeof item !== 'object') continue;
    if (!item.id || !/^[a-z0-9][a-z0-9._-]*$/i.test(item.id)) continue;
    if (!item.version || !item.name?.trim() || !item.description?.trim()) continue;
    if (!item.archivePath || isUnsafeRelativePath(item.archivePath)) continue;
    if (!item.sha256 || !/^[a-f0-9]{64}$/i.test(item.sha256)) continue;
    if (typeof item.archiveSize !== 'number' || item.archiveSize <= 0 || item.archiveSize > MAX_REMOTE_ARCHIVE_BYTES) {
      continue;
    }
    if (!item.startupConfig || typeof item.startupConfig !== 'object') continue;

    const validCategories = (Array.isArray(item.categories) ? item.categories : []).filter(
      (c): c is UnifiedTemplateCategory => VALID_CATEGORIES.has(c),
    );
    if (validCategories.length === 0) continue;

    const pinnedMatch = isPinnedOfficialArtifact({
      id: item.id,
      version: item.version,
      sha256: item.sha256,
      archiveSize: item.archiveSize,
    });

    // Security invariant: unpinned entries NEVER gain verified auto-run status from self-declared catalog claims.
    const declaredStatus: TemplateVerificationStatus =
      item.verificationStatus === 'cli-only' ||
      item.verificationStatus === 'experimental' ||
      item.verificationStatus === 'unsupported' ||
      item.verificationStatus === 'planned'
        ? item.verificationStatus
        : item.verificationStatus === 'verified'
          ? 'verified'
          : 'experimental';

    const effectiveVerificationStatus: TemplateVerificationStatus = pinnedMatch
      ? declaredStatus
      : declaredStatus === 'unsupported' || declaredStatus === 'planned' || declaredStatus === 'cli-only'
        ? declaredStatus
        : 'experimental';

    const effectiveStartupConfig = pinnedMatch
      ? item.startupConfig
      : {
          ...item.startupConfig,
          autoInstall: false,
          autoStart: false,
        };

    normalized.push({
      id: item.id,
      aliases: Array.isArray(item.aliases) ? item.aliases.map(String) : undefined,
      name: item.name,
      title: item.title || item.name,
      description: item.description,
      kind: item.kind === 'website' ? 'website' : 'starter',
      framework: (item.framework || 'vanilla') as TemplateFramework,
      language: item.language || 'JavaScript',
      languageVariant: item.languageVariant || item.language || 'JavaScript',
      variants: Array.isArray(item.variants) ? item.variants : [item.language || 'JavaScript'],
      variantGroup: item.variantGroup,
      category: item.category || 'plain',
      categories: validCategories,
      websiteCategory: item.websiteCategory as TemplateCategory | undefined,
      difficulty: item.difficulty || 'beginner',
      author: item.author || 'External Catalog',
      supportStatus: pinnedMatch ? item.supportStatus || 'ready' : 'experimental',
      verificationStatus: effectiveVerificationStatus,
      runtimeType: item.runtimeType || 'webcontainer',
      projectType:
        item.projectType === 'react' || item.projectType === 'vue' ? item.projectType : 'plain',
      recommendedEditor: item.recommendedEditor === 'plain' ? 'plain' : 'vscode',
      packageManager:
        item.packageManager === 'pnpm' || item.packageManager === 'yarn' ? item.packageManager : 'npm',
      entry: isUnsafeRelativePath(item.entry) ? 'index.html' : item.entry,
      dependencies: item.dependencies,
      devDependencies: item.devDependencies,
      startupConfig: effectiveStartupConfig,
      icon: item.icon || item.id,
      iconKey: item.iconKey || 'blocks',
      badge: pinnedMatch
        ? item.badge || (effectiveVerificationStatus === 'verified' ? 'Verified' : undefined)
        : 'Unverified Remote',
      tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
      isOfficial: pinnedMatch,
      requiresBuildStep: Boolean(effectiveStartupConfig.requiresBuildStep),
      runtimeNotes: pinnedMatch
        ? item.runtimeNotes || ''
        : 'External unpinned template: requires explicit Trust & Run consent before execution.',
      source: 'remote',
      remoteMetadata: {
        version: item.version,
        commitSha: catalog.commitSha,
        archivePath: item.archivePath,
        manifestPath: item.manifestPath,
        sha256: item.sha256.toLowerCase(),
        archiveSize: item.archiveSize,
        uncompressedSize: item.uncompressedSize,
        fileCount: item.fileCount,
        catalogUrl: sourceOptions.catalogUrl,
        cdnBaseUrl: sourceOptions.cdnBaseUrl,
        trustVerifiedByPinnedManifest: pinnedMatch,
      },
    });
  }

  return normalized;
}

export async function fetchRemoteCatalog(options: {
  baseUrl?: string;
  trustedOrigins?: string[];
  signal?: AbortSignal;
  fetchFn?: FetchFn;
  persistOfflineCache?: boolean;
} = {}): Promise<UnifiedTemplateDescriptor[]> {
  const candidates = options.baseUrl ? [options.baseUrl] : getRemoteTemplateBaseUrls();
  const fetchFn: FetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const trustedOrigins = options.trustedOrigins ? [...options.trustedOrigins] : [];
  let lastError: unknown;

  for (const base of candidates) {
    const cleanBase = base.replace(/\/+$/, '');
    const catalogUrl = `${cleanBase}/catalog.json`;
    try {
      const response = await fetchValidatedResponse(catalogUrl, {
        fetchFn,
        signal: options.signal,
        trustedOrigins,
      });
      if (!response.ok) {
        lastError = new RemoteTemplateError(
          `Failed to load remote catalog from ${catalogUrl} (HTTP ${response.status}).`,
          'HTTP_ERROR',
          response.status,
        );
        continue;
      }
      const json = (await response.json()) as unknown;
      const normalized = validateAndNormalizeRemoteCatalog(json, {
        catalogUrl,
        cdnBaseUrl: cleanBase,
      });
      if (options.persistOfflineCache !== false) {
        saveCachedRemoteCatalog(normalized);
      }
      return normalized;
    } catch (err) {
      if (isAbortError(err)) {
        throw new RemoteTemplateError('Catalog load was cancelled.', 'CANCELLED');
      }
      if (err instanceof RemoteTemplateError && (err.code === 'UNTRUSTED_ORIGIN' || err.code === 'UNTRUSTED_REDIRECT')) {
        throw err;
      }
      lastError = err;
    }
  }

  if (lastError instanceof RemoteTemplateError) {
    throw lastError;
  }
  throw new RemoteTemplateError(
    lastError instanceof Error ? lastError.message : 'Unable to fetch remote template catalog.',
    'HTTP_ERROR',
  );
}

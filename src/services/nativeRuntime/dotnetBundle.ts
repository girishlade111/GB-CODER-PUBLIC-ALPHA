import type { ProjectFile } from '../../types/files';

/**
 * .NET WebAssembly / Blazor WASM Bundle Validator, Cryptographic SRI Verifier,
 * Isolated Worker Host Builder, and Sandboxed Blazor Preview Builder (FX-02).
 *
 * Strictly zero heavy imports: importing this module never downloads,
 * imports, or boots any .NET runtime binary.
 */

export const DOTNET_WASM_PINNED_HOST = {
  packageName: 'Microsoft.NETCore.App.Runtime.Mono.browser-wasm',
  version: '8.0.34',
  supportedMajors: ['8.0', '9.0', '10.0'] as const,
  license: 'MIT',
  upstreamSource: 'https://github.com/dotnet/runtime',
  nugetIndexUrl: 'https://api.nuget.org/v3-flatcontainer/microsoft.netcore.app.runtime.mono.browser-wasm/index.json',
} as const;

export const MAX_DOTNET_ASSET_BYTES = 16 * 1024 * 1024;
export const MAX_DOTNET_BUNDLE_BYTES = 64 * 1024 * 1024;
export const MAX_DOTNET_ASSETS = 500;
export const DEFAULT_DOTNET_EXECUTION_MS = 60_000;

export type SriAlgorithm = 'sha256' | 'sha384' | 'sha512';

export interface ParsedSriToken {
  algorithm: SriAlgorithm;
  webCryptoAlg: 'SHA-256' | 'SHA-384' | 'SHA-512';
  expectedBytes: Uint8Array;
  raw: string;
}

export interface SriVerificationResult {
  ok: boolean;
  algorithm?: SriAlgorithm;
  expected?: string;
  actual?: string;
  reason?: string;
}

export interface DotNetBootManifest {
  entryAssembly?: string;
  mainAssemblyName?: string;
  globalizationMode?: string;
  debugLevel?: number;
  linkerEnabled?: boolean;
  cacheBootResources?: boolean;
  appsettings?: string[];
  resources: Record<string, Record<string, string>>;
}

export interface DotNetManifestValidationResult {
  valid: boolean;
  manifestPath: string;
  manifest: DotNetBootManifest | null;
  entryAssembly: string | null;
  resourceEntries: Array<{
    category: string;
    name: string;
    integrity: string;
    resolvedPath: string;
  }>;
  unsafePaths: string[];
  invalidSriTokens: Array<{ path: string; token: string; reason: string }>;
  errors: string[];
}

export interface DotNetVerifiedAsset {
  path: string;
  category: string;
  algorithm: SriAlgorithm;
  expectedHash: string;
  actualHash: string;
  byteLength: number;
}

export interface DotNetCorruptedAsset {
  path: string;
  category: string;
  algorithm?: SriAlgorithm;
  expectedHash: string;
  actualHash?: string;
  reason: string;
}

export interface DotNetMissingAsset {
  path: string;
  category: string;
  reason: string;
}

export interface DotNetUnverifiedAsset {
  path: string;
  category: string;
  reason: string;
}

export interface DotNetBundleVerificationResult {
  ok: boolean;
  sriStatus: 'verified' | 'partial-unverified' | 'failed';
  bootManifestPath: string | null;
  loaderPath: string | null;
  dotnetJsPath: string | null;
  blazorJsPath: string | null;
  indexHtmlPath: string | null;
  bundleRootPrefix: string;
  entryAssembly: string | null;
  isBlazor: boolean;
  manifest: DotNetBootManifest | null;
  assets: Map<string, Uint8Array>;
  verifiedAssets: DotNetVerifiedAsset[];
  corruptedAssets: DotNetCorruptedAsset[];
  missingAssets: DotNetMissingAsset[];
  unverifiedAssets: DotNetUnverifiedAsset[];
  unsafePaths: string[];
  rejectedOversized: string[];
  errors: string[];
  totalBundleBytes: number;
  assemblyCount: number;
  wasmNativeCount: number;
}

const SRI_EXPECTED_BYTE_LENGTH: Record<SriAlgorithm, number> = {
  sha256: 32,
  sha384: 48,
  sha512: 64,
};

const SRI_WEBCRYPTO_NAME: Record<SriAlgorithm, 'SHA-256' | 'SHA-384' | 'SHA-512'> = {
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
};

const REQUIRED_RUNTIME_CATEGORIES = new Set([
  'wasmNative',
  'jsModuleNative',
  'jsModuleRuntime',
  'coreAssembly',
  'assembly',
]);

/** Validates that a relative .NET bundle asset path cannot escape workspace root or reference URLs. */
export function isSafeDotNetAssetPath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  if (rawPath.includes('\0') || rawPath.includes('\\')) return false;
  for (let i = 0; i < rawPath.length; i += 1) {
    const code = rawPath.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  if (rawPath.startsWith('/') || /^[a-zA-Z]:/.test(rawPath)) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath)) return false;
  if (rawPath.includes('?') || rawPath.includes('#')) return false;
  if (rawPath.startsWith('//')) return false;

  const segments = rawPath.split('/');
  if (segments.length === 0) return false;
  return segments.every(
    (seg) =>
      seg.length > 0 &&
      seg !== '.' &&
      seg !== '..' &&
      seg.trim() === seg,
  );
}

/** Normalizes a workspace file path (forward slashes, trims leading `./` or `/`) while preserving traversal detection. */
export function normalizeWorkspacePath(rawPath: string): string {
  return String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(?:\.\/)+/, '');
}

/** Decodes strict RFC 4648 standard base64 into bytes. Rejects invalid alphabet or lengths. */
export function decodeBase64Strict(input: string): Uint8Array | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.replace(/\s+/g, '');
  if (!trimmed) return new Uint8Array(0);
  if (trimmed.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)) return null;
  try {
    if (typeof atob === 'function') {
      const bin = atob(trimmed);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    const buf = Buffer.from(trimmed, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

/** Encodes bytes to standard base64 in chunk-safe fashion (safe for multi-MB WASM files). */
export function encodeBytesToBase64(bytes: Uint8Array): string {
  if (!bytes || bytes.byteLength === 0) return '';
  if (typeof btoa === 'function') {
    const chunkSize = 0x8000;
    const chunks: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
      chunks.push(String.fromCharCode.apply(null, slice as unknown as number[]));
    }
    return btoa(chunks.join(''));
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** Parses and validates a strict SRI hash token (`sha256-...`, `sha384-...`, `sha512-...`). */
export function parseSriToken(token: string): ParsedSriToken | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(trimmed);
  if (!match) return null;

  const algorithm = match[1] as SriAlgorithm;
  const b64 = match[2];
  const decoded = decodeBase64Strict(b64);
  if (!decoded) return null;

  const expectedLen = SRI_EXPECTED_BYTE_LENGTH[algorithm];
  if (decoded.byteLength !== expectedLen) return null;

  return {
    algorithm,
    webCryptoAlg: SRI_WEBCRYPTO_NAME[algorithm],
    expectedBytes: decoded,
    raw: trimmed,
  };
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Cryptographically verifies actual asset bytes against an SRI token (SHA-256 / SHA-384 / SHA-512).
 * Fails closed when WebCrypto is unavailable — never skips verification or claims unverified integrity.
 */
export async function verifySriDigest(
  bytes: Uint8Array,
  sriToken: string,
): Promise<SriVerificationResult> {
  const parsed = parseSriToken(sriToken);
  if (!parsed) {
    return {
      ok: false,
      expected: String(sriToken || ''),
      reason: `Invalid SRI integrity token format or digest byte length: "${String(sriToken || '').slice(0, 80)}"`,
    };
  }

  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle || typeof subtle.digest !== 'function') {
    return {
      ok: false,
      algorithm: parsed.algorithm,
      expected: parsed.raw,
      reason: `WebCrypto subtle.digest is unavailable; cannot cryptographically verify ${parsed.algorithm} integrity.`,
    };
  }

  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digestBuf = await subtle.digest(parsed.webCryptoAlg, ab);
  const actualBytes = new Uint8Array(digestBuf);
  const actualSri = `${parsed.algorithm}-${encodeBytesToBase64(actualBytes)}`;

  if (!constantTimeEqual(actualBytes, parsed.expectedBytes)) {
    return {
      ok: false,
      algorithm: parsed.algorithm,
      expected: parsed.raw,
      actual: actualSri,
      reason: `${parsed.algorithm.toUpperCase()} integrity mismatch: expected ${parsed.raw}, got ${actualSri}`,
    };
  }

  return {
    ok: true,
    algorithm: parsed.algorithm,
    expected: parsed.raw,
    actual: actualSri,
  };
}

/** Resolves the `_framework/` directory prefix for a manifest path. */
function getFrameworkDirFromManifestPath(manifestPath: string): string {
  const idx = manifestPath.lastIndexOf('/');
  return idx >= 0 ? manifestPath.slice(0, idx + 1) : '';
}

/**
 * Parses and strictly validates a `blazor.boot.json` or `dotnet.boot.json` manifest.
 * Rejects malformed JSON, non-object roots, missing `resources`, unsafe asset paths,
 * and malformed SRI strings.
 */
export function parseAndValidateDotNetBootManifest(
  rawJson: string,
  manifestPath: string,
): DotNetManifestValidationResult {
  const errors: string[] = [];
  const unsafePaths: string[] = [];
  const invalidSriTokens: Array<{ path: string; token: string; reason: string }> = [];
  const resourceEntries: DotNetManifestValidationResult['resourceEntries'] = [];

  if (!isSafeDotNetAssetPath(manifestPath)) {
    return {
      valid: false,
      manifestPath,
      manifest: null,
      entryAssembly: null,
      resourceEntries,
      unsafePaths: [manifestPath],
      invalidSriTokens,
      errors: [`Unsafe boot manifest path rejected: "${manifestPath}"`],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      valid: false,
      manifestPath,
      manifest: null,
      entryAssembly: null,
      resourceEntries,
      unsafePaths,
      invalidSriTokens,
      errors: [`Invalid JSON in boot manifest (${manifestPath}): ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      manifestPath,
      manifest: null,
      entryAssembly: null,
      resourceEntries,
      unsafePaths,
      invalidSriTokens,
      errors: [`Boot manifest root must be a JSON object (${manifestPath}).`],
    };
  }

  const root = parsed as Record<string, unknown>;
  const entryAssembly =
    typeof root.entryAssembly === 'string' && root.entryAssembly.trim()
      ? root.entryAssembly.trim()
      : typeof root.mainAssemblyName === 'string' && root.mainAssemblyName.trim()
        ? root.mainAssemblyName.trim()
        : null;

  if (!entryAssembly) {
    errors.push('Boot manifest is missing required entryAssembly / mainAssemblyName string.');
  } else if (!isSafeDotNetAssetPath(entryAssembly)) {
    unsafePaths.push(entryAssembly);
    errors.push(`Unsafe entryAssembly path rejected: "${entryAssembly}"`);
  }

  const rawResources = root.resources;
  if (!rawResources || typeof rawResources !== 'object' || Array.isArray(rawResources)) {
    errors.push('Boot manifest is missing required "resources" object.');
    return {
      valid: false,
      manifestPath,
      manifest: null,
      entryAssembly,
      resourceEntries,
      unsafePaths,
      invalidSriTokens,
      errors,
    };
  }

  const fwDir = getFrameworkDirFromManifestPath(manifestPath);
  const normalizedResources: Record<string, Record<string, string>> = {};
  const fingerprinting =
    root.resources &&
    typeof (root.resources as Record<string, unknown>).fingerprinting === 'object' &&
    !Array.isArray((root.resources as Record<string, unknown>).fingerprinting)
      ? ((root.resources as Record<string, unknown>).fingerprinting as Record<string, unknown>)
      : null;

  for (const [category, value] of Object.entries(rawResources as Record<string, unknown>)) {
    // Metadata maps inside `resources` that are not asset -> integrity hash maps
    if (category === 'hash' || category === 'fingerprinting') continue;
    if (category === 'satelliteResources' || category === 'extensions' || category === 'vfs') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
          if (!isSafeDotNetAssetPath(subKey)) {
            unsafePaths.push(`${category}/${subKey}`);
            errors.push(`Unsafe resource group key rejected in ${category}: "${subKey}"`);
            continue;
          }
          if (subVal && typeof subVal === 'object' && !Array.isArray(subVal)) {
            for (const [assetName, integrity] of Object.entries(subVal as Record<string, unknown>)) {
              const relName = category === 'satelliteResources' ? `${subKey}/${assetName}` : assetName;
              if (!isSafeDotNetAssetPath(relName)) {
                unsafePaths.push(relName);
                errors.push(`Unsafe asset path rejected in ${category}: "${relName}"`);
                continue;
              }
              const sri = typeof integrity === 'string' ? integrity.trim() : '';
              if (sri && !parseSriToken(sri)) {
                invalidSriTokens.push({
                  path: `${fwDir}${relName}`,
                  token: sri,
                  reason: 'Malformed SRI digest (expected valid base64 sha256-, sha384-, or sha512-).',
                });
              }
            }
          }
        }
      }
      continue;
    }

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      if (REQUIRED_RUNTIME_CATEGORIES.has(category)) {
        errors.push(`Boot manifest resources.${category} must be an object map.`);
      }
      continue;
    }

    const catMap: Record<string, string> = {};
    for (const [rawName, rawIntegrity] of Object.entries(value as Record<string, unknown>)) {
      if (!isSafeDotNetAssetPath(rawName)) {
        unsafePaths.push(rawName);
        errors.push(`Unsafe resource path rejected in resources.${category}: "${rawName}"`);
        continue;
      }
      if (typeof rawIntegrity !== 'string') {
        invalidSriTokens.push({
          path: `${fwDir}${rawName}`,
          token: String(rawIntegrity),
          reason: `Expected SRI string in resources.${category}.${rawName}.`,
        });
        continue;
      }
      const sri = rawIntegrity.trim();
      catMap[rawName] = sri;
      const resolvedPath = `${fwDir}${rawName}`;
      if (sri && !parseSriToken(sri)) {
        invalidSriTokens.push({
          path: resolvedPath,
          token: sri,
          reason: 'Malformed SRI digest (expected valid base64 sha256-, sha384-, or sha512-).',
        });
      }
      resourceEntries.push({
        category,
        name: rawName,
        integrity: sri,
        resolvedPath,
      });
    }
    normalizedResources[category] = catMap;
  }

  // Also check fingerprinting keys for traversal
  if (fingerprinting) {
    for (const [fpFile, logicalName] of Object.entries(fingerprinting)) {
      if (!isSafeDotNetAssetPath(fpFile)) {
        unsafePaths.push(fpFile);
        errors.push(`Unsafe fingerprinting key rejected: "${fpFile}"`);
      }
      if (typeof logicalName === 'string' && logicalName && !isSafeDotNetAssetPath(logicalName)) {
        unsafePaths.push(logicalName);
        errors.push(`Unsafe fingerprinting target rejected: "${logicalName}"`);
      }
    }
  }

  if (invalidSriTokens.length > 0) {
    for (const bad of invalidSriTokens) {
      errors.push(`Invalid SRI token for ${bad.path}: ${bad.reason}`);
    }
  }

  const manifest: DotNetBootManifest = {
    entryAssembly: typeof root.entryAssembly === 'string' ? root.entryAssembly.trim() : undefined,
    mainAssemblyName: typeof root.mainAssemblyName === 'string' ? root.mainAssemblyName.trim() : undefined,
    globalizationMode: typeof root.globalizationMode === 'string' ? root.globalizationMode : undefined,
    debugLevel: typeof root.debugLevel === 'number' ? root.debugLevel : undefined,
    linkerEnabled: typeof root.linkerEnabled === 'boolean' ? root.linkerEnabled : undefined,
    cacheBootResources: typeof root.cacheBootResources === 'boolean' ? root.cacheBootResources : undefined,
    appsettings: Array.isArray(root.appsettings) ? root.appsettings.filter((x): x is string => typeof x === 'string') : undefined,
    resources: normalizedResources,
  };

  return {
    valid: errors.length === 0 && unsafePaths.length === 0 && invalidSriTokens.length === 0,
    manifestPath,
    manifest,
    entryAssembly,
    resourceEntries,
    unsafePaths,
    invalidSriTokens,
    errors,
  };
}

/**
 * Extracts bounded raw byte maps from workspace `ProjectFile[]` and optional binary overrides.
 * Supports `encoding: 'base64'` for binary `.wasm`/`.dll`/`.dat` assets.
 */
export function extractDotNetAssetBytes(
  files: ProjectFile[],
  binaryAssets?: Record<string, Uint8Array>,
): {
  assets: Map<string, Uint8Array>;
  unsafePaths: string[];
  rejectedOversized: string[];
  totalBytes: number;
  errors: string[];
} {
  const assets = new Map<string, Uint8Array>();
  const unsafePaths: string[] = [];
  const rejectedOversized: string[] = [];
  const errors: string[] = [];
  let totalBytes = 0;

  const encoder = new TextEncoder();

  const tryInsert = (rawPath: string, bytes: Uint8Array) => {
    const normalized = normalizeWorkspacePath(rawPath);
    if (!isSafeDotNetAssetPath(normalized)) {
      unsafePaths.push(rawPath);
      errors.push(`Unsafe workspace asset path rejected: "${rawPath}"`);
      return;
    }
    if (assets.size >= MAX_DOTNET_ASSETS && !assets.has(normalized)) {
      errors.push(`Bundle exceeds maximum asset count limit (${MAX_DOTNET_ASSETS}).`);
      return;
    }
    if (bytes.byteLength > MAX_DOTNET_ASSET_BYTES) {
      rejectedOversized.push(normalized);
      errors.push(
        `Asset "${normalized}" (${bytes.byteLength} bytes) exceeds ${Math.round(MAX_DOTNET_ASSET_BYTES / (1024 * 1024))} MB per-file limit.`,
      );
      return;
    }
    const existing = assets.get(normalized);
    const nextTotal = totalBytes - (existing?.byteLength ?? 0) + bytes.byteLength;
    if (nextTotal > MAX_DOTNET_BUNDLE_BYTES) {
      rejectedOversized.push(normalized);
      errors.push(
        `Bundle exceeds ${Math.round(MAX_DOTNET_BUNDLE_BYTES / (1024 * 1024))} MB total size limit.`,
      );
      return;
    }
    totalBytes = nextTotal;
    assets.set(normalized, bytes);
  };

  for (const file of files || []) {
    const rawPath = file.path || '';
    if (rawPath.startsWith('.git/') || rawPath === '.git' || rawPath.startsWith('node_modules/')) {
      continue;
    }
    const normalized = normalizeWorkspacePath(rawPath);
    // Keep raw path traversal rejection visible
    if (rawPath.includes('..') || rawPath.includes('\0') || /^[a-zA-Z]:/.test(rawPath) || rawPath.includes('\\')) {
      unsafePaths.push(rawPath);
      errors.push(`Unsafe workspace asset path rejected: "${rawPath}"`);
      continue;
    }
    if (file.encoding === 'base64') {
      const decoded = decodeBase64Strict(file.content || '');
      if (!decoded) {
        errors.push(`Corrupted base64 encoding for binary asset "${normalized}".`);
        continue;
      }
      tryInsert(normalized, decoded);
    } else {
      const bytes = encoder.encode(typeof file.content === 'string' ? file.content : '');
      tryInsert(normalized, bytes);
    }
  }

  if (binaryAssets && typeof binaryAssets === 'object') {
    for (const [rawPath, bytes] of Object.entries(binaryAssets)) {
      if (!(bytes instanceof Uint8Array)) {
        errors.push(`Invalid binary asset buffer for "${rawPath}".`);
        continue;
      }
      tryInsert(rawPath, bytes);
    }
  }

  return { assets, unsafePaths, rejectedOversized, totalBytes, errors };
}

function isDotNetRuntimeHostAsset(category: string, name: string): boolean {
  if (category === 'wasmNative' || category === 'jsModuleNative' || category === 'jsModuleRuntime') {
    return true;
  }
  return /^dotnet(?:\.[a-z0-9_-]+)*\.(?:js|wasm)$/i.test(name);
}

/**
 * Full end-to-end validation and real cryptographic SHA-256/384/512 verification
 * for a precompiled .NET WASM / Blazor WASM workspace bundle.
 */
export async function verifyDotNetBundle(
  files: ProjectFile[],
  options?: {
    binaryAssets?: Record<string, Uint8Array>;
    requireAllSri?: boolean;
  },
): Promise<DotNetBundleVerificationResult> {
  const extracted = extractDotNetAssetBytes(files, options?.binaryAssets);
  const paths = Array.from(extracted.assets.keys());

  const bootManifestPath =
    paths.find((p) => /(^|\/)_framework\/(?:blazor|dotnet)\.boot\.json$/i.test(p)) ?? null;
  const dotnetJsPath =
    paths.find((p) => /(^|\/)_framework\/dotnet\.js$/i.test(p)) ?? null;
  const blazorJsPath =
    paths.find((p) => /(^|\/)_framework\/blazor\.webassembly\.js$/i.test(p)) ?? null;
  const loaderPath = dotnetJsPath ?? blazorJsPath;
  const indexHtmlPath =
    paths.find((p) => /(^|\/)index\.html$/i.test(p)) ?? null;

  const bundleRootPrefix = bootManifestPath
    ? bootManifestPath.replace(/_framework\/(?:blazor|dotnet)\.boot\.json$/i, '')
    : loaderPath
      ? loaderPath.replace(/_framework\/(?:blazor\.webassembly|dotnet)\.js$/i, '')
      : '';

  const isBlazor =
    Boolean(blazorJsPath) ||
    Boolean(bootManifestPath && /blazor\.boot\.json$/i.test(bootManifestPath)) ||
    paths.some((p) => /\.razor$/i.test(p));

  const verifiedAssets: DotNetVerifiedAsset[] = [];
  const corruptedAssets: DotNetCorruptedAsset[] = [];
  const missingAssets: DotNetMissingAsset[] = [];
  const unverifiedAssets: DotNetUnverifiedAsset[] = [];
  const unsafePaths = [...extracted.unsafePaths];
  const errors = [...extracted.errors];

  const baseFail = (extraErrors: string[] = []): DotNetBundleVerificationResult => ({
    ok: false,
    sriStatus: 'failed',
    bootManifestPath,
    loaderPath,
    dotnetJsPath,
    blazorJsPath,
    indexHtmlPath,
    bundleRootPrefix,
    entryAssembly: null,
    isBlazor,
    manifest: null,
    assets: extracted.assets,
    verifiedAssets,
    corruptedAssets,
    missingAssets,
    unverifiedAssets,
    unsafePaths,
    rejectedOversized: extracted.rejectedOversized,
    errors: [...errors, ...extraErrors],
    totalBundleBytes: extracted.totalBytes,
    assemblyCount: 0,
    wasmNativeCount: 0,
  });

  if (unsafePaths.length > 0 || extracted.rejectedOversized.length > 0) {
    return baseFail();
  }

  if (!bootManifestPath) {
    return baseFail(['Missing _framework/blazor.boot.json or _framework/dotnet.boot.json manifest.']);
  }

  if (!dotnetJsPath) {
    return baseFail(['Missing _framework/dotnet.js ES module host loader.']);
  }

  const manifestBytes = extracted.assets.get(bootManifestPath);
  if (!manifestBytes) {
    return baseFail([`Boot manifest bytes missing for ${bootManifestPath}.`]);
  }

  const manifestText = new TextDecoder('utf-8', { fatal: false }).decode(manifestBytes);
  const manifestValidation = parseAndValidateDotNetBootManifest(manifestText, bootManifestPath);
  if (manifestValidation.unsafePaths.length > 0) {
    unsafePaths.push(...manifestValidation.unsafePaths);
  }
  if (!manifestValidation.valid || !manifestValidation.manifest) {
    return baseFail(manifestValidation.errors);
  }

  const manifest = manifestValidation.manifest;
  const entryAssembly = manifestValidation.entryAssembly;

  let assemblyCount = 0;
  let wasmNativeCount = 0;

  for (const entry of manifestValidation.resourceEntries) {
    if (entry.category === 'assembly' || entry.category === 'coreAssembly') assemblyCount += 1;
    if (entry.category === 'wasmNative') wasmNativeCount += 1;

    const bytes = extracted.assets.get(entry.resolvedPath);
    if (!bytes) {
      missingAssets.push({
        path: entry.resolvedPath,
        category: entry.category,
        reason: `Manifest-declared asset missing from workspace: ${entry.resolvedPath}`,
      });
      continue;
    }

    if (!entry.integrity) {
      unverifiedAssets.push({
        path: entry.resolvedPath,
        category: entry.category,
        reason: 'No SRI hash declared in boot manifest; integrity is unverified.',
      });
      continue;
    }

    const sriCheck = await verifySriDigest(bytes, entry.integrity);
    if (!sriCheck.ok) {
      corruptedAssets.push({
        path: entry.resolvedPath,
        category: entry.category,
        algorithm: sriCheck.algorithm,
        expectedHash: entry.integrity,
        actualHash: sriCheck.actual,
        reason: sriCheck.reason || 'SRI digest verification failed.',
      });
      continue;
    }

    verifiedAssets.push({
      path: entry.resolvedPath,
      category: entry.category,
      algorithm: sriCheck.algorithm!,
      expectedHash: sriCheck.expected!,
      actualHash: sriCheck.actual!,
      byteLength: bytes.byteLength,
    });
  }

  if (corruptedAssets.length > 0) {
    for (const c of corruptedAssets) {
      errors.push(`Corrupted asset rejected (${c.path}): ${c.reason}`);
    }
  }

  if (missingAssets.length > 0) {
    for (const m of missingAssets) {
      errors.push(`Missing required asset (${m.path}): ${m.reason}`);
    }
  }

  // Verify entry assembly exists (either .dll or .wasm Webcil variant)
  const fwDir = getFrameworkDirFromManifestPath(bootManifestPath);
  if (entryAssembly) {
    const candidates = [
      `${fwDir}${entryAssembly}`,
      `${fwDir}${entryAssembly.replace(/\.dll$/i, '.wasm')}`,
      `${fwDir}${entryAssembly}.wasm`,
      `${fwDir}${entryAssembly}.dll`,
    ];
    const hasEntry = candidates.some((c) => extracted.assets.has(c));
    if (!hasEntry) {
      errors.push(`Entry assembly "${entryAssembly}" not found under ${fwDir}.`);
    }
  }

  // Check runtime host wasm magic header (\0asm) on wasmNative assets
  for (const [assetPath, bytes] of extracted.assets.entries()) {
    const baseName = assetPath.slice(assetPath.lastIndexOf('/') + 1);
    if (/\.wasm$/i.test(baseName) && isDotNetRuntimeHostAsset('wasmNative', baseName)) {
      if (
        bytes.byteLength < 8 ||
        bytes[0] !== 0x00 ||
        bytes[1] !== 0x61 ||
        bytes[2] !== 0x73 ||
        bytes[3] !== 0x6d
      ) {
        errors.push(`Invalid WebAssembly magic header in native runtime binary "${assetPath}".`);
      }
    }
  }

  if (options?.requireAllSri && unverifiedAssets.length > 0) {
    errors.push(
      `Strict integrity mode rejected ${unverifiedAssets.length} manifest asset(s) lacking SRI digests: ${unverifiedAssets.map((u) => u.path).slice(0, 5).join(', ')}`,
    );
  }

  const failed =
    errors.length > 0 ||
    corruptedAssets.length > 0 ||
    missingAssets.length > 0 ||
    unsafePaths.length > 0;

  const sriStatus: DotNetBundleVerificationResult['sriStatus'] = failed
    ? 'failed'
    : unverifiedAssets.length > 0 || verifiedAssets.length === 0
      ? 'partial-unverified'
      : 'verified';

  return {
    ok: !failed,
    sriStatus,
    bootManifestPath,
    loaderPath,
    dotnetJsPath,
    blazorJsPath,
    indexHtmlPath,
    bundleRootPrefix,
    entryAssembly,
    isBlazor,
    manifest,
    assets: extracted.assets,
    verifiedAssets,
    corruptedAssets,
    missingAssets,
    unverifiedAssets,
    unsafePaths,
    rejectedOversized: extracted.rejectedOversized,
    errors,
    totalBundleBytes: extracted.totalBytes,
    assemblyCount,
    wasmNativeCount,
  };
}

/**
 * Mime type resolver for verified in-memory `_framework/` assets.
 */
export function mimeTypeForDotNetAsset(assetPath: string): string {
  const lower = assetPath.toLowerCase();
  if (lower.endsWith('.wasm')) return 'application/wasm';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.ico')) return 'image/x-icon';
  return 'application/octet-stream';
}

/**
 * Builds the strict local-only Content-Security-Policy for the sandboxed Blazor WASM iframe.
 * Zero external origins allowed; `blob:` and `wasm-unsafe-eval` enabled strictly for
 * verified in-memory runtime modules and WebAssembly compilation.
 */
export function buildBlazorSandboxCsp(): string {
  return "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data: blob:; connect-src blob: data:; form-action 'none';";
}

/**
 * Builds the isolated Web Worker script that boots a genuine precompiled .NET 8/9
 * `dotnet.js` runtime inside an opaque-origin sandboxed iframe with zero network access.
 * All `_framework/*` assets are supplied as already-verified in-memory bytes.
 */
export function buildDotNetWorkerScript(): string {
  // Zero external URL prefixes allowed — strictly local verified in-memory bundle only.
  return `
const __DOTNET_ALLOWED_ORIGINS__ = [];
const __origFetch__ = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
const __origBlobUrls__ = [];

let __assetMap__ = new Map();
let __blobUrlMap__ = new Map();
let __runtimeHandle__ = null;
let __bootConfig__ = null;
let __fwPrefix__ = '_framework/';

// Opaque-origin sandbox shim: dotnet.js calls new URL(rel, import.meta.url) where
// import.meta.url is "blob:null/<uuid>". Resolve against a non-routable local base so
// our verified in-memory resource loader / fetch handler intercepts every request.
const __OrigURL__ = self.URL;
const __SAFE_BASE__ = 'https://gb-dotnet-local.invalid/_framework/';
function __SafeURL__(input, base) {
  if (typeof base === 'string' && (base.indexOf('blob:null') === 0 || base === 'about:srcdoc' || base.indexOf('about:') === 0 || base === '')) {
    base = __SAFE_BASE__;
  } else if (base instanceof __OrigURL__ && base.href.indexOf('blob:null') === 0) {
    base = __SAFE_BASE__;
  }
  return base !== undefined ? new __OrigURL__(input, base) : new __OrigURL__(input);
}
__SafeURL__.prototype = __OrigURL__.prototype;
__SafeURL__.createObjectURL = __OrigURL__.createObjectURL.bind(__OrigURL__);
__SafeURL__.revokeObjectURL = __OrigURL__.revokeObjectURL.bind(__OrigURL__);
if (typeof __OrigURL__.canParse === 'function') __SafeURL__.canParse = __OrigURL__.canParse.bind(__OrigURL__);
try { self.URL = __SafeURL__; } catch {}

function __b64ToBytes__(b64) {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function __mimeFor__(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.wasm')) return 'application/wasm';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function __revokeAllBlobs__() {
  for (const url of __origBlobUrls__) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  __origBlobUrls__.length = 0;
  __blobUrlMap__.clear();
}

function __resolveAssetBytes__(rawNameOrUrl) {
  const s = String(rawNameOrUrl || '');
  if (!s) return null;
  if (__assetMap__.has(s)) return { name: s, bytes: __assetMap__.get(s) };
  const stripped = s.replace(/^blob:[^/]*\\//, '').replace(/^https?:\\/\\/[^/]+\\//, '').replace(/^\\/+/, '').replace(/^\\.\\//, '').split('?')[0].split('#')[0];
  if (__assetMap__.has(stripped)) return { name: stripped, bytes: __assetMap__.get(stripped) };
  const base = stripped.slice(stripped.lastIndexOf('/') + 1);
  if (base && __assetMap__.has(base)) return { name: base, bytes: __assetMap__.get(base) };
  if (base && __assetMap__.has(__fwPrefix__ + base)) return { name: __fwPrefix__ + base, bytes: __assetMap__.get(__fwPrefix__ + base) };
  for (const [k, v] of __assetMap__.entries()) {
    if (k.endsWith('/' + base) || k === stripped) return { name: k, bytes: v };
  }
  return null;
}

function __getOrCreateBlobUrl__(key, bytes, mime) {
  if (__blobUrlMap__.has(key)) return __blobUrlMap__.get(key);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  __blobUrlMap__.set(key, url);
  __origBlobUrls__.push(url);
  return url;
}

function __rewriteModuleImports__(codeText) {
  // Rewrite relative static/dynamic ES module imports inside verified _framework/*.js
  // to their corresponding in-memory verified Blob URLs so no external/relative network fetch happens.
  return codeText.replace(
    /((?:import|export)\\s+(?:[^'"]*?\\s+from\\s+)?['"]|import\\s*\\(\\s*['"])(\\.\\/[^'"]+?\\.m?js)(['"])/g,
    (full, pre, rel, post) => {
      const targetName = rel.replace(/^\\.\\//, '');
      const found = __resolveAssetBytes__(targetName);
      if (found) {
        const rewritten = __rewriteModuleImports__(new TextDecoder('utf-8').decode(found.bytes));
        const bUrl = __getOrCreateBlobUrl__('mod:' + found.name, new TextEncoder().encode(rewritten), 'application/javascript; charset=utf-8');
        return pre + bUrl + post;
      }
      return full;
    }
  );
}

// Strict sandbox network lockdown: allow only verified blob:/data: local assets.
if (__origFetch__) {
  const __safeFetch__ = (input, init) => {
    const raw = typeof input === 'string'
      ? input
      : (input instanceof URL ? input.href : (input && typeof input.url === 'string' ? input.url : ''));
    if (raw.startsWith('blob:') || raw.startsWith('data:')) {
      return __origFetch__(input, init);
    }
    const localHit = __resolveAssetBytes__(raw);
    if (localHit) {
      return Promise.resolve(new Response(localHit.bytes.slice(), {
        status: 200,
        headers: { 'Content-Type': __mimeFor__(localHit.name) },
      }));
    }
    return Promise.reject(new Error('Sandbox network policy blocked outbound fetch inside .NET WASM worker: ' + String(raw).slice(0, 120)));
  };
  try { Object.defineProperty(self, 'fetch', { configurable: false, writable: false, value: __safeFetch__ }); }
  catch { self.fetch = __safeFetch__; }
}

for (const apiName of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'BroadcastChannel', 'SharedWorker', 'Worker']) {
  const blocker = function () {
    throw new Error('Sandbox security policy disables ' + apiName + ' inside .NET WASM worker.');
  };
  try { Object.defineProperty(self, apiName, { configurable: false, writable: false, value: blocker }); }
  catch {}
}
for (const storageProp of ['indexedDB', 'caches']) {
  try { Object.defineProperty(self, storageProp, { configurable: false, get() { return undefined; } }); }
  catch {}
}

let __stdoutBuf__ = [];
let __stderrBuf__ = [];

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      __revokeAllBlobs__();
      __assetMap__ = new Map();
      __runtimeHandle__ = null;
      __fwPrefix__ = (payload && payload.fwPrefix) || '_framework/';
      const entries = (payload && payload.assets) || [];
      for (const entry of entries) {
        const bytes = entry.bytes instanceof Uint8Array
          ? entry.bytes
          : (entry.b64 ? __b64ToBytes__(entry.b64) : new Uint8Array(0));
        __assetMap__.set(entry.path, bytes);
      }
      __bootConfig__ = (payload && payload.bootConfig) || null;
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: { ready: true, assetCount: __assetMap__.size },
      });
      return;
    }

    if (method === 'execute') {
      const t0 = performance.now();
      __stdoutBuf__ = [];
      __stderrBuf__ = [];
      const dotnetJsPath = (payload && payload.dotnetJsPath) || '_framework/dotnet.js';
      const entryAssembly = (payload && payload.entryAssembly) || (__bootConfig__ && (__bootConfig__.mainAssemblyName || __bootConfig__.entryAssembly));
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const env = (payload && payload.env && typeof payload.env === 'object') ? payload.env : {};

      const dotnetEntry = __resolveAssetBytes__(dotnetJsPath);
      if (!dotnetEntry) {
        throw new Error('Missing verified _framework/dotnet.js loader inside worker.');
      }

      self.postMessage({ kind: 'progress', label: 'Loading .NET WebAssembly host module...' });

      const dotnetSrc = __rewriteModuleImports__(new TextDecoder('utf-8').decode(dotnetEntry.bytes));
      const dotnetBlobUrl = __getOrCreateBlobUrl__('entry:' + dotnetEntry.name, new TextEncoder().encode(dotnetSrc), 'application/javascript; charset=utf-8');

      // Import verified dotnet.js ES module
      const dotnetMod = await import(dotnetBlobUrl);
      if (!dotnetMod || !dotnetMod.dotnet) {
        throw new Error('Loaded dotnet.js does not export a compatible .NET 8/9 "dotnet" builder.');
      }

      // Normalize config for dotnet.withConfig() — strip integrity fields only because
      // every asset byte was ALREADY cryptographically verified with SHA-256/384/512 on host
      // and is served purely from in-memory verified bytes (no network fetch).
      const safeConfig = JSON.parse(JSON.stringify(__bootConfig__ || {}));
      safeConfig.cacheBootResources = false;
      if (entryAssembly && !safeConfig.mainAssemblyName) {
        safeConfig.mainAssemblyName = entryAssembly;
      }
      if (safeConfig.resources && typeof safeConfig.resources === 'object') {
        for (const [cat, map] of Object.entries(safeConfig.resources)) {
          if (cat === 'hash' || cat === 'fingerprinting' || cat === 'satelliteResources' || cat === 'extensions' || cat === 'vfs') continue;
          if (map && typeof map === 'object') {
            for (const k of Object.keys(map)) {
              // Empty string prevents browser fetch SRI mismatch on synthetic blob/Response wrapper
              map[k] = '';
            }
          }
        }
      }

      const origConsoleLog = console.log;
      const origConsoleWarn = console.warn;
      const origConsoleError = console.error;
      const pushOut = (line) => {
        const s = String(line ?? '');
        __stdoutBuf__.push(s);
        self.postMessage({ kind: 'log', level: 'info', message: s });
      };
      const pushErr = (line) => {
        const s = String(line ?? '');
        __stderrBuf__.push(s);
        self.postMessage({ kind: 'log', level: 'error', message: s });
      };
      console.log = (...a) => pushOut(a.map(String).join(' '));
      console.warn = (...a) => {
        const s = a.map(String).join(' ');
        __stderrBuf__.push(s);
        self.postMessage({ kind: 'log', level: 'warn', message: s });
      };
      console.error = (...a) => pushErr(a.map(String).join(' '));

      let exitCode = 0;
      let runtimeError = null;
      let ranManagedMain = false;
      try {
        self.postMessage({ kind: 'progress', label: 'Booting Mono .NET WebAssembly runtime...' });
        let builder = dotnetMod.dotnet
          .withConfig(safeConfig)
          .withModuleConfig({
            print: pushOut,
            printErr: pushErr,
          })
          .withResourceLoader((type, name, defaultUri, integrity, behavior) => {
            const hit = __resolveAssetBytes__(name) || __resolveAssetBytes__(defaultUri);
            if (!hit) {
              throw new Error('Verified .NET resource not found in bundle: ' + String(name || defaultUri));
            }
            const mime = __mimeFor__(hit.name);
            if (
              type === 'dotnetjs' ||
              type === 'js-module-runtime' ||
              type === 'js-module-native' ||
              type === 'js-module-threads' ||
              behavior === 'js-module-dotnet' ||
              mime.indexOf('javascript') !== -1
            ) {
              const modSrc = __rewriteModuleImports__(new TextDecoder('utf-8').decode(hit.bytes));
              return __getOrCreateBlobUrl__('res:' + hit.name, new TextEncoder().encode(modSrc), 'application/javascript; charset=utf-8');
            }
            return new Response(hit.bytes.slice(), {
              status: 200,
              headers: { 'Content-Type': mime },
            });
          });

        if (args.length > 0 && typeof builder.withApplicationArguments === 'function') {
          builder = builder.withApplicationArguments(...args);
        }
        if (typeof builder.withEnvironmentVariables === 'function' && Object.keys(env).length > 0) {
          builder = builder.withEnvironmentVariables(env);
        } else if (typeof builder.withEnvironmentVariable === 'function') {
          for (const [k, v] of Object.entries(env)) {
            builder = builder.withEnvironmentVariable(k, String(v));
          }
        }

        const api = await builder.create();
        __runtimeHandle__ = api;
        self.postMessage({ kind: 'progress', label: 'Executing managed entry point...' });
        const mainName = entryAssembly || safeConfig.mainAssemblyName || safeConfig.entryAssembly;
        if (typeof api.runMain === 'function' && mainName) {
          ranManagedMain = true;
          const rc = await api.runMain(mainName, args);
          exitCode = typeof rc === 'number' ? rc : 0;
        } else if (typeof api.runMainAndExit === 'function' && mainName) {
          ranManagedMain = true;
          const rc = await api.runMainAndExit(mainName, args);
          exitCode = typeof rc === 'number' ? rc : 0;
        } else {
          throw new Error('.NET runtime booted but no runnable entry point API (runMain) was exposed.');
        }
      } catch (err) {
        if (err && typeof err.status === 'number') {
          exitCode = err.status;
          if (exitCode !== 0 && err.message && !String(err.message).includes('Program exited')) {
            runtimeError = err.message;
            __stderrBuf__.push(String(err.message));
          }
        } else {
          exitCode = 1;
          runtimeError = err && err.message ? err.message : String(err);
          __stderrBuf__.push(runtimeError);
        }
      } finally {
        console.log = origConsoleLog;
        console.warn = origConsoleWarn;
        console.error = origConsoleError;
      }

      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          ok: exitCode === 0 && !runtimeError,
          stdout: __stdoutBuf__.join('\\n') + (__stdoutBuf__.length ? '\\n' : ''),
          stderr: __stderrBuf__.join('\\n') + (__stderrBuf__.length ? '\\n' : ''),
          exitCode,
          durationMs,
          error: runtimeError || undefined,
          realManagedExecution: ranManagedMain,
        },
      });
      return;
    }

    if (method === 'dispose') {
      __revokeAllBlobs__();
      __assetMap__.clear();
      __runtimeHandle__ = null;
      self.postMessage({ kind: 'response', id, ok: true, result: { disposed: true } });
      return;
    }

    throw new Error('Unknown .NET worker method: ' + method);
  } catch (err) {
    self.postMessage({
      kind: 'response',
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
`;
}

/**
 * Builds a self-contained opaque-origin `srcDoc` HTML document that genuinely boots
 * a verified precompiled Blazor WebAssembly bundle entirely inside the browser
 * preview iframe (`sandbox="allow-scripts allow-forms"`, zero external network egress).
 */
export function buildBlazorSandboxHtml(
  bundle: DotNetBundleVerificationResult,
  options?: { args?: string[] },
): string {
  const indexHtmlBytes = bundle.indexHtmlPath ? bundle.assets.get(bundle.indexHtmlPath) : undefined;
  let baseHtml = indexHtmlBytes
    ? new TextDecoder('utf-8').decode(indexHtmlBytes)
    : '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Blazor WASM</title></head><body><div id="app">Loading...</div></body></html>';

  // Strip any existing CSP meta tag and base href to enforce our verified local-only sandbox CSP
  baseHtml = baseHtml
    .replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '')
    .replace(/<base\s+[^>]*>/gi, '');

  // Prepare verified asset map payload (path -> base64)
  const assetPayload: Record<string, string> = {};
  const mimePayload: Record<string, string> = {};
  for (const [assetPath, bytes] of bundle.assets.entries()) {
    // Strip optional bundle root prefix so `_framework/...` and `css/...` resolve cleanly
    const rel =
      bundle.bundleRootPrefix && assetPath.startsWith(bundle.bundleRootPrefix)
        ? assetPath.slice(bundle.bundleRootPrefix.length)
        : assetPath;
    if (rel === 'index.html') continue;
    assetPayload[rel] = encodeBytesToBase64(bytes);
    mimePayload[rel] = mimeTypeForDotNetAsset(rel);
  }

  // Prepare sanitized boot manifest JSON (integrity cleared ONLY because bytes were already
  // cryptographically SHA-256/384/512 verified before constructing this sandbox payload)
  const bootConfig = bundle.manifest ? JSON.parse(JSON.stringify(bundle.manifest)) : null;
  if (bootConfig) {
    // Verified assets are served exclusively from in-memory bytes; disable CacheStorage.
    bootConfig.cacheBootResources = false;
  }
  if (bootConfig && bootConfig.resources && typeof bootConfig.resources === 'object') {
    for (const [cat, map] of Object.entries(bootConfig.resources)) {
      if (cat === 'hash' || cat === 'fingerprinting' || cat === 'satelliteResources' || cat === 'extensions' || cat === 'vfs') continue;
      if (map && typeof map === 'object') {
        for (const k of Object.keys(map as Record<string, unknown>)) {
          (map as Record<string, string>)[k] = '';
        }
      }
    }
    const bootRel = bundle.bootManifestPath
      ? bundle.bundleRootPrefix && bundle.bootManifestPath.startsWith(bundle.bundleRootPrefix)
        ? bundle.bootManifestPath.slice(bundle.bundleRootPrefix.length)
        : bundle.bootManifestPath
      : '_framework/blazor.boot.json';
    const rewrittenBootBytes = new TextEncoder().encode(JSON.stringify(bootConfig));
    assetPayload[bootRel] = encodeBytesToBase64(rewrittenBootBytes);
    mimePayload[bootRel] = 'application/json; charset=utf-8';
  }

  // Inline local stylesheets referenced in index.html
  baseHtml = baseHtml.replace(/<link\b([^>]*)>/gi, (_full, attrs: string) => {
    if (!/rel=["']stylesheet["']/i.test(attrs)) return '';
    const hrefMatch = /href=["']([^"']+)["']/i.exec(attrs);
    if (!hrefMatch) return '';
    const href = hrefMatch[1].replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0];
    if (/^https?:\/\//i.test(hrefMatch[1]) || hrefMatch[1].startsWith('//')) return '';
    const fullKey = bundle.bundleRootPrefix ? `${bundle.bundleRootPrefix}${href}` : href;
    const cssBytes = bundle.assets.get(fullKey) ?? bundle.assets.get(href);
    if (!cssBytes) return '';
    const cssText = new TextDecoder('utf-8').decode(cssBytes).replace(/<\/style/gi, '<\\/style');
    return `<style data-gb-verified="${href.replace(/"/g, '')}">${cssText}</style>`;
  });

  // Remove external scripts and prevent autostart on blazor.webassembly.js (we boot it via loadBootResource)
  let blazorLoaderRel = '';
  baseHtml = baseHtml.replace(
    /<script\b([^>]*?)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (_full, _pre: string, src: string) => {
      if (/^https?:\/\//i.test(src) || src.startsWith('//')) return '';
      const clean = src.replace(/^\.\//, '').replace(/^\/+/, '').split('?')[0];
      if (/blazor\.webassembly\.js$/i.test(clean)) {
        blazorLoaderRel = clean;
      }
      return '';
    },
  );

  const csp = buildBlazorSandboxCsp();
  const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const dynamicArgs = options?.args ?? [];

  const bootstrapScript = `<script>
(function() {
  var ASSETS_B64 = ${safeJson(assetPayload)};
  var ASSETS_MIME = ${safeJson(mimePayload)};
  var BOOT_CONFIG = ${safeJson(bootConfig)};
  var BLAZOR_LOADER = ${safeJson(blazorLoaderRel || '_framework/blazor.webassembly.js')};
  var BOOT_ARGS = ${safeJson(dynamicArgs)};
  var blobUrls = {};
  var decoded = {};

  // Opaque-origin sandbox shim for dotnet.js locateFile / new URL(rel, "blob:null/...").
  // Non-routable .invalid origin is intercepted exclusively by the verified fetch handler below.
  var OrigURL = window.URL;
  var SAFE_BASE = 'https://gb-dotnet-local.invalid/_framework/';
  function SafeURL(input, base) {
    if (typeof base === 'string' && (base.indexOf('blob:null') === 0 || base === 'about:srcdoc' || base.indexOf('about:') === 0 || base === '')) {
      base = SAFE_BASE;
    } else if (base instanceof OrigURL && base.href.indexOf('blob:null') === 0) {
      base = SAFE_BASE;
    }
    return base !== undefined ? new OrigURL(input, base) : new OrigURL(input);
  }
  SafeURL.prototype = OrigURL.prototype;
  SafeURL.createObjectURL = OrigURL.createObjectURL.bind(OrigURL);
  SafeURL.revokeObjectURL = OrigURL.revokeObjectURL.bind(OrigURL);
  if (typeof OrigURL.canParse === 'function') SafeURL.canParse = OrigURL.canParse.bind(OrigURL);
  try { window.URL = SafeURL; } catch (e) {}
  // Disable CacheStorage cleanly inside opaque-origin sandbox so dotnet.js does not hit SecurityError.
  try { Object.defineProperty(window, 'caches', { configurable: false, get: function() { return undefined; } }); } catch (e) {}
  try { Object.defineProperty(window, 'indexedDB', { configurable: false, get: function() { return undefined; } }); } catch (e) {}

  function postEvent(kind, payload) {
    try {
      window.parent.postMessage({ __gbDotNetEvent: true, kind: kind, payload: payload }, '*');
    } catch (e) {}
  }

  function b64ToBytes(b64) {
    if (!b64) return new Uint8Array(0);
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function lookupAsset(raw) {
    var s = String(raw || '').split('?')[0].split('#')[0];
    s = s.replace(new RegExp('^https?://[^/]+/'), '');
    s = s.replace(new RegExp('^blob:[^/]*/'), '');
    while (s.indexOf('./') === 0) s = s.slice(2);
    while (s.charAt(0) === '/') s = s.slice(1);
    if (Object.prototype.hasOwnProperty.call(ASSETS_B64, s)) return s;
    var base = s.slice(s.lastIndexOf('/') + 1);
    if (base && Object.prototype.hasOwnProperty.call(ASSETS_B64, '_framework/' + base)) return '_framework/' + base;
    if (base && Object.prototype.hasOwnProperty.call(ASSETS_B64, base)) return base;
    var keys = Object.keys(ASSETS_B64);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].endsWith('/' + base) && base) return keys[i];
    }
    return null;
  }

  function getBytes(key) {
    if (!decoded[key]) decoded[key] = b64ToBytes(ASSETS_B64[key]);
    return decoded[key];
  }

  function rewriteImports(code) {
    var importRe = new RegExp('((?:import|export)\\\\s+(?:[^' + String.fromCharCode(39, 34) + ']*?\\\\s+from\\\\s+)?[' + String.fromCharCode(39, 34) + ']|import\\\\s*\\\\(\\\\s*[' + String.fromCharCode(39, 34) + '])(\\\\.\\\\/[^' + String.fromCharCode(39, 34) + ']+?\\\\.m?js)([' + String.fromCharCode(39, 34) + '])', 'g');
    return code.replace(importRe, function(full, pre, rel, post) {
        var found = lookupAsset('_framework/' + rel.slice(2)) || lookupAsset(rel);
        if (found) {
          return pre + getBlobUrl(found, true) + post;
        }
        return full;
      }
    );
  }

  function getBlobUrl(key, isModule) {
    var cacheKey = key + (isModule ? ':mod' : '');
    if (blobUrls[cacheKey]) return blobUrls[cacheKey];
    var bytes = getBytes(key);
    var mime = ASSETS_MIME[key] || 'application/octet-stream';
    if (isModule && mime.indexOf('javascript') !== -1) {
      var rewritten = rewriteImports(new TextDecoder('utf-8').decode(bytes));
      bytes = new TextEncoder().encode(rewritten);
    }
    var url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    blobUrls[cacheKey] = url;
    return url;
  }

  // Override fetch strictly to serve verified in-memory bundle assets; block external network.
  var origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  window.fetch = function(input, init) {
    var raw = typeof input === 'string'
      ? input
      : (input instanceof URL ? input.href : (input && input.url) || '');
    if (raw.indexOf('blob:') === 0 || raw.indexOf('data:') === 0) {
      return origFetch(input, init);
    }
    var key = lookupAsset(raw);
    if (key) {
      return Promise.resolve(new Response(getBytes(key).slice(), {
        status: 200,
        headers: { 'Content-Type': ASSETS_MIME[key] || 'application/octet-stream' }
      }));
    }
    postEvent('blocked_fetch', { url: String(raw).slice(0, 120) });
    return Promise.reject(new Error('Sandbox blocked unverified/external fetch: ' + String(raw).slice(0, 120)));
  };

  window.addEventListener('error', function(ev) {
    postEvent('error', { message: ev && ev.message ? ev.message : 'Blazor runtime error' });
  });
  window.addEventListener('unhandledrejection', function(ev) {
    var msg = ev && ev.reason ? (ev.reason.message || String(ev.reason)) : 'Unhandled rejection';
    postEvent('error', { message: msg });
  });

  var origLog = console.log.bind(console);
  var origErr = console.error.bind(console);
  console.log = function() {
    var msg = Array.prototype.slice.call(arguments).map(String).join(' ');
    postEvent('stdout', { message: msg });
    origLog.apply(console, arguments);
  };
  console.error = function() {
    var msg = Array.prototype.slice.call(arguments).map(String).join(' ');
    postEvent('stderr', { message: msg });
    origErr.apply(console, arguments);
  };

  function startBlazor() {
    var loaderKey = lookupAsset(BLAZOR_LOADER);
    if (!loaderKey) {
      postEvent('error', { message: 'Missing verified Blazor loader: ' + BLAZOR_LOADER });
      return;
    }
    var scriptEl = document.createElement('script');
    scriptEl.setAttribute('autostart', 'false');
    scriptEl.src = getBlobUrl(loaderKey, false);
    scriptEl.onload = function() {
      if (!window.Blazor || typeof window.Blazor.start !== 'function') {
        postEvent('error', { message: 'Loaded Blazor script did not expose window.Blazor.start.' });
        return;
      }
      // Align Blazor NavigationManager base URI and location inside opaque-origin srcDoc
      // so @page "/" routes resolve cleanly without requiring allow-same-origin.
      var virtualRoot = 'https://gb-dotnet-local.invalid/';
      if (window.Blazor && window.Blazor._internal && window.Blazor._internal.navigationManager) {
        window.Blazor._internal.navigationManager.getBaseURI = function() { return virtualRoot; };
        window.Blazor._internal.navigationManager.getLocationHref = function() { return virtualRoot; };
      }
      postEvent('progress', { message: 'Starting Blazor WebAssembly...' });
      window.Blazor.start({
        configureRuntime: function(dotnet) {
          if (BOOT_CONFIG && typeof dotnet.withConfig === 'function') {
            dotnet.withConfig(BOOT_CONFIG);
          }
        },
        loadBootResource: function(type, name, defaultUri, integrity) {
          var key = lookupAsset('_framework/' + name) || lookupAsset(name) || lookupAsset(defaultUri);
          if (!key) {
            throw new Error('Verified Blazor resource missing: ' + name);
          }
          if (type === 'dotnetjs' || String(name).endsWith('.js') || String(name).endsWith('.mjs')) {
            return getBlobUrl(key, true);
          }
          return new Response(getBytes(key).slice(), {
            status: 200,
            headers: { 'Content-Type': ASSETS_MIME[key] || 'application/octet-stream' }
          });
        },
        applicationArgs: BOOT_ARGS
      }).then(function() {
        postEvent('ready', { message: 'Blazor WebAssembly started from verified bundle.' });
      }).catch(function(err) {
        postEvent('error', { message: err && err.message ? err.message : String(err) });
      });
    };
    scriptEl.onerror = function() {
      postEvent('error', { message: 'Failed to load Blazor WebAssembly script blob.' });
    };
    document.body.appendChild(scriptEl);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startBlazor);
  } else {
    startBlazor();
  }
})();
</script>`;

  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}">`;
  if (/<head[^>]*>/i.test(baseHtml)) {
    baseHtml = baseHtml.replace(/<head[^>]*>/i, (m) => `${m}${metaTag}`);
  } else {
    baseHtml = `${metaTag}${baseHtml}`;
  }
  if (/<\/body>/i.test(baseHtml)) {
    baseHtml = baseHtml.replace(/<\/body>/i, `${bootstrapScript}</body>`);
  } else {
    baseHtml += bootstrapScript;
  }
  return baseHtml;
}

export interface DotNetDiagnostic {
  category: string;
  title: string;
  message: string;
  remediation: string;
}

export function diagnoseDotNetOutput(stderr: string): DotNetDiagnostic | null {
  if (!stderr) return null;
  if (/integrity mismatch|SRI|corrupted asset/i.test(stderr)) {
    return {
      category: 'integrity_error',
      title: '.NET Asset Integrity Failure',
      message: 'One or more _framework/ assets failed SHA-256/384/512 verification.',
      remediation: 'Re-publish the bundle cleanly with dotnet publish and verify manifest hashes match exact file bytes.',
    };
  }
  if (/Invalid JSON|boot manifest|missing required/i.test(stderr)) {
    return {
      category: 'manifest_error',
      title: '.NET Boot Manifest Error',
      message: 'The _framework/blazor.boot.json or dotnet.boot.json manifest is invalid or incomplete.',
      remediation: 'Supply an unmodified published _framework/ directory containing dotnet.js, dotnet.native.wasm, and boot manifest.',
    };
  }
  if (/Unsafe.*path|traversal/i.test(stderr)) {
    return {
      category: 'unsafe_path',
      title: 'Unsafe .NET Asset Path Rejected',
      message: 'Manifest or workspace referenced an unsafe path outside the bundle root.',
      remediation: 'Remove traversal segments, leading slashes, drive prefixes, and external URLs from manifest paths.',
    };
  }
  if (/MR-12|source compilation/i.test(stderr)) {
    return {
      category: 'source_compile_unsupported',
      title: 'C#/Razor Source Compilation Unavailable',
      message: 'Browser-side Roslyn/MSBuild compilation is not bundled.',
      remediation: 'Compile locally with dotnet publish -r browser-wasm and load the resulting _framework/ bundle.',
    };
  }
  return null;
}

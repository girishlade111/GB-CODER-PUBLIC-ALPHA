/**
 * Build Output Explorer service (#121).
 *
 * Analyzes ACTUAL project build output artifacts (never GB Coder's own bundle).
 * Accurately distinguishes exact bytes, real CompressionStream gzip bytes,
 * imported manifest data, and unknown metadata (never fabricates gzip/module data).
 */

import type { ProjectFile } from '../../types/files.ts';

export type BuildArtifactSource = 'static-output' | 'compiler-output' | 'imported-manifest';
export type BuildOutputStatus = 'succeeded' | 'failed' | 'cancelled' | 'empty';
export type ArtifactCategory = 'js' | 'css' | 'html' | 'image' | 'wasm' | 'json' | 'other';

export interface BuildArtifact {
  path: string;
  category: ArtifactCategory;
  /** Exact raw byte length, or null when missing/unknown in imported manifest. */
  bytes: number | null;
  /** Measured via real CompressionStream('gzip') or manifest field; null if unmeasured. */
  gzipBytes: number | null;
  gzipProvenance: 'measured' | 'manifest' | 'unknown';
  /** Module attribution only when genuinely supplied by build metadata. */
  moduleAttribution: string | null;
  sharePct: number | null;
}

export interface BuildOutputRecord {
  buildId: string;
  projectId: string;
  label: string;
  source: BuildArtifactSource;
  status: BuildOutputStatus;
  createdAt: number;
  artifacts: BuildArtifact[];
  totalKnownBytes: number;
  unknownSizeCount: number;
  warnings: string[];
  byCategory: Record<ArtifactCategory, number>;
}

const enc = new TextEncoder();

export function classifyArtifactCategory(filePath: string): ArtifactCategory {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'].includes(ext)) return 'js';
  if (['css', 'scss'].includes(ext)) return 'css';
  if (['html', 'htm'].includes(ext)) return 'html';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico'].includes(ext)) return 'image';
  if (ext === 'wasm') return 'wasm';
  if (ext === 'json') return 'json';
  return 'other';
}

export function measureProjectFileExactBytes(file: Pick<ProjectFile, 'content' | 'encoding'>): number {
  const content = file.content ?? '';
  if (!content) return 0;
  if (file.encoding === 'base64' || (content.startsWith('data:') && content.includes(';base64,'))) {
    const b64 = content.startsWith('data:') ? content.split(';base64,')[1] : content;
    const clean = b64.replace(/\s+/g, '');
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }
  return enc.encode(content).byteLength;
}

/**
 * Measures real gzip compressed bytes via Web CompressionStream when available.
 * Returns null if unsupported — never estimates or fabricates a gzip size.
 */
export async function measureRealGzipBytes(content: string): Promise<number | null> {
  if (typeof globalThis.CompressionStream !== 'function') return null;
  try {
    const stream = new globalThis.CompressionStream('gzip');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const writePromise = writer.write(enc.encode(content)).then(() => writer.close());
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) total += value.byteLength;
    }
    await writePromise;
    return total;
  } catch {
    return null;
  }
}

function isSafeArtifactPath(raw: string): boolean {
  const clean = (raw || '').replace(/\\/g, '/').trim();
  if (!clean || clean.startsWith('/') || clean.includes('..')) return false;
  return true;
}

function finalizeRecord(params: {
  buildId: string;
  projectId: string;
  label: string;
  source: BuildArtifactSource;
  status: BuildOutputStatus;
  rawArtifacts: Array<{
    path: string;
    bytes: number | null;
    gzipBytes?: number | null;
    gzipProvenance?: 'measured' | 'manifest' | 'unknown';
    moduleAttribution?: string | null;
  }>;
  warnings?: string[];
}): BuildOutputRecord {
  const warnings = [...(params.warnings ?? [])];
  const seen = new Set<string>();
  const deduped: BuildArtifact[] = [];

  for (const item of params.rawArtifacts) {
    const clean = (item.path || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!isSafeArtifactPath(clean)) {
      warnings.push(`Rejected invalid artifact path: "${item.path}".`);
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) {
      warnings.push(`Duplicate artifact path ignored: "${clean}".`);
      continue;
    }
    seen.add(key);
    const bytes = typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes >= 0
      ? Math.floor(item.bytes)
      : null;
    const gzipBytes = typeof item.gzipBytes === 'number' && Number.isFinite(item.gzipBytes) && item.gzipBytes >= 0
      ? Math.floor(item.gzipBytes)
      : null;
    deduped.push({
      path: clean,
      category: classifyArtifactCategory(clean),
      bytes,
      gzipBytes,
      gzipProvenance: gzipBytes !== null ? (item.gzipProvenance ?? 'unknown') : 'unknown',
      moduleAttribution: item.moduleAttribution?.trim() || null,
      sharePct: null,
    });
  }

  let totalKnownBytes = 0;
  let unknownSizeCount = 0;
  const byCategory: Record<ArtifactCategory, number> = {
    js: 0, css: 0, html: 0, image: 0, wasm: 0, json: 0, other: 0,
  };
  for (const a of deduped) {
    if (a.bytes === null) {
      unknownSizeCount++;
    } else {
      totalKnownBytes += a.bytes;
      byCategory[a.category] += a.bytes;
    }
  }
  for (const a of deduped) {
    if (a.bytes !== null && totalKnownBytes > 0) {
      a.sharePct = Math.round((a.bytes / totalKnownBytes) * 1000) / 10;
    }
  }

  const effectiveStatus: BuildOutputStatus =
    params.status === 'succeeded' && deduped.length === 0 ? 'empty' : params.status;

  return {
    buildId: params.buildId,
    projectId: params.projectId,
    label: params.label,
    source: params.source,
    status: effectiveStatus,
    createdAt: Date.now(),
    artifacts: deduped.sort((x, y) => (y.bytes ?? -1) - (x.bytes ?? -1)),
    totalKnownBytes,
    unknownSizeCount,
    warnings,
    byCategory,
  };
}

/**
 * Analyzes actual static output artifacts from the selected user project.
 * Prefers `dist/` or `build/` when present; otherwise measures static site files
 * explicitly labeled `static-output` (never conflating with GB Coder's own bundle).
 */
export function buildStaticOutputRecord(
  projectId: string,
  files: ProjectFile[],
  label = 'Static Output Snapshot',
  status: BuildOutputStatus = 'succeeded',
): BuildOutputRecord {
  const distFiles = files.filter((f) => /^(dist|build)\//i.test(f.path.replace(/\\/g, '/')));
  const selected = distFiles.length > 0
    ? distFiles
    : files.filter((f) => !/\.schema\.json$|^api-v\d+\.json$/i.test(f.path));
  const warnings: string[] = [];
  if (distFiles.length === 0) {
    warnings.push('No dist/ or build/ directory found; displaying selected static project files with exact measured bytes.');
  }
  return finalizeRecord({
    buildId: `build-${Date.now().toString(36)}`,
    projectId,
    label,
    source: 'static-output',
    status,
    rawArtifacts: selected.map((f) => ({
      path: f.path,
      bytes: measureProjectFileExactBytes(f),
      gzipBytes: null,
      gzipProvenance: 'unknown',
      moduleAttribution: null,
    })),
    warnings,
  });
}

/**
 * Parses an explicitly imported real build manifest JSON (array or `{ buildId, status, artifacts }`).
 */
export function importBuildManifestJson(
  projectId: string,
  jsonText: string,
  label = 'Imported Build Manifest',
): { ok: boolean; record?: BuildOutputRecord; error?: string } {
  if (!jsonText || !jsonText.trim()) return { ok: false, error: 'Manifest JSON is empty.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, error: `Invalid manifest JSON: ${err instanceof Error ? err.message : String(err)}` };
  }

  let rawList: unknown[] | null = null;
  let buildId = `import-${Date.now().toString(36)}`;
  let status: BuildOutputStatus = 'succeeded';

  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.buildId === 'string' && obj.buildId.trim()) buildId = obj.buildId.trim();
    if (obj.status === 'failed' || obj.status === 'cancelled' || obj.status === 'succeeded' || obj.status === 'empty') {
      status = obj.status;
    }
    if (Array.isArray(obj.artifacts)) rawList = obj.artifacts;
  }

  if (!rawList) {
    return { ok: false, error: 'Expected JSON array of artifacts or { buildId, status, artifacts: [...] }.' };
  }

  const rawArtifacts = rawList
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((a) => ({
      path: String(a.path ?? ''),
      bytes: typeof a.bytes === 'number' ? a.bytes : null,
      gzipBytes: typeof a.gzipBytes === 'number' ? a.gzipBytes : null,
      gzipProvenance: typeof a.gzipBytes === 'number' ? ('manifest' as const) : ('unknown' as const),
      moduleAttribution: typeof a.module === 'string' ? a.module : null,
    }));

  return {
    ok: true,
    record: finalizeRecord({
      buildId,
      projectId,
      label,
      source: 'imported-manifest',
      status,
      rawArtifacts,
    }),
  };
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'Unknown';
  const sign = bytes < 0 ? '-' : '';
  const abs = Math.abs(bytes);
  if (abs < 1024) return `${sign}${Math.round(abs)} B`;
  if (abs < 1024 * 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
  return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
}

export interface FolderBreakdownEntry {
  folder: string;
  fileCount: number;
  totalBytes: number;
  gzipMeasuredBytes: number | null;
  sharePct: number;
}

export function buildFolderBreakdown(record: BuildOutputRecord): FolderBreakdownEntry[] {
  const map = new Map<string, { fileCount: number; totalBytes: number; gzipSum: number; hasGzip: boolean }>();
  for (const a of record.artifacts) {
    const norm = a.path.replace(/\\/g, '/');
    const slash = norm.lastIndexOf('/');
    const folder = slash > 0 ? norm.slice(0, slash) : '(root)';
    const cur = map.get(folder) ?? { fileCount: 0, totalBytes: 0, gzipSum: 0, hasGzip: false };
    cur.fileCount += 1;
    cur.totalBytes += a.bytes ?? 0;
    if (a.gzipBytes !== null) {
      cur.gzipSum += a.gzipBytes;
      cur.hasGzip = true;
    }
    map.set(folder, cur);
  }
  return Array.from(map.entries())
    .map(([folder, v]) => ({
      folder,
      fileCount: v.fileCount,
      totalBytes: v.totalBytes,
      gzipMeasuredBytes: v.hasGzip ? v.gzipSum : null,
      sharePct: record.totalKnownBytes > 0 ? Math.round((v.totalBytes / record.totalKnownBytes) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes);
}

export interface BuildArtifactDelta {
  path: string;
  beforeBytes: number | null;
  afterBytes: number | null;
  deltaBytes: number | null;
}

export interface BuildOutputDiff {
  previousBuildId: string;
  currentBuildId: string;
  deltaTotalBytes: number;
  added: BuildArtifactDelta[];
  removed: BuildArtifactDelta[];
  increased: BuildArtifactDelta[];
  decreased: BuildArtifactDelta[];
  unchangedCount: number;
}

export function diffBuildOutputs(previous: BuildOutputRecord, current: BuildOutputRecord): BuildOutputDiff {
  const prevMap = new Map(previous.artifacts.map((a) => [a.path, a]));
  const currMap = new Map(current.artifacts.map((a) => [a.path, a]));
  const added: BuildArtifactDelta[] = [];
  const removed: BuildArtifactDelta[] = [];
  const increased: BuildArtifactDelta[] = [];
  const decreased: BuildArtifactDelta[] = [];
  let unchangedCount = 0;

  for (const [p, c] of currMap.entries()) {
    const prev = prevMap.get(p);
    if (!prev) {
      added.push({ path: p, beforeBytes: null, afterBytes: c.bytes, deltaBytes: c.bytes });
      continue;
    }
    if (prev.bytes !== null && c.bytes !== null) {
      const diff = c.bytes - prev.bytes;
      if (diff > 0) increased.push({ path: p, beforeBytes: prev.bytes, afterBytes: c.bytes, deltaBytes: diff });
      else if (diff < 0) decreased.push({ path: p, beforeBytes: prev.bytes, afterBytes: c.bytes, deltaBytes: diff });
      else unchangedCount += 1;
    } else if (prev.bytes === c.bytes) {
      unchangedCount += 1;
    }
  }
  for (const [p, prev] of prevMap.entries()) {
    if (!currMap.has(p)) {
      removed.push({ path: p, beforeBytes: prev.bytes, afterBytes: null, deltaBytes: prev.bytes !== null ? -prev.bytes : null });
    }
  }
  return {
    previousBuildId: previous.buildId,
    currentBuildId: current.buildId,
    deltaTotalBytes: current.totalKnownBytes - previous.totalKnownBytes,
    added: added.sort((a, b) => (b.afterBytes ?? -1) - (a.afterBytes ?? -1)),
    removed: removed.sort((a, b) => (b.beforeBytes ?? -1) - (a.beforeBytes ?? -1)),
    increased: increased.sort((a, b) => (b.deltaBytes ?? 0) - (a.deltaBytes ?? 0)),
    decreased: decreased.sort((a, b) => (a.deltaBytes ?? 0) - (b.deltaBytes ?? 0)),
    unchangedCount,
  };
}

export function getLargeAssetRecommendations(
  record: BuildOutputRecord,
  thresholdBytes = 50 * 1024,
): Array<{ path: string; bytes: number; recommendation: string }> {
  const safeThreshold = Math.max(1, Number.isFinite(thresholdBytes) ? thresholdBytes : 50 * 1024);
  const recs: Array<{ path: string; bytes: number; recommendation: string }> = [];
  for (const a of record.artifacts) {
    if (a.bytes === null || a.bytes <= safeThreshold) continue;
    let recommendation = 'Review whether this asset is required on initial load or can be compressed/cached.';
    if (a.category === 'js') {
      recommendation = 'Consider lazy-loading via dynamic import(), removing unused code, or splitting vendor chunks.';
    } else if (a.category === 'css') {
      recommendation = 'Review unused CSS rules, minify output, and defer non-critical route styles.';
    } else if (a.category === 'image') {
      recommendation = 'Resize to display dimensions and prefer modern formats (WebP/AVIF) or lazy loading.';
    } else if (a.category === 'wasm') {
      recommendation = 'Keep WebAssembly modules lazy-loaded on demand and verify compression headers.';
    }
    recs.push({ path: a.path, bytes: a.bytes, recommendation });
  }
  return recs.slice(0, 10);
}

export function exportSanitizedBuildReportJson(record: BuildOutputRecord): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      buildId: record.buildId,
      label: record.label,
      source: record.source,
      status: record.status,
      totalKnownBytes: record.totalKnownBytes,
      unknownSizeCount: record.unknownSizeCount,
      byCategory: record.byCategory,
      warnings: record.warnings,
      artifacts: record.artifacts.map((a) => ({
        path: a.path,
        category: a.category,
        bytes: a.bytes,
        gzipBytes: a.gzipBytes,
        gzipProvenance: a.gzipProvenance,
        sharePct: a.sharePct,
        moduleAttribution: a.moduleAttribution ?? 'unknown',
      })),
    },
    null,
    2,
  );
}

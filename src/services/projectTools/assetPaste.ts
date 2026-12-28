/**
 * Paste Image as Asset service (#113).
 *
 * Pure validation (MIME, size, magic bytes), safe naming with Unicode
 * transliteration reporting, case-insensitive deduplication, relative-path
 * calculation, context-aware reference formatting, and optional explicit
 * client-side resize/compression. Never silently recompresses, overwrites,
 * or discards the original image.
 */

export const MAX_PASTED_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB cap

export const SUPPORTED_IMAGE_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

export interface ImageValidationResult {
  ok: boolean;
  error?: string;
  extension?: string;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function dataUrlToByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const header = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (/;base64$/i.test(header)) {
    const clean = body.replace(/\s+/g, '');
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }
  try {
    return new TextEncoder().encode(decodeURIComponent(body)).byteLength;
  } catch {
    return body.length;
  }
}

export function validateImageAssetInput(params: {
  mimeType: string;
  sizeBytes: number;
}): ImageValidationResult {
  const mime = (params.mimeType || '').toLowerCase().trim();
  const ext = SUPPORTED_IMAGE_MIME_EXT[mime];
  if (!ext) {
    return {
      ok: false,
      error: `Unsupported image type "${mime || 'unknown'}". Supported: PNG, JPEG, GIF, WebP, SVG.`,
    };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { ok: false, error: 'Image file appears to be empty.' };
  }
  if (params.sizeBytes > MAX_PASTED_IMAGE_BYTES) {
    return {
      ok: false,
      error: `Image exceeds the 2 MB limit (${formatByteSize(params.sizeBytes)}).`,
    };
  }
  return { ok: true, extension: ext };
}

/**
 * Validates binary header signatures (magic bytes) so spoofed or truncated
 * non-image payloads renamed with an image extension are rejected cleanly.
 */
export function validateImageMagicBytes(bytes: Uint8Array, mimeType: string): ImageValidationResult {
  const mime = (mimeType || '').toLowerCase().trim();
  if (!bytes || bytes.length === 0) {
    return { ok: false, error: 'Image file appears to be empty.' };
  }
  if (mime === 'image/png') {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (bytes.length < 8 || !sig.every((b, i) => bytes[i] === b)) {
      return { ok: false, error: 'Malformed PNG file: invalid PNG signature.' };
    }
    return { ok: true, extension: 'png' };
  }
  if (mime === 'image/jpeg') {
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      return { ok: false, error: 'Malformed JPEG file: invalid JPEG signature.' };
    }
    return { ok: true, extension: 'jpg' };
  }
  if (mime === 'image/gif') {
    const hdr = String.fromCharCode(...bytes.subarray(0, 6));
    if (bytes.length < 6 || (hdr !== 'GIF87a' && hdr !== 'GIF89a')) {
      return { ok: false, error: 'Malformed GIF file: invalid GIF signature.' };
    }
    return { ok: true, extension: 'gif' };
  }
  if (mime === 'image/webp') {
    if (bytes.length < 12) {
      return { ok: false, error: 'Malformed WebP file: file is too short.' };
    }
    const riff = String.fromCharCode(...bytes.subarray(0, 4));
    const webp = String.fromCharCode(...bytes.subarray(8, 12));
    if (riff !== 'RIFF' || webp !== 'WEBP') {
      return { ok: false, error: 'Malformed WebP file: invalid RIFF/WEBP header.' };
    }
    return { ok: true, extension: 'webp' };
  }
  if (mime === 'image/svg+xml') {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 2048));
    if (!/<svg[\s>]/i.test(head)) {
      return { ok: false, error: 'Malformed SVG file: missing <svg> root element.' };
    }
    return { ok: true, extension: 'svg' };
  }
  return {
    ok: false,
    error: `Unsupported image type "${mime || 'unknown'}". Supported: PNG, JPEG, GIF, WebP, SVG.`,
  };
}

export function normalizeAssetFolder(rawFolder: string): { ok: boolean; folder: string; error?: string } {
  const trimmed = (rawFolder || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!trimmed) return { ok: true, folder: 'assets' };
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      return { ok: false, folder: '', error: 'Destination folder cannot contain traversal segments (".." or ".").' };
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(part)) {
      return { ok: false, folder: '', error: `Invalid folder segment "${part}". Use letters, numbers, ".", "_", or "-".` };
    }
  }
  return { ok: true, folder: parts.join('/') };
}

export function sanitizeAssetFilename(
  rawName: string,
  mimeType: string,
): { ok: boolean; filename: string; transliterated?: boolean; error?: string } {
  const fallbackExt = SUPPORTED_IMAGE_MIME_EXT[(mimeType || '').toLowerCase()] || 'png';
  const cleaned = (rawName || '').trim().replace(/\\/g, '/');
  if (cleaned.includes('..') || cleaned.includes('/')) {
    return { ok: false, filename: '', error: 'Filename cannot contain slashes or "..".' };
  }
  const baseInput = cleaned || `pasted-image.${fallbackExt}`;
  const dotIdx = baseInput.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? baseInput.slice(0, dotIdx) : baseInput;
  const rawExt = dotIdx > 0 ? baseInput.slice(dotIdx + 1).toLowerCase() : fallbackExt;

  const hasNonAscii = /[^\x20-\x7E]/.test(rawStem);
  // Strip combining marks after NFD normalization so "cafe" survives from "café".
  const asciiStem = rawStem.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let stem = asciiStem
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  if (!stem) stem = 'pasted-image';
  const allowedExts = new Set(Object.values(SUPPORTED_IMAGE_MIME_EXT).concat(['jpeg']));
  const ext = allowedExts.has(rawExt) ? rawExt : fallbackExt;
  const filename = `${stem}.${ext}`;
  const transliterated = hasNonAscii || rawStem.toLowerCase() !== stem;
  return { ok: true, filename, transliterated };
}

/**
 * Resolves a non-colliding asset path (case-insensitive) by appending -2, -3, ...
 */
export function resolveUniqueAssetPath(
  folder: string,
  filename: string,
  existingPaths: string[],
): { path: string; deduplicated: boolean } {
  const existing = new Set(existingPaths.map((p) => p.replace(/\\/g, '/').toLowerCase()));
  const basePath = folder ? `${folder}/${filename}` : filename;
  if (!existing.has(basePath.toLowerCase())) {
    return { path: basePath, deduplicated: false };
  }
  const dotIdx = filename.lastIndexOf('.');
  const stem = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
  const ext = dotIdx > 0 ? filename.slice(dotIdx) : '';
  for (let i = 2; i < 500; i++) {
    const candidate = folder ? `${folder}/${stem}-${i}${ext}` : `${stem}-${i}${ext}`;
    if (!existing.has(candidate.toLowerCase())) {
      return { path: candidate, deduplicated: true };
    }
  }
  const ts = Date.now();
  return { path: folder ? `${folder}/${stem}-${ts}${ext}` : `${stem}-${ts}${ext}`, deduplicated: true };
}

export function buildRelativeAssetPath(fromFilePath: string, assetPath: string): string {
  const cleanFrom = (fromFilePath || 'index.html').replace(/\\/g, '/').replace(/^\/+/, '');
  const cleanTo = (assetPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const fromDirs = cleanFrom.split('/').slice(0, -1);
  const toParts = cleanTo.split('/');

  let shared = 0;
  while (shared < fromDirs.length && shared < toParts.length - 1 && fromDirs[shared] === toParts[shared]) {
    shared++;
  }
  const up = Array(fromDirs.length - shared).fill('..');
  const rest = toParts.slice(shared);
  return [...up, ...rest].join('/') || cleanTo;
}

export type AssetSnippetMode = 'html' | 'markdown' | 'css' | 'js' | 'path-only';

export interface FormattedAssetSnippet {
  snippet: string;
  mode: AssetSnippetMode;
  note?: string;
}

export function formatAssetReference(
  activeFilePath: string,
  relativePath: string,
  altText = 'Pasted image',
  modeOverride?: AssetSnippetMode,
): FormattedAssetSnippet {
  const safeAlt = altText.replace(/"/g, '&quot;').replace(/[\r\n]/g, ' ').trim() || 'Pasted image';
  const ext = (activeFilePath || '').split('.').pop()?.toLowerCase() ?? '';
  let mode: AssetSnippetMode;
  if (modeOverride) {
    mode = modeOverride;
  } else if (ext === 'html' || ext === 'htm' || ext === 'jsx' || ext === 'tsx' || ext === 'vue') {
    mode = 'html';
  } else if (ext === 'md' || ext === 'mdx') {
    mode = 'markdown';
  } else if (ext === 'css' || ext === 'scss') {
    mode = 'css';
  } else if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'ts' || ext === 'mts') {
    mode = 'js';
  } else {
    mode = 'path-only';
  }

  if (mode === 'html') {
    return {
      mode,
      snippet: `<img src="${relativePath}" alt="${safeAlt}" />`,
    };
  }
  if (mode === 'markdown') {
    return {
      mode,
      snippet: `![${safeAlt.replace(/[[\]]/g, '')}](${relativePath})`,
    };
  }
  if (mode === 'css') {
    return {
      mode,
      snippet: `url('${relativePath.replace(/'/g, "\\'")}')`,
    };
  }
  if (mode === 'js') {
    const jsRel = relativePath.startsWith('.') || relativePath.startsWith('/') ? relativePath : `./${relativePath}`;
    return {
      mode,
      snippet: `new URL('${jsRel.replace(/'/g, "\\'")}', import.meta.url).href`,
    };
  }
  return {
    mode: 'path-only',
    snippet: relativePath,
    note: `File type ".${ext || 'unknown'}" has no standard image embed syntax; relative path copied/provided instead.`,
  };
}

export function extractClipboardImageFile(clipboardData: DataTransfer | null | undefined): File | null {
  if (!clipboardData) return null;
  const items = Array.from(clipboardData.items || []);
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) return f;
    }
  }
  const files = Array.from(clipboardData.files || []);
  for (const f of files) {
    if (f.type.startsWith('image/')) return f;
  }
  return null;
}

export function extractClipboardText(clipboardData: DataTransfer | null | undefined): string {
  if (!clipboardData) return '';
  try {
    return clipboardData.getData('text/plain') || '';
  } catch {
    return '';
  }
}

export interface ProcessedImageResult {
  ok: boolean;
  dataUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  byteSize?: number;
  error?: string;
}

/**
 * Explicit opt-in client-side resize/re-encode for raster images (PNG/JPEG/WebP).
 * Never invoked automatically. Callers always keep the original data URL so
 * users can compare sizes and revert.
 */
export async function processImageExplicitly(params: {
  dataUrl: string;
  targetMime: 'image/png' | 'image/jpeg' | 'image/webp';
  maxWidth: number;
  quality: number;
}): Promise<ProcessedImageResult> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { ok: false, error: 'Image resizing requires a browser canvas environment.' };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const natW = img.naturalWidth || img.width;
        const natH = img.naturalHeight || img.height;
        if (!natW || !natH) {
          resolve({ ok: false, error: 'Could not read image dimensions.' });
          return;
        }
        const clampedMaxW = Math.max(16, Math.min(4096, Math.floor(params.maxWidth) || natW));
        const scale = natW > clampedMaxW ? clampedMaxW / natW : 1;
        const outW = Math.max(1, Math.round(natW * scale));
        const outH = Math.max(1, Math.round(natH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ ok: false, error: 'Canvas 2D context unavailable.' });
          return;
        }
        if (params.targetMime === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outW, outH);
        }
        ctx.drawImage(img, 0, 0, outW, outH);
        const q = Math.max(0.1, Math.min(1, Number(params.quality) || 0.85));
        const outUrl = canvas.toDataURL(params.targetMime, q);
        if (!outUrl.startsWith(`data:${params.targetMime}`)) {
          resolve({ ok: false, error: `Browser does not support encoding "${params.targetMime}".` });
          return;
        }
        resolve({
          ok: true,
          dataUrl: outUrl,
          mimeType: params.targetMime,
          width: outW,
          height: outH,
          byteSize: dataUrlToByteLength(outUrl),
        });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : 'Image processing failed.' });
      }
    };
    img.onerror = () => resolve({ ok: false, error: 'Failed to decode image for resizing.' });
    img.src = params.dataUrl;
  });
}

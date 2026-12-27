/**
 * Paste Image as Asset service (#113).
 *
 * Pure validation, safe naming, deduplication, relative-path calculation, and
 * context-aware reference formatting. Never modifies source on cancel and never
 * overwrites existing project assets silently.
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
      error: `Image exceeds the 2 MB limit (${Math.round(params.sizeBytes / 1024)} KB).`,
    };
  }
  return { ok: true, extension: ext };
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

export function sanitizeAssetFilename(rawName: string, mimeType: string): { ok: boolean; filename: string; error?: string } {
  const fallbackExt = SUPPORTED_IMAGE_MIME_EXT[(mimeType || '').toLowerCase()] || 'png';
  const cleaned = (rawName || '').trim().replace(/\\/g, '/');
  if (cleaned.includes('..') || cleaned.includes('/')) {
    return { ok: false, filename: '', error: 'Filename cannot contain slashes or "..".' };
  }
  const baseInput = cleaned || `pasted-image.${fallbackExt}`;
  const dotIdx = baseInput.lastIndexOf('.');
  let stem = dotIdx > 0 ? baseInput.slice(0, dotIdx) : baseInput;
  const rawExt = dotIdx > 0 ? baseInput.slice(dotIdx + 1).toLowerCase() : fallbackExt;

  stem = stem
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  if (!stem) stem = 'pasted-image';
  const allowedExts = new Set(Object.values(SUPPORTED_IMAGE_MIME_EXT).concat(['jpeg']));
  const ext = allowedExts.has(rawExt) ? rawExt : fallbackExt;
  return { ok: true, filename: `${stem}.${ext}` };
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

export interface FormattedAssetSnippet {
  snippet: string;
  mode: 'html' | 'markdown' | 'css' | 'path-only';
  note?: string;
}

export function formatAssetReference(
  activeFilePath: string,
  relativePath: string,
  altText = 'Pasted image',
): FormattedAssetSnippet {
  const safeAlt = altText.replace(/"/g, '&quot;').replace(/[\r\n]/g, ' ').trim() || 'Pasted image';
  const ext = (activeFilePath || '').split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'html' || ext === 'htm' || ext === 'jsx' || ext === 'tsx' || ext === 'vue') {
    return {
      mode: 'html',
      snippet: `<img src="${relativePath}" alt="${safeAlt}" />`,
    };
  }
  if (ext === 'md' || ext === 'mdx') {
    return {
      mode: 'markdown',
      snippet: `![${safeAlt.replace(/[[\]]/g, '')}](${relativePath})`,
    };
  }
  if (ext === 'css' || ext === 'scss') {
    return {
      mode: 'css',
      snippet: `url('${relativePath.replace(/'/g, "\\'")}')`,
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

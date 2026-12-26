export interface ExternalLibrary {
  id: string;
  name: string;
  url: string;
  type: 'css' | 'js';
  description?: string;
  addedAt: string;
}

export const MAX_EXTERNAL_LIBRARY_URL_LENGTH = 2048;
export const MAX_EXTERNAL_LIBRARIES_PER_PROJECT = 50;
export const MAX_EXTERNAL_LIBRARY_NAME_LENGTH = 120;
export const MAX_EXTERNAL_LIBRARY_DESCRIPTION_LENGTH = 300;
export const MAX_EXTERNAL_LIBRARY_ID_LENGTH = 128;

export type UrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

export type LibraryValidationResult =
  | { ok: true; library: ExternalLibrary }
  | { ok: false; error: string };

const hasControlOrWhitespace = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
};

/**
 * Validates an external library URL under GB Coder's HTTPS-only policy.
 * Rejects empty, malformed, relative, protocol-relative, credentialed,
 * oversized, control-character, and non-HTTPS URLs.
 */
export function validateExternalLibraryUrl(raw: unknown): UrlValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter a valid HTTPS library URL.' };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a library URL.' };
  }

  if (trimmed.length > MAX_EXTERNAL_LIBRARY_URL_LENGTH) {
    return {
      ok: false,
      error: `Library URL must be ${MAX_EXTERNAL_LIBRARY_URL_LENGTH} characters or fewer.`,
    };
  }

  if (hasControlOrWhitespace(trimmed)) {
    return { ok: false, error: 'Library URL cannot contain spaces or control characters.' };
  }

  if (trimmed.startsWith('//')) {
    return { ok: false, error: 'Use a full https:// URL instead of a protocol-relative URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid absolute URL starting with https://.' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported protocol "${parsed.protocol}". Only https:// library URLs are allowed.`,
    };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Library URLs cannot include embedded credentials.' };
  }

  if (!parsed.hostname) {
    return { ok: false, error: 'Library URL must include a valid hostname.' };
  }

  if (parsed.href.length > MAX_EXTERNAL_LIBRARY_URL_LENGTH) {
    return {
      ok: false,
      error: `Library URL must be ${MAX_EXTERNAL_LIBRARY_URL_LENGTH} characters or fewer.`,
    };
  }

  return { ok: true, url: parsed.href };
}

/** Escapes special HTML characters for safe double-quoted attribute output. */
export function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const normalizeOptionalText = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
};

/**
 * Validates and normalizes a stored/imported ExternalLibrary record.
 * Returns null if the record is malformed or fails URL/type policy.
 */
export function sanitizeExternalLibraryRecord(raw: unknown): ExternalLibrary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  if (record.type !== 'css' && record.type !== 'js') return null;

  const urlCheck = validateExternalLibraryUrl(record.url);
  if (!urlCheck.ok) return null;

  const idRaw = typeof record.id === 'string' ? record.id.trim() : '';
  if (!idRaw || idRaw.length > MAX_EXTERNAL_LIBRARY_ID_LENGTH) return null;

  const nameRaw = typeof record.name === 'string' ? record.name.trim() : '';
  if (!nameRaw) return null;

  const description = normalizeOptionalText(record.description, MAX_EXTERNAL_LIBRARY_DESCRIPTION_LENGTH);
  const addedAtRaw = typeof record.addedAt === 'string' ? record.addedAt.trim() : '';
  const addedAt =
    addedAtRaw && !Number.isNaN(Date.parse(addedAtRaw))
      ? addedAtRaw
      : new Date().toISOString();

  return {
    id: idRaw,
    name: nameRaw.slice(0, MAX_EXTERNAL_LIBRARY_NAME_LENGTH),
    url: urlCheck.url,
    type: record.type,
    ...(description ? { description } : {}),
    addedAt,
  };
}

/**
 * Sanitizes an unknown list of library records, dropping invalid entries,
 * removing duplicate URL identities, and enforcing the per-project cap.
 */
export function sanitizeExternalLibraries(raw: unknown): ExternalLibrary[] {
  if (!Array.isArray(raw)) return [];
  const seenUrls = new Set<string>();
  const out: ExternalLibrary[] = [];

  for (const item of raw) {
    if (out.length >= MAX_EXTERNAL_LIBRARIES_PER_PROJECT) break;
    const sanitized = sanitizeExternalLibraryRecord(item);
    if (!sanitized) continue;
    if (seenUrls.has(sanitized.url)) continue;
    seenUrls.add(sanitized.url);
    out.push(sanitized);
  }

  return out;
}

/** Sanitizes a list while reporting how many invalid or duplicate entries were dropped. */
export function sanitizeExternalLibrariesWithReport(raw: unknown): {
  libraries: ExternalLibrary[];
  droppedCount: number;
} {
  if (!Array.isArray(raw)) {
    return { libraries: [], droppedCount: raw == null ? 0 : 1 };
  }
  const libraries = sanitizeExternalLibraries(raw);
  return { libraries, droppedCount: Math.max(0, raw.length - libraries.length) };
}

/** Generates an opaque local identifier for a newly added library entry. */
export function createExternalLibraryId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `lib-${crypto.randomUUID()}`;
    }
  } catch {
    // Fallback when crypto.randomUUID is unavailable
  }
  return `lib-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Validates a new library submission against protocol, length, cap, and duplicate rules.
 */
export function validateNewExternalLibrary(
  input: { name: string; url: string; type: 'css' | 'js'; description?: string },
  existing: ExternalLibrary[],
): LibraryValidationResult {
  if (input.type !== 'css' && input.type !== 'js') {
    return { ok: false, error: 'Library type must be CSS or JavaScript.' };
  }

  const urlCheck = validateExternalLibraryUrl(input.url);
  if (!urlCheck.ok) {
    return urlCheck;
  }

  if (existing.length >= MAX_EXTERNAL_LIBRARIES_PER_PROJECT) {
    return {
      ok: false,
      error: `Maximum of ${MAX_EXTERNAL_LIBRARIES_PER_PROJECT} external libraries per project reached.`,
    };
  }

  const duplicate = existing.find((lib) => {
    const existingCheck = validateExternalLibraryUrl(lib.url);
    return existingCheck.ok ? existingCheck.url === urlCheck.url : lib.url === urlCheck.url;
  });
  if (duplicate) {
    return {
      ok: false,
      error: `This library URL is already added (${duplicate.name}).`,
    };
  }

  const name = input.name.trim().slice(0, MAX_EXTERNAL_LIBRARY_NAME_LENGTH) || `Custom ${input.type.toUpperCase()}`;
  const description = normalizeOptionalText(input.description, MAX_EXTERNAL_LIBRARY_DESCRIPTION_LENGTH);

  return {
    ok: true,
    library: {
      id: createExternalLibraryId(),
      name,
      url: urlCheck.url,
      type: input.type,
      ...(description ? { description } : {}),
      addedAt: new Date().toISOString(),
    },
  };
}

const collectExistingTagUrls = (html: string): Set<string> => {
  const urls = new Set<string>();
  if (!html) return urls;
  const pattern = /<(?:link|script)\b[^>]*(?:href|src)=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const checked = validateExternalLibraryUrl(match[1]);
    if (checked.ok) urls.add(checked.url);
  }
  return urls;
};

/**
 * Generates validated, HTML-attribute-escaped `<link>` and `<script>` tags
 * using real newline characters and skipping duplicate URLs.
 */
export function generateExternalLibraryTags(
  libraries: unknown,
  existingHtml = '',
): { headHtml: string; bodyHtml: string; combinedHtml: string } {
  const sanitized = sanitizeExternalLibraries(libraries);
  const alreadyPresent = collectExistingTagUrls(existingHtml);
  const headLines: string[] = [];
  const bodyLines: string[] = [];

  for (const lib of sanitized) {
    if (alreadyPresent.has(lib.url)) continue;
    alreadyPresent.add(lib.url);
    const attr = escapeHtmlAttribute(lib.url);
    if (lib.type === 'css') {
      headLines.push(`    <link rel="stylesheet" href="${attr}" crossorigin="anonymous">`);
    } else {
      bodyLines.push(`    <script src="${attr}" crossorigin="anonymous"></script>`);
    }
  }

  const headHtml = headLines.length > 0 ? `${headLines.join('\n')}\n` : '';
  const bodyHtml = bodyLines.length > 0 ? `${bodyLines.join('\n')}\n` : '';
  return {
    headHtml,
    bodyHtml,
    combinedHtml: `${headHtml}${bodyHtml}`,
  };
}

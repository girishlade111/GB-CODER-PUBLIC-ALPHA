/**
 * Shared Pure Workspace-Relative Path Normalization & Safety Utility (#135).
 *
 * Guarantees consistent handling of valid leading `./` segments while strictly
 * rejecting traversal (`..`), internal/trailing `.` segments, root/absolute
 * paths, Windows drive prefixes (including `C:file.txt`), UNC paths, null bytes,
 * and URL-encoded traversal bypasses.
 *
 * Preserves exact file casing, Unicode names, and legitimate dotfiles (`.env`, `.gitignore`).
 */

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;
const UNC_PATH_PREFIX = /^(?:\\\\|\/\/)/;

function hasEncodedTraversalOrNull(raw: string): boolean {
  try {
    let prev = raw;
    for (let i = 0; i < 3; i++) {
      const decoded = decodeURIComponent(prev);
      if (decoded === prev) break;
      if (decoded.includes('\0')) return true;
      if (WINDOWS_DRIVE_PREFIX.test(decoded) || UNC_PATH_PREFIX.test(decoded)) return true;
      if (decoded.startsWith('/') || decoded.startsWith('\\')) return true;
      const segs = decoded.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').split('/');
      if (segs.some((s) => s === '..')) return true;
      prev = decoded;
    }
  } catch {
    // Malformed percent-encoding: let raw checks handle it safely without crashing.
  }
  return false;
}

/**
 * Normalizes a safe workspace-relative path to POSIX forward-slash form,
 * or returns `null` if the path is empty, absolute, or unsafe.
 *
 * Examples:
 * - `./src/App.tsx`   -> `src/App.tsx`
 * - `././package.json` -> `package.json`
 * - `src\\App.tsx`   -> `src/App.tsx`
 * - `.env`            -> `.env`
 * - `../outside.txt`  -> `null`
 * - `src/./App.tsx`   -> `null` (internal `.` segment rejected)
 * - `/etc/passwd`     -> `null`
 * - `C:unsafe.txt`    -> `null`
 */
export function normalizeWorkspaceRelativePath(filePath: string): string | null {
  if (!filePath || typeof filePath !== 'string') return null;

  const trimmed = filePath.trim();
  if (!trimmed) return null;

  // Reject null bytes, control chars, root slashes, Windows drive prefixes, and UNC paths.
  if (
    trimmed.includes('\0') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    WINDOWS_DRIVE_PREFIX.test(trimmed) ||
    UNC_PATH_PREFIX.test(trimmed)
  ) {
    return null;
  }

  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) <= 0x1f) return null;
  }

  if (hasEncodedTraversalOrNull(trimmed)) {
    return null;
  }

  // Convert mixed separators to POSIX slashes and strip leading `./` prefixes only.
  const unified = trimmed.replace(/\\/g, '/');
  const withoutLeadingDotSlash = unified.replace(/^(?:\.\/)+/, '');
  if (!withoutLeadingDotSlash || withoutLeadingDotSlash === '.' || withoutLeadingDotSlash.endsWith('/')) {
    return null;
  }

  const rawSegments = withoutLeadingDotSlash.split('/');
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === '') {
      // Collapse duplicate internal slashes only; reject trailing slash or empty root.
      continue;
    }
    if (seg === '..' || seg === '.') {
      return null;
    }
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') {
      return null;
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) return null;
  return cleanSegments.join('/');
}

/**
 * Bounded Static Project External Dependency Inspector (Issue #59 / Phase 11A).
 *
 * Security & privacy invariants:
 * - Never executes project scripts.
 * - Never fetches detected external URLs.
 * - Scans only the active project files supplied by the caller.
 * - Redacts URL query parameters and fragments so tokens or secrets never appear in reports.
 * - Distinguishes verified static declarations from heuristic detections and unresolved
 *   dynamic dependencies.
 */
import type { ProjectFile } from '../../types/files';

export type DependencyConfidence = 'verified-static' | 'heuristic' | 'dynamic-unresolved';

export type DependencyKind =
  | 'external-script'
  | 'external-stylesheet'
  | 'css-import'
  | 'css-url'
  | 'external-asset'
  | 'esm-import'
  | 'dynamic-import'
  | 'cdn-reference'
  | 'package-dependency';

export interface ProjectExternalDependency {
  kind: DependencyKind;
  confidence: DependencyConfidence;
  /** Sanitized URL or module specifier (query strings & hashes redacted). */
  target: string;
  host?: string;
  path: string;
  line: number;
  detail: string;
}

export interface ProjectDependencyScanResult {
  scannedAt: number;
  cancelled: boolean;
  truncated: boolean;
  scannedFileCount: number;
  totalFileCount: number;
  scannedBytes: number;
  dependencies: ProjectExternalDependency[];
  packageDependencyCount: number;
  dynamicUnresolvedCount: number;
  limitations: string[];
}

export const MAX_DEP_SCAN_FILES = 200;
export const MAX_DEP_SCAN_BYTES = 2 * 1024 * 1024;
export const MAX_DEP_FINDINGS = 150;

const EXTERNAL_URL_RE = /^https?:\/\//i;
const PROTOCOL_REL_URL_RE = /^\/\//;
const KNOWN_CDN_HOST_RE =
  /(?:cdn\.jsdelivr\.net|unpkg\.com|esm\.sh|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|ga\.jspm\.io|skypack\.dev)/i;

/**
 * Strips query parameters, credentials, and fragments from a URL so private
 * tokens/signatures are never surfaced in UI or logs.
 */
export function redactDependencyUrl(rawUrl: string): { target: string; host?: string } {
  const trimmed = rawUrl.trim();
  const normalized = PROTOCOL_REL_URL_RE.test(trimmed) ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(normalized);
    const hasQuery = Boolean(parsed.search);
    const hasHash = Boolean(parsed.hash);
    const cleanPath = parsed.pathname;
    const suffix = `${hasQuery ? '?<redacted>' : ''}${hasHash ? '#<redacted>' : ''}`;
    return {
      target: `${parsed.protocol}//${parsed.host}${cleanPath}${suffix}`,
      host: parsed.host,
    };
  } catch {
    const base = trimmed.split(/[?#]/)[0];
    const redacted = trimmed.includes('?') ? `${base}?<redacted>` : base;
    return { target: redacted.slice(0, 160) };
  }
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isExternalUrl(value: string): boolean {
  const v = value.trim();
  return EXTERNAL_URL_RE.test(v) || PROTOCOL_REL_URL_RE.test(v);
}

function isScannableFile(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.css') ||
    lower.endsWith('.scss') ||
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.vue') ||
    lower.endsWith('package.json')
  );
}

export function inspectProjectExternalDependencies(
  files: readonly ProjectFile[],
  options: {
    signal?: AbortSignal;
    maxFiles?: number;
    maxBytes?: number;
    maxFindings?: number;
  } = {},
): ProjectDependencyScanResult {
  const signal = options.signal;
  const maxFiles = options.maxFiles ?? MAX_DEP_SCAN_FILES;
  const maxBytes = options.maxBytes ?? MAX_DEP_SCAN_BYTES;
  const maxFindings = options.maxFindings ?? MAX_DEP_FINDINGS;

  const dependencies: ProjectExternalDependency[] = [];
  const seen = new Set<string>();
  let scannedFileCount = 0;
  let scannedBytes = 0;
  let truncated = false;
  let packageDependencyCount = 0;
  let dynamicUnresolvedCount = 0;

  const pushFinding = (finding: ProjectExternalDependency): void => {
    if (dependencies.length >= maxFindings) {
      truncated = true;
      return;
    }
    const key = `${finding.kind}|${finding.path}|${finding.line}|${finding.target}`;
    if (seen.has(key)) return;
    seen.add(key);
    dependencies.push(finding);
  };

  const scanCssContent = (path: string, content: string, lineOffset = 0) => {
    const importRe = /@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)/gi;
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(content)) !== null) {
      const raw = (m[2] ?? m[4] ?? '').trim();
      if (!isExternalUrl(raw)) continue;
      const { target, host } = redactDependencyUrl(raw);
      pushFinding({
        kind: 'css-import',
        confidence: 'verified-static',
        target,
        host,
        path,
        line: lineOffset + lineNumberAt(content, m.index),
        detail: 'External CSS @import requires network access or prior HTTP/SW caching.',
      });
    }

    const urlRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
    while ((m = urlRe.exec(content)) !== null) {
      const raw = (m[2] ?? '').trim();
      if (!isExternalUrl(raw)) continue;
      const { target, host } = redactDependencyUrl(raw);
      pushFinding({
        kind: 'css-url',
        confidence: 'verified-static',
        target,
        host,
        path,
        line: lineOffset + lineNumberAt(content, m.index),
        detail: 'Remote CSS asset (font/image/background) may fail to load offline.',
      });
    }
  };

  for (const file of files) {
    if (signal?.aborted) break;
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') continue;
    if (!isScannableFile(file.path)) continue;
    if (scannedFileCount >= maxFiles) {
      truncated = true;
      break;
    }
    const size = file.content.length;
    if (scannedBytes + size > maxBytes) {
      truncated = true;
      break;
    }
    scannedFileCount += 1;
    scannedBytes += size;

    const lower = file.path.toLowerCase();
    const content = file.content;

    // package.json dependencies
    if (lower === 'package.json' || lower.endsWith('/package.json')) {
      try {
        const parsed = JSON.parse(content) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const depNames = Object.keys(parsed?.dependencies ?? {});
        const devDepNames = Object.keys(parsed?.devDependencies ?? {});
        packageDependencyCount += depNames.length + devDepNames.length;
        if (depNames.length > 0 || devDepNames.length > 0) {
          pushFinding({
            kind: 'package-dependency',
            confidence: 'verified-static',
            target: `${depNames.length} runtime, ${devDepNames.length} dev package(s)`,
            path: file.path,
            line: 1,
            detail: 'Installing or updating npm packages in WebContainer requires network access.',
          });
        }
      } catch {
        // Ignore malformed package.json
      }
      continue;
    }

    // HTML / HTM / Vue template tags
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.vue')) {
      const scriptSrcRe = /<script\b[^>]*\bsrc\s*=\s*(['"])([^'"]+)\1[^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = scriptSrcRe.exec(content)) !== null) {
        const raw = m[2].trim();
        if (!isExternalUrl(raw)) continue;
        const { target, host } = redactDependencyUrl(raw);
        pushFinding({
          kind: 'external-script',
          confidence: 'verified-static',
          target,
          host,
          path: file.path,
          line: lineNumberAt(content, m.index),
          detail: 'External script tag requires network access or prior cache to run offline.',
        });
      }

      const linkHrefRe = /<link\b[^>]*\bhref\s*=\s*(['"])([^'"]+)\1[^>]*>/gi;
      while ((m = linkHrefRe.exec(content)) !== null) {
        const tag = m[0];
        const raw = m[2].trim();
        if (!isExternalUrl(raw)) continue;
        const isStylesheet = /rel\s*=\s*['"]?[^'">]*stylesheet/i.test(tag);
        const isFontPreconnect = /rel\s*=\s*['"]?(?:preconnect|dns-prefetch)/i.test(tag);
        if (isFontPreconnect) continue;
        const { target, host } = redactDependencyUrl(raw);
        pushFinding({
          kind: isStylesheet ? 'external-stylesheet' : 'external-asset',
          confidence: 'verified-static',
          target,
          host,
          path: file.path,
          line: lineNumberAt(content, m.index),
          detail: isStylesheet
            ? 'External stylesheet requires network access or prior cache.'
            : 'External linked asset requires network access or prior cache.',
        });
      }

      const mediaSrcRe = /<(?:img|iframe|audio|video|source)\b[^>]*\bsrc\s*=\s*(['"])([^'"]+)\1[^>]*>/gi;
      while ((m = mediaSrcRe.exec(content)) !== null) {
        const raw = m[2].trim();
        if (!isExternalUrl(raw)) continue;
        const { target, host } = redactDependencyUrl(raw);
        pushFinding({
          kind: 'external-asset',
          confidence: 'verified-static',
          target,
          host,
          path: file.path,
          line: lineNumberAt(content, m.index),
          detail: 'External media or iframe resource may be unavailable offline.',
        });
      }

      const styleBlockRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
      while ((m = styleBlockRe.exec(content)) !== null) {
        const offset = lineNumberAt(content, m.index) - 1;
        scanCssContent(file.path, m[1], offset);
      }
    }

    // CSS / SCSS
    if (lower.endsWith('.css') || lower.endsWith('.scss')) {
      scanCssContent(file.path, content, 0);
    }

    // JS / TS / MJS / JSX / TSX
    if (/\.(?:m?js|cjs|tsx?|jsx|vue)$/i.test(lower)) {
      const staticImportRe = /\b(?:import|export)\s+(?:[^'"]+\s+from\s+)?(['"])([^'"]+)\1/g;
      let m: RegExpExecArray | null;
      while ((m = staticImportRe.exec(content)) !== null) {
        const spec = m[2].trim();
        if (!isExternalUrl(spec)) continue;
        const { target, host } = redactDependencyUrl(spec);
        pushFinding({
          kind: 'esm-import',
          confidence: 'verified-static',
          target,
          host,
          path: file.path,
          line: lineNumberAt(content, m.index),
          detail: 'Remote ESM import requires network access or prior service-worker caching.',
        });
      }

      const dynamicImportRe = /\bimport\s*\(\s*([^)]+)\)/g;
      while ((m = dynamicImportRe.exec(content)) !== null) {
        const arg = m[1].trim();
        const literal = /^(['"])([^'"]+)\1$/.exec(arg);
        if (literal) {
          if (isExternalUrl(literal[2])) {
            const { target, host } = redactDependencyUrl(literal[2]);
            pushFinding({
              kind: 'dynamic-import',
              confidence: 'verified-static',
              target,
              host,
              path: file.path,
              line: lineNumberAt(content, m.index),
              detail: 'Remote dynamic import() requires network access or prior cache.',
            });
          }
        } else {
          dynamicUnresolvedCount += 1;
          pushFinding({
            kind: 'dynamic-import',
            confidence: 'dynamic-unresolved',
            target: arg.slice(0, 80),
            path: file.path,
            line: lineNumberAt(content, m.index),
            detail: 'Dynamic import target cannot be resolved statically without executing code.',
          });
        }
      }

      // Heuristic CDN URL detection inside JS/TS strings (e.g. fetch('https://cdn.jsdelivr.net/...'))
      const cdnRe = /https?:\/\/[^\s'"`<>)]+/gi;
      while ((m = cdnRe.exec(content)) !== null) {
        const raw = m[0];
        if (!KNOWN_CDN_HOST_RE.test(raw)) continue;
        const { target, host } = redactDependencyUrl(raw);
        const alreadyStatic = dependencies.some(
          (d) => d.path === file.path && d.target === target && d.confidence === 'verified-static',
        );
        if (alreadyStatic) continue;
        pushFinding({
          kind: 'cdn-reference',
          confidence: 'heuristic',
          target,
          host,
          path: file.path,
          line: lineNumberAt(content, m.index),
          detail: 'Heuristic CDN URL reference detected in source text. Verify runtime usage manually.',
        });
      }
    }
  }

  return {
    scannedAt: Date.now(),
    cancelled: Boolean(signal?.aborted),
    truncated,
    scannedFileCount,
    totalFileCount: files.length,
    scannedBytes,
    dependencies,
    packageDependencyCount,
    dynamicUnresolvedCount,
    limitations: [
      'Static scan only: project scripts are never executed and external URLs are never fetched.',
      'Heuristic CDN matches and dynamic import() expressions cannot guarantee a complete runtime dependency graph.',
      'Query strings and URL fragments are redacted from reported targets to protect tokens.',
    ],
  };
}

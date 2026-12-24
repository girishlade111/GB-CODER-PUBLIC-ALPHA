/**
 * Pure Website Quality Audit Rules, Contrast Math, Bridge Validator & Comparator
 * (Phase 08 / Issue #164).
 *
 * Safe to run in Node unit tests, Web Workers, or browser main thread.
 * Zero fake Lighthouse scores. Zero arbitrary DOM dumps.
 */
import type { ProjectFile } from '../../types/files.ts';
import type {
  AuditCategory,
  AuditComparison,
  AuditFinding,
  AuditPerformanceMetric,
  AuditSeverity,
  AuditViewport,
  MeasurementClassification,
} from './auditTypes.ts';

export const AUDIT_BRIDGE_CHANNEL = 'gb-coder:website-audit';
export const AUDIT_BRIDGE_VERSION = 1;
export const MAX_AUDIT_PAYLOAD_BYTES = 256 * 1024;
export const MAX_AUDIT_TEXT_LENGTH = 400;

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clampByte(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)));
}

/**
 * Parses `#rgb`, `#rrggbb`, `rgb(...)`, or `rgba(...)`.
 * Returns `null` for unsupported formats (gradients, `var()`, named ambiguity).
 */
export function parseCssColor(raw: string | null | undefined): RgbaColor | null {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  const hex3 = /^#([0-9a-f]{3})$/.exec(s);
  if (hex3) {
    const h = hex3[1];
    return {
      r: parseInt(h[0] + h[0], 16),
      g: parseInt(h[1] + h[1], 16),
      b: parseInt(h[2] + h[2], 16),
      a: 1,
    };
  }
  const hex6 = /^#([0-9a-f]{6})$/.exec(s);
  if (hex6) {
    const h = hex6[1];
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(s);
  if (rgb) {
    return {
      r: clampByte(Number(rgb[1])),
      g: clampByte(Number(rgb[2])),
      b: clampByte(Number(rgb[3])),
      a: rgb[4] !== undefined ? Math.min(1, Math.max(0, Number(rgb[4]))) : 1,
    };
  }
  return null;
}

export function compositeColor(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const alpha = fg.a + bg.a * (1 - fg.a);
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / alpha,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / alpha,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / alpha,
    a: alpha,
  };
}

function linearChannel(c: number): number {
  const srgb = c / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(color: RgbaColor): number {
  return 0.2126 * linearChannel(color.r) + 0.7152 * linearChannel(color.g) + 0.0722 * linearChannel(color.b);
}

/**
 * Computes WCAG 2.x contrast ratio between foreground and background colors.
 * Returns `null` when background is ambiguous/transparent.
 */
export function computeContrastRatio(fg: RgbaColor, bg: RgbaColor): number | null {
  if (bg.a < 1) return null;
  const effectiveFg = fg.a < 1 ? compositeColor(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function truncateText(input: unknown, max = MAX_AUDIT_TEXT_LENGTH): string {
  const s = typeof input === 'string' ? input : '';
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function getAttr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? '').trim();
}

function normalizeLocalRef(raw: string): string {
  return raw
    .split('?')[0]
    .split('#')[0]
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

export interface SourceAuditOptions {
  projectId: string;
  runId: string;
  categories: AuditCategory[];
  viewport?: AuditViewport;
  maxFindings?: number;
}

/**
 * Static source-level audit of HTML/CSS/JS project files.
 * Produces accurate line references and clearly separates heuristic checks
 * from measured runtime findings.
 */
export function auditProjectSource(
  files: ProjectFile[],
  options: SourceAuditOptions,
): { findings: AuditFinding[]; truncated: boolean } {
  const { projectId, runId, viewport } = options;
  const cats = new Set(options.categories);
  const maxFindings = options.maxFindings ?? 150;
  const findings: AuditFinding[] = [];
  let truncated = false;

  const push = (f: Omit<AuditFinding, 'id' | 'projectId' | 'runId' | 'viewport'>) => {
    if (findings.length >= maxFindings) {
      truncated = true;
      return;
    }
    findings.push({
      ...f,
      id: `${f.ruleId}:${f.sourceRef?.path ?? 'doc'}:${f.sourceRef?.line ?? 0}:${findings.length}`,
      projectId,
      runId,
      viewport,
    });
  };

  const fileSetLower = new Set(files.map((f) => normalizeLocalRef(f.path)));
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f.path));

  for (const file of htmlFiles) {
    const html = file.content ?? '';
    const path = file.path;

    // HTML best practices: doctype
    if (cats.has('html') && !/<!doctype\s+html\b/i.test(html)) {
      push({
        ruleId: 'html-missing-doctype',
        category: 'html',
        severity: 'warning',
        classification: 'measured',
        title: 'Missing <!DOCTYPE html> declaration',
        explanation: 'Without a standards-mode doctype, browsers may render pages in quirks mode.',
        evidence: html.slice(0, 80).replace(/\s+/g, ' '),
        recommendation: 'Add <!DOCTYPE html> as the first line of the HTML document.',
        sourceRef: { path, line: 1 },
      });
    }

    // HTML lang declaration (SEO + A11y)
    const htmlTagMatch = /<html\b[^>]*>/i.exec(html);
    const hasLang = htmlTagMatch ? Boolean(getAttr(htmlTagMatch[0], 'lang')) : false;
    if (!hasLang && (cats.has('seo') || cats.has('accessibility'))) {
      push({
        ruleId: 'doc-missing-lang',
        category: cats.has('accessibility') ? 'accessibility' : 'seo',
        severity: 'warning',
        classification: 'measured',
        title: 'Missing lang attribute on <html>',
        explanation: 'Screen readers and search engines rely on the document lang attribute for pronunciation and language metadata.',
        evidence: htmlTagMatch ? truncateText(htmlTagMatch[0], 100) : '<html> tag omitted',
        recommendation: 'Add a valid BCP-47 lang attribute such as <html lang="en">.',
        sourceRef: { path, line: htmlTagMatch ? lineNumberAt(html, htmlTagMatch.index) : 1 },
      });
    }

    // SEO: title
    if (cats.has('seo')) {
      const titleMatches = Array.from(html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi));
      if (titleMatches.length === 0) {
        push({
          ruleId: 'seo-missing-title',
          category: 'seo',
          severity: 'error',
          classification: 'measured',
          title: 'Missing <title> element',
          explanation: 'Every HTML page should include a descriptive title for browser tabs and search snippets.',
          evidence: 'No <title> found in document',
          recommendation: 'Add a concise, unique <title> inside <head>.',
          sourceRef: { path, line: 1 },
        });
      } else {
        if (titleMatches.length > 1) {
          push({
            ruleId: 'seo-duplicate-title',
            category: 'seo',
            severity: 'warning',
            classification: 'measured',
            title: 'Multiple <title> elements detected',
            explanation: 'Duplicate <title> tags create ambiguous metadata.',
            evidence: `${titleMatches.length} <title> elements found`,
            recommendation: 'Keep exactly one <title> element in <head>.',
            sourceRef: { path, line: lineNumberAt(html, titleMatches[1].index ?? 0) },
          });
        }
        const titleText = (titleMatches[0][1] ?? '').trim();
        if (titleText.length < 10 || titleText.length > 65) {
          push({
            ruleId: 'seo-title-length',
            category: 'seo',
            severity: 'info',
            classification: 'heuristic',
            title: titleText.length < 10 ? 'Document <title> is very short' : 'Document <title> may be truncated',
            explanation: 'Heuristic: descriptive titles between 10 and 65 characters typically read best in browser tabs and snippets.',
            evidence: truncateText(titleText, 100) || '(empty)',
            recommendation: 'Adjust the <title> text to clearly describe the page purpose.',
            sourceRef: { path, line: lineNumberAt(html, titleMatches[0].index ?? 0) },
          });
        }
      }

      // Meta description & viewport & duplicate meta
      const metas = Array.from(html.matchAll(/<meta\b[^>]*>/gi));
      const descMetas = metas.filter((m) => /^description$/i.test(getAttr(m[0], 'name') ?? ''));
      const viewportMetas = metas.filter((m) => /^viewport$/i.test(getAttr(m[0], 'name') ?? ''));
      if (descMetas.length === 0) {
        push({
          ruleId: 'seo-missing-description',
          category: 'seo',
          severity: 'warning',
          classification: 'heuristic',
          title: 'Missing meta description',
          explanation: 'Heuristic: search engines often use <meta name="description"> for page summaries (ranking effect is not measurable locally).',
          evidence: 'No <meta name="description"> found',
          recommendation: 'Add <meta name="description" content="..."> inside <head>.',
          sourceRef: { path, line: 1 },
        });
      } else if (descMetas.length > 1) {
        push({
          ruleId: 'seo-duplicate-description',
          category: 'seo',
          severity: 'warning',
          classification: 'measured',
          title: 'Duplicate meta description tags',
          explanation: 'Multiple description tags produce conflicting page metadata.',
          evidence: `${descMetas.length} description tags found`,
          recommendation: 'Keep only one <meta name="description"> tag.',
          sourceRef: { path, line: lineNumberAt(html, descMetas[1].index ?? 0) },
        });
      }
      if (viewportMetas.length === 0) {
        push({
          ruleId: 'seo-missing-viewport',
          category: 'seo',
          severity: 'warning',
          classification: 'measured',
          title: 'Missing viewport meta tag',
          explanation: 'Responsive pages require a viewport meta tag to scale properly on mobile screens.',
          evidence: 'No <meta name="viewport"> found',
          recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1.0"> inside <head>.',
          sourceRef: { path, line: 1 },
        });
      }

      // Canonical heuristic
      if (!/<link\b[^>]*rel=["']?canonical["']?/i.test(html)) {
        push({
          ruleId: 'seo-missing-canonical',
          category: 'seo',
          severity: 'info',
          classification: 'heuristic',
          title: 'No canonical link declared',
          explanation: 'Heuristic: multi-URL production sites benefit from <link rel="canonical">.',
          evidence: 'No <link rel="canonical"> found',
          recommendation: 'Add a canonical URL when publishing to production.',
          sourceRef: { path, line: 1, approximate: true },
        });
      }
    }

    // Heading hierarchy & h1 count
    if (cats.has('seo') || cats.has('accessibility')) {
      const headings = Array.from(html.matchAll(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi));
      const h1s = headings.filter((h) => h[1].toLowerCase() === 'h1');
      if (h1s.length === 0 && cats.has('seo')) {
        push({
          ruleId: 'seo-missing-h1',
          category: 'seo',
          severity: 'warning',
          classification: 'heuristic',
          title: 'No main <h1> heading found',
          explanation: 'Heuristic: pages usually benefit from one clear top-level <h1> heading.',
          evidence: '0 <h1> elements found',
          recommendation: 'Add an <h1> element describing the main content.',
          sourceRef: { path, line: 1, approximate: true },
        });
      } else if (h1s.length > 1 && cats.has('seo')) {
        push({
          ruleId: 'seo-multiple-h1',
          category: 'seo',
          severity: 'info',
          classification: 'heuristic',
          title: 'Multiple <h1> headings found',
          explanation: 'Heuristic: ensure multiple <h1> elements reflect intentional document sections.',
          evidence: `${h1s.length} <h1> elements found`,
          recommendation: 'Use <h2>-<h6> for subsections under a single primary <h1>.',
          sourceRef: { path, line: lineNumberAt(html, h1s[1].index ?? 0) },
        });
      }
      let prevLevel = 0;
      for (const h of headings) {
        const level = Number(h[1][1]);
        if (prevLevel > 0 && level > prevLevel + 1 && cats.has('accessibility')) {
          push({
            ruleId: 'a11y-heading-skip',
            category: 'accessibility',
            severity: 'warning',
            classification: 'heuristic',
            title: `Heading level skipped (<h${prevLevel}> to <h${level}>)`,
            explanation: 'Skipping heading levels can disorient assistive technology navigation.',
            evidence: truncateText(h[0].replace(/<[^>]+>/g, ''), 80),
            recommendation: `Use <h${prevLevel + 1}> instead of <h${level}> to preserve outline order.`,
            sourceRef: { path, line: lineNumberAt(html, h.index ?? 0) },
          });
        }
        prevLevel = level;
      }
    }

    // Duplicate IDs (HTML + A11y)
    const idMap = new Map<string, number>();
    for (const m of html.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      const id = (m[1] ?? m[2] ?? '').trim();
      if (!id) continue;
      const line = lineNumberAt(html, m.index ?? 0);
      if (idMap.has(id)) {
        if (cats.has('accessibility') || cats.has('html')) {
          push({
            ruleId: 'dom-duplicate-id',
            category: cats.has('accessibility') ? 'accessibility' : 'html',
            severity: 'error',
            classification: 'measured',
            title: `Duplicate element ID "${id}"`,
            explanation: 'Duplicate IDs break label associations, ARIA references, and fragment links.',
            evidence: `id="${id}" also declared on line ${idMap.get(id)}`,
            recommendation: 'Rename one element ID so every id attribute is unique.',
            selector: `#${id}`,
            sourceRef: { path, line },
          });
        }
      } else {
        idMap.set(id, line);
      }
    }

    // Collect <label for="..."> targets
    const labeledFor = new Set<string>();
    for (const m of html.matchAll(/<label\b[^>]*>/gi)) {
      const forVal = getAttr(m[0], 'for');
      if (forVal) labeledFor.add(forVal);
    }

    // Images missing alt text
    if (cats.has('accessibility') || cats.has('seo')) {
      for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
        const tag = m[0];
        const alt = getAttr(tag, 'alt');
        if (alt === null) {
          push({
            ruleId: 'img-missing-alt',
            category: cats.has('accessibility') ? 'accessibility' : 'seo',
            severity: 'error',
            classification: 'measured',
            title: 'Image missing alt attribute',
            explanation: 'Images without alt text cannot be described to screen reader users or indexed properly.',
            evidence: truncateText(tag, 120),
            recommendation: 'Add a concise alt description, or alt="" for purely decorative images.',
            selector: 'img',
            sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
          });
        }
      }
    }

    // Form controls missing accessible labels
    if (cats.has('accessibility')) {
      for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*>/gi)) {
        const tag = m[0];
        const type = (getAttr(tag, 'type') ?? '').toLowerCase();
        if (['hidden', 'submit', 'reset', 'button', 'image'].includes(type)) continue;
        const id = getAttr(tag, 'id');
        const ariaLabel = getAttr(tag, 'aria-label');
        const ariaLabelledBy = getAttr(tag, 'aria-labelledby');
        const title = getAttr(tag, 'title');
        const hasLabel =
          Boolean(ariaLabel) ||
          Boolean(ariaLabelledBy) ||
          Boolean(title) ||
          (id !== null && labeledFor.has(id));
        if (!hasLabel) {
          push({
            ruleId: 'a11y-missing-form-label',
            category: 'accessibility',
            severity: 'error',
            classification: 'measured',
            title: `Form <${m[1].toLowerCase()}> missing accessible label`,
            explanation: 'Users of assistive technology cannot identify unlabeled form controls.',
            evidence: truncateText(tag, 120),
            recommendation: 'Associate a <label for="..."> element or add an aria-label attribute.',
            selector: id ? `#${id}` : m[1].toLowerCase(),
            sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
          });
        }
      }

      // Buttons without accessible names
      for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
        const attrs = m[1] ?? '';
        const text = (m[2] ?? '').replace(/<[^>]+>/g, '').trim();
        const ariaLabel = getAttr(`<button ${attrs}>`, 'aria-label');
        const ariaLabelledBy = getAttr(`<button ${attrs}>`, 'aria-labelledby');
        if (!text && !ariaLabel && !ariaLabelledBy) {
          push({
            ruleId: 'a11y-empty-button',
            category: 'accessibility',
            severity: 'error',
            classification: 'measured',
            title: 'Button missing accessible name',
            explanation: 'Icon-only or empty buttons need an aria-label or visible text.',
            evidence: truncateText(m[0], 120),
            recommendation: 'Add visible text or an aria-label describing the button action.',
            selector: 'button',
            sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
          });
        }
      }

      // Positive tabindex heuristic
      for (const m of html.matchAll(/\btabindex\s*=\s*["']?([1-9]\d*)["']?/gi)) {
        push({
          ruleId: 'a11y-positive-tabindex',
          category: 'accessibility',
          severity: 'warning',
          classification: 'heuristic',
          title: `Positive tabindex="${m[1]}" detected`,
          explanation: 'Positive tabindex disrupts natural keyboard focus order.',
          evidence: truncateText(m[0], 80),
          recommendation: 'Use natural DOM order and tabindex="0" or "-1" instead.',
          sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
        });
      }
    }

    // Links: vague text & invalid/missing href
    if (cats.has('seo')) {
      for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
        const tag = `<a ${m[1] ?? ''}>`;
        const href = getAttr(tag, 'href');
        const text = (m[2] ?? '').replace(/<[^>]+>/g, '').trim().toLowerCase();
        if (href === null || href === '' || href === '#') {
          push({
            ruleId: 'seo-invalid-link-href',
            category: 'seo',
            severity: 'warning',
            classification: 'heuristic',
            title: 'Link missing valid destination href',
            explanation: 'Empty or "#" links provide poor navigation semantics.',
            evidence: truncateText(m[0], 100),
            recommendation: 'Set a real destination URL or use a <button> for in-page actions.',
            sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
          });
        }
        if (/^(click here|read more|here|more|link)$/.test(text)) {
          push({
            ruleId: 'seo-generic-link-text',
            category: 'seo',
            severity: 'info',
            classification: 'heuristic',
            title: `Generic link text "${text}"`,
            explanation: 'Heuristic: descriptive link text improves usability and accessibility.',
            evidence: truncateText(m[0], 100),
            recommendation: 'Replace generic wording with text describing the destination.',
            sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
          });
        }
      }
    }

    // HTML best practices: broken local references & deprecated tags
    if (cats.has('html')) {
      for (const m of html.matchAll(/<(?:link|script|img)\b[^>]*?(?:src|href)=["']([^"']+)["'][^>]*>/gi)) {
        const rawRef = m[1];
        if (!rawRef || /^(https?:|data:|blob:|mailto:|tel:|#|\/\/)/i.test(rawRef)) continue;
        const normalized = normalizeLocalRef(rawRef);
        if (normalized && !fileSetLower.has(normalized)) {
          push({
            ruleId: 'html-broken-local-ref',
            category: 'html',
            severity: 'warning',
            classification: 'measured',
            title: `Local asset reference not found: ${rawRef}`,
            explanation: 'The referenced relative file was not found in the project tree.',
            evidence: truncateText(m[0], 120),
            recommendation: 'Verify the file path and casing or add the missing asset.',
            sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
          });
        }
      }

      for (const m of html.matchAll(/<(font|center|marquee|blink)\b[^>]*>/gi)) {
        push({
          ruleId: 'html-deprecated-element',
          category: 'html',
          severity: 'warning',
          classification: 'measured',
          title: `Deprecated HTML element <${m[1].toLowerCase()}>`,
          explanation: 'Legacy presentational HTML elements are deprecated in modern HTML.',
          evidence: truncateText(m[0], 80),
          recommendation: 'Replace with semantic HTML and CSS styling.',
          sourceRef: { path, line: lineNumberAt(html, m.index ?? 0) },
        });
      }
    }
  }

  return { findings, truncated };
}

export interface AuditBridgeEnvelope {
  channel: typeof AUDIT_BRIDGE_CHANNEL;
  version: typeof AUDIT_BRIDGE_VERSION;
  type: 'audit-result';
  projectId: string;
  runId: string;
  findings: AuditFinding[];
  metrics: AuditPerformanceMetric[];
  unavailableNotes: string[];
  truncated?: boolean;
  /** Logical CSS viewport reported from inside the audited iframe (unaffected by parent CSS transform zoom). */
  logicalViewport?: { width: number; height: number };
}

export interface BridgeValidationContext {
  expectedSource: unknown;
  expectedOrigin?: string | null;
  expectedProjectId: string;
  expectedRunId: string;
  maxFindings?: number;
}

const ALLOWED_CATEGORIES = new Set<AuditCategory>(['seo', 'accessibility', 'performance', 'html']);
const ALLOWED_SEVERITIES = new Set<AuditSeverity>(['error', 'warning', 'info', 'manual']);
const ALLOWED_CLASSIFICATIONS = new Set<MeasurementClassification>([
  'measured',
  'estimated',
  'heuristic',
  'manual-review',
  'unavailable',
]);

/**
 * Validates untrusted `postMessage` audit results received from a preview iframe.
 * Rejects unexpected source windows, mismatched origins, stale runIds, wrong
 * projectIds, oversized payloads, or malformed entries.
 */
export function validateAuditBridgeMessage(
  event: { source: unknown; origin: string; data: unknown },
  ctx: BridgeValidationContext,
): { ok: true; envelope: AuditBridgeEnvelope } | { ok: false; reason: string } {
  if (!event || !ctx.expectedSource || event.source !== ctx.expectedSource) {
    return { ok: false, reason: 'Rejected message from unexpected source window.' };
  }

  // Never trust origin === "null" solely on its own; only accept when source matched above
  // AND expectedOrigin explicitly allows 'null' (opaque sandboxed srcDoc iframe).
  if (ctx.expectedOrigin !== undefined && ctx.expectedOrigin !== null) {
    if (event.origin !== ctx.expectedOrigin) {
      return { ok: false, reason: `Rejected message from unexpected origin "${event.origin}".` };
    }
  } else if (event.origin !== 'null') {
    return { ok: false, reason: `Rejected message from unexpected origin "${event.origin}".` };
  }

  if (!event.data || typeof event.data !== 'object') {
    return { ok: false, reason: 'Malformed audit payload.' };
  }

  let serializedLen = 0;
  try {
    serializedLen = JSON.stringify(event.data).length;
  } catch {
    return { ok: false, reason: 'Non-serializable audit payload.' };
  }
  if (serializedLen > MAX_AUDIT_PAYLOAD_BYTES) {
    return { ok: false, reason: 'Audit payload exceeds maximum allowed size.' };
  }

  const raw = event.data as Record<string, unknown>;
  if (
    raw.channel !== AUDIT_BRIDGE_CHANNEL ||
    raw.version !== AUDIT_BRIDGE_VERSION ||
    raw.type !== 'audit-result'
  ) {
    return { ok: false, reason: 'Invalid audit bridge channel or schema version.' };
  }
  if (raw.projectId !== ctx.expectedProjectId) {
    return { ok: false, reason: 'Audit result projectId does not match active project.' };
  }
  if (raw.runId !== ctx.expectedRunId) {
    return { ok: false, reason: 'Stale audit runId rejected.' };
  }
  if (!Array.isArray(raw.findings) || !Array.isArray(raw.metrics)) {
    return { ok: false, reason: 'Audit payload missing findings or metrics arrays.' };
  }

  const maxFindings = ctx.maxFindings ?? 150;
  const sanitizedFindings: AuditFinding[] = [];
  for (const item of raw.findings.slice(0, maxFindings)) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const category = ALLOWED_CATEGORIES.has(f.category as AuditCategory)
      ? (f.category as AuditCategory)
      : null;
    const severity = ALLOWED_SEVERITIES.has(f.severity as AuditSeverity)
      ? (f.severity as AuditSeverity)
      : null;
    const classification = ALLOWED_CLASSIFICATIONS.has(f.classification as MeasurementClassification)
      ? (f.classification as MeasurementClassification)
      : 'heuristic';
    if (!category || !severity || typeof f.ruleId !== 'string' || typeof f.title !== 'string') {
      continue;
    }
    sanitizedFindings.push({
      id: truncateText(f.id || `${f.ruleId}:${sanitizedFindings.length}`, 120),
      ruleId: truncateText(f.ruleId, 80),
      category,
      severity,
      classification,
      title: truncateText(f.title, 140),
      explanation: truncateText(f.explanation, MAX_AUDIT_TEXT_LENGTH),
      evidence: truncateText(f.evidence, MAX_AUDIT_TEXT_LENGTH),
      recommendation: truncateText(f.recommendation, MAX_AUDIT_TEXT_LENGTH),
      selector: typeof f.selector === 'string' ? truncateText(f.selector, 120) : undefined,
      projectId: ctx.expectedProjectId,
      runId: ctx.expectedRunId,
    });
  }

  const sanitizedMetrics: AuditPerformanceMetric[] = [];
  for (const item of raw.metrics.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Record<string, unknown>;
    if (typeof m.id !== 'string' || typeof m.label !== 'string') continue;
    const classification = ALLOWED_CLASSIFICATIONS.has(m.classification as MeasurementClassification)
      ? (m.classification as MeasurementClassification)
      : 'unavailable';
    const numericVal = typeof m.value === 'number' && Number.isFinite(m.value) ? m.value : null;
    sanitizedMetrics.push({
      id: truncateText(m.id, 60),
      label: truncateText(m.label, 80),
      value: numericVal,
      unit: typeof m.unit === 'string' ? truncateText(m.unit, 20) : '',
      classification,
      note: typeof m.note === 'string' ? truncateText(m.note, 200) : undefined,
    });
  }

  const unavailableNotes = Array.isArray(raw.unavailableNotes)
    ? raw.unavailableNotes.slice(0, 16).map((n) => truncateText(n, 200))
    : [];

  const rawVp = raw.viewport as { width?: unknown; height?: unknown } | undefined;
  const logicalViewport =
    rawVp &&
    typeof rawVp.width === 'number' &&
    Number.isFinite(rawVp.width) &&
    rawVp.width > 0 &&
    rawVp.width <= 16384 &&
    typeof rawVp.height === 'number' &&
    Number.isFinite(rawVp.height) &&
    rawVp.height > 0 &&
    rawVp.height <= 16384
      ? { width: Math.round(rawVp.width), height: Math.round(rawVp.height) }
      : undefined;

  return {
    ok: true,
    envelope: {
      channel: AUDIT_BRIDGE_CHANNEL,
      version: AUDIT_BRIDGE_VERSION,
      type: 'audit-result',
      projectId: ctx.expectedProjectId,
      runId: ctx.expectedRunId,
      findings: sanitizedFindings,
      metrics: sanitizedMetrics,
      unavailableNotes,
      truncated: Boolean(raw.truncated || raw.findings.length > maxFindings),
      logicalViewport,
    },
  };
}

function findingFingerprint(f: AuditFinding): string {
  return `${f.ruleId}::${f.selector ?? f.sourceRef?.path ?? ''}::${f.title}`;
}

/**
 * Compares a previous run to a new run without turning unavailable categories
 * into passing/resolved results.
 */
export function compareAuditRuns(
  previous: { categories: AuditCategory[]; findings: AuditFinding[] },
  current: { categories: AuditCategory[]; findings: AuditFinding[] },
): AuditComparison {
  const currentCats = new Set(current.categories);
  const prevKeys = new Map<string, AuditFinding>();
  for (const f of previous.findings) prevKeys.set(findingFingerprint(f), f);

  const curKeys = new Map<string, AuditFinding>();
  for (const f of current.findings) curKeys.set(findingFingerprint(f), f);

  const resolved: AuditFinding[] = [];
  const persisted: AuditFinding[] = [];
  const newlyDetected: AuditFinding[] = [];
  const unverifiable: AuditFinding[] = [];

  for (const [k, f] of prevKeys.entries()) {
    if (!currentCats.has(f.category)) {
      unverifiable.push(f);
    } else if (curKeys.has(k)) {
      persisted.push(curKeys.get(k)!);
    } else {
      resolved.push(f);
    }
  }
  for (const [k, f] of curKeys.entries()) {
    if (!prevKeys.has(k)) newlyDetected.push(f);
  }

  return { resolved, persisted, newlyDetected, unverifiable };
}

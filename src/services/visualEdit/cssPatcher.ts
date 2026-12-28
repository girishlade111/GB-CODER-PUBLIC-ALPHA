/**
 * Pure CSS validator, rule matcher, and surgical HTML/CSS patch generator
 * for Phase 10 Visual Source Editing (#154).
 *
 * Never reformats entire files, never inserts `!important`, and rejects
 * unsafe CSS values or out-of-allowlist properties.
 */
import {
  ALLOWED_VISUAL_CSS_PROPERTIES,
  type CssRuleDeclaration,
  type MatchedCssRule,
  type StagedStyleChange,
  type VisualCssProperty,
  type VisualEditSourceEntry,
  type VisualSourcePatchProposal,
} from './visualEditTypes.ts';
import type { ProjectFile } from '../../types/files.ts';

const ALLOWED_PROP_SET = new Set<string>(ALLOWED_VISUAL_CSS_PROPERTIES);
const FORBIDDEN_VALUE_RE = /([;{}<>\0]|\/\*|\*\/|expression\s*\(|javascript:|url\s*\(|@import|!important)/i;
const SAFE_VALUE_RE = /^[A-Za-z0-9#().,%+\-/\s"'_]+$/;

export function isAllowedCssProperty(prop: string): prop is VisualCssProperty {
  return ALLOWED_PROP_SET.has(prop.trim().toLowerCase());
}

export function validateCssValue(
  property: string,
  rawValue: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (!isAllowedCssProperty(property)) {
    return { ok: false, error: `Unsupported CSS property: "${property}".` };
  }
  const clean = String(rawValue ?? '').trim();
  if (!clean) return { ok: false, error: 'CSS value cannot be empty.' };
  if (clean.length > 120) return { ok: false, error: 'CSS value exceeds 120 characters.' };
  if (FORBIDDEN_VALUE_RE.test(clean)) {
    return { ok: false, error: 'CSS value contains forbidden tokens (semicolons, braces, url(), !important, comments).' };
  }
  if (!SAFE_VALUE_RE.test(clean)) {
    return { ok: false, error: `CSS value "${clean}" contains unsupported characters.` };
  }
  return { ok: true, value: clean };
}

export function computeContentHash(content: string): string {
  let h = 0x811c9dc5;
  const s = String(content ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${s.length.toString(16)}-${h.toString(16).padStart(8, '0')}`;
}

export function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  const limit = Math.max(0, Math.min(offset, text.length));
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function parseDeclarations(blockText: string, blockStartOffset: number): CssRuleDeclaration[] {
  const decls: CssRuleDeclaration[] = [];
  let i = 0;
  while (i < blockText.length) {
    // Skip comments and whitespace
    while (i < blockText.length && /\s/.test(blockText[i])) i += 1;
    if (blockText[i] === '/' && blockText[i + 1] === '*') {
      const end = blockText.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    const colon = blockText.indexOf(':', i);
    if (colon === -1) break;
    let semi = blockText.indexOf(';', colon + 1);
    if (semi === -1) semi = blockText.length;
    const prop = blockText.slice(i, colon).trim().toLowerCase();
    const val = blockText.slice(colon + 1, semi).trim();
    if (prop && !prop.includes('{') && !prop.includes('}')) {
      decls.push({
        property: prop,
        value: val,
        startOffset: blockStartOffset + i,
        endOffset: blockStartOffset + Math.min(blockText.length, semi + (blockText[semi] === ';' ? 1 : 0)),
      });
    }
    i = semi + 1;
  }
  return decls;
}

interface SimpleRuleBlock {
  selector: string;
  mediaQuery: string | null;
  openBraceOffset: number;
  closeBraceOffset: number;
  declarations: CssRuleDeclaration[];
}

export function parseCssRuleBlocks(cssText: string, baseOffset = 0): SimpleRuleBlock[] {
  const rules: SimpleRuleBlock[] = [];
  let i = 0;
  const mediaStack: string[] = [];
  const braceDepthAtMedia: number[] = [];
  let depth = 0;

  while (i < cssText.length) {
    if (cssText[i] === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    const ch = cssText[i];
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      while (braceDepthAtMedia.length > 0 && depth < braceDepthAtMedia[braceDepthAtMedia.length - 1]) {
        braceDepthAtMedia.pop();
        mediaStack.pop();
      }
      i += 1;
      continue;
    }
    // Look ahead for '{'
    const nextOpen = cssText.indexOf('{', i);
    if (nextOpen === -1) break;
    const header = cssText.slice(i, nextOpen).replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (header.startsWith('@media')) {
      mediaStack.push(header.replace(/^@media\s*/i, '').trim());
      depth += 1;
      braceDepthAtMedia.push(depth);
      i = nextOpen + 1;
      continue;
    }
    if (header.startsWith('@')) {
      // Skip non-media at-rule blocks without descending blindly
      let subDepth = 1;
      let j = nextOpen + 1;
      while (j < cssText.length && subDepth > 0) {
        if (cssText[j] === '{') subDepth += 1;
        else if (cssText[j] === '}') subDepth -= 1;
        j += 1;
      }
      i = j;
      continue;
    }

    // Find matching closing brace for style rule
    const closeIdx = cssText.indexOf('}', nextOpen + 1);
    if (closeIdx === -1) break;
    const body = cssText.slice(nextOpen + 1, closeIdx);
    const selectors = header.split(',').map((s) => s.trim()).filter(Boolean);
    const decls = parseDeclarations(body, baseOffset + nextOpen + 1);
    for (const sel of selectors) {
      rules.push({
        selector: sel,
        mediaQuery: mediaStack.length > 0 ? mediaStack[mediaStack.length - 1] : null,
        openBraceOffset: baseOffset + nextOpen,
        closeBraceOffset: baseOffset + closeIdx,
        declarations: decls,
      });
    }
    i = closeIdx + 1;
  }
  return rules;
}

function selectorSpecificity(sel: string): number {
  const ids = (sel.match(/#[A-Za-z0-9_-]+/g) ?? []).length;
  const classes = (sel.match(/\.[A-Za-z0-9_-]+/g) ?? []).length;
  const tags = (sel.match(/(?:^|[\s>+~])([A-Za-z][A-Za-z0-9-]*)/g) ?? []).length;
  return ids * 100 + classes * 10 + tags;
}

function simpleSelectorMatchesElement(
  selector: string,
  el: { tagName: string; id: string; classes: string[] },
): boolean {
  const clean = selector.trim();
  // Only match single simple selectors deterministically (no fake complex combinator guesses)
  if (!clean || /[\s>+~:[\]]/.test(clean)) return false;
  const m = /^([A-Za-z][A-Za-z0-9-]*)?(#[A-Za-z0-9_-]+)?((?:\.[A-Za-z0-9_-]+)*)$/.exec(clean);
  if (!m) return false;
  const [, tag, idPart, classPart] = m;
  if (tag && tag.toLowerCase() !== el.tagName.toLowerCase()) return false;
  if (idPart && idPart.slice(1) !== el.id) return false;
  if (classPart) {
    const required = classPart.split('.').filter(Boolean);
    for (const c of required) {
      if (!el.classes.includes(c)) return false;
    }
  }
  return Boolean(tag || idPart || classPart);
}

function countSelectorMatchesInHtml(html: string, selector: string): number {
  const clean = selector.trim();
  if (/^#[A-Za-z0-9_-]+$/.test(clean)) {
    const id = clean.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (html.match(new RegExp(`\\bid=["']${id}["']`, 'gi')) ?? []).length;
  }
  if (/^\.[A-Za-z0-9_-]+$/.test(clean)) {
    const cls = clean.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (html.match(new RegExp(`\\bclass=["'][^"']*\\b${cls}\\b[^"']*["']`, 'gi')) ?? []).length;
  }
  if (/^[A-Za-z][A-Za-z0-9-]*$/.test(clean)) {
    const tag = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (html.match(new RegExp(`<${tag}\\b`, 'gi')) ?? []).length;
  }
  return 1;
}

export function findMatchedCssRulesForElement(
  files: ProjectFile[],
  entryHtmlFile: ProjectFile | undefined,
  el: { tagName: string; id: string; classes: string[] },
): MatchedCssRule[] {
  const matches: MatchedCssRule[] = [];
  const htmlText = entryHtmlFile?.content ?? '';

  // 1. Project CSS files
  for (const file of files) {
    if (!/\.css$/i.test(file.path)) continue;
    const hash = computeContentHash(file.content);
    const blocks = parseCssRuleBlocks(file.content, 0);
    for (const b of blocks) {
      if (!simpleSelectorMatchesElement(b.selector, el)) continue;
      const count = countSelectorMatchesInHtml(htmlText, b.selector);
      matches.push({
        id: `${file.path}:${b.openBraceOffset}:${b.selector}`,
        filePath: file.path,
        fileHash: hash,
        sourceKind: 'external-css',
        selector: b.selector,
        mediaQuery: b.mediaQuery,
        line: lineNumberAtOffset(file.content, b.openBraceOffset),
        openBraceOffset: b.openBraceOffset,
        closeBraceOffset: b.closeBraceOffset,
        declarations: b.declarations,
        estimatedMatchCount: Math.max(1, count),
        isShared: count > 1,
        specificity: selectorSpecificity(b.selector),
      });
    }
  }

  // 2. Embedded <style> blocks inside entry HTML
  if (entryHtmlFile) {
    const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    let m: RegExpExecArray | null;
    while ((m = styleRe.exec(entryHtmlFile.content)) !== null) {
      const contentStart = m.index + m[0].indexOf('>') + 1;
      const blocks = parseCssRuleBlocks(m[1], contentStart);
      const hash = computeContentHash(entryHtmlFile.content);
      for (const b of blocks) {
        if (!simpleSelectorMatchesElement(b.selector, el)) continue;
        const count = countSelectorMatchesInHtml(htmlText, b.selector);
        matches.push({
          id: `${entryHtmlFile.path}:${b.openBraceOffset}:${b.selector}`,
          filePath: entryHtmlFile.path,
          fileHash: hash,
          sourceKind: 'embedded-style',
          selector: b.selector,
          mediaQuery: b.mediaQuery,
          line: lineNumberAtOffset(entryHtmlFile.content, b.openBraceOffset),
          openBraceOffset: b.openBraceOffset,
          closeBraceOffset: b.closeBraceOffset,
          declarations: b.declarations,
          estimatedMatchCount: Math.max(1, count),
          isShared: count > 1,
          specificity: selectorSpecificity(b.selector),
        });
      }
    }
  }

  return matches.sort((a, b) => b.specificity - a.specificity);
}

export function applyDeclarationsToStyleText(
  existingStyle: string,
  changes: StagedStyleChange[],
): { ok: true; nextStyle: string } | { ok: false; error: string } {
  const parts = existingStyle
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const map = new Map<string, string>();
  const order: string[] = [];

  for (const part of parts) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (!map.has(prop)) order.push(prop);
    map.set(prop, val);
  }

  for (const ch of changes) {
    const v = validateCssValue(ch.property, ch.value);
    if (!v.ok) return v;
    const key = ch.property.toLowerCase();
    if (!map.has(key)) order.push(key);
    map.set(key, v.value);
  }

  const nextStyle = order.map((k) => `${k}: ${map.get(k)}`).join('; ') + (order.length ? ';' : '');
  return { ok: true, nextStyle };
}

export function buildInlineStylePatchProposal(params: {
  projectId: string;
  revision: string;
  entry: VisualEditSourceEntry;
  currentContent: string;
  changes: StagedStyleChange[];
}): { ok: true; proposal: VisualSourcePatchProposal } | { ok: false; error: string } {
  const { projectId, revision, entry, currentContent, changes } = params;
  if (changes.length === 0) return { ok: false, error: 'No style changes staged.' };
  const currentHash = computeContentHash(currentContent);
  if (currentHash !== entry.fileHash) {
    return { ok: false, error: 'Source file changed since preview was generated. Refresh preview and re-inspect.' };
  }

  const updated = applyDeclarationsToStyleText(entry.inlineStyleValue ?? '', changes);
  if (!updated.ok) return updated;

  let proposedContent: string;
  if (
    entry.styleAttrStart !== undefined &&
    entry.styleAttrEnd !== undefined &&
    entry.styleAttrEnd > entry.styleAttrStart
  ) {
    proposedContent =
      currentContent.slice(0, entry.styleAttrStart) +
      updated.nextStyle +
      currentContent.slice(entry.styleAttrEnd);
  } else {
    const insertAt =
      currentContent[entry.openTagEnd - 2] === '/'
        ? entry.openTagEnd - 2
        : entry.openTagEnd - 1;
    proposedContent =
      currentContent.slice(0, insertAt) +
      ` style="${updated.nextStyle}"` +
      currentContent.slice(insertAt);
  }

  const line = lineNumberAtOffset(currentContent, entry.startOffset);
  return {
    ok: true,
    proposal: {
      projectId,
      revision,
      filePath: entry.path,
      expectedFileHash: currentHash,
      originalContent: currentContent,
      proposedContent,
      targetKind: 'inline',
      scopeDescription: `Inline style on <${entry.tagName}> at ${entry.path}:${line}`,
      isSharedScope: false,
      changes,
      affectedLineStart: line,
      affectedLineEnd: line,
    },
  };
}

export function buildCssRulePatchProposal(params: {
  projectId: string;
  revision: string;
  rule: MatchedCssRule;
  currentContent: string;
  changes: StagedStyleChange[];
}): { ok: true; proposal: VisualSourcePatchProposal } | { ok: false; error: string } {
  const { projectId, revision, rule, currentContent, changes } = params;
  if (changes.length === 0) return { ok: false, error: 'No style changes staged.' };
  const currentHash = computeContentHash(currentContent);
  if (currentHash !== rule.fileHash) {
    return { ok: false, error: 'Stylesheet changed since inspection. Refresh preview and re-inspect.' };
  }

  for (const ch of changes) {
    const check = validateCssValue(ch.property, ch.value);
    if (!check.ok) return check;
  }

  const rawBody = currentContent.slice(rule.openBraceOffset + 1, rule.closeBraceOffset);
  let nextBody = rawBody;
  const eol = currentContent.includes('\r\n') ? '\r\n' : '\n';
  const indentMatch = /\r?\n([ \t]+)\S/.exec(rawBody);
  const indent = indentMatch ? indentMatch[1] : '  ';

  for (const ch of changes) {
    const prop = ch.property.toLowerCase();
    const val = ch.value.trim();
    // Parse real declarations (skipping CSS comments) so commented-out declarations are never overwritten.
    const parsedDecls = parseDeclarations(nextBody, 0);
    const existing = parsedDecls.find((d) => d.property === prop);
    if (existing) {
      const slice = nextBody.slice(existing.startOffset, existing.endOffset);
      const colonIdx = slice.indexOf(':');
      if (colonIdx !== -1) {
        const nextDecl = `${slice.slice(0, colonIdx + 1)} ${val};`;
        nextBody =
          nextBody.slice(0, existing.startOffset) +
          nextDecl +
          nextBody.slice(existing.endOffset);
      }
    } else {
      const trimmedEnd = nextBody.replace(/[ \t]*$/, '');
      const needsNewline = !trimmedEnd.endsWith('\n');
      const needsSemi = trimmedEnd.trim().length > 0 && !trimmedEnd.trim().endsWith(';');
      nextBody =
        (needsSemi ? trimmedEnd + ';' : trimmedEnd) +
        (needsNewline ? eol : '') +
        `${indent}${prop}: ${val};${eol}`;
    }
  }

  const proposedContent =
    currentContent.slice(0, rule.openBraceOffset + 1) +
    nextBody +
    currentContent.slice(rule.closeBraceOffset);

  const lineStart = lineNumberAtOffset(currentContent, rule.openBraceOffset);
  const lineEnd = lineNumberAtOffset(currentContent, rule.closeBraceOffset);
  const mediaLabel = rule.mediaQuery ? ` inside @media ${rule.mediaQuery}` : '';
  return {
    ok: true,
    proposal: {
      projectId,
      revision,
      filePath: rule.filePath,
      expectedFileHash: currentHash,
      originalContent: currentContent,
      proposedContent,
      targetKind: 'css-rule',
      scopeDescription: `CSS rule "${rule.selector}"${mediaLabel} in ${rule.filePath}:${lineStart}`,
      isSharedScope: rule.isShared,
      changes,
      affectedLineStart: lineStart,
      affectedLineEnd: lineEnd,
      warning: rule.isShared
        ? `Shared selector: modifying "${rule.selector}" may affect approximately ${rule.estimatedMatchCount} elements.`
        : undefined,
    },
  };
}

/**
 * Deterministic HTML Opening-Tag Source Marker & IDE-Owned Source Map
 * (Phase 10 / Issue #154).
 *
 * Temporary `data-gb-ve-id` attributes are injected ONLY into ephemeral
 * `srcDoc` previews and NEVER written to authored project files or exports.
 */
import type { ProjectFile } from '../../types/files.ts';
import { normalizeWorkspaceRelativePath } from '../../utils/workspacePath.ts';
import { computeContentHash, lineNumberAtOffset } from './cssPatcher.ts';
import type { VisualEditSourceEntry, VisualEditSourceMap } from './visualEditTypes.ts';

const SKIP_TAGS = new Set(['!doctype', 'html', 'head', 'meta', 'title', 'link', 'style', 'script', 'base']);

export interface InstrumentedHtmlResult {
  instrumentedHtml: string;
  sourceMap: VisualEditSourceMap;
}

export function stripVisualEditMarkers(html: string): string {
  return String(html ?? '').replace(/\sdata-gb-ve-id="ve-\d+"/g, '');
}

function extractAttr(tagSlice: string, attrName: string): { value: string; valueStart: number; valueEnd: number } | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tagSlice);
  if (!m) return null;
  const rawMatch = m[0];
  const quoteChar = m[1] !== undefined ? '"' : "'";
  const val = m[1] !== undefined ? m[1] : (m[2] ?? '');
  const qOpen = rawMatch.indexOf(quoteChar);
  const valueStart = m.index + qOpen + 1;
  return { value: val, valueStart, valueEnd: valueStart + val.length };
}

/**
 * Instruments static HTML opening tags with ephemeral `data-gb-ve-id` markers
 * and builds an IDE-owned source map with exact character ranges & content hash.
 */
export function instrumentHtmlForVisualEdit(params: {
  projectId: string;
  entryHtmlPath: string;
  html: string;
  cssFiles?: ProjectFile[];
}): InstrumentedHtmlResult {
  const safePath = normalizeWorkspaceRelativePath(params.entryHtmlPath) || 'index.html';
  const rawHtml = params.html;
  const entryFileHash = computeContentHash(rawHtml);
  const revision = `rev-${entryFileHash}`;
  const markers: Record<string, VisualEditSourceEntry> = {};

  const out: string[] = [];
  let cursor = 0;
  let markerIdx = 0;
  let inScriptOrStyle: 'script' | 'style' | null = null;

  while (cursor < rawHtml.length) {
    const lt = rawHtml.indexOf('<', cursor);
    if (lt === -1) {
      out.push(rawHtml.slice(cursor));
      break;
    }
    out.push(rawHtml.slice(cursor, lt));

    // Skip HTML comments
    if (rawHtml.startsWith('<!--', lt)) {
      const end = rawHtml.indexOf('-->', lt + 4);
      if (end === -1) {
        out.push(rawHtml.slice(lt));
        break;
      }
      out.push(rawHtml.slice(lt, end + 3));
      cursor = end + 3;
      continue;
    }

    // Find end of tag respecting quoted attributes
    let gt = -1;
    let quote: '"' | "'" | null = null;
    for (let j = lt + 1; j < rawHtml.length; j += 1) {
      const ch = rawHtml[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        gt = j;
        break;
      }
    }
    if (gt === -1) {
      out.push(rawHtml.slice(lt));
      break;
    }

    const tagText = rawHtml.slice(lt, gt + 1);
    const openMatch = /^<(\/?)([A-Za-z!][A-Za-z0-9-]*)/.exec(tagText);
    const isClosing = openMatch?.[1] === '/';
    const tagName = (openMatch?.[2] ?? '').toLowerCase();

    if (inScriptOrStyle) {
      if (isClosing && tagName === inScriptOrStyle) {
        inScriptOrStyle = null;
      }
      out.push(tagText);
      cursor = gt + 1;
      continue;
    }

    if (!isClosing && (tagName === 'script' || tagName === 'style')) {
      inScriptOrStyle = tagName;
      out.push(tagText);
      cursor = gt + 1;
      continue;
    }

    if (isClosing || !tagName || SKIP_TAGS.has(tagName) || tagText.startsWith('<!') || tagText.startsWith('<?')) {
      out.push(tagText);
      cursor = gt + 1;
      continue;
    }

    // Instrument eligible static HTML opening tag
    const markerId = `ve-${markerIdx++}`;
    const idAttr = extractAttr(tagText, 'id');
    const classAttr = extractAttr(tagText, 'class');
    const styleAttr = extractAttr(tagText, 'style');

    const line = lineNumberAtOffset(rawHtml, lt);
    const lastNl = rawHtml.lastIndexOf('\n', lt - 1);
    const column = lt - lastNl;

    markers[markerId] = {
      markerId,
      projectId: params.projectId,
      path: safePath,
      fileHash: entryFileHash,
      tagName,
      idAttr: idAttr?.value || undefined,
      classAttr: classAttr?.value || undefined,
      startOffset: lt,
      openTagEnd: gt + 1,
      line,
      column,
      inlineStyleValue: styleAttr?.value,
      styleAttrStart: styleAttr ? lt + styleAttr.valueStart : undefined,
      styleAttrEnd: styleAttr ? lt + styleAttr.valueEnd : undefined,
    };

    const insertPos = tagText.endsWith('/>') ? tagText.length - 2 : tagText.length - 1;
    out.push(`${tagText.slice(0, insertPos)} data-gb-ve-id="${markerId}"${tagText.slice(insertPos)}`);
    cursor = gt + 1;
  }

  const cssFileHashes: Record<string, string> = {};
  for (const cf of params.cssFiles ?? []) {
    cssFileHashes[cf.path] = computeContentHash(cf.content);
  }

  return {
    instrumentedHtml: out.join(''),
    sourceMap: {
      projectId: params.projectId,
      revision,
      entryHtmlPath: safePath,
      entryFileHash,
      markers,
      cssFileHashes,
    },
  };
}

export function resolveMarkerSource(
  sourceMap: VisualEditSourceMap | null,
  markerId: string | null,
  currentFiles: ProjectFile[],
  expectedProjectId: string,
): {
  confidence: 'verified' | 'ambiguous' | 'stale' | 'unsupported';
  entry: VisualEditSourceEntry | null;
  reason: string;
} {
  if (!sourceMap || sourceMap.projectId !== expectedProjectId) {
    return { confidence: 'unsupported', entry: null, reason: 'No active source map for this project.' };
  }
  if (!markerId) {
    return {
      confidence: 'ambiguous',
      entry: null,
      reason: 'Element has no static source marker (possibly dynamically created by JavaScript). Editing disabled.',
    };
  }
  const entry = sourceMap.markers[markerId];
  if (!entry) {
    return {
      confidence: 'ambiguous',
      entry: null,
      reason: `Source marker "${markerId}" is missing from the IDE-owned source map.`,
    };
  }
  const file = currentFiles.find((f) => f.path === entry.path);
  if (!file) {
    return {
      confidence: 'stale',
      entry: null,
      reason: `Authored file "${entry.path}" no longer exists.`,
    };
  }
  if (computeContentHash(file.content) !== entry.fileHash) {
    return {
      confidence: 'stale',
      entry,
      reason: `File "${entry.path}" changed since the preview was built. Reload preview before editing.`,
    };
  }
  return {
    confidence: 'verified',
    entry,
    reason: `Verified static HTML mapping at ${entry.path}:${entry.line}:${entry.column}.`,
  };
}

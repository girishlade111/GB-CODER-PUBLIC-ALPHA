/**
 * Project Dependency Graph analyzer (#108).
 *
 * Pure zero-execution static dependency graph built directly from project files.
 * Uses linear comment- and string-aware scanning (no catastrophic regex
 * backtracking, never treats comments or arbitrary strings as dependencies).
 *
 * Supports:
 * - Static JS/TS/JSX/TSX/MJS/CJS/Vue named, default, namespace, side-effect,
 *   type imports, and re-exports.
 * - CommonJS `require('literal')`.
 * - Statically identifiable dynamic imports `import('literal')` as edges;
 *   computed/dynamic `import(expr)` flagged as unsupported.
 * - JSON and CSS references from JS/TS.
 * - CSS `@import` and `url()` without double-counting `@import url(...)`.
 * - HTML `<script src>`, `<link href>`, `<img src>` with HTML comments stripped.
 *
 * Distinguishes: resolved local, missing local, external package/URL, and
 * unsupported path aliases (`@/...`, `~/...`, `#...`).
 */

import type { ProjectFile } from '../../types/files';

export const MAX_GRAPH_FILES = 1500;
export const MAX_GRAPH_EDGES = 10000;

export type DependencyEdgeKind =
  | 'js-import'
  | 'js-reexport'
  | 'js-dynamic-import'
  | 'js-require'
  | 'css-import'
  | 'css-url'
  | 'html-script'
  | 'html-style'
  | 'html-asset';

export type DependencyEdgeStatus = 'resolved' | 'missing' | 'external' | 'alias';

export interface DependencyNode {
  id: string;
  label: string;
  ext: string;
  kind: 'file' | 'missing' | 'external' | 'alias';
  inCycle: boolean;
  incomingCount: number;
  outgoingCount: number;
}

export interface DependencyEdge {
  id: string;
  from: string;
  to: string;
  specifier: string;
  kind: DependencyEdgeKind;
  status: DependencyEdgeStatus;
  line: number;
  column: number;
  inCycle: boolean;
}

export interface DynamicImportNote {
  file: string;
  line: number;
  snippet: string;
}

export interface DependencyGraphResult {
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  cycles: string[][];
  dynamicImports: DynamicImportNote[];
  potentiallyUnusedFiles: string[];
  truncated: boolean;
  durationMs: number;
  summary: {
    fileCount: number;
    edgeCount: number;
    resolvedCount: number;
    missingCount: number;
    externalCount: number;
    aliasCount: number;
    cycleCount: number;
    dynamicImportCount: number;
    unusedCount: number;
  };
}

function norm(p: string): string {
  const parts = p.replace(/\\/g, '/').replace(/^\/+/, '').split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0) out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}

function fileExt(p: string): string {
  const base = p.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function resolveRelative(fromPath: string, specifier: string): string {
  const clean = specifier.split('?')[0].split('#')[0].trim();
  if (clean.startsWith('/')) return norm(clean);
  const baseDir = norm(fromPath).split('/').slice(0, -1).join('/');
  return norm(baseDir ? `${baseDir}/${clean}` : clean);
}

const PROBING_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.css', '.scss', '.json', '.vue'];

function matchProjectFile(
  resolvedBase: string,
  byLower: Map<string, string>,
): string | null {
  const lower = resolvedBase.toLowerCase();
  if (byLower.has(lower)) return byLower.get(lower)!;
  for (const ext of PROBING_EXTS) {
    if (byLower.has(`${lower}${ext}`)) return byLower.get(`${lower}${ext}`)!;
  }
  for (const ext of PROBING_EXTS) {
    if (byLower.has(`${lower}/index${ext}`)) return byLower.get(`${lower}/index${ext}`)!;
  }
  return null;
}

function isExternalUrl(spec: string): boolean {
  return /^(https?:|data:|blob:|mailto:|tel:|\/\/|#)/i.test(spec.trim());
}

function isUnsupportedAlias(spec: string): boolean {
  const s = spec.trim();
  // Common bundler aliases that require tsconfig/vite alias resolution
  return /^(@\/|~\/|#[^/])/.test(s);
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineColFromStarts(starts: number[], index: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: index - starts[lo] + 1 };
}

/**
 * Replaces JS/TS/CSS comments with spaces while keeping line breaks and exact
 * character offsets intact so reported line/column numbers stay exact.
 */
function blankCommentsAndStringsForJs(src: string): { code: string; literals: Map<number, string> } {
  const len = src.length;
  const out: string[] = [];
  const literals = new Map<number, string>();
  let i = 0;

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];
    // Single-line comment
    if (ch === '/' && next === '/') {
      out.push('  ');
      i += 2;
      while (i < len && src[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      out.push('  ');
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) {
        out.push(src[i] === '\n' ? '\n' : ' ');
        i++;
      }
      if (i < len) {
        out.push('  ');
        i += 2;
      }
      continue;
    }
    // Single or double quoted string literal -> replace inner chars with spaces, record original
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i++;
      let val = '';
      let escaped = false;
      while (i < len) {
        const c = src[i];
        if (escaped) {
          val += c;
          escaped = false;
          i++;
          continue;
        }
        if (c === '\\') {
          escaped = true;
          i++;
          continue;
        }
        if (c === quote || c === '\n') break;
        val += c;
        i++;
      }
      const closed = i < len && src[i] === quote;
      if (closed) i++;
      const total = i - start;
      // Record token marker: __STR<start>__ padded? Better: preserve quote + blank body
      // and store literal value indexed by opening quote offset.
      if (closed) literals.set(start, val);
      const placeholder = `${quote}${''.padEnd(Math.max(0, total - (closed ? 2 : 1)), ' ')}${closed ? quote : ''}`;
      out.push(placeholder);
      continue;
    }
    // Template literal (blank out so fake "import ..." inside templates is ignored)
    if (ch === '`') {
      const start = i;
      i++;
      let escaped = false;
      while (i < len) {
        const c = src[i];
        if (escaped) {
          escaped = false;
          i++;
          continue;
        }
        if (c === '\\') {
          escaped = true;
          i++;
          continue;
        }
        if (c === '`') {
          i++;
          break;
        }
        i++;
      }
      const segment = src.slice(start, i);
      out.push(segment.replace(/[^\n]/g, ' '));
      continue;
    }
    out.push(ch);
    i++;
  }

  return { code: out.join(''), literals };
}

function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

function stripHtmlComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function extractVueScriptBlocks(content: string): string {
  // Replace everything outside <script ...>...</script> with spaces/newlines to preserve line numbers
  const out = content.replace(/[^\n]/g, ' ').split('');
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const startTagEnd = m.index + m[0].indexOf('>') + 1;
    const body = m[1];
    for (let k = 0; k < body.length; k++) {
      out[startTagEnd + k] = body[k];
    }
  }
  return out.join('');
}

interface JsSpecHit {
  specifier: string;
  kind: DependencyEdgeKind;
  index: number;
}

function scanJsDependencies(
  rawContent: string,
  isVue: boolean,
  lineStarts: number[],
): { hits: JsSpecHit[]; dynamicNotes: Array<{ line: number; snippet: string }> } {
  const source = isVue ? extractVueScriptBlocks(rawContent) : rawContent;
  const { code, literals } = blankCommentsAndStringsForJs(source);
  const hits: JsSpecHit[] = [];
  const dynamicNotes: Array<{ line: number; snippet: string }> = [];

  const isIdentChar = (c: string | undefined) => !!c && /[A-Za-z0-9_$]/.test(c);

  const skipWs = (idx: number): number => {
    while (idx < code.length && /\s/.test(code[idx])) idx++;
    return idx;
  };

  const readKeyword = (idx: number): { word: string; end: number } | null => {
    if (!isIdentChar(code[idx])) return null;
    if (idx > 0 && (isIdentChar(code[idx - 1]) || code[idx - 1] === '.')) return null;
    let end = idx;
    while (end < code.length && isIdentChar(code[end])) end++;
    return { word: code.slice(idx, end), end };
  };

  const readStringAt = (idx: number): { value: string; end: number } | null => {
    const pos = skipWs(idx);
    const q = code[pos];
    if (q !== "'" && q !== '"') return null;
    const val = literals.get(pos);
    if (val === undefined) return null;
    const closeIdx = code.indexOf(q, pos + 1);
    return closeIdx >= 0 ? { value: val, end: closeIdx + 1 } : null;
  };

  let i = 0;
  while (i < code.length) {
    const kw = readKeyword(i);
    if (!kw) {
      i++;
      continue;
    }

    if (kw.word === 'import') {
      const after = skipWs(kw.end);
      // Dynamic import: import(...)
      if (code[after] === '(') {
        const strArg = readStringAt(after + 1);
        const closePos = strArg ? skipWs(strArg.end) : -1;
        if (strArg && (code[closePos] === ')' || code[closePos] === ',')) {
          hits.push({ specifier: strArg.value, kind: 'js-dynamic-import', index: i });
        } else {
          const endParen = code.indexOf(')', after + 1);
          const snippet = rawContent.slice(i, endParen >= 0 ? Math.min(endParen + 1, i + 80) : i + 60).trim();
          const { line } = lineColFromStarts(lineStarts, i);
          dynamicNotes.push({ line, snippet });
        }
        i = after + 1;
        continue;
      }
      // Side-effect import: import './foo.css'
      const directStr = readStringAt(after);
      if (directStr) {
        hits.push({ specifier: directStr.value, kind: 'js-import', index: i });
        i = directStr.end;
        continue;
      }
      // Clause import: import ... from './foo'
      // Bound scan to same statement (stop at ';') so we never swallow distant code.
      let p = after;
      while (p < code.length && code[p] !== ';') {
        const inner = readKeyword(p);
        if (inner && inner.word === 'from') {
          const spec = readStringAt(inner.end);
          if (spec) {
            hits.push({ specifier: spec.value, kind: 'js-import', index: i });
            p = spec.end;
            break;
          }
        }
        if (inner && (inner.word === 'export' || inner.word === 'import')) {
          break;
        }
        p = inner ? inner.end : p + 1;
      }
      i = Math.max(kw.end, p);
      continue;
    }

    if (kw.word === 'export') {
      const after = skipWs(kw.end);
      // Only re-exports start with `{`, `*`, or `type {` followed by `from '...'`
      let p = after;
      if (code.startsWith('type', p) && !isIdentChar(code[p + 4])) {
        p = skipWs(p + 4);
      }
      if (code[p] === '{') {
        const closeBrace = code.indexOf('}', p + 1);
        if (closeBrace >= 0) {
          const maybeFrom = readKeyword(skipWs(closeBrace + 1));
          if (maybeFrom && maybeFrom.word === 'from') {
            const spec = readStringAt(maybeFrom.end);
            if (spec) {
              hits.push({ specifier: spec.value, kind: 'js-reexport', index: i });
              i = spec.end;
              continue;
            }
          }
        }
      } else if (code[p] === '*') {
        p = skipWs(p + 1);
        const maybeAs = readKeyword(p);
        if (maybeAs && maybeAs.word === 'as') {
          const ns = readKeyword(skipWs(maybeAs.end));
          if (ns) p = skipWs(ns.end);
        }
        const maybeFrom = readKeyword(p);
        if (maybeFrom && maybeFrom.word === 'from') {
          const spec = readStringAt(maybeFrom.end);
          if (spec) {
            hits.push({ specifier: spec.value, kind: 'js-reexport', index: i });
            i = spec.end;
            continue;
          }
        }
      }
      i = kw.end;
      continue;
    }

    if (kw.word === 'require') {
      const after = skipWs(kw.end);
      if (code[after] === '(') {
        const strArg = readStringAt(after + 1);
        if (strArg && code[skipWs(strArg.end)] === ')') {
          hits.push({ specifier: strArg.value, kind: 'js-require', index: i });
          i = strArg.end;
          continue;
        }
      }
      i = kw.end;
      continue;
    }

    i = kw.end;
  }

  return { hits, dynamicNotes };
}

export function buildProjectDependencyGraph(files: ProjectFile[]): DependencyGraphResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const truncated = files.length > MAX_GRAPH_FILES;
  const scoped = files.slice(0, MAX_GRAPH_FILES);
  const byLower = new Map<string, string>();
  const nodeMap = new Map<string, DependencyNode>();

  for (const f of scoped) {
    const clean = norm(f.path);
    byLower.set(clean.toLowerCase(), clean);
    nodeMap.set(clean, {
      id: clean,
      label: clean.split('/').pop() || clean,
      ext: fileExt(clean),
      kind: 'file',
      inCycle: false,
      incomingCount: 0,
      outgoingCount: 0,
    });
  }

  const edges: DependencyEdge[] = [];
  const dynamicImports: DynamicImportNote[] = [];

  const addEdge = (
    from: string,
    specifier: string,
    kind: DependencyEdgeKind,
    index: number,
    lineStarts: number[],
  ) => {
    if (edges.length >= MAX_GRAPH_EDGES) return;
    const raw = specifier.trim();
    if (!raw || /^(data:|blob:|mailto:|tel:|#)/i.test(raw)) return;
    const { line, column } = lineColFromStarts(lineStarts, index);

    let to: string;
    let status: DependencyEdgeStatus;

    if (isExternalUrl(raw)) {
      to = `ext:${raw}`;
      status = 'external';
      if (!nodeMap.has(to)) {
        nodeMap.set(to, {
          id: to,
          label: raw,
          ext: '',
          kind: 'external',
          inCycle: false,
          incomingCount: 0,
          outgoingCount: 0,
        });
      }
    } else if (
      (kind === 'js-import' || kind === 'js-reexport' || kind === 'js-dynamic-import' || kind === 'js-require') &&
      isUnsupportedAlias(raw)
    ) {
      to = `alias:${raw}`;
      status = 'alias';
      if (!nodeMap.has(to)) {
        nodeMap.set(to, {
          id: to,
          label: `${raw} (alias)`,
          ext: '',
          kind: 'alias',
          inCycle: false,
          incomingCount: 0,
          outgoingCount: 0,
        });
      }
    } else if (
      (kind === 'js-import' || kind === 'js-reexport' || kind === 'js-dynamic-import' || kind === 'js-require') &&
      !(raw.startsWith('./') || raw.startsWith('../') || raw.startsWith('/'))
    ) {
      to = `ext:${raw}`;
      status = 'external';
      if (!nodeMap.has(to)) {
        nodeMap.set(to, {
          id: to,
          label: raw,
          ext: '',
          kind: 'external',
          inCycle: false,
          incomingCount: 0,
          outgoingCount: 0,
        });
      }
    } else {
      const resolved = resolveRelative(from, raw);
      const matched = matchProjectFile(resolved, byLower);
      if (matched) {
        to = matched;
        status = 'resolved';
      } else {
        to = `missing:${resolved}`;
        status = 'missing';
        if (!nodeMap.has(to)) {
          nodeMap.set(to, {
            id: to,
            label: `${resolved} (missing)`,
            ext: fileExt(resolved),
            kind: 'missing',
            inCycle: false,
            incomingCount: 0,
            outgoingCount: 0,
          });
        }
      }
    }

    edges.push({
      id: `${from}::${to}::${line}:${column}:${kind}`,
      from,
      to,
      specifier: raw,
      kind,
      status,
      line,
      column,
      inCycle: false,
    });
  };

  for (const f of scoped) {
    if (f.encoding === 'base64') continue;
    const content = f.content || '';
    if (!content || content.startsWith('data:image/')) continue;
    const from = norm(f.path);
    const ext = fileExt(from);
    const lineStarts = buildLineStarts(content);

    if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'tsx', 'vue'].includes(ext)) {
      const scanned = scanJsDependencies(content, ext === 'vue', lineStarts);
      for (const hit of scanned.hits) {
        addEdge(from, hit.specifier, hit.kind, hit.index, lineStarts);
      }
      for (const note of scanned.dynamicNotes) {
        dynamicImports.push({ file: from, line: note.line, snippet: note.snippet });
      }
    } else if (ext === 'css' || ext === 'scss') {
      const cleanCss = stripCssComments(content);
      const importUrlRanges: Array<[number, number]> = [];
      const cssImportRe = /@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])/g;
      let m: RegExpExecArray | null;
      while ((m = cssImportRe.exec(cleanCss)) !== null) {
        importUrlRanges.push([m.index, m.index + m[0].length]);
        addEdge(from, m[1] || m[2], 'css-import', m.index, lineStarts);
      }
      const urlRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;
      while ((m = urlRe.exec(cleanCss)) !== null) {
        // Avoid double-counting @import url(...)
        const insideImport = importUrlRanges.some(([s, e]) => m!.index >= s && m!.index < e);
        if (insideImport) continue;
        addEdge(from, m[1], 'css-url', m.index, lineStarts);
      }
    } else if (ext === 'html' || ext === 'htm') {
      const cleanHtml = stripHtmlComments(content);
      let m: RegExpExecArray | null;
      const scriptRe = /<script\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi;
      while ((m = scriptRe.exec(cleanHtml)) !== null) {
        addEdge(from, m[1], 'html-script', m.index, lineStarts);
      }
      const linkRe = /<link\b[^>]*?\bhref=["']([^"']+)["'][^>]*>/gi;
      while ((m = linkRe.exec(cleanHtml)) !== null) {
        addEdge(from, m[1], 'html-style', m.index, lineStarts);
      }
      const imgRe = /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi;
      while ((m = imgRe.exec(cleanHtml)) !== null) {
        addEdge(from, m[1], 'html-asset', m.index, lineStarts);
      }
    }
  }

  // Adjacency for internal resolved edges + cycle detection
  const adj = new Map<string, string[]>();
  const edgeIndexByPair = new Map<string, DependencyEdge[]>();
  for (const e of edges) {
    const fn = nodeMap.get(e.from);
    const tn = nodeMap.get(e.to);
    if (fn) fn.outgoingCount++;
    if (tn) tn.incomingCount++;
    if (e.status === 'resolved') {
      const list = adj.get(e.from) ?? [];
      if (!list.includes(e.to)) list.push(e.to);
      adj.set(e.from, list);
      const key = `${e.from}\0${e.to}`;
      const el = edgeIndexByPair.get(key) ?? [];
      el.push(e);
      edgeIndexByPair.set(key, el);
    }
  }

  const cycles: string[][] = [];
  const state = new Map<string, number>(); // 0 unvisited, 1 visiting, 2 done
  const stack: string[] = [];
  const stackIdx = new Map<string, number>();
  const cycleNodeSet = new Set<string>();
  const cycleEdgePairs = new Set<string>();

  const dfs = (u: string) => {
    state.set(u, 1);
    stackIdx.set(u, stack.length);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const sv = state.get(v) ?? 0;
      if (sv === 1) {
        const idx = stackIdx.get(v);
        if (idx !== undefined) {
          const cyc = [...stack.slice(idx), v];
          if (cycles.length < 50) cycles.push(cyc);
          for (let k = 0; k < cyc.length - 1; k++) {
            cycleNodeSet.add(cyc[k]);
            cycleEdgePairs.add(`${cyc[k]}\0${cyc[k + 1]}`);
          }
          cycleNodeSet.add(v);
        }
      } else if (sv === 0) {
        dfs(v);
      }
    }
    stack.pop();
    stackIdx.delete(u);
    state.set(u, 2);
  };

  for (const node of nodeMap.values()) {
    if (node.kind === 'file' && (state.get(node.id) ?? 0) === 0) {
      dfs(node.id);
    }
  }

  for (const nId of cycleNodeSet) {
    const nd = nodeMap.get(nId);
    if (nd) nd.inCycle = true;
  }
  for (const pair of cycleEdgePairs) {
    for (const e of edgeIndexByPair.get(pair) ?? []) {
      e.inCycle = true;
    }
  }

  const potentiallyUnusedFiles = Array.from(nodeMap.values())
    .filter((n) => n.kind === 'file' && n.incomingCount === 0 && !/(^|\/)(index\.html|package\.json|README\.md|vite\.config\..+|tsconfig\.json)$/i.test(n.id))
    .map((n) => n.id)
    .sort();

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    nodes: Array.from(nodeMap.values()),
    edges,
    cycles,
    dynamicImports,
    potentiallyUnusedFiles,
    truncated,
    durationMs: Math.round((t1 - t0) * 100) / 100,
    summary: {
      fileCount: scoped.length,
      edgeCount: edges.length,
      resolvedCount: edges.filter((e) => e.status === 'resolved').length,
      missingCount: edges.filter((e) => e.status === 'missing').length,
      externalCount: edges.filter((e) => e.status === 'external').length,
      aliasCount: edges.filter((e) => e.status === 'alias').length,
      cycleCount: cycles.length,
      dynamicImportCount: dynamicImports.length,
      unusedCount: potentiallyUnusedFiles.length,
    },
  };
}

export function filterGraphByDepth(
  graph: DependencyGraphResult,
  rootNodeId: string,
  maxDepth: number,
  direction: 'out' | 'in' | 'both' = 'both',
): { nodeIds: Set<string>; edges: DependencyEdge[] } {
  const depth = Math.max(1, Math.min(8, Math.floor(maxDepth) || 2));
  const outAdj = new Map<string, string[]>();
  const inAdj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const ol = outAdj.get(e.from) ?? [];
    ol.push(e.to);
    outAdj.set(e.from, ol);
    const il = inAdj.get(e.to) ?? [];
    il.push(e.from);
    inAdj.set(e.to, il);
  }

  const visited = new Map<string, number>([[rootNodeId, 0]]);
  const queue: Array<{ id: string; d: number }> = [{ id: rootNodeId, d: 0 }];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.d >= depth) continue;
    if (direction === 'out' || direction === 'both') {
      for (const next of outAdj.get(cur.id) ?? []) {
        if (!visited.has(next)) {
          visited.set(next, cur.d + 1);
          queue.push({ id: next, d: cur.d + 1 });
        }
      }
    }
    if (direction === 'in' || direction === 'both') {
      for (const prev of inAdj.get(cur.id) ?? []) {
        if (!visited.has(prev)) {
          visited.set(prev, cur.d + 1);
          queue.push({ id: prev, d: cur.d + 1 });
        }
      }
    }
  }

  const nodeIds = new Set(visited.keys());
  const filteredEdges = graph.edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));
  return { nodeIds, edges: filteredEdges };
}

export function exportDependencyGraphJson(graph: DependencyGraphResult): string {
  return JSON.stringify(
    {
      format: 'gb-coder-dependency-graph-v1',
      generatedAt: new Date().toISOString(),
      summary: graph.summary,
      truncated: graph.truncated,
      cycles: graph.cycles,
      dynamicImports: graph.dynamicImports,
      potentiallyUnusedFiles: graph.potentiallyUnusedFiles,
      nodes: graph.nodes,
      edges: graph.edges,
    },
    null,
    2,
  );
}

export function exportDependencyGraphDot(graph: DependencyGraphResult): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const lines = ['digraph Dependencies {', '  rankdir=LR;'];
  for (const n of graph.nodes) {
    const color =
      n.kind === 'missing'
        ? 'crimson'
        : n.kind === 'alias'
          ? 'purple'
          : n.kind === 'external'
            ? 'orange'
            : n.inCycle
              ? 'goldenrod'
              : 'steelblue';
    lines.push(`  "${esc(n.id)}" [label="${esc(n.label)}" color="${color}"];`);
  }
  for (const e of graph.edges) {
    const style = e.status === 'missing' ? 'dashed' : e.status === 'external' ? 'dotted' : 'solid';
    lines.push(`  "${esc(e.from)}" -> "${esc(e.to)}" [style=${style}];`);
  }
  lines.push('}');
  return lines.join('\n');
}

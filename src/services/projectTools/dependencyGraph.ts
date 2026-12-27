/**
 * Project Dependency Graph analyzer (#108).
 *
 * Pure zero-execution static dependency graph built directly from project files.
 * Supports static JS/TS/JSX/TSX/Vue imports, CSS @import/url(), and HTML
 * script/link/img references. Flags missing modules, circular chains, external
 * packages, and unsupported dynamic imports without inventing edges.
 */

import type { ProjectFile } from '../../types/files';

export const MAX_GRAPH_FILES = 300;
export const MAX_GRAPH_EDGES = 1500;

export type DependencyEdgeKind = 'js-import' | 'js-require' | 'css-import' | 'css-url' | 'html-script' | 'html-style' | 'html-asset';
export type DependencyEdgeStatus = 'resolved' | 'missing' | 'external';

export interface DependencyNode {
  id: string;
  label: string;
  kind: 'file' | 'missing' | 'external';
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
  truncated: boolean;
  summary: {
    fileCount: number;
    edgeCount: number;
    missingCount: number;
    externalCount: number;
    cycleCount: number;
    dynamicImportCount: number;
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

function resolveRelative(fromPath: string, specifier: string): string {
  const clean = specifier.split('?')[0].split('#')[0].trim();
  if (clean.startsWith('/')) return norm(clean);
  const baseDir = norm(fromPath).split('/').slice(0, -1).join('/');
  return norm(baseDir ? `${baseDir}/${clean}` : clean);
}

const PROBING_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.json', '.vue'];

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

function lineColAt(text: string, index: number): { line: number; column: number } {
  const slice = text.slice(0, index);
  const lines = slice.split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

export function buildProjectDependencyGraph(files: ProjectFile[]): DependencyGraphResult {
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
    text: string,
  ) => {
    if (edges.length >= MAX_GRAPH_EDGES) return;
    const raw = specifier.trim();
    if (!raw || /^(data:|blob:|mailto:|tel:|#)/i.test(raw)) return;
    const { line, column } = lineColAt(text, index);

    let to: string;
    let status: DependencyEdgeStatus;

    if (isExternalUrl(raw)) {
      to = `ext:${raw}`;
      status = 'external';
      if (!nodeMap.has(to)) {
        nodeMap.set(to, { id: to, label: raw, kind: 'external', inCycle: false, incomingCount: 0, outgoingCount: 0 });
      }
    } else if (kind === 'js-import' || kind === 'js-require' || kind === 'css-import') {
      const isRel = raw.startsWith('./') || raw.startsWith('../') || raw.startsWith('/');
      if (!isRel && (kind === 'js-import' || kind === 'js-require')) {
        to = `ext:${raw}`;
        status = 'external';
        if (!nodeMap.has(to)) {
          nodeMap.set(to, { id: to, label: raw, kind: 'external', inCycle: false, incomingCount: 0, outgoingCount: 0 });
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
            nodeMap.set(to, { id: to, label: `${resolved} (missing)`, kind: 'missing', inCycle: false, incomingCount: 0, outgoingCount: 0 });
          }
        }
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
          nodeMap.set(to, { id: to, label: `${resolved} (missing)`, kind: 'missing', inCycle: false, incomingCount: 0, outgoingCount: 0 });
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
    const from = norm(f.path);
    const ext = from.split('.').pop()?.toLowerCase() ?? '';

    if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'tsx', 'vue'].includes(ext)) {
      const importRe = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(content)) !== null) {
        addEdge(from, m[1], 'js-import', m.index, content);
      }
      const reqRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
      while ((m = reqRe.exec(content)) !== null) {
        addEdge(from, m[1], 'js-require', m.index, content);
      }
      const dynRe = /\bimport\s*\(([^)]+)\)/g;
      while ((m = dynRe.exec(content)) !== null) {
        const { line } = lineColAt(content, m.index);
        dynamicImports.push({ file: from, line, snippet: m[0].slice(0, 80) });
      }
    } else if (ext === 'css' || ext === 'scss') {
      const cssImportRe = /@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])/g;
      let m: RegExpExecArray | null;
      while ((m = cssImportRe.exec(content)) !== null) {
        addEdge(from, m[1] || m[2], 'css-import', m.index, content);
      }
      const urlRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;
      while ((m = urlRe.exec(content)) !== null) {
        addEdge(from, m[1], 'css-url', m.index, content);
      }
    } else if (ext === 'html' || ext === 'htm') {
      let m: RegExpExecArray | null;
      const scriptRe = /<script\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi;
      while ((m = scriptRe.exec(content)) !== null) {
        addEdge(from, m[1], 'html-script', m.index, content);
      }
      const linkRe = /<link\b[^>]*?\bhref=["']([^"']+)["'][^>]*>/gi;
      while ((m = linkRe.exec(content)) !== null) {
        addEdge(from, m[1], 'html-style', m.index, content);
      }
      const imgRe = /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi;
      while ((m = imgRe.exec(content)) !== null) {
        addEdge(from, m[1], 'html-asset', m.index, content);
      }
    }
  }

  // Adjacency for internal resolved edges + cycle detection
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const fn = nodeMap.get(e.from);
    const tn = nodeMap.get(e.to);
    if (fn) fn.outgoingCount++;
    if (tn) tn.incomingCount++;
    if (e.status === 'resolved') {
      const list = adj.get(e.from) ?? [];
      if (!list.includes(e.to)) list.push(e.to);
      adj.set(e.from, list);
    }
  }

  const cycles: string[][] = [];
  const state = new Map<string, number>(); // 0 unvisited, 1 visiting, 2 done
  const stack: string[] = [];

  const dfs = (u: string) => {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const sv = state.get(v) ?? 0;
      if (sv === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) {
          const cyc = [...stack.slice(idx), v];
          if (cycles.length < 50) cycles.push(cyc);
          for (const nId of cyc) {
            const nd = nodeMap.get(nId);
            if (nd) nd.inCycle = true;
          }
          for (const e of edges) {
            if (e.status === 'resolved' && cyc.includes(e.from) && cyc.includes(e.to)) {
              e.inCycle = true;
            }
          }
        }
      } else if (sv === 0) {
        dfs(v);
      }
    }
    stack.pop();
    state.set(u, 2);
  };

  for (const node of nodeMap.values()) {
    if (node.kind === 'file' && (state.get(node.id) ?? 0) === 0) {
      dfs(node.id);
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges,
    cycles,
    dynamicImports,
    truncated,
    summary: {
      fileCount: scoped.length,
      edgeCount: edges.length,
      missingCount: edges.filter((e) => e.status === 'missing').length,
      externalCount: edges.filter((e) => e.status === 'external').length,
      cycleCount: cycles.length,
      dynamicImportCount: dynamicImports.length,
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
  const visited = new Map<string, number>([[rootNodeId, 0]]);
  const queue: Array<{ id: string; d: number }> = [{ id: rootNodeId, d: 0 }];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.d >= depth) continue;
    for (const e of graph.edges) {
      if ((direction === 'out' || direction === 'both') && e.from === cur.id) {
        if (!visited.has(e.to)) {
          visited.set(e.to, cur.d + 1);
          queue.push({ id: e.to, d: cur.d + 1 });
        }
      }
      if ((direction === 'in' || direction === 'both') && e.to === cur.id) {
        if (!visited.has(e.from)) {
          visited.set(e.from, cur.d + 1);
          queue.push({ id: e.from, d: cur.d + 1 });
        }
      }
    }
  }

  const nodeIds = new Set(visited.keys());
  const filteredEdges = graph.edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));
  return { nodeIds, edges: filteredEdges };
}

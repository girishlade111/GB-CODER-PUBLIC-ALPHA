/**
 * Pure Schema-to-ER-Diagram Graph Builder (Phase 09 / Issue #160).
 *
 * Derives relationships STRICTLY from actual FOREIGN KEY constraint metadata
 * reported by the active database engine. Never invents relationships from
 * matching column names. Handles missing FKs, self-references, and cycles.
 */
import type { DatabaseColumnInfo, DatabaseSchemaInfo, DatabaseTableInfo } from './contracts';

export interface ErDiagramNode {
  id: string;
  schema: string;
  name: string;
  type: 'table' | 'view';
  rowCount?: number;
  columns: DatabaseColumnInfo[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ErDiagramEdge {
  id: string;
  constraintName: string;
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  selfReference: boolean;
  inferred: false;
}

export interface ErDiagramModel {
  nodes: ErDiagramNode[];
  edges: ErDiagramEdge[];
  fkMetadataAvailable: boolean;
  unavailableReason?: string;
  truncated: boolean;
  totalTables: number;
  hasCycles: boolean;
}

export const DEFAULT_MAX_ER_TABLES = 40;
const NODE_WIDTH = 220;
const HEADER_HEIGHT = 30;
const ROW_HEIGHT = 20;
const COL_GAP = 64;
const ROW_GAP = 48;

const FK_DETAIL_RE = /^"?([^"\s(]+)"?\s*->\s*(?:"?([^".\s(]+)"?\.)?"?([^"\s(]+)"?\s*\(\s*"?([^"\s)]+)"?\s*\)$/;

export function parseForeignKeyDetail(detail: string | undefined): {
  sourceColumn: string;
  targetSchema?: string;
  targetTable: string;
  targetColumn: string;
} | null {
  if (!detail) return null;
  const match = FK_DETAIL_RE.exec(detail.trim());
  if (!match) return null;
  return {
    sourceColumn: match[1],
    targetSchema: match[2] || undefined,
    targetTable: match[3],
    targetColumn: match[4],
  };
}

function detectCycles(nodeIds: string[], edges: ErDiagramEdge[]): boolean {
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) adj.set(id, []);
  for (const e of edges) {
    if (e.selfReference) return true;
    const list = adj.get(e.sourceTable);
    if (list) list.push(e.targetTable);
  }
  const color = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 visiting, 2 done
  const dfs = (u: string): boolean => {
    color.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) return true;
      if (c === 0 && dfs(v)) return true;
    }
    color.set(u, 2);
    return false;
  };
  for (const id of nodeIds) {
    if ((color.get(id) ?? 0) === 0 && dfs(id)) return true;
  }
  return false;
}

export function buildErDiagramModel(
  schema: DatabaseSchemaInfo | null | undefined,
  options?: { maxTables?: number },
): ErDiagramModel {
  if (!schema) {
    return {
      nodes: [],
      edges: [],
      fkMetadataAvailable: false,
      unavailableReason: 'Open a database to inspect its schema and relationships.',
      truncated: false,
      totalTables: 0,
      hasCycles: false,
    };
  }

  const maxTables = Math.max(1, options?.maxTables ?? DEFAULT_MAX_ER_TABLES);
  const allObjects: DatabaseTableInfo[] = [...schema.tables, ...schema.views];
  const totalTables = allObjects.length;
  const truncated = totalTables > maxTables;
  const objects = allObjects.slice(0, maxTables);

  const tableByName = new Map<string, DatabaseTableInfo>();
  for (const t of objects) {
    tableByName.set(t.name, t);
  }

  const edges: ErDiagramEdge[] = [];
  let sawUnparsedFk = false;
  for (const t of objects) {
    for (const c of t.constraints) {
      if (c.type !== 'FOREIGN KEY') continue;
      const parsed = parseForeignKeyDetail(c.detail);
      if (!parsed) {
        sawUnparsedFk = true;
        continue;
      }
      if (!tableByName.has(parsed.targetTable)) continue;
      edges.push({
        id: `${t.name}.${parsed.sourceColumn}->${parsed.targetTable}.${parsed.targetColumn}`,
        constraintName: c.name,
        sourceTable: t.name,
        sourceColumn: parsed.sourceColumn,
        targetTable: parsed.targetTable,
        targetColumn: parsed.targetColumn,
        selfReference: t.name === parsed.targetTable,
        inferred: false,
      });
    }
  }

  const hasCycles = detectCycles(
    objects.map((o) => o.name),
    edges,
  );

  // Deterministic grid layout sized cleanly for up to maxTables without infinite recursion.
  const colsPerRow = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(objects.length || 1))));
  const rowMaxHeight = new Map<number, number>();
  const heights = objects.map((t) => HEADER_HEIGHT + Math.max(1, t.columns.length) * ROW_HEIGHT + 12);
  objects.forEach((_, idx) => {
    const row = Math.floor(idx / colsPerRow);
    rowMaxHeight.set(row, Math.max(rowMaxHeight.get(row) ?? 0, heights[idx]));
  });

  const rowY = new Map<number, number>();
  let cursorY = 24;
  const totalRows = Math.ceil(objects.length / colsPerRow);
  for (let r = 0; r < totalRows; r += 1) {
    rowY.set(r, cursorY);
    cursorY += (rowMaxHeight.get(r) ?? 120) + ROW_GAP;
  }

  const nodes: ErDiagramNode[] = objects.map((t, idx) => {
    const row = Math.floor(idx / colsPerRow);
    const col = idx % colsPerRow;
    return {
      id: t.name,
      schema: t.schema,
      name: t.name,
      type: t.type,
      rowCount: t.rowCount,
      columns: t.columns,
      x: 24 + col * (NODE_WIDTH + COL_GAP),
      y: rowY.get(row) ?? 24,
      width: NODE_WIDTH,
      height: heights[idx],
    };
  });

  const fkMetadataAvailable = schema.engineId !== 'duckdb-wasm' || edges.length > 0;
  let unavailableReason: string | undefined;
  if (schema.engineId === 'duckdb-wasm' && edges.length === 0) {
    unavailableReason =
      'DuckDB-WASM schema inspection does not expose complete foreign key target metadata in all builds. No relationships are inferred.';
  } else if (sawUnparsedFk) {
    unavailableReason =
      'One or more foreign key constraints did not include target table/column metadata and were omitted instead of guessed.';
  }

  return {
    nodes,
    edges,
    fkMetadataAvailable,
    unavailableReason,
    truncated,
    totalTables,
    hasCycles,
  };
}

export function filterErDiagramNodes(model: ErDiagramModel, query: string): ErDiagramNode[] {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return model.nodes;
  return model.nodes.filter(
    (n) =>
      n.name.toLowerCase().includes(q) ||
      n.columns.some((c) => c.name.toLowerCase().includes(q)),
  );
}

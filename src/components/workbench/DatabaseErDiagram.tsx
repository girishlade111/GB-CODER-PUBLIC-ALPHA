/**
 * On-Demand Visual Entity Relationship Diagram Modal (Phase 09 / Issue #160).
 *
 * Uses strictly verified FOREIGN KEY metadata from `buildErDiagramModel`.
 * Includes zoom, pan, table/column search, inspection, table jump, and an
 * accessible non-diagram list view.
 */
import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Minus, Plus, RotateCcw, Search, X } from 'lucide-react';
import type { DatabaseSchemaInfo, DatabaseTableInfo } from '../../services/database/contracts';
import { buildErDiagramModel, filterErDiagramNodes } from '../../services/database/erDiagram';

export interface DatabaseErDiagramProps {
  isOpen: boolean;
  onClose: () => void;
  schema: DatabaseSchemaInfo | null;
  databaseName: string;
  onSelectTable: (table: DatabaseTableInfo) => void;
}

export const DatabaseErDiagram: React.FC<DatabaseErDiagramProps> = ({
  isOpen,
  onClose,
  schema,
  databaseName,
  onSelectTable,
}) => {
  const [search, setSearch] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selectedTableName, setSelectedTableName] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diagram' | 'list'>('diagram');
  const draggingRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const model = useMemo(() => buildErDiagramModel(schema), [schema]);
  const visibleNodes = useMemo(() => filterErDiagramNodes(model, search), [model, search]);
  const visibleSet = useMemo(() => new Set(visibleNodes.map((n) => n.name)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => model.edges.filter((e) => visibleSet.has(e.sourceTable) && visibleSet.has(e.targetTable)),
    [model.edges, visibleSet],
  );

  const nodeByName = useMemo(() => {
    const map = new Map<string, (typeof model.nodes)[number]>();
    for (const n of model.nodes) map.set(n.name, n);
    return map;
  }, [model.nodes]);

  const selectedTableInfo = useMemo(() => {
    if (!schema || !selectedTableName) return null;
    return [...schema.tables, ...schema.views].find((t) => t.name === selectedTableName) ?? null;
  }, [schema, selectedTableName]);

  if (!isOpen) return null;

  const canvasWidth = Math.max(
    720,
    ...visibleNodes.map((n) => n.x + n.width + 60),
  );
  const canvasHeight = Math.max(
    420,
    ...visibleNodes.map((n) => n.y + n.height + 60),
  );

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="db-er-title"
      data-testid="db-er-diagram-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[84vh] w-full max-w-5xl flex-col overflow-hidden rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <h2 id="db-er-title" className="text-xs font-semibold truncate">
            Schema & ER Diagram: {databaseName}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ER Diagram"
            data-testid="db-er-close-btn"
            className="rounded-[2px] p-1 hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-2">
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 opacity-60" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search tables or columns..."
                data-testid="db-er-search-input"
                className="w-56 rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] py-1 pl-7 pr-2 text-[11px]"
              />
            </div>
            <button
              type="button"
              onClick={() => setViewMode('diagram')}
              className={`rounded-[2px] border px-2 py-1 text-[11px] ${
                viewMode === 'diagram'
                  ? 'border-[#0078d4] bg-[#0078d4]/20 font-medium'
                  : 'border-[var(--vscode-panel-border,#3c3c3c)]'
              }`}
            >
              Diagram
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              data-testid="db-er-list-tab"
              className={`rounded-[2px] border px-2 py-1 text-[11px] ${
                viewMode === 'list'
                  ? 'border-[#0078d4] bg-[#0078d4]/20 font-medium'
                  : 'border-[var(--vscode-panel-border,#3c3c3c)]'
              }`}
            >
              Accessible List
            </button>
          </div>
          {viewMode === 'diagram' && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.15) * 100) / 100))}
                className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] p-1 hover:bg-white/10"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="w-12 text-center font-mono text-[10px]">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}
                className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] p-1 hover:bg-white/10"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Reset view"
                onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
                className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] p-1 hover:bg-white/10"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Notices */}
        {(model.unavailableReason || model.truncated || model.hasCycles) && (
          <div className="space-y-1 border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-amber-950/35 px-4 py-2 text-[11px] text-amber-200">
            {model.unavailableReason && <div>{model.unavailableReason}</div>}
            {model.truncated && (
              <div>Showing first {model.nodes.length} of {model.totalTables} schema objects to keep rendering responsive.</div>
            )}
            {model.hasCycles && (
              <div>Cyclic or self-referencing foreign key relationships detected.</div>
            )}
          </div>
        )}

        {/* Main Content */}
        <div className="flex flex-1 min-h-0">
          {viewMode === 'diagram' ? (
            <div
              className="flex-1 overflow-auto bg-[#161616] cursor-grab active:cursor-grabbing"
              onMouseDown={(e) => {
                if ((e.target as HTMLElement).closest('g[data-er-node]')) return;
                draggingRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pan.x,
                  origY: pan.y,
                };
              }}
              onMouseMove={(e) => {
                if (!draggingRef.current) return;
                setPan({
                  x: draggingRef.current.origX + (e.clientX - draggingRef.current.startX),
                  y: draggingRef.current.origY + (e.clientY - draggingRef.current.startY),
                });
              }}
              onMouseUp={() => { draggingRef.current = null; }}
              onMouseLeave={() => { draggingRef.current = null; }}
            >
              {visibleNodes.length === 0 ? (
                <div className="flex h-full items-center justify-center p-6 text-[11px] opacity-75">
                  No tables or views match the current filter.
                </div>
              ) : (
                <svg
                  width={canvasWidth * zoom}
                  height={canvasHeight * zoom}
                  viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
                  role="img"
                  aria-label={`Entity relationship diagram with ${visibleNodes.length} tables and ${visibleEdges.length} foreign key links`}
                >
                  <defs>
                    <marker id="er-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="#4fc1ff" />
                    </marker>
                  </defs>
                  <g transform={`translate(${pan.x}, ${pan.y})`}>
                    {visibleEdges.map((edge) => {
                      const src = nodeByName.get(edge.sourceTable);
                      const dst = nodeByName.get(edge.targetTable);
                      if (!src || !dst) return null;
                      if (edge.selfReference) {
                        const x = src.x + src.width;
                        const y = src.y + 24;
                        return (
                          <path
                            key={edge.id}
                            d={`M ${x} ${y} C ${x + 48} ${y - 24}, ${x + 48} ${y + 44}, ${x} ${y + 20}`}
                            fill="none"
                            stroke="#4fc1ff"
                            strokeWidth="1.5"
                            markerEnd="url(#er-arrow)"
                          >
                            <title>{`${edge.sourceTable}.${edge.sourceColumn} -> ${edge.targetTable}.${edge.targetColumn}`}</title>
                          </path>
                        );
                      }
                      const x1 = src.x + src.width / 2;
                      const y1 = src.y + src.height / 2;
                      const x2 = dst.x + dst.width / 2;
                      const y2 = dst.y + dst.height / 2;
                      return (
                        <line
                          key={edge.id}
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          stroke="#4fc1ff"
                          strokeWidth="1.5"
                          markerEnd="url(#er-arrow)"
                        >
                          <title>{`${edge.sourceTable}.${edge.sourceColumn} -> ${edge.targetTable}.${edge.targetColumn}`}</title>
                        </line>
                      );
                    })}
                    {visibleNodes.map((node) => {
                      const isSelected = node.name === selectedTableName;
                      return (
                        <g
                          key={node.id}
                          data-er-node={node.name}
                          transform={`translate(${node.x}, ${node.y})`}
                          className="cursor-pointer"
                          onClick={() => setSelectedTableName(node.name)}
                        >
                          <rect
                            width={node.width}
                            height={node.height}
                            rx={4}
                            fill="#252526"
                            stroke={isSelected ? '#0078d4' : '#3c3c3c'}
                            strokeWidth={isSelected ? 2 : 1}
                          />
                          <rect width={node.width} height={30} rx={4} fill="#1f1f1f" />
                          <text x={10} y={19} fill="#ffffff" fontSize={12} fontWeight={600} fontFamily="monospace">
                            {node.name}
                          </text>
                          {node.columns.map((col, idx) => (
                            <g key={col.name} transform={`translate(10, ${48 + idx * 20})`}>
                              <text fill={col.primaryKey ? '#dcdcaa' : '#d4d4d4'} fontSize={11} fontFamily="monospace">
                                {col.primaryKey ? 'PK ' : ''}{col.name}
                              </text>
                              <text x={node.width - 20} textAnchor="end" fill="#8e8e8e" fontSize={10} fontFamily="monospace">
                                {col.type}
                              </text>
                            </g>
                          ))}
                        </g>
                      );
                    })}
                  </g>
                </svg>
              )}
            </div>
          ) : (
            <div className="flex-1 overflow-auto p-4 space-y-3" data-testid="db-er-accessible-list">
              <div className="text-[11px] opacity-80">
                Tables: {visibleNodes.length} | Verified foreign keys: {visibleEdges.length}
              </div>
              {visibleNodes.map((n) => (
                <div key={n.id} className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold">{n.name} ({n.type})</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTableName(n.name)}
                      className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10"
                    >
                      Inspect
                    </button>
                  </div>
                  <ul className="space-y-0.5 font-mono text-[10px] opacity-85">
                    {n.columns.map((c) => (
                      <li key={c.name}>
                        {c.primaryKey ? '[PK] ' : ''}{c.name}: {c.type}{c.nullable ? ' NULL' : ' NOT NULL'}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {visibleEdges.length > 0 && (
                <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 space-y-1">
                  <div className="font-semibold text-[11px]">Verified Foreign Keys</div>
                  <ul className="space-y-0.5 font-mono text-[10px] opacity-90">
                    {visibleEdges.map((e) => (
                      <li key={e.id}>
                        {e.sourceTable}.{e.sourceColumn} -&gt; {e.targetTable}.{e.targetColumn}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Inspector */}
          {selectedTableInfo && (
            <div className="w-64 shrink-0 overflow-y-auto border-l border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 space-y-2">
              <div className="font-mono font-semibold">{selectedTableInfo.name}</div>
              <div className="text-[10px] opacity-70">
                {selectedTableInfo.type} | {selectedTableInfo.rowCount ?? 'unknown'} rows
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectTable(selectedTableInfo);
                  onClose();
                }}
                className="w-full rounded-[3px] bg-[#0078d4] px-2 py-1.5 text-[11px] font-medium text-white hover:bg-[#1a88e0]"
              >
                Browse Table Data
              </button>
              <div className="pt-1 space-y-1 font-mono text-[10px]">
                <div className="font-sans font-semibold text-[11px]">Columns</div>
                {selectedTableInfo.columns.map((c) => (
                  <div key={c.name} className="flex justify-between gap-2">
                    <span className="truncate">{c.primaryKey ? '[PK] ' : ''}{c.name}</span>
                    <span className="opacity-65 shrink-0">{c.type}</span>
                  </div>
                ))}
              </div>
              <div className="pt-1 space-y-1 font-mono text-[10px]">
                <div className="font-sans font-semibold text-[11px]">Constraints</div>
                {selectedTableInfo.constraints.length === 0 ? (
                  <div className="opacity-65 font-sans">No constraints reported.</div>
                ) : (
                  selectedTableInfo.constraints.map((con, idx) => (
                    <div key={`${con.name}-${idx}`} className="opacity-85">
                      {con.type}: {con.detail ?? con.name}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default DatabaseErDiagram;

/**
 * Form-Based Table Builder Modal (Phase 09 / Issue #160).
 *
 * Previews generated dialect-appropriate SQL before execution, explains
 * unsupported ALTER TABLE changes instead of dropping/recreating tables, and
 * creates a recovery snapshot before approved ALTER operations.
 */
import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Trash2, X } from 'lucide-react';
import type { DatabaseSchemaInfo, SqlDialect } from '../../services/database/contracts';
import {
  DIALECT_COLUMN_TYPES,
  explainUnsupportedAlterOperation,
  generateAddColumnSql,
  generateCreateTableSql,
  generateRenameColumnSql,
  type TableColumnDraft,
  type TableForeignKeyDraft,
} from '../../services/database/tableBuilder';
import { VscSelect } from '../ui/vscPrimitives';

export interface DatabaseTableBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  dialect: SqlDialect;
  schema: DatabaseSchemaInfo | null;
  onExecuteSql: (sql: string, options: { isAlter: boolean }) => Promise<{ ok: boolean; error?: string }>;
}

type BuilderMode = 'create' | 'add-column' | 'rename-column';

function makeDraftCol(index: number, dialect: SqlDialect): TableColumnDraft {
  return {
    id: `col-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    name: index === 0 ? 'id' : `col_${index + 1}`,
    type: index === 0 ? 'INTEGER' : dialect === 'duckdb' ? 'VARCHAR' : 'TEXT',
    nullable: index !== 0,
    primaryKey: index === 0,
    defaultValue: '',
  };
}

export const DatabaseTableBuilderModal: React.FC<DatabaseTableBuilderModalProps> = ({
  isOpen,
  onClose,
  dialect,
  schema,
  onExecuteSql,
}) => {
  const tables = useMemo(() => schema?.tables ?? [], [schema?.tables]);
  const typeOptions = DIALECT_COLUMN_TYPES[dialect];

  const [mode, setMode] = useState<BuilderMode>('create');
  const [tableName, setTableName] = useState('items');
  const [columns, setColumns] = useState<TableColumnDraft[]>(() => [
    makeDraftCol(0, dialect),
    {
      id: 'col-init-name',
      name: 'name',
      type: dialect === 'duckdb' ? 'VARCHAR' : 'TEXT',
      nullable: false,
      primaryKey: false,
      defaultValue: '',
    },
  ]);
  const [foreignKeys, setForeignKeys] = useState<TableForeignKeyDraft[]>([]);

  const [targetTable, setTargetTable] = useState<string>(tables[0]?.name ?? '');
  const [addCol, setAddCol] = useState<TableColumnDraft>(() => ({
    id: 'add-col',
    name: 'notes',
    type: dialect === 'duckdb' ? 'VARCHAR' : 'TEXT',
    nullable: true,
    primaryKey: false,
    defaultValue: '',
  }));
  const [oldColName, setOldColName] = useState('');
  const [newColName, setNewColName] = useState('');
  const [approved, setApproved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);

  const effectiveTargetTable = targetTable || tables[0]?.name || '';
  const targetTableCols = useMemo(
    () => tables.find((t) => t.name === effectiveTargetTable)?.columns ?? [],
    [tables, effectiveTargetTable],
  );
  const effectiveOldCol = oldColName || targetTableCols[0]?.name || '';

  const buildResult = useMemo(() => {
    if (mode === 'create') {
      return generateCreateTableSql(
        { tableName, columns, foreignKeys, ifNotExists: true },
        dialect,
      );
    }
    if (mode === 'add-column') {
      return generateAddColumnSql(effectiveTargetTable, addCol, dialect);
    }
    return generateRenameColumnSql(effectiveTargetTable, effectiveOldCol, newColName, dialect);
  }, [mode, tableName, columns, foreignKeys, effectiveTargetTable, addCol, effectiveOldCol, newColName, dialect]);

  if (!isOpen) return null;

  const handleApply = async () => {
    if (!buildResult.ok || !approved) return;
    setSubmitting(true);
    setExecError(null);
    const res = await onExecuteSql(buildResult.sql, { isAlter: mode !== 'create' });
    setSubmitting(false);
    if (!res.ok) {
      setExecError(res.error || 'Failed to execute schema change.');
      return;
    }
    setApproved(false);
    onClose();
  };

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="db-builder-title"
      data-testid="db-table-builder-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <h2 id="db-builder-title" className="text-xs font-semibold">
            Table Builder ({dialect})
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Table Builder"
            data-testid="db-builder-close-btn"
            className="rounded-[2px] p-1 hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Mode tabs */}
        <div className="flex gap-1 border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-2">
          {([
            ['create', 'Create Table'],
            ['add-column', 'Add Column'],
            ['rename-column', 'Rename Column'],
          ] as Array<[BuilderMode, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => { setMode(id); setApproved(false); setExecError(null); }}
              data-testid={`db-builder-mode-${id}`}
              className={`rounded-[3px] border px-2.5 py-1 text-[11px] ${
                mode === id
                  ? 'border-[#0078d4] bg-[#0078d4]/20 font-medium text-white'
                  : 'border-[var(--vscode-panel-border,#3c3c3c)] opacity-80 hover:opacity-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {mode === 'create' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium">Table Name</label>
                <input
                  type="text"
                  value={tableName}
                  onChange={(e) => { setTableName(e.target.value); setApproved(false); }}
                  data-testid="db-builder-table-name"
                  className="w-full rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1.5 font-mono text-[11px]"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium">Columns</span>
                  <button
                    type="button"
                    onClick={() => setColumns((prev) => [...prev, makeDraftCol(prev.length, dialect)])}
                    className="flex items-center gap-1 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10"
                  >
                    <Plus className="h-3 w-3" /> Add Column
                  </button>
                </div>
                {columns.map((col, idx) => (
                  <div key={col.id} className="grid grid-cols-12 items-center gap-1.5">
                    <input
                      type="text"
                      value={col.name}
                      onChange={(e) => {
                        const v = e.target.value;
                        setColumns((prev) => prev.map((c) => (c.id === col.id ? { ...c, name: v } : c)));
                        setApproved(false);
                      }}
                      placeholder="column"
                      aria-label={`Column ${idx + 1} name`}
                      className="col-span-3 rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1 font-mono text-[11px]"
                    />
                    <div className="col-span-3">
                      <VscSelect
                        ariaLabel={`Column ${idx + 1} type`}
                        value={col.type}
                        onChange={(v) => {
                          setColumns((prev) => prev.map((c) => (c.id === col.id ? { ...c, type: v } : c)));
                          setApproved(false);
                        }}
                        options={typeOptions.map((t) => ({ value: t, label: t }))}
                      />
                    </div>
                    <input
                      type="text"
                      value={col.defaultValue ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        setColumns((prev) => prev.map((c) => (c.id === col.id ? { ...c, defaultValue: v } : c)));
                        setApproved(false);
                      }}
                      placeholder="Default"
                      aria-label={`Column ${idx + 1} default`}
                      className="col-span-2 rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1 font-mono text-[11px]"
                    />
                    <label className="col-span-1 flex items-center gap-1 text-[10px]">
                      <input
                        type="checkbox"
                        checked={col.primaryKey}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setColumns((prev) => prev.map((c) => (c.id === col.id ? { ...c, primaryKey: checked } : c)));
                          setApproved(false);
                        }}
                      />
                      PK
                    </label>
                    <label className="col-span-2 flex items-center gap-1 text-[10px]">
                      <input
                        type="checkbox"
                        checked={!col.nullable}
                        onChange={(e) => {
                          const notNull = e.target.checked;
                          setColumns((prev) => prev.map((c) => (c.id === col.id ? { ...c, nullable: !notNull } : c)));
                          setApproved(false);
                        }}
                      />
                      NOT NULL
                    </label>
                    <button
                      type="button"
                      disabled={columns.length <= 1}
                      onClick={() => setColumns((prev) => prev.filter((c) => c.id !== col.id))}
                      aria-label={`Remove column ${col.name}`}
                      className="col-span-1 flex justify-end p-1 text-red-300 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {tables.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium">Foreign Keys</span>
                    <button
                      type="button"
                      onClick={() =>
                        setForeignKeys((prev) => [
                          ...prev,
                          {
                            id: `fk-${Date.now()}-${prev.length}`,
                            column: columns[0]?.name ?? '',
                            refTable: tables[0]?.name ?? '',
                            refColumn: tables[0]?.columns[0]?.name ?? 'id',
                          },
                        ])
                      }
                      className="flex items-center gap-1 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-0.5 text-[10px] hover:bg-white/10"
                    >
                      <Plus className="h-3 w-3" /> Add FK
                    </button>
                  </div>
                  {foreignKeys.map((fk) => (
                    <div key={fk.id} className="grid grid-cols-12 items-center gap-1.5">
                      <input
                        type="text"
                        value={fk.column}
                        onChange={(e) => setForeignKeys((prev) => prev.map((x) => (x.id === fk.id ? { ...x, column: e.target.value } : x)))}
                        placeholder="source col"
                        className="col-span-3 rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1 font-mono text-[11px]"
                      />
                      <div className="col-span-4">
                        <VscSelect
                          ariaLabel="Referenced table"
                          value={fk.refTable}
                          onChange={(v) => {
                            const refT = tables.find((t) => t.name === v);
                            setForeignKeys((prev) =>
                              prev.map((x) =>
                                x.id === fk.id
                                  ? { ...x, refTable: v, refColumn: refT?.columns[0]?.name ?? 'id' }
                                  : x,
                              ),
                            );
                          }}
                          options={tables.map((t) => ({ value: t.name, label: t.name }))}
                        />
                      </div>
                      <input
                        type="text"
                        value={fk.refColumn}
                        onChange={(e) => setForeignKeys((prev) => prev.map((x) => (x.id === fk.id ? { ...x, refColumn: e.target.value } : x)))}
                        placeholder="ref col"
                        className="col-span-4 rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1 font-mono text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={() => setForeignKeys((prev) => prev.filter((x) => x.id !== fk.id))}
                        aria-label="Remove foreign key"
                        className="col-span-1 flex justify-end p-1 text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {mode === 'add-column' && (
            <div className="space-y-3">
              {tables.length === 0 ? (
                <div className="text-[11px] opacity-75">Create a table first before adding columns.</div>
              ) : (
                <>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium">Target Table</label>
                    <VscSelect
                      ariaLabel="Target table"
                      value={effectiveTargetTable}
                      onChange={(v) => { setTargetTable(v); setApproved(false); }}
                      options={tables.map((t) => ({ value: t.name, label: t.name }))}
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input
                      type="text"
                      value={addCol.name}
                      onChange={(e) => { setAddCol((p) => ({ ...p, name: e.target.value })); setApproved(false); }}
                      placeholder="New column name"
                      className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1.5 font-mono text-[11px]"
                    />
                    <VscSelect
                      ariaLabel="New column type"
                      value={addCol.type}
                      onChange={(v) => { setAddCol((p) => ({ ...p, type: v })); setApproved(false); }}
                      options={typeOptions.map((t) => ({ value: t, label: t }))}
                    />
                    <input
                      type="text"
                      value={addCol.defaultValue ?? ''}
                      onChange={(e) => { setAddCol((p) => ({ ...p, defaultValue: e.target.value })); setApproved(false); }}
                      placeholder="Default (optional)"
                      className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-[11px]">
                    <input
                      type="checkbox"
                      checked={!addCol.nullable}
                      onChange={(e) => { setAddCol((p) => ({ ...p, nullable: !e.target.checked })); setApproved(false); }}
                    />
                    NOT NULL (requires a default value on existing tables)
                  </label>
                  <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2 text-[10px] opacity-80">
                    {explainUnsupportedAlterOperation('alter-column-type', dialect)}
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'rename-column' && (
            <div className="space-y-3">
              {tables.length === 0 ? (
                <div className="text-[11px] opacity-75">Create a table first before renaming columns.</div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <VscSelect
                    ariaLabel="Target table"
                    value={effectiveTargetTable}
                    onChange={(v) => { setTargetTable(v); setOldColName(''); setApproved(false); }}
                    options={tables.map((t) => ({ value: t.name, label: t.name }))}
                  />
                  <VscSelect
                    ariaLabel="Current column"
                    value={effectiveOldCol}
                    onChange={(v) => { setOldColName(v); setApproved(false); }}
                    options={targetTableCols.map((c) => ({ value: c.name, label: c.name }))}
                  />
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => { setNewColName(e.target.value); setApproved(false); }}
                    placeholder="New column name"
                    className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1.5 font-mono text-[11px]"
                  />
                </div>
              )}
            </div>
          )}

          {/* SQL Preview */}
          <div className="space-y-1">
            <div className="text-[11px] font-medium">Generated SQL Preview</div>
            {buildResult.ok ? (
              <pre
                data-testid="db-builder-sql-preview"
                className="max-h-40 overflow-auto rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[#141414] p-2.5 font-mono text-[11px] text-sky-200"
              >
                {buildResult.sql}
              </pre>
            ) : (
              <div className="rounded-[3px] border border-red-500/50 bg-red-950/40 px-2.5 py-2 text-[11px] text-red-200">
                {buildResult.error}
              </div>
            )}
            {buildResult.ok && buildResult.warnings.map((w, i) => (
              <div key={i} className="rounded-[3px] border border-amber-500/40 bg-amber-950/35 px-2.5 py-1.5 text-[10px] text-amber-200">
                {w}
              </div>
            ))}
          </div>

          {execError && (
            <div className="rounded-[3px] border border-red-500/50 bg-red-950/40 px-2.5 py-2 text-[11px] text-red-200">
              {execError}
            </div>
          )}

          <label className="flex items-center gap-2 text-[11px] cursor-pointer">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => setApproved(e.target.checked)}
              data-testid="db-builder-approve-checkbox"
            />
            I reviewed the generated SQL above{mode !== 'create' ? ' (a recovery snapshot will be created before ALTER TABLE)' : ''}.
          </label>
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-3 py-1.5 text-[11px] hover:bg-white/10"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!buildResult.ok || !approved || submitting}
            onClick={() => void handleApply()}
            data-testid="db-builder-apply-btn"
            className="rounded-[3px] bg-[#0078d4] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-40"
          >
            {submitting ? 'Executing...' : 'Execute SQL'}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default DatabaseTableBuilderModal;

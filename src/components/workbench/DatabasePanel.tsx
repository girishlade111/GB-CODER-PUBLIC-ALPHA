import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Codicon from '../ui/Codicon';
import { VscSelect } from '../ui/vscPrimitives';
import {
  checkEngineOfflineReadiness,
  defaultDatabaseManager,
  decryptDatabaseExport,
  DUCKDB_VERSION,
  encryptDatabaseExport,
  formatSql,
  getSqlAutocompleteSuggestions,
  isDestructiveSql,
  isEncryptedDatabaseExportText,
  parseCsvText,
  PGLITE_VERSION,
  prepareEngineForOffline,
  quoteSqlIdentifier,
  serializeRowsToCsv,
  SQLITE_WASM_VERSION,
  type DatabaseEngineId,
  type DatabaseManagerState,
  type DatabaseTableInfo,
  type EngineOfflineReadiness,
} from '../../services/database';
import { extractSqlErrorLine } from '../../services/database/sqlEditorUtils';
import { isGuestProjectId } from '../../services/guest/guestIdentity';

const LazyDatabaseSqlEditor = React.lazy(() => import('./DatabaseSqlEditor'));
const LazyDatabaseErDiagram = React.lazy(() => import('./DatabaseErDiagram'));
const LazyDatabaseTableBuilderModal = React.lazy(() => import('./DatabaseTableBuilderModal'));

function formatCellValue(raw: unknown): { text: string; kind: 'null' | 'empty' | 'bool' | 'binary' | 'bigint' | 'normal' } {
  if (raw === null || raw === undefined) return { text: 'NULL', kind: 'null' };
  if (raw === '') return { text: '"" (empty)', kind: 'empty' };
  if (typeof raw === 'boolean') return { text: raw ? 'true' : 'false', kind: 'bool' };
  if (typeof raw === 'bigint') return { text: raw.toString(), kind: 'bigint' };
  if (raw instanceof Uint8Array) return { text: `[BLOB ${raw.byteLength} B]`, kind: 'binary' };
  if (typeof ArrayBuffer !== 'undefined' && raw instanceof ArrayBuffer) {
    return { text: `[BLOB ${raw.byteLength} B]`, kind: 'binary' };
  }
  if (typeof raw === 'object') return { text: JSON.stringify(raw), kind: 'normal' };
  return { text: String(raw), kind: 'normal' };
}

interface SavedQueryItem {
  id: string;
  name: string;
  sql: string;
  createdAt: number;
}

function getSavedQueriesKey(projectId: string): string {
  return `gb-coder-db-saved-queries:${projectId}`;
}

function loadSavedQueries(projectId: string): SavedQueryItem[] {
  if (!projectId || isGuestProjectId(projectId)) return [];
  try {
    const raw = localStorage.getItem(getSavedQueriesKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.name === 'string' && typeof x.sql === 'string') : [];
  } catch {
    return [];
  }
}

function persistSavedQueries(projectId: string, items: SavedQueryItem[]): void {
  if (!projectId || isGuestProjectId(projectId)) return;
  try {
    localStorage.setItem(getSavedQueriesKey(projectId), JSON.stringify(items));
  } catch {
    // Ignore storage quota errors for optional saved snippets
  }
}

interface DatabasePanelProps {
  projectId: string;
}

type PanelTab = 'query' | 'schema' | 'history' | 'snapshots';

const ENGINE_OPTIONS: Array<{ id: DatabaseEngineId; label: string; version: string; note: string }> = [
  { id: 'sqlite-wasm', label: 'SQLite WASM', version: SQLITE_WASM_VERSION, note: 'Embedded relational' },
  { id: 'pglite', label: 'PGlite', version: PGLITE_VERSION, note: 'PostgreSQL local' },
  { id: 'duckdb-wasm', label: 'DuckDB-WASM', version: DUCKDB_VERSION, note: 'Analytical / Parquet' },
];

const PAGE_SIZE = 25;

export const DatabasePanel: React.FC<DatabasePanelProps> = ({ projectId }) => {
  const [dbState, setDbState] = useState<DatabaseManagerState>(() => defaultDatabaseManager.getState());
  const [activeTab, setActiveTab] = useState<PanelTab>('query');
  const [newDbName, setNewDbName] = useState('app_db');
  const [newDbEngine, setNewDbEngine] = useState<DatabaseEngineId>('sqlite-wasm');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);

  const [sqlText, setSqlText] = useState('SELECT 1 AS ok;');
  const [pendingDestructiveSql, setPendingDestructiveSql] = useState<string | null>(null);
  const [pendingDeleteDbId, setPendingDeleteDbId] = useState<string | null>(null);
  const [pendingRenameDbId, setPendingRenameDbId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [pendingRestoreSnapId, setPendingRestoreSnapId] = useState<string | null>(null);
  const [pendingDeleteSnapId, setPendingDeleteSnapId] = useState<string | null>(null);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [filterText, setFilterText] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; col: string; value: string } | null>(null);

  const [useMonacoEditor, setUseMonacoEditor] = useState(true);
  const [showErDiagram, setShowErDiagram] = useState(false);
  const [showTableBuilder, setShowTableBuilder] = useState(false);
  const [showEncryptExport, setShowEncryptExport] = useState(false);
  const [encryptPassphrase, setEncryptPassphrase] = useState('');
  const [encryptFormat, setEncryptFormat] = useState<'sql-dump' | 'sqlite-binary'>('sql-dump');
  const [pendingEncryptedImportText, setPendingEncryptedImportText] = useState<string | null>(null);
  const [decryptPassphrase, setDecryptPassphrase] = useState('');
  const [offlineReadiness, setOfflineReadiness] = useState<EngineOfflineReadiness | null>(null);
  const [prepBusy, setPrepBusy] = useState(false);
  const prepAbortRef = useRef<AbortController | null>(null);

  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const [csvFormulaSafe, setCsvFormulaSafe] = useState(false);
  const [schemaSearch, setSchemaSearch] = useState('');
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [historySearch, setHistorySearch] = useState('');
  const [savedQueries, setSavedQueries] = useState<SavedQueryItem[]>(() => loadSavedQueries(projectId));
  const [saveQueryName, setSaveQueryName] = useState('');
  const [expandedCell, setExpandedCell] = useState<{ col: string; text: string } | null>(null);
  const [appliedMigrationsCount, setAppliedMigrationsCount] = useState<number>(0);
  const [pendingCsvImport, setPendingCsvImport] = useState<{
    filename: string;
    text: string;
    tableName: string;
    delimiter: ',' | ';' | '\t';
    hasHeader: boolean;
    replace: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const plainEditorRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setSavedQueries(loadSavedQueries(projectId));
  }, [projectId]);

  useEffect(() => {
    if (!dbState.activeDatabaseId) {
      setAppliedMigrationsCount(0);
      return;
    }
    let active = true;
    void defaultDatabaseManager.listAppliedMigrations(dbState.activeDatabaseId)
      .then((list) => { if (active) setAppliedMigrationsCount(list.length); })
      .catch(() => { if (active) setAppliedMigrationsCount(0); });
    return () => { active = false; };
  }, [dbState.activeDatabaseId, dbState.schema]);

  useEffect(() => {
    let active = true;
    const targetEngine = dbState.activeEngineId ?? newDbEngine;
    void checkEngineOfflineReadiness(targetEngine).then((r) => {
      if (active) setOfflineReadiness(r);
    });
    return () => {
      active = false;
    };
  }, [dbState.activeEngineId, newDbEngine]);

  useEffect(() => {
    return () => {
      prepAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const unsub = defaultDatabaseManager.subscribe(() => {
      setDbState(defaultDatabaseManager.getState());
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (projectId) {
      void defaultDatabaseManager.attachProject(projectId).catch(() => {});
    }
  }, [projectId]);

  const activeDb = useMemo(
    () => dbState.databases.find((d) => d.id === dbState.activeDatabaseId) ?? null,
    [dbState.databases, dbState.activeDatabaseId],
  );

  const suggestions = useMemo(() => {
    const lastToken = sqlText.split(/[\s,;()]+/).pop() ?? '';
    if (!lastToken || lastToken.length < 2) return [];
    return getSqlAutocompleteSuggestions(
      lastToken,
      activeDb?.dialect ?? 'sqlite',
      dbState.schema?.tables ?? [],
    ).slice(0, 6);
  }, [sqlText, activeDb?.dialect, dbState.schema?.tables]);

  const filteredAndSortedRows = useMemo(() => {
    const rows = dbState.lastResult?.rows ?? [];
    const q = filterText.trim().toLowerCase();
    const list = q
      ? rows.filter((r) => Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(q)))
      : [...rows];
    if (sortCol) {
      list.sort((a, b) => {
        const av = a[sortCol];
        const bv = b[sortCol];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        if (typeof av === 'number' && typeof bv === 'number') {
          return sortAsc ? av - bv : bv - av;
        }
        return sortAsc
          ? String(av).localeCompare(String(bv))
          : String(bv).localeCompare(String(av));
      });
    }
    return list;
  }, [dbState.lastResult?.rows, filterText, sortCol, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSortedRows.length / pageSize));
  const pagedRows = filteredAndSortedRows.slice(page * pageSize, (page + 1) * pageSize);
  const activeCaps = defaultDatabaseManager.getActiveAdapter()?.capabilities ?? null;
  const canInlineEdit =
    Boolean(selectedTable) &&
    (activeCaps
      ? activeCaps.supportsInlineRecordEdit
      : dbState.activeEngineId === 'sqlite-wasm' || dbState.activeEngineId === 'pglite');
  const canBinaryExport = Boolean(activeCaps?.supportsBinaryImportExport);
  const canParquet = Boolean(activeCaps?.supportsParquet);

  const handleCreateDb = async () => {
    const name = newDbName.trim();
    if (!name) return;
    setStatusNote(null);
    try {
      await defaultDatabaseManager.createDatabase({
        projectId,
        name,
        engineId: newDbEngine,
        openAfterCreate: true,
      });
      setShowCreateForm(false);
      setStatusNote(`Created and opened ${name}`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunSql = async (overrideSql?: string, allowDestructive = false) => {
    const q = (overrideSql ?? sqlText).trim();
    if (!q) return;
    if (!allowDestructive && !readOnlyMode && isDestructiveSql(q)) {
      setPendingDestructiveSql(q);
      return;
    }
    setPendingDestructiveSql(null);
    setPage(0);
    setEditingCell(null);
    await defaultDatabaseManager.execute(q, { allowDestructive, readOnly: readOnlyMode });
  };

  const handleRunSelectedSql = () => {
    const el = plainEditorRef.current;
    if (el && el.selectionStart !== el.selectionEnd) {
      const sel = el.value.slice(el.selectionStart, el.selectionEnd).trim();
      if (sel) {
        void handleRunSql(sel, false);
        return;
      }
    }
    void handleRunSql(undefined, false);
  };

  const handleSaveQuerySnippet = () => {
    const name = saveQueryName.trim();
    const sql = sqlText.trim();
    if (!name || !sql) return;
    const next: SavedQueryItem[] = [
      { id: `sq-${Date.now().toString(36)}`, name, sql, createdAt: Date.now() },
      ...savedQueries.filter((x) => x.name !== name),
    ].slice(0, 50);
    setSavedQueries(next);
    persistSavedQueries(projectId, next);
    setSaveQueryName('');
    setStatusNote(`Saved query "${name}"`);
  };

  const handleDeleteSavedQuery = (id: string) => {
    const next = savedQueries.filter((x) => x.id !== id);
    setSavedQueries(next);
    persistSavedQueries(projectId, next);
  };

  const csvPreview = useMemo(() => {
    if (!pendingCsvImport) return null;
    return parseCsvText(pendingCsvImport.text, {
      delimiter: pendingCsvImport.delimiter,
      hasHeader: pendingCsvImport.hasHeader,
    });
  }, [pendingCsvImport]);

  const handleConfirmCsvImport = async () => {
    if (!pendingCsvImport || !csvPreview) return;
    const cleanTable = pendingCsvImport.tableName.trim() || 'imported_csv';
    try {
      const normalizedCsv = serializeRowsToCsv(csvPreview.columns, csvPreview.rows, { formulaSafe: false });
      const res = await defaultDatabaseManager.importFileData({
        kind: 'csv',
        text: normalizedCsv,
        tableName: cleanTable,
        filename: pendingCsvImport.filename,
        replace: pendingCsvImport.replace,
      });
      if (!res.ok) {
        setStatusNote(res.error || `Failed to import ${pendingCsvImport.filename}`);
      } else {
        setStatusNote(`Imported ${csvPreview.rows.length} row(s) into "${cleanTable}"${csvPreview.rejectedRows > 0 ? ` (${csvPreview.rejectedRows} warning/malformed)` : ''}.`);
        setPendingCsvImport(null);
      }
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  };

  const filteredSchemaItems = useMemo(() => {
    const all = [...(dbState.schema?.tables ?? []), ...(dbState.schema?.views ?? [])];
    const q = schemaSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q) || c.type.toLowerCase().includes(q)),
    );
  }, [dbState.schema, schemaSearch]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return dbState.history;
    return dbState.history.filter(
      (h) => h.sql.toLowerCase().includes(q) || (h.error ?? '').toLowerCase().includes(q),
    );
  }, [dbState.history, historySearch]);

  const sqlErrorLine = useMemo(() => extractSqlErrorLine(dbState.error), [dbState.error]);

  const readOnlyBadgeLabel =
    dbState.activeEngineId === 'sqlite-wasm'
      ? 'Native RO (PRAGMA query_only)'
      : dbState.activeEngineId === 'pglite'
        ? 'Native RO (default_transaction_read_only)'
        : 'Syntactic guard only (DuckDB)';

  const handleBrowseTable = async (table: DatabaseTableInfo) => {
    setSelectedTable(table.name);
    const dialect = activeDb?.dialect ?? 'sqlite';
    const q = `SELECT * FROM ${quoteSqlIdentifier(table.name, dialect)} LIMIT 200;`;
    setSqlText(q);
    setActiveTab('query');
    await handleRunSql(q, false);
  };

  const handleSaveCellEdit = async () => {
    if (!editingCell || !selectedTable || !dbState.schema || !activeDb) return;
    if (dbState.projectId !== projectId || dbState.activeDatabaseId !== activeDb.id) {
      setStatusNote('Inline edit cancelled because the active project or database changed.');
      setEditingCell(null);
      return;
    }
    const tableInfo = dbState.schema.tables.find((t) => t.name === selectedTable);
    const pkCol = tableInfo?.columns.find((c) => c.primaryKey);
    if (!pkCol) {
      setStatusNote('Inline edit requires a PRIMARY KEY column on the selected table.');
      setEditingCell(null);
      return;
    }
    const row = pagedRows[editingCell.rowIdx];
    if (!row) return;
    const dialect = activeDb.dialect;
    const p1 = dialect === 'postgresql' ? '$1' : '?';
    const p2 = dialect === 'postgresql' ? '$2' : '?';
    const sql = `UPDATE ${quoteSqlIdentifier(selectedTable, dialect)} SET ${quoteSqlIdentifier(editingCell.col, dialect)} = ${p1} WHERE ${quoteSqlIdentifier(pkCol.name, dialect)} = ${p2};`;
    const res = await defaultDatabaseManager.execute(sql, {
      params: [editingCell.value, row[pkCol.name]],
      allowDestructive: false,
    });
    setEditingCell(null);
    if (res.ok) {
      setStatusNote(`Updated ${selectedTable}.${editingCell.col}`);
      await handleBrowseTable(tableInfo!);
    }
  };

  const handleRunInTransaction = async () => {
    const adapter = defaultDatabaseManager.getActiveAdapter();
    const q = sqlText.trim();
    if (!adapter || !q) return;
    if (isDestructiveSql(q)) {
      setPendingDestructiveSql(q);
      return;
    }
    setStatusNote(null);
    try {
      await adapter.transaction(async (exec) => {
        const res = await exec(q);
        if (!res.ok) {
          throw new Error(res.error || 'Transaction statement failed; rolled back.');
        }
      });
      if (adapter.persist) await adapter.persist();
      await defaultDatabaseManager.refreshSchema();
      setStatusNote('Transaction committed.');
    } catch (err) {
      setStatusNote(`Transaction rolled back: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRenameDb = async () => {
    if (!pendingRenameDbId || !renameValue.trim()) return;
    try {
      await defaultDatabaseManager.renameDatabase(pendingRenameDbId, renameValue.trim());
      setStatusNote(`Renamed database to ${renameValue.trim()}`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setPendingRenameDbId(null);
      setRenameValue('');
    }
  };

  const handleExport = async (
    format: 'sql-dump' | 'sqlite-binary' | 'csv' | 'json',
    explicitTable?: string,
  ) => {
    try {
      const targetTable =
        format === 'csv' || format === 'json'
          ? (explicitTable || selectedTable || dbState.schema?.tables[0]?.name)
          : undefined;
      const out = await defaultDatabaseManager.exportDatabase(format, targetTable, {
        formulaSafe: format === 'csv' ? csvFormulaSafe : false,
      });
      const blob = out.bytes
        ? new Blob([new Uint8Array(out.bytes)], { type: out.mimeType })
        : new Blob([out.text ?? ''], { type: out.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = out.filename;
      a.click();
      URL.revokeObjectURL(url);
      setStatusNote(`Exported ${out.filename} (${out.sizeBytes} bytes)`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEncryptedExport = async () => {
    if (!activeDb) return;
    const pass = encryptPassphrase;
    setEncryptPassphrase('');
    try {
      const targetFmt = encryptFormat === 'sqlite-binary' && canBinaryExport ? 'sqlite-binary' : 'sql-dump';
      const exported = await defaultDatabaseManager.exportDatabase(targetFmt);
      const enc = await encryptDatabaseExport(exported, pass, { engineId: activeDb.engineId });
      const blob = new Blob([enc.text], { type: enc.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = enc.filename;
      a.click();
      URL.revokeObjectURL(url);
      setShowEncryptExport(false);
      setStatusNote(`Exported encrypted backup ${enc.filename} (${enc.sizeBytes} bytes)`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmDecryptImport = async () => {
    if (!pendingEncryptedImportText) return;
    const pass = decryptPassphrase;
    setDecryptPassphrase('');
    try {
      const dec = await decryptDatabaseExport(pendingEncryptedImportText, pass);
      setPendingEncryptedImportText(null);
      if (dec.exportFormat === 'sqlite-binary') {
        if (!canBinaryExport) {
          setStatusNote('Decrypt succeeded, but active engine cannot import binary .sqlite. Open SQLite WASM first.');
          return;
        }
        await defaultDatabaseManager.importFileData({
          kind: 'sqlite-binary',
          bytes: dec.bytes,
          filename: dec.filename,
        });
      } else if (dec.exportFormat === 'csv') {
        await defaultDatabaseManager.importFileData({
          kind: 'csv',
          text: dec.text ?? '',
          tableName: dec.filename.replace(/\.csv$/i, '').replace(/[^a-zA-Z0-9_]/g, '_'),
        });
      } else if (dec.exportFormat === 'json') {
        await defaultDatabaseManager.importFileData({
          kind: 'json',
          text: dec.text ?? '[]',
          tableName: dec.filename.replace(/\.json$/i, '').replace(/[^a-zA-Z0-9_]/g, '_'),
        });
      } else {
        await defaultDatabaseManager.importFileData({
          kind: 'sql',
          text: dec.text ?? '',
        });
      }
      setStatusNote(`Imported decrypted backup ${dec.filename}`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePrepareOffline = async () => {
    const engineId = dbState.activeEngineId ?? newDbEngine;
    prepAbortRef.current?.abort();
    const ctrl = new AbortController();
    prepAbortRef.current = ctrl;
    setPrepBusy(true);
    const res = await prepareEngineForOffline(engineId, {
      signal: ctrl.signal,
      onProgress: (label) => setStatusNote(label),
    });
    setPrepBusy(false);
    prepAbortRef.current = null;
    if (res.ok) {
      setStatusNote(`Cached verified offline assets for ${engineId}.`);
    } else {
      setStatusNote(res.error || 'Offline preparation failed.');
    }
    setOfflineReadiness(await checkEngineOfflineReadiness(engineId));
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.gbdbenc.json') || lower.endsWith('.json')) {
        const text = await file.text();
        if (isEncryptedDatabaseExportText(text)) {
          setPendingEncryptedImportText(text);
          setDecryptPassphrase('');
          setStatusNote(`Encrypted export detected (${file.name}). Enter passphrase to decrypt and import.`);
          return;
        }
        if (lower.endsWith('.json')) {
          const tname = file.name.replace(/\.json$/i, '').replace(/[^a-zA-Z0-9_]/g, '_');
          await defaultDatabaseManager.importFileData({ kind: 'json', text, tableName: tname });
          setStatusNote(`Imported ${file.name}`);
          return;
        }
      }
      if (lower.endsWith('.sqlite') || lower.endsWith('.db') || lower.endsWith('.sqlite3')) {
        if (!canBinaryExport) {
          setStatusNote(`Binary .sqlite import is unsupported on ${dbState.activeEngineId}. Open a SQLite WASM database instead.`);
          return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        await defaultDatabaseManager.importFileData({ kind: 'sqlite-binary', bytes, filename: file.name });
      } else if (lower.endsWith('.parquet')) {
        if (!canParquet) {
          setStatusNote(`Parquet import is unsupported on ${dbState.activeEngineId}. Open a DuckDB-WASM database instead.`);
          return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const tname = file.name.replace(/\.parquet$/i, '').replace(/[^a-zA-Z0-9_]/g, '_') || 'imported_parquet';
        const res = await defaultDatabaseManager.importFileData({ kind: 'parquet', bytes, filename: file.name, tableName: tname });
        if (!res.ok) {
          setStatusNote(res.error || `Failed to import ${file.name}`);
          return;
        }
      } else if (lower.endsWith('.csv')) {
        const text = await file.text();
        const tname = file.name.replace(/\.csv$/i, '').replace(/[^a-zA-Z0-9_]/g, '_') || 'imported_csv';
        const detectedDelimiter: ',' | ';' | '\t' =
          text.split('\n')[0]?.includes('\t') ? '\t' : text.split('\n')[0]?.includes(';') && !text.split('\n')[0]?.includes(',') ? ';' : ',';
        setPendingCsvImport({
          filename: file.name,
          text,
          tableName: tname,
          delimiter: detectedDelimiter,
          hasHeader: true,
          replace: false,
        });
        setStatusNote(`Previewing CSV "${file.name}". Review settings and click Commit Import.`);
        return;
      } else {
        const text = await file.text();
        const res = await defaultDatabaseManager.importFileData({ kind: 'sql', text });
        if (!res.ok) {
          setStatusNote(res.error || `Failed to import ${file.name}`);
          return;
        }
      }
      setStatusNote(`Imported ${file.name}`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  };

  const applySuggestion = (s: string) => {
    setSqlText((prev) => prev.replace(/[\w.]+$/, s));
  };

  const selectedEngineMeta = ENGINE_OPTIONS.find((e) => e.id === newDbEngine) ?? ENGINE_OPTIONS[0];

  return (
    <div
      className="flex h-full w-full min-h-0 flex-col bg-[var(--sidebar)] text-[var(--foreground)] text-xs"
      data-testid="database-panel"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2">
        <span className="font-semibold uppercase tracking-wider text-[11px]">Database</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px] hover:bg-[var(--muted)]"
            data-testid="db-new-btn"
            aria-label="New database"
          >
            New
          </button>
          {activeDb && (
            <button
              type="button"
              onClick={() => void defaultDatabaseManager.closeActive()}
              className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px] hover:bg-[var(--muted)]"
              aria-label="Disconnect database"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Create DB form (custom ARIA listbox, no native select) */}
      {showCreateForm && (
        <div className="border-b border-[var(--border)] p-2.5 space-y-2 bg-[var(--background)]">
          <input
            type="text"
            value={newDbName}
            onChange={(e) => setNewDbName(e.target.value)}
            placeholder="Database name"
            className="w-full rounded border border-[var(--border)] bg-[var(--sidebar)] px-2 py-1 text-xs outline-none"
            data-testid="db-name-input"
          />
          <div className="relative">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={engineMenuOpen}
              onClick={() => setEngineMenuOpen((v) => !v)}
              className="flex w-full items-center justify-between rounded border border-[var(--border)] bg-[var(--sidebar)] px-2 py-1 text-xs"
              data-testid="db-engine-trigger"
            >
              <span>{selectedEngineMeta.label} ({selectedEngineMeta.version})</span>
              <Codicon name="chevron-down" className="text-xs" />
            </button>
            {engineMenuOpen && (
              <ul
                role="listbox"
                className="absolute left-0 right-0 top-full z-20 mt-1 rounded border border-[var(--border)] bg-[var(--sidebar)] py-1 shadow-lg"
              >
                {ENGINE_OPTIONS.map((opt) => (
                  <li key={opt.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={opt.id === newDbEngine}
                      onClick={() => {
                        setNewDbEngine(opt.id);
                        setEngineMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between px-2 py-1.5 text-left text-xs hover:bg-[var(--muted)] ${
                        opt.id === newDbEngine ? 'font-semibold' : ''
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="opacity-70">{opt.note}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleCreateDb()}
              className="rounded bg-[#0078d4] px-2.5 py-1 text-[11px] font-medium text-white"
              data-testid="db-create-submit"
            >
              Create
            </button>
          </div>
        </div>
      )}

      {/* Database List */}
      <div className="max-h-32 overflow-y-auto border-b border-[var(--border)] p-1.5 space-y-1">
        {dbState.databases.length === 0 ? (
          <div className="px-2 py-2 text-[11px] opacity-75">
            No project databases yet. Create a local SQLite, PGlite, or DuckDB database.
          </div>
        ) : (
          dbState.databases.map((db) => {
            const isActive = db.id === dbState.activeDatabaseId;
            return (
              <div
                key={db.id}
                className={`flex items-center justify-between rounded px-2 py-1 ${
                  isActive ? 'bg-[var(--muted)] border border-[var(--border)]' : 'hover:bg-[var(--muted)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void defaultDatabaseManager.openDatabase(db.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  <Codicon name="database" className="text-xs shrink-0" />
                  <span className="truncate font-medium">{db.name}</span>
                  <span className="shrink-0 opacity-60 text-[10px]">{db.dialect}</span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    title="Rename database"
                    aria-label={`Rename ${db.name}`}
                    onClick={() => {
                      setPendingRenameDbId(db.id);
                      setRenameValue(db.name);
                    }}
                    className="p-0.5 opacity-70 hover:opacity-100"
                  >
                    <Codicon name="edit" className="text-[11px]" />
                  </button>
                  <button
                    type="button"
                    title="Duplicate database"
                    aria-label={`Duplicate ${db.name}`}
                    onClick={() => void defaultDatabaseManager.duplicateDatabase(db.id, `${db.name}_copy`)}
                    className="p-0.5 opacity-70 hover:opacity-100"
                  >
                    <Codicon name="copy" className="text-[11px]" />
                  </button>
                  <button
                    type="button"
                    title="Delete database"
                    aria-label={`Delete ${db.name}`}
                    onClick={() => setPendingDeleteDbId(db.id)}
                    className="p-0.5 text-[#f14c4c] opacity-80 hover:opacity-100"
                  >
                    <Codicon name="trash" className="text-[11px]" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Rename DB Form */}
      {pendingRenameDbId && (
        <div className="border-b border-[var(--border)] bg-[var(--background)] p-2 text-[11px] space-y-1.5">
          <div className="font-medium">Rename database</div>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="flex-1 rounded border border-[var(--border)] bg-[var(--sidebar)] px-2 py-0.5 text-[11px]"
              aria-label="New database name"
              data-testid="db-rename-input"
            />
            <button
              type="button"
              onClick={() => void handleRenameDb()}
              className="rounded bg-[#0078d4] px-2 py-0.5 text-white"
              data-testid="db-rename-submit"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => { setPendingRenameDbId(null); setRenameValue(''); }}
              className="rounded border border-[var(--border)] px-2 py-0.5"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Delete DB Confirmation */}
      {pendingDeleteDbId && (
        <div className="border-b border-[#f14c4c] bg-[#f14c4c]/10 p-2 text-[11px] space-y-1.5">
          <div>Permanently delete this project database and its snapshots?</div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => {
                void defaultDatabaseManager.deleteDatabase(pendingDeleteDbId, { confirmed: true });
                setPendingDeleteDbId(null);
              }}
              className="rounded bg-[#c72e2e] px-2 py-0.5 text-white"
            >
              Confirm Delete
            </button>
            <button
              type="button"
              onClick={() => setPendingDeleteDbId(null)}
              className="rounded border border-[var(--border)] px-2 py-0.5"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Persistence & Offline Readiness Badge */}
      {dbState.persistence && (
        <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1 text-[10px]">
          <span className={dbState.persistence.persistent ? 'opacity-80' : 'text-[#d97706] font-medium'}>
            {dbState.persistence.persistent ? 'Persistent' : 'Volatile'}: {dbState.persistence.mode}
          </span>
          <span className="opacity-65 truncate max-w-[120px]">{dbState.statusMessage}</span>
        </div>
      )}
      {offlineReadiness && (
        <div
          className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1 text-[10px]"
          data-testid="db-offline-readiness"
        >
          <span className="truncate opacity-80">
            {offlineReadiness.cachedBinaryAssets
              ? `Offline assets ready (${offlineReadiness.engineId})`
              : `Online prep required: ${(offlineReadiness.totalBytes / (1024 * 1024)).toFixed(1)} MB`}
          </span>
          {!offlineReadiness.cachedBinaryAssets && (
            prepBusy ? (
              <button
                type="button"
                onClick={() => prepAbortRef.current?.abort()}
                className="shrink-0 rounded border border-[#f14c4c] px-1.5 py-0.5 text-[10px] text-[#f14c4c]"
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handlePrepareOffline()}
                data-testid="db-prepare-offline-btn"
                className="shrink-0 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--muted)]"
              >
                Cache Offline
              </button>
            )
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="flex border-b border-[var(--border)] text-[11px]" role="tablist">
        {(['query', 'schema', 'history', 'snapshots'] as PanelTab[]).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            className={`flex-1 py-1.5 capitalize border-b-2 transition-colors ${
              activeTab === tab
                ? 'border-[#0078d4] font-semibold'
                : 'border-transparent opacity-70 hover:opacity-100'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {statusNote && (
          <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px] flex items-center justify-between">
            <span className="truncate">{statusNote}</span>
            <button type="button" onClick={() => setStatusNote(null)} aria-label="Dismiss message">
              <Codicon name="close" className="text-[11px]" />
            </button>
          </div>
        )}

        {dbState.error && (
          <div className="rounded border border-[#f14c4c] bg-[#f14c4c]/10 px-2 py-1.5 text-[11px] text-[#f14c4c] flex items-start justify-between gap-2">
            <span>{dbState.error}</span>
            {sqlErrorLine && (
              <span className="shrink-0 rounded border border-[#f14c4c]/50 px-1 py-0.5 text-[10px] font-mono">
                Line {sqlErrorLine}
              </span>
            )}
          </div>
        )}

        {pendingDestructiveSql && (
          <div className="rounded border border-[#d97706] bg-[#d97706]/10 p-2 text-[11px] space-y-1.5">
            <div className="font-semibold">Confirm destructive SQL statement</div>
            <pre className="max-h-16 overflow-auto rounded bg-[var(--background)] p-1 text-[10px]">{pendingDestructiveSql}</pre>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => void handleRunSql(pendingDestructiveSql, true)}
                className="rounded bg-[#c72e2e] px-2 py-0.5 text-white"
              >
                Execute Anyway
              </button>
              <button
                type="button"
                onClick={() => setPendingDestructiveSql(null)}
                className="rounded border border-[var(--border)] px-2 py-0.5"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {activeTab === 'query' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] opacity-80">
              <span>{useMonacoEditor && activeDb ? 'Monaco SQL Editor (Ctrl+Enter to run)' : 'Plain SQL Editor (Ctrl+Enter to run)'}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setReadOnlyMode((v) => !v)}
                  aria-pressed={readOnlyMode}
                  data-testid="db-readonly-toggle"
                  className={`rounded border px-1.5 py-0.5 ${
                    readOnlyMode
                      ? 'border-[#d97706] bg-[#d97706]/15 text-[#fbbf24] font-medium'
                      : 'border-[var(--border)] hover:bg-[var(--muted)]'
                  }`}
                  title={readOnlyBadgeLabel}
                >
                  {readOnlyMode ? 'RO: ON' : 'RO: OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => setUseMonacoEditor((v) => !v)}
                  data-testid="db-toggle-editor-mode"
                  className="rounded border border-[var(--border)] px-1.5 py-0.5 hover:bg-[var(--muted)]"
                >
                  {useMonacoEditor ? 'Plain Text' : 'Monaco SQL'}
                </button>
              </div>
            </div>
            {readOnlyMode && activeDb && (
              <div className="rounded border border-[#d97706]/50 bg-[#d97706]/10 px-2 py-1 text-[10px] text-[#fbbf24]" data-testid="db-readonly-label">
                Read-only active: {readOnlyBadgeLabel}
              </div>
            )}
            {useMonacoEditor && activeDb ? (
              <Suspense
                fallback={
                  <textarea
                    value={sqlText}
                    onChange={(e) => setSqlText(e.target.value)}
                    rows={5}
                    spellCheck={false}
                    placeholder="Loading SQL editor..."
                    className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2 font-mono text-[11px] outline-none resize-y"
                    data-testid="db-sql-editor"
                  />
                }
              >
                <LazyDatabaseSqlEditor
                  projectId={projectId}
                  databaseId={activeDb.id}
                  dialect={activeDb.dialect}
                  value={sqlText}
                  schema={dbState.schema}
                  errorMessage={dbState.error}
                  onChange={setSqlText}
                  onRunQuery={(q) => void handleRunSql(q, false)}
                />
              </Suspense>
            ) : (
              <textarea
                ref={plainEditorRef}
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleRunSelectedSql();
                  }
                }}
                rows={5}
                spellCheck={false}
                placeholder="Write SQL query..."
                className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2 font-mono text-[11px] outline-none resize-y"
                data-testid="db-sql-editor"
              />
            )}
            {suggestions.length > 0 && !useMonacoEditor && (
              <div className="flex flex-wrap gap-1">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => applySuggestion(s)}
                    className="rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px] hover:bg-[var(--muted)]"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            {showEncryptExport && (
              <div className="rounded border border-[var(--border)] bg-[var(--background)] p-2 space-y-1.5 text-[11px]" data-testid="db-encrypt-export-panel">
                <div className="font-semibold">Encrypted Database Export (AES-256-GCM)</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="w-36">
                    <VscSelect
                      ariaLabel="Encrypted export format"
                      value={encryptFormat}
                      onChange={(v) => setEncryptFormat(v as 'sql-dump' | 'sqlite-binary')}
                      options={[
                        { value: 'sql-dump', label: 'SQL Dump' },
                        ...(canBinaryExport ? [{ value: 'sqlite-binary', label: 'SQLite Binary' }] : []),
                      ]}
                    />
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={encryptPassphrase}
                    onChange={(e) => setEncryptPassphrase(e.target.value)}
                    placeholder="Passphrase (min 8 chars)"
                    data-testid="db-encrypt-passphrase-input"
                    className="flex-1 min-w-[140px] rounded border border-[var(--border)] bg-[var(--sidebar)] px-2 py-1 text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleEncryptedExport()}
                    data-testid="db-encrypt-export-submit"
                    className="rounded bg-[#0078d4] px-2 py-1 text-[11px] text-white"
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowEncryptExport(false); setEncryptPassphrase(''); }}
                    className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                  >
                    Cancel
                  </button>
                </div>
                <div className="text-[10px] opacity-70">Passphrases are never stored or logged.</div>
              </div>
            )}
            {pendingEncryptedImportText && (
              <div className="rounded border border-[#d97706] bg-[#d97706]/10 p-2 space-y-1.5 text-[11px]" data-testid="db-decrypt-import-panel">
                <div className="font-semibold">Decrypt Encrypted Database Export</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="password"
                    autoComplete="off"
                    value={decryptPassphrase}
                    onChange={(e) => setDecryptPassphrase(e.target.value)}
                    placeholder="Enter passphrase"
                    data-testid="db-decrypt-passphrase-input"
                    className="flex-1 min-w-[140px] rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleConfirmDecryptImport()}
                    data-testid="db-decrypt-import-submit"
                    className="rounded bg-[#0078d4] px-2 py-1 text-[11px] text-white"
                  >
                    Decrypt &amp; Import
                  </button>
                  <button
                    type="button"
                    onClick={() => { setPendingEncryptedImportText(null); setDecryptPassphrase(''); }}
                    className="rounded border border-[var(--border)] px-2 py-1 text-[11px]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {pendingCsvImport && csvPreview && (
              <div className="rounded border border-[var(--border)] bg-[var(--background)] p-2 space-y-1.5 text-[10px]" data-testid="db-csv-preview-panel">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">CSV Import Preview: {pendingCsvImport.filename}</span>
                  <button
                    type="button"
                    onClick={() => setPendingCsvImport(null)}
                    aria-label="Cancel CSV preview"
                  >
                    <Codicon name="close" className="text-[11px]" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="block">
                    <span className="opacity-70">Target table</span>
                    <input
                      type="text"
                      value={pendingCsvImport.tableName}
                      onChange={(e) => setPendingCsvImport({ ...pendingCsvImport, tableName: e.target.value })}
                      className="w-full rounded border border-[var(--border)] bg-[var(--sidebar)] px-1.5 py-0.5 font-mono"
                    />
                  </label>
                  <div>
                    <span className="opacity-70">Delimiter</span>
                    <VscSelect
                      ariaLabel="CSV delimiter"
                      value={pendingCsvImport.delimiter}
                      onChange={(v) => setPendingCsvImport({ ...pendingCsvImport, delimiter: v as ',' | ';' | '\t' })}
                      options={[
                        { value: ',', label: 'Comma (,)' },
                        { value: ';', label: 'Semicolon (;)' },
                        { value: '\t', label: 'Tab (\\t)' },
                      ]}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pendingCsvImport.hasHeader}
                      onChange={(e) => setPendingCsvImport({ ...pendingCsvImport, hasHeader: e.target.checked })}
                    />
                    <span>First row is header</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pendingCsvImport.replace}
                      onChange={(e) => setPendingCsvImport({ ...pendingCsvImport, replace: e.target.checked })}
                    />
                    <span>Replace existing table</span>
                  </label>
                </div>
                <div className="opacity-75">
                  {csvPreview.columns.length} column(s), {csvPreview.rows.length} row(s)
                  {csvPreview.duplicateHeadersRenamed.length > 0 ? ` | Renamed duplicate headers: ${csvPreview.duplicateHeadersRenamed.join(', ')}` : ''}
                  {csvPreview.rejectedRows > 0 ? ` | Ragged/malformed warnings: ${csvPreview.rejectedRows}` : ''}
                </div>
                {csvPreview.columns.length > 0 && (
                  <div className="overflow-x-auto rounded border border-[var(--border)]">
                    <table className="w-full border-collapse font-mono text-[10px]">
                      <thead className="bg-[var(--sidebar)]">
                        <tr>
                          {csvPreview.columns.slice(0, 8).map((c) => (
                            <th key={c} className="border-b border-r border-[var(--border)] px-1.5 py-0.5 text-left">{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {csvPreview.rows.slice(0, 3).map((r, i) => (
                          <tr key={i}>
                            {csvPreview.columns.slice(0, 8).map((c) => (
                              <td key={c} className="border-b border-r border-[var(--border)] px-1.5 py-0.5 truncate max-w-[100px]">{r[c]}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingCsvImport(null)}
                    className="rounded border border-[var(--border)] px-2 py-0.5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmCsvImport()}
                    data-testid="db-csv-import-confirm"
                    className="rounded bg-[#0078d4] px-2 py-0.5 text-white"
                  >
                    Commit Import
                  </button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!activeDb || dbState.isBusy}
                onClick={() => void handleRunSql()}
                className="rounded bg-[#0078d4] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                data-testid="db-run-btn"
              >
                Run
              </button>
              {!useMonacoEditor && (
                <button
                  type="button"
                  disabled={!activeDb || dbState.isBusy}
                  onClick={handleRunSelectedSql}
                  className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)] disabled:opacity-40"
                  title="Run selected SQL text, or full query if nothing is selected"
                >
                  Run Selection
                </button>
              )}
              {dbState.isBusy && (
                <button
                  type="button"
                  onClick={() => defaultDatabaseManager.cancelQuery()}
                  data-testid="db-cancel-btn"
                  className="rounded border border-[#f14c4c] px-2 py-1 text-[11px] text-[#f14c4c]"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={() => setSqlText('')}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)]"
                title="Clear editor text without deleting saved history"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setSqlText((prev) => formatSql(prev))}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)]"
              >
                Format
              </button>
              <button
                type="button"
                disabled={!activeDb}
                onClick={() => fileInputRef.current?.click()}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)] disabled:opacity-40"
              >
                Import
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,.sql,.sqlite,.sqlite3,.db,.parquet"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={!activeDb}
                onClick={() => void handleExport('sql-dump')}
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)] disabled:opacity-40"
              >
                Export SQL
              </button>
              <button
                type="button"
                disabled={!activeDb}
                onClick={() => setShowEncryptExport((v) => !v)}
                data-testid="db-encrypt-export-btn"
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)] disabled:opacity-40"
              >
                Encrypted Export
              </button>
              <button
                type="button"
                disabled={!activeDb || dbState.isBusy || !activeCaps?.supportsTransactions}
                onClick={() => void handleRunInTransaction()}
                title={
                  activeCaps?.supportsTransactions
                    ? 'Run SQL inside BEGIN/COMMIT transaction with automatic rollback on error'
                    : 'Transactions unavailable until a database is open'
                }
                data-testid="db-run-tx-btn"
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)] disabled:opacity-40"
              >
                Run Tx
              </button>
              <button
                type="button"
                disabled={!activeDb || !canBinaryExport}
                onClick={() => void handleExport('sqlite-binary')}
                title={
                  canBinaryExport
                    ? 'Export binary SQLite database file'
                    : activeDb
                      ? `Binary .sqlite export is unsupported on ${dbState.activeEngineId}. Use Export SQL instead.`
                      : 'Open a SQLite database first.'
                }
                data-testid="db-export-sqlite-btn"
                className="rounded border border-[var(--border)] px-2 py-1 text-[11px] hover:bg-[var(--muted)] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Export .sqlite
              </button>
            </div>
            {activeCaps && (
              <div className="text-[10px] opacity-70" data-testid="db-capabilities-note">
                Inline edit: {activeCaps.supportsInlineRecordEdit ? 'supported' : 'disabled (analytical engine)'} | Binary .sqlite: {activeCaps.supportsBinaryImportExport ? 'supported' : 'unsupported'} | Parquet: {activeCaps.supportsParquet ? 'supported' : 'unsupported'}
              </div>
            )}

            {dbState.lastResult && dbState.lastResult.ok && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] opacity-80">
                  <span>
                    {filteredAndSortedRows.length} row(s)
                    {dbState.lastResult.totalRows !== undefined && dbState.lastResult.totalRows > filteredAndSortedRows.length
                      ? ` of ${dbState.lastResult.totalRows}`
                      : ''}
                    {dbState.lastResult.rowsAffected !== undefined && dbState.lastResult.rowsAffected > 0
                      ? ` (${dbState.lastResult.rowsAffected} affected)`
                      : ''} | {dbState.lastResult.durationMs}ms
                    {dbState.lastResult.truncated ? ' (truncated)' : ''}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {dbState.lastResult.columns.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const csv = serializeRowsToCsv(dbState.lastResult!.columns, filteredAndSortedRows, { formulaSafe: csvFormulaSafe });
                            void navigator.clipboard?.writeText(csv).catch(() => {});
                            setStatusNote(`Copied ${filteredAndSortedRows.length} row(s) as CSV${csvFormulaSafe ? ' (formula-safe)' : ''}.`);
                          }}
                          className="rounded border border-[var(--border)] px-1.5 py-0.5 hover:bg-[var(--muted)]"
                        >
                          Copy CSV
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const json = JSON.stringify(filteredAndSortedRows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
                            void navigator.clipboard?.writeText(json).catch(() => {});
                            setStatusNote(`Copied ${filteredAndSortedRows.length} row(s) as JSON.`);
                          }}
                          className="rounded border border-[var(--border)] px-1.5 py-0.5 hover:bg-[var(--muted)]"
                        >
                          Copy JSON
                        </button>
                      </>
                    )}
                    <div className="w-20">
                      <VscSelect
                        ariaLabel="Rows per page"
                        value={String(pageSize)}
                        onChange={(v) => { setPageSize(Number(v) || 25); setPage(0); }}
                        options={[
                          { value: '25', label: '25 / pg' },
                          { value: '50', label: '50 / pg' },
                          { value: '100', label: '100 / pg' },
                        ]}
                      />
                    </div>
                    <input
                      type="text"
                      value={filterText}
                      onChange={(e) => { setFilterText(e.target.value); setPage(0); }}
                      placeholder="Filter loaded rows..."
                      className="w-28 rounded border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px]"
                    />
                  </div>
                </div>
                {(filterText.trim() || sortCol) && (
                  <div className="text-[10px] opacity-65">
                    Filtering/sorting loaded rows only. Run SQL WHERE/ORDER BY for full-database queries.
                  </div>
                )}
                {expandedCell && (
                  <div className="rounded border border-[var(--border)] bg-[var(--background)] p-2 space-y-1 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold">Cell: {expandedCell.col}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(expandedCell.text).catch(() => {});
                            setStatusNote(`Copied value for "${expandedCell.col}".`);
                          }}
                          className="rounded border border-[var(--border)] px-1.5 py-0.5"
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedCell(null)}
                          aria-label="Close cell viewer"
                        >
                          <Codicon name="close" className="text-[11px]" />
                        </button>
                      </div>
                    </div>
                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono">{expandedCell.text}</pre>
                  </div>
                )}
                {dbState.lastResult.columns.length > 0 && (
                  <div className="overflow-x-auto rounded border border-[var(--border)]">
                    <table className="w-full border-collapse text-[10px] font-mono">
                      <thead className="bg-[var(--background)]">
                        <tr>
                          {dbState.lastResult.columns.map((col) => (
                            <th
                              key={col}
                              className="border-b border-r border-[var(--border)] px-2 py-1 text-left cursor-pointer select-none whitespace-nowrap"
                              onClick={() => {
                                if (sortCol === col) setSortAsc((v) => !v);
                                else { setSortCol(col); setSortAsc(true); }
                              }}
                            >
                              {col} {sortCol === col ? (sortAsc ? '^' : 'v') : ''}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {pagedRows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-[var(--muted)]/50">
                            {dbState.lastResult!.columns.map((col) => {
                              const isEditing = editingCell?.rowIdx === idx && editingCell?.col === col;
                              const raw = row[col];
                              const fmt = formatCellValue(raw);
                              return (
                                <td
                                  key={col}
                                  className={`border-b border-r border-[var(--border)] px-2 py-1 max-w-[160px] truncate ${
                                    fmt.kind === 'null'
                                      ? 'italic opacity-60'
                                      : fmt.kind === 'empty'
                                        ? 'italic opacity-50'
                                        : fmt.kind === 'binary'
                                          ? 'text-amber-300/90'
                                          : fmt.kind === 'bool'
                                            ? 'text-sky-300/90'
                                            : fmt.kind === 'bigint'
                                              ? 'text-emerald-300/90'
                                              : ''
                                  }`}
                                  onClick={() => {
                                    if (fmt.text.length > 40 || (typeof raw === 'object' && raw !== null)) {
                                      setExpandedCell({ col, text: typeof raw === 'object' && raw !== null ? JSON.stringify(raw, null, 2) : fmt.text });
                                    }
                                  }}
                                  onDoubleClick={() => {
                                    if (canInlineEdit) setEditingCell({ rowIdx: idx, col, value: raw === null || raw === undefined ? '' : String(raw) });
                                  }}
                                  title={canInlineEdit ? 'Double-click to edit; click long values to expand' : fmt.text}
                                >
                                  {isEditing ? (
                                    <input
                                      autoFocus
                                      value={editingCell.value}
                                      onChange={(ev) => setEditingCell({ ...editingCell, value: ev.target.value })}
                                      onBlur={() => void handleSaveCellEdit()}
                                      onKeyDown={(ev) => {
                                        if (ev.key === 'Enter') void handleSaveCellEdit();
                                        if (ev.key === 'Escape') setEditingCell(null);
                                      }}
                                      className="w-full bg-[var(--background)] px-1 outline-none border border-[#0078d4]"
                                    />
                                  ) : (
                                    fmt.text
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between text-[10px]">
                    <button
                      type="button"
                      disabled={page === 0}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      className="rounded border border-[var(--border)] px-2 py-0.5 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <span>Page {page + 1} / {totalPages}</span>
                    <button
                      type="button"
                      disabled={page + 1 >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                      className="rounded border border-[var(--border)] px-2 py-0.5 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'schema' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-semibold text-[11px]">Tables &amp; Views</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!activeDb}
                  onClick={() => setShowTableBuilder(true)}
                  data-testid="db-open-builder-btn"
                  className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] hover:bg-[var(--muted)] disabled:opacity-40"
                >
                  Builder
                </button>
                <button
                  type="button"
                  disabled={!activeDb}
                  onClick={() => setShowErDiagram(true)}
                  data-testid="db-open-er-btn"
                  className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] hover:bg-[var(--muted)] disabled:opacity-40"
                >
                  ER Diagram
                </button>
                <button
                  type="button"
                  disabled={!activeDb}
                  onClick={() => void defaultDatabaseManager.refreshSchema()}
                  className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] disabled:opacity-40"
                >
                  Refresh
                </button>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="search"
                value={schemaSearch}
                onChange={(e) => setSchemaSearch(e.target.value)}
                placeholder="Search tables or columns..."
                data-testid="db-schema-search"
                className="flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[10px]"
              />
              <label className="flex shrink-0 items-center gap-1 text-[10px] opacity-80 cursor-pointer" title="Prefix formula-like CSV cells with ' on export">
                <input
                  type="checkbox"
                  checked={csvFormulaSafe}
                  onChange={(e) => setCsvFormulaSafe(e.target.checked)}
                />
                <span>Safe CSV</span>
              </label>
            </div>
            {!dbState.schema || filteredSchemaItems.length === 0 ? (
              <div className="text-[11px] opacity-70">
                {schemaSearch.trim() ? 'No tables or columns match this filter.' : 'No tables or views found.'}
              </div>
            ) : (
              filteredSchemaItems.map((t) => {
                const key = `${t.schema}.${t.name}`;
                const expanded = expandedTables[key] !== false;
                const dialect = activeDb?.dialect ?? 'sqlite';
                return (
                  <div key={key} className="rounded border border-[var(--border)] bg-[var(--background)] p-2 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setExpandedTables((prev) => ({ ...prev, [key]: !expanded }))}
                          aria-label={expanded ? `Collapse ${t.name}` : `Expand ${t.name}`}
                          className="shrink-0 opacity-70 hover:opacity-100"
                        >
                          <Codicon name={expanded ? 'chevron-down' : 'chevron-right'} className="text-[11px]" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleBrowseTable(t)}
                          className="truncate font-mono font-semibold text-left hover:underline"
                        >
                          {t.name} <span className="opacity-60 font-normal">({t.type}, {t.rowCount ?? '?'} rows)</span>
                        </button>
                      </div>
                      <div className="flex shrink-0 gap-1.5 text-[10px]">
                        <button
                          type="button"
                          onClick={() => {
                            const quoted = quoteSqlIdentifier(t.name, dialect);
                            void navigator.clipboard?.writeText(quoted).catch(() => {});
                            setStatusNote(`Copied identifier ${quoted}`);
                          }}
                          className="opacity-70 hover:opacity-100"
                          title="Copy quoted table identifier"
                        >
                          ID
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExport('csv', t.name)}
                          className="opacity-70 hover:opacity-100"
                        >
                          CSV
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExport('json', t.name)}
                          className="opacity-70 hover:opacity-100"
                        >
                          JSON
                        </button>
                      </div>
                    </div>
                    {expanded && (
                      <div className="space-y-1 pl-3 font-mono text-[10px] opacity-85">
                        {t.columns.map((c) => (
                          <div key={c.name} className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                const quoted = quoteSqlIdentifier(c.name, dialect);
                                void navigator.clipboard?.writeText(quoted).catch(() => {});
                                setStatusNote(`Copied column ${quoted}`);
                              }}
                              className="truncate text-left hover:underline"
                              title="Copy quoted column identifier"
                            >
                              {c.primaryKey ? '[PK] ' : ''}{c.name}
                            </button>
                            <span className="shrink-0 opacity-70">{c.type}{c.nullable ? '' : ' NOT NULL'}</span>
                          </div>
                        ))}
                        {t.indexes.length > 0 && (
                          <div className="pt-1 text-[10px] opacity-65">
                            Indexes: {t.indexes.map((ix) => `${ix.name}${ix.unique ? ' (UNIQUE)' : ''}`).join(', ')}
                          </div>
                        )}
                        {t.constraints.filter((cn) => cn.type === 'FOREIGN KEY').length > 0 && (
                          <div className="text-[10px] opacity-65">
                            FKs: {t.constraints.filter((cn) => cn.type === 'FOREIGN KEY').map((cn) => cn.detail || cn.name).join('; ')}
                          </div>
                        )}
                        {t.sql && (
                          <pre className="mt-1 max-h-20 overflow-auto rounded border border-[var(--border)] bg-[var(--sidebar)] p-1 text-[9px] whitespace-pre-wrap">
                            {t.sql}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'history' && (
          <div className="space-y-2">
            <div className="rounded border border-[var(--border)] bg-[var(--background)] p-2 space-y-1.5">
              <div className="text-[10px] font-semibold">Named Saved Queries</div>
              <div className="flex gap-1">
                <input
                  type="text"
                  value={saveQueryName}
                  onChange={(e) => setSaveQueryName(e.target.value)}
                  placeholder="Save current SQL as..."
                  data-testid="db-save-query-name"
                  className="flex-1 rounded border border-[var(--border)] bg-[var(--sidebar)] px-1.5 py-0.5 text-[10px]"
                />
                <button
                  type="button"
                  disabled={!saveQueryName.trim() || !sqlText.trim()}
                  onClick={handleSaveQuerySnippet}
                  data-testid="db-save-query-btn"
                  className="rounded bg-[#0078d4] px-2 py-0.5 text-[10px] text-white disabled:opacity-40"
                >
                  Save
                </button>
              </div>
              {savedQueries.length > 0 && (
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {savedQueries.map((sq) => (
                    <div key={sq.id} className="flex items-center justify-between gap-1 rounded border border-[var(--border)] px-1.5 py-1">
                      <button
                        type="button"
                        onClick={() => { setSqlText(sq.sql); setActiveTab('query'); }}
                        className="min-w-0 flex-1 text-left truncate text-[10px] font-medium hover:underline"
                      >
                        {sq.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSavedQuery(sq.id)}
                        aria-label={`Delete saved query ${sq.name}`}
                        className="opacity-65 hover:opacity-100 text-[#f14c4c]"
                      >
                        <Codicon name="trash" className="text-[10px]" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <input
              type="search"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Search query history..."
              data-testid="db-history-search"
              className="w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[10px]"
            />
            {filteredHistory.length === 0 ? (
              <div className="text-[11px] opacity-70">
                {historySearch.trim() ? 'No history entries match this search.' : 'No query history yet.'}
              </div>
            ) : (
              filteredHistory.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => { setSqlText(h.sql); setActiveTab('query'); }}
                  className="block w-full rounded border border-[var(--border)] bg-[var(--background)] p-2 text-left hover:bg-[var(--muted)]"
                >
                  <div className="font-mono text-[10px] truncate">{h.sql}</div>
                  <div className="flex justify-between text-[10px] opacity-65 mt-0.5">
                    <span>{h.ok ? `${h.rowCount} row(s)` : 'Error'}</span>
                    <span>{h.durationMs}ms</span>
                  </div>
                </button>
              ))
            )}
          </div>
        )}

        {activeTab === 'snapshots' && (
          <div className="space-y-2">
            <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[10px] opacity-80">
              Applied migrations recorded for active database: {appliedMigrationsCount}
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={snapshotLabel}
                onChange={(e) => setSnapshotLabel(e.target.value)}
                placeholder="Snapshot label..."
                className="flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[11px]"
              />
              <button
                type="button"
                disabled={!activeDb}
                onClick={() => {
                  void defaultDatabaseManager.createSnapshot(snapshotLabel.trim() || `Snapshot ${dbState.snapshots.length + 1}`);
                  setSnapshotLabel('');
                }}
                className="rounded bg-[#0078d4] px-2.5 py-1 text-[11px] text-white disabled:opacity-40"
              >
                Save
              </button>
            </div>
            {pendingRestoreSnapId && (
              <div className="rounded border border-[#d97706] bg-[#d97706]/10 p-2 text-[11px] space-y-1">
                <div>Restore this snapshot and overwrite current database state?</div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      void defaultDatabaseManager.restoreSnapshot(pendingRestoreSnapId, { confirmed: true });
                      setPendingRestoreSnapId(null);
                    }}
                    className="rounded bg-[#d97706] px-2 py-0.5 text-white"
                  >
                    Confirm Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingRestoreSnapId(null)}
                    className="rounded border border-[var(--border)] px-2 py-0.5"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {pendingDeleteSnapId && (
              <div className="rounded border border-[#f14c4c] bg-[#f14c4c]/10 p-2 text-[11px] space-y-1">
                <div>Permanently delete this snapshot?</div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      void defaultDatabaseManager.deleteSnapshot(pendingDeleteSnapId);
                      setPendingDeleteSnapId(null);
                    }}
                    className="rounded bg-[#c72e2e] px-2 py-0.5 text-white"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDeleteSnapId(null)}
                    className="rounded border border-[var(--border)] px-2 py-0.5"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {dbState.snapshots.length === 0 ? (
              <div className="text-[11px] opacity-70">No snapshots saved for this database.</div>
            ) : (
              dbState.snapshots.map((sn) => (
                <div key={sn.id} className="rounded border border-[var(--border)] bg-[var(--background)] p-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{sn.label}</div>
                    <div className="text-[10px] opacity-65">{sn.format} | {sn.sizeBytes} B</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPendingRestoreSnapId(sn.id)}
                      className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] hover:bg-[var(--muted)]"
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDeleteSnapId(sn.id)}
                      className="rounded border border-[var(--border)] px-2 py-0.5 text-[10px] text-[#f14c4c] hover:bg-[var(--muted)]"
                      aria-label={`Delete snapshot ${sn.label}`}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {showErDiagram && activeDb && (
        <Suspense fallback={null}>
          <LazyDatabaseErDiagram
            isOpen={showErDiagram}
            onClose={() => setShowErDiagram(false)}
            schema={dbState.schema}
            databaseName={activeDb.name}
            onSelectTable={(t) => void handleBrowseTable(t)}
          />
        </Suspense>
      )}
      {showTableBuilder && activeDb && (
        <Suspense fallback={null}>
          <LazyDatabaseTableBuilderModal
            isOpen={showTableBuilder}
            onClose={() => setShowTableBuilder(false)}
            dialect={activeDb.dialect}
            schema={dbState.schema}
            onExecuteSql={async (sql, opts) => {
              if (opts.isAlter) {
                await defaultDatabaseManager.createSnapshot(`Pre-ALTER safety snapshot (${new Date().toISOString().slice(11, 19)})`).catch(() => {});
              }
              const res = await defaultDatabaseManager.execute(sql, { allowDestructive: false });
              if (!res.ok) return { ok: false, error: res.error || 'Schema operation failed.' };
              await defaultDatabaseManager.refreshSchema();
              return { ok: true };
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

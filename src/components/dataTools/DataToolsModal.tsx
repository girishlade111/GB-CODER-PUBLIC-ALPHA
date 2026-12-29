/**
 * Database, Binary, WASM, Schema & API Contract Tools Modal (Batch 04).
 *
 * Single lazy-loaded modal housing:
 * - #63  Local Database Lab (reuses existing DatabaseManager & engine adapters)
 * - #128 Binary Inspector (read-only hex/ASCII/UTF-8, offset check, search + cancel)
 * - #82  WASM Inspector (non-executing binary parser with section offsets)
 * - #127 Cross-Language Schema Desk (JSON Schema -> TypeScript & Python)
 * - #62  API Contract Diff (OpenAPI 3.x / Swagger 2.0 JSON diff + navigation)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Binary,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  FileCode2,
  GitCompare,
  Upload,
  X,
} from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';
import {
  clearErrorExperimentSession,
  DATABASE_ENGINE_ISOLATION_MATRIX,
  exportSanitizedExperimentDiff,
  getExperimentForProject,
  rollbackDatabaseExperiment,
  runExperimentQuery,
  startDatabaseExperiment,
  type RowDiffSummary,
} from '../../services/dataTools/databaseLab';
import {
  computeBinarySha256Hex,
  computeCrc32Hex,
  decodeProjectBinaryContent,
  detectFileSignature,
  formatBytesSliceForCopy,
  formatHexPage,
  inspectValueAtOffset,
  parseByteSearchPattern,
  parseOffsetInput,
  searchBytePattern,
} from '../../services/dataTools/binaryInspector';
import {
  exportWasmMetadataJson,
  inspectWasmBinary,
  type WasmInspectResult,
} from '../../services/dataTools/wasmInspector';
import {
  convertJsonSchema,
  DEFAULT_SCHEMA_MAPPINGS,
  generateSampleJsonFromSchema,
  type SchemaMappingConfig,
} from '../../services/dataTools/schemaDesk';
import {
  diffApiContracts,
  formatApiDiffReportJson,
} from '../../services/dataTools/apiContractDiff';

export type DataToolsTab = 'dblab' | 'binary' | 'wasm' | 'schema' | 'apidiff';

export interface DataToolsModalProps {
  isOpen: boolean;
  initialTab?: DataToolsTab;
  projectId: string;
  projectName: string;
  projectFiles: ProjectFile[];
  onCreateOrUpdateFile: (path: string, content: string) => boolean;
  onNavigateToLocation: (filePath: string, line?: number, column?: number) => void;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

const TAB_ITEMS: Array<{ id: DataToolsTab; label: string; icon: React.ReactNode }> = [
  { id: 'dblab', label: 'DB Lab #63', icon: <Database className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'binary', label: 'Binary #128', icon: <Binary className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'wasm', label: 'WASM #82', icon: <Cpu className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'schema', label: 'Schema Desk #127', icon: <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'apidiff', label: 'API Diff #62', icon: <GitCompare className="h-3.5 w-3.5" aria-hidden="true" /> },
];

export const DataToolsModal: React.FC<DataToolsModalProps> = ({
  isOpen,
  initialTab = 'dblab',
  projectId,
  projectName,
  projectFiles,
  onCreateOrUpdateFile,
  onNavigateToLocation,
  onClose,
  onRestoreFocus,
}) => {
  const isGuest = isGuestProjectId(projectId);
  const [activeTab, setActiveTab] = useState<DataToolsTab>(initialTab);
  const [banner, setBanner] = useState<{ tone: 'info' | 'ok' | 'err'; text: string } | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const closeAndRestore = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => onRestoreFocus?.());
  }, [onClose, onRestoreFocus]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      window.requestAnimationFrame(() => closeBtnRef.current?.focus());
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        closeAndRestore();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, closeAndRestore]);

  /* ---------------- #63 Local Database Lab ---------------- */
  const [dbTable, setDbTable] = useState('items');
  const [dbSql, setDbSql] = useState("UPDATE items SET name = 'Experiment' WHERE id = 1;");
  const [dbDiff, setDbDiff] = useState<RowDiffSummary | null>(null);
  const [dbExpTick, setDbExpTick] = useState(0);
  const dbExperiment = useMemo(() => {
    void dbExpTick;
    return getExperimentForProject(projectId);
  }, [projectId, dbExpTick]);

  const handleStartDbExperiment = useCallback(async () => {
    try {
      const { defaultDatabaseManager } = await import('../../services/database/databaseManager');
      const state = defaultDatabaseManager.getState();
      const adapter = defaultDatabaseManager.getActiveAdapter();
      if (!adapter || !state.activeDatabaseId || !state.activeEngineId) {
        setBanner({ tone: 'info', text: 'Open a project database in Database Studio first, then start an isolated experiment here.' });
        return;
      }
      const res = await startDatabaseExperiment({
        projectId,
        ownerProjectId: state.projectId ?? '',
        databaseId: state.activeDatabaseId,
        engineId: state.activeEngineId,
        tableName: dbTable.trim() || 'items',
        adapter,
      });
      setDbExpTick((n) => n + 1);
      if (!res.ok) {
        setBanner({ tone: 'err', text: res.error ?? 'Failed to start experiment.' });
        return;
      }
      setBanner({ tone: 'ok', text: `Started isolated transaction experiment on "${dbTable}". Original records snapshotted.` });
    } catch (err) {
      setBanner({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  }, [projectId, dbTable]);

  const handleRunDbExperimentSql = useCallback(async () => {
    const { defaultDatabaseManager } = await import('../../services/database/databaseManager');
    const adapter = defaultDatabaseManager.getActiveAdapter();
    const state = defaultDatabaseManager.getState();
    if (!adapter) {
      setBanner({ tone: 'err', text: 'No active database adapter available.' });
      return;
    }
    const tableInfo = state.schema?.tables.find((t) => t.name === (dbExperiment?.tableName ?? dbTable.trim()));
    const pkCols = tableInfo?.columns.filter((c) => c.primaryKey).map((c) => c.name);
    const res = await runExperimentQuery({
      projectId,
      databaseId: state.activeDatabaseId ?? undefined,
      primaryKeyCols: pkCols && pkCols.length > 0 ? pkCols : undefined,
      adapter,
      sql: dbSql,
    });
    setDbExpTick((n) => n + 1);
    if (res.diff) setDbDiff(res.diff);
    setBanner({
      tone: res.ok ? 'ok' : 'err',
      text: res.ok ? 'Experiment query executed inside uncommitted transaction.' : (res.error ?? 'Query failed.'),
    });
  }, [projectId, dbSql, dbExperiment?.tableName, dbTable]);

  const handleRollbackDbExperiment = useCallback(async () => {
    const { defaultDatabaseManager } = await import('../../services/database/databaseManager');
    const adapter = defaultDatabaseManager.getActiveAdapter();
    const state = defaultDatabaseManager.getState();
    if (!adapter) return;
    const tableInfo = state.schema?.tables.find((t) => t.name === (dbExperiment?.tableName ?? dbTable.trim()));
    const pkCols = tableInfo?.columns.filter((c) => c.primaryKey).map((c) => c.name);
    const res = await rollbackDatabaseExperiment({
      projectId,
      databaseId: state.activeDatabaseId ?? undefined,
      primaryKeyCols: pkCols && pkCols.length > 0 ? pkCols : undefined,
      adapter,
    });
    setDbExpTick((n) => n + 1);
    if (res.diff) setDbDiff(res.diff);
    setBanner({
      tone: res.ok ? 'ok' : 'err',
      text: res.ok ? 'Rolled back experiment. Original records verified identical.' : (res.error ?? 'Rollback mismatch.'),
    });
  }, [projectId, dbExperiment?.tableName, dbTable]);

  const handleClearErrorExperiment = useCallback(() => {
    const cleared = clearErrorExperimentSession(projectId);
    setDbExpTick((n) => n + 1);
    if (cleared) {
      setBanner({ tone: 'info', text: 'Cleared stale error experiment session. Reopen the database to verify clean persisted state.' });
    }
  }, [projectId]);

  /* ---------------- #128 Binary Inspector ---------------- */
  const [binFilePath, setBinFilePath] = useState(projectFiles[0]?.path ?? '');
  const [binImportedBytes, setBinImportedBytes] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [binOffsetInput, setBinOffsetInput] = useState('0');
  const [binAppliedOffset, setBinAppliedOffset] = useState(0);
  const [binBytesPerRow, setBinBytesPerRow] = useState<8 | 16 | 32>(16);
  const [binLittleEndian, setBinLittleEndian] = useState(true);
  const [binCopyFormat, setBinCopyFormat] = useState<'hex' | 'ascii' | 'c-array' | 'base64'>('hex');
  const [binSearchQuery, setBinSearchQuery] = useState('');
  const [binSearchMode, setBinSearchMode] = useState<'hex' | 'ascii'>('hex');
  const [binSearchMatches, setBinSearchMatches] = useState<number[]>([]);
  const [binSearchIndex, setBinSearchIndex] = useState(0);
  const [binSearchError, setBinSearchError] = useState<string | null>(null);
  const [binSha256, setBinSha256] = useState<string | null>(null);
  const binAbortRef = useRef<AbortController | null>(null);
  const binFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      binAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (binFilePath && !projectFiles.some((pf) => pf.path === binFilePath)) {
      setBinFilePath(projectFiles[0]?.path ?? '');
    }
  }, [isOpen, projectFiles, binFilePath]);

  const binBytes = useMemo(() => {
    if (binImportedBytes) return binImportedBytes.bytes;
    const f = projectFiles.find((pf) => pf.path === binFilePath);
    return f ? decodeProjectBinaryContent(f.content, f.encoding) : new Uint8Array(0);
  }, [binImportedBytes, projectFiles, binFilePath]);

  const binSignature = useMemo(() => detectFileSignature(binBytes), [binBytes]);
  const binCrc32 = useMemo(() => computeCrc32Hex(binBytes), [binBytes]);
  const binValueAtOffset = useMemo(
    () => inspectValueAtOffset(binBytes, binAppliedOffset, binLittleEndian),
    [binBytes, binAppliedOffset, binLittleEndian],
  );

  useEffect(() => {
    let active = true;
    if (!isOpen || activeTab !== 'binary' || binBytes.byteLength === 0) {
      setBinSha256(null);
      return;
    }
    void computeBinarySha256Hex(binBytes)
      .then((hash) => { if (active) setBinSha256(hash); })
      .catch(() => { if (active) setBinSha256(null); });
    return () => { active = false; };
  }, [isOpen, activeTab, binBytes]);

  const pageSize = binBytesPerRow * 16;
  const hexPage = useMemo(
    () => formatHexPage(binBytes, binAppliedOffset, pageSize, binBytesPerRow),
    [binBytes, binAppliedOffset, pageSize, binBytesPerRow],
  );

  const handleBinSearch = useCallback(() => {
    binAbortRef.current?.abort();
    const ctrl = new AbortController();
    binAbortRef.current = ctrl;
    setBinSearchError(null);
    const parsed = parseByteSearchPattern(binSearchQuery, binSearchMode);
    if (!parsed.ok || !parsed.pattern) {
      setBinSearchError(parsed.error ?? 'Invalid pattern.');
      setBinSearchMatches([]);
      setBinSearchIndex(0);
      return;
    }
    const res = searchBytePattern(binBytes, parsed.pattern, { maxMatches: 100, timeLimitMs: 750, signal: ctrl.signal });
    if (!res.ok) setBinSearchError(res.error ?? 'Search stopped.');
    setBinSearchMatches(res.matches);
    setBinSearchIndex(0);
  }, [binSearchQuery, binSearchMode, binBytes]);

  /* ---------------- #82 WASM Inspector ---------------- */
  const wasmCandidates = useMemo(() => projectFiles.filter((f) => /\.wasm$/i.test(f.path)), [projectFiles]);
  const [wasmFilePath, setWasmFilePath] = useState(wasmCandidates[0]?.path ?? '');
  const [wasmImported, setWasmImported] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [wasmFilter, setWasmFilter] = useState('');
  const wasmInputRef = useRef<HTMLInputElement>(null);

  const wasmBytes = useMemo(() => {
    if (wasmImported) return wasmImported.bytes;
    const f = wasmCandidates.find((c) => c.path === wasmFilePath);
    return f ? decodeProjectBinaryContent(f.content, f.encoding) : null;
  }, [wasmImported, wasmCandidates, wasmFilePath]);

  const wasmResult: WasmInspectResult | null = useMemo(() => {
    if (!wasmBytes) return null;
    return inspectWasmBinary(wasmBytes);
  }, [wasmBytes]);

  const filteredWasmImports = useMemo(() => {
    if (!wasmResult?.ok) return [];
    const q = wasmFilter.trim().toLowerCase();
    return wasmResult.imports.filter((imp) => !q || `${imp.module}.${imp.name}`.toLowerCase().includes(q) || imp.kind.toLowerCase().includes(q));
  }, [wasmResult, wasmFilter]);

  const filteredWasmExports = useMemo(() => {
    if (!wasmResult?.ok) return [];
    const q = wasmFilter.trim().toLowerCase();
    return wasmResult.exports.filter((exp) => !q || exp.name.toLowerCase().includes(q) || exp.kind.toLowerCase().includes(q));
  }, [wasmResult, wasmFilter]);

  /* ---------------- #127 Cross-Language Schema Desk ---------------- */
  const jsonFiles = useMemo(() => projectFiles.filter((f) => /\.json$/i.test(f.path)), [projectFiles]);
  const [schemaPath, setSchemaPath] = useState(jsonFiles.find((f) => /schema/i.test(f.path))?.path ?? jsonFiles[0]?.path ?? '');
  const [schemaInlineText, setSchemaInlineText] = useState<string | null>(null);
  const [schemaRootOverride, setSchemaRootOverride] = useState('');
  const [schemaCfg, setSchemaCfg] = useState<SchemaMappingConfig>(DEFAULT_SCHEMA_MAPPINGS);
  const [schemaTargetFile, setSchemaTargetFile] = useState('generated/schema.types.ts');
  const [schemaTargetLang, setSchemaTargetLang] = useState<'ts' | 'py'>('ts');
  const [schemaShowAllWarnings, setSchemaShowAllWarnings] = useState(false);
  const [schemaPendingOverwrite, setSchemaPendingOverwrite] = useState(false);
  const [schemaSampleOutput, setSchemaSampleOutput] = useState<{ json: string; note: string } | null>(null);

  const schemaContent = useMemo(
    () => schemaInlineText ?? (projectFiles.find((f) => f.path === schemaPath)?.content ?? ''),
    [schemaInlineText, projectFiles, schemaPath],
  );
  const schemaOut = useMemo(
    () => (schemaContent.trim() ? convertJsonSchema(schemaContent, schemaCfg, schemaRootOverride.trim() || undefined) : null),
    [schemaContent, schemaCfg, schemaRootOverride],
  );

  const validateTargetPath = (rawPath: string): string | null => {
    const clean = rawPath.trim().replace(/\\/g, '/');
    if (!clean) return 'Destination path cannot be empty.';
    let hasControl = false;
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
    if (clean.startsWith('/') || clean.includes('..') || hasControl) {
      return 'Invalid destination path: relative path without ".." or control characters required.';
    }
    return null;
  };

  /* ---------------- #62 API Contract Diff ---------------- */
  const [apiBeforePath, setApiBeforePath] = useState(jsonFiles[0]?.path ?? '');
  const [apiAfterPath, setApiAfterPath] = useState(jsonFiles[1]?.path ?? jsonFiles[0]?.path ?? '');
  const [apiPathFilter, setApiPathFilter] = useState('');
  const [apiSeverityFilter, setApiSeverityFilter] = useState<'all' | 'breaking' | 'non-breaking' | 'uncertain'>('all');
  const [apiMethodFilter, setApiMethodFilter] = useState<string>('ALL');
  const [apiExpandedId, setApiExpandedId] = useState<string | null>(null);

  const apiDiff = useMemo(() => {
    const b = projectFiles.find((f) => f.path === apiBeforePath)?.content ?? '';
    const a = projectFiles.find((f) => f.path === apiAfterPath)?.content ?? '';
    if (!b.trim() || !a.trim()) return null;
    return diffApiContracts(b, a);
  }, [projectFiles, apiBeforePath, apiAfterPath]);

  const filteredApiChanges = useMemo(() => {
    if (!apiDiff?.ok) return [];
    const q = apiPathFilter.trim().toLowerCase();
    return apiDiff.changes.filter((c) => {
      if (apiSeverityFilter !== 'all' && c.severity !== apiSeverityFilter) return false;
      if (apiMethodFilter !== 'ALL' && c.method !== apiMethodFilter) return false;
      if (q && !c.path.toLowerCase().includes(q) && !c.message.toLowerCase().includes(q) && !(c.fieldName ?? '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [apiDiff, apiPathFilter, apiSeverityFilter, apiMethodFilter]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Data and Binary Tools"
      data-testid="data-tools-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-stroke-dark bg-product text-content-primary shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-stroke-dark bg-card px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-content-primary">Data, Binary &amp; Contract Tools</h2>
              <VscBadge tone={isGuest ? 'warning' : 'accent'}>
                {isGuest ? 'GUEST MEMORY ONLY' : 'LOCAL CLIENT-SIDE'}
              </VscBadge>
            </div>
            <p className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {projectName} | Isolated DB experiments, binary/WASM inspection, schema generation, and API diff.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={closeAndRestore}
            aria-label="Close Data Tools"
            data-testid="dt-close-btn"
            className="rounded p-1.5 text-content-secondary hover:bg-muted hover:text-content-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div
          role="tablist"
          aria-label="Data and binary tool sections"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-stroke-dark bg-card/60 px-3 py-2"
        >
          {TAB_ITEMS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`dt-tab-${tab.id}`}
                onClick={() => {
                  setActiveTab(tab.id);
                  setBanner(null);
                }}
                className={`flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-[#0078d4] text-white'
                    : 'text-content-secondary hover:bg-muted hover:text-content-primary'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {banner && (
          <div
            data-testid="dt-status-banner"
            className={`mx-4 mt-3 flex items-center gap-2 rounded border px-3 py-2 text-xs ${
              banner.tone === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : banner.tone === 'err'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  : 'border-sky-500/40 bg-sky-500/10 text-sky-300'
            }`}
          >
            {banner.tone === 'ok' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
          {/* ---------------- #63 LOCAL DATABASE LAB ---------------- */}
          {activeTab === 'dblab' && (
            <div role="tabpanel" aria-label="Local Database Lab" className="space-y-4">
              <div className="rounded border border-stroke-dark bg-card/40 p-3">
                <div className="mb-2 font-semibold">Engine-Level Read-Only &amp; Rollback Capabilities</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {Object.values(DATABASE_ENGINE_ISOLATION_MATRIX).map((cap) => (
                    <div key={cap.engineId} className="rounded border border-stroke-dark bg-product/70 p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <code className="font-semibold text-sky-300">{cap.engineId}</code>
                        <VscBadge tone={cap.nativeReadOnlyEnforcement === 'supported' ? 'success' : 'warning'}>
                          {cap.nativeReadOnlyEnforcement === 'supported' ? 'NATIVE RO' : 'SYNTACTIC ONLY'}
                        </VscBadge>
                      </div>
                      <p className="text-content-secondary">{cap.readOnlyMechanism}</p>
                      <p className="text-[11px] text-content-secondary">{cap.isolationStrategy}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded border border-stroke-dark bg-card/40 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">Experiment Controls</span>
                    {dbExperiment && (
                      <VscBadge tone={dbExperiment.status === 'active' ? 'warning' : 'danger'} testId="dt-db-status-badge">
                        {dbExperiment.status === 'active'
                          ? `ACTIVE TX (${dbExperiment.engineId})`
                          : `ERROR STATE (${dbExperiment.engineId})`}
                      </VscBadge>
                    )}
                  </div>
                  {dbExperiment?.status === 'error' && (
                    <VscButton variant="secondary" size="sm" onClick={handleClearErrorExperiment}>
                      Clear Stale Session
                    </VscButton>
                  )}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="min-w-[160px]">
                    <span className="mb-1 block text-content-secondary">Table to Snapshot &amp; Diff</span>
                    <input
                      type="text"
                      value={dbTable}
                      onChange={(ev) => setDbTable(ev.target.value)}
                      className="w-full rounded border border-stroke-dark bg-product px-2 py-1.5 text-xs"
                    />
                  </label>
                  <VscButton variant="primary" size="sm" data-testid="dt-db-start-btn" onClick={() => void handleStartDbExperiment()}>
                    Start Isolated Experiment
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    disabled={!dbExperiment}
                    data-testid="dt-db-rollback-btn"
                    onClick={() => void handleRollbackDbExperiment()}
                  >
                    Rollback &amp; Verify Original
                  </VscButton>
                </div>

                {dbExperiment && dbExperiment.status === 'active' && (
                  <>
                    <label className="block">
                      <span className="mb-1 block text-content-secondary">Experiment SQL (COMMIT / session escapes blocked)</span>
                      <textarea
                        value={dbSql}
                        onChange={(ev) => setDbSql(ev.target.value)}
                        rows={3}
                        className="w-full rounded border border-stroke-dark bg-product p-2 font-mono text-xs"
                      />
                    </label>
                    <VscButton variant="primary" size="sm" onClick={() => void handleRunDbExperimentSql()}>
                      Run Inside Experiment
                    </VscButton>
                  </>
                )}

                {dbExperiment && dbExperiment.history.length > 0 && (
                  <div className="rounded border border-stroke-dark bg-product/60 p-2 space-y-1">
                    <div className="text-[11px] font-semibold">Experiment History ({dbExperiment.history.length})</div>
                    <ul className="max-h-28 overflow-y-auto space-y-1 font-mono text-[11px]">
                      {dbExperiment.history.slice(0, 20).map((h, idx) => (
                        <li key={idx} className={h.ok ? 'text-emerald-300' : 'text-rose-300'}>
                          [{h.ok ? 'OK' : 'ERR'}] {h.sql.slice(0, 100)} {h.error ? `| ${h.error}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {dbDiff && (
                  <div className="rounded border border-stroke-dark bg-product/70 p-2.5 space-y-2" data-testid="dt-db-diff">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Table <code>{dbDiff.tableName}</code>: before={dbDiff.beforeCount}, after={dbDiff.afterCount}, added={dbDiff.addedRows.length}, removed={dbDiff.removedRows.length}
                        {dbDiff.modifiedRows ? `, modified=${dbDiff.modifiedRows.length}` : ''}, changed={dbDiff.changedCount}, identical={String(dbDiff.identical)}
                      </span>
                      <VscButton
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          const text = exportSanitizedExperimentDiff(dbDiff);
                          const blob = new Blob([text], { type: 'application/json' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `db-lab-diff-${dbDiff.tableName}.json`;
                          a.click();
                          URL.revokeObjectURL(url);
                          setBanner({ tone: 'ok', text: 'Exported sanitized experiment diff JSON.' });
                        }}
                      >
                        Export Diff JSON
                      </VscButton>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ---------------- #128 BINARY INSPECTOR ---------------- */}
          {activeTab === 'binary' && (
            <div role="tabpanel" aria-label="Binary Inspector" className="space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[200px] flex-1">
                  <VscSelect
                    label="Project File (Read-Only)"
                    value={binFilePath}
                    onChange={(v) => {
                      setBinImportedBytes(null);
                      setBinFilePath(v);
                      setBinAppliedOffset(0);
                      setBinOffsetInput('0');
                    }}
                    ariaLabel="Select binary file"
                    testId="dt-bin-file-select"
                    options={projectFiles.map((f) => ({ value: f.path, label: f.path }))}
                  />
                </div>
                <input
                  ref={binFileInputRef}
                  type="file"
                  className="sr-only"
                  data-testid="dt-bin-import-input"
                  onChange={async (ev) => {
                    const f = ev.target.files?.[0];
                    ev.target.value = '';
                    if (!f) return;
                    const buf = await f.arrayBuffer();
                    setBinImportedBytes({ name: f.name, bytes: new Uint8Array(buf) });
                    setBinAppliedOffset(0);
                    setBinOffsetInput('0');
                    setBinSearchMatches([]);
                  }}
                />
                <VscButton variant="secondary" size="sm" icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />} onClick={() => binFileInputRef.current?.click()}>
                  Import Local Binary
                </VscButton>
                <VscBadge tone="neutral" testId="dt-bin-size-badge">Bytes: {binBytes.byteLength}</VscBadge>
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded border border-stroke-dark bg-card/40 px-2.5 py-1.5 text-[11px]">
                <span><strong>Signature:</strong> {binSignature.format} ({binSignature.confidence})</span>
                <span className="text-content-secondary">| CRC32: <code>{binCrc32}</code></span>
                {binSha256 && <span className="text-content-secondary truncate max-w-[260px]" title={binSha256}>| SHA-256: <code>{binSha256.slice(0, 16)}...</code></span>}
                <span className="text-content-secondary">({binSignature.note})</span>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <label className="w-32">
                  <span className="mb-1 block text-content-secondary">Offset (dec or 0x)</span>
                  <input
                    type="text"
                    value={binOffsetInput}
                    onChange={(ev) => setBinOffsetInput(ev.target.value)}
                    data-testid="dt-bin-offset-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs font-mono"
                  />
                </label>
                <VscButton
                  variant="secondary"
                  size="sm"
                  data-testid="dt-bin-jump-btn"
                  onClick={() => setBinAppliedOffset(parseOffsetInput(binOffsetInput))}
                >
                  Jump
                </VscButton>
                <div className="w-24">
                  <VscSelect
                    label="Bytes/Row"
                    value={String(binBytesPerRow)}
                    onChange={(v) => setBinBytesPerRow((Number(v) as 8 | 16 | 32) || 16)}
                    ariaLabel="Bytes per row"
                    options={[
                      { value: '8', label: '8 / row' },
                      { value: '16', label: '16 / row' },
                      { value: '32', label: '32 / row' },
                    ]}
                  />
                </div>
                <VscButton
                  variant="secondary"
                  size="sm"
                  disabled={binAppliedOffset <= 0}
                  onClick={() => {
                    const next = Math.max(0, binAppliedOffset - pageSize);
                    setBinAppliedOffset(next);
                    setBinOffsetInput(String(next));
                  }}
                >
                  Prev
                </VscButton>
                <VscButton
                  variant="secondary"
                  size="sm"
                  disabled={binAppliedOffset + pageSize >= binBytes.byteLength}
                  onClick={() => {
                    const next = Math.min(Math.max(0, binBytes.byteLength - 1), binAppliedOffset + pageSize);
                    setBinAppliedOffset(next);
                    setBinOffsetInput(String(next));
                  }}
                >
                  Next
                </VscButton>
                <label className="min-w-[140px] flex-1">
                  <span className="mb-1 block text-content-secondary">Search Pattern</span>
                  <input
                    type="text"
                    value={binSearchQuery}
                    onChange={(ev) => setBinSearchQuery(ev.target.value)}
                    placeholder={binSearchMode === 'hex' ? '00 61 73 6d' : 'hello'}
                    data-testid="dt-bin-search-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                  />
                </label>
                <div className="w-24">
                  <VscSelect
                    label="Mode"
                    value={binSearchMode}
                    onChange={(v) => setBinSearchMode(v as 'hex' | 'ascii')}
                    ariaLabel="Search mode"
                    testId="dt-bin-search-mode"
                    options={[
                      { value: 'hex', label: 'Hex' },
                      { value: 'ascii', label: 'ASCII' },
                    ]}
                  />
                </div>
                <VscButton variant="primary" size="sm" data-testid="dt-bin-search-btn" onClick={handleBinSearch}>Search</VscButton>
                <VscButton variant="secondary" size="sm" onClick={() => binAbortRef.current?.abort()}>Cancel</VscButton>
                <div className="w-24">
                  <VscSelect
                    label="Copy As"
                    value={binCopyFormat}
                    onChange={(v) => setBinCopyFormat(v as 'hex' | 'ascii' | 'c-array' | 'base64')}
                    ariaLabel="Copy byte format"
                    options={[
                      { value: 'hex', label: 'Hex' },
                      { value: 'ascii', label: 'ASCII' },
                      { value: 'c-array', label: 'C Array' },
                      { value: 'base64', label: 'Base64' },
                    ]}
                  />
                </div>
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const txt = formatBytesSliceForCopy(binBytes, hexPage.pageStart, hexPage.pageEnd, binCopyFormat);
                    void navigator.clipboard?.writeText(txt).catch(() => {});
                    setBanner({ tone: 'ok', text: `Copied ${hexPage.pageEnd - hexPage.pageStart} byte(s) as ${binCopyFormat}.` });
                  }}
                >
                  Copy Page
                </VscButton>
              </div>

              {binSearchError && <p className="text-rose-300" data-testid="dt-bin-search-error">{binSearchError}</p>}
              {binSearchMatches.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="dt-bin-matches">
                  <span className="text-content-secondary">Matches ({binSearchIndex + 1}/{binSearchMatches.length}):</span>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const idx = (binSearchIndex - 1 + binSearchMatches.length) % binSearchMatches.length;
                      setBinSearchIndex(idx);
                      const off = binSearchMatches[idx];
                      setBinOffsetInput(String(off));
                      setBinAppliedOffset(off);
                    }}
                  >
                    Prev Hit
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const idx = (binSearchIndex + 1) % binSearchMatches.length;
                      setBinSearchIndex(idx);
                      const off = binSearchMatches[idx];
                      setBinOffsetInput(String(off));
                      setBinAppliedOffset(off);
                    }}
                  >
                    Next Hit
                  </VscButton>
                  {binSearchMatches.slice(0, 12).map((off, i) => (
                    <button
                      key={off}
                      type="button"
                      onClick={() => { setBinSearchIndex(i); setBinOffsetInput(String(off)); setBinAppliedOffset(off); }}
                      className={`rounded border border-stroke-dark bg-card px-1.5 py-0.5 font-mono text-sky-300 hover:bg-muted ${i === binSearchIndex ? 'font-bold underline' : ''}`}
                    >
                      0x{off.toString(16)}
                    </button>
                  ))}
                </div>
              )}

              {!hexPage.ok ? (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200" data-testid="dt-bin-error">
                  {hexPage.error}
                </div>
              ) : (
                <div className="space-y-2">
                  <pre
                    className="max-h-60 overflow-auto rounded border border-stroke-dark bg-card/50 p-3 font-mono text-[11px] leading-5"
                    data-testid="dt-bin-hex-view"
                  >
                    {hexPage.rows.map((r) => (
                      <div key={r.offset}>
                        <span className="text-sky-300">{r.offsetHex}</span>
                        {'  '}
                        <span>{r.hexBytes.join(' ').padEnd(binBytesPerRow * 3 - 1, ' ')}</span>
                        {'  |'}
                        <span className="text-emerald-300">{r.ascii}</span>
                        {'|'}
                      </div>
                    ))}
                  </pre>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded border border-stroke-dark bg-card/40 p-2 font-mono text-[11px] space-y-1">
                      <div className="flex items-center justify-between font-sans">
                        <span className="font-semibold">Data Inspector @ 0x{Math.max(0, binAppliedOffset).toString(16)}</span>
                        <button
                          type="button"
                          onClick={() => setBinLittleEndian((v) => !v)}
                          className="rounded border border-stroke-dark px-1.5 py-0.5 text-[10px] hover:bg-muted"
                        >
                          {binLittleEndian ? 'Little-Endian' : 'Big-Endian'}
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                        <span>u8: {binValueAtOffset.u8 ?? 'n/a'}</span>
                        <span>i8: {binValueAtOffset.i8 ?? 'n/a'}</span>
                        <span>u16: {binValueAtOffset.u16 ?? 'n/a'}</span>
                        <span>i16: {binValueAtOffset.i16 ?? 'n/a'}</span>
                        <span>u32: {binValueAtOffset.u32 ?? 'n/a'}</span>
                        <span>i32: {binValueAtOffset.i32 ?? 'n/a'}</span>
                        <span>f32: {binValueAtOffset.f32 !== null ? binValueAtOffset.f32.toPrecision(6) : 'n/a'}</span>
                        <span>f64: {binValueAtOffset.f64 !== null ? binValueAtOffset.f64.toPrecision(6) : 'n/a'}</span>
                      </div>
                    </div>
                    <div className="rounded border border-stroke-dark bg-card/40 p-2 text-[11px]">
                      <div className="mb-1 font-semibold">UTF-8 Preview (bytes {hexPage.pageStart} to {hexPage.pageEnd})</div>
                      <pre className="max-h-20 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] text-content-secondary">
                        {hexPage.utf8Preview || '(empty)'}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ---------------- #82 WASM INSPECTOR ---------------- */}
          {activeTab === 'wasm' && (
            <div role="tabpanel" aria-label="WASM Inspector" className="space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[220px] flex-1">
                  <VscSelect
                    label="Project .wasm File (Non-Executing)"
                    value={wasmFilePath}
                    onChange={(v) => { setWasmImported(null); setWasmFilePath(v); }}
                    ariaLabel="Select WASM file"
                    testId="dt-wasm-file-select"
                    options={wasmCandidates.length > 0 ? wasmCandidates.map((w) => ({ value: w.path, label: w.path })) : [{ value: '', label: 'No .wasm files in project — import below' }]}
                  />
                </div>
                <input
                  ref={wasmInputRef}
                  type="file"
                  accept=".wasm,application/wasm"
                  className="sr-only"
                  data-testid="dt-wasm-import-input"
                  onChange={async (ev) => {
                    const f = ev.target.files?.[0];
                    ev.target.value = '';
                    if (!f) return;
                    setWasmImported({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
                  }}
                />
                <VscButton variant="secondary" size="sm" icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />} onClick={() => wasmInputRef.current?.click()}>
                  Import Local .wasm
                </VscButton>
                {wasmResult && (
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const json = exportWasmMetadataJson(wasmResult);
                      const blob = new Blob([json], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'wasm-inspection-report.json';
                      a.click();
                      URL.revokeObjectURL(url);
                      setBanner({ tone: 'ok', text: 'Exported WASM structural metadata JSON.' });
                    }}
                  >
                    Export JSON
                  </VscButton>
                )}
              </div>

              {wasmResult && !wasmResult.ok && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200" data-testid="dt-wasm-error">
                  {wasmResult.error}
                </div>
              )}

              {wasmResult && wasmResult.ok && (
                <div className="space-y-3" data-testid="dt-wasm-result">
                  <div className="flex flex-wrap gap-2">
                    <VscBadge tone="success">WASM v{wasmResult.version}</VscBadge>
                    <VscBadge tone="neutral">Bytes: {wasmResult.byteLength}</VscBadge>
                    <VscBadge tone="accent">Sections: {wasmResult.sections.length}</VscBadge>
                    <VscBadge tone="neutral">Types: {wasmResult.typeCount}</VscBadge>
                    <VscBadge tone="neutral">Imports: {wasmResult.imports.length}</VscBadge>
                    <VscBadge tone="neutral">Exports: {wasmResult.exports.length}</VscBadge>
                    <VscBadge tone="neutral">Functions: {wasmResult.functionCount}</VscBadge>
                    {wasmResult.globals.length > 0 && <VscBadge tone="neutral">Globals: {wasmResult.globals.length}</VscBadge>}
                    {wasmResult.startFunctionIndex !== undefined && (
                      <VscBadge tone="warning">Start Func: #{wasmResult.startFunctionIndex} (not executed)</VscBadge>
                    )}
                  </div>

                  {wasmResult.warnings.length > 0 && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-200 text-[11px]">
                      <strong>Warnings:</strong> {wasmResult.warnings.join(' | ')}
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded border border-stroke-dark bg-card/40 p-2.5 space-y-2">
                      <div className="font-semibold">Sections (click offset to open in Binary Inspector)</div>
                      <ul className="space-y-1 font-mono text-[11px]">
                        {wasmResult.sections.map((s, i) => (
                          <li key={i} className="space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  if (wasmBytes) {
                                    setBinImportedBytes({ name: wasmImported?.name || wasmFilePath || 'module.wasm', bytes: wasmBytes });
                                    setBinOffsetInput(String(s.offset));
                                    setBinAppliedOffset(s.offset);
                                    setActiveTab('binary');
                                  }
                                }}
                                className="text-left text-sky-300 hover:underline"
                              >
                                0x{s.offset.toString(16).padStart(4, '0')} {s.name}
                                {s.customName ? ` (${s.customName})` : ''}
                              </button>
                              <span className="text-content-secondary">{s.size}B ({s.percentOfFile}%)</span>
                            </div>
                            <div className="h-1 w-full rounded bg-product overflow-hidden">
                              <div className="h-full bg-[#0078d4]" style={{ width: `${Math.min(100, s.percentOfFile)}%` }} />
                            </div>
                          </li>
                        ))}
                      </ul>
                      {wasmResult.types.length > 0 && (
                        <div className="pt-2 border-t border-stroke-dark">
                          <div className="mb-1 font-sans font-semibold">Function Signatures ({wasmResult.types.length})</div>
                          <div className="max-h-24 overflow-y-auto space-y-0.5 font-mono text-[10px] text-content-secondary">
                            {wasmResult.types.slice(0, 40).map((t) => (
                              <div key={t.index}>#{t.index}: {t.signature}</div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="rounded border border-stroke-dark bg-card/40 p-2.5 space-y-2">
                      <input
                        type="search"
                        value={wasmFilter}
                        onChange={(ev) => setWasmFilter(ev.target.value)}
                        placeholder="Filter imports/exports..."
                        className="w-full rounded border border-stroke-dark bg-product px-2 py-1 text-[11px]"
                      />
                      <div>
                        <div className="mb-1 font-semibold">Imports ({filteredWasmImports.length}/{wasmResult.imports.length})</div>
                        <div className="max-h-28 overflow-y-auto space-y-0.5">
                          {filteredWasmImports.map((imp, i) => (
                            <div key={i} className="font-mono text-[11px] text-amber-300">
                              {imp.module}.{imp.name} ({imp.kind}{imp.signature ? `: ${imp.signature}` : ''} @ 0x{imp.offset.toString(16)})
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="mb-1 font-semibold">Exports ({filteredWasmExports.length}/{wasmResult.exports.length})</div>
                        <div className="max-h-28 overflow-y-auto space-y-0.5">
                          {filteredWasmExports.map((exp, i) => (
                            <div key={i} className="font-mono text-[11px] text-emerald-300">
                              {exp.name} ({exp.kind} #{exp.index}{exp.signature ? `: ${exp.signature}` : ''} @ 0x{exp.offset.toString(16)})
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ---------------- #127 CROSS-LANGUAGE SCHEMA DESK ---------------- */}
          {activeTab === 'schema' && (
            <div role="tabpanel" aria-label="Cross-Language Schema Desk" className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <VscSelect
                  label="JSON Schema File"
                  value={schemaPath}
                  onChange={(v) => {
                    setSchemaPath(v);
                    setSchemaInlineText(null);
                    setSchemaSampleOutput(null);
                  }}
                  ariaLabel="Select JSON schema"
                  testId="dt-schema-select"
                  options={jsonFiles.map((f) => ({ value: f.path, label: f.path }))}
                />
                <label className="block">
                  <span className="mb-1 block text-content-secondary">Root Type Name</span>
                  <input
                    type="text"
                    value={schemaRootOverride}
                    onChange={(ev) => setSchemaRootOverride(ev.target.value)}
                    placeholder="Auto from title"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                  />
                </label>
                <VscSelect
                  label="TS Integer Mapping"
                  value={schemaCfg.integerTsType}
                  onChange={(v) => setSchemaCfg((c) => ({ ...c, integerTsType: v as 'number' | 'bigint' }))}
                  ariaLabel="Integer mapping"
                  testId="dt-schema-int-map"
                  options={[
                    { value: 'number', label: 'number (lossy >2^53)' },
                    { value: 'bigint', label: 'bigint' },
                  ]}
                />
                <VscSelect
                  label="Python Optional Style"
                  value={schemaCfg.pythonOptionalStyle}
                  onChange={(v) => setSchemaCfg((c) => ({ ...c, pythonOptionalStyle: v as 'Optional' | 'UnionNone' }))}
                  ariaLabel="Python optional style"
                  testId="dt-schema-py-opt"
                  options={[
                    { value: 'Optional', label: 'Optional[T]' },
                    { value: 'UnionNone', label: 'T | None' },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setSchemaInlineText((prev) => (prev === null ? schemaContent : null))}
                >
                  {schemaInlineText !== null ? 'Use Project File' : 'Edit Schema Inline'}
                </VscButton>
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const sample = generateSampleJsonFromSchema(schemaContent);
                    if (sample.ok && sample.json) {
                      setSchemaSampleOutput({ json: sample.json, note: sample.note || 'Generated example data only.' });
                    } else {
                      setBanner({ tone: 'err', text: sample.error || 'Could not generate sample JSON.' });
                    }
                  }}
                >
                  Generate Example JSON
                </VscButton>
                <div className="w-40">
                  <VscSelect
                    ariaLabel="Target output language"
                    value={schemaTargetLang}
                    onChange={(v) => {
                      const lang = v as 'ts' | 'py';
                      setSchemaTargetLang(lang);
                      setSchemaTargetFile(lang === 'ts' ? 'generated/schema.types.ts' : 'generated/schema_models.py');
                      setSchemaPendingOverwrite(false);
                    }}
                    testId="dt-schema-lang"
                    options={[
                      { value: 'ts', label: 'TypeScript (.ts)' },
                      { value: 'py', label: 'Python (.py)' },
                    ]}
                  />
                </div>
              </div>

              {schemaInlineText !== null && (
                <textarea
                  value={schemaInlineText}
                  onChange={(ev) => setSchemaInlineText(ev.target.value)}
                  rows={6}
                  spellCheck={false}
                  className="w-full rounded border border-stroke-dark bg-card/50 p-2 font-mono text-[11px]"
                  aria-label="Inline JSON Schema editor"
                />
              )}

              {schemaSampleOutput && (
                <div className="rounded border border-stroke-dark bg-card/40 p-2 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold">Generated Example Data (Not Real Production Data)</span>
                    <button type="button" onClick={() => setSchemaSampleOutput(null)} className="opacity-70 hover:opacity-100">Dismiss</button>
                  </div>
                  <p className="text-[10px] text-content-secondary">{schemaSampleOutput.note}</p>
                  <pre className="max-h-32 overflow-auto font-mono text-[10px]">{schemaSampleOutput.json}</pre>
                </div>
              )}

              {schemaOut && !schemaOut.ok && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200">{schemaOut.error}</div>
              )}

              {schemaOut && schemaOut.ok && (
                <div className="space-y-3" data-testid="dt-schema-result">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold">TypeScript</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(schemaOut.typescript || '').catch(() => {});
                            setBanner({ tone: 'ok', text: 'Copied TypeScript types.' });
                          }}
                          className="rounded border border-stroke-dark px-1.5 py-0.5 text-[10px] hover:bg-muted"
                        >
                          Copy
                        </button>
                      </div>
                      <pre className="max-h-60 overflow-auto rounded border border-stroke-dark bg-card/50 p-2.5 font-mono text-[11px]" data-testid="dt-schema-ts">
                        {schemaOut.typescript}
                      </pre>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold">Python</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(schemaOut.python || '').catch(() => {});
                            setBanner({ tone: 'ok', text: 'Copied Python dataclasses.' });
                          }}
                          className="rounded border border-stroke-dark px-1.5 py-0.5 text-[10px] hover:bg-muted"
                        >
                          Copy
                        </button>
                      </div>
                      <pre className="max-h-60 overflow-auto rounded border border-stroke-dark bg-card/50 p-2.5 font-mono text-[11px]" data-testid="dt-schema-py">
                        {schemaOut.python}
                      </pre>
                    </div>
                  </div>
                  {schemaOut.warnings.length > 0 && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-200" data-testid="dt-schema-warnings">
                      <div className="mb-1 flex items-center justify-between font-semibold">
                        <span>Warnings ({schemaOut.warnings.length})</span>
                        {schemaOut.warnings.length > 8 && (
                          <button
                            type="button"
                            onClick={() => setSchemaShowAllWarnings((v) => !v)}
                            className="text-[10px] underline"
                          >
                            {schemaShowAllWarnings ? 'Show less' : `Show all (${schemaOut.warnings.length})`}
                          </button>
                        )}
                      </div>
                      <ul className="space-y-0.5">
                        {(schemaShowAllWarnings ? schemaOut.warnings : schemaOut.warnings.slice(0, 8)).map((w, i) => (
                          <li key={i}>[{w.kind}] <code>{w.field}</code>: {w.message}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="flex flex-wrap items-end justify-end gap-2">
                    <label className="min-w-[240px]">
                      <span className="mb-1 block text-content-secondary">Output Destination</span>
                      <input
                        type="text"
                        value={schemaTargetFile}
                        onChange={(ev) => {
                          setSchemaTargetFile(ev.target.value);
                          setSchemaPendingOverwrite(false);
                        }}
                        data-testid="dt-schema-dest-input"
                        className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                      />
                    </label>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const code = schemaTargetLang === 'ts' ? schemaOut.typescript! : schemaOut.python!;
                        const blob = new Blob([code], { type: 'text/plain' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = schemaTargetFile.split('/').pop() || (schemaTargetLang === 'ts' ? 'schema.ts' : 'schema.py');
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                    >
                      Download
                    </VscButton>
                    <VscButton
                      variant="primary"
                      size="sm"
                      data-testid="dt-schema-save-btn"
                      onClick={() => {
                        const pathErr = validateTargetPath(schemaTargetFile);
                        if (pathErr) {
                          setBanner({ tone: 'err', text: pathErr });
                          return;
                        }
                        const exists = projectFiles.some((f) => f.path === schemaTargetFile.trim());
                        if (exists && !schemaPendingOverwrite) {
                          setSchemaPendingOverwrite(true);
                          setBanner({ tone: 'info', text: `File "${schemaTargetFile}" already exists. Click again to confirm overwrite.` });
                          return;
                        }
                        const code = schemaTargetLang === 'ts' ? schemaOut.typescript! : schemaOut.python!;
                        const ok = onCreateOrUpdateFile(schemaTargetFile.trim(), code);
                        setSchemaPendingOverwrite(false);
                        setBanner({
                          tone: ok ? 'ok' : 'err',
                          text: ok ? `Saved generated file "${schemaTargetFile.trim()}".` : `Could not write "${schemaTargetFile.trim()}".`,
                        });
                      }}
                    >
                      {schemaPendingOverwrite ? 'Confirm Overwrite' : 'Confirm & Write File'}
                    </VscButton>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ---------------- #62 API CONTRACT DIFF ---------------- */}
          {activeTab === 'apidiff' && (
            <div role="tabpanel" aria-label="API Contract Diff" className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <VscSelect
                  label="Before OpenAPI JSON"
                  value={apiBeforePath}
                  onChange={setApiBeforePath}
                  ariaLabel="Before OpenAPI spec"
                  testId="dt-api-before-select"
                  options={jsonFiles.map((f) => ({ value: f.path, label: f.path }))}
                />
                <VscSelect
                  label="After OpenAPI JSON"
                  value={apiAfterPath}
                  onChange={setApiAfterPath}
                  ariaLabel="After OpenAPI spec"
                  testId="dt-api-after-select"
                  options={jsonFiles.map((f) => ({ value: f.path, label: f.path }))}
                />
                <VscSelect
                  label="Severity Filter"
                  value={apiSeverityFilter}
                  onChange={(v) => setApiSeverityFilter(v as 'all' | 'breaking' | 'non-breaking' | 'uncertain')}
                  ariaLabel="Filter by severity"
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'breaking', label: 'Breaking' },
                    { value: 'non-breaking', label: 'Non-Breaking' },
                    { value: 'uncertain', label: 'Uncertain' },
                  ]}
                />
                <label className="block">
                  <span className="mb-1 block text-content-secondary">Filter Path / Text</span>
                  <input
                    type="search"
                    value={apiPathFilter}
                    onChange={(ev) => setApiPathFilter(ev.target.value)}
                    placeholder="/users"
                    data-testid="dt-api-filter"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                  />
                </label>
              </div>

              {apiDiff && !apiDiff.ok && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200">{apiDiff.error}</div>
              )}

              {apiDiff && apiDiff.ok && (
                <div className="space-y-2" data-testid="dt-api-result">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-2">
                      <VscBadge tone={apiDiff.summary.breaking > 0 ? 'danger' : 'neutral'} testId="dt-api-breaking-badge">
                        Breaking: {apiDiff.summary.breaking}
                      </VscBadge>
                      <VscBadge tone="success" testId="dt-api-nonbreaking-badge">
                        Non-Breaking: {apiDiff.summary.nonBreaking}
                      </VscBadge>
                      <VscBadge tone={apiDiff.summary.uncertain > 0 ? 'warning' : 'neutral'} testId="dt-api-uncertain-badge">
                        Uncertain: {apiDiff.summary.uncertain}
                      </VscBadge>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="w-28">
                        <VscSelect
                          ariaLabel="HTTP method filter"
                          value={apiMethodFilter}
                          onChange={setApiMethodFilter}
                          options={[
                            { value: 'ALL', label: 'All methods' },
                            ...apiDiff.methods.map((m) => ({ value: m, label: m })),
                          ]}
                        />
                      </div>
                      <VscButton
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          const report = formatApiDiffReportJson(apiDiff);
                          const blob = new Blob([report], { type: 'application/json' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = 'api-contract-diff.json';
                          a.click();
                          URL.revokeObjectURL(url);
                          setBanner({ tone: 'ok', text: 'Exported API contract diff report JSON.' });
                        }}
                      >
                        Export JSON
                      </VscButton>
                    </div>
                  </div>
                  {apiDiff.summary.uncertain > 0 && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                      Review required: uncertain entries (such as unresolved/remote $ref or added response enum values) are not guaranteed breaking changes.
                    </div>
                  )}
                  <ul className="max-h-64 divide-y divide-stroke-dark rounded border border-stroke-dark bg-card/40 overflow-y-auto">
                    {filteredApiChanges.map((c) => {
                      const isExp = apiExpandedId === c.id;
                      return (
                        <li key={c.id} data-testid="dt-api-change-row" className="px-3 py-2 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setApiExpandedId(isExp ? null : c.id)}
                              className="min-w-0 flex-1 truncate text-left hover:underline"
                            >
                              <code className="text-sky-300">{c.method} {c.path}</code> | {c.message}
                            </button>
                            <span className="flex shrink-0 items-center gap-1.5">
                              <VscBadge tone={c.severity === 'breaking' ? 'danger' : c.severity === 'uncertain' ? 'warning' : 'success'}>
                                {c.severity.toUpperCase()}
                              </VscBadge>
                              <button
                                type="button"
                                aria-label={`Open ${c.path} in editor`}
                                onClick={() => {
                                  const target = c.sourceSide === 'before' ? apiBeforePath : apiAfterPath;
                                  onNavigateToLocation(target, c.sourceLine || 1, 1);
                                  closeAndRestore();
                                }}
                                className="rounded p-0.5 hover:bg-muted"
                              >
                                <ExternalLink className="h-3 w-3 text-content-secondary" aria-hidden="true" />
                              </button>
                            </span>
                          </div>
                          {isExp && (
                            <div className="rounded border border-stroke-dark bg-product/60 px-2 py-1 text-[11px] font-mono space-y-0.5">
                              <div>kind: {c.kind} | source: {c.sourceSide} line {c.sourceLine || 1}</div>
                              {c.schemaRef && <div>schemaRef: {c.schemaRef}</div>}
                              {(c.beforeValue || c.afterValue) && (
                                <div>before: {c.beforeValue ?? 'n/a'} -&gt; after: {c.afterValue ?? 'n/a'}</div>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                    {filteredApiChanges.length === 0 && (
                      <li className="px-3 py-4 text-center text-content-secondary">No API contract differences match this filter.</li>
                    )}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DataToolsModal;

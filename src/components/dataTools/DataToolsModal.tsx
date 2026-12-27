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
  DATABASE_ENGINE_ISOLATION_MATRIX,
  getExperimentForProject,
  rollbackDatabaseExperiment,
  runExperimentQuery,
  startDatabaseExperiment,
  type RowDiffSummary,
} from '../../services/dataTools/databaseLab';
import {
  decodeProjectBinaryContent,
  formatBytesSliceForCopy,
  formatHexPage,
  parseByteSearchPattern,
  searchBytePattern,
} from '../../services/dataTools/binaryInspector';
import { inspectWasmBinary, type WasmInspectResult } from '../../services/dataTools/wasmInspector';
import {
  convertJsonSchema,
  DEFAULT_SCHEMA_MAPPINGS,
  type SchemaMappingConfig,
} from '../../services/dataTools/schemaDesk';
import { diffApiContracts } from '../../services/dataTools/apiContractDiff';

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
    if (!adapter) {
      setBanner({ tone: 'err', text: 'No active database adapter available.' });
      return;
    }
    const res = await runExperimentQuery({ projectId, adapter, sql: dbSql });
    setDbExpTick((n) => n + 1);
    if (res.diff) setDbDiff(res.diff);
    setBanner({
      tone: res.ok ? 'ok' : 'err',
      text: res.ok ? 'Experiment query executed inside uncommitted transaction.' : (res.error ?? 'Query failed.'),
    });
  }, [projectId, dbSql]);

  const handleRollbackDbExperiment = useCallback(async () => {
    const { defaultDatabaseManager } = await import('../../services/database/databaseManager');
    const adapter = defaultDatabaseManager.getActiveAdapter();
    if (!adapter) return;
    const res = await rollbackDatabaseExperiment({ projectId, adapter });
    setDbExpTick((n) => n + 1);
    if (res.diff) setDbDiff(res.diff);
    setBanner({
      tone: res.ok ? 'ok' : 'err',
      text: res.ok ? 'Rolled back experiment. Original records verified identical.' : (res.error ?? 'Rollback mismatch.'),
    });
  }, [projectId]);

  /* ---------------- #128 Binary Inspector ---------------- */
  const [binFilePath, setBinFilePath] = useState(projectFiles[0]?.path ?? '');
  const [binImportedBytes, setBinImportedBytes] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [binOffsetInput, setBinOffsetInput] = useState('0');
  const [binAppliedOffset, setBinAppliedOffset] = useState(0);
  const [binSearchQuery, setBinSearchQuery] = useState('');
  const [binSearchMode, setBinSearchMode] = useState<'hex' | 'ascii'>('hex');
  const [binSearchMatches, setBinSearchMatches] = useState<number[]>([]);
  const [binSearchError, setBinSearchError] = useState<string | null>(null);
  const binAbortRef = useRef<AbortController | null>(null);
  const binFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      binAbortRef.current?.abort();
    };
  }, []);

  const binBytes = useMemo(() => {
    if (binImportedBytes) return binImportedBytes.bytes;
    const f = projectFiles.find((pf) => pf.path === binFilePath);
    return f ? decodeProjectBinaryContent(f.content, f.encoding) : new Uint8Array(0);
  }, [binImportedBytes, projectFiles, binFilePath]);

  const hexPage = useMemo(() => formatHexPage(binBytes, binAppliedOffset, 256, 16), [binBytes, binAppliedOffset]);

  const handleBinSearch = useCallback(() => {
    binAbortRef.current?.abort();
    const ctrl = new AbortController();
    binAbortRef.current = ctrl;
    setBinSearchError(null);
    const parsed = parseByteSearchPattern(binSearchQuery, binSearchMode);
    if (!parsed.ok || !parsed.pattern) {
      setBinSearchError(parsed.error ?? 'Invalid pattern.');
      setBinSearchMatches([]);
      return;
    }
    const res = searchBytePattern(binBytes, parsed.pattern, { maxMatches: 50, timeLimitMs: 750, signal: ctrl.signal });
    if (!res.ok) setBinSearchError(res.error ?? 'Search stopped.');
    setBinSearchMatches(res.matches);
  }, [binSearchQuery, binSearchMode, binBytes]);

  /* ---------------- #82 WASM Inspector ---------------- */
  const wasmCandidates = useMemo(() => projectFiles.filter((f) => /\.wasm$/i.test(f.path)), [projectFiles]);
  const [wasmFilePath, setWasmFilePath] = useState(wasmCandidates[0]?.path ?? '');
  const [wasmImported, setWasmImported] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const wasmInputRef = useRef<HTMLInputElement>(null);

  const wasmResult: WasmInspectResult | null = useMemo(() => {
    const bytes = wasmImported
      ? wasmImported.bytes
      : (() => {
          const f = wasmCandidates.find((c) => c.path === wasmFilePath);
          return f ? decodeProjectBinaryContent(f.content, f.encoding) : null;
        })();
    if (!bytes) return null;
    return inspectWasmBinary(bytes);
  }, [wasmImported, wasmCandidates, wasmFilePath]);

  /* ---------------- #127 Cross-Language Schema Desk ---------------- */
  const jsonFiles = useMemo(() => projectFiles.filter((f) => /\.json$/i.test(f.path)), [projectFiles]);
  const [schemaPath, setSchemaPath] = useState(jsonFiles.find((f) => /schema/i.test(f.path))?.path ?? jsonFiles[0]?.path ?? '');
  const [schemaCfg, setSchemaCfg] = useState<SchemaMappingConfig>(DEFAULT_SCHEMA_MAPPINGS);
  const [schemaTargetFile, setSchemaTargetFile] = useState('generated/schema.types.ts');
  const [schemaTargetLang, setSchemaTargetLang] = useState<'ts' | 'py'>('ts');
  const schemaContent = useMemo(
    () => projectFiles.find((f) => f.path === schemaPath)?.content ?? '',
    [projectFiles, schemaPath],
  );
  const schemaOut = useMemo(
    () => (schemaContent.trim() ? convertJsonSchema(schemaContent, schemaCfg) : null),
    [schemaContent, schemaCfg],
  );

  /* ---------------- #62 API Contract Diff ---------------- */
  const [apiBeforePath, setApiBeforePath] = useState(jsonFiles[0]?.path ?? '');
  const [apiAfterPath, setApiAfterPath] = useState(jsonFiles[1]?.path ?? jsonFiles[0]?.path ?? '');
  const [apiPathFilter, setApiPathFilter] = useState('');
  const apiDiff = useMemo(() => {
    const b = projectFiles.find((f) => f.path === apiBeforePath)?.content ?? '';
    const a = projectFiles.find((f) => f.path === apiAfterPath)?.content ?? '';
    if (!b.trim() || !a.trim()) return null;
    return diffApiContracts(b, a);
  }, [projectFiles, apiBeforePath, apiAfterPath]);

  const filteredApiChanges = useMemo(() => {
    if (!apiDiff?.ok) return [];
    const q = apiPathFilter.trim().toLowerCase();
    return apiDiff.changes.filter((c) => !q || c.path.toLowerCase().includes(q) || c.message.toLowerCase().includes(q));
  }, [apiDiff, apiPathFilter]);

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

                {dbExperiment && (
                  <>
                    <label className="block">
                      <span className="mb-1 block text-content-secondary">Experiment SQL (COMMIT blocked)</span>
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

                {dbDiff && (
                  <div className="rounded border border-stroke-dark bg-product/70 p-2.5" data-testid="dt-db-diff">
                    Table <code>{dbDiff.tableName}</code>: before={dbDiff.beforeCount}, after={dbDiff.afterCount}, changed={dbDiff.changedCount}, identical={String(dbDiff.identical)}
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
                    if (!f) return;
                    const buf = await f.arrayBuffer();
                    setBinImportedBytes({ name: f.name, bytes: new Uint8Array(buf) });
                    setBinAppliedOffset(0);
                    setBinOffsetInput('0');
                  }}
                />
                <VscButton variant="secondary" size="sm" icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />} onClick={() => binFileInputRef.current?.click()}>
                  Import Local Binary
                </VscButton>
                <VscBadge tone="neutral" testId="dt-bin-size-badge">Bytes: {binBytes.byteLength}</VscBadge>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <label className="w-36">
                  <span className="mb-1 block text-content-secondary">Jump Offset (dec)</span>
                  <input
                    type="number"
                    value={binOffsetInput}
                    onChange={(ev) => setBinOffsetInput(ev.target.value)}
                    data-testid="dt-bin-offset-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                  />
                </label>
                <VscButton
                  variant="secondary"
                  size="sm"
                  data-testid="dt-bin-jump-btn"
                  onClick={() => setBinAppliedOffset(Number(binOffsetInput))}
                >
                  Jump
                </VscButton>
                <label className="min-w-[160px] flex-1">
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
                <div className="w-28">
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
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const txt = formatBytesSliceForCopy(binBytes, hexPage.pageStart, hexPage.pageEnd, 'hex');
                    void navigator.clipboard?.writeText(txt).catch(() => {});
                    setBanner({ tone: 'ok', text: `Copied ${hexPage.pageEnd - hexPage.pageStart} hex byte(s).` });
                  }}
                >
                  Copy Page Hex
                </VscButton>
              </div>

              {binSearchError && <p className="text-rose-300" data-testid="dt-bin-search-error">{binSearchError}</p>}
              {binSearchMatches.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="dt-bin-matches">
                  <span className="text-content-secondary">Matches:</span>
                  {binSearchMatches.slice(0, 12).map((off) => (
                    <button
                      key={off}
                      type="button"
                      onClick={() => { setBinOffsetInput(String(off)); setBinAppliedOffset(off); }}
                      className="rounded border border-stroke-dark bg-card px-1.5 py-0.5 font-mono text-sky-300 hover:bg-muted"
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
                <pre
                  className="max-h-72 overflow-auto rounded border border-stroke-dark bg-card/50 p-3 font-mono text-[11px] leading-5"
                  data-testid="dt-bin-hex-view"
                >
                  {hexPage.rows.map((r) => (
                    <div key={r.offset}>
                      <span className="text-sky-300">{r.offsetHex}</span>
                      {'  '}
                      <span>{r.hexBytes.join(' ').padEnd(47, ' ')}</span>
                      {'  |'}
                      <span className="text-emerald-300">{r.ascii}</span>
                      {'|'}
                    </div>
                  ))}
                </pre>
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
                    if (!f) return;
                    setWasmImported({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
                  }}
                />
                <VscButton variant="secondary" size="sm" icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />} onClick={() => wasmInputRef.current?.click()}>
                  Import Local .wasm
                </VscButton>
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
                    <VscBadge tone="neutral">Imports: {wasmResult.imports.length}</VscBadge>
                    <VscBadge tone="neutral">Exports: {wasmResult.exports.length}</VscBadge>
                    <VscBadge tone="neutral">Functions: {wasmResult.functionCount}</VscBadge>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded border border-stroke-dark bg-card/40 p-2.5">
                      <div className="mb-1.5 font-semibold">Sections (offsets &amp; sizes)</div>
                      <ul className="space-y-1 font-mono text-[11px]">
                        {wasmResult.sections.map((s, i) => (
                          <li key={i}>
                            <code>0x{s.offset.toString(16).padStart(4, '0')}</code> {s.name}
                            {s.customName ? ` (${s.customName})` : ''} — {s.size}B
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="rounded border border-stroke-dark bg-card/40 p-2.5 space-y-2">
                      <div>
                        <div className="mb-1 font-semibold">Imports ({wasmResult.imports.length})</div>
                        {wasmResult.imports.map((imp, i) => (
                          <div key={i} className="font-mono text-[11px] text-amber-300">
                            {imp.module}.{imp.name} ({imp.kind} @ 0x{imp.offset.toString(16)})
                          </div>
                        ))}
                      </div>
                      <div>
                        <div className="mb-1 font-semibold">Exports ({wasmResult.exports.length})</div>
                        {wasmResult.exports.map((exp, i) => (
                          <div key={i} className="font-mono text-[11px] text-emerald-300">
                            {exp.name} ({exp.kind} #{exp.index} @ 0x{exp.offset.toString(16)})
                          </div>
                        ))}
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
                  onChange={setSchemaPath}
                  ariaLabel="Select JSON schema"
                  testId="dt-schema-select"
                  options={jsonFiles.map((f) => ({ value: f.path, label: f.path }))}
                />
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
                <VscSelect
                  label="Save Target"
                  value={schemaTargetLang}
                  onChange={(v) => {
                    const lang = v as 'ts' | 'py';
                    setSchemaTargetLang(lang);
                    setSchemaTargetFile(lang === 'ts' ? 'generated/schema.types.ts' : 'generated/schema_models.py');
                  }}
                  ariaLabel="Target output language"
                  testId="dt-schema-lang"
                  options={[
                    { value: 'ts', label: 'TypeScript (.ts)' },
                    { value: 'py', label: 'Python (.py)' },
                  ]}
                />
              </div>

              {schemaOut && !schemaOut.ok && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200">{schemaOut.error}</div>
              )}

              {schemaOut && schemaOut.ok && (
                <div className="space-y-3" data-testid="dt-schema-result">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <pre className="max-h-60 overflow-auto rounded border border-stroke-dark bg-card/50 p-2.5 font-mono text-[11px]" data-testid="dt-schema-ts">
                      {schemaOut.typescript}
                    </pre>
                    <pre className="max-h-60 overflow-auto rounded border border-stroke-dark bg-card/50 p-2.5 font-mono text-[11px]" data-testid="dt-schema-py">
                      {schemaOut.python}
                    </pre>
                  </div>
                  {schemaOut.warnings.length > 0 && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-200" data-testid="dt-schema-warnings">
                      <div className="mb-1 font-semibold">Warnings ({schemaOut.warnings.length})</div>
                      <ul className="space-y-0.5">
                        {schemaOut.warnings.slice(0, 8).map((w, i) => (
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
                        onChange={(ev) => setSchemaTargetFile(ev.target.value)}
                        data-testid="dt-schema-dest-input"
                        className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                      />
                    </label>
                    <VscButton
                      variant="primary"
                      size="sm"
                      data-testid="dt-schema-save-btn"
                      onClick={() => {
                        const code = schemaTargetLang === 'ts' ? schemaOut.typescript! : schemaOut.python!;
                        const ok = onCreateOrUpdateFile(schemaTargetFile, code);
                        setBanner({
                          tone: ok ? 'ok' : 'err',
                          text: ok ? `Saved generated file "${schemaTargetFile}".` : `Could not write "${schemaTargetFile}".`,
                        });
                      }}
                    >
                      Confirm &amp; Write File
                    </VscButton>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ---------------- #62 API CONTRACT DIFF ---------------- */}
          {activeTab === 'apidiff' && (
            <div role="tabpanel" aria-label="API Contract Diff" className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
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
                  <ul className="max-h-64 divide-y divide-stroke-dark rounded border border-stroke-dark bg-card/40 overflow-y-auto">
                    {filteredApiChanges.map((c) => (
                      <li key={c.id} data-testid="dt-api-change-row">
                        <button
                          type="button"
                          onClick={() => {
                            const target = c.sourceSide === 'before' ? apiBeforePath : apiAfterPath;
                            onNavigateToLocation(target, c.sourceLine || 1, 1);
                            closeAndRestore();
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-muted"
                        >
                          <span className="min-w-0 truncate">
                            <code className="text-sky-300">{c.method} {c.path}</code> — {c.message}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            <VscBadge tone={c.severity === 'breaking' ? 'danger' : c.severity === 'uncertain' ? 'warning' : 'success'}>
                              {c.severity.toUpperCase()}
                            </VscBadge>
                            <ExternalLink className="h-3 w-3 text-content-secondary" aria-hidden="true" />
                          </span>
                        </button>
                      </li>
                    ))}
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

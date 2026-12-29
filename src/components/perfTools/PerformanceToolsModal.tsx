/**
 * Performance Tools Modal (Fast-Track Batch 05: Phase 21).
 *
 * Single lazy-loaded modal housing:
 * - #121 Build Output Explorer
 * - #109 Route Asset Budgets
 * - #57  Runtime Budget
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Package,
  Play,
  Route,
  Square,
  Upload,
  X,
} from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';
import {
  buildFolderBreakdown,
  buildStaticOutputRecord,
  diffBuildOutputs,
  exportSanitizedBuildReportJson,
  formatBytesCompact,
  getLargeAssetRecommendations,
  importBuildManifestJson,
  measureRealGzipBytes,
  type ArtifactCategory,
  type BuildOutputRecord,
} from '../../services/perfTools/buildOutputExplorer';
import {
  DEFAULT_ROUTE_BUDGET,
  evaluateRouteAssetBudgets,
  exportSanitizedRouteBudgetReportJson,
  ROUTE_BUDGET_PRESETS,
  validateRouteBudgetConfig,
} from '../../services/perfTools/routeAssetBudgets';
import {
  getTabMemoryEstimate,
  RuntimeBudgetMonitor,
  UNSUPPORTED_RUNTIME_METRICS,
  type RuntimeEnforcementMode,
  type RuntimeMonitorSnapshot,
} from '../../services/perfTools/runtimeBudget';
import {
  deleteRouteBudgetConfig,
  getPerfToolsState,
  hydratePerfToolsState,
  resetRouteBudgets,
  saveBuildOutputRecord,
  saveRouteBudgetConfig,
  saveRuntimeRunSummary,
  saveRuntimeThresholds,
  setAutoCheckAfterBuild,
  type ProjectPerfState,
} from '../../services/perfTools/perfToolsStore';
import { runInIsolatedJsSandbox } from '../../services/debugLab/deterministicRunner';

export type PerformanceToolsTab = 'output' | 'routes' | 'runtime';

export interface PerformanceToolsModalProps {
  isOpen: boolean;
  initialTab?: PerformanceToolsTab;
  projectId: string;
  projectName: string;
  projectFiles: ProjectFile[];
  onClose: () => void;
  onRestoreFocus?: () => void;
}

const TAB_ITEMS: Array<{ id: PerformanceToolsTab; label: string; icon: React.ReactNode }> = [
  { id: 'output', label: 'Build Output #121', icon: <Package className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'routes', label: 'Route Budgets #109', icon: <Route className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'runtime', label: 'Runtime Budget #57', icon: <Activity className="h-3.5 w-3.5" aria-hidden="true" /> },
];

export const PerformanceToolsModal: React.FC<PerformanceToolsModalProps> = ({
  isOpen,
  initialTab = 'output',
  projectId,
  projectName,
  projectFiles,
  onClose,
  onRestoreFocus,
}) => {
  const isGuest = isGuestProjectId(projectId);
  const [activeTab, setActiveTab] = useState<PerformanceToolsTab>(initialTab);
  const [storeState, setStoreState] = useState<ProjectPerfState>(() => getPerfToolsState(projectId));
  const [banner, setBanner] = useState<{ tone: 'info' | 'ok' | 'err'; text: string } | null>(null);

  const monitorRef = useRef<RuntimeBudgetMonitor | null>(null);
  if (!monitorRef.current) monitorRef.current = new RuntimeBudgetMonitor();

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const closeAndRestore = useCallback(() => {
    monitorRef.current?.stop();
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
    let active = true;
    void hydratePerfToolsState(projectId).then((loaded) => {
      if (active) setStoreState({ ...loaded });
    });
    return () => {
      active = false;
      monitorRef.current?.stop();
    };
  }, [projectId]);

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

  /* ---------------- #121 Build Output Explorer ---------------- */
  const [selectedBuildId, setSelectedBuildId] = useState<string>('');
  const [artSearch, setArtSearch] = useState('');
  const [artCatFilter, setArtCatFilter] = useState<'all' | ArtifactCategory>('all');
  const [artSort, setArtSort] = useState<'size-desc' | 'size-asc' | 'path'>('size-desc');
  const [selectedArtPath, setSelectedArtPath] = useState<string>('');
  const manifestInputRef = useRef<HTMLInputElement>(null);

  const activeBuild: BuildOutputRecord | null =
    storeState.builds.find((b) => b.buildId === selectedBuildId) ?? storeState.builds[0] ?? null;

  const filteredArtifacts = useMemo(() => {
    if (!activeBuild) return [];
    const q = artSearch.trim().toLowerCase();
    return activeBuild.artifacts
      .filter((a) => (artCatFilter === 'all' ? true : a.category === artCatFilter))
      .filter((a) => (!q ? true : a.path.toLowerCase().includes(q)))
      .sort((a, b) => {
        if (artSort === 'path') return a.path.localeCompare(b.path);
        if (artSort === 'size-asc') return (a.bytes ?? Number.MAX_SAFE_INTEGER) - (b.bytes ?? Number.MAX_SAFE_INTEGER);
        return (b.bytes ?? -1) - (a.bytes ?? -1);
      });
  }, [activeBuild, artSearch, artCatFilter, artSort]);

  const selectedArtifact = filteredArtifacts.find((a) => a.path === selectedArtPath) ?? filteredArtifacts[0] ?? null;

  const handleAnalyzeStaticOutput = useCallback(async () => {
    const rec = buildStaticOutputRecord(projectId, projectFiles, 'Static Output Snapshot', 'succeeded');
    // Measure real gzip sizes via CompressionStream when available
    for (const art of rec.artifacts.slice(0, 20)) {
      const f = projectFiles.find((pf) => pf.path === art.path);
      if (f && f.encoding !== 'base64' && f.content) {
        const gz = await measureRealGzipBytes(f.content);
        if (gz !== null) {
          art.gzipBytes = gz;
          art.gzipProvenance = 'measured';
        }
      }
    }
    const next = saveBuildOutputRecord(projectId, rec);
    setStoreState({ ...next });
    setSelectedBuildId(rec.buildId);
    setBanner({
      tone: 'ok',
      text: `Analyzed ${rec.artifacts.length} artifact(s) (${rec.totalKnownBytes} exact bytes).`,
    });
  }, [projectId, projectFiles]);

  /* ---------------- #109 Route Asset Budgets ---------------- */
  const routeChecks = useMemo(
    () => evaluateRouteAssetBudgets(projectFiles, storeState.routeBudgets),
    [projectFiles, storeState.routeBudgets],
  );
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const activeRoute = routeChecks.find((r) => r.routeId === selectedRouteId) ?? routeChecks[0] ?? null;
  const activeRouteCfg = activeRoute
    ? (storeState.routeBudgets[activeRoute.routeId] ?? DEFAULT_ROUTE_BUDGET(activeRoute.routeId))
    : null;
  const [routeLimitInput, setRouteLimitInput] = useState('');

  const activeRouteId = activeRoute?.routeId ?? '';
  const activeRouteMaxTotal = activeRouteCfg?.maxTotalBytes;
  useEffect(() => {
    if (activeRouteMaxTotal !== undefined) setRouteLimitInput(String(activeRouteMaxTotal));
  }, [activeRouteId, activeRouteMaxTotal]);

  /* ---------------- #57 Runtime Budget ---------------- */
  const [rtSnap, setRtSnap] = useState<RuntimeMonitorSnapshot>(() => monitorRef.current!.getSnapshot());
  const [rtMaxOutput, setRtMaxOutput] = useState(String(storeState.runtimeThresholds.maxOutputBytes));
  const [rtMaxDuration, setRtMaxDuration] = useState(String(storeState.runtimeThresholds.maxDurationMs));
  const [rtCode, setRtCode] = useState('console.log("x".repeat(4096));\nwindow.__GB_OUTPUT__ = { ok: true, size: 4096 };');
  const rtAbortRef = useRef<AbortController | null>(null);

  const handleStartMeasuredRun = useCallback(async () => {
    rtAbortRef.current?.abort();
    const ctrl = new AbortController();
    rtAbortRef.current = ctrl;
    const thresholds = {
      maxDurationMs: Math.max(100, Number(rtMaxDuration) || 5000),
      maxOutputBytes: Math.max(1, Number(rtMaxOutput) || 65536),
      maxMessageCount: storeState.runtimeThresholds.maxMessageCount,
      maxErrorCount: storeState.runtimeThresholds.maxErrorCount,
    };
    const nextStore = saveRuntimeThresholds(projectId, thresholds);
    setStoreState({ ...nextStore });

    const runId = `perf-run-${Date.now().toString(36)}`;
    monitorRef.current!.start({
      projectId,
      runId,
      thresholds,
      intervalMs: 150,
      onUpdate: (snap) => setRtSnap(snap),
    });

    const res = await runInIsolatedJsSandbox({
      code: rtCode,
      inputText: '{}',
      inputFormat: 'json',
      entryFile: 'runtime-budget-probe.js',
      signal: ctrl.signal,
    });
    if (res.stdout) monitorRef.current!.recordOutput(projectId, runId, res.stdout, false);
    if (res.stderr) monitorRef.current!.recordOutput(projectId, runId, res.stderr, true);
    if (res.output) monitorRef.current!.recordOutput(projectId, runId, res.output, !res.ok);
    const finalSnap = monitorRef.current!.stop();
    setRtSnap(finalSnap);
    setBanner({
      tone: finalSnap.warnings.length > 0 ? 'err' : 'ok',
      text: `Run ${runId} finished and sampling stopped (${finalSnap.warnings.length} budget warning(s)).`,
    });
  }, [projectId, rtCode, rtMaxDuration, rtMaxOutput, storeState.runtimeThresholds.maxErrorCount, storeState.runtimeThresholds.maxMessageCount]);

  const handleStopMonitoring = useCallback(() => {
    rtAbortRef.current?.abort();
    const snap = monitorRef.current!.stop();
    setRtSnap(snap);
    setBanner({ tone: 'info', text: 'Runtime monitoring stopped cleanly.' });
  }, []);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Performance Tools"
      data-testid="perf-tools-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-stroke-dark bg-product text-content-primary shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-stroke-dark bg-card px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-content-primary">Build, Route &amp; Runtime Performance</h2>
              <VscBadge tone={isGuest ? 'warning' : 'accent'}>
                {isGuest ? 'GUEST MEMORY ONLY' : 'LOCAL INDEXEDDB'}
              </VscBadge>
            </div>
            <p className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {projectName} | Real measured artifacts, deduplicated route budgets, and honest runtime counters.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={closeAndRestore}
            aria-label="Close Performance Tools"
            data-testid="pf-close-btn"
            className="rounded p-1.5 text-content-secondary hover:bg-muted hover:text-content-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div
          role="tablist"
          aria-label="Performance tool sections"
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
                data-testid={`pf-tab-${tab.id}`}
                onClick={() => { setActiveTab(tab.id); setBanner(null); }}
                className={`flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  selected ? 'bg-[#0078d4] text-white' : 'text-content-secondary hover:bg-muted hover:text-content-primary'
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
            data-testid="pf-status-banner"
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
          {/* ---------------- #121 BUILD OUTPUT EXPLORER ---------------- */}
          {activeTab === 'output' && (
            <div role="tabpanel" aria-label="Build Output Explorer" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <VscButton variant="primary" size="sm" data-testid="pf-out-analyze-btn" onClick={() => void handleAnalyzeStaticOutput()}>
                  Analyze Project Output
                </VscButton>
                <input
                  ref={manifestInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="sr-only"
                  data-testid="pf-out-import-input"
                  onChange={async (ev) => {
                    const f = ev.target.files?.[0];
                    if (!f) return;
                    const res = importBuildManifestJson(projectId, await f.text(), `Imported: ${f.name}`);
                    if (!res.ok || !res.record) {
                      setBanner({ tone: 'err', text: res.error ?? 'Failed to import manifest.' });
                      return;
                    }
                    const next = saveBuildOutputRecord(projectId, res.record);
                    setStoreState({ ...next });
                    setSelectedBuildId(res.record.buildId);
                    setBanner({ tone: 'ok', text: `Imported manifest "${f.name}" (${res.record.artifacts.length} artifacts).` });
                  }}
                />
                <VscButton variant="secondary" size="sm" icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />} onClick={() => manifestInputRef.current?.click()}>
                  Import Manifest JSON
                </VscButton>
                {activeBuild && (
                  <>
                    <VscBadge tone={activeBuild.status === 'succeeded' ? 'success' : 'warning'} testId="pf-out-status-badge">
                      {activeBuild.status.toUpperCase()} ({activeBuild.source})
                    </VscBadge>
                    <VscBadge tone="accent" testId="pf-out-total-badge">
                      Total: {activeBuild.totalKnownBytes} B
                    </VscBadge>
                    {activeBuild.unknownSizeCount > 0 && (
                      <VscBadge tone="warning" testId="pf-out-unknown-badge">
                        Unknown Sizes: {activeBuild.unknownSizeCount}
                      </VscBadge>
                    )}
                  </>
                )}
              </div>

              {activeBuild && (
                <>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="block">
                      <span className="mb-1 block text-content-secondary">Search Artifact</span>
                      <input
                        type="search"
                        value={artSearch}
                        onChange={(ev) => setArtSearch(ev.target.value)}
                        data-testid="pf-out-search"
                        className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                      />
                    </label>
                    <VscSelect
                      label="File Type"
                      value={artCatFilter}
                      onChange={(v) => setArtCatFilter(v as 'all' | ArtifactCategory)}
                      ariaLabel="Filter artifact category"
                      testId="pf-out-cat-select"
                      options={[
                        { value: 'all', label: 'All types' },
                        { value: 'js', label: 'JavaScript' },
                        { value: 'css', label: 'CSS' },
                        { value: 'html', label: 'HTML' },
                        { value: 'image', label: 'Images' },
                        { value: 'wasm', label: 'WASM' },
                        { value: 'json', label: 'JSON' },
                        { value: 'other', label: 'Other' },
                      ]}
                    />
                    <VscSelect
                      label="Sort"
                      value={artSort}
                      onChange={(v) => setArtSort(v as 'size-desc' | 'size-asc' | 'path')}
                      ariaLabel="Sort artifacts"
                      testId="pf-out-sort-select"
                      options={[
                        { value: 'size-desc', label: 'Largest first' },
                        { value: 'size-asc', label: 'Smallest first' },
                        { value: 'path', label: 'Path A-Z' },
                      ]}
                    />
                  </div>

                  <ul className="max-h-56 divide-y divide-stroke-dark rounded border border-stroke-dark bg-card/40 overflow-y-auto">
                    {filteredArtifacts.map((a) => (
                      <li key={a.path}>
                        <button
                          type="button"
                          data-testid="pf-out-row"
                          onClick={() => setSelectedArtPath(a.path)}
                          className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-muted ${
                            selectedArtifact?.path === a.path ? 'bg-sky-500/10' : ''
                          }`}
                        >
                          <span className="truncate font-mono text-sky-300">{a.path}</span>
                          <span className="flex shrink-0 items-center gap-2 font-mono">
                            <VscBadge tone="neutral">{a.category}</VscBadge>
                            <span>{a.bytes === null ? 'Unknown' : `${a.bytes} B`}</span>
                            <span className="text-content-secondary">{a.sharePct === null ? '-' : `${a.sharePct}%`}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>

                  {selectedArtifact && (
                    <div className="rounded border border-stroke-dark bg-card/50 p-3 space-y-1" data-testid="pf-out-detail">
                      <div className="font-semibold">{selectedArtifact.path}</div>
                      <div>Exact size: {selectedArtifact.bytes === null ? 'Unknown' : `${selectedArtifact.bytes} bytes`}</div>
                      <div>Gzip size: {selectedArtifact.gzipBytes === null ? 'Unknown' : `${selectedArtifact.gzipBytes} bytes (${selectedArtifact.gzipProvenance})`}</div>
                      <div>Module attribution: {selectedArtifact.moduleAttribution ?? 'Unknown'}</div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ---------------- #109 ROUTE ASSET BUDGETS ---------------- */}
          {activeTab === 'routes' && (
            <div role="tabpanel" aria-label="Route Asset Budgets" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-[200px]">
                  <VscSelect
                    label="Discovered Route"
                    value={activeRoute?.routeId ?? ''}
                    onChange={setSelectedRouteId}
                    ariaLabel="Select route"
                    testId="pf-route-select"
                    options={routeChecks.map((r) => ({ value: r.routeId, label: `${r.routeId} (${r.totalBytes} B)` }))}
                  />
                </div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={storeState.autoCheckAfterBuild}
                    data-testid="pf-route-autocheck-toggle"
                    onChange={(ev) => {
                      const next = setAutoCheckAfterBuild(projectId, ev.target.checked);
                      setStoreState({ ...next });
                    }}
                  />
                  <span>Opt-in check after builds</span>
                </label>
                {storeState.lastAutoRouteBudgetCheck && (
                  <VscBadge tone={storeState.lastAutoRouteBudgetCheck.exceededCount > 0 ? 'danger' : 'success'} testId="pf-route-autocheck-badge">
                    Last Auto ({storeState.lastAutoRouteBudgetCheck.buildId}): {storeState.lastAutoRouteBudgetCheck.exceededCount} exceeded
                  </VscBadge>
                )}
              </div>

              {activeRoute && activeRouteCfg && (
                <div className="space-y-3 rounded border border-stroke-dark bg-card/40 p-3" data-testid="pf-route-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="text-sky-300 font-semibold">{activeRoute.routeId}</code>
                      <VscBadge
                        tone={activeRoute.status === 'exceeded' ? 'danger' : activeRoute.status === 'warning' || activeRoute.status === 'partial' ? 'warning' : 'success'}
                        testId="pf-route-status-badge"
                      >
                        {activeRoute.status.toUpperCase()}
                      </VscBadge>
                      <VscBadge tone="neutral">Total: {activeRoute.totalBytes} B</VscBadge>
                      <VscBadge tone="neutral">JS: {activeRoute.jsBytes} B</VscBadge>
                      <VscBadge tone="neutral">CSS: {activeRoute.cssBytes} B</VscBadge>
                      <VscBadge tone="accent">Shared: {activeRoute.sharedBytes} B</VscBadge>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1.5">
                        <span>Total Limit (B)</span>
                        <input
                          type="number"
                          min={1}
                          value={routeLimitInput}
                          onChange={(ev) => setRouteLimitInput(ev.target.value)}
                          data-testid="pf-route-limit-input"
                          className="w-24 rounded border border-stroke-dark bg-product px-2 py-1 text-xs"
                        />
                      </label>
                      <VscButton
                        variant="primary"
                        size="sm"
                        data-testid="pf-route-save-btn"
                        onClick={() => {
                          const next = saveRouteBudgetConfig(projectId, {
                            ...activeRouteCfg,
                            maxTotalBytes: Math.max(1, Number(routeLimitInput) || activeRouteCfg.maxTotalBytes),
                          });
                          setStoreState({ ...next });
                          setBanner({ tone: 'ok', text: `Saved budget for "${activeRoute.routeId}".` });
                        }}
                      >
                        Save Limit
                      </VscButton>
                    </div>
                  </div>

                  {activeRoute.messages.length > 0 && (
                    <ul className="space-y-0.5 text-amber-300" data-testid="pf-route-messages">
                      {activeRoute.messages.map((m, i) => <li key={i}>{m}</li>)}
                    </ul>
                  )}

                  <ul className="divide-y divide-stroke-dark rounded border border-stroke-dark bg-product/60">
                    {activeRoute.assets.map((a) => (
                      <li key={a.path} className="flex items-center justify-between gap-2 px-3 py-1.5 font-mono text-[11px]">
                        <span className="truncate">{a.path}</span>
                        <span className="flex shrink-0 items-center gap-2">
                          <VscBadge tone={a.shared ? 'accent' : 'neutral'}>{a.shared ? 'SHARED' : a.relation}</VscBadge>
                          <span>{a.bytes} B</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* ---------------- #57 RUNTIME BUDGET ---------------- */}
          {activeTab === 'runtime' && (
            <div role="tabpanel" aria-label="Runtime Budget" className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-content-secondary">Max Output Bytes</span>
                  <input
                    type="number"
                    min={1}
                    value={rtMaxOutput}
                    onChange={(ev) => setRtMaxOutput(ev.target.value)}
                    data-testid="pf-rt-max-bytes"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-content-secondary">Max Duration (ms)</span>
                  <input
                    type="number"
                    min={100}
                    value={rtMaxDuration}
                    onChange={(ev) => setRtMaxDuration(ev.target.value)}
                    data-testid="pf-rt-max-ms"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs"
                  />
                </label>
              </div>

              <label className="block">
                <span className="mb-1 block text-content-secondary">Isolated Browser-Local JS Run Script</span>
                <textarea
                  value={rtCode}
                  onChange={(ev) => setRtCode(ev.target.value)}
                  rows={3}
                  className="w-full rounded border border-stroke-dark bg-card p-2 font-mono text-xs"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <VscButton variant="primary" size="sm" icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />} data-testid="pf-rt-run-btn" onClick={() => void handleStartMeasuredRun()}>
                  Run &amp; Monitor
                </VscButton>
                <VscButton variant="secondary" size="sm" icon={<Square className="h-3.5 w-3.5" aria-hidden="true" />} data-testid="pf-rt-stop-btn" onClick={handleStopMonitoring}>
                  Stop Monitoring
                </VscButton>
                <VscBadge tone={rtSnap.active ? 'success' : 'neutral'} testId="pf-rt-active-badge">
                  {rtSnap.active ? 'SAMPLING ACTIVE' : 'STOPPED'}
                </VscBadge>
                <VscBadge tone="neutral">Samples: {rtSnap.sampleCount}</VscBadge>
                <VscBadge tone="accent" testId="pf-rt-bytes-badge">Peak Output: {rtSnap.peaks.outputBytes} B</VscBadge>
                <VscBadge tone="neutral">Peak Duration: {rtSnap.peaks.elapsedMs} ms</VscBadge>
                <VscBadge tone={rtSnap.warnings.length > 0 ? 'danger' : 'neutral'} testId="pf-rt-warn-badge">
                  Warnings: {rtSnap.warnings.length}
                </VscBadge>
              </div>

              {rtSnap.warnings.length > 0 && (
                <ul className="rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200 space-y-1" data-testid="pf-rt-warnings">
                  {rtSnap.warnings.map((w) => <li key={w.id}>{w.message}</li>)}
                </ul>
              )}

              <div className="rounded border border-stroke-dark bg-card/40 p-3">
                <div className="mb-1 font-semibold text-content-secondary">Unsupported / Hidden Metrics (Not Fabricated)</div>
                <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2 text-[11px] text-content-secondary">
                  {UNSUPPORTED_RUNTIME_METRICS.map((m) => (
                    <li key={m.metric}><strong>{m.metric}:</strong> {m.reason}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default PerformanceToolsModal;

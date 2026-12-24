import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  History,
  Loader2,
  Play,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { ProjectFile } from '../../types/files';
import { VscSelect } from '../ui/vscPrimitives';
import {
  ALL_AUDIT_CATEGORIES,
  AUDIT_VIEWPORT_PRESETS,
  type AuditCategory,
  type AuditExecutionMode,
  type AuditFinding,
  type AuditRunResult,
  type AuditSeverity,
  type AuditViewport,
} from '../../services/audit/auditTypes';
import {
  AUDIT_BRIDGE_CHANNEL,
  AUDIT_BRIDGE_VERSION,
  auditProjectSource,
  compareAuditRuns,
  validateAuditBridgeMessage,
} from '../../services/audit/auditRules';
import {
  clearProjectAuditHistory,
  deleteProjectAuditRun,
  exportAuditReportHtml,
  exportAuditReportJson,
  listProjectAuditHistory,
  loadAuditSettings,
  saveProjectAuditRun,
} from '../../services/audit/auditHistoryStore';

export interface WebsiteQualityAuditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  files: ProjectFile[];
  previewIframeRef?: React.RefObject<HTMLIFrameElement | null>;
  isStaticSrcDocPreview: boolean;
  onNavigateToSource: (path: string, line?: number, column?: number) => void;
}

const CATEGORY_LABELS: Record<AuditCategory, string> = {
  seo: 'SEO',
  accessibility: 'Accessibility',
  performance: 'Performance',
  html: 'HTML Best Practices',
};

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const WebsiteQualityAuditorModal: React.FC<WebsiteQualityAuditorModalProps> = ({
  isOpen,
  onClose,
  projectId,
  projectName,
  files,
  previewIframeRef,
  isStaticSrcDocPreview,
  onNavigateToSource,
}) => {
  const initialSettings = useMemo(() => loadAuditSettings(), []);
  const [activeTab, setActiveTab] = useState<'findings' | 'metrics' | 'history'>('findings');
  const [selectedCategories, setSelectedCategories] = useState<AuditCategory[]>(
    initialSettings.defaultCategories,
  );
  const [selectedViewportLabel, setSelectedViewportLabel] = useState<string>(
    AUDIT_VIEWPORT_PRESETS[0].label,
  );
  const [severityFilter, setSeverityFilter] = useState<'all' | AuditSeverity>('all');
  const [searchText, setSearchText] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [currentRun, setCurrentRun] = useState<AuditRunResult | null>(null);
  const [previousRun, setPreviousRun] = useState<AuditRunResult | null>(null);
  const [history, setHistory] = useState<AuditRunResult[]>([]);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const activeRunIdRef = useRef<string | null>(null);
  const pendingTimerRef = useRef<number | null>(null);
  const messageListenerRef = useRef<((ev: MessageEvent) => void) | null>(null);

  const cleanupPendingAudit = useCallback(() => {
    activeRunIdRef.current = null;
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    if (messageListenerRef.current) {
      window.removeEventListener('message', messageListenerRef.current);
      messageListenerRef.current = null;
    }
    setIsRunning(false);
  }, []);

  useEffect(() => {
    return () => {
      cleanupPendingAudit();
    };
  }, [cleanupPendingAudit, projectId]);

  useEffect(() => {
    if (!isOpen) {
      cleanupPendingAudit();
      return;
    }
    setHistory(listProjectAuditHistory(projectId));
    setConfirmClearHistory(false);
  }, [isOpen, projectId, cleanupPendingAudit]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, onClose]);

  const selectedViewport: AuditViewport = useMemo(
    () =>
      AUDIT_VIEWPORT_PRESETS.find((v) => v.label === selectedViewportLabel) ??
      AUDIT_VIEWPORT_PRESETS[0],
    [selectedViewportLabel],
  );

  const toggleCategory = (cat: AuditCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const finalizeRun = useCallback(
    (run: AuditRunResult) => {
      if (activeRunIdRef.current !== run.runId) return;
      cleanupPendingAudit();
      setPreviousRun((prev) => prev ?? currentRun);
      setCurrentRun(run);
      const saved = saveProjectAuditRun(run, loadAuditSettings().maxHistoryPerProject);
      if (!saved.ok && saved.error) {
        toast.error(saved.error);
      }
      setHistory(listProjectAuditHistory(projectId));
    },
    [cleanupPendingAudit, currentRun, projectId],
  );

  const handleRunAudit = useCallback(() => {
    if (selectedCategories.length === 0) {
      toast.error('Select at least one audit category.');
      return;
    }
    cleanupPendingAudit();
    const settings = loadAuditSettings();
    const runId = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRunIdRef.current = runId;
    setIsRunning(true);
    setPreviousRun(currentRun);

    const iframe = previewIframeRef?.current ?? null;
    const canProbeRenderedDom = Boolean(
      isStaticSrcDocPreview && iframe && iframe.contentWindow,
    );

    const measuredRect = iframe ? iframe.getBoundingClientRect() : null;
    const measuredWidth = measuredRect ? Math.round(measuredRect.width) : 0;
    const measuredHeight = measuredRect ? Math.round(measuredRect.height) : 0;
    const hasMeasuredFrame = canProbeRenderedDom && measuredWidth > 0 && measuredHeight > 0;
    const effectiveViewport: AuditViewport = hasMeasuredFrame
      ? {
          label: 'Measured Preview',
          width: measuredWidth,
          height: measuredHeight,
          measured: true,
          requestedLabel: selectedViewport.label,
        }
      : {
          ...selectedViewport,
          measured: false,
        };
    const viewportNote =
      hasMeasuredFrame &&
      (measuredWidth !== selectedViewport.width || measuredHeight !== selectedViewport.height)
        ? `Viewport resizing is not applied during audit. Requested "${selectedViewport.label} (${selectedViewport.width}x${selectedViewport.height})"; measured preview frame is ${measuredWidth}x${measuredHeight}.`
        : !hasMeasuredFrame
          ? `Preview frame dimensions unavailable; showing requested preset "${selectedViewport.label} (${selectedViewport.width}x${selectedViewport.height})" as reference only.`
          : null;

    const sourceRes = auditProjectSource(files, {
      projectId,
      runId,
      categories: selectedCategories,
      viewport: effectiveViewport,
      maxFindings: settings.maxFindingsPerRun,
    });

    if (!canProbeRenderedDom) {
      const mode: AuditExecutionMode = 'source-only';
      const run: AuditRunResult = {
        runId,
        projectId,
        projectName,
        timestamp: Date.now(),
        categories: [...selectedCategories],
        mode,
        viewport: effectiveViewport,
        findings: sourceRes.findings,
        metrics: selectedCategories.includes('performance')
          ? [
              {
                id: 'runtime-perf',
                label: 'Preview Performance Timing',
                value: null,
                unit: 'ms',
                classification: 'unavailable',
                note: 'Live rendered preview is inaccessible or cross-origin. Showing source-only findings.',
              },
            ]
          : [],
        unavailableNotes: [
          'Rendered DOM audit unavailable (cross-origin preview or no active static srcDoc frame). Source-level checks only.',
          ...(viewportNote ? [viewportNote] : []),
        ],
        manualReviewCount: sourceRes.findings.filter((f) => f.classification === 'manual-review').length,
        truncated: sourceRes.truncated,
      };
      finalizeRun(run);
      return;
    }

    const expectedWindow = iframe!.contentWindow!;
    const onMessage = (ev: MessageEvent) => {
      const validated = validateAuditBridgeMessage(
        { source: ev.source, origin: ev.origin, data: ev.data },
        {
          expectedSource: expectedWindow,
          expectedOrigin: 'null',
          expectedProjectId: projectId,
          expectedRunId: runId,
          maxFindings: settings.maxFindingsPerRun,
        },
      );
      if (!validated.ok) return;

      const resolvedViewport: AuditViewport = validated.envelope.logicalViewport
        ? {
            label: 'Measured Preview',
            width: validated.envelope.logicalViewport.width,
            height: validated.envelope.logicalViewport.height,
            measured: true,
            requestedLabel: selectedViewport.label,
          }
        : effectiveViewport;
      const resolvedViewportNote =
        validated.envelope.logicalViewport &&
        (validated.envelope.logicalViewport.width !== selectedViewport.width ||
          validated.envelope.logicalViewport.height !== selectedViewport.height)
          ? `Viewport resizing is not applied during audit. Requested "${selectedViewport.label} (${selectedViewport.width}x${selectedViewport.height})"; logical CSS preview viewport is ${validated.envelope.logicalViewport.width}x${validated.envelope.logicalViewport.height}.`
          : viewportNote;

      const combinedFindings: AuditFinding[] = [
        ...sourceRes.findings,
        ...validated.envelope.findings.map((f) => ({ ...f, viewport: resolvedViewport })),
      ].slice(0, settings.maxFindingsPerRun);

      finalizeRun({
        runId,
        projectId,
        projectName,
        timestamp: Date.now(),
        categories: [...selectedCategories],
        mode: 'rendered-dom',
        viewport: resolvedViewport,
        findings: combinedFindings,
        metrics: validated.envelope.metrics,
        unavailableNotes: [
          ...validated.envelope.unavailableNotes,
          ...(resolvedViewportNote ? [resolvedViewportNote] : []),
        ],
        manualReviewCount: combinedFindings.filter((f) => f.classification === 'manual-review').length,
        truncated: sourceRes.truncated || validated.envelope.truncated,
      });
    };

    messageListenerRef.current = onMessage;
    window.addEventListener('message', onMessage);

    // Fallback timeout if iframe probe does not answer (e.g., JS error or frame reloading)
    pendingTimerRef.current = window.setTimeout(() => {
      if (activeRunIdRef.current !== runId) return;
      finalizeRun({
        runId,
        projectId,
        projectName,
        timestamp: Date.now(),
        categories: [...selectedCategories],
        mode: 'limited',
        viewport: effectiveViewport,
        findings: sourceRes.findings,
        metrics: [],
        unavailableNotes: [
          'Rendered DOM probe timed out. Displaying static source-level findings only.',
          ...(viewportNote ? [viewportNote] : []),
        ],
        manualReviewCount: sourceRes.findings.filter((f) => f.classification === 'manual-review').length,
        truncated: sourceRes.truncated,
      });
    }, 1800);

    try {
      expectedWindow.postMessage(
        {
          channel: AUDIT_BRIDGE_CHANNEL,
          version: AUDIT_BRIDGE_VERSION,
          type: 'audit-request',
          projectId,
          runId,
          categories: selectedCategories,
          maxFindings: settings.maxFindingsPerRun,
        },
        '*',
      );
    } catch {
      finalizeRun({
        runId,
        projectId,
        projectName,
        timestamp: Date.now(),
        categories: [...selectedCategories],
        mode: 'source-only',
        viewport: effectiveViewport,
        findings: sourceRes.findings,
        metrics: [],
        unavailableNotes: [
          'Could not message preview iframe. Displaying source-level findings only.',
          ...(viewportNote ? [viewportNote] : []),
        ],
        manualReviewCount: sourceRes.findings.filter((f) => f.classification === 'manual-review').length,
        truncated: sourceRes.truncated,
      });
    }
  }, [
    selectedCategories,
    cleanupPendingAudit,
    currentRun,
    files,
    projectId,
    projectName,
    selectedViewport,
    previewIframeRef,
    isStaticSrcDocPreview,
    finalizeRun,
  ]);

  const comparison = useMemo(() => {
    if (!currentRun || !previousRun || previousRun.projectId !== currentRun.projectId) {
      return null;
    }
    return compareAuditRuns(previousRun, currentRun);
  }, [currentRun, previousRun]);

  const filteredFindings = useMemo(() => {
    if (!currentRun) return [];
    const q = searchText.trim().toLowerCase();
    return currentRun.findings.filter((f) => {
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      if (!q) return true;
      return (
        f.title.toLowerCase().includes(q) ||
        f.evidence.toLowerCase().includes(q) ||
        f.category.toLowerCase().includes(q) ||
        (f.sourceRef?.path ?? '').toLowerCase().includes(q)
      );
    });
  }, [currentRun, severityFilter, searchText]);

  if (!isOpen) return null;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="website-audit-modal-title"
      data-testid="website-quality-auditor-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        {/* Header */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--vscode-button-background,#0078d4)]" />
            <h2 id="website-audit-modal-title" className="truncate text-xs font-semibold">
              Website Quality Auditor: {projectName}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Website Quality Auditor"
            data-testid="audit-close-btn"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Controls */}
        <div className="shrink-0 space-y-2 border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              {ALL_AUDIT_CATEGORIES.map((cat) => (
                <label key={cat} className="flex items-center gap-1.5 cursor-pointer text-[11px]">
                  <input
                    type="checkbox"
                    checked={selectedCategories.includes(cat)}
                    onChange={() => toggleCategory(cat)}
                    data-testid={`audit-cat-${cat}`}
                  />
                  <span>{CATEGORY_LABELS[cat]}</span>
                </label>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <div className="w-36">
                <VscSelect
                  ariaLabel="Audit viewport"
                  testId="audit-viewport-select"
                  value={selectedViewportLabel}
                  onChange={setSelectedViewportLabel}
                  options={AUDIT_VIEWPORT_PRESETS.map((v) => ({
                    value: v.label,
                    label: `${v.label} (${v.width}x${v.height})`,
                  }))}
                />
              </div>
              {isRunning ? (
                <button
                  type="button"
                  onClick={cleanupPendingAudit}
                  data-testid="audit-cancel-btn"
                  className="flex items-center gap-1 rounded-[3px] border border-red-500/50 bg-red-950/50 px-3 py-1.5 text-[11px] text-red-200 hover:bg-red-900/60"
                >
                  <Square className="h-3 w-3" />
                  <span>Cancel</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRunAudit}
                  data-testid="audit-run-btn"
                  className="flex items-center gap-1.5 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)]"
                >
                  <Play className="h-3 w-3" />
                  <span>{currentRun ? 'Re-run Audit' : 'Run Audit'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--vscode-tab-inactiveForeground,#aaaaaa)]">
            <span>
              Automated local checks only. Does not certify WCAG conformance, search ranking, or Lighthouse-equivalent scores.
            </span>
            {currentRun && (
              <span data-testid="audit-mode-badge" className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1.5 py-0.5">
                Mode: {currentRun.mode} | {currentRun.viewport.label} ({currentRun.viewport.width}x{currentRun.viewport.height}){currentRun.viewport.measured ? '' : ' (preset ref)'}
              </span>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('findings')}
              data-testid="audit-tab-findings"
              className={`border-b-2 px-3 py-2 text-[11px] font-medium ${
                activeTab === 'findings'
                  ? 'border-[var(--vscode-focusBorder,#0078d4)] text-white'
                  : 'border-transparent text-[var(--vscode-tab-inactiveForeground,#999999)]'
              }`}
            >
              Findings ({currentRun?.findings.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('metrics')}
              data-testid="audit-tab-metrics"
              className={`border-b-2 px-3 py-2 text-[11px] font-medium ${
                activeTab === 'metrics'
                  ? 'border-[var(--vscode-focusBorder,#0078d4)] text-white'
                  : 'border-transparent text-[var(--vscode-tab-inactiveForeground,#999999)]'
              }`}
            >
              Performance ({currentRun?.metrics.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              data-testid="audit-tab-history"
              className={`flex items-center gap-1 border-b-2 px-3 py-2 text-[11px] font-medium ${
                activeTab === 'history'
                  ? 'border-[var(--vscode-focusBorder,#0078d4)] text-white'
                  : 'border-transparent text-[var(--vscode-tab-inactiveForeground,#999999)]'
              }`}
            >
              <History className="h-3 w-3" />
              <span>History ({history.length})</span>
            </button>
          </div>
          {currentRun && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="audit-export-json-btn"
                onClick={() =>
                  downloadFile(
                    `audit-${projectId}-${currentRun.runId}.json`,
                    exportAuditReportJson(currentRun),
                    'application/json',
                  )
                }
                className="flex items-center gap-1 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1 text-[10px] hover:bg-white/10"
              >
                <Download className="h-3 w-3" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="audit-export-html-btn"
                onClick={() =>
                  downloadFile(
                    `audit-${projectId}-${currentRun.runId}.html`,
                    exportAuditReportHtml(currentRun),
                    'text/html',
                  )
                }
                className="flex items-center gap-1 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1 text-[10px] hover:bg-white/10"
              >
                <Download className="h-3 w-3" />
                <span>HTML</span>
              </button>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {isRunning && (
            <div className="flex items-center gap-2 text-[11px] text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Running bounded local audit...</span>
            </div>
          )}

          {currentRun && currentRun.unavailableNotes.length > 0 && (
            <div className="rounded-[4px] border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200 space-y-0.5">
              {currentRun.unavailableNotes.map((note, idx) => (
                <div key={idx}>{note}</div>
              ))}
            </div>
          )}

          {comparison && activeTab === 'findings' && (
            <div
              data-testid="audit-comparison-summary"
              className="flex flex-wrap items-center gap-3 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-3 py-2 text-[11px]"
            >
              <span className="text-emerald-300">Resolved: {comparison.resolved.length}</span>
              <span className="text-amber-300">Persisted: {comparison.persisted.length}</span>
              <span className="text-sky-300">New: {comparison.newlyDetected.length}</span>
              <span className="opacity-75">Unverifiable: {comparison.unverifiable.length}</span>
            </div>
          )}

          {activeTab === 'findings' && (
            <>
              {currentRun && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Filter findings..."
                    data-testid="audit-filter-input"
                    className="flex-1 min-w-[160px] rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2.5 py-1 text-[11px]"
                  />
                  <div className="w-36">
                    <VscSelect
                      ariaLabel="Filter severity"
                      testId="audit-severity-select"
                      value={severityFilter}
                      onChange={(val) => setSeverityFilter(val as 'all' | AuditSeverity)}
                      options={[
                        { value: 'all', label: 'All severities' },
                        { value: 'error', label: 'Errors' },
                        { value: 'warning', label: 'Warnings' },
                        { value: 'info', label: 'Info' },
                        { value: 'manual', label: 'Manual review' },
                      ]}
                    />
                  </div>
                </div>
              )}

              {!currentRun && !isRunning ? (
                <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-6 text-center text-[11px] text-[var(--vscode-tab-inactiveForeground,#999999)]">
                  Select categories and click <strong>Run Audit</strong> to inspect this project preview.
                </div>
              ) : filteredFindings.length === 0 ? (
                <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-4 text-center text-[11px] text-[var(--vscode-tab-inactiveForeground,#999999)]">
                  No findings match the active filters.
                </div>
              ) : (
                <div className="space-y-2" data-testid="audit-findings-list">
                  {filteredFindings.map((f) => (
                    <div
                      key={f.id}
                      data-testid={`audit-finding-${f.ruleId}`}
                      className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] uppercase">
                            {f.category}
                          </span>
                          <span
                            className={`rounded-[2px] px-1.5 py-0.5 text-[10px] uppercase ${
                              f.severity === 'error'
                                ? 'bg-red-900/50 text-red-200'
                                : f.severity === 'warning'
                                  ? 'bg-amber-900/50 text-amber-200'
                                  : 'bg-neutral-800 text-neutral-300'
                            }`}
                          >
                            {f.severity}
                          </span>
                          <span className="text-[10px] opacity-70">{f.classification}</span>
                        </div>
                        {f.sourceRef ? (
                          <button
                            type="button"
                            onClick={() => {
                              onNavigateToSource(f.sourceRef!.path, f.sourceRef!.line, f.sourceRef!.column);
                              onClose();
                            }}
                            className="text-[10px] text-sky-400 hover:underline font-mono"
                          >
                            {f.sourceRef.path}:{f.sourceRef.line}
                            {f.sourceRef.approximate ? ' (approx)' : ''}
                          </button>
                        ) : (
                          <span className="text-[10px] opacity-65 font-mono">
                            {f.selector ?? 'Source mapping unavailable'}
                          </span>
                        )}
                      </div>
                      <div className="font-semibold text-white">{f.title}</div>
                      <div className="text-[11px] opacity-85">{f.explanation}</div>
                      {f.evidence && (
                        <code className="block rounded-[2px] bg-black/30 px-2 py-1 text-[10px] text-amber-100 break-words">
                          {f.evidence}
                        </code>
                      )}
                      <div className="text-[11px] text-emerald-200/90">Fix: {f.recommendation}</div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {activeTab === 'metrics' && (
            <div className="space-y-2" data-testid="audit-metrics-list">
              {!currentRun || currentRun.metrics.length === 0 ? (
                <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-4 text-[11px] opacity-75">
                  No performance metrics available for this run.
                </div>
              ) : (
                currentRun.metrics.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-3 py-2 text-[11px]"
                  >
                    <div>
                      <div className="font-medium text-white">{m.label}</div>
                      {m.note && <div className="text-[10px] opacity-70">{m.note}</div>}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono font-semibold">
                        {m.value !== null ? `${m.value} ${m.unit}` : 'Unavailable'}
                      </div>
                      <div className="text-[10px] opacity-70">{m.classification}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'history' && (
            <div className="space-y-2" data-testid="audit-history-list">
              {history.length > 0 && (
                <div className="flex justify-end">
                  {!confirmClearHistory ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearHistory(true)}
                      className="rounded-[2px] border border-red-500/40 px-2 py-1 text-[11px] text-red-200 hover:bg-red-900/40"
                    >
                      Clear Project History
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        clearProjectAuditHistory(projectId);
                        setHistory([]);
                        setConfirmClearHistory(false);
                      }}
                      className="rounded-[2px] border border-red-500/70 bg-red-700 px-2 py-1 text-[11px] text-white"
                    >
                      Confirm Clear History
                    </button>
                  )}
                </div>
              )}
              {history.length === 0 ? (
                <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-4 text-[11px] opacity-75">
                  No saved audit runs for {projectName}.
                </div>
              ) : (
                history.map((run) => (
                  <div
                    key={run.runId}
                    className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-3 py-2 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setPreviousRun(currentRun);
                        setCurrentRun(run);
                        setActiveTab('findings');
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="font-medium text-white truncate">
                        {run.viewport.label} ({run.viewport.width}x{run.viewport.height}) : {run.findings.length} finding(s)
                      </div>
                      <div className="text-[10px] opacity-70">
                        {new Date(run.timestamp).toLocaleString()} | {run.mode}
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete audit run ${run.runId}`}
                      onClick={() => {
                        deleteProjectAuditRun(projectId, run.runId);
                        setHistory(listProjectAuditHistory(projectId));
                      }}
                      className="rounded-[2px] p-1 text-red-300 hover:bg-red-900/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default WebsiteQualityAuditorModal;

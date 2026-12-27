import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  Clock,
  Download,
  FileCode,
  GitCompare,
  History,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  TestTube2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { diagnosticsService } from '../../services/diagnostics/diagnosticsService';
import { mapCompilerDiagnosticsToProblems } from '../../services/orchestration/debugAndTest';
import type { ProjectFile } from '../../types/files';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';
import {
  clearErrorTimeline,
  deleteGeneratedTest,
  deleteInputVariant,
  getDebugLabState,
  hydrateDebugLabProject,
  recordBuildTrail,
  recordRun,
  resetDeterminismConfig,
  saveDeterminismConfig,
  saveGeneratedTest,
  saveInputVariant,
  saveOutputComparison,
  setErrorCollectionPaused,
  subscribeDebugLab,
  type ProjectDebugLabState,
} from '../../services/debugLab/debugLabStore';
import type {
  ErrorTimelineEntry,
  ErrorTimelineSource,
  GeneratedTestRecord,
  OutputCompareMode,
  OutputCompareStatus,
  OutputDiffItem,
  RunRecord,
  TestAssertion,
  TestAssertionKind,
} from '../../services/debugLab/debugLabTypes';
import {
  buildRedactedComparisonExport,
  compareExpectedVsActual,
  parseExportedComparison,
} from '../../services/debugLab/outputCompare';
import { runLocalStaticBuildCheck } from '../../services/debugLab/localBuildCheck';
import { buildDeterminismShimScript, runInIsolatedJsSandbox } from '../../services/debugLab/deterministicRunner';
import {
  buildStandaloneNodeTestSource,
  executeGeneratedTest,
  generateAssertionsFromRun,
} from '../../services/debugLab/testRunner';

export type DebugLabTab = 'timeline' | 'trail' | 'compare' | 'determinism' | 'patch' | 'tests';

export interface DebugAndRunLabModalProps {
  isOpen: boolean;
  initialTab?: DebugLabTab;
  projectId: string;
  projectName: string;
  projectFiles: ProjectFile[];
  activeFilePath?: string | null;
  onNavigateToLocation: (path: string, line?: number, column?: number) => void;
  onCreateOrUpdateProjectFile?: (path: string, content: string) => void;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

const TABS: Array<{ id: DebugLabTab; label: string; issue: string }> = [
  { id: 'timeline', label: 'Error Timeline', issue: '#51' },
  { id: 'trail', label: 'Error Trail', issue: '#122' },
  { id: 'compare', label: 'Expected vs Actual', issue: '#52' },
  { id: 'determinism', label: 'Time & Seed', issue: '#53' },
  { id: 'patch', label: 'Patch & Rerun', issue: '#123' },
  { id: 'tests', label: 'Run Tests', issue: '#126' },
];

const DEFAULT_FALLBACK_ENTRY_CODE = `// Return value via window.__GB_OUTPUT__ or define function run(input)
function run(input) {
  return {
    now: new Date().toISOString(),
    rand: Number(Math.random().toFixed(6)),
    input: input,
  };
}`;

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export const DebugAndRunLabModal: React.FC<DebugAndRunLabModalProps> = ({
  isOpen,
  initialTab = 'timeline',
  projectId,
  projectName,
  projectFiles,
  activeFilePath,
  onNavigateToLocation,
  onCreateOrUpdateProjectFile,
  onClose,
  onRestoreFocus,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const isGuest = isGuestProjectId(projectId);
  const [activeTab, setActiveTab] = useState<DebugLabTab>(initialTab);
  const [labState, setLabState] = useState<ProjectDebugLabState>(() => getDebugLabState(projectId));
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Sync tab when explicitly reopened with another initialTab
  useEffect(() => {
    if (isOpen && initialTab) setActiveTab(initialTab);
  }, [isOpen, initialTab]);

  // Hydrate & subscribe strictly scoped to active projectId
  useEffect(() => {
    let mounted = true;
    setLabState(getDebugLabState(projectId));
    void hydrateDebugLabProject(projectId).then((st) => {
      if (mounted) setLabState({ ...st });
    });
    const unsub = subscribeDebugLab(() => {
      if (mounted) setLabState({ ...getDebugLabState(projectId) });
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, [projectId]);

  // Focus capture & restore
  useEffect(() => {
    if (!isOpen) return;
    const prev = document.activeElement;
    lastFocusedRef.current =
      prev instanceof HTMLElement && prev !== document.body && prev !== document.documentElement
        ? prev
        : null;
    const t = window.setTimeout(() => closeBtnRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(t);
      const target = lastFocusedRef.current;
      if (target && target.isConnected) {
        window.requestAnimationFrame(() => target.focus());
      } else if (onRestoreFocus) {
        window.requestAnimationFrame(() => onRestoreFocus());
      }
    };
  }, [isOpen, onRestoreFocus]);

  // Confirm dialogs state
  const [confirmClearErrorsOpen, setConfirmClearErrorsOpen] = useState(false);
  const [confirmSaveTestFile, setConfirmSaveTestFile] = useState<GeneratedTestRecord | null>(null);

  // Escape & Tab trap
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmClearErrorsOpen) setConfirmClearErrorsOpen(false);
        else if (confirmSaveTestFile) setConfirmSaveTestFile(null);
        else onClose();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose, confirmClearErrorsOpen, confirmSaveTestFile]);

  // Discover JS entry files for sandbox execution
  const jsFiles = useMemo(
    () => projectFiles.filter((f) => /\.(?:m?js)$/i.test(f.path)),
    [projectFiles],
  );
  const defaultEntryFile = useMemo(() => {
    if (activeFilePath && /\.(?:m?js)$/i.test(activeFilePath)) return activeFilePath;
    return (
      jsFiles.find((f) => /(?:^|\/)(?:main|script|index)\.m?js$/i.test(f.path))?.path ??
      jsFiles[0]?.path ??
      ''
    );
  }, [activeFilePath, jsFiles]);

  const [entryFile, setEntryFile] = useState(defaultEntryFile);
  useEffect(() => {
    setEntryFile(defaultEntryFile);
  }, [defaultEntryFile, projectId]);

  const getEntryCode = useCallback(
    (targetPath?: string): { path: string; code: string } => {
      const wanted = targetPath || entryFile;
      const found = projectFiles.find((f) => f.path === wanted);
      if (found) return { path: found.path, code: found.content ?? '' };
      if (jsFiles[0]) return { path: jsFiles[0].path, code: jsFiles[0].content ?? '' };
      return { path: '(inline-demo.js)', code: DEFAULT_FALLBACK_ENTRY_CODE };
    },
    [entryFile, projectFiles, jsFiles],
  );

  // ==================== #51 Error Timeline state ====================
  const [errSourceFilter, setErrSourceFilter] = useState<ErrorTimelineSource | 'all'>('all');
  const [errRunFilter, setErrRunFilter] = useState<string>('all');
  const [errGroupMode, setErrGroupMode] = useState<'chronological' | 'source' | 'run'>('chronological');
  const [errSearch, setErrSearch] = useState('');
  const [viewPaused, setViewPaused] = useState(false);
  const [frozenErrors, setFrozenErrors] = useState<ErrorTimelineEntry[] | null>(null);

  const displayedErrorsSource = viewPaused && frozenErrors ? frozenErrors : labState.errors;
  const availableRunIds = useMemo(
    () => Array.from(new Set(displayedErrorsSource.map((e) => e.runId))),
    [displayedErrorsSource],
  );
  const filteredErrors = useMemo(() => {
    const q = errSearch.trim().toLowerCase();
    return displayedErrorsSource.filter((e) => {
      if (errSourceFilter !== 'all' && e.source !== errSourceFilter) return false;
      if (errRunFilter !== 'all' && e.runId !== errRunFilter) return false;
      if (q) {
        return (
          e.message.toLowerCase().includes(q) ||
          (e.path ?? '').toLowerCase().includes(q) ||
          e.source.toLowerCase().includes(q) ||
          e.runId.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [displayedErrorsSource, errSourceFilter, errRunFilter, errSearch]);

  const groupedErrors = useMemo(() => {
    if (errGroupMode === 'chronological') return [{ key: 'All Errors (Newest First)', items: filteredErrors }];
    const map = new Map<string, ErrorTimelineEntry[]>();
    for (const e of filteredErrors) {
      const k = errGroupMode === 'source' ? e.source.toUpperCase() : e.runId;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(e);
    }
    return Array.from(map.entries()).map(([key, items]) => ({ key, items }));
  }, [filteredErrors, errGroupMode]);

  // ==================== #122 Build Trail state ====================
  const [selectedBuildId, setSelectedBuildId] = useState<string | null>(null);
  const activeBuild = useMemo(
    () =>
      (selectedBuildId ? labState.builds.find((b) => b.buildId === selectedBuildId) : undefined) ??
      labState.builds[0] ??
      null,
    [labState.builds, selectedBuildId],
  );

  const handleRunBuildCheck = () => {
    setErrorMsg(null);
    const startedAt = Date.now();
    const res = runLocalStaticBuildCheck(projectFiles);
    const completedAt = Date.now();
    const rec = recordBuildTrail({
      projectId,
      toolchainId: 'local-static-check',
      language: 'web-js-css-html',
      label: `Local Static Check (${projectFiles.length} files)`,
      status: res.ok ? 'succeeded' : 'failed',
      startedAt,
      completedAt,
      diagnostics: res.diagnostics,
      summary: res.summary,
    });
    diagnosticsService.setBuildDiagnostics(
      mapCompilerDiagnosticsToProblems(
        res.diagnostics.map((d) => ({
          file: d.path || 'project',
          line: d.line ?? 1,
          column: d.column ?? 1,
          severity: d.severity,
          code: d.code !== undefined ? String(d.code) : undefined,
          message: d.message,
          source: 'local-static-check',
        })),
        projectId,
      ),
      projectId,
    );
    setSelectedBuildId(rec.buildId);
    setStatusMsg(res.summary);
  };

  // ==================== #52 Expected vs Actual state ====================
  const [cmpRunId, setCmpRunId] = useState<string>('');
  const [cmpMode, setCmpMode] = useState<OutputCompareMode>('text');
  const [cmpExpected, setCmpExpected] = useState('');
  const [cmpActualOverride, setCmpActualOverride] = useState<string | null>(null);
  const [cmpFields, setCmpFields] = useState('token,apiKey,password,secret');
  const [cmpValues, setCmpValues] = useState('');
  const [cmpResult, setCmpResult] = useState<{
    status: OutputCompareStatus;
    summary: string;
    diffs: OutputDiffItem[];
    actualText: string;
    redactedInfo?: string;
  } | null>(null);

  const selectedCmpRun = useMemo(
    () => labState.runs.find((r) => r.runId === cmpRunId) ?? labState.runs[0] ?? null,
    [labState.runs, cmpRunId],
  );

  const handleRunCompare = () => {
    setErrorMsg(null);
    const actualText = cmpActualOverride ?? (selectedCmpRun ? selectedCmpRun.output || selectedCmpRun.stdout : '');
    const runStatus = cmpActualOverride !== null ? 'succeeded' : selectedCmpRun?.status;
    const out = compareExpectedVsActual({
      expectedText: cmpExpected,
      actualText,
      mode: cmpMode,
      runStatus,
    });
    setCmpResult({ ...out, actualText });
    if (selectedCmpRun) {
      saveOutputComparison({
        projectId,
        runId: selectedCmpRun.runId,
        mode: cmpMode,
        status: out.status,
        expectedText: cmpExpected,
        actualText,
        summary: out.summary,
        diffs: out.diffs,
        redactedFields: cmpFields.split(',').map((s) => s.trim()).filter(Boolean),
        redactedValues: cmpValues.split(',').map((s) => s.trim()).filter(Boolean),
      });
    }
    setStatusMsg(out.summary);
  };

  const handleExportComparison = () => {
    if (!cmpResult) return;
    const payload = buildRedactedComparisonExport({
      mode: cmpMode,
      status: cmpResult.status,
      summary: cmpResult.summary,
      expectedText: cmpExpected,
      actualText: cmpResult.actualText,
      diffs: cmpResult.diffs,
      redactedFields: cmpFields.split(','),
      redactedValues: cmpValues.split(','),
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gb-coder-compare-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusMsg('Exported redacted comparison JSON locally.');
  };

  const handleImportComparisonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseExportedComparison(text);
      if (!parsed.ok || !parsed.payload) {
        setErrorMsg(parsed.error ?? 'Failed to parse comparison export.');
        return;
      }
      const p = parsed.payload;
      setCmpMode(p.mode);
      setCmpExpected(p.expectedText);
      setCmpActualOverride(p.actualText);
      setCmpResult({
        status: p.status,
        summary: p.summary,
        diffs: p.diffs,
        actualText: p.actualText,
        redactedInfo: `Imported export (fields redacted: ${p.redactionApplied.fields.join(', ') || 'none'}, values: ${p.redactionApplied.valueCount})`,
      });
      setStatusMsg('Loaded exported comparison JSON.');
      setErrorMsg(null);
    } catch {
      setErrorMsg('Unable to read comparison export file.');
    }
  };

  // ==================== #53 Determinism state ====================
  const [detIsoInput, setDetIsoInput] = useState(labState.determinism.fixedIsoDate);
  const [detSeedInput, setDetSeedInput] = useState(labState.determinism.seed);
  useEffect(() => {
    setDetIsoInput(labState.determinism.fixedIsoDate);
    setDetSeedInput(labState.determinism.seed);
  }, [labState.determinism.fixedIsoDate, labState.determinism.seed]);

  // ==================== #123 Patch Input & Rerun state ====================
  const [baseInputText, setBaseInputText] = useState('{"value": 10}');
  const [baseInputFormat, setBaseInputFormat] = useState<'json' | 'text'>('json');
  const [variantName, setVariantName] = useState('');
  const [variantInputText, setVariantInputText] = useState('{"value": 25}');
  const [sourceRunForPatchId, setSourceRunForPatchId] = useState<string>('');

  const selectedSourceRun = useMemo(
    () => labState.runs.find((r) => r.runId === sourceRunForPatchId) ?? labState.runs[0] ?? null,
    [labState.runs, sourceRunForPatchId],
  );

  const executeSandboxAndRecord = async (opts: {
    label: string;
    inputText: string;
    inputFormat: 'json' | 'text';
    variantId?: string;
    parentRunId?: string;
  }): Promise<RunRecord> => {
    const { path: targetPath, code } = getEntryCode();
    const det = getDebugLabState(projectId).determinism;
    const startedAt = Date.now();
    const exec = await runInIsolatedJsSandbox({
      code,
      inputText: opts.inputText,
      inputFormat: opts.inputFormat,
      entryFile: targetPath,
      determinism: det.enabled ? det : null,
    });
    const completedAt = Date.now();
    const rec = recordRun({
      projectId,
      runtimeId: 'js-isolated-sandbox',
      runType: 'js-sandbox',
      label: opts.label,
      entryFile: targetPath,
      inputText: opts.inputText,
      inputFormat: opts.inputFormat,
      stdout: exec.stdout,
      stderr: exec.stderr,
      output: exec.output || exec.stdout,
      exitCode: exec.exitCode,
      diagnostics: exec.diagnostics,
      determinism: det.enabled
        ? { enabled: true, fixedIsoDate: det.fixedIsoDate, seed: det.seed }
        : { enabled: false },
      startedAt,
      completedAt,
      durationMs: exec.durationMs,
      status: exec.cancelled ? 'cancelled' : exec.ok ? 'succeeded' : 'failed',
      cancelled: exec.cancelled,
      variantId: opts.variantId,
      parentRunId: opts.parentRunId,
    });
    return rec;
  };

  const handleRunOriginal = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const rec = await executeSandboxAndRecord({
        label: `Run ${entryFile || 'inline-demo.js'}`,
        inputText: baseInputText,
        inputFormat: baseInputFormat,
      });
      setSourceRunForPatchId(rec.runId);
      setCmpRunId(rec.runId);
      setCmpActualOverride(null);
      setTestSourceRunId(rec.runId);
      setVariantInputText(rec.inputText);
      if (rec.status === 'succeeded') {
        setStatusMsg(`Run ${rec.runId} succeeded (${rec.durationMs} ms).`);
      } else {
        setErrorMsg(`Run ${rec.runId} ${rec.status}: ${rec.stderr || 'See Error Timeline.'}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRunAndSaveVariant = async () => {
    if (!selectedSourceRun) {
      setErrorMsg('Execute an original run first before creating an input variant.');
      return;
    }
    const cleanName = variantName.trim() || `Variant ${labState.variants.length + 1}`;
    setBusy(true);
    setErrorMsg(null);
    try {
      const saved = saveInputVariant({
        projectId,
        sourceRunId: selectedSourceRun.runId,
        name: cleanName,
        entryFile: selectedSourceRun.entryFile ?? entryFile,
        inputText: variantInputText,
        inputFormat: selectedSourceRun.inputFormat,
      });
      const rec = await executeSandboxAndRecord({
        label: `Variant: ${cleanName}`,
        inputText: variantInputText,
        inputFormat: selectedSourceRun.inputFormat,
        variantId: saved.id,
        parentRunId: selectedSourceRun.runId,
      });
      saveInputVariant({
        id: saved.id,
        projectId,
        sourceRunId: selectedSourceRun.runId,
        name: cleanName,
        entryFile: rec.entryFile,
        inputText: variantInputText,
        inputFormat: selectedSourceRun.inputFormat,
        lastRunId: rec.runId,
        lastOutput: rec.output || rec.stdout,
        lastStdout: rec.stdout,
        lastStderr: rec.stderr,
        lastExitCode: rec.exitCode,
        lastStatus: rec.status,
        lastDurationMs: rec.durationMs,
      });
      setVariantName('');
      if (rec.status === 'succeeded') {
        setStatusMsg(`Variant "${cleanName}" executed (${rec.durationMs} ms). Original input and source untouched.`);
      } else {
        setErrorMsg(`Variant "${cleanName}" failed; previous results preserved.`);
      }
    } finally {
      setBusy(false);
    }
  };

  // ==================== #126 Generate Test state ====================
  const [testSourceRunId, setTestSourceRunId] = useState<string>('');
  const [draftTestName, setDraftTestName] = useState('');
  const [draftAssertions, setDraftAssertions] = useState<TestAssertion[]>([]);
  const [draftUseDet, setDraftUseDet] = useState(false);

  const selectedTestSourceRun = useMemo(
    () => labState.runs.find((r) => r.runId === testSourceRunId) ?? labState.runs[0] ?? null,
    [labState.runs, testSourceRunId],
  );

  const handleGenerateDraft = () => {
    if (!selectedTestSourceRun) {
      setErrorMsg('Execute a run first to generate assertions.');
      return;
    }
    setDraftTestName(`Test from ${selectedTestSourceRun.label}`);
    setDraftAssertions(generateAssertionsFromRun(selectedTestSourceRun));
    setDraftUseDet(Boolean(selectedTestSourceRun.determinism?.enabled));
    setStatusMsg('Draft assertions generated from real run output. Review and click Save Test.');
  };

  const handleSaveGeneratedTest = () => {
    if (!selectedTestSourceRun) {
      setErrorMsg('Select a source run first.');
      return;
    }
    if (draftAssertions.length === 0) {
      setErrorMsg('Add at least one assertion before saving.');
      return;
    }
    const det = selectedTestSourceRun.determinism;
    saveGeneratedTest({
      projectId,
      sourceRunId: selectedTestSourceRun.runId,
      name: draftTestName.trim() || `Test from ${selectedTestSourceRun.runId}`,
      entryFile: selectedTestSourceRun.entryFile ?? entryFile,
      inputText: selectedTestSourceRun.inputText,
      inputFormat: selectedTestSourceRun.inputFormat,
      useDeterminism: draftUseDet && Boolean(det?.enabled),
      determinism:
        det?.enabled && det.fixedIsoDate && det.seed
          ? { enabled: true, fixedIsoDate: det.fixedIsoDate, seed: det.seed }
          : undefined,
      assertions: draftAssertions,
    });
    setStatusMsg('Saved reusable runnable test.');
  };

  const handleExecuteSavedTest = async (testRec: GeneratedTestRecord) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const { code } = getEntryCode(testRec.entryFile);
      const runId = `trun-${Date.now().toString(36)}`;
      const result = await executeGeneratedTest(testRec, code, runId);
      saveGeneratedTest({ ...testRec, lastResult: result });
      recordRun({
        runId,
        projectId,
        runtimeId: 'js-isolated-sandbox',
        runType: 'test',
        label: `Test: ${testRec.name}`,
        entryFile: testRec.entryFile,
        inputText: testRec.inputText,
        inputFormat: testRec.inputFormat,
        stdout: result.actualOutput,
        stderr: result.actualStderr,
        output: result.actualOutput,
        exitCode: result.exitCode,
        diagnostics: [],
        startedAt: result.executedAt - result.durationMs,
        completedAt: result.executedAt,
        durationMs: result.durationMs,
        status: result.passed ? 'succeeded' : 'failed',
        cancelled: false,
      });
      if (result.passed) {
        setStatusMsg(`Test "${testRec.name}" PASSED (${result.outcomes.length}/${result.outcomes.length} assertions).`);
      } else {
        setErrorMsg(`Test "${testRec.name}" FAILED: ${result.error ?? 'Assertion mismatch.'}`);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!isOpen) return null;

  const jsEntryOptions =
    jsFiles.length > 0
      ? jsFiles.map((f) => ({ value: f.path, label: f.path }))
      : [{ value: '', label: '(inline-demo.js — no .js file in project)' }];
  const runOptions = labState.runs.map((r) => ({
    value: r.runId,
    label: `${r.label} (${r.status}, ${r.runId.slice(-6)})`,
  }));

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-2 sm:p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !confirmClearErrorsOpen && !confirmSaveTestFile) onClose();
      }}
    >
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => void handleImportComparisonFile(e)}
        data-testid="dl-compare-import-input"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="debug-lab-modal"
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-stroke-strong bg-surface-raised text-content-primary shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stroke-subtle px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Bug className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <h2 id={titleId} className="text-sm font-semibold sm:text-base">
                Debug &amp; Run Lab
              </h2>
              <VscBadge tone={isGuest ? 'warning' : 'accent'} testId="dl-context-badge">
                {isGuest ? 'GUEST MEMORY ONLY' : 'LOCAL INDEXEDDB'}
              </VscBadge>
              {labState.determinism.enabled && (
                <VscBadge tone="warning" testId="dl-determinism-active-badge">
                  FIXED TIME &amp; SEED ON
                </VscBadge>
              )}
            </div>
            <p className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {projectName} | Isolated sandbox runs, error timeline, build trail, output diff, and runnable tests.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Debug and Run Lab dialog"
            data-testid="dl-close-btn"
            className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tab Bar */}
        <div
          role="tablist"
          aria-label="Debug and Run Lab tools"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-stroke-subtle bg-surface-base px-3 py-1.5"
        >
          {TABS.map((t) => {
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`dl-tab-${t.id}`}
                onClick={() => {
                  setActiveTab(t.id);
                  setStatusMsg(null);
                  setErrorMsg(null);
                }}
                className={`flex shrink-0 items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs transition-colors ${
                  selected
                    ? 'border-accent bg-surface-raised font-medium text-content-primary'
                    : 'border-transparent text-content-secondary hover:bg-surface-overlay hover:text-content-primary'
                }`}
              >
                <span>{t.label}</span>
                <span className="font-mono text-[10px] text-content-muted">{t.issue}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs sm:p-4">
          {errorMsg && (
            <div role="alert" data-testid="dl-error-alert" className="mb-3 flex items-start gap-2 rounded border border-danger/50 bg-surface-base p-2.5 text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
          {statusMsg && (
            <div role="status" data-testid="dl-status-alert" className="mb-3 flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-content-primary">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span>{statusMsg}</span>
            </div>
          )}

          {/* TAB 1: #51 Error Timeline */}
          {activeTab === 'timeline' && (
            <div role="tabpanel" data-testid="dl-panel-timeline" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <VscSelect
                    value={errSourceFilter}
                    onChange={(v) => setErrSourceFilter(v as ErrorTimelineSource | 'all')}
                    ariaLabel="Filter errors by source"
                    testId="dl-err-source-filter"
                    className="min-w-[140px]"
                    options={[
                      { value: 'all', label: 'All Sources' },
                      { value: 'preview', label: 'Preview' },
                      { value: 'compiler', label: 'Compiler' },
                      { value: 'runtime', label: 'Runtime' },
                      { value: 'sandbox', label: 'JS Sandbox' },
                      { value: 'terminal', label: 'Terminal' },
                      { value: 'editor', label: 'Editor' },
                    ]}
                  />
                  <VscSelect
                    value={errRunFilter}
                    onChange={(v) => setErrRunFilter(v)}
                    ariaLabel="Filter errors by run"
                    testId="dl-err-run-filter"
                    className="min-w-[140px]"
                    options={[
                      { value: 'all', label: 'All Runs' },
                      ...availableRunIds.map((id) => ({ value: id, label: id })),
                    ]}
                  />
                  <VscSelect
                    value={errGroupMode}
                    onChange={(v) => setErrGroupMode(v as 'chronological' | 'source' | 'run')}
                    ariaLabel="Group error timeline"
                    testId="dl-err-group-select"
                    className="min-w-[140px]"
                    options={[
                      { value: 'chronological', label: 'Chronological' },
                      { value: 'source', label: 'Group by Source' },
                      { value: 'run', label: 'Group by Run' },
                    ]}
                  />
                  <input
                    type="text"
                    value={errSearch}
                    onChange={(e) => setErrSearch(e.target.value)}
                    placeholder="Search errors..."
                    aria-label="Search error timeline"
                    data-testid="dl-err-search"
                    className="h-8 rounded border border-stroke-strong bg-surface-raised px-2.5 text-xs text-content-primary focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <VscButton
                    size="sm"
                    variant={labState.collectionPaused ? 'primary' : 'secondary'}
                    data-testid="dl-err-pause-collection"
                    onClick={() => setErrorCollectionPaused(projectId, !labState.collectionPaused)}
                    icon={labState.collectionPaused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {labState.collectionPaused ? 'Resume Collection' : 'Pause Collection'}
                  </VscButton>
                  <VscButton
                    size="sm"
                    variant={viewPaused ? 'primary' : 'secondary'}
                    data-testid="dl-err-freeze-view"
                    onClick={() => {
                      if (!viewPaused) {
                        setFrozenErrors([...labState.errors]);
                        setViewPaused(true);
                      } else {
                        setFrozenErrors(null);
                        setViewPaused(false);
                      }
                    }}
                  >
                    {viewPaused ? 'Unfreeze View' : 'Freeze View'}
                  </VscButton>
                  <VscButton
                    size="sm"
                    variant="ghost"
                    disabled={labState.errors.length === 0}
                    data-testid="dl-err-clear-btn"
                    onClick={() => setConfirmClearErrorsOpen(true)}
                    icon={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                  >
                    Clear
                  </VscButton>
                </div>
              </div>

              {confirmClearErrorsOpen && (
                <div role="alertdialog" data-testid="dl-err-clear-confirm" className="space-y-2 rounded border border-danger/50 bg-surface-base p-3">
                  <p className="font-medium text-content-primary">
                    Clear {errSourceFilter === 'all' ? 'all' : errSourceFilter} error timeline entries for &quot;{projectName}&quot;? Project source files remain untouched.
                  </p>
                  <div className="flex justify-end gap-2">
                    <VscButton size="sm" variant="secondary" onClick={() => setConfirmClearErrorsOpen(false)}>
                      Cancel
                    </VscButton>
                    <VscButton
                      size="sm"
                      variant="danger"
                      data-testid="dl-err-clear-confirm-btn"
                      onClick={() => {
                        clearErrorTimeline(projectId, errSourceFilter);
                        setFrozenErrors(null);
                        setConfirmClearErrorsOpen(false);
                        setStatusMsg('Selected error timeline history cleared.');
                      }}
                    >
                      Confirm Clear
                    </VscButton>
                  </div>
                </div>
              )}

              <p className="text-[11px] text-content-muted">
                <strong>Pause Collection</strong> drops new incoming events until resumed. <strong>Freeze View</strong> keeps collecting in the background while holding the displayed snapshot steady.
              </p>

              {filteredErrors.length === 0 ? (
                <div className="rounded border border-stroke-subtle bg-surface-base p-6 text-center text-content-muted" data-testid="dl-err-empty">
                  No error timeline entries recorded for the active filter.
                </div>
              ) : (
                <div className="space-y-3" data-testid="dl-err-list">
                  {groupedErrors.map((g) => (
                    <div key={g.key} className="overflow-hidden rounded border border-stroke-subtle bg-surface-base">
                      <div className="flex items-center justify-between border-b border-stroke-subtle px-3 py-1.5 text-[11px] font-medium text-content-secondary">
                        <span>{g.key}</span>
                        <span className="font-mono">{g.items.length} unique</span>
                      </div>
                      <ul className="divide-y divide-stroke-subtle">
                        {g.items.map((item) => (
                          <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 p-2.5" data-testid="dl-err-row">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <VscBadge tone={item.severity === 'error' ? 'danger' : 'warning'}>{item.severity.toUpperCase()}</VscBadge>
                                <VscBadge tone="neutral">{item.source}</VscBadge>
                                <span className="font-mono text-[10px] text-content-muted">x{item.occurrenceCount}</span>
                                <span className="font-mono text-[10px] text-content-muted">{formatTime(item.lastSeenAt)}</span>
                                <span className="font-mono text-[10px] text-content-muted">run:{item.runId}</span>
                              </div>
                              <p className="font-mono text-xs text-content-primary [overflow-wrap:anywhere]">{item.message}</p>
                            </div>
                            {item.path && (
                              <VscButton
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  onNavigateToLocation(item.path!, item.line ?? 1, item.column ?? 1);
                                  onClose();
                                }}
                                icon={<FileCode className="h-3.5 w-3.5" aria-hidden="true" />}
                              >
                                {item.path}:{item.line ?? 1}
                              </VscButton>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: #122 Compiler Error Trail */}
          {activeTab === 'trail' && (
            <div role="tabpanel" data-testid="dl-panel-trail" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <p className="text-[11px] text-content-secondary">
                  Runs real local static syntax checks (JS/CSS/JSON/HTML) and automatically captures WASM/AssemblyScript/C/C++ builds from ToolchainManager.
                </p>
                <VscButton
                  variant="primary"
                  size="sm"
                  data-testid="dl-run-build-check-btn"
                  onClick={handleRunBuildCheck}
                  icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Run Build Check
                </VscButton>
              </div>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-[260px_minmax(0,1fr)]">
                <div className="rounded border border-stroke-subtle bg-surface-base" data-testid="dl-build-history-list">
                  <div className="flex items-center gap-1.5 border-b border-stroke-subtle px-3 py-2 text-[11px] font-medium text-content-secondary">
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Build History ({labState.builds.length})</span>
                  </div>
                  {labState.builds.length === 0 ? (
                    <div className="p-4 text-center text-content-muted">No builds recorded yet.</div>
                  ) : (
                    <ul className="divide-y divide-stroke-subtle">
                      {labState.builds.map((b, idx) => (
                        <li key={b.buildId}>
                          <button
                            type="button"
                            onClick={() => setSelectedBuildId(b.buildId)}
                            data-testid={`dl-build-item-${idx}`}
                            className={`w-full px-3 py-2 text-left hover:bg-surface-overlay ${activeBuild?.buildId === b.buildId ? 'bg-surface-raised' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate font-medium text-content-primary">
                                {idx === 0 ? 'Active: ' : ''}{b.buildId.slice(-8)}
                              </span>
                              <VscBadge tone={b.status === 'succeeded' ? 'success' : b.status === 'cancelled' ? 'neutral' : 'danger'}>
                                {b.status}
                              </VscBadge>
                            </div>
                            <div className="mt-0.5 text-[10px] text-content-muted">
                              {b.errorCount} err | {b.warningCount} warn | {formatTime(b.completedAt)}
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded border border-stroke-subtle bg-surface-base p-3" data-testid="dl-build-detail">
                  {!activeBuild ? (
                    <p className="text-content-muted">Run a build check to capture diagnostics.</p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-subtle pb-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-content-primary">{activeBuild.label}</span>
                            <VscBadge tone={activeBuild.status === 'succeeded' ? 'success' : 'danger'}>
                              {activeBuild.status.toUpperCase()}
                            </VscBadge>
                          </div>
                          <p className="text-[11px] text-content-muted">
                            Build {activeBuild.buildId} | Toolchain: {activeBuild.toolchainId} | {activeBuild.summary}
                          </p>
                        </div>
                      </div>
                      {activeBuild.diagnostics.length === 0 ? (
                        <p className="py-4 text-center text-success">Zero diagnostics in this build.</p>
                      ) : (
                        <ul className="divide-y divide-stroke-subtle">
                          {activeBuild.diagnostics.map((d) => (
                            <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <VscBadge tone={d.severity === 'error' ? 'danger' : 'warning'}>{d.severity}</VscBadge>
                                  <span className="font-mono text-content-primary [overflow-wrap:anywhere]">{d.message}</span>
                                </div>
                                {d.path && (
                                  <div className="mt-0.5 text-[10px] text-content-muted">
                                    {d.path}:{d.line ?? 1}:{d.column ?? 1} {d.code ? `[${d.code}]` : ''}
                                  </div>
                                )}
                              </div>
                              {d.path && (
                                <VscButton
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    onNavigateToLocation(d.path!, d.line ?? 1, d.column ?? 1);
                                    onClose();
                                  }}
                                >
                                  Open Source
                                </VscButton>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: #52 Expected vs Actual */}
          {activeTab === 'compare' && (
            <div role="tabpanel" data-testid="dl-panel-compare" className="space-y-3">
              <div className="flex flex-wrap items-end gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <div className="min-w-[200px] flex-1">
                  <VscSelect
                    label="Completed Run"
                    value={selectedCmpRun?.runId ?? ''}
                    onChange={(v) => {
                      setCmpRunId(v);
                      setCmpActualOverride(null);
                    }}
                    ariaLabel="Select completed run"
                    testId="dl-cmp-run-select"
                    options={runOptions.length > 0 ? runOptions : [{ value: '', label: 'No runs yet — execute in Time & Seed or Patch tab' }]}
                  />
                </div>
                <VscSelect
                  label="Mode"
                  value={cmpMode}
                  onChange={(v) => setCmpMode(v as OutputCompareMode)}
                  ariaLabel="Comparison mode"
                  testId="dl-cmp-mode-select"
                  className="min-w-[110px]"
                  options={[
                    { value: 'text', label: 'Text' },
                    { value: 'json', label: 'JSON' },
                  ]}
                />
                <VscButton variant="primary" size="sm" data-testid="dl-cmp-run-btn" onClick={handleRunCompare} icon={<GitCompare className="h-3.5 w-3.5" aria-hidden="true" />}>
                  Compare
                </VscButton>
                <VscButton variant="secondary" size="sm" disabled={!cmpResult} data-testid="dl-cmp-export-btn" onClick={handleExportComparison} icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}>
                  Export Redacted
                </VscButton>
                <VscButton variant="secondary" size="sm" data-testid="dl-cmp-import-btn" onClick={() => importInputRef.current?.click()} icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}>
                  Reopen Export
                </VscButton>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">Expected Output</span>
                  <textarea
                    value={cmpExpected}
                    onChange={(e) => setCmpExpected(e.target.value)}
                    rows={5}
                    data-testid="dl-cmp-expected"
                    placeholder='{"now": "...", "rand": 0.5}'
                    className="w-full rounded border border-stroke-strong bg-surface-base p-2 font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">
                    Actual Output {cmpActualOverride !== null ? '(from imported export)' : '(from selected run)'}
                  </span>
                  <textarea
                    readOnly
                    value={cmpActualOverride ?? (selectedCmpRun ? selectedCmpRun.output || selectedCmpRun.stdout : '')}
                    rows={5}
                    data-testid="dl-cmp-actual"
                    className="w-full rounded border border-stroke-subtle bg-surface-base p-2 font-mono text-xs text-content-secondary"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">Redact JSON/Field Names (comma-separated)</span>
                  <input
                    type="text"
                    value={cmpFields}
                    onChange={(e) => setCmpFields(e.target.value)}
                    data-testid="dl-cmp-redact-fields"
                    className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">Redact Exact Values (comma-separated)</span>
                  <input
                    type="text"
                    value={cmpValues}
                    onChange={(e) => setCmpValues(e.target.value)}
                    data-testid="dl-cmp-redact-values"
                    placeholder="e.g. secret-123, alice@example.com"
                    className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary"
                  />
                </label>
              </div>

              {cmpResult && (
                <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2" data-testid="dl-cmp-result">
                  <div className="flex flex-wrap items-center gap-2">
                    <VscBadge tone={cmpResult.status === 'match' ? 'success' : 'danger'} testId="dl-cmp-status">
                      {cmpResult.status.toUpperCase()}
                    </VscBadge>
                    <span className="text-content-primary">{cmpResult.summary}</span>
                  </div>
                  {cmpResult.redactedInfo && <p className="text-[11px] text-content-muted">{cmpResult.redactedInfo}</p>}
                  {cmpResult.diffs.length > 0 && (
                    <ul className="max-h-56 divide-y divide-stroke-subtle overflow-y-auto font-mono text-[11px]">
                      {cmpResult.diffs.map((d, i) => (
                        <li key={i} className="grid grid-cols-1 gap-1 py-1 sm:grid-cols-[120px_1fr_1fr]">
                          <span className={d.kind === 'match' ? 'text-success' : 'text-danger'}>
                            {d.kind.toUpperCase()} {d.location}
                          </span>
                          <span className="truncate text-content-secondary">exp: {d.expected ?? '(none)'}</span>
                          <span className="truncate text-content-primary">act: {d.actual ?? '(none)'}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: #53 Fixed Time & Randomness */}
          {activeTab === 'determinism' && (
            <div role="tabpanel" data-testid="dl-panel-determinism" className="space-y-3">
              <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span className="font-semibold text-content-primary">Isolated Project Determinism</span>
                    <VscBadge tone={labState.determinism.enabled ? 'warning' : 'neutral'} testId="dl-det-badge">
                      {labState.determinism.enabled ? 'ENABLED' : 'NORMAL'}
                    </VscBadge>
                  </div>
                  <div className="flex items-center gap-2">
                    <VscButton
                      size="sm"
                      variant={labState.determinism.enabled ? 'danger' : 'primary'}
                      data-testid="dl-det-toggle-btn"
                      onClick={() => {
                        const next = saveDeterminismConfig(projectId, {
                          enabled: !labState.determinism.enabled,
                          fixedIsoDate: detIsoInput,
                          seed: detSeedInput,
                        });
                        window.dispatchEvent(
                          new CustomEvent('gb-coder:determinism-changed', {
                            detail: {
                              projectId,
                              shimScript: next.enabled ? buildDeterminismShimScript(next) : '',
                            },
                          }),
                        );
                        setStatusMsg(next.enabled ? `Deterministic mode ENABLED (${next.fixedIsoDate}, seed "${next.seed}").` : 'Deterministic mode disabled. Normal Date and Math.random resumed.');
                      }}
                    >
                      {labState.determinism.enabled ? 'Disable' : 'Enable'}
                    </VscButton>
                    <VscButton
                      size="sm"
                      variant="secondary"
                      data-testid="dl-det-reset-btn"
                      onClick={() => {
                        resetDeterminismConfig(projectId);
                        window.dispatchEvent(
                          new CustomEvent('gb-coder:determinism-changed', {
                            detail: { projectId, shimScript: '' },
                          }),
                        );
                        setStatusMsg('Reset project determinism to normal execution.');
                      }}
                      icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      Reset
                    </VscButton>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-content-secondary">Fixed UTC Date / Time (ISO-8601)</span>
                    <input
                      type="text"
                      value={detIsoInput}
                      onChange={(e) => setDetIsoInput(e.target.value)}
                      data-testid="dl-det-date-input"
                      className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 font-mono text-xs text-content-primary"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-content-secondary">Random Seed (Mulberry32 PRNG)</span>
                    <input
                      type="text"
                      value={detSeedInput}
                      onChange={(e) => setDetSeedInput(e.target.value)}
                      data-testid="dl-det-seed-input"
                      className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 font-mono text-xs text-content-primary"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <VscButton
                    size="sm"
                    variant="secondary"
                    data-testid="dl-det-apply-btn"
                    onClick={() => {
                      const next = saveDeterminismConfig(projectId, {
                        fixedIsoDate: detIsoInput,
                        seed: detSeedInput,
                      });
                      window.dispatchEvent(
                        new CustomEvent('gb-coder:determinism-changed', {
                          detail: {
                            projectId,
                            shimScript: next.enabled ? buildDeterminismShimScript(next) : '',
                          },
                        }),
                      );
                      setStatusMsg(`Saved settings (${next.fixedIsoDate}, seed "${next.seed}").`);
                    }}
                  >
                    Apply Settings
                  </VscButton>
                  <VscButton
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    data-testid="dl-det-run-btn"
                    onClick={() => void handleRunOriginal()}
                    icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Run Isolated JS ({entryFile || 'demo'})
                  </VscButton>
                </div>
              </div>

              <div className="rounded border border-stroke-subtle bg-surface-base p-3 text-[11px] text-content-secondary space-y-1">
                <div className="flex items-center gap-1.5 font-medium text-content-primary">
                  <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span>Supported Scope &amp; Uncontrolled Inputs</span>
                </div>
                <p><strong>Controlled (inside isolated sandbox &amp; static preview iframe only):</strong> zero-arg <code>new Date()</code>, <code>Date.now()</code>, and <code>Math.random()</code>.</p>
                <p><strong>Never modified:</strong> parent IDE <code>Date</code>/<code>Math.random</code>, <code>crypto.getRandomValues</code>, <code>crypto.randomUUID</code>, auth tokens, or project IDs.</p>
                <p><strong>Uncontrolled inputs:</strong> <code>performance.now()</code>, timer scheduling jitter, external network/API responses, CSS animations, WebContainer Node processes, and WASM native runtimes.</p>
              </div>

              {labState.runs.length > 0 && (
                <div className="rounded border border-stroke-subtle bg-surface-base p-3">
                  <div className="mb-1.5 text-[11px] font-medium text-content-secondary">Recent Run Outputs</div>
                  <ul className="divide-y divide-stroke-subtle font-mono text-[11px]">
                    {labState.runs.slice(0, 5).map((r) => (
                      <li key={r.runId} className="py-1.5" data-testid="dl-det-run-row">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-content-muted">
                          <span>{r.label} ({r.runId.slice(-6)}) | det:{r.determinism?.enabled ? `ON:${r.determinism.seed}` : 'OFF'}</span>
                          <span>{r.durationMs} ms</span>
                        </div>
                        <pre className="mt-0.5 whitespace-pre-wrap text-content-primary [overflow-wrap:anywhere]">{r.output || r.stdout || r.stderr}</pre>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* TAB 5: #123 Patch Input & Rerun */}
          {activeTab === 'patch' && (
            <div role="tabpanel" data-testid="dl-panel-patch" className="space-y-3">
              <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_120px_auto] sm:items-end">
                  <VscSelect
                    label="Project JS Entry File"
                    value={entryFile}
                    onChange={setEntryFile}
                    ariaLabel="Select JS entry file"
                    testId="dl-patch-entry-select"
                    options={jsEntryOptions}
                  />
                  <VscSelect
                    label="Input Format"
                    value={baseInputFormat}
                    onChange={(v) => setBaseInputFormat(v as 'json' | 'text')}
                    ariaLabel="Select input format"
                    testId="dl-patch-format-select"
                    options={[
                      { value: 'json', label: 'JSON' },
                      { value: 'text', label: 'Text' },
                    ]}
                  />
                  <VscButton
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    data-testid="dl-patch-run-original-btn"
                    onClick={() => void handleRunOriginal()}
                    icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Run Original
                  </VscButton>
                </div>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-content-secondary">Original Run Input (passed as window.__GB_INPUT__ / run(input))</span>
                  <textarea
                    value={baseInputText}
                    onChange={(e) => setBaseInputText(e.target.value)}
                    rows={3}
                    data-testid="dl-patch-base-input"
                    className="w-full rounded border border-stroke-strong bg-surface-raised p-2 font-mono text-xs text-content-primary"
                  />
                </label>
              </div>

              <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:items-end">
                  <VscSelect
                    label="Source Run to Copy Input From"
                    value={selectedSourceRun?.runId ?? ''}
                    onChange={(v) => {
                      setSourceRunForPatchId(v);
                      const found = labState.runs.find((r) => r.runId === v);
                      if (found) setVariantInputText(found.inputText);
                    }}
                    ariaLabel="Source run for variant"
                    testId="dl-patch-source-run-select"
                    options={runOptions.length > 0 ? runOptions : [{ value: '', label: 'Run original first' }]}
                  />
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-content-secondary">Variant Name</span>
                    <input
                      type="text"
                      value={variantName}
                      onChange={(e) => setVariantName(e.target.value)}
                      placeholder="e.g. Discount Case"
                      data-testid="dl-patch-variant-name"
                      className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 text-xs text-content-primary"
                    />
                  </label>
                </div>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-content-secondary">Patched Input Copy (original run &amp; source files stay untouched)</span>
                  <textarea
                    value={variantInputText}
                    onChange={(e) => setVariantInputText(e.target.value)}
                    rows={3}
                    data-testid="dl-patch-variant-input"
                    className="w-full rounded border border-stroke-strong bg-surface-raised p-2 font-mono text-xs text-content-primary"
                  />
                </label>
                <div className="flex justify-end">
                  <VscButton
                    variant="primary"
                    size="sm"
                    disabled={busy || !selectedSourceRun}
                    data-testid="dl-patch-run-variant-btn"
                    onClick={() => void handleRunAndSaveVariant()}
                    icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Save &amp; Rerun Variant
                  </VscButton>
                </div>
              </div>

              {labState.variants.length > 0 && (
                <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2" data-testid="dl-patch-variants-list">
                  <div className="text-[11px] font-medium text-content-secondary">Saved Variants &amp; Output Comparison</div>
                  <div className="space-y-2">
                    {labState.variants.map((v) => {
                      const orig = labState.runs.find((r) => r.runId === v.sourceRunId);
                      return (
                        <div key={v.id} className="rounded border border-stroke-subtle bg-surface-raised p-2.5" data-testid="dl-patch-variant-row">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-content-primary">{v.name}</span>
                              <VscBadge tone={v.lastStatus === 'succeeded' ? 'success' : 'danger'}>
                                {v.lastStatus ?? 'pending'}
                              </VscBadge>
                            </div>
                            <VscButton
                              size="sm"
                              variant="ghost"
                              onClick={() => deleteInputVariant(projectId, v.id)}
                              icon={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                            >
                              Remove
                            </VscButton>
                          </div>
                          <div className="mt-1.5 grid grid-cols-1 gap-2 font-mono text-[11px] sm:grid-cols-2">
                            <div>
                              <span className="text-content-muted">Original Output ({v.sourceRunId.slice(-6)}):</span>
                              <pre className="whitespace-pre-wrap text-content-secondary [overflow-wrap:anywhere]">{orig?.output || orig?.stdout || '(unavailable)'}</pre>
                            </div>
                            <div>
                              <span className="text-content-muted">Variant Output:</span>
                              <pre className="whitespace-pre-wrap text-content-primary [overflow-wrap:anywhere]">{v.lastOutput || v.lastStderr || '(none)'}</pre>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 6: #126 Generate Test from Run */}
          {activeTab === 'tests' && (
            <div role="tabpanel" data-testid="dl-panel-tests" className="space-y-3">
              <div className="flex flex-wrap items-end gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <div className="min-w-[200px] flex-1">
                  <VscSelect
                    label="Source Run"
                    value={selectedTestSourceRun?.runId ?? ''}
                    onChange={setTestSourceRunId}
                    ariaLabel="Select source run for test"
                    testId="dl-test-source-run-select"
                    options={runOptions.length > 0 ? runOptions : [{ value: '', label: 'Execute a run first' }]}
                  />
                </div>
                <VscButton
                  variant="primary"
                  size="sm"
                  disabled={!selectedTestSourceRun}
                  data-testid="dl-test-generate-btn"
                  onClick={handleGenerateDraft}
                  icon={<TestTube2 className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Generate Assertions
                </VscButton>
              </div>

              {draftAssertions.length > 0 && (
                <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2" data-testid="dl-test-draft">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-content-secondary">Test Name</span>
                      <input
                        type="text"
                        value={draftTestName}
                        onChange={(e) => setDraftTestName(e.target.value)}
                        data-testid="dl-test-name-input"
                        className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 text-xs text-content-primary"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 pb-1.5 text-[11px] text-content-secondary">
                      <input type="checkbox" checked={draftUseDet} onChange={(e) => setDraftUseDet(e.target.checked)} />
                      <span>Use captured fixed time/seed</span>
                    </label>
                  </div>
                  <div className="space-y-1.5">
                    {draftAssertions.map((a, idx) => (
                      <div key={a.id} className="grid grid-cols-1 gap-1.5 sm:grid-cols-[150px_130px_1fr_auto]">
                        <VscSelect
                          value={a.kind}
                          onChange={(v) =>
                            setDraftAssertions((prev) =>
                              prev.map((x) => (x.id === a.id ? { ...x, kind: v as TestAssertionKind } : x)),
                            )
                          }
                          ariaLabel={`Assertion ${idx + 1} type`}
                          options={[
                            { value: 'equals', label: 'equals' },
                            { value: 'contains', label: 'contains' },
                            { value: 'json-path-equals', label: 'json-path-equals' },
                            { value: 'exit-code', label: 'exit-code' },
                            { value: 'no-stderr', label: 'no-stderr' },
                          ]}
                        />
                        <input
                          type="text"
                          value={a.path ?? ''}
                          placeholder="path (JSON)"
                          disabled={a.kind !== 'json-path-equals'}
                          onChange={(e) =>
                            setDraftAssertions((prev) =>
                              prev.map((x) => (x.id === a.id ? { ...x, path: e.target.value } : x)),
                            )
                          }
                          className="rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary disabled:opacity-40"
                        />
                        <input
                          type="text"
                          value={a.expected}
                          placeholder="expected value"
                          disabled={a.kind === 'no-stderr'}
                          onChange={(e) =>
                            setDraftAssertions((prev) =>
                              prev.map((x) => (x.id === a.id ? { ...x, expected: e.target.value } : x)),
                            )
                          }
                          data-testid={`dl-test-assertion-expected-${idx}`}
                          className="rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary disabled:opacity-40"
                        />
                        <VscButton
                          size="sm"
                          variant="ghost"
                          onClick={() => setDraftAssertions((prev) => prev.filter((x) => x.id !== a.id))}
                        >
                          Remove
                        </VscButton>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 pt-1">
                    <VscButton
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setDraftAssertions((prev) => [
                          ...prev,
                          { id: `asrt-${Date.now()}`, kind: 'contains', expected: '' },
                        ])
                      }
                    >
                      Add Assertion
                    </VscButton>
                    <VscButton size="sm" variant="primary" data-testid="dl-test-save-btn" onClick={handleSaveGeneratedTest}>
                      Save Test
                    </VscButton>
                  </div>
                </div>
              )}

              {confirmSaveTestFile && (
                <div role="alertdialog" data-testid="dl-test-export-confirm" className="space-y-2 rounded border border-stroke-strong bg-surface-base p-3">
                  <p className="text-content-primary">
                    Save generated runnable test file for &quot;{confirmSaveTestFile.name}&quot; into project files? Existing files will not be overwritten automatically.
                  </p>
                  <div className="flex justify-end gap-2">
                    <VscButton size="sm" variant="secondary" onClick={() => setConfirmSaveTestFile(null)}>Cancel</VscButton>
                    <VscButton
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        const slug = confirmSaveTestFile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'generated';
                        const filePath = `tests/${slug}.test.mjs`;
                        if (projectFiles.some((f) => f.path === filePath)) {
                          setErrorMsg(`File "${filePath}" already exists. Rename test to avoid overwriting.`);
                        } else if (onCreateOrUpdateProjectFile) {
                          onCreateOrUpdateProjectFile(filePath, buildStandaloneNodeTestSource(confirmSaveTestFile));
                          setStatusMsg(`Saved runnable test file "${filePath}".`);
                        }
                        setConfirmSaveTestFile(null);
                      }}
                    >
                      Save File
                    </VscButton>
                  </div>
                </div>
              )}

              {labState.tests.length > 0 && (
                <div className="space-y-2" data-testid="dl-tests-list">
                  {labState.tests.map((t) => (
                    <div key={t.id} className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2" data-testid="dl-saved-test-row">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-content-primary">{t.name}</span>
                          {t.lastResult && (
                            <VscBadge tone={t.lastResult.passed ? 'success' : 'danger'} testId="dl-saved-test-status">
                              {t.lastResult.passed ? 'PASS' : 'FAIL'}
                            </VscBadge>
                          )}
                          <span className="text-[10px] text-content-muted">{t.assertions.length} assertion(s)</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <VscButton
                            size="sm"
                            variant="primary"
                            disabled={busy}
                            data-testid="dl-test-run-saved-btn"
                            onClick={() => void handleExecuteSavedTest(t)}
                            icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
                          >
                            Run Test
                          </VscButton>
                          {onCreateOrUpdateProjectFile && (
                            <VscButton size="sm" variant="secondary" onClick={() => setConfirmSaveTestFile(t)}>
                              Save .test.mjs
                            </VscButton>
                          )}
                          <VscButton
                            size="sm"
                            variant="ghost"
                            onClick={() => deleteGeneratedTest(projectId, t.id)}
                            icon={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                          >
                            Delete
                          </VscButton>
                        </div>
                      </div>
                      {t.lastResult && (
                        <ul className="space-y-1 font-mono text-[11px]">
                          {t.lastResult.outcomes.map((o) => (
                            <li key={o.assertionId} className={o.passed ? 'text-success' : 'text-danger'}>
                              [{o.passed ? 'PASS' : 'FAIL'}] {o.kind}{o.path ? `(${o.path})` : ''}: expected {o.expected} | actual {o.actual}
                              {o.reason ? ` — ${o.reason}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DebugAndRunLabModal;

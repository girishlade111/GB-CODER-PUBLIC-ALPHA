import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileCode,
  GitCompare,
  History,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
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
  deleteDeterminismPreset,
  deleteGeneratedTest,
  deleteInputVariant,
  deleteOutputComparison,
  duplicateInputVariant,
  getDebugLabState,
  hydrateDebugLabProject,
  recordBuildTrail,
  recordRun,
  renameInputVariant,
  resetDeterminismConfig,
  saveDeterminismConfig,
  saveDeterminismPreset,
  saveGeneratedTest,
  saveInputVariant,
  saveOutputComparison,
  setErrorCollectionPaused,
  subscribeDebugLab,
  type ProjectDebugLabState,
} from '../../services/debugLab/debugLabStore';
import {
  DEFAULT_COMPARE_OPTIONS,
  type CompareOptions,
  type ErrorSeverity,
  type ErrorTimelineEntry,
  type ErrorTimelineSource,
  type GeneratedTestRecord,
  type InputVariantRecord,
  type OutputCompareMode,
  type OutputCompareStatus,
  type OutputDiffItem,
  type RunDiagnostic,
  type RunRecord,
  type TestAssertion,
  type TestAssertionKind,
} from '../../services/debugLab/debugLabTypes';
import {
  buildRedactedComparisonExport,
  compareExpectedVsActual,
  parseExportedComparison,
  redactCommonSecrets,
  summarizeLineDiff,
} from '../../services/debugLab/outputCompare';
import { diffBuilds, runLocalStaticBuildCheck } from '../../services/debugLab/localBuildCheck';
import {
  buildDeterminismShimScript,
  computeContentHash,
  runInIsolatedJsSandbox,
  validateDeterminismConfig,
} from '../../services/debugLab/deterministicRunner';
import {
  buildStandaloneNodeTestSource,
  detectProjectTestFrameworks,
  executeGeneratedTest,
  generateAssertionsFromRun,
  validateTestFilename,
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

function getLocalTimezoneSummary(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMin);
    const hh = String(Math.floor(abs / 60)).padStart(2, '0');
    const mm = String(abs % 60).padStart(2, '0');
    return `UTC (browser timezone: ${tz}, UTC${sign}${hh}:${mm})`;
  } catch {
    return 'UTC';
  }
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
  const activeRunAbortRef = useRef<AbortController | null>(null);
  const runEpochRef = useRef(0);
  const diffListRef = useRef<HTMLUListElement | null>(null);

  const isGuest = isGuestProjectId(projectId);
  const [activeTab, setActiveTab] = useState<DebugLabTab>(initialTab);
  const [labState, setLabState] = useState<ProjectDebugLabState>(() => getDebugLabState(projectId));
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const copyText = useCallback(async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setStatusMsg(`Copied ${label}.`);
    } catch {
      setErrorMsg(`Unable to copy ${label} to clipboard.`);
    }
  }, []);

  // Cancel any pending run on project switch or unmount
  useEffect(() => {
    return () => {
      runEpochRef.current += 1;
      activeRunAbortRef.current?.abort();
      activeRunAbortRef.current = null;
    };
  }, [projectId]);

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
  const [confirmSaveTestFile, setConfirmSaveTestFile] = useState<GeneratedTestRecord[] | null>(null);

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

  const projectFileMap = useMemo(() => {
    const map = new Map<string, ProjectFile>();
    for (const f of projectFiles) {
      map.set(f.path.replace(/\\/g, '/').replace(/^\.?\//, ''), f);
    }
    return map;
  }, [projectFiles]);

  const navigateWithCheck = useCallback(
    (rawPath: string, line?: number, column?: number) => {
      const normalized = rawPath.replace(/\\/g, '/').replace(/^\.?\//, '');
      const exact = projectFileMap.has(normalized);
      if (!exact) {
        const baseName = normalized.split('/').pop()?.toLowerCase() ?? '';
        const moved = projectFiles.find((f) => f.path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() === baseName);
        if (moved) {
          setStatusMsg(`File "${rawPath}" moved; opened "${moved.path}" instead.`);
          onNavigateToLocation(moved.path, line ?? 1, column ?? 1);
          onClose();
          return;
        }
        setErrorMsg(`Source file "${rawPath}" was not found in this project (it may have been renamed or deleted).`);
        return;
      }
      onNavigateToLocation(normalized, line ?? 1, column ?? 1);
      onClose();
    },
    [projectFileMap, projectFiles, onNavigateToLocation, onClose],
  );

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
    (targetPath?: string): { path: string; code: string; hash: string } => {
      const wanted = targetPath || entryFile;
      const found = projectFiles.find((f) => f.path === wanted);
      if (found) {
        const code = found.content ?? '';
        return { path: found.path, code, hash: computeContentHash(code) };
      }
      if (jsFiles[0]) {
        const code = jsFiles[0].content ?? '';
        return { path: jsFiles[0].path, code, hash: computeContentHash(code) };
      }
      return {
        path: '(inline-demo.js)',
        code: DEFAULT_FALLBACK_ENTRY_CODE,
        hash: computeContentHash(DEFAULT_FALLBACK_ENTRY_CODE),
      };
    },
    [entryFile, projectFiles, jsFiles],
  );

  const detectedFrameworks = useMemo(() => detectProjectTestFrameworks(projectFiles), [projectFiles]);

  // ==================== #51 Error Timeline state ====================
  const [errSourceFilter, setErrSourceFilter] = useState<ErrorTimelineSource | 'all'>('all');
  const [errSeverityFilter, setErrSeverityFilter] = useState<ErrorSeverity | 'all'>('all');
  const [errStatusFilter, setErrStatusFilter] = useState<'all' | 'active' | 'resolved'>('all');
  const [errRunFilter, setErrRunFilter] = useState<string>('all');
  const [errGroupMode, setErrGroupMode] = useState<'chronological' | 'source' | 'run'>('chronological');
  const [errSearch, setErrSearch] = useState('');
  const [viewPaused, setViewPaused] = useState(false);
  const [frozenErrors, setFrozenErrors] = useState<ErrorTimelineEntry[] | null>(null);
  const [expandedStackIds, setExpandedStackIds] = useState<Set<string>>(() => new Set());

  const displayedErrorsSource = viewPaused && frozenErrors ? frozenErrors : labState.errors;
  const availableRunIds = useMemo(
    () => Array.from(new Set(displayedErrorsSource.map((e) => e.runId))),
    [displayedErrorsSource],
  );
  const filteredErrors = useMemo(() => {
    const q = errSearch.trim().toLowerCase();
    return displayedErrorsSource.filter((e) => {
      if (errSourceFilter !== 'all' && e.source !== errSourceFilter) return false;
      if (errSeverityFilter !== 'all' && e.severity !== errSeverityFilter) return false;
      if (errStatusFilter === 'active' && e.resolved) return false;
      if (errStatusFilter === 'resolved' && !e.resolved) return false;
      if (errRunFilter !== 'all' && e.runId !== errRunFilter) return false;
      if (q) {
        return (
          e.message.toLowerCase().includes(q) ||
          (e.path ?? '').toLowerCase().includes(q) ||
          e.source.toLowerCase().includes(q) ||
          e.runId.toLowerCase().includes(q) ||
          (e.origin ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [displayedErrorsSource, errSourceFilter, errSeverityFilter, errStatusFilter, errRunFilter, errSearch]);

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

  const toggleStack = (id: string) => {
    setExpandedStackIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // ==================== #122 Build Trail state ====================
  const [selectedBuildId, setSelectedBuildId] = useState<string | null>(null);
  const [buildGroupByFile, setBuildGroupByFile] = useState(true);
  const activeBuildIndex = useMemo(() => {
    if (labState.builds.length === 0) return -1;
    if (!selectedBuildId) return 0;
    const idx = labState.builds.findIndex((b) => b.buildId === selectedBuildId);
    return idx >= 0 ? idx : 0;
  }, [labState.builds, selectedBuildId]);
  const activeBuild = activeBuildIndex >= 0 ? labState.builds[activeBuildIndex] : null;
  const previousBuild = activeBuildIndex >= 0 && activeBuildIndex + 1 < labState.builds.length ? labState.builds[activeBuildIndex + 1] : null;
  const activeBuildDiff = useMemo(
    () => (activeBuild ? diffBuilds(activeBuild, previousBuild) : null),
    [activeBuild, previousBuild],
  );
  const activeBuildGroupedByFile = useMemo(() => {
    if (!activeBuild) return [];
    if (!buildGroupByFile) return [{ file: 'All Diagnostics', items: activeBuild.diagnostics }];
    const map = new Map<string, RunDiagnostic[]>();
    for (const d of activeBuild.diagnostics) {
      const key = d.path || '(project)';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(d);
    }
    return Array.from(map.entries()).map(([file, items]) => ({ file, items }));
  }, [activeBuild, buildGroupByFile]);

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
      durationMs: res.durationMs,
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
  const [cmpOptions, setCmpOptions] = useState<CompareOptions>({ ...DEFAULT_COMPARE_OPTIONS });
  const [cmpExpected, setCmpExpected] = useState('');
  const [cmpActualOverride, setCmpActualOverride] = useState<string | null>(null);
  const [cmpFields, setCmpFields] = useState('token,apiKey,password,secret,authorization,cookie');
  const [cmpValues, setCmpValues] = useState('');
  const [cmpResult, setCmpResult] = useState<{
    status: OutputCompareStatus;
    summary: string;
    diffs: OutputDiffItem[];
    truncated?: boolean;
    actualText: string;
    redactedInfo?: string;
  } | null>(null);

  const selectedCmpRun = useMemo(
    () => labState.runs.find((r) => r.runId === cmpRunId) ?? labState.runs[0] ?? null,
    [labState.runs, cmpRunId],
  );

  const cmpCounts = useMemo(() => {
    const diffs = cmpResult?.diffs ?? [];
    return {
      added: diffs.filter((d) => d.kind === 'added').length,
      removed: diffs.filter((d) => d.kind === 'removed').length,
      mismatch: diffs.filter((d) => d.kind === 'mismatch').length,
      match: diffs.filter((d) => d.kind === 'match').length,
    };
  }, [cmpResult]);

  const handleRunCompare = () => {
    setErrorMsg(null);
    const actualText =
      cmpActualOverride ?? (selectedCmpRun ? (selectedCmpRun.output || selectedCmpRun.stdout || '') : '');
    const runStatus = cmpActualOverride !== null ? 'succeeded' : selectedCmpRun?.status;
    const out = compareExpectedVsActual({
      expectedText: cmpExpected,
      actualText: selectedCmpRun || cmpActualOverride !== null ? actualText : null,
      mode: cmpMode,
      options: cmpOptions,
      runStatus,
    });
    setCmpResult({ ...out, actualText });
    if (selectedCmpRun || cmpActualOverride !== null) {
      saveOutputComparison({
        projectId,
        runId: selectedCmpRun?.runId ?? 'imported',
        mode: cmpMode,
        status: out.status,
        options: { ...cmpOptions },
        truncated: out.truncated,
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

  const handleJumpFirstMismatch = () => {
    if (!diffListRef.current) return;
    const first = diffListRef.current.querySelector<HTMLElement>('[data-diff-mismatch="true"]');
    if (first) {
      first.scrollIntoView({ block: 'center', behavior: 'smooth' });
      first.focus();
    }
  };

  const handleExportComparison = () => {
    if (!cmpResult) return;
    const payload = buildRedactedComparisonExport({
      mode: cmpMode,
      status: cmpResult.status,
      options: { ...cmpOptions },
      truncated: cmpResult.truncated,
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
      if (p.options) setCmpOptions({ ...DEFAULT_COMPARE_OPTIONS, ...p.options });
      setCmpExpected(p.expectedText);
      setCmpActualOverride(p.actualText);
      setCmpResult({
        status: p.status,
        summary: p.summary,
        diffs: p.diffs,
        truncated: p.truncated,
        actualText: p.actualText,
        redactedInfo: `Imported export (fields redacted: ${p.redactionApplied.fields.join(', ') || 'none'}, values: ${p.redactionApplied.valueCount})`,
      });
      setStatusMsg('Loaded exported comparison JSON.');
      setErrorMsg(null);
    } catch {
      setErrorMsg('Unable to read comparison export file.');
    } finally {
      e.target.value = '';
    }
  };

  // ==================== #53 Determinism state ====================
  const [detIsoInput, setDetIsoInput] = useState(labState.determinism.fixedIsoDate);
  const [detSeedInput, setDetSeedInput] = useState(labState.determinism.seed);
  const [detPresetName, setDetPresetName] = useState('');
  const tzSummary = useMemo(() => getLocalTimezoneSummary(), []);
  useEffect(() => {
    setDetIsoInput(labState.determinism.fixedIsoDate);
    setDetSeedInput(labState.determinism.seed);
  }, [labState.determinism.fixedIsoDate, labState.determinism.seed]);

  const applyDeterminism = (nextEnabled?: boolean) => {
    setErrorMsg(null);
    const v = validateDeterminismConfig({ fixedIsoDate: detIsoInput, seed: detSeedInput });
    if (!v.ok || !v.normalizedIsoDate || !v.normalizedSeed) {
      setErrorMsg(v.error ?? 'Invalid determinism settings.');
      return null;
    }
    const next = saveDeterminismConfig(projectId, {
      enabled: nextEnabled !== undefined ? nextEnabled : labState.determinism.enabled,
      fixedIsoDate: v.normalizedIsoDate,
      seed: v.normalizedSeed,
    });
    setDetIsoInput(next.fixedIsoDate);
    setDetSeedInput(next.seed);
    window.dispatchEvent(
      new CustomEvent('gb-coder:determinism-changed', {
        detail: {
          projectId,
          shimScript: next.enabled ? buildDeterminismShimScript(next) : '',
        },
      }),
    );
    return next;
  };

  // ==================== #123 Patch Input & Rerun state ====================
  const [baseInputText, setBaseInputText] = useState('{"value": 10}');
  const [baseInputFormat, setBaseInputFormat] = useState<'json' | 'text'>('json');
  const [variantName, setVariantName] = useState('');
  const [variantInputText, setVariantInputText] = useState('{"value": 25}');
  const [sourceRunForPatchId, setSourceRunForPatchId] = useState<string>('');
  const [renamingVariantId, setRenamingVariantId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const selectedSourceRun = useMemo(
    () => labState.runs.find((r) => r.runId === sourceRunForPatchId) ?? labState.runs[0] ?? null,
    [labState.runs, sourceRunForPatchId],
  );

  const patchInputDiff = useMemo(() => {
    if (!selectedSourceRun) return null;
    return summarizeLineDiff(selectedSourceRun.inputText, variantInputText);
  }, [selectedSourceRun, variantInputText]);

  const handleCancelRunning = () => {
    runEpochRef.current += 1;
    activeRunAbortRef.current?.abort();
    activeRunAbortRef.current = null;
    setBusy(false);
    setStatusMsg('Cancelled running execution.');
  };

  const executeSandboxAndRecord = async (opts: {
    label: string;
    inputText: string;
    inputFormat: 'json' | 'text';
    entryFile?: string;
    variantId?: string;
    parentRunId?: string;
  }): Promise<RunRecord | null> => {
    activeRunAbortRef.current?.abort();
    const ac = new AbortController();
    activeRunAbortRef.current = ac;
    const epoch = ++runEpochRef.current;
    const runProjectId = projectId;
    const { path: targetPath, code, hash } = getEntryCode(opts.entryFile);
    const det = getDebugLabState(runProjectId).determinism;
    const startedAt = Date.now();
    const exec = await runInIsolatedJsSandbox({
      code,
      inputText: opts.inputText,
      inputFormat: opts.inputFormat,
      entryFile: targetPath,
      determinism: det.enabled ? det : null,
      signal: ac.signal,
    });
    if (epoch !== runEpochRef.current || ac.signal.aborted) {
      return null;
    }
    const completedAt = Date.now();
    const rec = recordRun({
      projectId: runProjectId,
      runtimeId: 'js-isolated-sandbox',
      runType: 'js-sandbox',
      label: opts.label,
      entryFile: targetPath,
      sourceContentHash: hash,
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
      if (!rec) return;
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
      activeRunAbortRef.current = null;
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
      const targetEntry = getEntryCode(selectedSourceRun.entryFile ?? entryFile);
      const saved = saveInputVariant({
        projectId,
        sourceRunId: selectedSourceRun.runId,
        name: cleanName,
        entryFile: targetEntry.path,
        sourceContentHash: selectedSourceRun.sourceContentHash ?? targetEntry.hash,
        originalInputText: selectedSourceRun.inputText,
        inputText: variantInputText,
        inputFormat: selectedSourceRun.inputFormat,
      });
      const rec = await executeSandboxAndRecord({
        label: `Variant: ${cleanName}`,
        inputText: variantInputText,
        inputFormat: selectedSourceRun.inputFormat,
        entryFile: targetEntry.path,
        variantId: saved.id,
        parentRunId: selectedSourceRun.runId,
      });
      if (!rec) return;
      saveInputVariant({
        id: saved.id,
        projectId,
        sourceRunId: selectedSourceRun.runId,
        name: cleanName,
        entryFile: rec.entryFile,
        sourceContentHash: saved.sourceContentHash,
        originalInputText: saved.originalInputText,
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
        setErrorMsg(`Variant "${cleanName}" ${rec.status}; previous results preserved.`);
      }
    } finally {
      activeRunAbortRef.current = null;
      setBusy(false);
    }
  };

  const handleRerunSavedVariant = async (v: InputVariantRecord) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const rec = await executeSandboxAndRecord({
        label: `Variant: ${v.name}`,
        inputText: v.inputText,
        inputFormat: v.inputFormat,
        entryFile: v.entryFile,
        variantId: v.id,
        parentRunId: v.sourceRunId,
      });
      if (!rec) return;
      saveInputVariant({
        id: v.id,
        projectId,
        sourceRunId: v.sourceRunId,
        name: v.name,
        entryFile: rec.entryFile,
        sourceContentHash: v.sourceContentHash,
        originalInputText: v.originalInputText,
        inputText: v.inputText,
        inputFormat: v.inputFormat,
        lastRunId: rec.runId,
        lastOutput: rec.output || rec.stdout,
        lastStdout: rec.stdout,
        lastStderr: rec.stderr,
        lastExitCode: rec.exitCode,
        lastStatus: rec.status,
        lastDurationMs: rec.durationMs,
      });
      setStatusMsg(`Re-ran variant "${v.name}" (${rec.status}, ${rec.durationMs} ms).`);
    } finally {
      activeRunAbortRef.current = null;
      setBusy(false);
    }
  };

  // ==================== #126 Generate Test state ====================
  const [testSourceRunId, setTestSourceRunId] = useState<string>('');
  const [draftTestName, setDraftTestName] = useState('');
  const [draftAssertions, setDraftAssertions] = useState<TestAssertion[]>([]);
  const [draftUseDet, setDraftUseDet] = useState(false);
  const [selectedExportTestIds, setSelectedExportTestIds] = useState<Set<string>>(() => new Set());
  const [previewTestSource, setPreviewTestSource] = useState<string | null>(null);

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
    const check = validateTestFilename(draftTestName.trim() || `Test from ${selectedTestSourceRun.runId}`);
    if (!check.ok) {
      setErrorMsg(check.error ?? 'Invalid test name.');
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
    setStatusMsg(`Saved reusable runnable test (export path preview: ${check.filePath}).`);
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
        setStatusMsg(`Test "${testRec.name}" PASSED (${result.outcomes.length}/${result.outcomes.length} assertions, ${result.durationMs} ms).`);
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
      : [{ value: '', label: '(inline-demo.js: no .js file in project)' }];
  const runOptions = labState.runs.map((r) => ({
    value: r.runId,
    label: `${r.label} (${r.status}, ${r.runId.slice(-6)})`,
  }));
  const draftPathPreview = validateTestFilename(draftTestName || 'generated-test');
  const exportSuiteTests = confirmSaveTestFile ?? [];
  const exportSuitePath =
    exportSuiteTests.length === 1
      ? validateTestFilename(exportSuiteTests[0].name).filePath
      : `tests/${validateTestFilename(projectName || 'suite').slug}-regression.test.mjs`;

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
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{errorMsg}</span>
            </div>
          )}
          {statusMsg && (
            <div role="status" data-testid="dl-status-alert" className="mb-3 flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-content-primary">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{statusMsg}</span>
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
                    className="min-w-[130px]"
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
                    value={errSeverityFilter}
                    onChange={(v) => setErrSeverityFilter(v as ErrorSeverity | 'all')}
                    ariaLabel="Filter errors by severity"
                    testId="dl-err-severity-filter"
                    className="min-w-[120px]"
                    options={[
                      { value: 'all', label: 'All Severity' },
                      { value: 'error', label: 'Errors' },
                      { value: 'warning', label: 'Warnings' },
                      { value: 'info', label: 'Info' },
                    ]}
                  />
                  <VscSelect
                    value={errStatusFilter}
                    onChange={(v) => setErrStatusFilter(v as 'all' | 'active' | 'resolved')}
                    ariaLabel="Filter errors by status"
                    testId="dl-err-status-filter"
                    className="min-w-[115px]"
                    options={[
                      { value: 'all', label: 'All Status' },
                      { value: 'active', label: 'Active' },
                      { value: 'resolved', label: 'Resolved' },
                    ]}
                  />
                  <VscSelect
                    value={errRunFilter}
                    onChange={(v) => setErrRunFilter(v)}
                    ariaLabel="Filter errors by run"
                    testId="dl-err-run-filter"
                    className="min-w-[130px]"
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
                    className="min-w-[130px]"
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
                        {g.items.map((item) => {
                          const hasStack = Boolean(item.stack);
                          const stackOpen = expandedStackIds.has(item.id);
                          const copyPayload = redactCommonSecrets(
                            `[${item.severity.toUpperCase()}][${item.source}]${item.path ? ` ${item.path}:${item.line ?? 1}:${item.column ?? 1}` : ''} (run:${item.runId}, x${item.occurrenceCount})\n${item.message}${item.stack ? `\n${item.stack}` : ''}`,
                          );
                          return (
                            <li key={item.id} className="space-y-1.5 p-2.5" data-testid="dl-err-row">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <VscBadge tone={item.severity === 'error' ? 'danger' : item.severity === 'warning' ? 'warning' : 'neutral'}>
                                      {item.severity.toUpperCase()}
                                    </VscBadge>
                                    <VscBadge tone="neutral">{item.source}</VscBadge>
                                    {item.resolved && <VscBadge tone="success">RESOLVED</VscBadge>}
                                    {item.origin && <span className="font-mono text-[10px] text-content-muted">{item.origin}</span>}
                                    <span className="font-mono text-[10px] text-content-muted">x{item.occurrenceCount}</span>
                                    <span className="font-mono text-[10px] text-content-muted">
                                      first {formatTime(item.firstSeenAt)} | last {formatTime(item.lastSeenAt)}
                                    </span>
                                    <span className="font-mono text-[10px] text-content-muted">run:{item.runId}</span>
                                  </div>
                                  <p className="font-mono text-xs text-content-primary [overflow-wrap:anywhere]">{item.message}</p>
                                </div>
                                <div className="flex shrink-0 flex-wrap items-center gap-1">
                                  {hasStack && (
                                    <VscButton
                                      size="sm"
                                      variant="ghost"
                                      aria-expanded={stackOpen}
                                      onClick={() => toggleStack(item.id)}
                                      icon={stackOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                                    >
                                      Stack
                                    </VscButton>
                                  )}
                                  <VscButton
                                    size="sm"
                                    variant="ghost"
                                    aria-label="Copy sanitized error details"
                                    onClick={() => void copyText(copyPayload, 'sanitized error details')}
                                    icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                                  >
                                    Copy
                                  </VscButton>
                                  {item.path && (
                                    <VscButton
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => navigateWithCheck(item.path!, item.line ?? 1, item.column ?? 1)}
                                      icon={<FileCode className="h-3.5 w-3.5" aria-hidden="true" />}
                                    >
                                      {item.path}:{item.line ?? 1}
                                    </VscButton>
                                  )}
                                </div>
                              </div>
                              {hasStack && stackOpen && (
                                <pre className="max-h-40 overflow-auto rounded border border-stroke-subtle bg-surface-raised p-2 font-mono text-[10px] text-content-secondary [overflow-wrap:anywhere]">
                                  {item.stack}
                                </pre>
                              )}
                            </li>
                          );
                        })}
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
                <div className="flex items-center gap-2">
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setBuildGroupByFile((v) => !v)}
                  >
                    {buildGroupByFile ? 'Flat List' : 'Group by File'}
                  </VscButton>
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
                              {b.errorCount} err | {b.warningCount} warn | {b.durationMs} ms | {formatTime(b.completedAt)}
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
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-subtle pb-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-content-primary">{activeBuild.label}</span>
                            <VscBadge tone={activeBuild.status === 'succeeded' ? 'success' : activeBuild.status === 'cancelled' ? 'neutral' : 'danger'}>
                              {activeBuild.status.toUpperCase()}
                            </VscBadge>
                            <span className="font-mono text-[10px] text-content-muted">{activeBuild.durationMs} ms</span>
                          </div>
                          <p className="text-[11px] text-content-muted">
                            Build {activeBuild.buildId} | Toolchain: {activeBuild.toolchainId} | {activeBuild.summary}
                          </p>
                        </div>
                      </div>

                      {activeBuildDiff && previousBuild && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px]" data-testid="dl-build-diff-badges">
                          <span className="text-content-muted">vs previous ({previousBuild.buildId.slice(-8)}):</span>
                          <VscBadge tone={activeBuildDiff.introduced.length > 0 ? 'danger' : 'neutral'}>
                            +{activeBuildDiff.introduced.length} new
                          </VscBadge>
                          <VscBadge tone={activeBuildDiff.persistent.length > 0 ? 'warning' : 'neutral'}>
                            {activeBuildDiff.persistent.length} persistent
                          </VscBadge>
                          <VscBadge tone={activeBuildDiff.resolved.length > 0 ? 'success' : 'neutral'}>
                            -{activeBuildDiff.resolved.length} resolved
                          </VscBadge>
                        </div>
                      )}

                      {activeBuild.diagnostics.length === 0 ? (
                        <p className="py-4 text-center text-success">Zero diagnostics in this build.</p>
                      ) : (
                        <div className="space-y-2">
                          {activeBuildGroupedByFile.map((group) => (
                            <div key={group.file} className="overflow-hidden rounded border border-stroke-subtle">
                              <div className="bg-surface-raised px-2.5 py-1 font-mono text-[11px] font-medium text-content-secondary">
                                {group.file} ({group.items.length})
                              </div>
                              <ul className="divide-y divide-stroke-subtle px-2.5">
                                {group.items.map((d) => (
                                  <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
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
                                        onClick={() => navigateWithCheck(d.path!, d.line ?? 1, d.column ?? 1)}
                                      >
                                        Open Source
                                      </VscButton>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      )}

                      {activeBuildDiff && activeBuildDiff.resolved.length > 0 && (
                        <div className="rounded border border-stroke-subtle bg-surface-raised p-2.5" data-testid="dl-build-resolved-list">
                          <div className="mb-1 text-[11px] font-medium text-success">
                            Resolved since previous build ({activeBuildDiff.resolved.length})
                          </div>
                          <ul className="space-y-1 font-mono text-[10px] text-content-muted">
                            {activeBuildDiff.resolved.map((d) => (
                              <li key={d.id} className="[overflow-wrap:anywhere]">
                                [RESOLVED] {d.path ?? 'project'}:{d.line ?? 1} {d.message}
                              </li>
                            ))}
                          </ul>
                        </div>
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
                    options={runOptions.length > 0 ? runOptions : [{ value: '', label: 'No runs yet: execute in Time & Seed or Patch tab' }]}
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

              {/* Explicit comparison rules (Exact by default) */}
              <div className="flex flex-wrap items-center gap-3 rounded border border-stroke-subtle bg-surface-base px-3 py-2 text-[11px] text-content-secondary">
                <span className="font-medium text-content-primary">Rules (default: exact):</span>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={Boolean(cmpOptions.normalizeNewlines)}
                    onChange={(e) => setCmpOptions((o) => ({ ...o, normalizeNewlines: e.target.checked }))}
                    data-testid="dl-cmp-opt-newlines"
                  />
                  <span>CRLF = LF</span>
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={Boolean(cmpOptions.ignoreTrailingNewline)}
                    onChange={(e) => setCmpOptions((o) => ({ ...o, ignoreTrailingNewline: e.target.checked }))}
                    data-testid="dl-cmp-opt-trailing-nl"
                  />
                  <span>Ignore trailing newline</span>
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={Boolean(cmpOptions.ignoreWhitespace)}
                    onChange={(e) => setCmpOptions((o) => ({ ...o, ignoreWhitespace: e.target.checked }))}
                    data-testid="dl-cmp-opt-ws"
                  />
                  <span>Ignore extra whitespace</span>
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={Boolean(cmpOptions.caseInsensitive)}
                    onChange={(e) => setCmpOptions((o) => ({ ...o, caseInsensitive: e.target.checked }))}
                    data-testid="dl-cmp-opt-case"
                  />
                  <span>Case-insensitive</span>
                </label>
                {cmpMode === 'json' && (
                  <label className="flex items-center gap-1">
                    <span>Numeric tolerance:</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={cmpOptions.numericTolerance ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const num = raw === '' ? null : Number(raw);
                        setCmpOptions((o) => ({
                          ...o,
                          numericTolerance: num !== null && Number.isFinite(num) && num >= 0 ? num : null,
                        }));
                      }}
                      placeholder="exact"
                      data-testid="dl-cmp-opt-tolerance"
                      className="w-20 rounded border border-stroke-strong bg-surface-raised px-1.5 py-0.5 font-mono text-[11px] text-content-primary"
                    />
                  </label>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-content-secondary">Expected Output</span>
                    <VscButton size="sm" variant="ghost" onClick={() => void copyText(cmpExpected, 'expected output')} icon={<Copy className="h-3 w-3" aria-hidden="true" />}>
                      Copy
                    </VscButton>
                  </div>
                  <textarea
                    value={cmpExpected}
                    onChange={(e) => setCmpExpected(e.target.value)}
                    rows={5}
                    aria-label="Expected output"
                    data-testid="dl-cmp-expected"
                    placeholder='{"now": "...", "rand": 0.5}'
                    className="w-full rounded border border-stroke-strong bg-surface-base p-2 font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-content-secondary">
                      Actual Output {cmpActualOverride !== null ? '(from imported/saved comparison)' : '(from selected run)'}
                    </span>
                    <VscButton
                      size="sm"
                      variant="ghost"
                      onClick={() => void copyText(cmpActualOverride ?? (selectedCmpRun ? selectedCmpRun.output || selectedCmpRun.stdout : ''), 'actual output')}
                      icon={<Copy className="h-3 w-3" aria-hidden="true" />}
                    >
                      Copy
                    </VscButton>
                  </div>
                  <textarea
                    readOnly
                    value={cmpActualOverride ?? (selectedCmpRun ? selectedCmpRun.output || selectedCmpRun.stdout : '')}
                    rows={5}
                    aria-label="Actual output"
                    data-testid="dl-cmp-actual"
                    className="w-full rounded border border-stroke-subtle bg-surface-base p-2 font-mono text-xs text-content-secondary"
                  />
                </div>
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <VscBadge tone={cmpResult.status === 'match' ? 'success' : cmpResult.status === 'truncated' ? 'warning' : 'danger'} testId="dl-cmp-status">
                        {cmpResult.status.toUpperCase()}
                      </VscBadge>
                      <span className="text-content-primary">{cmpResult.summary}</span>
                      <span className="font-mono text-[10px] text-content-muted">
                        (+{cmpCounts.added} -{cmpCounts.removed} ~{cmpCounts.mismatch} ={cmpCounts.match})
                      </span>
                    </div>
                    {cmpCounts.added + cmpCounts.removed + cmpCounts.mismatch > 0 && (
                      <VscButton size="sm" variant="secondary" onClick={handleJumpFirstMismatch} data-testid="dl-cmp-first-mismatch-btn">
                        Jump to First Mismatch
                      </VscButton>
                    )}
                  </div>
                  {cmpResult.redactedInfo && <p className="text-[11px] text-content-muted">{cmpResult.redactedInfo}</p>}
                  {cmpResult.diffs.length > 0 && (
                    <ul ref={diffListRef} className="max-h-56 divide-y divide-stroke-subtle overflow-y-auto font-mono text-[11px]">
                      {cmpResult.diffs.map((d, i) => {
                        const isMismatch = d.kind !== 'match';
                        return (
                          <li
                            key={i}
                            tabIndex={isMismatch ? -1 : undefined}
                            data-diff-mismatch={isMismatch ? 'true' : undefined}
                            className="grid grid-cols-1 gap-1 py-1 sm:grid-cols-[140px_1fr_1fr]"
                          >
                            <span className={isMismatch ? 'text-danger' : 'text-success'}>
                              {d.kind === 'added' ? '+ ' : d.kind === 'removed' ? '- ' : d.kind === 'mismatch' ? '~ ' : '= '}
                              {d.kind.toUpperCase()} {d.location}
                            </span>
                            <span className="truncate text-content-secondary">exp: {d.expected ?? '(none)'}</span>
                            <span className="truncate text-content-primary">act: {d.actual ?? '(none)'}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              {labState.comparisons.length > 0 && (
                <div className="rounded border border-stroke-subtle bg-surface-base p-2.5 space-y-1.5" data-testid="dl-cmp-history">
                  <div className="text-[11px] font-medium text-content-secondary">Saved Comparisons ({labState.comparisons.length})</div>
                  <ul className="max-h-36 divide-y divide-stroke-subtle overflow-y-auto text-[11px]">
                    {labState.comparisons.slice(0, 10).map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                        <button
                          type="button"
                          className="min-w-0 flex-1 truncate text-left hover:underline"
                          onClick={() => {
                            setCmpMode(c.mode);
                            if (c.options) setCmpOptions({ ...DEFAULT_COMPARE_OPTIONS, ...c.options });
                            setCmpExpected(c.expectedText);
                            setCmpActualOverride(c.actualText);
                            setCmpResult({
                              status: c.status,
                              summary: c.summary,
                              diffs: c.diffs,
                              truncated: c.truncated,
                              actualText: c.actualText,
                            });
                          }}
                        >
                          [{c.status.toUpperCase()}] {c.mode.toUpperCase()} | {c.summary} ({formatTime(c.createdAt)})
                        </button>
                        <VscButton size="sm" variant="ghost" aria-label="Delete saved comparison" onClick={() => deleteOutputComparison(projectId, c.id)}>
                          <Trash2 className="h-3 w-3 text-danger" aria-hidden="true" />
                        </VscButton>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: #53 Fixed Time & Randomness */}
          {activeTab === 'determinism' && (
            <div role="tabpanel" data-testid="dl-panel-determinism" className="space-y-3">
              <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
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
                        const next = applyDeterminism(!labState.determinism.enabled);
                        if (!next) return;
                        setStatusMsg(
                          next.enabled
                            ? `Deterministic mode ENABLED (${next.fixedIsoDate}, seed "${next.seed}").`
                            : 'Deterministic mode disabled. Normal Date and Math.random resumed.',
                        );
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

                <div className="text-[11px] text-content-muted">Timezone interpretation: {tzSummary}</div>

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
                      const next = applyDeterminism();
                      if (next) setStatusMsg(`Saved settings (${next.fixedIsoDate}, seed "${next.seed}").`);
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
                  {busy && (
                    <VscButton size="sm" variant="danger" onClick={handleCancelRunning} icon={<Square className="h-3 w-3" aria-hidden="true" />}>
                      Cancel
                    </VscButton>
                  )}
                </div>

                {/* Named reusable presets */}
                <div className="border-t border-stroke-subtle pt-2 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={detPresetName}
                      onChange={(e) => setDetPresetName(e.target.value)}
                      placeholder="Preset name (e.g. Launch Day)"
                      aria-label="Determinism preset name"
                      data-testid="dl-det-preset-name"
                      className="flex-1 rounded border border-stroke-strong bg-surface-raised px-2 py-1 text-xs text-content-primary"
                    />
                    <VscButton
                      size="sm"
                      variant="secondary"
                      data-testid="dl-det-save-preset-btn"
                      onClick={() => {
                        const v = validateDeterminismConfig({ fixedIsoDate: detIsoInput, seed: detSeedInput });
                        if (!v.ok || !v.normalizedIsoDate || !v.normalizedSeed) {
                          setErrorMsg(v.error ?? 'Invalid determinism settings.');
                          return;
                        }
                        const saved = saveDeterminismPreset(projectId, {
                          name: detPresetName,
                          fixedIsoDate: v.normalizedIsoDate,
                          seed: v.normalizedSeed,
                        });
                        setDetPresetName('');
                        setStatusMsg(`Saved preset "${saved.name}".`);
                      }}
                    >
                      Save Preset
                    </VscButton>
                  </div>
                  {(labState.determinism.presets?.length ?? 0) > 0 && (
                    <ul className="flex flex-wrap gap-1.5" data-testid="dl-det-presets-list">
                      {(labState.determinism.presets ?? []).map((p) => (
                        <li key={p.id} className="flex items-center gap-1 rounded border border-stroke-subtle bg-surface-raised px-2 py-1 text-[11px]">
                          <button
                            type="button"
                            className="hover:underline"
                            onClick={() => {
                              setDetIsoInput(p.fixedIsoDate);
                              setDetSeedInput(p.seed);
                              setStatusMsg(`Loaded preset "${p.name}". Click Apply or Enable.`);
                            }}
                          >
                            {p.name} ({p.seed})
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete preset ${p.name}`}
                            onClick={() => deleteDeterminismPreset(projectId, p.id)}
                            className="text-danger hover:opacity-80"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="rounded border border-stroke-subtle bg-surface-base p-3 text-[11px] text-content-secondary space-y-1">
                <div className="flex items-center gap-1.5 font-medium text-content-primary">
                  <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span>Supported Scope &amp; Uncontrolled Inputs</span>
                </div>
                <p><strong>Controlled (inside isolated sandbox &amp; static preview iframe only):</strong> zero-arg <code>new Date()</code>, <code>Date()</code>, <code>Date.now()</code>, and <code>Math.random()</code>.</p>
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
                          <span>
                            {r.label} ({r.runId.slice(-6)}) | det:
                            {r.determinism?.enabled ? `ON (${r.determinism.fixedIsoDate}, seed:${r.determinism.seed})` : 'OFF'}
                          </span>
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
                  <div className="flex items-center gap-1.5">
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
                    {busy && (
                      <VscButton size="sm" variant="danger" data-testid="dl-patch-cancel-btn" onClick={handleCancelRunning} icon={<Square className="h-3 w-3" aria-hidden="true" />}>
                        Cancel
                      </VscButton>
                    )}
                  </div>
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
                {patchInputDiff && selectedSourceRun && variantInputText !== selectedSourceRun.inputText && (
                  <div className="rounded border border-stroke-subtle bg-surface-raised p-2 font-mono text-[10px]" data-testid="dl-patch-input-diff">
                    <span className="text-content-muted">
                      Input diff vs {selectedSourceRun.runId.slice(-6)}: +{patchInputDiff.added} -{patchInputDiff.removed} ~{patchInputDiff.changed}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-2">
                  <VscButton
                    size="sm"
                    variant="secondary"
                    disabled={!selectedSourceRun}
                    data-testid="dl-patch-restore-btn"
                    onClick={() => {
                      if (selectedSourceRun) setVariantInputText(selectedSourceRun.inputText);
                    }}
                  >
                    Restore Original Input
                  </VscButton>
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
                      const liveHash = getEntryCode(v.entryFile).hash;
                      const sourceChanged = Boolean(v.sourceContentHash && v.sourceContentHash !== liveHash);
                      const isRenaming = renamingVariantId === v.id;
                      return (
                        <div key={v.id} className="rounded border border-stroke-subtle bg-surface-raised p-2.5" data-testid="dl-patch-variant-row">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {isRenaming ? (
                                <form
                                  className="flex items-center gap-1"
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    renameInputVariant(projectId, v.id, renameDraft);
                                    setRenamingVariantId(null);
                                  }}
                                >
                                  <input
                                    type="text"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    aria-label="New variant name"
                                    className="rounded border border-stroke-strong bg-surface-base px-1.5 py-0.5 text-xs text-content-primary"
                                  />
                                  <VscButton size="sm" variant="primary" type="submit">Save</VscButton>
                                  <VscButton size="sm" variant="ghost" type="button" onClick={() => setRenamingVariantId(null)}>Cancel</VscButton>
                                </form>
                              ) : (
                                <span className="font-semibold text-content-primary">{v.name}</span>
                              )}
                              <VscBadge tone={v.lastStatus === 'succeeded' ? 'success' : v.lastStatus === 'cancelled' ? 'neutral' : 'danger'}>
                                {v.lastStatus ?? 'pending'}
                              </VscBadge>
                              {v.lastDurationMs !== undefined && (
                                <span className="font-mono text-[10px] text-content-muted">{v.lastDurationMs} ms</span>
                              )}
                              {sourceChanged && (
                                <VscBadge tone="warning">Source changed since capture</VscBadge>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <VscButton size="sm" variant="secondary" disabled={busy} onClick={() => void handleRerunSavedVariant(v)}>
                                Rerun
                              </VscButton>
                              <VscButton
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setRenamingVariantId(v.id);
                                  setRenameDraft(v.name);
                                }}
                              >
                                Rename
                              </VscButton>
                              <VscButton
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  const copy = duplicateInputVariant(projectId, v.id);
                                  if (copy) setStatusMsg(`Duplicated variant "${copy.name}".`);
                                }}
                              >
                                Duplicate
                              </VscButton>
                              <VscButton
                                size="sm"
                                variant="ghost"
                                onClick={() => deleteInputVariant(projectId, v.id)}
                                icon={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                              >
                                Remove
                              </VscButton>
                            </div>
                          </div>
                          <div className="mt-1.5 grid grid-cols-1 gap-2 font-mono text-[11px] sm:grid-cols-2">
                            <div>
                              <span className="text-content-muted">Original Output ({v.sourceRunId.slice(-6)}):</span>
                              <pre className="whitespace-pre-wrap text-content-secondary [overflow-wrap:anywhere]">{orig?.output || orig?.stdout || '(unavailable)'}</pre>
                            </div>
                            <div>
                              <span className="text-content-muted">Variant Output (exit:{v.lastExitCode ?? 'n/a'}):</span>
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
              <div className="rounded border border-stroke-subtle bg-surface-base p-2.5 text-[11px] text-content-secondary space-y-1">
                <div className="font-medium text-content-primary">Detected Test Runners &amp; Support</div>
                <div className="flex flex-wrap gap-1.5">
                  {detectedFrameworks.map((fw) => (
                    <VscBadge key={fw.id} tone={fw.runnableInBrowserSandbox ? 'success' : 'neutral'}>
                      {fw.label}
                    </VscBadge>
                  ))}
                </div>
                <p className="text-content-muted">
                  Generated <code>.test.mjs</code> files execute the actual project source file (ESM export or global <code>run(input)</code> via <code>node:vm</code>). Non-JS runtimes (Python/Ruby/WASM) use their dedicated runners in Workflows &amp; Tooling.
                </p>
              </div>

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
                      <span className="mb-1 block text-[11px] text-content-secondary">
                        Test Name (destination: <code>{draftPathPreview.filePath}</code>)
                      </span>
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
                  {!draftPathPreview.ok && (
                    <p className="text-[11px] text-danger">{draftPathPreview.error}</p>
                  )}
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

              {previewTestSource !== null && (
                <div className="rounded border border-stroke-strong bg-surface-base p-3 space-y-2" data-testid="dl-test-source-preview">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-content-primary">Generated .test.mjs Preview</span>
                    <div className="flex items-center gap-1.5">
                      <VscButton size="sm" variant="ghost" onClick={() => void copyText(previewTestSource, 'generated test source')}>
                        Copy
                      </VscButton>
                      <VscButton size="sm" variant="ghost" onClick={() => setPreviewTestSource(null)}>
                        Close
                      </VscButton>
                    </div>
                  </div>
                  <pre className="max-h-60 overflow-auto rounded border border-stroke-subtle bg-surface-raised p-2 font-mono text-[10px] text-content-primary">
                    {previewTestSource}
                  </pre>
                </div>
              )}

              {confirmSaveTestFile && (
                <div role="alertdialog" data-testid="dl-test-export-confirm" className="space-y-2 rounded border border-stroke-strong bg-surface-base p-3">
                  <p className="text-content-primary">
                    Save {confirmSaveTestFile.length} generated test case(s) to <code>{exportSuitePath}</code>? Existing files will not be overwritten automatically.
                  </p>
                  <div className="flex justify-end gap-2">
                    <VscButton size="sm" variant="secondary" onClick={() => setConfirmSaveTestFile(null)}>Cancel</VscButton>
                    <VscButton
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        if (projectFiles.some((f) => f.path === exportSuitePath)) {
                          setErrorMsg(`File "${exportSuitePath}" already exists. Rename test to avoid overwriting.`);
                        } else if (onCreateOrUpdateProjectFile) {
                          onCreateOrUpdateProjectFile(exportSuitePath, buildStandaloneNodeTestSource(confirmSaveTestFile));
                          setStatusMsg(`Saved runnable test file "${exportSuitePath}".`);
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
                  {onCreateOrUpdateProjectFile && selectedExportTestIds.size > 1 && (
                    <div className="flex items-center justify-between rounded border border-stroke-subtle bg-surface-base px-3 py-1.5">
                      <span className="text-[11px] text-content-secondary">{selectedExportTestIds.size} test(s) selected for suite export</span>
                      <VscButton
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setConfirmSaveTestFile(labState.tests.filter((t) => selectedExportTestIds.has(t.id)))
                        }
                      >
                        Export Selected Suite
                      </VscButton>
                    </div>
                  )}
                  {labState.tests.map((t) => {
                    const checked = selectedExportTestIds.has(t.id);
                    return (
                      <div key={t.id} className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2" data-testid="dl-saved-test-row">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              aria-label={`Select test ${t.name} for suite export`}
                              onChange={(e) => {
                                setSelectedExportTestIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(t.id);
                                  else next.delete(t.id);
                                  return next;
                                });
                              }}
                            />
                            <span className="font-semibold text-content-primary">{t.name}</span>
                            {t.lastResult && (
                              <VscBadge tone={t.lastResult.passed ? 'success' : 'danger'} testId="dl-saved-test-status">
                                {t.lastResult.passed ? 'PASS' : 'FAIL'}
                              </VscBadge>
                            )}
                            <span className="text-[10px] text-content-muted">
                              {t.assertions.length} assertion(s) | entry: {t.entryFile || 'main.js'} | run: {t.sourceRunId.slice(-6)}
                            </span>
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
                            <VscButton
                              size="sm"
                              variant="ghost"
                              data-testid="dl-test-preview-btn"
                              onClick={() => setPreviewTestSource(buildStandaloneNodeTestSource(t))}
                            >
                              Preview
                            </VscButton>
                            {onCreateOrUpdateProjectFile && (
                              <VscButton size="sm" variant="secondary" onClick={() => setConfirmSaveTestFile([t])}>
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
                                {o.reason ? `: ${o.reason}` : ''}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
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

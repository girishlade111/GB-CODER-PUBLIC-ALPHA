import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  FolderOpen,
  GitCommit,
  History,
  Info,
  Loader2,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { ProjectFile, ProjectType } from '../../types/files';
import type {
  ProjectImportSource,
  ProjectRecord,
} from '../../services/projects/projectDatabase';
import {
  type ContaminationReport,
  type RecoveryComparisonPlan,
  type RecoveryFileDiffEntry,
  type RecoverySourceOption,
  applyProjectRecovery,
  buildRecoveryComparisonPlan,
  detectProjectContamination,
  listLocalRecoverySources,
  loadRecoverySourceFiles,
  loadRecoverySourceFromBackupFile,
  loadRecoverySourceFromFolder,
  rollbackProjectRecovery,
} from '../../services/recovery/projectRecoveryService';
import { VscBadge, VscButton, VscDialog } from '../ui/vscPrimitives';

export interface ProjectFileRecoveryModalProps {
  isOpen: boolean;
  projectId: string;
  projectName: string;
  projectType: ProjectType;
  projectEntry?: string;
  importSource?: ProjectImportSource;
  currentFiles: ProjectFile[];
  onClose: () => void;
  onRecovered: (payload: {
    projectId: string;
    nextFiles: ProjectFile[];
    updatedRecord?: ProjectRecord | null;
    checkpointId?: string;
    updatedPaths: string[];
    removedPaths: string[];
  }) => void | Promise<void>;
}

const STATUS_BADGE: Record<
  RecoveryFileDiffEntry['status'],
  { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }
> = {
  damaged_match: { label: 'Damaged entry', tone: 'danger' },
  missing_entry: { label: 'Missing entry', tone: 'danger' },
  suspected_injected_starter: { label: 'Possible starter file', tone: 'warning' },
  modified_user_file: { label: 'Modified locally', tone: 'warning' },
  ambiguous_conflict: { label: 'Ambiguous', tone: 'warning' },
  candidate_only: { label: 'Missing locally', tone: 'accent' },
  current_only: { label: 'Current only', tone: 'neutral' },
  unchanged: { label: 'Identical', tone: 'success' },
};

const shortHash = (hash: string | null): string => (hash ? hash.slice(0, 10) : 'none');

export const ProjectFileRecoveryModal: React.FC<ProjectFileRecoveryModalProps> = ({
  isOpen,
  projectId,
  projectName,
  projectType,
  projectEntry,
  importSource,
  currentFiles,
  onClose,
  onRecovered,
}) => {
  const currentFilesRef = useRef(currentFiles);
  currentFilesRef.current = currentFiles;
  const folderInputRef = useRef<HTMLInputElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  const [isLoadingSources, setIsLoadingSources] = useState(false);
  const [isComparing, setIsComparing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isRollingBack, setIsRollingBack] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [sources, setSources] = useState<RecoverySourceOption[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [plan, setPlan] = useState<RecoveryComparisonPlan | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [selectedRemovals, setSelectedRemovals] = useState<Set<string>>(new Set());
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [lastCheckpointId, setLastCheckpointId] = useState<string | null>(null);

  const report: ContaminationReport = useMemo(
    () =>
      detectProjectContamination({
        projectId,
        projectType,
        entry: projectEntry,
        importSource,
        files: currentFiles,
        hasVerifiedHistory: sources.some(
          (s) => s.kind === 'checkpoint' || s.kind === 'snapshot' || s.kind === 'git',
        ),
      }),
    [projectId, projectType, projectEntry, importSource, currentFiles, sources],
  );

  const buildPlanForSource = useCallback(
    async (source: RecoverySourceOption) => {
      setIsComparing(true);
      setError(null);
      setStatusMessage(null);
      try {
        const candidateFiles = await loadRecoverySourceFiles(projectId, source);
        if (candidateFiles.length === 0) {
          setPlan(null);
          setSelectedPaths(new Set());
          setSelectedRemovals(new Set());
          setError('Selected recovery source contained no readable files.');
          return;
        }
        const nextPlan = await buildRecoveryComparisonPlan(
          currentFiles,
          candidateFiles,
          source,
          report,
        );
        setPlan(nextPlan);
        setSelectedSourceId(source.id);
        setSelectedPaths(
          new Set(nextPlan.entries.filter((e) => e.preselected).map((e) => e.path)),
        );
        setSelectedRemovals(new Set());
        const firstInteresting =
          nextPlan.entries.find((e) => e.status === 'damaged_match' || e.status === 'missing_entry') ??
          nextPlan.entries.find((e) => e.status !== 'unchanged') ??
          nextPlan.suspectedInjected[0] ??
          null;
        setFocusedPath(firstInteresting?.path ?? null);
      } catch (err) {
        setPlan(null);
        setError(err instanceof Error ? err.message : 'Failed to compare recovery source.');
      } finally {
        setIsComparing(false);
      }
    },
    [projectId, currentFiles, report],
  );

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setIsLoadingSources(true);
    setError(null);
    setStatusMessage(null);
    setLastCheckpointId(null);
    setPlan(null);
    setSelectedSourceId(null);
    setSelectedPaths(new Set());
    setSelectedRemovals(new Set());
    setFocusedPath(null);

    void listLocalRecoverySources(projectId, currentFilesRef.current)
      .then((found) => {
        if (cancelled) return;
        setSources(found);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not scan local recovery history.');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingSources(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, projectId]);

  const handleFolderPicked = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setIsComparing(true);
    try {
      const folderSource = await loadRecoverySourceFromFolder(fileList);
      setSources((prev) => [
        ...prev.filter((s) => s.kind !== 'local-folder'),
        folderSource,
      ]);
      await buildPlanForSource(folderSource);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read selected folder.');
      setIsComparing(false);
    }
  };

  const handleBackupPicked = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    setError(null);
    setIsComparing(true);
    try {
      const backupSource = await loadRecoverySourceFromBackupFile(file);
      setSources((prev) => [
        ...prev.filter((s) => s.kind !== 'backup-file'),
        backupSource,
      ]);
      await buildPlanForSource(backupSource);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read backup file.');
      setIsComparing(false);
    }
  };

  const toggleRestorePath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleRemovalPath = (path: string) => {
    setSelectedRemovals((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleApply = async () => {
    if (!plan) return;
    setIsApplying(true);
    setError(null);
    setStatusMessage(null);
    try {
      const inferredFramework =
        report.hasFrameworkManifest && projectType === 'plain'
          ? report.frameworkHint === 'Vue'
            ? 'vue'
            : report.frameworkHint === 'React'
              ? 'react'
              : undefined
          : undefined;
      const result = await applyProjectRecovery({
        projectId,
        plan,
        selectedPaths: Array.from(selectedPaths),
        selectedRemovals: Array.from(selectedRemovals),
        inferredProjectType: inferredFramework,
        inferredEntry: projectEntry,
      });
      if (!result.ok) {
        if (result.checkpointId) setLastCheckpointId(result.checkpointId);
        setError(result.error ?? 'Recovery failed.');
        return;
      }
      setLastCheckpointId(result.checkpointId ?? null);
      const restoredCount = result.updatedPaths?.length ?? 0;
      const removedCount = result.removedPaths?.length ?? 0;
      setStatusMessage(
        `Recovered ${restoredCount} file(s)${removedCount > 0 ? ` and removed ${removedCount} confirmed starter file(s)` : ''}. Pre-recovery checkpoint saved.`,
      );
      if (result.nextFiles) {
        await onRecovered({
          projectId,
          nextFiles: result.nextFiles,
          updatedRecord: result.updatedRecord,
          checkpointId: result.checkpointId,
          updatedPaths: result.updatedPaths ?? [],
          removedPaths: result.removedPaths ?? [],
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unexpected recovery error.');
    } finally {
      setIsApplying(false);
    }
  };

  const handleRollback = async () => {
    if (!lastCheckpointId) return;
    setIsRollingBack(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await rollbackProjectRecovery(projectId, lastCheckpointId);
      if (!res.ok || !res.files) {
        setError(res.error ?? 'Rollback failed.');
        return;
      }
      setStatusMessage('Rolled back to the pre-recovery checkpoint.');
      await onRecovered({
        projectId,
        nextFiles: res.files,
        checkpointId: lastCheckpointId,
        updatedPaths: res.files.map((f) => f.path),
        removedPaths: [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setIsRollingBack(false);
    }
  };

  const visibleEntries = useMemo(() => {
    if (!plan) return [];
    return showUnchanged
      ? plan.entries
      : plan.entries.filter((entry) => entry.status !== 'unchanged');
  }, [plan, showUnchanged]);

  const focusedEntry = useMemo(() => {
    if (!plan || !focusedPath) return null;
    return (
      plan.entries.find((e) => e.path === focusedPath) ??
      plan.suspectedInjected.find((e) => e.path === focusedPath) ??
      null
    );
  }, [plan, focusedPath]);

  const totalSelected = selectedPaths.size + selectedRemovals.size;

  const sourceIcon = (kind: RecoverySourceOption['kind']) => {
    switch (kind) {
      case 'checkpoint':
      case 'snapshot':
        return <History className="h-3.5 w-3.5 shrink-0" aria-hidden />;
      case 'git':
        return <GitCommit className="h-3.5 w-3.5 shrink-0" aria-hidden />;
      case 'local-folder':
        return <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />;
      case 'backup-file':
        return <Archive className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    }
  };

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={() => {
        if (!isApplying && !isRollingBack) onClose();
      }}
      title="Project File Recovery"
      subtitle={`Compare and restore files inside "${projectName}" without deleting or recreating the project`}
      icon={<ShieldCheck className="h-4 w-4" aria-hidden />}
      testId="project-recovery-modal"
      maxWidthClass="max-w-5xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px] text-content-muted">
            {lastCheckpointId ? (
              <VscButton
                variant="secondary"
                size="sm"
                onClick={() => void handleRollback()}
                loading={isRollingBack}
                disabled={isApplying}
                data-testid="recovery-rollback-btn"
                icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
              >
                Roll Back Last Repair
              </VscButton>
            ) : (
              <span>
                A verified backup checkpoint is created automatically before any repair writes.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <VscButton
              variant="secondary"
              size="sm"
              onClick={onClose}
              disabled={isApplying || isRollingBack}
              data-testid="recovery-cancel-btn"
            >
              {lastCheckpointId ? 'Close' : 'Cancel'}
            </VscButton>
            <VscButton
              variant="primary"
              size="sm"
              onClick={() => void handleApply()}
              loading={isApplying}
              disabled={!plan || totalSelected === 0 || isComparing || isRollingBack}
              data-testid="recovery-apply-btn"
              icon={<Check className="h-3.5 w-3.5" aria-hidden />}
            >
              {totalSelected > 0
                ? `Restore Selected (${totalSelected})`
                : 'Restore Selected'}
            </VscButton>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Diagnosis summary */}
        <section
          aria-label="Contamination diagnosis"
          className="rounded-[6px] border border-stroke-subtle bg-surface-base p-3"
          data-testid="recovery-diagnosis"
        >
          <div className="flex flex-wrap items-center gap-2">
            {report.detected ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
            ) : (
              <Info className="h-4 w-4 shrink-0 text-accent" aria-hidden />
            )}
            <span className="text-xs font-semibold text-content-primary">
              {report.summary}
            </span>
            {report.detected && (
              <VscBadge tone={report.confidence === 'high' ? 'danger' : 'warning'}>
                {report.confidence === 'high' ? 'High confidence' : 'Review recommended'}
              </VscBadge>
            )}
          </div>
          {report.signals.length > 0 && (
            <ul className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {report.signals.map((sig) => (
                <li
                  key={sig.code}
                  className="rounded-[4px] border border-stroke-subtle bg-surface-raised px-2.5 py-1.5 text-[11px] text-content-secondary"
                >
                  <span className="font-medium text-content-primary">{sig.label}: </span>
                  {sig.detail}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Source selection in priority order */}
        <section aria-label="Recovery sources" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-content-primary">
              Choose Recovery Source (local only, never downloads automatically)
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={folderInputRef}
                type="file"
                multiple
                // @ts-expect-error non-standard folder selection attribute
                webkitdirectory=""
                directory=""
                aria-label="Choose original local project folder"
                data-testid="recovery-folder-input"
                className="hidden"
                onChange={(e) => {
                  void handleFolderPicked(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={backupInputRef}
                type="file"
                accept=".zip,.json"
                aria-label="Choose backup archive or JSON"
                data-testid="recovery-backup-input"
                className="hidden"
                onChange={(e) => {
                  void handleBackupPicked(e.target.files);
                  e.target.value = '';
                }}
              />
              <VscButton
                variant="secondary"
                size="xs"
                onClick={() => folderInputRef.current?.click()}
                disabled={isComparing || isApplying}
                data-testid="recovery-choose-folder-btn"
                icon={<FolderOpen className="h-3.5 w-3.5" aria-hidden />}
              >
                Choose Original Local Folder
              </VscButton>
              <VscButton
                variant="secondary"
                size="xs"
                onClick={() => backupInputRef.current?.click()}
                disabled={isComparing || isApplying}
                data-testid="recovery-choose-backup-btn"
                icon={<Archive className="h-3.5 w-3.5" aria-hidden />}
              >
                Choose Backup ZIP/JSON
              </VscButton>
            </div>
          </div>

          {isLoadingSources ? (
            <div className="flex items-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base px-3 py-2.5 text-xs text-content-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden />
              Checking local checkpoints, snapshots, and Git history...
            </div>
          ) : sources.length === 0 ? (
            <div className="rounded-[6px] border border-stroke-subtle bg-surface-base px-3 py-2.5 text-xs text-content-secondary">
              No local checkpoints, matching snapshots, or Git commits were found for this project.
              Select your original project folder on disk with &quot;Choose Original Local Folder&quot;
              or select a backup ZIP/JSON file to compare and restore affected files safely.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" role="radiogroup" aria-label="Available recovery sources">
              {sources.map((src) => {
                const isSelected = selectedSourceId === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={isComparing || isApplying}
                    onClick={() => void buildPlanForSource(src)}
                    data-testid={`recovery-source-${src.kind}`}
                    className={`flex items-start justify-between gap-2 rounded-[6px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50 ${
                      isSelected
                        ? 'border-accent bg-accent-subtle text-content-primary'
                        : 'border-stroke-subtle bg-surface-base text-content-secondary hover:border-stroke-strong hover:bg-surface-hover'
                    }`}
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      {sourceIcon(src.kind)}
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-content-primary">
                          {src.label}
                        </div>
                        <div className="truncate text-[11px] text-content-muted">
                          {src.detail}
                        </div>
                      </div>
                    </div>
                    {src.isCleanCandidate === false && (
                      <VscBadge tone="warning">Damaged</VscBadge>
                    )}
                    {src.isCleanCandidate === true && (
                      <VscBadge tone="success">Clean</VscBadge>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {error && (
          <div
            role="alert"
            data-testid="recovery-error"
            className="flex items-start gap-2 rounded-[6px] border border-danger/40 bg-danger-subtle px-3 py-2 text-xs text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{error}</span>
          </div>
        )}

        {statusMessage && (
          <div
            role="status"
            data-testid="recovery-status"
            className="flex items-start gap-2 rounded-[6px] border border-success/40 bg-success-subtle px-3 py-2 text-xs text-success"
          >
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{statusMessage}</span>
          </div>
        )}

        {isComparing && (
          <div className="flex items-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base px-3 py-4 text-xs text-content-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
            Computing normalized path and SHA-256 file comparison...
          </div>
        )}

        {plan && !isComparing && (
          <div className="flex flex-col gap-3">
            {plan.lowOverlapWarning && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[6px] border border-warning/40 bg-warning-subtle px-3 py-2 text-xs text-warning"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>{plan.lowOverlapWarning}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-content-muted">
              <span>
                Origin: <strong className="text-content-primary">{plan.source.label}</strong> ({plan.overlapCount} matching path(s), {plan.changedCount} changed, {plan.damagedCount} confidently damaged)
              </span>
              <button
                type="button"
                onClick={() => setShowUnchanged((v) => !v)}
                className="text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                {showUnchanged ? 'Hide identical files' : 'Show identical files'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {/* File selection list */}
              <div
                className="max-h-72 overflow-y-auto rounded-[6px] border border-stroke-subtle bg-surface-base"
                data-testid="recovery-file-list"
              >
                {visibleEntries.length === 0 ? (
                  <p className="p-4 text-xs text-content-muted">
                    All compared files match this recovery source.
                  </p>
                ) : (
                  <ul className="divide-y divide-stroke-subtle">
                    {visibleEntries.map((entry) => {
                      const canRestore = entry.candidateContent !== null && entry.status !== 'unchanged';
                      const badge = STATUS_BADGE[entry.status];
                      const checked = selectedPaths.has(entry.path);
                      const isFocused = focusedPath === entry.path;
                      return (
                        <li
                          key={entry.path}
                          className={`flex items-start gap-2 px-3 py-2 text-xs transition-colors ${
                            isFocused ? 'bg-accent-subtle/60' : 'hover:bg-surface-hover'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!canRestore || isApplying}
                            onChange={() => toggleRestorePath(entry.path)}
                            aria-label={`Restore ${entry.path}`}
                            data-testid={`recovery-checkbox-${entry.path}`}
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--vscode-focusBorder)]"
                          />
                          <button
                            type="button"
                            onClick={() => setFocusedPath(entry.path)}
                            className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-mono text-[11px] font-medium text-content-primary">
                                {entry.path}
                              </span>
                              <VscBadge tone={badge.tone}>{badge.label}</VscBadge>
                            </div>
                            <span className="text-[11px] text-content-muted">
                              {entry.reason}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Diff preview pane */}
              <div className="flex max-h-72 flex-col overflow-hidden rounded-[6px] border border-stroke-subtle bg-surface-base">
                {focusedEntry ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-subtle bg-surface-raised px-3 py-1.5 text-[11px]">
                      <span className="truncate font-mono font-medium text-content-primary">
                        {focusedEntry.path}
                      </span>
                      <span className="font-mono text-content-muted">
                        cur:{shortHash(focusedEntry.currentHash)} / src:{shortHash(focusedEntry.candidateHash)}
                      </span>
                    </div>
                    <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-stroke-subtle overflow-y-auto sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                      <div className="min-w-0 p-2">
                        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-content-muted">
                          Current Stored File
                        </div>
                        <pre className="whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-content-secondary">
                          {focusedEntry.currentContent ?? '(missing in current project)'}
                        </pre>
                      </div>
                      <div className="min-w-0 p-2">
                        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-content-muted">
                          Candidate Recovery Source
                        </div>
                        <pre className="whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-content-primary">
                          {focusedEntry.candidateContent ?? '(absent in recovery source)'}
                        </pre>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="p-4 text-xs text-content-muted">
                    Select a file row to inspect current vs candidate contents.
                  </p>
                )}
              </div>
            </div>

            {/* Separate section for potentially injected starter files */}
            {plan.suspectedInjected.length > 0 && (
              <section
                aria-label="Potentially injected starter files"
                data-testid="recovery-suspected-injected"
                className="rounded-[6px] border border-warning/40 bg-surface-base p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                  <h4 className="text-xs font-semibold text-content-primary">
                    Potentially Injected Starter Files (never deleted automatically)
                  </h4>
                </div>
                <p className="mt-1 text-[11px] text-content-muted">
                  These unreferenced files match GB Coder default starter templates and are absent
                  from the selected recovery source. Check a file only if you want to remove it.
                </p>
                <ul className="mt-2 space-y-1.5">
                  {plan.suspectedInjected.map((entry) => (
                    <li
                      key={entry.path}
                      className="flex items-start gap-2 rounded-[4px] border border-stroke-subtle bg-surface-raised px-2.5 py-2 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={selectedRemovals.has(entry.path)}
                        disabled={isApplying}
                        onChange={() => toggleRemovalPath(entry.path)}
                        aria-label={`Remove suspected injected file ${entry.path}`}
                        data-testid={`recovery-remove-${entry.path}`}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--vscode-focusBorder)]"
                      />
                      <button
                        type="button"
                        onClick={() => setFocusedPath(entry.path)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px] font-medium text-content-primary">
                            Remove {entry.path}
                          </span>
                          <VscBadge tone="warning">Unreferenced starter match</VscBadge>
                        </div>
                        <span className="text-[11px] text-content-muted">{entry.reason}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </VscDialog>
  );
};

export default ProjectFileRecoveryModal;

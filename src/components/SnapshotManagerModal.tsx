import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Clock,
  Database,
  Download,
  Edit2,
  Eye,
  FileCode2,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useSnapshots } from '../hooks/useSnapshots';
import type { Snapshot } from '../services/snapshotService';
import type { ProjectFile, ProjectType } from '../types/files';
import {
  CHECKPOINTS_UPDATED_EVENT,
  checkpointStore,
  loadCheckpointSettings,
} from '../services/checkpoints/checkpointStore';
import { classifyCheckpointFiles } from '../services/checkpoints/checkpointPrivacy';
import {
  normalizeProjectFileForCheckpoint,
  type CheckpointDiffResult,
  type CheckpointRecord,
  type CheckpointSettings,
  type CheckpointStorageStats,
  type RestoreJournalRecord,
} from '../services/checkpoints/checkpointTypes';
import { readProjectFiles, snapshotOf } from '../services/projects/projectDatabase';
import { formatBytes } from '../services/projectArchiveService';
import { useTheme } from '../hooks/useTheme';
import { LocalDiffEditor } from './LocalMonacoEditor';
import { VscBadge, VscButton, VscSelect } from './ui/vscPrimitives';

interface SnapshotManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRestore: (snapshot: Snapshot) => void;
  onPreview: (snapshot: Snapshot) => void;
  projectId?: string;
  projectType?: ProjectType;
  currentFiles?: ProjectFile[];
  dirtyPaths?: Set<string>;
  onApplyRestoredFiles?: (
    files: ProjectFile[],
    meta: {
      projectId: string;
      preRestoreCheckpointId?: string;
      previewBaseline?: Map<string, string>;
    },
  ) => Promise<void>;
}

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Manual',
  'auto:interval': 'Auto (Interval)',
  'auto:pre-restore': 'Pre-Restore',
  'auto:destructive': 'Auto (Safety)',
  'auto:multi-file-edit': 'Auto (Multi-file)',
  'auto:ai-edit': 'Auto (AI Edit)',
  'legacy-snapshot': 'Legacy Snapshot',
};

const SnapshotManagerModal: React.FC<SnapshotManagerModalProps> = ({
  isOpen,
  onClose,
  onRestore,
  onPreview,
  projectId,
  projectType: _projectType,
  currentFiles = [],
  dirtyPaths,
  onApplyRestoredFiles,
}) => {
  const { isDark } = useTheme();
  const { snapshots, deleteSnapshot, renameSnapshot, exportProject } = useSnapshots();
  const hasProjectMode = Boolean(projectId && onApplyRestoredFiles);

  const [activeTab, setActiveTab] = useState<'checkpoints' | 'legacy'>(
    hasProjectMode ? 'checkpoints' : 'legacy',
  );

  // Legacy snapshots state
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'name'>('newest');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  // Project Checkpoints state
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [storageStats, setStorageStats] = useState<CheckpointStorageStats | null>(null);
  const [restoreJournal, setRestoreJournal] = useState<RestoreJournalRecord | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [cpSearch, setCpSearch] = useState('');
  const [cpTriggerFilter, setCpTriggerFilter] = useState<'all' | 'manual' | 'auto' | 'protected'>('all');
  const [cpSort, setCpSort] = useState<'newest' | 'oldest' | 'name'>('newest');

  // Create form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newProtected, setNewProtected] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // Edit metadata
  const [editingCpId, setEditingCpId] = useState<string | null>(null);
  const [editCpName, setEditCpName] = useState('');
  const [editCpDesc, setEditCpDesc] = useState('');

  // Delete confirmation
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Diff Preview & Safe Restore state
  const [diffResult, setDiffResult] = useState<CheckpointDiffResult | null>(null);
  const [diffCheckpoint, setDiffCheckpoint] = useState<CheckpointRecord | null>(null);
  const [compareSourceId, setCompareSourceId] = useState<string>('__current__');
  const [selectedDiffPath, setSelectedDiffPath] = useState<string | null>(null);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [isDiffLoading, setIsDiffLoading] = useState(false);
  const [createPreRestore, setCreatePreRestore] = useState(true);
  const [isConfirmingRestore, setIsConfirmingRestore] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [cpSettings, setCpSettings] = useState<CheckpointSettings>(() => loadCheckpointSettings());
  const [pruneCandidateCount, setPruneCandidateCount] = useState(0);
  const [isPruning, setIsPruning] = useState(false);

  const activeRequestIdRef = useRef(0);
  const restoreAbortRef = useRef<AbortController | null>(null);
  const previewBaselineRef = useRef<Map<string, string> | null>(null);
  const previewFilesRef = useRef<ProjectFile[] | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const diffEditorRef = useRef<{
    setModel: (m: null) => void;
    getModel: () => { original?: { dispose: () => void }; modified?: { dispose: () => void } } | null;
  } | null>(null);

  useEffect(() => {
    return () => {
      const ed = diffEditorRef.current;
      if (!ed) return;
      try {
        const models = ed.getModel();
        ed.setModel(null);
        models?.original?.dispose();
        models?.modified?.dispose();
      } catch {
        // ignore already-disposed models
      }
      diffEditorRef.current = null;
    };
  }, []);

  const refreshCheckpoints = useCallback(async () => {
    if (!projectId) return;
    const reqId = ++activeRequestIdRef.current;
    setIsLoading(true);
    try {
      const latestSettings = loadCheckpointSettings();
      await checkpointStore.migrateLegacySnapshots(projectId);
      const [list, stats, journal, pruneTargets] = await Promise.all([
        checkpointStore.listCheckpoints(projectId),
        checkpointStore.getStorageStats(projectId),
        checkpointStore.getRestoreJournal(projectId),
        checkpointStore.previewRetentionCleanup(projectId, latestSettings),
      ]);
      if (activeRequestIdRef.current !== reqId) return;
      setCpSettings(latestSettings);
      setCheckpoints(list);
      setStorageStats(stats);
      setPruneCandidateCount(pruneTargets.length);
      setRestoreJournal(journal && journal.status !== 'completed' ? journal : null);
    } catch (err) {
      if (activeRequestIdRef.current !== reqId) return;
      toast.error(err instanceof Error ? err.message : 'Failed to load checkpoints.');
    } finally {
      if (activeRequestIdRef.current === reqId) setIsLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!isOpen) {
      restoreAbortRef.current?.abort();
      restoreAbortRef.current = null;
      if (previousFocusRef.current) {
        previousFocusRef.current.focus();
        previousFocusRef.current = null;
      }
      return;
    }
    if (!previousFocusRef.current && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    setActiveTab(hasProjectMode ? 'checkpoints' : 'legacy');
    setDiffResult(null);
    setDiffCheckpoint(null);
    setCompareSourceId('__current__');
    setSelectedDiffPath(null);
    setIsConfirmingRestore(false);
    setRestoreError(null);
    setConfirmDeleteId(null);
    previewBaselineRef.current = null;
    previewFilesRef.current = null;
    if (projectId) {
      void refreshCheckpoints();
    }
  }, [isOpen, hasProjectMode, projectId, refreshCheckpoints]);

  useEffect(() => {
    if (!isOpen || !projectId) return;
    const onUpdated = () => void refreshCheckpoints();
    window.addEventListener(CHECKPOINTS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(CHECKPOINTS_UPDATED_EVENT, onUpdated);
  }, [isOpen, projectId, refreshCheckpoints]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRestoring && !isCreating) {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
        if (diffResult) {
          setDiffResult(null);
          setDiffCheckpoint(null);
          setCompareSourceId('__current__');
          setIsConfirmingRestore(false);
          setRestoreError(null);
          previewBaselineRef.current = null;
          previewFilesRef.current = null;
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isRestoring, isCreating, diffResult, onClose]);

  const privacyPreview = useMemo(() => {
    if (!showCreateForm) return null;
    const settings = loadCheckpointSettings();
    return classifyCheckpointFiles(
      currentFiles.map(normalizeProjectFileForCheckpoint),
      { excludeSensitive: settings.excludeSensitiveByDefault },
    );
  }, [showCreateForm, currentFiles]);

  const filteredCheckpoints = useMemo(() => {
    const q = cpSearch.trim().toLowerCase();
    const list = checkpoints.filter((cp) => {
      if (cpTriggerFilter === 'manual' && cp.trigger !== 'manual') return false;
      if (cpTriggerFilter === 'auto' && !cp.trigger.startsWith('auto:')) return false;
      if (cpTriggerFilter === 'protected' && !cp.protected) return false;
      if (!q) return true;
      return (
        cp.name.toLowerCase().includes(q) ||
        (cp.description ?? '').toLowerCase().includes(q) ||
        (TRIGGER_LABELS[cp.trigger] ?? cp.trigger).toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => {
      if (cpSort === 'newest') return b.createdAt - a.createdAt;
      if (cpSort === 'oldest') return a.createdAt - b.createdAt;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [checkpoints, cpSearch, cpTriggerFilter, cpSort]);

  const filteredLegacySnapshots = useMemo(() => {
    const result = snapshots.filter((s) =>
      s.name.toLowerCase().includes(searchQuery.toLowerCase()),
    );
    result.sort((a, b) => {
      if (sortBy === 'newest') return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      if (sortBy === 'oldest') return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      return a.name.localeCompare(b.name);
    });
    return result;
  }, [snapshots, searchQuery, sortBy]);

  const visibleDiffEntries = useMemo(() => {
    if (!diffResult) return [];
    return diffResult.entries.filter((e) => showUnchanged || e.kind !== 'unchanged');
  }, [diffResult, showUnchanged]);

  const activeDiffEntry = useMemo(() => {
    if (!visibleDiffEntries.length) return null;
    return visibleDiffEntries.find((e) => e.path === selectedDiffPath) ?? visibleDiffEntries[0];
  }, [visibleDiffEntries, selectedDiffPath]);

  const handleCreateCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId) return;
    setIsCreating(true);
    try {
      const label = newName.trim() || `Checkpoint ${new Date().toLocaleString()}`;
      const res = await checkpointStore.createCheckpoint({
        projectId,
        name: label,
        description: newDescription.trim() || undefined,
        trigger: 'manual',
        protected: newProtected,
        files: currentFiles.map(normalizeProjectFileForCheckpoint),
      });
      setNewName('');
      setNewDescription('');
      setNewProtected(false);
      setShowCreateForm(false);
      if (res.excludedPaths.length > 0) {
        toast.success(`Checkpoint "${res.checkpoint.name}" saved (${res.excludedPaths.length} sensitive/build path(s) excluded).`);
      } else {
        toast.success(`Checkpoint "${res.checkpoint.name}" saved.`);
      }
      await refreshCheckpoints();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create checkpoint.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleOpenDiffPreview = async (
    cp: CheckpointRecord,
    openRestoreConfirm = false,
    options?: { sourceId?: string; reloadFromDb?: boolean },
  ) => {
    if (!projectId) return;
    const reqId = ++activeRequestIdRef.current;
    const nextSourceId = options?.sourceId ?? '__current__';
    setIsDiffLoading(true);
    setRestoreError(null);
    setDiffCheckpoint(cp);
    setCompareSourceId(nextSourceId);
    setIsConfirmingRestore(openRestoreConfirm);
    try {
      let result: CheckpointDiffResult;
      if (nextSourceId !== '__current__') {
        const cmp = await checkpointStore.diffTwoCheckpoints(projectId, nextSourceId, cp.id);
        result = {
          checkpointId: cp.id,
          projectId,
          checkpointName: cp.name,
          entries: cmp.entries,
          addedCount: cmp.addedCount,
          modifiedCount: cmp.modifiedCount,
          deletedCount: cmp.deletedCount,
          unchangedCount: cmp.unchangedCount,
          preservedExcludedCount: 0,
        };
      } else {
        const persistedAtPreview = await readProjectFiles(projectId);
        if (activeRequestIdRef.current !== reqId) return;
        const baselineFiles = options?.reloadFromDb ? persistedAtPreview : currentFiles;
        previewBaselineRef.current = snapshotOf(persistedAtPreview);
        previewFilesRef.current = baselineFiles;
        result = await checkpointStore.diffProjectAgainstCheckpoint(
          projectId,
          cp.id,
          baselineFiles,
        );
      }
      if (activeRequestIdRef.current !== reqId) return;
      setDiffResult(result);
      const firstChanged = result.entries.find((entry) => entry.kind !== 'unchanged');
      setSelectedDiffPath(firstChanged?.path ?? result.entries[0]?.path ?? null);
    } catch (err) {
      if (activeRequestIdRef.current !== reqId) return;
      setRestoreError(err instanceof Error ? err.message : 'Failed to compute checkpoint diff.');
      setDiffResult(null);
    } finally {
      if (activeRequestIdRef.current === reqId) setIsDiffLoading(false);
    }
  };

  const handleRunRetentionCleanup = async () => {
    if (!projectId || pruneCandidateCount === 0) return;
    if (
      !window.confirm(
        `Clean up ${pruneCandidateCount} older unprotected auto-checkpoint(s)? Protected and active recovery checkpoints are always kept.`,
      )
    ) {
      return;
    }
    setIsPruning(true);
    try {
      const res = await checkpointStore.applyRetentionCleanup(projectId, cpSettings);
      if (res.skippedActiveRestore) {
        toast.error('Retention cleanup paused while a restore is in progress.');
      } else {
        toast.success(`Removed ${res.prunedCount} old checkpoint(s) and ${res.gcRemovedBlobs} unused blob(s).`);
      }
      await refreshCheckpoints();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Retention cleanup failed.');
    } finally {
      setIsPruning(false);
    }
  };

  const handleExecuteRestore = async (targetCheckpointId?: string) => {
    const idToRestore = targetCheckpointId ?? diffCheckpoint?.id;
    if (!projectId || !idToRestore || !onApplyRestoredFiles) return;
    restoreAbortRef.current?.abort();
    const controller = new AbortController();
    restoreAbortRef.current = controller;

    setIsRestoring(true);
    setRestoreError(null);
    try {
      const filesForRestore = targetCheckpointId
        ? currentFiles
        : (previewFilesRef.current ?? currentFiles);
      const baselineForRestore = targetCheckpointId
        ? undefined
        : (previewBaselineRef.current ?? undefined);
      const result = await checkpointStore.executeSafeRestore({
        projectId,
        checkpointId: idToRestore,
        currentFiles: filesForRestore,
        previewBaseline: baselineForRestore,
        createPreRestoreCheckpoint: targetCheckpointId ? false : createPreRestore,
        signal: controller.signal,
        applyProjectFiles: onApplyRestoredFiles,
      });
      toast.success(
        `Restored ${result.restoredFiles.length} file(s)${
          result.removedPaths.length ? `, removed ${result.removedPaths.length} newer file(s)` : ''
        }${
          result.preservedExcludedPaths.length
            ? `, preserved ${result.preservedExcludedPaths.length} excluded file(s)`
            : ''
        }.`,
      );
      setDiffResult(null);
      setDiffCheckpoint(null);
      setCompareSourceId('__current__');
      setIsConfirmingRestore(false);
      previewBaselineRef.current = null;
      previewFilesRef.current = null;
      await refreshCheckpoints();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setIsRestoring(false);
      if (restoreAbortRef.current === controller) {
        restoreAbortRef.current = null;
      }
    }
  };

  const handleToggleProtect = async (cp: CheckpointRecord) => {
    if (!projectId) return;
    try {
      await checkpointStore.updateCheckpointMeta(projectId, cp.id, {
        protected: !cp.protected,
      });
      await refreshCheckpoints();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update checkpoint.');
    }
  };

  const handleSaveCpMeta = async (cpId: string) => {
    if (!projectId) return;
    try {
      await checkpointStore.updateCheckpointMeta(projectId, cpId, {
        name: editCpName.trim() || undefined,
        description: editCpDesc.trim(),
      });
      setEditingCpId(null);
      await refreshCheckpoints();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to rename checkpoint.');
    }
  };

  const handleDeleteCp = async (cpId: string) => {
    if (!projectId) return;
    try {
      await checkpointStore.deleteCheckpoint(projectId, cpId);
      setConfirmDeleteId(null);
      toast.success('Checkpoint deleted.');
      await refreshCheckpoints();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete checkpoint.');
    }
  };

  const handleLegacyRename = (id: string, currentName: string) => {
    setEditingId(id);
    setEditName(currentName);
  };

  const saveLegacyRename = (id: string) => {
    if (editName.trim()) {
      renameSnapshot(id, editName.trim());
    }
    setEditingId(null);
  };

  const handleLegacyExport = (snapshot: Snapshot) => {
    const data = exportProject(snapshot.projectState);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${snapshot.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.gbcoder`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!isOpen) return null;

  const dirtyCount = dirtyPaths?.size ?? 0;

  const content = (
    <div
      className="fixed inset-0 z-[99999] flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Project Time Machine and Checkpoints"
      data-testid="time-machine-modal"
    >
      <div className="w-full max-w-5xl h-[86vh] flex flex-col rounded-[6px] shadow-[var(--vscode-shadow-dialog)] border border-stroke-subtle bg-surface-raised overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-stroke-subtle bg-surface-base">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-[4px] bg-accent-subtle shrink-0">
              <Database className="w-5 h-5 text-accent" aria-hidden />
            </div>
            <div className="min-w-0">
              <h2 className="font-sans text-base sm:text-lg font-semibold text-content-primary truncate">
                {hasProjectMode ? 'Project Time Machine' : 'Snapshot Manager'}
              </h2>
              <p className="text-xs text-content-muted truncate">
                {hasProjectMode && storageStats
                  ? `${storageStats.checkpointCount} checkpoint(s) | ${formatBytes(storageStats.uniqueBlobBytes)} stored (${formatBytes(storageStats.dedupSavedBytes)} saved by deduplication)`
                  : `${snapshots.length} / 50 legacy snapshots`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {hasProjectMode && activeTab === 'checkpoints' && !diffResult && (
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => setShowCreateForm((v) => !v)}
                data-testid="btn-toggle-create-checkpoint"
                icon={<Plus className="w-3.5 h-3.5" aria-hidden />}
              >
                New Checkpoint
              </VscButton>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={isRestoring}
              aria-label="Close Time Machine"
              className="p-2 rounded-[4px] transition-colors hover:bg-surface-hover text-content-muted hover:text-content-primary disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Mode Tabs */}
        {hasProjectMode && (
          <div className="flex items-center gap-1 px-4 border-b border-stroke-subtle bg-surface-base">
            <button
              type="button"
              onClick={() => {
                setActiveTab('checkpoints');
                setDiffResult(null);
                setDiffCheckpoint(null);
                setIsConfirmingRestore(false);
              }}
              data-testid="tab-checkpoints"
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                activeTab === 'checkpoints'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-content-secondary hover:text-content-primary'
              }`}
            >
              Checkpoints ({checkpoints.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('legacy')}
              data-testid="tab-legacy-snapshots"
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                activeTab === 'legacy'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-content-secondary hover:text-content-primary'
              }`}
            >
              Legacy Snapshots ({snapshots.length})
            </button>
          </div>
        )}

        {/* Interrupted Restore Journal Banner */}
        {hasProjectMode && restoreJournal && activeTab === 'checkpoints' && (
          <div
            className="mx-4 mt-3 p-3 rounded-[4px] border border-warning/40 bg-warning/10 flex flex-wrap items-center justify-between gap-2 text-xs"
            role="alert"
            data-testid="restore-journal-banner"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden />
              <div className="min-w-0">
                <p className="font-semibold text-content-primary">
                  Previous restore did not complete ({restoreJournal.status})
                </p>
                <p className="text-content-secondary mt-0.5">
                  {restoreJournal.lastError || 'Restore was interrupted before finishing.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {restoreJournal.preRestoreCheckpointId && (
                <VscButton
                  variant="primary"
                  size="sm"
                  disabled={isRestoring}
                  onClick={() => void handleExecuteRestore(restoreJournal.preRestoreCheckpointId)}
                >
                  Recover Previous State
                </VscButton>
              )}
              <VscButton
                variant="ghost"
                size="sm"
                onClick={async () => {
                  if (!projectId) return;
                  await checkpointStore.clearRestoreJournal(projectId);
                  setRestoreJournal(null);
                }}
              >
                Dismiss
              </VscButton>
            </div>
          </div>
        )}

        {/* Project Checkpoints Tab */}
        {activeTab === 'checkpoints' && hasProjectMode && (
          diffResult && diffCheckpoint ? (
            /* Real Diff Preview & Restore Confirmation View */
            <div className="flex-1 flex flex-col min-h-0" data-testid="checkpoint-diff-view">
              <div className="px-4 py-2.5 border-b border-stroke-subtle bg-surface-canvas flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setDiffResult(null);
                      setDiffCheckpoint(null);
                      setIsConfirmingRestore(false);
                      setRestoreError(null);
                    }}
                    className="px-2 py-1 rounded-[4px] border border-stroke-subtle hover:bg-surface-hover text-content-primary"
                  >
                    Back
                  </button>
                  <span className="font-semibold text-content-primary truncate">
                    {compareSourceId === '__current__'
                      ? `Diff: Current vs "${diffCheckpoint.name}"`
                      : `Compare: "${checkpoints.find((c) => c.id === compareSourceId)?.name ?? 'Checkpoint'}" vs "${diffCheckpoint.name}"`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-48">
                    <VscSelect
                      value={compareSourceId}
                      onChange={(val) =>
                        void handleOpenDiffPreview(diffCheckpoint, isConfirmingRestore, {
                          sourceId: val,
                        })
                      }
                      ariaLabel="Compare baseline"
                      testId="checkpoint-compare-source-select"
                      options={[
                        { value: '__current__', label: 'Compare: Current' },
                        ...checkpoints
                          .filter((c) => c.id !== diffCheckpoint.id)
                          .map((c) => ({
                            value: c.id,
                            label: `vs ${c.name}`,
                          })),
                      ]}
                    />
                  </div>
                  <VscBadge tone="warning">
                    {diffResult.addedCount} {compareSourceId === '__current__' ? 'added (will remove)' : 'added'}
                  </VscBadge>
                  <VscBadge tone="neutral">{diffResult.modifiedCount} modified</VscBadge>
                  <VscBadge tone="success">
                    {diffResult.deletedCount} {compareSourceId === '__current__' ? 'deleted (will restore)' : 'removed'}
                  </VscBadge>
                  {diffResult.preservedExcludedCount > 0 && (
                    <VscBadge tone="neutral">
                      {diffResult.preservedExcludedCount} excluded (preserved)
                    </VscBadge>
                  )}
                  <label className="flex items-center gap-1.5 text-content-secondary cursor-pointer ml-1">
                    <input
                      type="checkbox"
                      checked={showUnchanged}
                      onChange={(e) => setShowUnchanged(e.target.checked)}
                    />
                    Show unchanged ({diffResult.unchangedCount})
                  </label>
                </div>
              </div>

              {restoreError && (
                <div className="mx-4 mt-2 p-2.5 rounded-[4px] border border-danger/40 bg-danger/10 text-xs text-danger flex flex-wrap items-center justify-between gap-2" role="alert" data-testid="checkpoint-restore-error">
                  <span className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
                    <span>{restoreError}</span>
                  </span>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      void handleOpenDiffPreview(diffCheckpoint, false, {
                        sourceId: '__current__',
                        reloadFromDb: true,
                      })
                    }
                    data-testid="btn-reload-checkpoint-diff"
                  >
                    Reload Diff
                  </VscButton>
                </div>
              )}

              <div className="flex-1 flex flex-col sm:flex-row min-h-0">
                {/* File List */}
                <div className="w-full sm:w-64 shrink-0 border-b sm:border-b-0 sm:border-r border-stroke-subtle overflow-y-auto bg-surface-base max-h-40 sm:max-h-none">
                  {visibleDiffEntries.length === 0 ? (
                    <div className="p-4 text-xs text-content-muted text-center">
                      No differences found between current project and this checkpoint.
                    </div>
                  ) : (
                    visibleDiffEntries.map((entry) => {
                      const active = activeDiffEntry?.path === entry.path;
                      return (
                        <button
                          key={entry.path}
                          type="button"
                          onClick={() => setSelectedDiffPath(entry.path)}
                          className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 border-b border-stroke-subtle/60 transition-colors ${
                            active
                              ? 'bg-accent-subtle text-content-primary'
                              : 'hover:bg-surface-hover text-content-secondary'
                          }`}
                        >
                          <span className="truncate flex items-center gap-1.5">
                            <FileCode2 className="w-3.5 h-3.5 shrink-0" aria-hidden />
                            <span className="truncate">{entry.path}</span>
                          </span>
                          <span className="text-[10px] uppercase shrink-0 font-mono text-content-muted">
                            {entry.kind === 'preserved-excluded' ? 'KEEP' : entry.kind.slice(0, 3)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>

                {/* Diff Viewer */}
                <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-surface-canvas">
                  {isDiffLoading ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-content-muted gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                      Computing real diff...
                    </div>
                  ) : !activeDiffEntry ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-content-muted">
                      Select a file to inspect differences.
                    </div>
                  ) : activeDiffEntry.isBinary ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-content-secondary space-y-2">
                      <p className="font-semibold text-content-primary">Binary file change: {activeDiffEntry.path}</p>
                      <p>
                        Current: {formatBytes(activeDiffEntry.currentBytes)} | Checkpoint: {formatBytes(activeDiffEntry.checkpointBytes)}
                      </p>
                      <p className="text-content-muted">
                        Binary contents are preserved verbatim via base64 encoding and SHA-256 verification.
                      </p>
                    </div>
                  ) : activeDiffEntry.tooLargeForDiff ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-content-secondary space-y-2">
                      <p className="font-semibold text-content-primary">File exceeds 1 MB inline diff limit</p>
                      <p>
                        Current: {formatBytes(activeDiffEntry.currentBytes)} | Checkpoint: {formatBytes(activeDiffEntry.checkpointBytes)}
                      </p>
                      <p className="text-content-muted">
                        Full file contents remain safe and will be restored accurately if approved.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="px-3 py-1.5 text-[11px] text-content-muted border-b border-stroke-subtle flex items-center justify-between">
                        <span>
                          Left: {compareSourceId === '__current__' ? 'Current workspace' : (checkpoints.find((c) => c.id === compareSourceId)?.name ?? 'Checkpoint')} | Right: Checkpoint &quot;{diffCheckpoint.name}&quot;
                        </span>
                        <span>{activeDiffEntry.kind === 'preserved-excluded' ? 'Excluded sensitive/build file (preserved on restore)' : activeDiffEntry.kind}</span>
                      </div>
                      <div className="flex-1 min-h-[200px]">
                        <LocalDiffEditor
                          height="100%"
                          width="100%"
                          keepCurrentOriginalModel
                          keepCurrentModifiedModel
                          original={activeDiffEntry.currentContent}
                          onMount={(editor) => {
                            diffEditorRef.current = editor as unknown as typeof diffEditorRef.current;
                          }}
                          modified={
                            activeDiffEntry.kind === 'preserved-excluded'
                              ? activeDiffEntry.currentContent
                              : activeDiffEntry.checkpointContent
                          }
                          language={activeDiffEntry.language || 'plaintext'}
                          theme={isDark ? 'vs-dark' : 'light'}
                          options={{
                            readOnly: true,
                            renderSideBySide: true,
                            minimap: { enabled: false },
                            scrollBeyondLastLine: false,
                            automaticLayout: true,
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Safe Restore Footer */}
              <div className="px-4 py-3 border-t border-stroke-subtle bg-surface-base flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-content-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createPreRestore}
                      onChange={(e) => setCreatePreRestore(e.target.checked)}
                      data-testid="checkbox-pre-restore"
                    />
                    Create automatic pre-restore recovery checkpoint (recommended)
                  </label>
                  {dirtyCount > 0 && (
                    <p className="text-warning flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
                      {dirtyCount} file(s) have unsaved changes. A pre-restore checkpoint preserves them.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <VscButton
                    variant="secondary"
                    size="sm"
                    disabled={isRestoring}
                    data-testid="btn-cancel-checkpoint-restore"
                    onClick={() => {
                      restoreAbortRef.current?.abort();
                      setDiffResult(null);
                      setDiffCheckpoint(null);
                      setIsConfirmingRestore(false);
                    }}
                  >
                    Cancel
                  </VscButton>
                  {!isConfirmingRestore ? (
                    <VscButton
                      variant="primary"
                      size="sm"
                      disabled={isRestoring || isDiffLoading}
                      onClick={() => setIsConfirmingRestore(true)}
                      data-testid="btn-review-restore"
                      icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden />}
                    >
                      Restore This Checkpoint
                    </VscButton>
                  ) : (
                    <VscButton
                      variant="primary"
                      size="sm"
                      disabled={isRestoring}
                      onClick={() => void handleExecuteRestore()}
                      data-testid="btn-confirm-checkpoint-restore"
                      icon={
                        isRestoring ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden />
                        )
                      }
                    >
                      {isRestoring ? 'Restoring...' : 'Confirm & Roll Back'}
                    </VscButton>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Checkpoint List View */
            <div className="flex-1 flex flex-col min-h-0">
              {showCreateForm && (
                <form
                  onSubmit={(e) => void handleCreateCheckpoint(e)}
                  className="p-4 border-b border-stroke-subtle bg-surface-canvas space-y-3 text-xs"
                  data-testid="create-checkpoint-form"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Checkpoint name (e.g. Before refactor)"
                      data-testid="input-checkpoint-name"
                      className="px-3 py-1.5 rounded-[2px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-content-primary outline-none focus:border-accent"
                    />
                    <input
                      type="text"
                      value={newDescription}
                      onChange={(e) => setNewDescription(e.target.value)}
                      placeholder="Optional description"
                      data-testid="input-checkpoint-desc"
                      className="px-3 py-1.5 rounded-[2px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-content-primary outline-none focus:border-accent"
                    />
                  </div>
                  {privacyPreview && (privacyPreview.excluded.length > 0 || privacyPreview.secretWarningPaths.length > 0) && (
                    <div className="p-2.5 rounded-[4px] border border-stroke-subtle bg-surface-base space-y-1 text-[11px] text-content-secondary">
                      {privacyPreview.excluded.length > 0 && (
                        <p className="flex items-center gap-1.5">
                          <Shield className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden />
                          <span>
                            Excluded by default ({privacyPreview.excluded.length}): {privacyPreview.excluded.slice(0, 5).join(', ')}
                            {privacyPreview.excluded.length > 5 ? '...' : ''}
                          </span>
                        </p>
                      )}
                      {privacyPreview.secretWarningPaths.length > 0 && (
                        <p className="flex items-center gap-1.5 text-warning">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden />
                          <span>
                            Potential secrets detected in path(s): {privacyPreview.secretWarningPaths.slice(0, 5).join(', ')}
                          </span>
                        </p>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-content-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newProtected}
                        onChange={(e) => setNewProtected(e.target.checked)}
                      />
                      Protect from automatic retention cleanup
                    </label>
                    <div className="flex items-center gap-2">
                      <VscButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        onClick={() => setShowCreateForm(false)}
                      >
                        Cancel
                      </VscButton>
                      <VscButton
                        variant="primary"
                        size="sm"
                        type="submit"
                        disabled={isCreating}
                        data-testid="btn-submit-create-checkpoint"
                      >
                        {isCreating ? 'Saving...' : 'Save Checkpoint'}
                      </VscButton>
                    </div>
                  </div>
                </form>
              )}

              {/* Storage & Retention Summary Bar */}
              {storageStats && (
                <div className="px-3 sm:px-4 py-2 border-b border-stroke-subtle bg-surface-canvas flex flex-wrap items-center justify-between gap-2 text-[11px] text-content-muted">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      Retention: {storageStats.checkpointCount} / {cpSettings.maxCheckpointsPerProject} max
                    </span>
                    <span>
                      Storage: {formatBytes(storageStats.uniqueBlobBytes)} / {formatBytes(cpSettings.maxStorageBytes)}
                    </span>
                    <span>
                      Protected: {checkpoints.filter((c) => c.protected).length}
                    </span>
                  </div>
                  {pruneCandidateCount > 0 && (
                    <VscButton
                      variant="secondary"
                      size="sm"
                      disabled={isPruning}
                      onClick={() => void handleRunRetentionCleanup()}
                      data-testid="btn-prune-checkpoints"
                    >
                      {isPruning ? 'Cleaning...' : `Clean up ${pruneCandidateCount} old`}
                    </VscButton>
                  )}
                </div>
              )}

              {/* Search & Filter Toolbar */}
              <div className="p-3 sm:p-4 flex flex-wrap items-center gap-2.5 border-b border-stroke-subtle">
                <div className="flex-1 min-w-[180px] flex items-center gap-2 px-3 py-1.5 rounded-[2px] border bg-[var(--vscode-input-background)] border-stroke-subtle">
                  <Search className="w-4 h-4 text-content-muted shrink-0" aria-hidden />
                  <input
                    type="text"
                    placeholder="Search checkpoints..."
                    value={cpSearch}
                    onChange={(e) => setCpSearch(e.target.value)}
                    data-testid="input-search-checkpoints"
                    className="flex-1 bg-transparent border-none outline-none text-xs text-content-primary placeholder:text-content-muted"
                  />
                </div>
                <div className="w-36">
                  <VscSelect
                    value={cpTriggerFilter}
                    onChange={(val) => setCpTriggerFilter(val as typeof cpTriggerFilter)}
                    ariaLabel="Filter checkpoints"
                    testId="checkpoint-filter-select"
                    options={[
                      { value: 'all', label: 'All Triggers' },
                      { value: 'manual', label: 'Manual' },
                      { value: 'auto', label: 'Automatic' },
                      { value: 'protected', label: 'Protected' },
                    ]}
                  />
                </div>
                <div className="w-36">
                  <VscSelect
                    value={cpSort}
                    onChange={(val) => setCpSort(val as typeof cpSort)}
                    ariaLabel="Sort checkpoints"
                    testId="checkpoint-sort-select"
                    options={[
                      { value: 'newest', label: 'Newest First' },
                      { value: 'oldest', label: 'Oldest First' },
                      { value: 'name', label: 'Name A-Z' },
                    ]}
                  />
                </div>
              </div>

              {/* List */}
              <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5" data-testid="checkpoints-list">
                {isLoading ? (
                  <div className="py-12 flex items-center justify-center gap-2 text-xs text-content-muted">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                    Loading checkpoints...
                  </div>
                ) : filteredCheckpoints.length === 0 ? (
                  <div className="text-center py-12 text-content-muted space-y-2">
                    <Database className="w-10 h-10 mx-auto opacity-20" aria-hidden />
                    <p className="text-sm font-medium text-content-secondary">No checkpoints yet</p>
                    <p className="text-xs">
                      Create a named checkpoint to save a recoverable snapshot of this project.
                    </p>
                  </div>
                ) : (
                  filteredCheckpoints.map((cp) => (
                    <div
                      key={cp.id}
                      data-testid="checkpoint-row"
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-[4px] border border-stroke-subtle hover:border-stroke-strong bg-surface-base transition-colors"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className={`p-2 rounded-[4px] shrink-0 ${
                          cp.trigger.startsWith('auto:')
                            ? 'bg-warning/15 text-warning'
                            : 'bg-accent-subtle text-accent'
                        }`}>
                          {cp.trigger.startsWith('auto:') ? (
                            <Clock className="w-4 h-4" aria-hidden />
                          ) : (
                            <Save className="w-4 h-4" aria-hidden />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          {editingCpId === cp.id ? (
                            <div className="flex flex-col gap-1.5">
                              <input
                                autoFocus
                                value={editCpName}
                                onChange={(e) => setEditCpName(e.target.value)}
                                className="text-xs font-semibold px-2 py-1 rounded-[2px] border border-accent bg-[var(--vscode-input-background)] text-content-primary outline-none"
                              />
                              <input
                                value={editCpDesc}
                                onChange={(e) => setEditCpDesc(e.target.value)}
                                placeholder="Description (optional)"
                                className="text-xs px-2 py-1 rounded-[2px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-content-primary outline-none"
                              />
                              <div className="flex gap-2">
                                <VscButton variant="primary" size="sm" onClick={() => void handleSaveCpMeta(cp.id)}>
                                  Save
                                </VscButton>
                                <VscButton variant="ghost" size="sm" onClick={() => setEditingCpId(null)}>
                                  Cancel
                                </VscButton>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-semibold text-content-primary truncate">
                                  {cp.name}
                                </h3>
                                <VscBadge tone={cp.trigger === 'manual' ? 'neutral' : 'warning'}>
                                  {TRIGGER_LABELS[cp.trigger] ?? cp.trigger}
                                </VscBadge>
                                {cp.protected && (
                                  <VscBadge tone="success">Protected</VscBadge>
                                )}
                              </div>
                              {cp.description && (
                                <p className="text-xs text-content-secondary mt-0.5 line-clamp-2">
                                  {cp.description}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-[11px] text-content-muted">
                                <span>{new Date(cp.createdAt).toLocaleString()}</span>
                                <span>{cp.files.length} file(s)</span>
                                <span>{formatBytes(cp.totalLogicalBytes)}</span>
                                {cp.excludedPaths.length > 0 && (
                                  <span>{cp.excludedPaths.length} excluded</span>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <VscButton
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleOpenDiffPreview(cp, false)}
                          data-testid="btn-checkpoint-diff"
                          icon={<Eye className="w-3.5 h-3.5" aria-hidden />}
                        >
                          Diff
                        </VscButton>
                        <VscButton
                          variant="primary"
                          size="sm"
                          onClick={() => void handleOpenDiffPreview(cp, true)}
                          data-testid="btn-checkpoint-restore"
                          icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden />}
                        >
                          Restore
                        </VscButton>
                        <button
                          type="button"
                          onClick={() => void handleToggleProtect(cp)}
                          title={cp.protected ? 'Unprotect checkpoint' : 'Protect checkpoint'}
                          aria-label={cp.protected ? 'Unprotect checkpoint' : 'Protect checkpoint'}
                          className="p-1.5 rounded-[4px] hover:bg-surface-hover text-content-muted hover:text-content-primary"
                        >
                          {cp.protected ? <Lock className="w-3.5 h-3.5 text-accent" /> : <Unlock className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCpId(cp.id);
                            setEditCpName(cp.name);
                            setEditCpDesc(cp.description ?? '');
                          }}
                          title="Edit checkpoint metadata"
                          aria-label="Edit checkpoint metadata"
                          className="p-1.5 rounded-[4px] hover:bg-surface-hover text-content-muted hover:text-content-primary"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeleteId === cp.id ? (
                          <div className="flex items-center gap-1">
                            <VscButton
                              variant="danger"
                              size="sm"
                              onClick={() => void handleDeleteCp(cp.id)}
                            >
                              Delete
                            </VscButton>
                            <VscButton
                              variant="ghost"
                              size="sm"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </VscButton>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={cp.protected}
                            onClick={() => setConfirmDeleteId(cp.id)}
                            title={cp.protected ? 'Unprotect before deleting' : 'Delete checkpoint'}
                            aria-label="Delete checkpoint"
                            className="p-1.5 rounded-[4px] hover:bg-danger/15 text-content-muted hover:text-danger disabled:opacity-35 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )
        )}

        {/* Legacy Snapshots Tab */}
        {(activeTab === 'legacy' || !hasProjectMode) && (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="p-4 flex flex-wrap items-center gap-3 border-b border-stroke-subtle">
              <div className="flex-1 min-w-[200px] flex items-center gap-2 px-3 py-1.5 rounded-[2px] border bg-[var(--vscode-input-background)] border-stroke-subtle">
                <Search className="w-4 h-4 text-content-muted" aria-hidden />
                <input
                  type="text"
                  placeholder="Search legacy snapshots..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="flex-1 bg-transparent border-none outline-none text-sm text-content-primary placeholder:text-content-muted"
                />
              </div>
              <div className="w-44">
                <VscSelect
                  value={sortBy}
                  onChange={(val) => setSortBy(val as typeof sortBy)}
                  ariaLabel="Sort legacy snapshots"
                  testId="snapshot-sort-select"
                  options={[
                    { value: 'newest', label: 'Newest First' },
                    { value: 'oldest', label: 'Oldest First' },
                    { value: 'name', label: 'Name A-Z' },
                  ]}
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {filteredLegacySnapshots.length === 0 ? (
                <div className="text-center py-12 text-content-muted">
                  <Database className="w-12 h-12 mx-auto mb-3 opacity-20" aria-hidden />
                  <p>No legacy snapshots found</p>
                </div>
              ) : (
                filteredLegacySnapshots.map((snapshot) => (
                  <div
                    key={snapshot.id}
                    className="group flex flex-wrap items-center justify-between gap-3 p-4 rounded-[4px] border border-stroke-subtle hover:border-stroke-strong bg-surface-base transition-colors"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className={`p-2 rounded-[4px] shrink-0 ${
                        snapshot.isAuto
                          ? 'bg-warning/15 text-warning'
                          : 'bg-accent-subtle text-accent'
                      }`}>
                        {snapshot.isAuto ? <Clock className="w-5 h-5" /> : <Save className="w-5 h-5" />}
                      </div>
                      <div className="min-w-0">
                        {editingId === snapshot.id ? (
                          <input
                            autoFocus
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onBlur={() => saveLegacyRename(snapshot.id)}
                            onKeyDown={(e) => e.key === 'Enter' && saveLegacyRename(snapshot.id)}
                            className="text-base font-semibold px-2 py-0.5 rounded-[2px] border border-accent bg-[var(--vscode-input-background)] text-content-primary outline-none"
                          />
                        ) : (
                          <h3 className="text-base font-semibold flex items-center gap-2 text-content-primary truncate">
                            <span className="truncate">{snapshot.name}</span>
                            <button
                              type="button"
                              onClick={() => handleLegacyRename(snapshot.id, snapshot.name)}
                              aria-label="Rename snapshot"
                              className="p-1 rounded-[2px] hover:bg-surface-hover text-content-muted transition-all"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          </h3>
                        )}
                        <div className="flex items-center gap-3 mt-1 text-xs text-content-muted">
                          <span>{new Date(snapshot.timestamp).toLocaleString()}</span>
                          <span>{snapshot.projectState.project.projectType}</span>
                          <span>{snapshot.projectState.project.files.length} files</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onPreview(snapshot)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] border border-stroke-subtle text-xs font-medium bg-surface-raised hover:bg-surface-hover text-content-primary transition-colors"
                      >
                        <Eye className="w-4 h-4" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => onRestore(snapshot)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] text-xs font-medium bg-accent-subtle hover:bg-accent hover:text-accent-fg text-accent transition-colors"
                      >
                        <RotateCcw className="w-4 h-4" />
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => handleLegacyExport(snapshot)}
                        className="p-1.5 rounded-[4px] transition-colors hover:bg-surface-hover text-content-muted hover:text-content-primary"
                        title="Export"
                        aria-label="Export snapshot"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSnapshot(snapshot.id)}
                        className="p-1.5 rounded-[4px] transition-colors hover:bg-danger/15 text-content-muted hover:text-danger"
                        title="Delete"
                        aria-label="Delete snapshot"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default SnapshotManagerModal;

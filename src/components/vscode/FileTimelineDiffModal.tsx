import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  History,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  checkpointStore,
  loadTimelineSettings,
  saveTimelineSettings,
} from '../../services/checkpoints/checkpointStore';
import {
  MAX_DIFF_TEXT_BYTES,
  type FileRevisionContent,
  type FileRevisionSummary,
} from '../../services/checkpoints/checkpointTypes';
import type { ProjectFile } from '../../types/files';
import { editorConflictService } from '../../services/editor/editorConflictService';
import { readProjectFiles } from '../../services/projects/projectDatabase';
import { formatBytes } from '../../services/projectArchiveService';
import { downloadSingleFile } from '../../utils/downloadUtils';
import { useTheme } from '../../hooks/useTheme';
import { LocalDiffEditor } from '../LocalMonacoEditor';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';

export interface FileTimelineDiffModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  filePath: string;
  selectedRevision: FileRevisionSummary;
  allRevisions: FileRevisionSummary[];
  currentFiles: ProjectFile[];
  isDirty?: boolean;
  onApplySingleFile: (
    restoredFile: ProjectFile,
    meta: {
      projectId: string;
      path: string;
      recreated: boolean;
      preRestoreCheckpointId?: string;
      expectedExisted?: boolean;
      expectedCurrentContent?: string;
    },
  ) => Promise<void>;
}

const CURRENT_SENTINEL = '__current__';

const FileTimelineDiffModal: React.FC<FileTimelineDiffModalProps> = ({
  isOpen,
  onClose,
  projectId,
  filePath,
  selectedRevision,
  allRevisions,
  currentFiles,
  isDirty = false,
  onApplySingleFile,
}) => {
  const { isDark } = useTheme();
  const [compareMode, setCompareMode] = useState<'side-by-side' | 'inline'>(
    () => loadTimelineSettings().compareMode,
  );
  const [compareTargetId, setCompareTargetId] = useState<string>(CURRENT_SENTINEL);
  const [revisionContent, setRevisionContent] = useState<FileRevisionContent | null>(null);
  const [compareContent, setCompareContent] = useState<FileRevisionContent | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reloadedDbFiles, setReloadedDbFiles] = useState<ProjectFile[] | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Snapshot the target file buffer state for diff UI, and the true IndexedDB
  // baseline at diff-load time for cross-tab conflict detection.
  const previewSnapshotRef = useRef<{ existed: boolean; content?: string }>({
    existed: false,
    content: undefined,
  });
  const previewDbBaselineRef = useRef<{ existed: boolean; content?: string }>({
    existed: false,
    content: undefined,
  });
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const diffEditorRef = useRef<{
    setModel: (m: null) => void;
    getModel: () => { original?: { dispose: () => void }; modified?: { dispose: () => void } } | null;
  } | null>(null);

  const disposeDiffModels = useCallback(() => {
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
  }, []);

  useEffect(() => {
    return () => disposeDiffModels();
  }, [disposeDiffModels]);

  const currentFile = currentFiles.find((f) => f.path === filePath) ?? null;
  const activeEditorConflict = editorConflictService.hasConflict(projectId, filePath);

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      disposeDiffModels();
      if (previousFocusRef.current) {
        previousFocusRef.current.focus();
        previousFocusRef.current = null;
      }
      return;
    }
    if (!previousFocusRef.current && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    setError(null);
    setConflictMsg(null);
    setIsConfirming(false);

    const load = async () => {
      try {
        let baselineFile = currentFile;
        let dbFile: ProjectFile | null = currentFile;
        if (projectId) {
          const latestDbFiles = await readProjectFiles(projectId);
          if (requestIdRef.current !== reqId) return;
          dbFile = latestDbFiles.find((f) => f.path === filePath) ?? null;
          if (reloadNonce > 0) {
            setReloadedDbFiles(latestDbFiles);
            baselineFile = dbFile;
          } else {
            setReloadedDbFiles(null);
          }
        }
        // Capture buffer state for diff UI and true DB state for conflict detection.
        previewSnapshotRef.current = {
          existed: Boolean(baselineFile),
          content: baselineFile?.content,
        };
        previewDbBaselineRef.current = {
          existed: Boolean(dbFile),
          content: dbFile?.content,
        };

        const rev = await checkpointStore.readFileAtCheckpoint(
          projectId,
          selectedRevision.checkpointId,
          filePath,
        );
        if (requestIdRef.current !== reqId) return;
        if (!rev) {
          throw new Error(`Revision for "${filePath}" could not be found in checkpoint "${selectedRevision.checkpointName}".`);
        }
        setRevisionContent(rev);

        if (compareTargetId !== CURRENT_SENTINEL) {
          const other = await checkpointStore.readFileAtCheckpoint(
            projectId,
            compareTargetId,
            filePath,
          );
          if (requestIdRef.current !== reqId) return;
          setCompareContent(other);
        } else {
          setCompareContent(null);
        }
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : 'Failed to load revision content.');
        setRevisionContent(null);
      } finally {
        if (requestIdRef.current === reqId) setIsLoading(false);
      }
    };

    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, projectId, filePath, selectedRevision.checkpointId, compareTargetId, reloadNonce]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRestoring) {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isRestoring, onClose]);

  if (!isOpen) return null;

  const leftContent =
    compareTargetId === CURRENT_SENTINEL
      ? (previewSnapshotRef.current.content ?? '')
      : (compareContent?.content ?? '');
  const rightContent = revisionContent?.content ?? '';
  const leftLabel =
    compareTargetId === CURRENT_SENTINEL
      ? previewSnapshotRef.current.existed
        ? `Current buffer${isDirty ? ' (unsaved)' : ''}`
        : 'Current workspace (file deleted)'
      : `Historical: ${compareContent?.checkpointName ?? 'Unknown'}`;
  const rightLabel = `Revision: ${selectedRevision.checkpointName} (${new Date(
    selectedRevision.createdAt,
  ).toLocaleString()})`;

  const isBinary = Boolean(
    revisionContent?.isBinary ||
      compareContent?.isBinary ||
      currentFile?.encoding === 'base64',
  );
  const tooLarge =
    !isBinary &&
    (new TextEncoder().encode(leftContent).byteLength > MAX_DIFF_TEXT_BYTES ||
      new TextEncoder().encode(rightContent).byteLength > MAX_DIFF_TEXT_BYTES);
  const isIdentical = Boolean(revisionContent && leftContent === rightContent && !isBinary);
  const isDeletedNow = !currentFile;

  const handleToggleMode = () => {
    const next = compareMode === 'side-by-side' ? 'inline' : 'side-by-side';
    setCompareMode(next);
    saveTimelineSettings({ compareMode: next });
  };

  const handleCopyHistorical = async () => {
    if (!revisionContent) return;
    try {
      await navigator.clipboard.writeText(revisionContent.content);
      setCopied(true);
      toast.success('Historical file content copied to clipboard.');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Clipboard access unavailable in this browser context.');
    }
  };

  const handleDownloadRevision = () => {
    if (!revisionContent) return;
    const baseName = filePath.split('/').pop() || 'revision.txt';
    const stamp = new Date(selectedRevision.createdAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const downloadName = `${stamp}-${baseName}`;
    if (revisionContent.encoding === 'base64') {
      try {
        const binary = atob(revisionContent.content);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = downloadName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch {
        toast.error('Could not decode binary revision for download.');
      }
      return;
    }
    downloadSingleFile(revisionContent.content, downloadName, 'text/plain;charset=utf-8');
  };

  const handleRestoreVersion = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const effectiveCurrentFiles = reloadedDbFiles ?? currentFiles;
    const effectiveIsDeletedNow = !effectiveCurrentFiles.some((f) => f.path === filePath);

    setIsRestoring(true);
    setError(null);
    setConflictMsg(null);
    try {
      const result = await checkpointStore.executeSingleFileRestore({
        projectId,
        checkpointId: selectedRevision.checkpointId,
        filePath,
        currentFiles: effectiveCurrentFiles,
        expectedExisted: previewSnapshotRef.current.existed,
        expectedCurrentContent: previewSnapshotRef.current.content,
        recreateIfMissing: effectiveIsDeletedNow,
        createPreRestoreCheckpoint: true,
        signal: controller.signal,
        applySingleFile: (restoredFile, meta) =>
          onApplySingleFile(restoredFile, {
            ...meta,
            expectedExisted: previewDbBaselineRef.current.existed,
            expectedCurrentContent: previewDbBaselineRef.current.content,
          }),
      });

      if (!result.ok) {
        setConflictMsg(result.reason);
        setIsConfirming(false);
        return;
      }

      toast.success(
        result.recreated
          ? `Recreated "${filePath}" from "${selectedRevision.checkpointName}".`
          : `Restored "${filePath}" from "${selectedRevision.checkpointName}". Pre-restore checkpoint saved.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Single-file restore failed.');
    } finally {
      setIsRestoring(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const compareOptions = [
    { value: CURRENT_SENTINEL, label: 'Current Working Buffer' },
    ...allRevisions
      .filter((r) => r.checkpointId !== selectedRevision.checkpointId)
      .map((r) => ({
        value: r.checkpointId,
        label: `${r.checkpointName} (${new Date(r.createdAt).toLocaleDateString()})`,
      })),
  ];

  const modal = (
    <div
      className="fixed inset-0 z-[99999] flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs select-none"
      role="dialog"
      aria-modal="true"
      aria-label={`File Timeline diff for ${filePath}`}
      data-testid="file-timeline-diff-modal"
    >
      <div className="w-full max-w-5xl h-[84vh] flex flex-col rounded-[6px] shadow-[var(--vscode-shadow-dialog)] border border-stroke-subtle bg-surface-raised overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-stroke-subtle bg-surface-base">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-[4px] bg-accent-subtle shrink-0">
              <History className="w-4 h-4 text-accent" aria-hidden />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-content-primary truncate">
                {filePath}
              </h2>
              <p className="text-[11px] text-content-muted truncate">
                {rightLabel} | {formatBytes(selectedRevision.sizeBytes)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <VscSelect
                value={compareTargetId}
                onChange={(val) => setCompareTargetId(val)}
                ariaLabel="Compare against"
                testId="timeline-compare-select"
                options={compareOptions}
              />
            </div>
            <VscButton
              variant="secondary"
              size="sm"
              onClick={handleToggleMode}
              data-testid="timeline-mode-toggle"
            >
              {compareMode === 'side-by-side' ? 'Inline' : 'Side-by-side'}
            </VscButton>
            {revisionContent && !isBinary && (
              <VscButton
                variant="ghost"
                size="sm"
                onClick={() => void handleCopyHistorical()}
                icon={copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              >
                {copied ? 'Copied' : 'Copy'}
              </VscButton>
            )}
            {revisionContent && (
              <VscButton
                variant="ghost"
                size="sm"
                onClick={handleDownloadRevision}
                data-testid="btn-download-file-revision"
                icon={<Download className="w-3.5 h-3.5" />}
              >
                Download
              </VscButton>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={isRestoring}
              aria-label="Close File Timeline diff"
              className="p-1.5 rounded-[4px] hover:bg-surface-hover text-content-muted hover:text-content-primary disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Notices */}
        {(error || conflictMsg || isDeletedNow || activeEditorConflict) && (
          <div className="px-4 py-2 space-y-1.5 border-b border-stroke-subtle bg-surface-canvas text-xs">
            {error && (
              <div className="flex items-center gap-2 text-danger" role="alert">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            {conflictMsg && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 text-warning"
                role="alert"
                data-testid="timeline-conflict-banner"
              >
                <span className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{conflictMsg}</span>
                </span>
                <VscButton
                  variant="secondary"
                  size="sm"
                  data-testid="btn-reload-timeline-diff"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  Reload Diff
                </VscButton>
              </div>
            )}
            {isDeletedNow && !conflictMsg && (
              <p className="text-warning flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  This file is currently deleted from the workspace. Restoring will recreate it at &quot;{filePath}&quot;.
                </span>
              </p>
            )}
            {activeEditorConflict && (
              <p className="text-warning flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  This file has an active external conflict. Confirm carefully before overwriting.
                </span>
              </p>
            )}
          </div>
        )}

        {/* Diff Body */}
        <div className="flex-1 min-h-0 flex flex-col bg-surface-canvas">
          <div className="px-4 py-1.5 border-b border-stroke-subtle flex items-center justify-between text-[11px] text-content-muted">
            <span>Left: {leftLabel}</span>
            <span>Right: {selectedRevision.checkpointName}</span>
          </div>

          {isLoading ? (
            <div className="flex-1 flex items-center justify-center gap-2 text-xs text-content-muted">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading verified revision content...
            </div>
          ) : !revisionContent ? (
            <div className="flex-1 flex items-center justify-center text-xs text-content-muted">
              Revision content unavailable.
            </div>
          ) : isBinary ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-content-secondary space-y-2">
              <VscBadge tone="neutral">Binary File</VscBadge>
              <p className="font-medium text-content-primary">{filePath}</p>
              <p>
                Historical size: {formatBytes(revisionContent.sizeBytes)} | Current size:{' '}
                {currentFile ? formatBytes(currentFile.content.length) : 'Deleted'}
              </p>
              <p className="text-content-muted">
                Binary content is stored via base64 and verified with SHA-256. You can still restore this exact binary version.
              </p>
            </div>
          ) : tooLarge ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-content-secondary space-y-2">
              <VscBadge tone="warning">Exceeds 1 MB diff limit</VscBadge>
              <p>Inline diff skipped for responsiveness. Full verified content remains restorable.</p>
            </div>
          ) : isIdentical ? (
            <div
              className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-content-secondary space-y-1.5"
              data-testid="timeline-identical-state"
            >
              <Check className="w-6 h-6 text-accent" />
              <p className="font-semibold text-content-primary">No differences</p>
              <p className="text-content-muted">
                Both compared versions contain identical content.
              </p>
            </div>
          ) : (
            <div className="flex-1 min-h-[200px]">
              <LocalDiffEditor
                height="100%"
                width="100%"
                keepCurrentOriginalModel
                keepCurrentModifiedModel
                original={leftContent}
                modified={rightContent}
                language={currentFile?.language || 'plaintext'}
                theme={isDark ? 'vs-dark' : 'light'}
                onMount={(editor) => {
                  diffEditorRef.current = editor as unknown as typeof diffEditorRef.current;
                }}
                options={{
                  readOnly: true,
                  renderSideBySide: compareMode === 'side-by-side',
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-stroke-subtle bg-surface-base flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="text-content-secondary">
            {isDirty ? (
              <span className="text-warning flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                This file has unsaved changes. A pre-restore checkpoint preserves your current work.
              </span>
            ) : (
              <span>
                Only <code className="text-accent">{filePath}</code> will be updated. All other project files stay untouched.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <VscButton
              variant="secondary"
              size="sm"
              disabled={isRestoring}
              onClick={() => {
                abortRef.current?.abort();
                onClose();
              }}
              data-testid="btn-cancel-file-restore"
            >
              Cancel
            </VscButton>
            {!isConfirming ? (
              <VscButton
                variant="primary"
                size="sm"
                disabled={isLoading || !revisionContent || isRestoring}
                onClick={() => setIsConfirming(true)}
                data-testid="btn-review-file-restore"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
              >
                {isDeletedNow ? 'Recreate This Version' : 'Restore This Version'}
              </VscButton>
            ) : (
              <VscButton
                variant="primary"
                size="sm"
                disabled={isRestoring}
                onClick={() => void handleRestoreVersion()}
                data-testid="btn-confirm-file-restore"
                icon={
                  isRestoring ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )
                }
              >
                {isRestoring ? 'Restoring...' : 'Confirm File Restore'}
              </VscButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
};

export default FileTimelineDiffModal;

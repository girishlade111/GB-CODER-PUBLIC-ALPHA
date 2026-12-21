import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  VscBadge,
  VscButton,
  VscCard,
  VscInput,
  VscSelect,
} from '../ui/vscPrimitives';
import {
  createProject,
  validateProjectName,
  type EditorStyle,
  type ProjectRecord,
} from '../../services/projects/projectDatabase';
import {
  FRAMEWORK_LABELS,
  type FrameworkRuntimeSupport,
} from '../../services/import/projectDetection';
import type {
  ImportProgressEvent,
  PublicGitHubImportResult,
  PublicGitHubRepoInfo,
} from '../../services/import/publicGitHubImport';
import { runtimeTrustRegistry } from '../../services/webcontainer/runtimeTrust';
import {
  consumeRecoverySnapshot,
  isChunkLoadError,
  loadChunk,
  saveRecoverySnapshot,
} from '../../utils/loadChunk';
import RepositoryTrustDialog from './RepositoryTrustDialog';

/**
 * UI state kept across a stale-chunk recovery reload.
 *
 * When a tab is on an old deployment and a lazily-loaded chunk 404s, the only
 * cure is a reload onto fresh HTML. That reload would otherwise wipe the URL the
 * user pasted and the ref they picked, so the form state is snapshotted to
 * sessionStorage first and restored on mount.
 */
const IMPORT_RECOVERY_SNAPSHOT_KEY = 'public-github-import';

interface ImportFormSnapshot {
  repoUrl: string;
  selectedRef: string;
  useCustomRef: boolean;
  customRefValue: string;
  projectName: string;
  projectNameTouched: boolean;
}

/** Maps a chunk-load failure onto the import error surface's code vocabulary. */
const normalizeImportError = (
  err: unknown,
  fallbackMessage: string,
): { message: string; code?: string; retryable: boolean } => {
  const rawCode = (err as { code?: string })?.code;
  if (isChunkLoadError(err) || rawCode === 'CHUNK_LOAD_FAILED' || rawCode === 'CHUNK_LOAD_RECOVERING') {
    return {
      message:
        err instanceof Error
          ? err.message
          : 'A part of the app could not be loaded. A new version was deployed while this tab was open.',
      code: 'MODULE_LOAD',
      retryable: true,
    };
  }
  return {
    message: err instanceof Error ? err.message : fallbackMessage,
    code: rawCode,
    retryable: (err as { retryable?: boolean })?.retryable ?? true,
  };
};

export interface PublicGitHubImportSectionProps {
  existingProjects?: ProjectRecord[];
  onImportSuccess?: (projectId: string, editorStyle: EditorStyle) => void;
  onOpenAuthenticatedBrowser?: () => void;
  onBusyChange?: (busy: boolean) => void;
}

const CUSTOM_REF_SENTINEL = '__custom_ref__';

const SUPPORT_BADGE_META: Record<
  FrameworkRuntimeSupport,
  { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  verified: { label: 'Compatible', tone: 'success' },
  experimental: { label: 'Experimental', tone: 'warning' },
  not_implemented: { label: 'Limited Runtime', tone: 'warning' },
  unsupported: { label: 'Edit Only', tone: 'danger' },
  unverified: { label: 'Static / Generic', tone: 'neutral' },
};

function formatRepoSizeKB(kb: number): string {
  if (!Number.isFinite(kb) || kb <= 0) return '< 1 KB';
  if (kb < 1024) return `${kb} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export const PublicGitHubImportSection: React.FC<PublicGitHubImportSectionProps> = ({
  existingProjects = [],
  onImportSuccess,
  onOpenAuthenticatedBrowser,
  onBusyChange,
}) => {
  const [repoUrl, setRepoUrl] = useState('');
  const [projectName, setProjectName] = useState('');
  const [projectNameTouched, setProjectNameTouched] = useState(false);

  const [isInspecting, setIsInspecting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isSavingProject, setIsSavingProject] = useState(false);

  const [repoInfo, setRepoInfo] = useState<PublicGitHubRepoInfo | null>(null);
  const [inspectedUrl, setInspectedUrl] = useState('');
  const [selectedRef, setSelectedRef] = useState('');
  const [useCustomRef, setUseCustomRef] = useState(false);
  const [customRefValue, setCustomRefValue] = useState('');

  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [errorInfo, setErrorInfo] = useState<{
    message: string;
    code?: string;
    retryable?: boolean;
  } | null>(null);

  const [importResult, setImportResult] = useState<PublicGitHubImportResult | null>(null);
  const [showTrustDialog, setShowTrustDialog] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);

  const isBusy = isInspecting || isImporting || isSavingProject;

  useEffect(() => {
    onBusyChange?.(isBusy);
  }, [isBusy, onBusyChange]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  /*
   * Restore the form after a stale-chunk recovery reload. Only the URL and ref
   * selection are restored: the imported project itself lives in IndexedDB and
   * is untouched by recovery, so there is nothing else to carry across.
   */
  useEffect(() => {
    const snapshot = consumeRecoverySnapshot<ImportFormSnapshot>(IMPORT_RECOVERY_SNAPSHOT_KEY);
    if (!snapshot) return;
    if (snapshot.repoUrl) setRepoUrl(snapshot.repoUrl);
    if (snapshot.projectName) setProjectName(snapshot.projectName);
    if (snapshot.projectNameTouched) setProjectNameTouched(true);
    if (snapshot.selectedRef) setSelectedRef(snapshot.selectedRef);
    if (snapshot.useCustomRef) setUseCustomRef(true);
    if (snapshot.customRefValue) setCustomRefValue(snapshot.customRefValue);
  }, []);

  /** Persists the form before a chunk load that may trigger a recovery reload. */
  const persistFormSnapshot = () => {
    saveRecoverySnapshot(IMPORT_RECOVERY_SNAPSHOT_KEY, {
      repoUrl,
      selectedRef,
      useCustomRef,
      customRefValue,
      projectName,
      projectNameTouched,
    } satisfies ImportFormSnapshot);
  };

  const effectiveRef = useCustomRef ? customRefValue.trim() : selectedRef;

  const effectiveProjectName = useMemo(() => {
    if (projectName.trim()) return projectName;
    if (repoInfo) {
      return repoInfo.subdirectory
        ? `${repoInfo.repo}-${repoInfo.subdirectory.split('/').pop() || 'subdir'}`
        : repoInfo.repo;
    }
    return '';
  }, [projectName, repoInfo]);

  const nameValidation = useMemo(() => {
    if (!effectiveProjectName.trim()) {
      return { valid: true };
    }
    return validateProjectName(effectiveProjectName, existingProjects);
  }, [effectiveProjectName, existingProjects]);

  const refOptions = useMemo(() => {
    const list = repoInfo?.branches ?? [];
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string }> = [];
    if (repoInfo?.selectedRef && !list.includes(repoInfo.selectedRef)) {
      seen.add(repoInfo.selectedRef);
      opts.push({ value: repoInfo.selectedRef, label: repoInfo.selectedRef });
    }
    for (const b of list) {
      if (seen.has(b)) continue;
      seen.add(b);
      opts.push({
        value: b,
        label: b === repoInfo?.defaultBranch ? `${b} (default)` : b,
      });
    }
    opts.push({ value: CUSTOM_REF_SENTINEL, label: 'Enter tag, branch, or commit SHA...' });
    return opts;
  }, [repoInfo]);

  const handleCancelOperation = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsInspecting(false);
    setIsImporting(false);
    setProgress(null);
  };

  const handleInspect = async (): Promise<PublicGitHubRepoInfo | null> => {
    const trimmedUrl = repoUrl.trim();
    if (!trimmedUrl) {
      setErrorInfo({ message: 'Enter a public GitHub repository URL or owner/repo.' });
      return null;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsInspecting(true);
    setErrorInfo(null);
    setImportResult(null);
    persistFormSnapshot();

    try {
      const mod = await loadChunk(
        () => import('../../services/import/publicGitHubImport'),
        'Public GitHub import engine',
      );
      const info = await mod.inspectPublicGitHubRepo(trimmedUrl, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;

      setRepoInfo(info);
      setInspectedUrl(trimmedUrl);
      setSelectedRef(info.selectedRef);
      setUseCustomRef(false);
      setCustomRefValue('');

      if (!projectNameTouched) {
        const defaultName = info.subdirectory
          ? `${info.repo}-${info.subdirectory.split('/').pop() || 'subdir'}`
          : info.repo;
        setProjectName(defaultName);
      }
      return info;
    } catch (err) {
      if (controller.signal.aborted) return null;
      const code = (err as { code?: string })?.code;
      if (code === 'CANCELLED') return null;
      setErrorInfo(normalizeImportError(err, 'Failed to inspect GitHub repository.'));
      return null;
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsInspecting(false);
    }
  };

  const handleFetchAndReview = async () => {
    const trimmedUrl = repoUrl.trim();
    if (!trimmedUrl) {
      setErrorInfo({ message: 'Enter a public GitHub repository URL or owner/repo.' });
      return;
    }

    if (effectiveProjectName.trim() && !nameValidation.valid) {
      setErrorInfo({ message: nameValidation.error || 'Invalid project name.' });
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsImporting(true);
    setErrorInfo(null);
    persistFormSnapshot();
    setProgress({
      stage: 'resolving',
      message: 'Resolving public repository metadata...',
      percent: 10,
    });

    try {
      const mod = await loadChunk(
        () => import('../../services/import/publicGitHubImport'),
        'Public GitHub import engine',
      );

      let targetInfo = repoInfo && inspectedUrl === trimmedUrl ? repoInfo : null;

      if (!targetInfo || (effectiveRef && effectiveRef !== targetInfo.selectedRef)) {
        targetInfo = await mod.inspectPublicGitHubRepo(trimmedUrl, {
          refOverride:
            targetInfo && effectiveRef && effectiveRef !== targetInfo.selectedRef
              ? effectiveRef
              : undefined,
          subdirectoryOverride: targetInfo?.subdirectory || undefined,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setRepoInfo(targetInfo);
        setInspectedUrl(trimmedUrl);
        setSelectedRef(targetInfo.selectedRef);
        if (!projectNameTouched) {
          const defaultName = targetInfo.subdirectory
            ? `${targetInfo.repo}-${targetInfo.subdirectory.split('/').pop() || 'subdir'}`
            : targetInfo.repo;
          setProjectName(defaultName);
        }
      }

      const result = await mod.importPublicGitHubRepository(targetInfo, {
        projectNameOverride: effectiveProjectName.trim() || undefined,
        signal: controller.signal,
        onProgress: (ev) => {
          if (!controller.signal.aborted) {
            setProgress(ev);
          }
        },
      });

      if (controller.signal.aborted) return;
      setImportResult(result);
      setShowTrustDialog(true);
    } catch (err) {
      if (controller.signal.aborted) return;
      const code = (err as { code?: string })?.code;
      if (code === 'CANCELLED') return;
      setErrorInfo(normalizeImportError(err, 'Public repository import failed.'));
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsImporting(false);
    }
  };

  const finalizeProjectCreation = async (trustChoice: 'import_only' | 'trust_and_run') => {
    if (!importResult || isSavingProject) return;
    setIsSavingProject(true);
    setErrorInfo(null);

    try {
      const finalName =
        effectiveProjectName.trim() || importResult.projectName || importResult.repoInfo.repo;

      const created = await createProject({
        name: finalName,
        editorStyle: 'vscode',
        projectType: importResult.projectType,
        entry: importResult.entry,
        files: importResult.files,
        trustLevel: 'untrusted',
        importSource: {
          provider: 'github-public',
          importKind: 'public-snapshot',
          repoUrl: importResult.repoInfo.canonicalRepoUrl,
          repoFullName: importResult.repoInfo.fullName,
          ref: importResult.repoInfo.selectedRef,
          commitSha: importResult.repoInfo.commitSha,
          subdirectory: importResult.repoInfo.subdirectory || undefined,
          importedAt: Date.now(),
        },
      });

      if (!created) {
        const storageError = new Error(
          'Could not save imported project to local IndexedDB storage. No partial project was created.',
        );
        (storageError as { code?: string }).code = 'STORAGE_ERROR';
        throw storageError;
      }

      runtimeTrustRegistry.setTrust(created.id, 'untrusted', {
        source: importResult.repoInfo.fullName,
        sourceRevision: importResult.repoInfo.commitSha,
        executionConfigHash: importResult.executionConfigHash,
        userConsented: trustChoice === 'trust_and_run',
      });

      // The import completed; there is nothing left to restore after a reload.
      consumeRecoverySnapshot(IMPORT_RECOVERY_SNAPSHOT_KEY);

      setShowTrustDialog(false);
      toast.success(
        trustChoice === 'trust_and_run'
          ? `Imported "${created.name}" and authorized runtime execution.`
          : `Imported "${created.name}" in edit-only mode (execution paused).`,
      );
      onImportSuccess?.(created.id, 'vscode');
    } catch (err) {
      setErrorInfo({
        message: err instanceof Error ? err.message : 'Failed to create local project.',
        code: (err as { code?: string })?.code ?? 'STORAGE_ERROR',
        retryable: true,
      });
    } finally {
      setIsSavingProject(false);
    }
  };

  const frameworkLabel = importResult?.detection.framework
    ? FRAMEWORK_LABELS[importResult.detection.framework.primaryFramework] ||
      importResult.detection.framework.displayName
    : repoInfo?.language || 'Repository';

  const runtimeSupport = importResult?.detection.framework?.runtimeSupport;
  const supportBadge = runtimeSupport ? SUPPORT_BADGE_META[runtimeSupport] : null;

  return (
    <>
      <VscCard
        className="p-4 bg-surface-base space-y-3.5"
        data-testid="public-github-url-import"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
              <Globe className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-semibold text-content-primary">
                  Public GitHub URL Import (No Sign-In)
                </h3>
                <VscBadge tone="success">No Login Required</VscBadge>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-content-secondary">
                Paste any public GitHub repository, branch, tag, commit, or subdirectory URL to
                import a source snapshot directly into your local VS Code workspace.
              </p>
            </div>
          </div>
        </div>

        {/* URL Input + Inspect Action */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!isBusy) void handleFetchAndReview();
          }}
          className="space-y-2.5"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 min-w-0">
              <VscInput
                id="public-github-url-input"
                label="Public GitHub repository URL"
                value={repoUrl}
                disabled={isBusy}
                onChange={(e) => {
                  setRepoUrl(e.target.value);
                  setErrorInfo(null);
                  setImportResult(null);
                }}
                placeholder="https://github.com/owner/repo or /tree/branch/subdir"
                data-testid="public-github-url-input"
                autoComplete="off"
                trailingElement={
                  repoUrl && !isBusy ? (
                    <button
                      type="button"
                      onClick={() => {
                        setRepoUrl('');
                        setRepoInfo(null);
                        setInspectedUrl('');
                        setImportResult(null);
                        setErrorInfo(null);
                      }}
                      aria-label="Clear repository URL"
                      className="text-content-muted hover:text-content-primary"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  ) : undefined
                }
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <VscButton
                variant="secondary"
                size="sm"
                loading={isInspecting}
                disabled={isBusy || !repoUrl.trim()}
                onClick={() => void handleInspect()}
                icon={<Search className="h-3.5 w-3.5" aria-hidden />}
                data-testid="public-github-inspect-btn"
              >
                Check Repo
              </VscButton>
              {isImporting ? (
                <VscButton
                  variant="danger"
                  size="sm"
                  onClick={handleCancelOperation}
                  data-testid="public-github-cancel-btn"
                >
                  Cancel
                </VscButton>
              ) : (
                <VscButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={isBusy || !repoUrl.trim() || !nameValidation.valid}
                  data-testid="public-github-import-btn"
                >
                  Import Repository
                </VscButton>
              )}
            </div>
          </div>

          <p className="text-[10.5px] text-content-muted">
            Supports repo URLs, .git, git@github.com:owner/repo.git, /tree/branch/with/slashes,
            /commit/sha, /releases/tag/v1, and subdirectories. Snapshot import only (not a full Git
            clone).
          </p>
        </form>

        {/* Progress Banner */}
        {isImporting && progress && (
          <div
            className="rounded-[4px] border border-stroke-subtle bg-surface-canvas p-3 space-y-2"
            data-testid="public-github-progress"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-2 text-content-primary font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" aria-hidden />
                <span>{progress.message}</span>
              </span>
              {typeof progress.percent === 'number' && (
                <span className="font-mono text-[11px] text-content-muted">
                  {progress.percent}%
                </span>
              )}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay">
              <div
                className="h-full bg-accent transition-all duration-200"
                style={{ width: `${Math.max(8, progress.percent ?? 25)}%` }}
              />
            </div>
          </div>
        )}

        {/* Actionable Error Banner */}
        {errorInfo && (
          <div
            className="rounded-[4px] border border-danger/30 bg-danger-subtle p-3 text-xs text-danger space-y-2"
            role="alert"
            data-testid="public-github-error"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span className="flex-1 leading-relaxed">{errorInfo.message}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 pl-6">
              {errorInfo.retryable && (
                <VscButton
                  variant="secondary"
                  size="xs"
                  onClick={() => void handleFetchAndReview()}
                  icon={<RefreshCw className="h-3 w-3" aria-hidden />}
                  data-testid="public-github-retry-btn"
                >
                  Retry
                </VscButton>
              )}
              {(errorInfo.code === 'NOT_FOUND_OR_PRIVATE' || errorInfo.code === 'PRIVATE_REPO') &&
                onOpenAuthenticatedBrowser && (
                  <VscButton
                    variant="secondary"
                    size="xs"
                    onClick={onOpenAuthenticatedBrowser}
                    data-testid="public-github-use-auth-browser-btn"
                  >
                    Open Authenticated GitHub Browser
                  </VscButton>
                )}
            </div>
          </div>
        )}

        {/* Inspected Repository Preview & Controls */}
        {repoInfo && (
          <div
            className="rounded-[6px] border border-stroke-subtle bg-surface-canvas p-3 space-y-3"
            data-testid="public-github-repo-preview"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <FolderGit2 className="h-3.5 w-3.5 text-accent shrink-0" aria-hidden />
                  <span className="text-xs font-semibold text-content-primary">
                    {repoInfo.fullName}
                  </span>
                  <VscBadge tone="neutral">{formatRepoSizeKB(repoInfo.sizeKB)}</VscBadge>
                  {repoInfo.licenseName && (
                    <VscBadge tone="neutral">{repoInfo.licenseName}</VscBadge>
                  )}
                  {supportBadge ? (
                    <VscBadge tone={supportBadge.tone}>
                      {frameworkLabel} ({supportBadge.label})
                    </VscBadge>
                  ) : repoInfo.language ? (
                    <VscBadge tone="neutral">{repoInfo.language}</VscBadge>
                  ) : null}
                </div>
                {repoInfo.description && (
                  <p className="text-[11px] text-content-secondary line-clamp-2">
                    {repoInfo.description}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-mono text-content-muted">
                  <span className="inline-flex items-center gap-1">
                    <GitBranch className="h-3 w-3" aria-hidden />
                    {repoInfo.selectedRef}
                  </span>
                  <span>SHA: {repoInfo.commitSha.slice(0, 7)}</span>
                  {repoInfo.subdirectory && <span>Subdir: {repoInfo.subdirectory}</span>}
                </div>
              </div>
            </div>

            {/* Ref Selector & Project Name */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 border-t border-stroke-subtle pt-2.5">
              <div>
                <VscSelect
                  label="Branch / Ref"
                  ariaLabel="Select branch or ref"
                  testId="public-github-ref-select"
                  value={useCustomRef ? CUSTOM_REF_SENTINEL : selectedRef}
                  disabled={isBusy}
                  options={refOptions}
                  onChange={(val) => {
                    if (val === CUSTOM_REF_SENTINEL) {
                      setUseCustomRef(true);
                      if (!customRefValue) setCustomRefValue(selectedRef);
                    } else {
                      setUseCustomRef(false);
                      setSelectedRef(val);
                    }
                    setImportResult(null);
                  }}
                />
                {useCustomRef && (
                  <div className="mt-1.5">
                    <VscInput
                      value={customRefValue}
                      disabled={isBusy}
                      onChange={(e) => {
                        setCustomRefValue(e.target.value);
                        setImportResult(null);
                      }}
                      placeholder="e.g. v1.2.0 or commit SHA"
                      data-testid="public-github-custom-ref-input"
                    />
                  </div>
                )}
              </div>

              <div>
                <VscInput
                  id="public-github-project-name"
                  label="Local project name"
                  value={projectName}
                  disabled={isBusy}
                  onChange={(e) => {
                    setProjectName(e.target.value);
                    setProjectNameTouched(true);
                  }}
                  placeholder={repoInfo.repo}
                  data-testid="public-github-project-name"
                  error={
                    projectNameTouched && effectiveProjectName.trim() && !nameValidation.valid
                      ? nameValidation.error
                      : undefined
                  }
                  hint={
                    nameValidation.isDuplicate && nameValidation.valid
                      ? 'A project with this name already exists.'
                      : undefined
                  }
                />
              </div>
            </div>

            {importResult && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-stroke-subtle bg-surface-base px-2.5 py-2 text-[11px]">
                <span className="flex items-center gap-1.5 text-content-secondary">
                  <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" aria-hidden />
                  <span>
                    {importResult.retrievalMethod === 'empty'
                      ? 'Empty repository ready: no commits yet — opens as an empty editable workspace'
                      : `Snapshot ready: ${importResult.files.length} files (${(
                          importResult.extractedBytes / 1024
                        ).toFixed(1)} KB) via ${
                          importResult.retrievalMethod === 'archive' ? 'archive' : 'repository tree'
                        }`}
                  </span>
                </span>
                <VscButton
                  variant="primary"
                  size="xs"
                  onClick={() => setShowTrustDialog(true)}
                  data-testid="public-github-review-trust-btn"
                >
                  Review Trust &amp; Open
                </VscButton>
              </div>
            )}
          </div>
        )}
      </VscCard>

      {importResult && (
        <RepositoryTrustDialog
          isOpen={showTrustDialog}
          onClose={() => setShowTrustDialog(false)}
          repository={{
            fullName: importResult.repoInfo.fullName,
            url: importResult.repoInfo.canonicalRepoUrl,
            ref: importResult.repoInfo.selectedRef,
            commitSha: importResult.repoInfo.commitSha,
            subdirectory: importResult.repoInfo.subdirectory || undefined,
            importKind: 'public-snapshot',
          }}
          frameworkLabel={frameworkLabel}
          runtimeSupport={importResult.detection.framework?.runtimeSupport}
          commandInfo={importResult.commandInfo}
          lifecycleHooks={importResult.lifecycleHooks}
          warnings={importResult.warnings}
          isIncomplete={importResult.isIncomplete}
          missingFiles={importResult.missingFiles}
          mode="import"
          isSubmitting={isSavingProject}
          onImportOnly={() => void finalizeProjectCreation('import_only')}
          onTrustAndRun={() => void finalizeProjectCreation('trust_and_run')}
        />
      )}
    </>
  );
};

export default PublicGitHubImportSection;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  VscBadge,
  VscButton,
  VscCard,
  VscInput,
} from '../ui/vscPrimitives';
import type { ParsedDirectGitHubRoute } from '../../utils/appRoutes';
import {
  getProject,
  listProjects,
  type EditorStyle,
  type ProjectRecord,
} from '../../services/projects/projectDatabase';
import { FRAMEWORK_LABELS } from '../../services/import/projectDetection';
import type {
  ImportProgressEvent,
  PublicGitHubImportResult,
  PublicGitHubRepoInfo,
} from '../../services/import/publicGitHubImport';
import {
  buildDirectImportRequestKey,
  clearDirectImportInFlight,
  finalizeDirectGitHubProject,
  findMatchingImportedProject,
  markDirectImportInFlight,
  readInterruptedDirectImport,
  sharedImportFlightController,
  sharedInspectFlightController,
} from '../../services/import/directGitHubFlow';
import { loadChunk } from '../../utils/loadChunk';
import RepositoryTrustDialog from './RepositoryTrustDialog';
import GitHubRepoBrowserModal from './GitHubRepoBrowserModal';

export interface DirectGitHubImportPageProps {
  routeKind: 'github-import' | 'github-invalid';
  target?: ParsedDirectGitHubRoute;
  invalidReason?: string;
  rawPath?: string;
  onOpenExistingProject: (record: ProjectRecord) => void;
  onImportComplete: (record: ProjectRecord, editorStyle: EditorStyle) => void;
  onEditRepositoryUrl: (newDirectPath: string) => void;
  onReturnToDashboard: () => void;
}

type FlowStage =
  | 'invalid-url'
  | 'inspecting'
  | 'existing-match'
  | 'downloading'
  | 'awaiting-trust'
  | 'saving'
  | 'error'
  | 'cancelled';

function formatRepoSizeKB(kb: number): string {
  if (!Number.isFinite(kb) || kb <= 0) return '< 1 KB';
  if (kb < 1024) return `${kb} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function buildDirectRoutePathFromUrlInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/github/')) {
    return trimmed;
  }
  const [withoutQuery, queryPart] = trimmed.split('?');
  const cleaned = withoutQuery
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/^\/+/, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  const suffix = queryPart ? `?${queryPart}` : '';
  if (parts.length === 2) {
    return `/github/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${suffix}`;
  }
  if (parts[2] === 'tree' && parts.length >= 4) {
    return `/github/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree/${parts
      .slice(3)
      .map((s) => encodeURIComponent(s))
      .join('/')}${suffix}`;
  }
  return `/github/${cleaned}${suffix}`;
}

export const DirectGitHubImportPage: React.FC<DirectGitHubImportPageProps> = ({
  routeKind,
  target,
  invalidReason,
  rawPath,
  onOpenExistingProject,
  onImportComplete,
  onEditRepositoryUrl,
  onReturnToDashboard,
}) => {
  const requestKey = useMemo(
    () => (target ? buildDirectImportRequestKey(target) : ''),
    [target],
  );

  const [stage, setStage] = useState<FlowStage>(() =>
    routeKind === 'github-invalid' ? 'invalid-url' : 'inspecting',
  );
  const [repoInfo, setRepoInfo] = useState<PublicGitHubRepoInfo | null>(null);
  const [existingMatch, setExistingMatch] = useState<ProjectRecord | null>(null);
  const [cachedProjects, setCachedProjects] = useState<ProjectRecord[]>([]);
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [importResult, setImportResult] = useState<PublicGitHubImportResult | null>(null);
  const [errorInfo, setErrorInfo] = useState<{ message: string; code?: string; retryable?: boolean } | null>(
    null,
  );
  const [interruptedNotice, setInterruptedNotice] = useState<string | null>(null);
  const [isEditingUrl, setIsEditingUrl] = useState(false);
  const [editUrlInput, setEditUrlInput] = useState(
    target?.sourceUrl || (rawPath ? rawPath : 'https://github.com/'),
  );
  const [retryCounter, setRetryCounter] = useState(0);
  const [showAuthBrowser, setShowAuthBrowser] = useState(false);

  const forceFreshCopyRef = useRef(false);
  const activeRunIdRef = useRef(0);

  useEffect(() => {
    setEditUrlInput(target?.sourceUrl || rawPath || 'https://github.com/');
    setIsEditingUrl(false);
    setErrorInfo(null);
    setImportResult(null);
    setRepoInfo(null);
    setExistingMatch(null);
    setProgress(null);
    forceFreshCopyRef.current = false;

    if (routeKind === 'github-invalid' || !target) {
      setStage('invalid-url');
      return;
    }

    const interrupted = readInterruptedDirectImport(requestKey);
    if (interrupted) {
      setInterruptedNotice(
        `Recovered from interrupted import for ${interrupted.repoFullName}. Starting clean inspection.`,
      );
      clearDirectImportInFlight(requestKey);
    } else {
      setInterruptedNotice(null);
    }

    const runId = ++activeRunIdRef.current;
    let releaseInspect: (() => void) | null = null;
    let releaseImport: (() => void) | null = null;
    let unmounted = false;

    const executeFlow = async () => {
      try {
        setStage('inspecting');
        const [projects, mod] = await Promise.all([
          listProjects().catch(() => [] as ProjectRecord[]),
          loadChunk(
            () => import('../../services/import/publicGitHubImport'),
            'Public GitHub import engine',
          ),
        ]);
        if (unmounted || activeRunIdRef.current !== runId) return;
        setCachedProjects(projects);

        const inspectFlight = sharedInspectFlightController.run(requestKey, (signal) =>
          mod.inspectPublicGitHubRepo(target.sourceUrl, {
            refOverride: target.ref,
            subdirectoryOverride: target.subdirectory,
            signal,
          }),
        );
        releaseInspect = inspectFlight.release;

        const info = await inspectFlight.promise;
        if (unmounted || activeRunIdRef.current !== runId) return;
        setRepoInfo(info);

        if (!forceFreshCopyRef.current) {
          const match = findMatchingImportedProject(projects, {
            repoFullName: info.fullName,
            ref: target.ref || info.selectedRef,
            commitSha: info.commitSha,
            subdirectory: info.subdirectory,
          });
          if (match) {
            setExistingMatch(match);
            setStage('existing-match');
            return;
          }
        }

        setStage('downloading');
        markDirectImportInFlight(requestKey, info.fullName);

        const importFlight = sharedImportFlightController.run(requestKey, (signal) =>
          mod.importPublicGitHubRepository(info, {
            signal,
            onProgress: (ev) => {
              if (!unmounted && activeRunIdRef.current === runId) {
                setProgress(ev);
              }
            },
          }),
        );
        releaseImport = importFlight.release;

        const result = await importFlight.promise;
        clearDirectImportInFlight(requestKey);
        if (unmounted || activeRunIdRef.current !== runId) return;

        setImportResult(result);
        setStage('awaiting-trust');
      } catch (err) {
        clearDirectImportInFlight(requestKey);
        if (unmounted || activeRunIdRef.current !== runId) return;
        const code = (err as { code?: string })?.code;
        if (code === 'CANCELLED' || (err instanceof Error && err.name === 'AbortError')) {
          setStage('cancelled');
          return;
        }
        setErrorInfo({
          message: err instanceof Error ? err.message : 'Repository import failed.',
          code,
          retryable: (err as { retryable?: boolean })?.retryable ?? true,
        });
        setStage('error');
      }
    };

    void executeFlow();

    return () => {
      unmounted = true;
      releaseInspect?.();
      releaseImport?.();
    };
  }, [routeKind, target, rawPath, requestKey, retryCounter]);

  const handleStartFreshCopy = useCallback(() => {
    if (!target) return;
    forceFreshCopyRef.current = true;
    setExistingMatch(null);
    setRetryCounter((n) => n + 1);
  }, [target]);

  const handleCancelImport = useCallback(() => {
    if (!requestKey) return;
    sharedInspectFlightController.cancelKey(requestKey);
    sharedImportFlightController.cancelKey(requestKey);
    clearDirectImportInFlight(requestKey);
    activeRunIdRef.current += 1;
    setStage('cancelled');
  }, [requestKey]);

  const handleRetry = useCallback(() => {
    setErrorInfo(null);
    setRetryCounter((n) => n + 1);
  }, []);

  const handleSubmitEditUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const mapped = buildDirectRoutePathFromUrlInput(editUrlInput);
    if (!mapped) {
      toast.error('Enter a valid GitHub repository URL or owner/repo.');
      return;
    }
    if (requestKey) {
      sharedInspectFlightController.cancelKey(requestKey);
      sharedImportFlightController.cancelKey(requestKey);
    }
    onEditRepositoryUrl(mapped);
  };

  const finalizeSelection = async (trustChoice: 'import_only' | 'trust_and_run') => {
    if (!importResult || stage === 'saving') return;
    setStage('saving');
    try {
      const { record, editorStyle } = await finalizeDirectGitHubProject({
        importResult,
        existingProjects: cachedProjects,
        trustChoice,
      });
      toast.success(
        trustChoice === 'trust_and_run'
          ? `Imported "${record.name}" and enabled runtime execution.`
          : `Imported "${record.name}" in Import Only mode.`,
      );
      onImportComplete(record, editorStyle);
    } catch (err) {
      setErrorInfo({
        message: err instanceof Error ? err.message : 'Could not save imported project.',
        retryable: true,
      });
      setStage('error');
    }
  };

  const detectedLabel = useMemo(() => {
    if (!importResult) return 'Analyzing framework';
    const fw = importResult.detection.framework;
    return fw
      ? FRAMEWORK_LABELS[fw.primaryFramework] || fw.displayName || 'Generic Project'
      : repoInfo?.language || 'Generic Project';
  }, [importResult, repoInfo]);

  return (
    <div
      className="min-h-screen bg-surface-canvas text-content-primary flex flex-col items-center justify-center p-4 sm:p-6"
      data-testid="direct-github-import-page"
    >
      <div className="w-full max-w-2xl space-y-4">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
              <Globe className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <h1 className="text-sm font-semibold text-content-primary">
                Open GitHub Repository in GB Coder
              </h1>
              <p className="text-[11px] text-content-muted">
                No-login local snapshot import with explicit execution trust boundary
              </p>
            </div>
          </div>

          <VscButton
            variant="ghost"
            size="sm"
            onClick={onReturnToDashboard}
            data-testid="direct-import-return-dashboard"
            icon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden />}
          >
            Return to Dashboard
          </VscButton>
        </div>

        {interruptedNotice && (
          <VscCard className="p-3 bg-surface-base flex items-center gap-2 text-xs text-content-secondary">
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
            <span>{interruptedNotice}</span>
          </VscCard>
        )}

        {/* Main Card */}
        <VscCard className="p-5 bg-surface-raised space-y-4">
          {stage === 'invalid-url' && (
            <div className="space-y-4" data-testid="direct-import-invalid-url">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden />
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-content-primary">
                    Invalid GitHub Repository URL
                  </h2>
                  <p className="text-xs text-content-secondary">
                    {invalidReason || 'Use /github/owner/repo or /github/owner/repo/tree/branch.'}
                  </p>
                </div>
              </div>
              <form onSubmit={handleSubmitEditUrl} className="space-y-2">
                <VscInput
                  label="Edit Repository URL"
                  value={editUrlInput}
                  onChange={(e) => setEditUrlInput(e.target.value)}
                  placeholder="https://github.com/owner/repo"
                  data-testid="direct-import-edit-url-input"
                />
                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <VscButton variant="secondary" size="sm" onClick={onReturnToDashboard}>
                    Return to Dashboard
                  </VscButton>
                  <VscButton type="submit" variant="primary" size="sm">
                    Load Repository
                  </VscButton>
                </div>
              </form>
            </div>
          )}

          {stage !== 'invalid-url' && (
            <>
              {/* Repository Identity Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stroke-subtle pb-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderGit2 className="h-4 w-4 text-accent shrink-0" aria-hidden />
                    <span className="text-sm font-semibold text-content-primary break-all">
                      {repoInfo?.fullName || target?.repoFullName}
                    </span>
                    <VscBadge tone="neutral">Public Snapshot</VscBadge>
                    {(repoInfo?.selectedRef || target?.ref) && (
                      <VscBadge tone="accent">
                        <span className="inline-flex items-center gap-1">
                          <GitBranch className="h-3 w-3" aria-hidden />
                          {repoInfo?.selectedRef || target?.ref}
                        </span>
                      </VscBadge>
                    )}
                    {(repoInfo?.subdirectory || target?.subdirectory) && (
                      <VscBadge tone="neutral">
                        Subdir: {repoInfo?.subdirectory || target?.subdirectory}
                      </VscBadge>
                    )}
                  </div>
                  {repoInfo?.description && (
                    <p className="text-xs text-content-secondary">{repoInfo.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-content-muted">
                    {repoInfo && <span>Repo size: {formatRepoSizeKB(repoInfo.sizeKB)}</span>}
                    {repoInfo?.commitSha && (
                      <span className="font-mono">Commit: {repoInfo.commitSha.slice(0, 10)}</span>
                    )}
                    {importResult && <span>Framework: {detectedLabel}</span>}
                  </div>
                </div>

                <VscButton
                  variant="ghost"
                  size="xs"
                  onClick={() => setIsEditingUrl((v) => !v)}
                  data-testid="direct-import-toggle-edit-url"
                  icon={<Pencil className="h-3 w-3" aria-hidden />}
                >
                  Edit Repository URL
                </VscButton>
              </div>

              {isEditingUrl && (
                <form
                  onSubmit={handleSubmitEditUrl}
                  className="rounded-[4px] border border-stroke-subtle bg-surface-base p-3 space-y-2"
                >
                  <VscInput
                    label="Repository URL or /github/owner/repo path"
                    value={editUrlInput}
                    onChange={(e) => setEditUrlInput(e.target.value)}
                    data-testid="direct-import-edit-url-input"
                  />
                  <div className="flex justify-end gap-2">
                    <VscButton
                      variant="ghost"
                      size="xs"
                      onClick={() => setIsEditingUrl(false)}
                    >
                      Close
                    </VscButton>
                    <VscButton type="submit" variant="primary" size="xs">
                      Open URL
                    </VscButton>
                  </div>
                </form>
              )}

              {/* Stage Content */}
              {(stage === 'inspecting' || stage === 'downloading' || stage === 'saving') && (
                <div className="space-y-3 py-2" data-testid="direct-import-progress">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-2 font-medium text-content-primary">
                      <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
                      {stage === 'inspecting' && 'Inspecting GitHub repository and resolving ref...'}
                      {stage === 'downloading' &&
                        (progress?.message || 'Downloading and safely extracting public snapshot...')}
                      {stage === 'saving' && 'Saving local workspace in IndexedDB...'}
                    </span>
                    {(stage === 'inspecting' || stage === 'downloading') && (
                      <VscButton
                        variant="secondary"
                        size="xs"
                        onClick={handleCancelImport}
                        data-testid="direct-import-cancel"
                        icon={<X className="h-3 w-3" aria-hidden />}
                      >
                        Cancel
                      </VscButton>
                    )}
                  </div>
                  {typeof progress?.percent === 'number' && stage === 'downloading' && (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-base">
                      <div
                        className="h-full bg-accent transition-all duration-150"
                        style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
                      />
                    </div>
                  )}
                  <p className="text-[11px] text-content-muted">
                    Source files are inspected without executing any install hooks or scripts.
                  </p>
                </div>
              )}

              {stage === 'existing-match' && existingMatch && (
                <div className="space-y-3" data-testid="direct-import-existing-match">
                  <VscCard className="p-3 bg-surface-base space-y-2">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden />
                      <div className="space-y-1 text-xs">
                        <p className="font-semibold text-content-primary">
                          Matching local project found: {existingMatch.name}
                        </p>
                        <p className="text-content-secondary">
                          This repository and ref are already saved in IndexedDB. Open your existing workspace to keep any local edits, or create a separate fresh snapshot copy.
                        </p>
                      </div>
                    </div>
                  </VscCard>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <VscButton
                      variant="secondary"
                      size="sm"
                      onClick={handleStartFreshCopy}
                      data-testid="direct-import-fresh-copy"
                    >
                      Create Fresh Copy
                    </VscButton>
                    <VscButton
                      variant="primary"
                      size="sm"
                      onClick={() => onOpenExistingProject(existingMatch)}
                      data-testid="direct-import-open-existing"
                    >
                      Open Existing Project
                    </VscButton>
                  </div>
                </div>
              )}

              {stage === 'awaiting-trust' && importResult && (
                <div className="space-y-3" data-testid="direct-import-trust-summary">
                  <div className="flex items-center gap-2 text-xs text-content-secondary">
                    <ShieldCheck className="h-4 w-4 text-accent shrink-0" aria-hidden />
                    <span>
                      Snapshot extracted ({importResult.files.length} files). Review execution trust before opening the IDE.
                    </span>
                  </div>
                </div>
              )}

              {stage === 'cancelled' && (
                <div className="space-y-3" data-testid="direct-import-cancelled">
                  <p className="text-xs text-content-secondary">
                    Repository import was cancelled before saving to local storage. No partial project was created.
                  </p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <VscButton variant="secondary" size="sm" onClick={onReturnToDashboard}>
                      Return to Dashboard
                    </VscButton>
                    <VscButton variant="primary" size="sm" onClick={handleRetry} data-testid="direct-import-retry">
                      Retry Import
                    </VscButton>
                  </div>
                </div>
              )}

              {stage === 'error' && errorInfo && (
                <div className="space-y-3" data-testid="direct-import-error">
                  <VscCard className="p-3 bg-danger-subtle border border-danger/30 text-xs text-danger">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      <div className="space-y-1">
                        <p className="font-semibold">Import Error{errorInfo.code ? ` (${errorInfo.code})` : ''}</p>
                        <p className="text-content-primary">{errorInfo.message}</p>
                      </div>
                    </div>
                  </VscCard>
                  <div className="flex flex-wrap justify-end gap-2">
                    <VscButton variant="ghost" size="sm" onClick={onReturnToDashboard}>
                      Return to Dashboard
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      onClick={() => setIsEditingUrl(true)}
                    >
                      Edit Repository URL
                    </VscButton>
                    {(errorInfo.code === 'PRIVATE_REPO' || errorInfo.code === 'NOT_FOUND_OR_PRIVATE') && (
                      <VscButton
                        variant="secondary"
                        size="sm"
                        onClick={() => setShowAuthBrowser(true)}
                        data-testid="direct-import-open-auth-browser"
                      >
                        Open Authenticated Browser
                      </VscButton>
                    )}
                    {errorInfo.retryable !== false && (
                      <VscButton
                        variant="primary"
                        size="sm"
                        onClick={handleRetry}
                        data-testid="direct-import-retry"
                        icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
                      >
                        Retry
                      </VscButton>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </VscCard>
      </div>

      {/* Reused Phase 09 Trust Dialog */}
      {(stage === 'awaiting-trust' || stage === 'saving') && importResult && (
        <RepositoryTrustDialog
          isOpen={true}
          onClose={handleCancelImport}
          repository={{
            fullName: importResult.repoInfo.fullName,
            url: importResult.repoInfo.canonicalRepoUrl,
            ref: importResult.repoInfo.selectedRef,
            commitSha: importResult.repoInfo.commitSha,
            subdirectory: importResult.repoInfo.subdirectory || undefined,
            importKind: 'public-snapshot',
          }}
          frameworkLabel={detectedLabel}
          runtimeSupport={importResult.detection.framework?.runtimeSupport}
          commandInfo={importResult.commandInfo}
          lifecycleHooks={importResult.lifecycleHooks}
          warnings={importResult.warnings}
          isIncomplete={importResult.isIncomplete}
          missingFiles={importResult.missingFiles}
          mode="import"
          isSubmitting={stage === 'saving'}
          onImportOnly={() => void finalizeSelection('import_only')}
          onTrustAndRun={() => void finalizeSelection('trust_and_run')}
        />
      )}

      {showAuthBrowser && (
        <GitHubRepoBrowserModal
          isOpen={showAuthBrowser}
          onClose={() => setShowAuthBrowser(false)}
          onOpenExistingProject={(record) => {
            setShowAuthBrowser(false);
            onOpenExistingProject(record);
          }}
          onImportSuccess={(newId, editorStyle) => {
            setShowAuthBrowser(false);
            void getProject(newId).then((rec) => {
              if (rec) onImportComplete(rec, editorStyle);
            });
          }}
        />
      )}
    </div>
  );
};

export default DirectGitHubImportPage;

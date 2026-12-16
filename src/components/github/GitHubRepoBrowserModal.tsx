/**
 * Authenticated GitHub Repository Browser & Advanced Import Modal (Phase 11).
 *
 * Capabilities:
 * - Restores active GitHub App OAuth sessions (with auto-refresh) or encrypted PATs.
 * - Handles expired/revoked tokens, SAML SSO enforcement, org restrictions, and
 *   expired GitHub App installations cleanly.
 * - Browses authorized personal, public, private, and organization repositories with
 *   pagination, search, visibility filters, organization filters, and sorting.
 * - Supports branch, tag, commit SHA, and monorepo subdirectory selection.
 * - Distinguishes source snapshot imports from Git clones with remote tracking.
 * - Enforces Phase 09-10 untrusted-by-default execution trust boundary via RepositoryTrustDialog.
 * - Keeps private imports local and private by default; prevents duplicate overwrites.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  ExternalLink,
  Eye,
  EyeOff,
  FolderDown,
  FolderGit2,
  GitBranch,
  GitCommit,
  Github,
  Globe,
  HardDrive,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  Tag,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  VscBadge,
  VscButton,
  VscCard,
  VscDialog,
  VscEmptyState,
  VscInput,
  VscSelect,
} from '../ui/vscPrimitives';
import {
  describeCredential,
  forgetCredential,
  isEncryptionAvailable,
  readCredential,
  saveCredential,
} from '../../services/credentialStore';
import {
  listProjects,
  type EditorStyle,
  type ProjectRecord,
} from '../../services/projects/projectDatabase';
import { loadChunk } from '../../utils/loadChunk';
import { findMatchingImportedProject } from '../../services/import/directGitHubFlow';
import { useAuth } from '../../features/auth/useAuth';
import {
  disconnectGitHubApp,
  getGitHubAppConfig,
  getGitHubAppInstallations,
  reconnectGitHubApp,
  refreshGitHubAppToken,
  restoreGitHubAppSession,
  startGitHubAppAuth,
  type GitHubAppInstallation,
  type GitHubAppStatus,
  type GitHubSsoInfo,
} from '../../services/git/gitGitHubAppService';
import {
  buildAccountCacheKey,
  clearAccountBrowserCache,
  fetchAuthenticatedViewer,
  GitHubBrowserError,
  listBrowserOrganizations,
  listBrowserRepositories,
  listRepositoryRefs,
  type GitHubBrowserAuth,
  type GitHubBrowserOrg,
  type GitHubBrowserRepoItem,
  type GitHubBrowserViewer,
  type GitHubRateLimitMeta,
  type RepoSortField,
  type RepoVisibilityFilter,
} from '../../services/import/githubBrowserService';
import type {
  AuthenticatedGitHubImportResult,
  AuthenticatedImportMode,
  AuthenticatedRefKind,
} from '../../services/import/authenticatedGitHubImport';
import type { ImportProgressEvent } from '../../services/import/publicGitHubImport';
import RepositoryTrustDialog from './RepositoryTrustDialog';

const GITHUB_TOKEN_ID = 'github';
const TOKEN_CREATION_URL =
  'https://github.com/settings/tokens/new?scopes=repo&description=GB%20Coder%20IDE';
const PAGE_SIZE = 30;

export interface GitHubRepoBrowserModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportSuccess?: (projectId: string, editorStyle: EditorStyle) => void;
  onOpenExistingProject?: (record: ProjectRecord) => void;
  onSwitchToPublicUrlImport?: () => void;
}

function formatUpdatedDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts) || ts <= 0) return 'Unknown';
  const elapsed = Date.now() - ts;
  const hour = 3_600_000;
  const day = 24 * hour;
  if (elapsed < hour) return `${Math.max(1, Math.floor(elapsed / 60_000))}m ago`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)}h ago`;
  if (elapsed < 7 * day) return `${Math.floor(elapsed / day)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export const GitHubRepoBrowserModal: React.FC<GitHubRepoBrowserModalProps> = ({
  isOpen,
  onClose,
  onImportSuccess,
  onOpenExistingProject,
  onSwitchToPublicUrlImport,
}) => {
  const { user: authUser } = useAuth();
  const appConfig = useMemo(() => getGitHubAppConfig(), []);

  // Auth & Connection state
  const [githubAppStatus, setGithubAppStatus] = useState<GitHubAppStatus | null>(null);
  const [installations, setInstallations] = useState<GitHubAppInstallation[]>([]);
  const [activeAuth, setActiveAuth] = useState<GitHubBrowserAuth | null>(null);
  const [viewer, setViewer] = useState<GitHubBrowserViewer | null>(null);

  // PAT entry form state
  const [tokenInput, setTokenInput] = useState('');
  const [revealToken, setRevealToken] = useState(false);
  const [rememberToken, setRememberToken] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isRefreshingSession, setIsRefreshingSession] = useState(false);
  const [showAuthSwitch, setShowAuthSwitch] = useState(false);

  // Browser state
  const [repos, setRepos] = useState<GitHubBrowserRepoItem[]>([]);
  const [orgs, setOrgs] = useState<GitHubBrowserOrg[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<RepoVisibilityFilter>('all');
  const [orgFilter, setOrgFilter] = useState<string>('all');
  const [sortField, setSortField] = useState<RepoSortField>('updated');
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [hasPrevPage, setHasPrevPage] = useState(false);
  const [lastPage, setLastPage] = useState<number | undefined>(undefined);
  const [ssoWarning, setSsoWarning] = useState<GitHubSsoInfo | null>(null);
  const [rateLimit, setRateLimit] = useState<GitHubRateLimitMeta | undefined>(undefined);

  // Error / Notice state
  const [browserError, setBrowserError] = useState<{
    message: string;
    code?: string;
    ssoUrl?: string;
    needsReconnect?: boolean;
    retryAfterSeconds?: number;
  } | null>(null);

  // Selected repo & import options
  const [selectedRepo, setSelectedRepo] = useState<GitHubBrowserRepoItem | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [refKind, setRefKind] = useState<AuthenticatedRefKind>('branch');
  const [selectedRef, setSelectedRef] = useState('');
  const [commitShaInput, setCommitShaInput] = useState('');
  const [subdirectory, setSubdirectory] = useState('');
  const [importMode, setImportMode] = useState<AuthenticatedImportMode>('snapshot');
  const [isLoadingRefs, setIsLoadingRefs] = useState(false);
  // Private imports MUST remain local and private by default.
  const [importDestination, setImportDestination] = useState<'local' | 'cloud'>('local');

  // Existing project duplicate check
  const [existingProjects, setExistingProjects] = useState<ProjectRecord[]>([]);
  const [allowDuplicateCopy, setAllowDuplicateCopy] = useState(false);

  // Import execution & trust state
  const [isImporting, setIsImporting] = useState(false);
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [pendingImportResult, setPendingImportResult] =
    useState<AuthenticatedGitHubImportResult | null>(null);
  const [showTrustDialog, setShowTrustDialog] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);

  const importAbortRef = useRef<AbortController | null>(null);
  const previousAccountKeyRef = useRef<string | null>(null);

  const loadRepositoriesPage = useCallback(
    async (
      auth: GitHubBrowserAuth,
      targetPage: number,
      options: { bypassCache?: boolean } = {},
    ) => {
      setIsLoadingRepos(true);
      setBrowserError(null);
      try {
        const res = await listBrowserRepositories(auth, {
          page: targetPage,
          perPage: PAGE_SIZE,
          visibility: visibilityFilter,
          organization: orgFilter,
          sort: sortField,
          direction: sortField === 'full_name' ? 'asc' : 'desc',
          bypassCache: options.bypassCache,
        });
        setRepos(res.repos);
        setPage(res.page);
        setHasNextPage(res.hasNextPage);
        setHasPrevPage(res.hasPrevPage);
        setLastPage(res.lastPage);
        setSsoWarning(res.ssoWarning ?? null);
        setRateLimit(res.rateLimit);
      } catch (err) {
        if (err instanceof GitHubBrowserError) {
          setBrowserError({
            message: err.message,
            code: err.code,
            ssoUrl: err.ssoUrl,
            needsReconnect: err.needsReconnect,
            retryAfterSeconds: err.retryAfterSeconds,
          });
        } else {
          setBrowserError({
            message: err instanceof Error ? err.message : 'Failed to load repositories.',
          });
        }
        setRepos([]);
      } finally {
        setIsLoadingRepos(false);
      }
    },
    [visibilityFilter, orgFilter, sortField],
  );

  const hydrateSessionWithAuth = useCallback(
    async (auth: GitHubBrowserAuth, knownViewer?: GitHubBrowserViewer) => {
      const nextKey = buildAccountCacheKey(auth);
      if (previousAccountKeyRef.current && previousAccountKeyRef.current !== nextKey) {
        clearAccountBrowserCache(previousAccountKeyRef.current);
      }
      previousAccountKeyRef.current = nextKey;

      const viewerRecord = knownViewer || (await fetchAuthenticatedViewer(auth));
      const enrichedAuth: GitHubBrowserAuth = {
        ...auth,
        githubUsername: viewerRecord.login,
      };
      setActiveAuth(enrichedAuth);
      setViewer(viewerRecord);
      setShowAuthSwitch(false);
      setSelectedRepo(null);
      setPendingImportResult(null);

      const [orgResult, instResult] = await Promise.all([
        listBrowserOrganizations(enrichedAuth).catch(() => ({ orgs: [], ssoWarning: null })),
        enrichedAuth.mode === 'github-app'
          ? getGitHubAppInstallations().catch(() => [])
          : Promise.resolve([] as GitHubAppInstallation[]),
      ]);

      setOrgs(orgResult.orgs);
      if (orgResult.ssoWarning) {
        setSsoWarning(orgResult.ssoWarning);
      }
      setInstallations(instResult);

      if (
        enrichedAuth.mode === 'github-app' &&
        instResult.length > 0 &&
        instResult.every((inst) => Boolean(inst.suspendedAt))
      ) {
        setBrowserError({
          message:
            'Your GitHub App installation is suspended. Reactivate or reinstall the app on GitHub to restore repository access.',
          code: 'INSTALLATION_EXPIRED',
          needsReconnect: true,
        });
      }

      await loadRepositoriesPage(enrichedAuth, 1);
    },
    [loadRepositoriesPage],
  );

  // Restore session and load local projects when modal opens
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const storedMeta = describeCredential(GITHUB_TOKEN_ID);
    setRememberToken(storedMeta?.sessionOnly === false);
    setImportDestination('local');
    setBrowserError(null);

    void listProjects()
      .then((list) => {
        if (!cancelled) setExistingProjects(list);
      })
      .catch(() => {});

    const restore = async () => {
      setIsConnecting(true);
      try {
        const appStatus = await restoreGitHubAppSession().catch(
          (): GitHubAppStatus => ({ isConnected: false }),
        );
        if (cancelled) return;
        setGithubAppStatus(appStatus);

        if (appStatus.isConnected && !appStatus.isExpired && !appStatus.needsReconnect && authUser?.id) {
          const appAuth: GitHubBrowserAuth = {
            mode: 'github-app',
            supabaseUserId: authUser.id,
            githubUsername: appStatus.githubUsername,
          };
          await hydrateSessionWithAuth(appAuth);
          return;
        }

        if (appStatus.isConnected && (appStatus.isExpired || appStatus.needsReconnect)) {
          setBrowserError({
            message:
              'Your GitHub App session expired and needs reconnection. Reconnect below or use a Personal Access Token.',
            code: 'REVOKED_OR_EXPIRED',
            needsReconnect: true,
          });
        }

        const storedPat = await readCredential(GITHUB_TOKEN_ID);
        if (storedPat && !cancelled) {
          setTokenInput(storedPat);
          const patAuth: GitHubBrowserAuth = {
            mode: 'pat',
            token: storedPat,
            supabaseUserId: authUser?.id,
          };
          await hydrateSessionWithAuth(patAuth);
          return;
        }

        if (!cancelled) {
          setActiveAuth(null);
          setViewer(null);
          setRepos([]);
          setOrgs([]);
          setSelectedRepo(null);
          setPendingImportResult(null);
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof GitHubBrowserError) {
            setBrowserError({
              message: err.message,
              code: err.code,
              ssoUrl: err.ssoUrl,
              needsReconnect: err.needsReconnect,
              retryAfterSeconds: err.retryAfterSeconds,
            });
          } else {
            setBrowserError({
              message:
                err instanceof Error
                  ? err.message
                  : 'Saved GitHub credentials could not be verified.',
            });
          }
        }
      } finally {
        if (!cancelled) setIsConnecting(false);
      }
    };

    void restore();

    return () => {
      cancelled = true;
      importAbortRef.current?.abort();
    };
    // Run on modal open / Supabase user change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, authUser?.id]);

  // Reload repo list when filter/sort changes while connected
  useEffect(() => {
    if (!isOpen || !activeAuth || !viewer) return;
    void loadRepositoriesPage(activeAuth, 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibilityFilter, orgFilter, sortField]);

  const handleConnectPat = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = tokenInput.trim();
    if (!clean) {
      setBrowserError({ message: 'Enter a GitHub Personal Access Token.' });
      return;
    }

    setBrowserError(null);
    setIsConnecting(true);
    try {
      const patAuth: GitHubBrowserAuth = {
        mode: 'pat',
        token: clean,
        supabaseUserId: authUser?.id,
      };
      const viewerRecord = await fetchAuthenticatedViewer(patAuth);
      await saveCredential(GITHUB_TOKEN_ID, clean, rememberToken);
      await hydrateSessionWithAuth({ ...patAuth, githubUsername: viewerRecord.login }, viewerRecord);
      toast.success(`Connected as @${viewerRecord.login}`);
    } catch (err) {
      if (err instanceof GitHubBrowserError) {
        setBrowserError({
          message: err.message,
          code: err.code,
          ssoUrl: err.ssoUrl,
          needsReconnect: err.needsReconnect,
        });
      } else {
        setBrowserError({
          message: err instanceof Error ? err.message : 'Invalid or expired GitHub token.',
        });
      }
    } finally {
      setIsConnecting(false);
    }
  };

  const handleConnectGitHubApp = async () => {
    setBrowserError(null);
    setIsConnecting(true);
    try {
      const status = await restoreGitHubAppSession();
      setGithubAppStatus(status);
      if (status.isConnected && !status.isExpired && !status.needsReconnect && authUser?.id) {
        const appAuth: GitHubBrowserAuth = {
          mode: 'github-app',
          supabaseUserId: authUser.id,
          githubUsername: status.githubUsername,
        };
        await hydrateSessionWithAuth(appAuth);
        toast.success(`Connected via GitHub App (@${status.githubUsername})`);
        return;
      }
      const authUrl = await startGitHubAppAuth(
        typeof window !== 'undefined' ? window.location.pathname : '/app',
      );
      window.location.assign(authUrl);
    } catch (err) {
      setBrowserError({
        message: err instanceof Error ? err.message : 'Failed to connect GitHub App.',
      });
    } finally {
      setIsConnecting(false);
    }
  };

  const handleReconnectGitHubApp = async () => {
    setBrowserError(null);
    try {
      const authUrl = await reconnectGitHubApp(
        typeof window !== 'undefined' ? window.location.pathname : '/app',
      );
      window.location.assign(authUrl);
    } catch (err) {
      setBrowserError({
        message: err instanceof Error ? err.message : 'Failed to start reconnection flow.',
      });
    }
  };

  const handleRefreshSession = async () => {
    if (!activeAuth) return;
    setIsRefreshingSession(true);
    setBrowserError(null);
    try {
      if (activeAuth.mode === 'github-app') {
        await refreshGitHubAppToken();
        const refreshedStatus = await restoreGitHubAppSession();
        setGithubAppStatus(refreshedStatus);
      }
      clearAccountBrowserCache(buildAccountCacheKey(activeAuth));
      await loadRepositoriesPage(activeAuth, page, { bypassCache: true });
      toast.success('GitHub session and repository list refreshed.');
    } catch (err) {
      setBrowserError({
        message: err instanceof Error ? err.message : 'Could not refresh GitHub session.',
        code: 'REVOKED_OR_EXPIRED',
        needsReconnect: true,
      });
    } finally {
      setIsRefreshingSession(false);
    }
  };

  const handleDisconnect = async () => {
    if (activeAuth) {
      clearAccountBrowserCache(buildAccountCacheKey(activeAuth));
    }
    if (activeAuth?.mode === 'github-app') {
      try {
        await disconnectGitHubApp();
        setGithubAppStatus({ isConnected: false });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not disconnect GitHub App.');
        return;
      }
    } else {
      forgetCredential(GITHUB_TOKEN_ID);
      setTokenInput('');
    }
    setActiveAuth(null);
    setViewer(null);
    setRepos([]);
    setOrgs([]);
    setSelectedRepo(null);
    setBranches([]);
    setTags([]);
    setSelectedRef('');
    setBrowserError(null);
    toast.success('GitHub repository access disconnected.');
  };

  const handleSelectRepo = async (repo: GitHubBrowserRepoItem) => {
    if (!activeAuth) return;
    setSelectedRepo(repo);
    setRefKind('branch');
    setSelectedRef(repo.defaultBranch || 'main');
    setBranches([repo.defaultBranch || 'main']);
    setTags([]);
    setCommitShaInput('');
    setSubdirectory('');
    setImportMode('snapshot');
    setAllowDuplicateCopy(false);
    setPendingImportResult(null);
    setIsLoadingRefs(true);

    try {
      const refs = await listRepositoryRefs(activeAuth, repo.owner, repo.name);
      const nextBranches = refs.branches.includes(repo.defaultBranch)
        ? refs.branches
        : [repo.defaultBranch, ...refs.branches].filter(Boolean);
      setBranches(nextBranches);
      setTags(refs.tags);
      setSelectedRef(repo.defaultBranch || nextBranches[0] || 'main');
    } catch (err) {
      if (err instanceof GitHubBrowserError) {
        setBrowserError({
          message: err.message,
          code: err.code,
          ssoUrl: err.ssoUrl,
          needsReconnect: err.needsReconnect,
        });
      }
    } finally {
      setIsLoadingRefs(false);
    }
  };

  const organizationOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: 'all', label: 'All Accounts & Orgs' },
      { value: 'personal', label: viewer ? `Personal (@${viewer.login})` : 'Personal Repositories' },
    ];
    const seen = new Set<string>();
    for (const org of orgs) {
      if (!seen.has(org.login.toLowerCase())) {
        seen.add(org.login.toLowerCase());
        opts.push({ value: org.login, label: `Org: ${org.login}` });
      }
    }
    for (const r of repos) {
      if (r.ownerType === 'Organization' && !seen.has(r.owner.toLowerCase())) {
        seen.add(r.owner.toLowerCase());
        opts.push({ value: r.owner, label: `Org: ${r.owner}` });
      }
    }
    return opts;
  }, [orgs, repos, viewer]);

  const filteredRepos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return repos.filter((r) => {
      if (visibilityFilter === 'public' && r.private) return false;
      if (visibilityFilter === 'private' && !r.private) return false;
      if (orgFilter === 'personal' && viewer && r.owner.toLowerCase() !== viewer.login.toLowerCase()) {
        return false;
      }
      if (
        orgFilter !== 'all' &&
        orgFilter !== 'personal' &&
        r.owner.toLowerCase() !== orgFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        r.fullName.toLowerCase().includes(q) ||
        (r.description && r.description.toLowerCase().includes(q)) ||
        (r.language && r.language.toLowerCase().includes(q))
      );
    });
  }, [repos, searchQuery, visibilityFilter, orgFilter, viewer]);

  const effectiveRef = useMemo(() => {
    if (refKind === 'commit') return commitShaInput.trim();
    return selectedRef.trim() || selectedRepo?.defaultBranch || 'main';
  }, [refKind, commitShaInput, selectedRef, selectedRepo]);

  const canCloneMode = refKind === 'branch' && !subdirectory.trim();

  useEffect(() => {
    if (!canCloneMode && importMode === 'clone') {
      setImportMode('snapshot');
    }
  }, [canCloneMode, importMode]);

  const matchingExistingProject = useMemo(() => {
    if (!selectedRepo || allowDuplicateCopy) return null;
    return findMatchingImportedProject(existingProjects, {
      repoFullName: selectedRepo.fullName,
      ref: effectiveRef,
      subdirectory: subdirectory.trim() || undefined,
    });
  }, [selectedRepo, existingProjects, effectiveRef, subdirectory, allowDuplicateCopy]);

  const handleCancelImport = () => {
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    setIsImporting(false);
    setProgress(null);
  };

  const handleStartImport = async () => {
    if (!selectedRepo || !activeAuth) return;
    if (refKind === 'commit' && !/^[0-9a-f]{7,40}$/i.test(commitShaInput.trim())) {
      setBrowserError({ message: 'Enter a valid 7 to 40 character hexadecimal commit SHA.' });
      return;
    }

    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;

    setBrowserError(null);
    setIsImporting(true);
    setProgress({
      stage: 'resolving',
      message: `Preparing ${selectedRepo.fullName} (${effectiveRef})...`,
      percent: 8,
    });

    try {
      const mod = await loadChunk(
        () => import('../../services/import/authenticatedGitHubImport'),
        'Authenticated GitHub import engine',
      );
      const result = await mod.importAuthenticatedGitHubRepository({
        auth: activeAuth,
        repo: selectedRepo,
        ref: effectiveRef,
        refKind,
        subdirectory: subdirectory.trim() || undefined,
        importMode: canCloneMode ? importMode : 'snapshot',
        signal: controller.signal,
        onProgress: (ev) => {
          if (!controller.signal.aborted) {
            setProgress(ev);
          }
        },
      });
      if (controller.signal.aborted) return;
      setPendingImportResult(result);
      setShowTrustDialog(true);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof GitHubBrowserError) {
        setBrowserError({
          message: err.message,
          code: err.code,
          ssoUrl: err.ssoUrl,
          needsReconnect: err.needsReconnect,
          retryAfterSeconds: err.retryAfterSeconds,
        });
      } else {
        const code = (err as { code?: string })?.code;
        if (code !== 'CANCELLED') {
          setBrowserError({
            message: err instanceof Error ? err.message : 'Repository import failed.',
            code,
          });
        }
      }
    } finally {
      if (importAbortRef.current === controller) {
        importAbortRef.current = null;
      }
      setIsImporting(false);
    }
  };

  const handleFinalizeTrustChoice = async (trustChoice: 'import_only' | 'trust_and_run') => {
    if (!pendingImportResult || isFinalizing) return;
    setIsFinalizing(true);
    setBrowserError(null);
    try {
      const mod = await loadChunk(
        () => import('../../services/import/authenticatedGitHubImport'),
        'Authenticated GitHub import engine',
      );
      const { record, editorStyle, cloudSaved } = await mod.finalizeAuthenticatedGitHubProject({
        importResult: pendingImportResult,
        existingProjects,
        trustChoice,
        destination: importDestination,
        isUserAuthenticated: Boolean(authUser),
      });

      setShowTrustDialog(false);
      setPendingImportResult(null);

      if (cloudSaved) {
        toast.success(`Imported "${record.name}" locally and backed up to Private Cloud.`);
      } else if (trustChoice === 'trust_and_run') {
        toast.success(`Imported "${record.name}" and enabled runtime execution.`);
      } else {
        toast.success(`Imported "${record.name}" in Import Only mode (execution paused).`);
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('gb-coder:projects-updated'));
      }
      onImportSuccess?.(record.id, editorStyle);
      onClose();
    } catch (err) {
      setBrowserError({
        message: err instanceof Error ? err.message : 'Failed to save imported repository.',
      });
    } finally {
      setIsFinalizing(false);
    }
  };

  const trustFrameworkLabel = pendingImportResult?.detection.framework
    ? pendingImportResult.detection.framework.displayName
    : selectedRepo?.language || 'Repository';

  return (
    <>
      <VscDialog
        isOpen={isOpen}
        onClose={() => {
          if (!isImporting && !isFinalizing) onClose();
        }}
        title="Authenticated GitHub Repository Browser"
        subtitle="Browse personal, private, and organization repositories with branch, tag, commit, and subdirectory import"
        icon={<Github className="h-4 w-4" aria-hidden />}
        maxWidthClass="max-w-3xl"
        testId="github-repo-browser-modal"
        footer={
          viewer && !showAuthSwitch ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] text-content-muted">
                <span>
                  {selectedRepo
                    ? `Selected: ${selectedRepo.fullName} (${effectiveRef})`
                    : 'Select a repository to configure import'}
                </span>
                {rateLimit?.remaining !== undefined && (
                  <VscBadge tone={rateLimit.remaining < 50 ? 'warning' : 'neutral'}>
                    API: {rateLimit.remaining}/{rateLimit.limit ?? '?'}
                  </VscBadge>
                )}
              </div>
              <div className="flex items-center gap-2">
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={onClose}
                  disabled={isImporting || isFinalizing}
                >
                  Cancel
                </VscButton>
                {isImporting ? (
                  <VscButton
                    variant="danger"
                    size="sm"
                    onClick={handleCancelImport}
                    data-testid="github-import-cancel-btn"
                  >
                    Cancel Import
                  </VscButton>
                ) : (
                  <VscButton
                    variant="primary"
                    size="sm"
                    disabled={!selectedRepo || Boolean(matchingExistingProject)}
                    onClick={() => void handleStartImport()}
                    icon={<FolderDown className="h-3.5 w-3.5" aria-hidden />}
                    data-testid="github-import-confirm-btn"
                  >
                    Review &amp; Import
                  </VscButton>
                )}
              </div>
            </div>
          ) : (
            <VscButton variant="secondary" size="sm" onClick={onClose}>
              Close
            </VscButton>
          )
        }
      >
        <div className="space-y-4">
          {/* Actionable Error Banner */}
          {browserError && (
            <VscCard
              className="border-danger/40 bg-danger-subtle p-3 text-xs text-danger space-y-2"
              data-testid="github-browser-error"
              role="alert"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-semibold">
                    {browserError.code ? `GitHub Notice (${browserError.code})` : 'GitHub Error'}
                  </div>
                  <p className="text-content-primary leading-relaxed">{browserError.message}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {browserError.ssoUrl && (
                  <a
                    href={browserError.ssoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-[4px] border border-accent bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg hover:bg-accent-hover"
                    data-testid="github-sso-authorize-link"
                  >
                    <span>Authorize SAML SSO on GitHub</span>
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                )}
                {browserError.needsReconnect && activeAuth?.mode === 'pat' && (
                  <VscButton
                    variant="primary"
                    size="xs"
                    onClick={() => setShowAuthSwitch(true)}
                    data-testid="github-update-token-btn"
                  >
                    Update Access Token
                  </VscButton>
                )}
                {browserError.needsReconnect && authUser && activeAuth?.mode !== 'pat' && (
                  <VscButton
                    variant="primary"
                    size="xs"
                    onClick={() => void handleReconnectGitHubApp()}
                    data-testid="github-reconnect-btn"
                  >
                    Reconnect GitHub App
                  </VscButton>
                )}
                {browserError.code === 'INSTALLATION_EXPIRED' && appConfig.installUrl && (
                  <a
                    href={appConfig.installUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-[4px] border border-stroke-strong bg-surface-raised px-2.5 py-1 text-[11px] font-medium text-content-primary hover:bg-surface-hover"
                  >
                    <span>Manage App Installation</span>
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                )}
                {activeAuth && (
                  <VscButton
                    variant="secondary"
                    size="xs"
                    onClick={() => void loadRepositoriesPage(activeAuth, page, { bypassCache: true })}
                    icon={<RefreshCw className="h-3 w-3" aria-hidden />}
                    data-testid="github-retry-repos-btn"
                  >
                    Retry
                  </VscButton>
                )}
              </div>
            </VscCard>
          )}

          {/* SAML SSO Partial Results Warning */}
          {ssoWarning?.partialResults && (
            <VscCard
              className="border-warning/40 bg-warning-subtle/40 p-2.5 text-[11px] text-content-primary flex flex-wrap items-center justify-between gap-2"
              data-testid="github-sso-partial-warning"
            >
              <span className="flex items-center gap-2">
                <ShieldAlert className="h-3.5 w-3.5 text-warning shrink-0" aria-hidden />
                <span>
                  Some organization repositories are hidden until you authorize SAML SSO for those
                  organizations.
                </span>
              </span>
              {ssoWarning.authorizationUrl && (
                <a
                  href={ssoWarning.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                >
                  <span>Authorize SSO</span>
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              )}
            </VscCard>
          )}

          {/* Authentication Panel (when disconnected or switching auth method) */}
          {(!viewer || showAuthSwitch) && (
            <div className="space-y-3" data-testid="github-auth-panel">
              {onSwitchToPublicUrlImport && (
                <VscCard className="p-3 bg-accent-subtle border-accent/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-content-primary">
                    Importing a public repository? No GitHub login or token is needed.
                  </span>
                  <VscButton
                    variant="primary"
                    size="xs"
                    onClick={() => {
                      onClose();
                      onSwitchToPublicUrlImport();
                    }}
                    data-testid="github-browser-switch-public-url"
                  >
                    Import Public URL Instead
                  </VscButton>
                </VscCard>
              )}

              {/* GitHub App Connection Card */}
              <VscCard className="p-4 bg-surface-base space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-xs text-content-primary">
                    <Github className="h-4 w-4 text-accent" aria-hidden />
                    <span>GitHub App Authorization (Recommended)</span>
                  </div>
                  {githubAppStatus?.isConnected && (
                    <VscBadge tone={githubAppStatus.isExpired ? 'warning' : 'success'}>
                      {githubAppStatus.isExpired
                        ? `Expired (@${githubAppStatus.githubUsername || 'user'})`
                        : `Connected (@${githubAppStatus.githubUsername || 'user'})`}
                    </VscBadge>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed text-content-secondary">
                  {authUser
                    ? 'Connect GB Coder GitHub App with PKCE OAuth and server-encrypted token rotation. Access tokens never reach the browser.'
                    : 'Sign in with GitHub in the header to enable PAT-less GitHub App authorization, or enter a scoped Personal Access Token below.'}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <VscButton
                    variant="primary"
                    size="sm"
                    loading={isConnecting}
                    disabled={!authUser}
                    onClick={() => void handleConnectGitHubApp()}
                    icon={<Github className="h-3.5 w-3.5" aria-hidden />}
                    data-testid="github-app-connect-btn"
                  >
                    {githubAppStatus?.isConnected && !githubAppStatus.isExpired
                      ? 'Use GitHub App Session'
                      : githubAppStatus?.isConnected
                        ? 'Reconnect GitHub App'
                        : 'Connect GitHub App'}
                  </VscButton>
                  {appConfig.installUrl && (
                    <a
                      href={appConfig.installUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                    >
                      <span>Configure Repository Access</span>
                      <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  )}
                  {viewer && showAuthSwitch && (
                    <VscButton variant="ghost" size="sm" onClick={() => setShowAuthSwitch(false)}>
                      Back to Repositories
                    </VscButton>
                  )}
                </div>
              </VscCard>

              {/* PAT Connection Form */}
              <VscCard className="p-4 bg-surface-base space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-content-primary">
                    Personal Access Token (Direct Browser Mode)
                  </span>
                  <a
                    href={TOKEN_CREATION_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                  >
                    <span>Generate Scoped Token</span>
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                </div>
                <p className="text-[11px] text-content-secondary leading-relaxed">
                  Use a fine-grained token with Contents (Read) and Metadata (Read), or a classic
                  token with <code className="font-mono text-accent">repo</code> scope. Stored in
                  session memory by default, or AES-GCM encrypted locally if remembered.
                </p>

                <form onSubmit={handleConnectPat} className="space-y-3">
                  <VscInput
                    id="github-browser-token-input"
                    label="Personal Access Token"
                    type={revealToken ? 'text' : 'password'}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="ghp_... or github_pat_..."
                    data-testid="github-token-input"
                    className="font-mono"
                    trailingElement={
                      <button
                        type="button"
                        onClick={() => setRevealToken((v) => !v)}
                        aria-label={revealToken ? 'Hide token' : 'Show token'}
                        className="text-content-muted hover:text-content-primary"
                      >
                        {revealToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    }
                  />

                  <label className="flex items-center gap-2 text-[11px] text-content-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rememberToken}
                      onChange={(e) => setRememberToken(e.target.checked)}
                      className="rounded border-stroke-subtle accent-accent"
                    />
                    <span>
                      Remember on this device (
                      {isEncryptionAvailable() ? 'AES-GCM encrypted' : 'Local storage'})
                    </span>
                  </label>

                  <VscButton
                    type="submit"
                    variant="secondary"
                    size="sm"
                    loading={isConnecting}
                    disabled={!tokenInput.trim()}
                    data-testid="github-connect-btn"
                  >
                    Connect with Token
                  </VscButton>
                </form>
              </VscCard>
            </div>
          )}

          {/* Connected Browser View */}
          {viewer && activeAuth && !showAuthSwitch && (
            <div className="space-y-3.5">
              {/* Account Ribbon */}
              <VscCard className="p-3 bg-surface-base flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={viewer.avatarUrl}
                    alt={viewer.login}
                    className="h-8 w-8 rounded-full border border-stroke-strong shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-content-primary truncate">
                        {viewer.name || viewer.login}
                      </span>
                      <span className="text-[11px] font-mono text-content-muted">
                        @{viewer.login}
                      </span>
                      <VscBadge tone="accent">
                        {activeAuth.mode === 'github-app' ? 'GitHub App' : 'Access Token'}
                      </VscBadge>
                      {installations.length > 0 && (
                        <VscBadge tone="neutral">
                          {installations.length} install{installations.length === 1 ? '' : 's'}
                        </VscBadge>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <VscButton
                    variant="ghost"
                    size="xs"
                    loading={isRefreshingSession}
                    onClick={() => void handleRefreshSession()}
                    icon={<RefreshCw className="h-3 w-3" aria-hidden />}
                    data-testid="github-refresh-session-btn"
                  >
                    Refresh
                  </VscButton>
                  <VscButton
                    variant="ghost"
                    size="xs"
                    onClick={() => setShowAuthSwitch(true)}
                    data-testid="github-switch-auth-btn"
                  >
                    Switch Auth
                  </VscButton>
                  <VscButton
                    variant="ghost"
                    size="xs"
                    onClick={() => void handleDisconnect()}
                    data-testid="github-disconnect-btn"
                  >
                    Disconnect
                  </VscButton>
                </div>
              </VscCard>

              {/* Search, Visibility, Organization & Sort Controls */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12 items-end">
                <div className="sm:col-span-5">
                  <VscInput
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter by name, owner, language..."
                    aria-label="Search repositories"
                    leadingIcon={<Search className="h-3.5 w-3.5" />}
                    data-testid="github-repo-search-input"
                  />
                </div>
                <div className="sm:col-span-2">
                  <VscSelect
                    ariaLabel="Visibility filter"
                    testId="github-visibility-filter"
                    value={visibilityFilter}
                    onChange={(val) => setVisibilityFilter(val as RepoVisibilityFilter)}
                    options={[
                      { value: 'all', label: 'All Visibility' },
                      { value: 'public', label: 'Public Only' },
                      { value: 'private', label: 'Private Only' },
                    ]}
                  />
                </div>
                <div className="sm:col-span-3">
                  <VscSelect
                    ariaLabel="Organization filter"
                    testId="github-org-filter"
                    value={orgFilter}
                    onChange={(val) => setOrgFilter(val)}
                    options={organizationOptions}
                  />
                </div>
                <div className="sm:col-span-2">
                  <VscSelect
                    ariaLabel="Sort repositories"
                    testId="github-sort-select"
                    value={sortField}
                    onChange={(val) => setSortField(val as RepoSortField)}
                    options={[
                      { value: 'updated', label: 'Updated' },
                      { value: 'pushed', label: 'Pushed' },
                      { value: 'full_name', label: 'Name (A-Z)' },
                      { value: 'created', label: 'Created' },
                    ]}
                  />
                </div>
              </div>

              {/* Repository List */}
              <div
                className="rounded-[6px] border border-stroke-subtle bg-surface-base overflow-hidden max-h-60 overflow-y-auto divide-y divide-stroke-subtle"
                data-testid="github-repo-list"
              >
                {isLoadingRepos ? (
                  <div
                    className="flex items-center justify-center gap-2 py-10 text-xs text-content-muted"
                    data-testid="github-repo-loading"
                  >
                    <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
                    <span>Loading authorized repositories...</span>
                  </div>
                ) : filteredRepos.length === 0 ? (
                  <div className="py-2">
                    <VscEmptyState
                      icon={<FolderGit2 className="h-5 w-5" />}
                      title="No repositories found"
                      description={
                        searchQuery || visibilityFilter !== 'all' || orgFilter !== 'all'
                          ? 'Try clearing your search or filter selections.'
                          : 'No repositories are accessible with the current authorization.'
                      }
                      action={
                        searchQuery || visibilityFilter !== 'all' || orgFilter !== 'all' ? (
                          <VscButton
                            variant="secondary"
                            size="xs"
                            onClick={() => {
                              setSearchQuery('');
                              setVisibilityFilter('all');
                              setOrgFilter('all');
                            }}
                          >
                            Reset Filters
                          </VscButton>
                        ) : undefined
                      }
                    />
                  </div>
                ) : (
                  filteredRepos.map((r) => {
                    const isSelected = selectedRepo?.id === r.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => void handleSelectRepo(r)}
                        data-testid={`github-repo-item-${r.name}`}
                        className={`w-full flex items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                          isSelected
                            ? 'bg-accent-subtle ring-1 ring-inset ring-accent'
                            : 'hover:bg-surface-hover'
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-xs text-content-primary truncate">
                              {r.fullName}
                            </span>
                            <VscBadge tone={r.private ? 'warning' : 'neutral'}>
                              {r.private ? (
                                <>
                                  <Lock className="h-2.5 w-2.5" aria-hidden />
                                  <span>Private</span>
                                </>
                              ) : (
                                <>
                                  <Globe className="h-2.5 w-2.5" aria-hidden />
                                  <span>Public</span>
                                </>
                              )}
                            </VscBadge>
                            {r.language && <VscBadge tone="neutral">{r.language}</VscBadge>}
                            {!r.canPush && <VscBadge tone="neutral">Read-only</VscBadge>}
                          </div>

                          {r.description && (
                            <p className="text-[11px] text-content-secondary truncate">
                              {r.description}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-content-muted">
                            <span>Owner: {r.owner}</span>
                            <span className="inline-flex items-center gap-1 font-mono">
                              <GitBranch className="h-3 w-3" aria-hidden />
                              {r.defaultBranch}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" aria-hidden />
                              Updated {formatUpdatedDate(r.updatedAt)}
                            </span>
                          </div>
                        </div>
                        {isSelected && <Check className="h-4 w-4 text-accent shrink-0 mt-1" />}
                      </button>
                    );
                  })
                )}
              </div>

              {/* Pagination Controls */}
              <div className="flex items-center justify-between gap-2 text-[11px] text-content-muted">
                <span>
                  Showing {filteredRepos.length} of {repos.length} repositories on page {page}
                  {lastPage ? ` of ${lastPage}` : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  <VscButton
                    variant="secondary"
                    size="xs"
                    disabled={!hasPrevPage || isLoadingRepos}
                    onClick={() => activeAuth && void loadRepositoriesPage(activeAuth, page - 1)}
                    icon={<ChevronLeft className="h-3 w-3" aria-hidden />}
                    data-testid="github-page-prev"
                  >
                    Prev
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="xs"
                    disabled={!hasNextPage || isLoadingRepos}
                    onClick={() => activeAuth && void loadRepositoriesPage(activeAuth, page + 1)}
                    data-testid="github-page-next"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-3 w-3" aria-hidden />
                  </VscButton>
                </div>
              </div>

              {/* Selected Repository Import Configuration */}
              {selectedRepo && (
                <VscCard className="p-4 bg-surface-base space-y-3" data-testid="github-import-config">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-content-primary">
                      Import Settings: {selectedRepo.fullName}
                    </span>
                    {isLoadingRefs && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-content-muted">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                        Loading refs...
                      </span>
                    )}
                  </div>

                  {/* Ref Kind Tabs: Branch / Tag / Commit SHA */}
                  <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Reference type">
                    {(
                      [
                        { id: 'branch', label: 'Branch', icon: GitBranch },
                        { id: 'tag', label: 'Tag', icon: Tag },
                        { id: 'commit', label: 'Commit SHA', icon: GitCommit },
                      ] as const
                    ).map(({ id, label, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={refKind === id}
                        onClick={() => {
                          setRefKind(id);
                          if (id === 'branch') {
                            setSelectedRef(branches[0] || selectedRepo.defaultBranch || 'main');
                          } else if (id === 'tag') {
                            setSelectedRef(tags[0] || '');
                          }
                        }}
                        data-testid={`github-ref-tab-${id}`}
                        className={`inline-flex items-center gap-1 rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          refKind === id
                            ? 'border-accent bg-accent-subtle text-accent'
                            : 'border-stroke-subtle bg-surface-canvas text-content-secondary hover:bg-surface-hover'
                        }`}
                      >
                        <Icon className="h-3 w-3" aria-hidden />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {refKind === 'branch' && (
                      <VscSelect
                        id="github-branch-select"
                        label="Branch"
                        ariaLabel="Branch"
                        testId="github-branch-select"
                        value={selectedRef}
                        disabled={isLoadingRefs || isImporting}
                        onChange={(val) => setSelectedRef(val)}
                        options={(branches.length > 0 ? branches : [selectedRepo.defaultBranch]).map(
                          (b) => ({
                            value: b,
                            label: b === selectedRepo.defaultBranch ? `${b} (default)` : b,
                          }),
                        )}
                      />
                    )}

                    {refKind === 'tag' &&
                      (tags.length > 0 ? (
                        <VscSelect
                          id="github-tag-select"
                          label="Tag"
                          ariaLabel="Tag"
                          testId="github-tag-select"
                          value={selectedRef}
                          disabled={isLoadingRefs || isImporting}
                          onChange={(val) => setSelectedRef(val)}
                          options={tags.map((t) => ({ value: t, label: t }))}
                        />
                      ) : (
                        <VscInput
                          id="github-tag-input"
                          label="Tag name"
                          value={selectedRef}
                          disabled={isImporting}
                          onChange={(e) => setSelectedRef(e.target.value)}
                          placeholder="e.g. v1.0.0"
                          data-testid="github-tag-input"
                        />
                      ))}

                    {refKind === 'commit' && (
                      <VscInput
                        id="github-commit-input"
                        label="Commit SHA"
                        value={commitShaInput}
                        disabled={isImporting}
                        onChange={(e) => setCommitShaInput(e.target.value)}
                        placeholder="7 to 40 hex characters"
                        className="font-mono"
                        data-testid="github-commit-input"
                      />
                    )}

                    <VscInput
                      id="github-subdir-input"
                      label="Subdirectory (optional, for monorepos)"
                      value={subdirectory}
                      disabled={isImporting}
                      onChange={(e) => setSubdirectory(e.target.value)}
                      placeholder="e.g. apps/web"
                      data-testid="github-subdir-input"
                    />
                  </div>

                  {/* Import Mode: Source Snapshot vs Git Clone */}
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-content-secondary">
                      Import Mode
                    </span>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setImportMode('snapshot')}
                        data-testid="github-mode-snapshot"
                        className={`flex items-start gap-2 rounded-[4px] border p-2.5 text-left transition-colors ${
                          importMode === 'snapshot'
                            ? 'border-accent bg-accent-subtle text-content-primary'
                            : 'border-stroke-subtle bg-surface-canvas text-content-secondary hover:bg-surface-hover'
                        }`}
                      >
                        <FolderDown className="mt-0.5 h-3.5 w-3.5 text-accent shrink-0" aria-hidden />
                        <div>
                          <div className="text-[11.5px] font-semibold text-content-primary">
                            Source Snapshot
                          </div>
                          <div className="text-[10.5px] text-content-muted">
                            Fast snapshot at branch, tag, commit, or subdirectory.
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={!canCloneMode}
                        onClick={() => canCloneMode && setImportMode('clone')}
                        data-testid="github-mode-clone"
                        className={`flex items-start gap-2 rounded-[4px] border p-2.5 text-left transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                          importMode === 'clone'
                            ? 'border-accent bg-accent-subtle text-content-primary'
                            : 'border-stroke-subtle bg-surface-canvas text-content-secondary hover:bg-surface-hover'
                        }`}
                      >
                        <GitBranch className="mt-0.5 h-3.5 w-3.5 text-accent shrink-0" aria-hidden />
                        <div>
                          <div className="text-[11.5px] font-semibold text-content-primary">
                            Git Clone (Remote Tracking)
                          </div>
                          <div className="text-[10.5px] text-content-muted">
                            {canCloneMode
                              ? 'Initializes commit history and origin remote for push/pull.'
                              : 'Requires root branch import (no tag, commit, or subdirectory).'}
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Duplicate Local Project Guard */}
                  {matchingExistingProject && (
                    <VscCard
                      className="p-3 border-warning/40 bg-warning-subtle/30 space-y-2"
                      data-testid="github-duplicate-project-notice"
                    >
                      <div className="flex items-start gap-2 text-xs">
                        <AlertTriangle className="mt-0.5 h-4 w-4 text-warning shrink-0" aria-hidden />
                        <div className="space-y-0.5">
                          <div className="font-semibold text-content-primary">
                            Matching local project exists: {matchingExistingProject.name}
                          </div>
                          <p className="text-[11px] text-content-secondary">
                            Open your existing workspace to preserve local edits, or create a
                            separate fresh copy.
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        <VscButton
                          variant="secondary"
                          size="xs"
                          onClick={() => setAllowDuplicateCopy(true)}
                          data-testid="github-allow-fresh-copy-btn"
                        >
                          Import Fresh Copy
                        </VscButton>
                        <VscButton
                          variant="primary"
                          size="xs"
                          onClick={() => {
                            if (onOpenExistingProject) {
                              onOpenExistingProject(matchingExistingProject);
                            } else {
                              onImportSuccess?.(
                                matchingExistingProject.id,
                                matchingExistingProject.editorStyle,
                              );
                            }
                            onClose();
                          }}
                          data-testid="github-open-existing-btn"
                        >
                          Open Existing Project
                        </VscButton>
                      </div>
                    </VscCard>
                  )}

                  {/* Storage Destination (Local Private by Default) */}
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-content-secondary">
                      Storage Destination (Private by default)
                    </span>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label
                        className={`flex items-start gap-2 rounded-[4px] border p-2.5 cursor-pointer transition-colors ${
                          importDestination === 'local'
                            ? 'border-accent bg-accent-subtle'
                            : 'border-stroke-subtle bg-surface-canvas hover:bg-surface-hover'
                        }`}
                      >
                        <input
                          type="radio"
                          name="destination"
                          value="local"
                          checked={importDestination === 'local'}
                          onChange={() => setImportDestination('local')}
                          className="mt-0.5 accent-accent"
                        />
                        <div>
                          <div className="flex items-center gap-1.5 font-semibold text-content-primary text-[11.5px]">
                            <HardDrive className="h-3.5 w-3.5 text-accent" aria-hidden />
                            <span>Local Project Only</span>
                          </div>
                          <div className="text-[10.5px] text-content-muted mt-0.5">
                            Stored exclusively in this browser&apos;s IndexedDB. Never uploaded.
                          </div>
                        </div>
                      </label>

                      <label
                        className={`flex items-start gap-2 rounded-[4px] border p-2.5 cursor-pointer transition-colors ${
                          !authUser
                            ? 'opacity-50 cursor-not-allowed border-stroke-subtle bg-surface-canvas'
                            : importDestination === 'cloud'
                              ? 'border-accent bg-accent-subtle'
                              : 'border-stroke-subtle bg-surface-canvas hover:bg-surface-hover'
                        }`}
                      >
                        <input
                          type="radio"
                          name="destination"
                          value="cloud"
                          disabled={!authUser}
                          checked={importDestination === 'cloud'}
                          onChange={() => setImportDestination('cloud')}
                          className="mt-0.5 accent-accent"
                        />
                        <div>
                          <div className="flex items-center gap-1.5 font-semibold text-content-primary text-[11.5px]">
                            <Cloud className="h-3.5 w-3.5 text-accent" aria-hidden />
                            <span>Private Cloud Backup (Opt-In)</span>
                          </div>
                          <div className="text-[10.5px] text-content-muted mt-0.5">
                            {authUser
                              ? 'Optional private Supabase backup under your account RLS.'
                              : 'Sign in with GitHub to enable optional private cloud backup.'}
                          </div>
                        </div>
                      </label>
                    </div>
                  </div>
                </VscCard>
              )}

              {/* Import Progress */}
              {isImporting && progress && (
                <VscCard className="p-3 bg-surface-base space-y-2" data-testid="github-import-progress">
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
                      className="h-full bg-accent transition-all duration-150"
                      style={{ width: `${Math.max(8, progress.percent ?? 20)}%` }}
                    />
                  </div>
                </VscCard>
              )}
            </div>
          )}
        </div>
      </VscDialog>

      {pendingImportResult && (
        <RepositoryTrustDialog
          isOpen={showTrustDialog}
          onClose={() => {
            if (!isFinalizing) {
              setShowTrustDialog(false);
              setPendingImportResult(null);
            }
          }}
          repository={{
            fullName: pendingImportResult.repoInfo.fullName,
            url: pendingImportResult.repoInfo.canonicalRepoUrl,
            ref: pendingImportResult.repoInfo.selectedRef,
            commitSha: pendingImportResult.repoInfo.commitSha,
            subdirectory: pendingImportResult.repoInfo.subdirectory || undefined,
            isPrivate: pendingImportResult.repoInfo.isPrivate,
            importKind: pendingImportResult.importKind,
          }}
          frameworkLabel={trustFrameworkLabel}
          runtimeSupport={pendingImportResult.detection.framework?.runtimeSupport}
          commandInfo={pendingImportResult.commandInfo}
          lifecycleHooks={pendingImportResult.lifecycleHooks}
          warnings={pendingImportResult.warnings}
          isIncomplete={pendingImportResult.isIncomplete}
          missingFiles={pendingImportResult.missingFiles}
          mode="import"
          isSubmitting={isFinalizing}
          onImportOnly={() => void handleFinalizeTrustChoice('import_only')}
          onTrustAndRun={() => void handleFinalizeTrustChoice('trust_and_run')}
        />
      )}
    </>
  );
};

export default GitHubRepoBrowserModal;

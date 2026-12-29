import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense } from 'react';
import {
  Archive,
  ArrowRight,
  Cloud,
  FlaskConical,
  FolderDown,
  FolderGit2,
  FolderPlus,
  Github,
  HardDrive,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  ProjectRecord,
  renameProject,
  duplicateProject,
  readProjectFiles,
  validateProjectName,
  getProject,
  restoreProject,
} from '../../services/projects/projectDatabase';
import type { CloudProjectRecord } from '../../services/projects/cloudProjectService';
import type { MultiFileProject, ProjectFile } from '../../types/files';
import toast from 'react-hot-toast';
import { VscBadge, VscButton, VscCard, VscEmptyState, VscSelect } from '../ui/vscPrimitives';
import { lazyWithRecovery } from '../../utils/loadChunk';
import { useAuth } from '../../features/auth/useAuth';
const GitHubRepoBrowserModal = lazyWithRecovery(
  () => import('../github/GitHubRepoBrowserModal'),
  'GitHub repository browser',
);
const GitHubCreateRepoModal = lazyWithRecovery(
  () => import('../github/GitHubCreateRepoModal'),
  'Create GitHub repository',
);
import DashboardShell from './DashboardShell';
import { CloudProjectCardItem, LocalProjectCardItem } from './ProjectCardItem';
import { useCollections } from '../../hooks/useCollections';
import {
  FEATURED_WEBSITE_SHORTCUTS,
  POPULAR_STARTER_SHORTCUTS,
  renderProjectTypeIcon,
  renderStarterIcon,
  type FrameworkStarterSpec,
} from './dashboardTemplatesSummary';
import type { DashboardSection } from '../../utils/appRoutes';
import type { CodeTemplate } from '../../services/templates/unifiedTemplateRegistry';

const BackupRestoreModal = React.lazy(() => import('./BackupRestoreModal'));
const DashboardTemplatesView = React.lazy(() => import('./DashboardTemplatesView'));
const DashboardCollectionsView = React.lazy(() => import('./DashboardCollectionsView'));
const DashboardSettingsView = React.lazy(() => import('./DashboardSettingsView'));
const ProjectCollectionsDialog = React.lazy(() =>
  import('./CollectionModals').then((m) => ({ default: m.ProjectCollectionsDialog })),
);
const DocumentationPage = React.lazy(() => import('../pages/DocumentationPage'));
const ProjectFileRecoveryModal = lazyWithRecovery(
  () => import('../recovery/ProjectFileRecoveryModal'),
  'Project file recovery',
);

const VIEW_MODE_STORAGE_KEY = 'gbcoder_projects_view_mode';
const SORT_STORAGE_KEY = 'gbcoder_projects_sort';

type SortOption = 'lastOpened' | 'name-asc' | 'name-desc' | 'created-desc' | 'created-asc';
type ViewMode = 'grid' | 'list';

interface ProjectDashboardProps {
  projects: ProjectRecord[];
  /** Distinguishes "still reading the database" from "there is nothing there". */
  isLoading: boolean;
  activeSection?: DashboardSection;
  activeCollectionId?: string | null;
  publicCollectionSlug?: string | null;
  invalidCollectionRawId?: string | null;
  onNavigateSection?: (section: DashboardSection) => void;
  onSelectCollection?: (collectionId: string) => void;
  onBackToCollections?: () => void;
  onOpenPublicCollection?: (slug: string) => void;
  onCreate: (starter?: FrameworkStarterSpec) => void;
  onCreateFromWebsiteTemplate?: (template: CodeTemplate) => void;
  onCreateFromWebsiteTemplateId?: (templateId: string) => void;
  onOpenTemplatesModal?: () => void;
  onImportPublicGitHub?: () => void;
  onOpen: (project: ProjectRecord) => void;
  onDelete: (project: ProjectRecord) => void;
  /** Import straight from here, which also creates a project. */
  onImport: () => void;
  /** Notifies parent when projects are restored or updated */
  onProjectsChanged?: () => void;
  /** Starts an isolated, disposable in-memory guest session (Issue #91). */
  onStartGuestSession?: () => void;
}

const ProjectDashboard: React.FC<ProjectDashboardProps> = ({
  projects,
  isLoading,
  activeSection = 'home',
  activeCollectionId = null,
  publicCollectionSlug = null,
  invalidCollectionRawId = null,
  onNavigateSection,
  onSelectCollection,
  onBackToCollections,
  onOpenPublicCollection,
  onCreate,
  onCreateFromWebsiteTemplate,
  onCreateFromWebsiteTemplateId,
  onOpenTemplatesModal,
  onImportPublicGitHub,
  onOpen,
  onDelete,
  onImport,
  onProjectsChanged,
  onStartGuestSession,
}) => {
  const { user: authUser, signInWithGitHub } = useAuth();
  const {
    collections,
    membershipsByCollection,
    collectionsByProject,
    isLoading: isCollectionsLoading,
    error: collectionsLoadError,
    refreshCollections,
  } = useCollections();

  const [internalSection, setInternalSection] = useState<DashboardSection>(activeSection);
  const [internalCollectionId, setInternalCollectionId] = useState<string | null>(activeCollectionId);
  const [internalPublicSlug, setInternalPublicSlug] = useState<string | null>(publicCollectionSlug);
  const currentSection = onNavigateSection ? activeSection : internalSection;
  const currentCollectionId = onSelectCollection ? activeCollectionId : internalCollectionId;
  const currentPublicSlug = onOpenPublicCollection ? publicCollectionSlug : internalPublicSlug;

  const navigateSection = useCallback(
    (next: DashboardSection) => {
      if (onNavigateSection) {
        onNavigateSection(next);
      } else {
        setInternalCollectionId(null);
        setInternalPublicSlug(null);
        setInternalSection(next);
      }
    },
    [onNavigateSection],
  );

  const handleSelectCollection = useCallback(
    (collectionId: string) => {
      if (onSelectCollection) {
        onSelectCollection(collectionId);
      } else {
        setInternalSection('collections');
        setInternalPublicSlug(null);
        setInternalCollectionId(collectionId);
      }
    },
    [onSelectCollection],
  );

  const handleBackToCollections = useCallback(() => {
    if (onBackToCollections) {
      onBackToCollections();
    } else {
      setInternalSection('collections');
      setInternalPublicSlug(null);
      setInternalCollectionId(null);
    }
  }, [onBackToCollections]);

  const handleOpenPublicCollection = useCallback(
    (slug: string) => {
      if (onOpenPublicCollection) {
        onOpenPublicCollection(slug);
      } else {
        setInternalSection('collections');
        setInternalCollectionId(null);
        setInternalPublicSlug(slug);
      }
    },
    [onOpenPublicCollection],
  );

  const [projectForCollections, setProjectForCollections] = useState<ProjectRecord | null>(null);
  const [isSavingProjectCollections, setIsSavingProjectCollections] = useState(false);

  // Storage Tab: 'local' | 'cloud'
  const [activeTab, setActiveTab] = useState<'local' | 'cloud'>('local');

  // Cloud projects state
  const [cloudProjects, setCloudProjects] = useState<CloudProjectRecord[]>([]);
  const [isLoadingCloud, setIsLoadingCloud] = useState(false);
  const [savingToCloudId, setSavingToCloudId] = useState<string | null>(null);
  const [openingCloudId, setOpeningCloudId] = useState<string | null>(null);
  const [pendingDeleteCloudId, setPendingDeleteCloudId] = useState<string | null>(null);
  const [isDeletingCloud, setIsDeletingCloud] = useState(false);

  // GitHub integration modals
  const [showGitHubBrowser, setShowGitHubBrowser] = useState(false);
  const [showGitHubCreate, setShowGitHubCreate] = useState(false);
  const [recoveryTarget, setRecoveryTarget] = useState<{
    project: ProjectRecord;
    files: ProjectFile[];
  } | null>(null);

  // Consume GitHub App OAuth callback parameters cleanly without leaving tokens/state in URL
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !window.location.search ||
      !/github_app|installation_id|setup_action/.test(window.location.search)
    ) {
      return;
    }
    let cancelled = false;
    void import('../../services/git/gitGitHubAppService').then(
      async ({ consumeGitHubAppCallbackParams, getGitHubAppStatus }) => {
        if (cancelled) return;
        const callbackResult = consumeGitHubAppCallbackParams();
        if (!callbackResult) return;
        if (callbackResult.error) {
          toast.error(`GitHub App authorization failed: ${callbackResult.error}`);
          return;
        }
        if (callbackResult.connected) {
          const status = await getGitHubAppStatus();
          if (!cancelled && status.isConnected) {
            toast.success(
              `GitHub App connected${callbackResult.githubUser ? ` (@${callbackResult.githubUser})` : ''}.`,
            );
            setShowGitHubBrowser(true);
          }
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Search, Filter, Sort & View preferences (persisted)
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'plain' | 'react' | 'vue'>('all');
  const [sortOption, setSortOption] = useState<SortOption>(() => {
    try {
      const saved = window.localStorage.getItem(SORT_STORAGE_KEY);
      if (
        saved === 'lastOpened' ||
        saved === 'name-asc' ||
        saved === 'name-desc' ||
        saved === 'created-desc' ||
        saved === 'created-asc'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage failures
    }
    return 'lastOpened';
  });
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
      if (saved === 'grid' || saved === 'list') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'grid';
  });

  const handleSetViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore
    }
  };

  const handleSetSortOption = (next: SortOption) => {
    setSortOption(next);
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
  };

  const legacyPlainProjects = useMemo(
    () => projects.filter((r) => r.editorStyle === 'plain'),
    [projects],
  );

  // Inline rename state
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Inline delete state
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Duplicating & Exporting state
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);

  // Backup/Restore state
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [backupTab, setBackupTab] = useState<'backup' | 'restore'>('backup');

  // Fetch cloud projects when signed in
  const refreshCloudProjects = useCallback(async () => {
    if (!authUser) {
      setCloudProjects([]);
      return;
    }
    setIsLoadingCloud(true);
    try {
      const { listCloudProjects } = await import('../../services/projects/cloudProjectService');
      const list = await listCloudProjects();
      setCloudProjects(list);
    } catch (err) {
      console.warn('[ProjectDashboard] Cloud projects fetch notice:', err);
    } finally {
      setIsLoadingCloud(false);
    }
  }, [authUser]);

  useEffect(() => {
    if (authUser) {
      void refreshCloudProjects();
    }
  }, [authUser, refreshCloudProjects]);

  useEffect(() => {
    const handleProjectsUpdated = () => {
      onProjectsChanged?.();
      void refreshCloudProjects();
    };
    window.addEventListener('gb-coder:projects-updated', handleProjectsUpdated);
    return () => window.removeEventListener('gb-coder:projects-updated', handleProjectsUpdated);
  }, [onProjectsChanged, refreshCloudProjects]);

  useEffect(() => {
    if (editingProjectId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingProjectId]);

  const filteredLocalProjects = useMemo(() => {
    let result = [...projects];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((p) => p.name.toLowerCase().includes(q));
    }

    if (typeFilter !== 'all') {
      result = result.filter((p) => (p.projectType || 'plain') === typeFilter);
    }

    result.sort((a, b) => {
      switch (sortOption) {
        case 'name-asc':
          return a.name.localeCompare(b.name);
        case 'name-desc':
          return b.name.localeCompare(a.name);
        case 'created-desc':
          return b.createdAt - a.createdAt;
        case 'created-asc':
          return a.createdAt - b.createdAt;
        case 'lastOpened':
        default:
          return b.lastOpenedAt - a.lastOpenedAt;
      }
    });

    return result;
  }, [projects, searchQuery, typeFilter, sortOption]);

  const recentLocalProjects = useMemo(
    () => [...projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, 6),
    [projects],
  );

  const recentCloudProjects = useMemo(
    () =>
      [...cloudProjects]
        .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
        .slice(0, 6),
    [cloudProjects],
  );

  const filteredCloudProjects = useMemo(() => {
    let result = [...cloudProjects];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((p) => p.name.toLowerCase().includes(q));
    }

    if (typeFilter !== 'all') {
      result = result.filter((p) => (p.project_type || 'plain') === typeFilter);
    }

    result.sort((a, b) => {
      switch (sortOption) {
        case 'name-asc':
          return a.name.localeCompare(b.name);
        case 'name-desc':
          return b.name.localeCompare(a.name);
        case 'created-desc':
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        case 'created-asc':
          return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        case 'lastOpened':
        default:
          return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
      }
    });

    return result;
  }, [cloudProjects, searchQuery, typeFilter, sortOption]);

  const hasActiveFilters = searchQuery.trim().length > 0 || typeFilter !== 'all';

  const clearFilters = () => {
    setSearchQuery('');
    setTypeFilter('all');
  };

  // Safe Rename
  const handleStartRename = (
    project: ProjectRecord,
    e: React.MouseEvent | React.KeyboardEvent,
  ) => {
    e.stopPropagation();
    setEditingProjectId(project.id);
    setEditName(project.name);
  };

  const handleSaveRename = async (project: ProjectRecord) => {
    const validation = validateProjectName(editName, projects, project.id);
    if (!validation.valid) {
      toast.error(validation.error || 'Invalid project name');
      return;
    }

    const trimmed = editName.trim();
    if (trimmed === project.name) {
      setEditingProjectId(null);
      return;
    }

    setIsRenaming(true);
    try {
      const updated = await renameProject(project.id, trimmed);
      if (updated) {
        toast.success(`Renamed to "${trimmed}"`);
        setEditingProjectId(null);
        onProjectsChanged?.();
      } else {
        toast.error('Failed to update project name.');
      }
    } catch {
      toast.error('Could not rename project.');
    } finally {
      setIsRenaming(false);
    }
  };

  const handleDuplicate = async (project: ProjectRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    setBusyProjectId(project.id);
    try {
      const copy = await duplicateProject(project.id);
      if (copy) {
        toast.success(`Duplicated "${copy.name}".`);
        onProjectsChanged?.();
      } else {
        toast.error('Failed to duplicate project.');
      }
    } catch {
      toast.error('Error duplicating project.');
    } finally {
      setBusyProjectId(null);
    }
  };

  const handleExportZip = async (project: ProjectRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    setBusyProjectId(project.id);
    const toastId = toast.loading(`Exporting "${project.name}" as ZIP...`);
    try {
      const files = await readProjectFiles(project.id);
      const multiProject: MultiFileProject = {
        projectType: project.projectType || 'plain',
        entry: project.entry,
        files,
      };
      const { createZipBlob, downloadBlob, zipFilename } = await import(
        '../../services/projectArchiveService'
      );
      const blob = await createZipBlob(multiProject, { projectName: project.name });
      downloadBlob(blob, zipFilename(project.name));
      toast.success(`Exported "${project.name}.zip"`, { id: toastId });
    } catch (err) {
      toast.error((err as Error).message || 'Failed to export project.', { id: toastId });
    } finally {
      setBusyProjectId(null);
    }
  };

  const handleSaveToCloud = async (project: ProjectRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!authUser) {
      toast.error('Sign in with GitHub to save projects to private cloud storage.');
      return;
    }

    setSavingToCloudId(project.id);
    const toastId = toast.loading(`Saving "${project.name}" to private Supabase cloud...`);
    try {
      const [
        files,
        { getCloudProject, saveProjectToCloud, uploadLocalProjectToCloud },
      ] = await Promise.all([
        readProjectFiles(project.id),
        import('../../services/projects/cloudProjectService'),
      ]);
      const existingCloud =
        cloudProjects.find((cp) => cp.id === project.id) ||
        (await getCloudProject(project.id).catch(() => null));
      const attemptId = crypto.randomUUID().slice(0, 8);
      if (existingCloud) {
        const updated = await saveProjectToCloud(existingCloud.id, files, {
          expectedRevision: existingCloud.cloud_revision,
          name: project.name,
          attemptId,
          isPrivateRepo: Boolean(project.importSource?.isPrivate),
        });
        toast.success(
          `Updated "${project.name}" in Private Cloud (Rev ${updated.cloud_revision}).`,
          { id: toastId },
        );
      } else {
        await uploadLocalProjectToCloud(project, files);
        toast.success(`Saved "${project.name}" to Private Cloud Projects.`, { id: toastId });
      }
      void refreshCloudProjects();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save project to cloud.';
      toast.error(msg, { id: toastId });
    } finally {
      setSavingToCloudId(null);
    }
  };

  const handleConfirmDelete = async (project: ProjectRecord) => {
    setIsDeleting(true);
    try {
      await onDelete(project);
      setPendingDeleteId(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleOpenCloudProject = async (cloudProj: CloudProjectRecord) => {
    setOpeningCloudId(cloudProj.id);
    const toastId = toast.loading(`Downloading "${cloudProj.name}" from cloud storage...`);
    try {
      const { loadCloudProjectFiles } = await import('../../services/projects/cloudProjectService');
      const { files, entry } = await loadCloudProjectFiles(cloudProj.storage_path);
      const existing = await getProject(cloudProj.id);
      let recordToOpen: ProjectRecord;

      if (!existing) {
        const restored = await restoreProject(
          {
            id: cloudProj.id,
            name: cloudProj.name,
            createdAt: new Date(cloudProj.created_at).getTime(),
            lastOpenedAt: Date.now(),
            editorStyle: cloudProj.editor_style,
            projectType: cloudProj.project_type,
            entry: entry || cloudProj.entry || 'index.html',
            fileCount: files.length,
          },
          files,
        );
        if (!restored) throw new Error('Could not initialize local project workspace.');
        recordToOpen = restored;
      } else {
        recordToOpen = existing;
      }

      toast.dismiss(toastId);
      onOpen(recordToOpen);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to download cloud project.';
      toast.error(msg, { id: toastId });
    } finally {
      setOpeningCloudId(null);
    }
  };

  const handleConfirmDeleteCloud = async (cloudProj: CloudProjectRecord) => {
    setIsDeletingCloud(true);
    try {
      const { deleteCloudProject } = await import('../../services/projects/cloudProjectService');
      const ok = await deleteCloudProject(cloudProj.id, cloudProj.storage_path);
      if (ok) {
        toast.success(`Deleted "${cloudProj.name}" from Cloud.`);
        setPendingDeleteCloudId(null);
        void refreshCloudProjects();
      } else {
        toast.error('Failed to delete cloud project.');
      }
    } finally {
      setIsDeletingCloud(false);
    }
  };

  const handleExportCloudZip = async (cloudProj: CloudProjectRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    const toastId = toast.loading(`Exporting "${cloudProj.name}" as ZIP...`);
    try {
      const [
        { loadCloudProjectFiles },
        { createZipBlob, downloadBlob, zipFilename },
      ] = await Promise.all([
        import('../../services/projects/cloudProjectService'),
        import('../../services/projectArchiveService'),
      ]);
      const { files, entry } = await loadCloudProjectFiles(cloudProj.storage_path);
      const multiProject: MultiFileProject = {
        projectType: cloudProj.project_type || 'plain',
        entry: entry || cloudProj.entry || 'index.html',
        files,
      };
      const blob = await createZipBlob(multiProject, { projectName: cloudProj.name });
      downloadBlob(blob, zipFilename(cloudProj.name));
      toast.success(`Exported "${cloudProj.name}.zip"`, { id: toastId });
    } catch (err) {
      toast.error((err as Error).message || 'Failed to export cloud project.', { id: toastId });
    }
  };

  const renderLegacyMigrationBanner = () => {
    if (legacyPlainProjects.length === 0) return null;
    return (
      <div
        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-stroke-subtle bg-surface-base px-4 py-3 text-xs"
        data-testid="legacy-migration-banner"
      >
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-content-primary">
            {legacyPlainProjects.length} legacy Static Editor project
            {legacyPlainProjects.length === 1 ? '' : 's'} preserved
          </p>
          <p className="mt-0.5 text-[11px] text-content-secondary">
            Open any project to run it safely in the VS Code IDE, or export ZIP / JSON backups for
            Standalone Static Editor.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <VscButton
            variant="secondary"
            size="xs"
            onClick={() => {
              void (async () => {
                const target = legacyPlainProjects[0];
                const [targetFiles, { downloadPortableStaticEditorBackup }] = await Promise.all([
                  readProjectFiles(target.id),
                  import('../../services/projects/legacyProjectMigration'),
                ]);
                await downloadPortableStaticEditorBackup(target, targetFiles);
                toast.success(`Exported portable JSON backup for "${target.name}".`);
              })();
            }}
            data-testid="legacy-export-json-first"
          >
            Backup Latest JSON
          </VscButton>
          <VscButton
            variant="primary"
            size="xs"
            onClick={() => {
              void (async () => {
                const target = legacyPlainProjects[0];
                const [targetFiles, { downloadLegacyProjectZip }] = await Promise.all([
                  readProjectFiles(target.id),
                  import('../../services/projects/legacyProjectMigration'),
                ]);
                await downloadLegacyProjectZip(target, targetFiles);
                toast.success(`Exported ZIP for "${target.name}".`);
              })();
            }}
            data-testid="legacy-export-zip-first"
          >
            Export Latest ZIP
          </VscButton>
        </div>
      </div>
    );
  };

  const renderStorageTabs = () => (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => setActiveTab('local')}
        data-testid="tab-local-projects"
        className={`inline-flex items-center gap-2 rounded-[4px] border px-3 py-1.5 text-xs font-medium transition-colors ${
          activeTab === 'local'
            ? 'border-accent bg-accent-subtle text-accent'
            : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
        }`}
      >
        <HardDrive className="h-3.5 w-3.5" aria-hidden />
        <span>Local Projects ({projects.length})</span>
      </button>

      <button
        type="button"
        onClick={() => setActiveTab('cloud')}
        data-testid="tab-cloud-projects"
        className={`inline-flex items-center gap-2 rounded-[4px] border px-3 py-1.5 text-xs font-medium transition-colors ${
          activeTab === 'cloud'
            ? 'border-accent bg-accent-subtle text-accent'
            : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
        }`}
      >
        <Cloud className="h-3.5 w-3.5" aria-hidden />
        <span>Private Cloud ({authUser ? cloudProjects.length : 'Sign-in optional'})</span>
      </button>
    </div>
  );

  const renderCloudAuthPrompt = () => (
    <VscEmptyState
      testId="cloud-auth-prompt"
      icon={<Cloud className="h-5 w-5 text-accent" aria-hidden />}
      title="Private Cloud Project Storage"
      description="Sign in with your GitHub account to access private cloud projects stored in Supabase PostgreSQL and private object storage across your devices."
      action={
        <VscButton
          variant="primary"
          size="sm"
          onClick={() => void signInWithGitHub('/app')}
          icon={<Github className="h-3.5 w-3.5" aria-hidden />}
        >
          Sign in with GitHub
        </VscButton>
      }
    />
  );

  const renderLocalList = (items: ProjectRecord[], layout: ViewMode) => (
    <ul
      className={
        layout === 'grid'
          ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'
          : 'space-y-2'
      }
      data-testid="dashboard-project-list"
    >
      {items.map((project) => (
        <LocalProjectCardItem
          key={project.id}
          project={project}
          viewMode={layout}
          isEditing={editingProjectId === project.id}
          editName={editName}
          isRenaming={isRenaming}
          isConfirmingDelete={pendingDeleteId === project.id}
          isDeleting={isDeleting}
          isBusy={busyProjectId === project.id}
          isSavingToCloud={savingToCloudId === project.id}
          isAuthenticated={Boolean(authUser)}
          renameInputRef={renameInputRef}
          onOpen={onOpen}
          onStartRename={handleStartRename}
          onEditNameChange={setEditName}
          onSaveRename={(proj) => void handleSaveRename(proj)}
          onCancelRename={() => setEditingProjectId(null)}
          onDuplicate={(proj, e) => void handleDuplicate(proj, e)}
          onExportZip={(proj, e) => void handleExportZip(proj, e)}
          onSaveToCloud={(proj, e) => void handleSaveToCloud(proj, e)}
          onManageCollections={(proj, e) => {
            e.stopPropagation();
            setProjectForCollections(proj);
          }}
          onRecoverProject={(proj, e) => {
            e.stopPropagation();
            void readProjectFiles(proj.id).then((files) => {
              setRecoveryTarget({ project: proj, files });
            });
          }}
          collectionCount={(collectionsByProject.get(project.id) ?? []).length}
          onRequestDelete={(id) => setPendingDeleteId(id)}
          onConfirmDelete={(proj) => void handleConfirmDelete(proj)}
          onCancelDelete={() => setPendingDeleteId(null)}
        />
      ))}
    </ul>
  );

  const renderCloudList = (items: CloudProjectRecord[], layout: ViewMode) => (
    <ul
      className={
        layout === 'grid'
          ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'
          : 'space-y-2'
      }
      data-testid="dashboard-cloud-project-list"
    >
      {items.map((cloudProj) => (
        <CloudProjectCardItem
          key={cloudProj.id}
          cloudProject={cloudProj}
          viewMode={layout}
          isOpening={openingCloudId === cloudProj.id}
          isConfirmingDelete={pendingDeleteCloudId === cloudProj.id}
          isDeleting={isDeletingCloud}
          onOpen={(cp) => void handleOpenCloudProject(cp)}
          onExportZip={(cp, e) => void handleExportCloudZip(cp, e)}
          onRequestDelete={(id) => setPendingDeleteCloudId(id)}
          onConfirmDelete={(cp) => void handleConfirmDeleteCloud(cp)}
          onCancelDelete={() => setPendingDeleteCloudId(null)}
        />
      ))}
    </ul>
  );

  const renderDashboardHome = () => {
    const popularStarters = POPULAR_STARTER_SHORTCUTS;

    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 space-y-6" data-testid="dashboard-home">
        {/* Welcome Header & Quick Actions */}
        <section className="flex flex-wrap items-center justify-between gap-4 border-b border-stroke-subtle pb-5">
          <div>
            <h1 className="text-lg font-semibold text-content-primary">
              Workspace Dashboard
            </h1>
            <p className="mt-0.5 text-xs text-content-secondary">
              Free, privacy-first browser IDE. Projects save locally without an account.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2" data-testid="dashboard-quick-actions">
            <VscButton
              variant="primary"
              size="sm"
              onClick={() => onCreate()}
              data-testid="dashboard-new-project"
              icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
            >
              New Project
            </VscButton>
            {onStartGuestSession && (
              <VscButton
                variant="secondary"
                size="sm"
                onClick={onStartGuestSession}
                data-testid="dashboard-start-guest"
                icon={<FlaskConical className="h-3.5 w-3.5 text-accent" aria-hidden />}
              >
                Start Guest Session
              </VscButton>
            )}
            {onImportPublicGitHub && (
              <VscButton
                variant="secondary"
                size="sm"
                onClick={onImportPublicGitHub}
                data-testid="dashboard-public-github-btn"
                icon={<Github className="h-3.5 w-3.5 text-accent" aria-hidden />}
              >
                Import Public GitHub URL
              </VscButton>
            )}
            <VscButton
              variant="secondary"
              size="sm"
              onClick={() => setShowGitHubBrowser(true)}
              data-testid="dashboard-github-browser-btn"
              icon={<FolderGit2 className="h-3.5 w-3.5 text-accent" aria-hidden />}
            >
              Import GitHub Repo
            </VscButton>
            <VscButton
              variant="secondary"
              size="sm"
              onClick={onImport}
              data-testid="dashboard-import"
              icon={<Upload className="h-3.5 w-3.5" aria-hidden />}
            >
              Import Folder / ZIP
            </VscButton>
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => {
                setBackupTab('backup');
                setShowBackupModal(true);
              }}
              data-testid="dashboard-backup"
              icon={<Archive className="h-3.5 w-3.5" aria-hidden />}
            >
              Backup
            </VscButton>
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => {
                setBackupTab('restore');
                setShowBackupModal(true);
              }}
              data-testid="dashboard-restore"
              icon={<FolderDown className="h-3.5 w-3.5" aria-hidden />}
            >
              Restore
            </VscButton>
          </div>
        </section>

        {/* Recently Opened Projects */}
        <section aria-labelledby="recent-projects-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="recent-projects-heading" className="text-sm font-semibold text-content-primary">
                Recently Opened Projects
              </h2>
              {renderStorageTabs()}
            </div>
            <button
              type="button"
              onClick={() => navigateSection('projects')}
              data-testid="home-view-all-projects"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <span>All Projects</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          {activeTab === 'local' ? (
            isLoading ? (
              <div
                className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-12 text-xs text-content-muted"
                data-testid="dashboard-loading"
              >
                <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
                Loading your local projects...
              </div>
            ) : recentLocalProjects.length === 0 ? (
              <VscEmptyState
                testId="dashboard-empty"
                icon={<FolderPlus className="h-5 w-5" aria-hidden />}
                title="No projects yet"
                description="Create a workspace from a framework starter, drop a folder onto this page, or import a repository from GitHub."
                action={
                  <>
                    <VscButton
                      variant="primary"
                      size="sm"
                      onClick={() => onCreate()}
                      data-testid="dashboard-empty-create"
                      icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
                    >
                      New Project
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (onImportPublicGitHub) onImportPublicGitHub();
                        else setShowGitHubBrowser(true);
                      }}
                      data-testid="dashboard-empty-github"
                      icon={<Github className="h-3.5 w-3.5" aria-hidden />}
                    >
                      Import GitHub
                    </VscButton>
                  </>
                }
              />
            ) : (
              <>
                {renderLegacyMigrationBanner()}
                {renderLocalList(recentLocalProjects, 'grid')}
              </>
            )
          ) : !authUser ? (
            renderCloudAuthPrompt()
          ) : isLoadingCloud ? (
            <div
              className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-12 text-xs text-content-muted"
              data-testid="cloud-loading"
            >
              <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
              Loading your private cloud projects...
            </div>
          ) : recentCloudProjects.length === 0 ? (
            <VscEmptyState
              testId="cloud-empty"
              icon={<Cloud className="h-5 w-5" aria-hidden />}
              title="No cloud projects yet"
              description="Save any local project to Private Cloud from its menu, or import a GitHub repository directly to cloud storage."
              action={
                <VscButton
                  variant="primary"
                  size="sm"
                  onClick={() => setShowGitHubBrowser(true)}
                  icon={<Github className="h-3.5 w-3.5" aria-hidden />}
                >
                  Import from GitHub
                </VscButton>
              }
            />
          ) : (
            renderCloudList(recentCloudProjects, 'grid')
          )}
        </section>

        {/* Quick-Start Framework Templates */}
        <section aria-labelledby="quickstart-heading" className="space-y-3 border-t border-stroke-subtle pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="quickstart-heading" className="text-sm font-semibold text-content-primary">
                Quick-Start Framework Templates
              </h2>
              <p className="text-[11px] text-content-muted">
                Launch a preconfigured workspace directly in VS Code IDE.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigateSection('templates')}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <span>All starters</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {popularStarters.map((starter) => (
              <VscCard
                key={starter.id}
                interactive
                onClick={() => onCreate(starter)}
                data-testid={`home-starter-${starter.id}`}
                className="flex items-center justify-between gap-3 p-3 bg-surface-base"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                    {renderStarterIcon(starter.iconKey, 'h-4 w-4')}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-content-primary">
                      {starter.name}
                    </div>
                    <div className="truncate text-[11px] text-content-muted">
                      {starter.languageVariant}
                    </div>
                  </div>
                </div>
                <VscBadge
                  tone={
                    starter.compatibility === 'ready'
                      ? 'success'
                      : starter.compatibility === 'unsupported'
                        ? 'neutral'
                        : 'warning'
                  }
                >
                  {starter.compatibility === 'ready'
                    ? 'Ready'
                    : starter.compatibility === 'unsupported'
                      ? 'Edit Only'
                      : 'Exp.'}
                </VscBadge>
              </VscCard>
            ))}
          </div>
        </section>

        {/* Ready-Made Website Template Shortcuts */}
        <section aria-labelledby="website-shortcuts-heading" className="space-y-3 border-t border-stroke-subtle pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="website-shortcuts-heading" className="text-sm font-semibold text-content-primary">
                Ready-Made Website Templates
              </h2>
              <p className="text-[11px] text-content-muted">
                Complete multi-section pages and interactive applications ready to customize.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (onOpenTemplatesModal) {
                  onOpenTemplatesModal();
                } else {
                  navigateSection('templates');
                }
              }}
              data-testid="home-browse-website-templates"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <span>Browse template gallery</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURED_WEBSITE_SHORTCUTS.map((tpl) => (
              <VscCard
                key={tpl.id}
                interactive
                onClick={() => {
                  if (onCreateFromWebsiteTemplateId) {
                    onCreateFromWebsiteTemplateId(tpl.id);
                  } else {
                    navigateSection('templates');
                  }
                }}
                data-testid={`home-website-template-${tpl.id}`}
                className="flex flex-col justify-between p-3 bg-surface-base"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-surface-overlay text-content-secondary">
                      {renderProjectTypeIcon(tpl.projectType, 'h-3.5 w-3.5')}
                    </span>
                    <div className="min-w-0">
                      <h3 className="truncate text-xs font-semibold text-content-primary">
                        {tpl.name}
                      </h3>
                      <p className="text-[10px] text-content-muted">{tpl.categoryLabel}</p>
                    </div>
                  </div>
                  <VscBadge tone="neutral">{tpl.projectType.toUpperCase()}</VscBadge>
                </div>
                <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-content-secondary">
                  {tpl.description}
                </p>
              </VscCard>
            ))}
          </div>
        </section>

        <p className="text-[11px] text-content-muted pt-2" data-testid="dashboard-storage-note">
          Local projects are stored in this browser&apos;s IndexedDB. Optional cloud projects are
          secured under Row Level Security in Supabase.
        </p>
      </div>
    );
  };

  const renderProjectsPage = () => (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 space-y-5" data-testid="projects-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-content-primary">Projects</h1>
          <p className="mt-0.5 text-xs text-content-secondary">
            Manage local IndexedDB workspaces and optional private cloud backups.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onImportPublicGitHub && (
            <VscButton
              variant="secondary"
              size="sm"
              onClick={onImportPublicGitHub}
              data-testid="projects-public-github-btn"
              icon={<Github className="h-3.5 w-3.5 text-accent" aria-hidden />}
            >
              Public GitHub URL
            </VscButton>
          )}
          <VscButton
            variant="secondary"
            size="sm"
            onClick={() => setShowGitHubBrowser(true)}
            data-testid="dashboard-github-browser-btn"
            icon={<FolderGit2 className="h-3.5 w-3.5 text-accent" aria-hidden />}
          >
            Import GitHub
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={() => setShowGitHubCreate(true)}
            data-testid="dashboard-github-create-btn"
            icon={<Github className="h-3.5 w-3.5" aria-hidden />}
          >
            New Repo
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={() => {
              setBackupTab('backup');
              setShowBackupModal(true);
            }}
            data-testid="dashboard-backup"
            icon={<Archive className="h-3.5 w-3.5" aria-hidden />}
          >
            Backup
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={() => {
              setBackupTab('restore');
              setShowBackupModal(true);
            }}
            data-testid="dashboard-restore"
            icon={<FolderDown className="h-3.5 w-3.5" aria-hidden />}
          >
            Restore
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={onImport}
            data-testid="dashboard-import"
            icon={<Upload className="h-3.5 w-3.5" aria-hidden />}
          >
            Import Files
          </VscButton>
          {onStartGuestSession && (
            <VscButton
              variant="secondary"
              size="sm"
              onClick={onStartGuestSession}
              data-testid="dashboard-start-guest"
              icon={<FlaskConical className="h-3.5 w-3.5 text-accent" aria-hidden />}
            >
              Start Guest Session
            </VscButton>
          )}
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => onCreate()}
            data-testid="dashboard-new-project"
            icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
          >
            New Project
          </VscButton>
        </div>
      </div>

      {/* Storage Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stroke-subtle pb-3">
        {renderStorageTabs()}

        <div className="inline-flex items-center rounded-[4px] border border-stroke-subtle bg-surface-base p-0.5">
          <button
            type="button"
            onClick={() => handleSetViewMode('grid')}
            aria-label="Grid view"
            aria-pressed={viewMode === 'grid'}
            data-testid="projects-view-grid"
            className={`inline-flex h-7 items-center gap-1 rounded-[2px] px-2 text-xs transition-colors ${
              viewMode === 'grid'
                ? 'bg-accent text-accent-fg'
                : 'text-content-muted hover:text-content-primary'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Grid</span>
          </button>
          <button
            type="button"
            onClick={() => handleSetViewMode('list')}
            aria-label="List view"
            aria-pressed={viewMode === 'list'}
            data-testid="projects-view-list"
            className={`inline-flex h-7 items-center gap-1 rounded-[2px] px-2 text-xs transition-colors ${
              viewMode === 'list'
                ? 'bg-accent text-accent-fg'
                : 'text-content-muted hover:text-content-primary'
            }`}
          >
            <List className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">List</span>
          </button>
        </div>
      </div>

      {/* Search, Filter & Sort Controls */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-[6px] border border-stroke-subtle bg-surface-base p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-content-muted"
            aria-hidden
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search projects by name..."
            aria-label="Search projects"
            data-testid="dashboard-search-input"
            className="h-8 w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] pl-8 pr-7 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] outline-none focus:border-accent"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-2 text-content-muted hover:text-content-primary"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>

        <div className="w-40">
          <VscSelect
            value={typeFilter}
            onChange={(val) => setTypeFilter(val as 'all' | 'plain' | 'react' | 'vue')}
            ariaLabel="Filter by project framework"
            testId="dashboard-type-filter"
            options={[
              { value: 'all', label: 'All Frameworks' },
              { value: 'plain', label: 'Static HTML' },
              { value: 'react', label: 'React' },
              { value: 'vue', label: 'Vue' },
            ]}
          />
        </div>

        <div className="w-48">
          <VscSelect
            value={sortOption}
            onChange={(val) => handleSetSortOption(val as SortOption)}
            ariaLabel="Sort projects"
            testId="dashboard-sort-select"
            options={[
              { value: 'lastOpened', label: 'Last Modified / Opened' },
              { value: 'name-asc', label: 'Name (A to Z)' },
              { value: 'name-desc', label: 'Name (Z to A)' },
              { value: 'created-desc', label: 'Created (Newest)' },
              { value: 'created-asc', label: 'Created (Oldest)' },
            ]}
          />
        </div>

        {hasActiveFilters && (
          <VscButton
            variant="ghost"
            size="sm"
            onClick={clearFilters}
            data-testid="dashboard-clear-filters"
            icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
          >
            Reset
          </VscButton>
        )}
      </div>

      {/* Tab Content */}
      {activeTab === 'local' ? (
        isLoading ? (
          <div
            className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-16 text-xs text-content-muted"
            data-testid="dashboard-loading"
          >
            <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
            Loading your local projects...
          </div>
        ) : projects.length === 0 ? (
          <VscEmptyState
            testId="dashboard-empty"
            icon={<FolderPlus className="h-5 w-5" aria-hidden />}
            title="No local projects yet"
            description="Create your first project, explore the template library, or import an existing repository from GitHub."
            action={
              <>
                <VscButton
                  variant="primary"
                  size="sm"
                  onClick={() => onCreate()}
                  data-testid="dashboard-empty-create"
                  icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
                >
                  New Project
                </VscButton>
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowGitHubBrowser(true)}
                  icon={<Github className="h-3.5 w-3.5" aria-hidden />}
                >
                  Import GitHub
                </VscButton>
              </>
            }
          />
        ) : filteredLocalProjects.length === 0 ? (
          <VscEmptyState
            testId="dashboard-no-search-results"
            icon={<Search className="h-5 w-5" aria-hidden />}
            title="No matching projects found"
            description="Adjust your search query or framework filter to view your local projects."
            action={
              <VscButton
                variant="primary"
                size="sm"
                onClick={clearFilters}
                icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
              >
                Clear filters
              </VscButton>
            }
          />
        ) : (
          <>
            {renderLegacyMigrationBanner()}
            {renderLocalList(filteredLocalProjects, viewMode)}
          </>
        )
      ) : !authUser ? (
        renderCloudAuthPrompt()
      ) : isLoadingCloud ? (
        <div
          className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-16 text-xs text-content-muted"
          data-testid="cloud-loading"
        >
          <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
          Loading your private cloud projects...
        </div>
      ) : cloudProjects.length === 0 ? (
        <VscEmptyState
          testId="cloud-empty"
          icon={<Cloud className="h-5 w-5" aria-hidden />}
          title="No cloud projects yet"
          description="Save a local project to the cloud with the cloud icon, or import a repository directly into your private cloud storage."
          action={
            <>
              <VscButton
                variant="secondary"
                size="sm"
                onClick={() => setActiveTab('local')}
                icon={<HardDrive className="h-3.5 w-3.5" aria-hidden />}
              >
                View Local Projects
              </VscButton>
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => setShowGitHubBrowser(true)}
                icon={<Github className="h-3.5 w-3.5" aria-hidden />}
              >
                Import from GitHub
              </VscButton>
            </>
          }
        />
      ) : filteredCloudProjects.length === 0 ? (
        <VscEmptyState
          testId="cloud-no-search-results"
          icon={<Search className="h-5 w-5" aria-hidden />}
          title="No matching cloud projects"
          description="Try clearing your filters to view all private cloud workspaces."
          action={
            <VscButton
              variant="primary"
              size="sm"
              onClick={clearFilters}
              icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
            >
              Clear filters
            </VscButton>
          }
        />
      ) : (
        renderCloudList(filteredCloudProjects, viewMode)
      )}

      <p className="text-[11px] text-content-muted" data-testid="dashboard-storage-note">
        Local projects are stored in this browser&apos;s IndexedDB. Cloud projects are secured under
        Row Level Security in Supabase PostgreSQL and private storage.
      </p>
    </div>
  );

  return (
    <DashboardShell
      activeSection={currentSection}
      onNavigateSection={navigateSection}
      onCreateNew={() => onCreate()}
      projectSearch={searchQuery}
      onProjectSearchChange={setSearchQuery}
      localProjectCount={projects.length}
      collectionCount={collections.length}
    >
      {currentSection === 'projects' && renderProjectsPage()}
      {currentSection === 'collections' && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-content-muted">Loading collections...</div>
          }
        >
          <DashboardCollectionsView
            projects={projects}
            cloudProjects={cloudProjects}
            collections={collections}
            membershipsByCollection={membershipsByCollection}
            collectionsByProject={collectionsByProject}
            isLoading={isCollectionsLoading}
            loadError={collectionsLoadError}
            activeCollectionId={currentCollectionId}
            publicSlug={currentPublicSlug}
            invalidCollectionRawId={invalidCollectionRawId}
            isAuthenticated={Boolean(authUser)}
            onSignIn={() => void signInWithGitHub('/app/collections')}
            onSelectCollection={handleSelectCollection}
            onBackToCollections={handleBackToCollections}
            onOpenPublicCollection={handleOpenPublicCollection}
            onOpenProjects={() => navigateSection('projects')}
            onOpenProject={onOpen}
            onDeleteProject={onDelete}
            onCreateNewProject={() => onCreate()}
            onManageProjectCollections={(proj) => setProjectForCollections(proj)}
            onProjectsChanged={onProjectsChanged}
            onRefreshCollections={refreshCollections}
            onRefreshCloudProjects={refreshCloudProjects}
          />
        </Suspense>
      )}
      {currentSection === 'templates' && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-content-muted">Loading templates...</div>
          }
        >
          <DashboardTemplatesView
            onSelectStarter={(starter) => onCreate(starter)}
            onSelectWebsiteTemplate={(tpl) => {
              if (onCreateFromWebsiteTemplate) {
                onCreateFromWebsiteTemplate(tpl);
              } else {
                onOpenTemplatesModal?.();
              }
            }}
            onOpenTemplateGallery={() => onOpenTemplatesModal?.()}
          />
        </Suspense>
      )}
      {currentSection === 'settings' && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-content-muted">Loading settings...</div>
          }
        >
          <DashboardSettingsView
            projectCount={projects.length}
            onOpenBackup={() => {
              setBackupTab('backup');
              setShowBackupModal(true);
            }}
            onOpenRestore={() => {
              setBackupTab('restore');
              setShowBackupModal(true);
            }}
          />
        </Suspense>
      )}
      {currentSection === 'docs' && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-content-muted">
              Loading documentation...
            </div>
          }
        >
          <div data-testid="dashboard-docs-view">
            <DocumentationPage />
          </div>
        </Suspense>
      )}
      {currentSection === 'home' && renderDashboardHome()}

      {/* Backup / Restore Modal */}
      {showBackupModal && (
        <Suspense fallback={null}>
          <BackupRestoreModal
            isOpen={showBackupModal}
            onClose={() => setShowBackupModal(false)}
            projects={projects}
            initialTab={backupTab}
            onRestored={() => {
              onProjectsChanged?.();
              void refreshCollections();
            }}
          />
        </Suspense>
      )}

      {/* Assign Project to Collections Modal */}
      {projectForCollections && (
        <Suspense fallback={null}>
          <ProjectCollectionsDialog
            isOpen={Boolean(projectForCollections)}
            project={projectForCollections}
            collections={collections}
            assignedCollectionIds={
              projectForCollections
                ? (collectionsByProject.get(projectForCollections.id) ?? []).map((c) => c.id)
                : []
            }
            isSaving={isSavingProjectCollections}
            onClose={() => setProjectForCollections(null)}
            onQuickCreateCollection={async (colName) => {
              const { createCollection } = await import('../../services/collections/collectionDatabase');
              const created = await createCollection({ name: colName });
              if (created) await refreshCollections();
              return created;
            }}
            onSaveAssignments={async (collectionIds) => {
              if (!projectForCollections) return;
              setIsSavingProjectCollections(true);
              try {
                const { setProjectCollections } = await import('../../services/collections/collectionDatabase');
                const ok = await setProjectCollections(projectForCollections.id, collectionIds);
                if (ok) {
                  toast.success(`Updated collections for "${projectForCollections.name}".`);
                  setProjectForCollections(null);
                  await refreshCollections();
                } else {
                  toast.error('Failed to update project collections.');
                }
              } finally {
                setIsSavingProjectCollections(false);
              }
            }}
          />
        </Suspense>
      )}

      {/* GitHub Repo Browser Modal */}
      {showGitHubBrowser && (
        <Suspense fallback={null}>
          <GitHubRepoBrowserModal
            isOpen={showGitHubBrowser}
            onClose={() => setShowGitHubBrowser(false)}
            onSwitchToPublicUrlImport={onImportPublicGitHub}
            onOpenExistingProject={(record) => {
              setShowGitHubBrowser(false);
              onOpen(record);
            }}
            onImportSuccess={(newId) => {
              setShowGitHubBrowser(false);
              onProjectsChanged?.();
              void refreshCloudProjects();
              void getProject(newId).then((rec) => {
                if (rec) onOpen(rec);
              });
            }}
          />
        </Suspense>
      )}

      {/* GitHub Create Repo Modal */}
      {showGitHubCreate && (
        <Suspense fallback={null}>
          <GitHubCreateRepoModal
            isOpen={showGitHubCreate}
            onClose={() => setShowGitHubCreate(false)}
            onSuccess={() => {
              onProjectsChanged?.();
              void refreshCloudProjects();
            }}
          />
        </Suspense>
      )}

      {/* Local-first Project File Recovery Modal */}
      {recoveryTarget && (
        <Suspense fallback={null}>
          <ProjectFileRecoveryModal
            isOpen={Boolean(recoveryTarget)}
            projectId={recoveryTarget.project.id}
            projectName={recoveryTarget.project.name}
            projectType={recoveryTarget.project.projectType}
            projectEntry={recoveryTarget.project.entry}
            importSource={recoveryTarget.project.importSource}
            currentFiles={recoveryTarget.files}
            onClose={() => setRecoveryTarget(null)}
            onRecovered={({ nextFiles, updatedRecord }) => {
              setRecoveryTarget((prev) =>
                prev
                  ? {
                      project: updatedRecord ?? prev.project,
                      files: nextFiles,
                    }
                  : null,
              );
              onProjectsChanged?.();
              toast.success(`Recovered files in "${recoveryTarget.project.name}".`);
            }}
          />
        </Suspense>
      )}
    </DashboardShell>
  );
};

export default ProjectDashboard;

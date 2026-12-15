import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Cloud,
  Copy,
  Edit3,
  Eye,
  FolderKanban,
  FolderPlus,
  Folders,
  Globe,
  HardDrive,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  MoreVertical,
  PanelsTopLeft,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  createProject,
  duplicateProject,
  readProjectFiles,
  renameProject,
  validateProjectName,
  type ProjectRecord,
} from '../../services/projects/projectDatabase';
import {
  getCloudProject,
  saveProjectToCloud,
  uploadLocalProjectToCloud,
  type CloudProjectRecord,
} from '../../services/projects/cloudProjectService';
import { createZipBlob, downloadBlob, zipFilename } from '../../services/projectArchiveService';
import type { MultiFileProject } from '../../types/files';
import {
  createCollection,
  deleteCollection,
  duplicateCollection,
  pruneMissingProjectReferences,
  removeProjectFromCollection,
  resolveCollectionProjects,
  setCollectionProjectPublishable,
  setCollectionProjects,
  updateCollection,
} from '../../services/collections/collectionDatabase';
import {
  getPublicCollectionBySlug,
  isCloudCollectionsAvailable,
  publishCollection,
  pullCloudCollectionsToLocal,
  syncCollectionToCloud,
  unpublishCollection,
  type PublicCollectionProjectView,
  type PublicCollectionViewData,
} from '../../services/collections/cloudCollectionService';
import type {
  CollectionMembershipRecord,
  CollectionRecord,
} from '../../services/collections/collectionTypes';
import {
  VscBadge,
  VscButton,
  VscCard,
  VscDialog,
  VscEmptyState,
  VscSelect,
} from '../ui/vscPrimitives';
import { LocalProjectCardItem } from './ProjectCardItem';
import { FRAMEWORK_DISPLAY_LABEL, renderProjectTypeIcon } from './dashboardTemplatesCatalog';
import {
  AddProjectsToCollectionDialog,
  CollectionEditorDialog,
  DeleteCollectionDialog,
  ShareCollectionDialog,
} from './CollectionModals';
import {
  COLLECTION_COLOR_META,
  formatCollectionTimestamp,
  renderCollectionIcon,
} from './collectionVisuals';

const COLLECTIONS_VIEW_MODE_KEY = 'gbcoder_collections_view_mode';
const COLLECTIONS_SORT_KEY = 'gbcoder_collections_sort';

type CollectionSortOption = 'updated' | 'name-asc' | 'name-desc' | 'created-desc' | 'most-projects';
type CollectionViewMode = 'grid' | 'list';

export interface DashboardCollectionsViewProps {
  projects: ProjectRecord[];
  cloudProjects: CloudProjectRecord[];
  collections: CollectionRecord[];
  membershipsByCollection: Map<string, CollectionMembershipRecord[]>;
  collectionsByProject: Map<string, CollectionRecord[]>;
  isLoading: boolean;
  loadError: string | null;
  activeCollectionId: string | null;
  publicSlug: string | null;
  invalidCollectionRawId?: string | null;
  isAuthenticated: boolean;
  onSignIn: () => void;
  onSelectCollection: (collectionId: string) => void;
  onBackToCollections: () => void;
  onOpenPublicCollection: (slug: string) => void;
  onOpenProjects: () => void;
  onOpenProject: (project: ProjectRecord) => void;
  onDeleteProject: (project: ProjectRecord) => Promise<void> | void;
  onCreateNewProject: () => void;
  onManageProjectCollections: (project: ProjectRecord) => void;
  onProjectsChanged?: () => void;
  onRefreshCollections: () => Promise<void>;
  onRefreshCloudProjects?: () => Promise<void>;
}

export const DashboardCollectionsView: React.FC<DashboardCollectionsViewProps> = ({
  projects,
  cloudProjects,
  collections,
  membershipsByCollection,
  collectionsByProject,
  isLoading,
  loadError,
  activeCollectionId,
  publicSlug,
  invalidCollectionRawId = null,
  isAuthenticated,
  onSignIn,
  onSelectCollection,
  onBackToCollections,
  onOpenPublicCollection,
  onOpenProjects,
  onOpenProject,
  onDeleteProject,
  onCreateNewProject,
  onManageProjectCollections,
  onProjectsChanged,
  onRefreshCollections,
  onRefreshCloudProjects,
}) => {
  const isCloudConfigured = isCloudCollectionsAvailable();
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  // Listing preferences (persisted)
  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'private' | 'public'>('all');
  const [sortOption, setSortOption] = useState<CollectionSortOption>(() => {
    try {
      const saved = window.localStorage.getItem(COLLECTIONS_SORT_KEY);
      if (
        saved === 'updated' ||
        saved === 'name-asc' ||
        saved === 'name-desc' ||
        saved === 'created-desc' ||
        saved === 'most-projects'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'updated';
  });
  const [viewMode, setViewMode] = useState<CollectionViewMode>(() => {
    try {
      const saved = window.localStorage.getItem(COLLECTIONS_VIEW_MODE_KEY);
      if (saved === 'grid' || saved === 'list') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'grid';
  });

  const handleSetViewMode = (mode: CollectionViewMode) => {
    setViewMode(mode);
    try {
      window.localStorage.setItem(COLLECTIONS_VIEW_MODE_KEY, mode);
    } catch {
      // Ignore
    }
  };

  const handleSetSortOption = (next: CollectionSortOption) => {
    setSortOption(next);
    try {
      window.localStorage.setItem(COLLECTIONS_SORT_KEY, next);
    } catch {
      // Ignore
    }
  };

  // Detail view search
  const [detailSearch, setDetailSearch] = useState('');
  useEffect(() => {
    setDetailSearch('');
  }, [activeCollectionId]);

  // Dialog states
  const [editorState, setEditorState] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    target: CollectionRecord | null;
  }>({ open: false, mode: 'create', target: null });
  const [isSavingCollection, setIsSavingCollection] = useState(false);

  const [addProjectsTarget, setAddProjectsTarget] = useState<CollectionRecord | null>(null);
  const [isSavingMembers, setIsSavingMembers] = useState(false);

  const [shareTargetId, setShareTargetId] = useState<string | null>(null);
  const [isShareWorking, setIsShareWorking] = useState(false);
  const [isPullingCloud, setIsPullingCloud] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CollectionRecord | null>(null);
  const [isDeletingCollection, setIsDeletingCollection] = useState(false);

  // Card context menu open id
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuWrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const handleOutside = (event: MouseEvent) => {
      if (menuWrapperRef.current && !menuWrapperRef.current.contains(event.target as Node)) {
        setOpenMenuId(null);
      }
    };
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openMenuId]);

  // Inline project card states inside Collection Detail view
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editProjectName, setEditProjectName] = useState('');
  const [isRenamingProject, setIsRenamingProject] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [pendingDeleteProjectId, setPendingDeleteProjectId] = useState<string | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);
  const [savingToCloudId, setSavingToCloudId] = useState<string | null>(null);

  useEffect(() => {
    if (editingProjectId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingProjectId]);

  // Public read-only view state
  const [publicState, setPublicState] = useState<{
    loading: boolean;
    status: 'idle' | 'ok' | 'not_found' | 'unconfigured' | 'error';
    data: PublicCollectionViewData | null;
    errorMessage?: string;
  }>({ loading: false, status: 'idle', data: null });
  const [inspectPublicProject, setInspectPublicProject] =
    useState<PublicCollectionProjectView | null>(null);
  const [forkingPublicKey, setForkingPublicKey] = useState<string | null>(null);

  const loadPublicCollection = useCallback(async (slug: string) => {
    setPublicState({ loading: true, status: 'idle', data: null });
    const res = await getPublicCollectionBySlug(slug);
    if (res.status === 'ok') {
      setPublicState({ loading: false, status: 'ok', data: res.data });
    } else if (res.status === 'unconfigured') {
      setPublicState({ loading: false, status: 'unconfigured', data: null });
    } else if (res.status === 'error') {
      setPublicState({
        loading: false,
        status: 'error',
        data: null,
        errorMessage: res.message,
      });
    } else {
      setPublicState({ loading: false, status: 'not_found', data: null });
    }
  }, []);

  useEffect(() => {
    if (publicSlug) {
      void loadPublicCollection(publicSlug);
    }
  }, [publicSlug, loadPublicCollection]);

  // Valid project counts per collection
  const validCountByCollection = useMemo(() => {
    const counts = new Map<string, number>();
    for (const col of collections) {
      const items = membershipsByCollection.get(col.id) ?? [];
      const validCount = items.filter((m) => projectById.has(m.projectId)).length;
      counts.set(col.id, validCount);
    }
    return counts;
  }, [collections, membershipsByCollection, projectById]);

  const filteredCollections = useMemo(() => {
    let list = [...collections];
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
      );
    }
    if (visibilityFilter !== 'all') {
      list = list.filter((c) => c.visibility === visibilityFilter);
    }
    list.sort((a, b) => {
      switch (sortOption) {
        case 'name-asc':
          return a.name.localeCompare(b.name);
        case 'name-desc':
          return b.name.localeCompare(a.name);
        case 'created-desc':
          return b.createdAt - a.createdAt;
        case 'most-projects': {
          const diff =
            (validCountByCollection.get(b.id) ?? 0) - (validCountByCollection.get(a.id) ?? 0);
          return diff !== 0 ? diff : b.updatedAt - a.updatedAt;
        }
        case 'updated':
        default:
          return b.updatedAt - a.updatedAt;
      }
    });
    return list;
  }, [collections, searchQuery, visibilityFilter, sortOption, validCountByCollection]);

  const activeCollection = useMemo(
    () => (activeCollectionId ? collections.find((c) => c.id === activeCollectionId) ?? null : null),
    [collections, activeCollectionId],
  );

  const shareTargetCollection = useMemo(
    () => (shareTargetId ? collections.find((c) => c.id === shareTargetId) ?? null : null),
    [collections, shareTargetId],
  );

  const handleSaveEditor = async (values: {
    name: string;
    description: string;
    icon: CollectionRecord['icon'];
    color: CollectionRecord['color'];
  }) => {
    setIsSavingCollection(true);
    try {
      if (editorState.mode === 'create') {
        const created = await createCollection(values);
        if (!created) {
          toast.error('Failed to create collection.');
          return;
        }
        toast.success(`Created collection "${created.name}".`);
        setEditorState({ open: false, mode: 'create', target: null });
        await onRefreshCollections();
      } else if (editorState.target) {
        const updated = await updateCollection(editorState.target.id, values);
        if (!updated) {
          toast.error('Failed to update collection.');
          return;
        }
        toast.success(`Updated "${updated.name}".`);
        setEditorState({ open: false, mode: 'edit', target: null });
        await onRefreshCollections();
      }
    } finally {
      setIsSavingCollection(false);
    }
  };

  const handleDuplicateCollection = async (collection: CollectionRecord) => {
    const copy = await duplicateCollection(collection.id);
    if (copy) {
      toast.success(`Duplicated "${copy.name}".`);
      await onRefreshCollections();
    } else {
      toast.error('Failed to duplicate collection.');
    }
  };

  const handleConfirmDeleteCollection = async () => {
    if (!deleteTarget) return;
    setIsDeletingCollection(true);
    try {
      const ok = await deleteCollection(deleteTarget.id);
      if (ok) {
        toast.success(`Deleted collection "${deleteTarget.name}". Your projects remain intact.`);
        const deletedId = deleteTarget.id;
        setDeleteTarget(null);
        await onRefreshCollections();
        if (activeCollectionId === deletedId) {
          onBackToCollections();
        }
      } else {
        toast.error('Failed to delete collection.');
      }
    } finally {
      setIsDeletingCollection(false);
    }
  };

  const handleSaveCollectionMembers = async (projectIds: string[]) => {
    if (!addProjectsTarget) return;
    setIsSavingMembers(true);
    try {
      const ok = await setCollectionProjects(addProjectsTarget.id, projectIds);
      if (ok) {
        toast.success(`Updated projects in "${addProjectsTarget.name}".`);
        setAddProjectsTarget(null);
        await onRefreshCollections();
      } else {
        toast.error('Failed to update collection projects.');
      }
    } finally {
      setIsSavingMembers(false);
    }
  };

  const handlePullCloudCollections = async () => {
    setIsPullingCloud(true);
    try {
      const res = await pullCloudCollectionsToLocal();
      await onRefreshCollections();
      toast.success(
        `Synced cloud collections (${res.importedCount} imported, ${res.updatedCount} updated).`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync cloud collections.');
    } finally {
      setIsPullingCloud(false);
    }
  };

  const handleForkPublicProject = async (pubProj: PublicCollectionProjectView) => {
    setForkingPublicKey(pubProj.sourceProjectKey);
    try {
      const created = await createProject({
        name: `${pubProj.projectName} (Copy)`,
        projectType: pubProj.projectType,
        editorStyle: 'vscode',
        entry: pubProj.entry || 'index.html',
        files: pubProj.files,
      });
      if (!created) {
        toast.error('Unable to save a local copy of this project.');
        return;
      }
      toast.success(`Saved "${created.name}" to your local workspace.`);
      onProjectsChanged?.();
      onOpenProject(created);
    } finally {
      setForkingPublicKey(null);
    }
  };

  // Project item handlers inside collection detail view
  const handleStartRenameProject = (
    project: ProjectRecord,
    e: React.MouseEvent | React.KeyboardEvent,
  ) => {
    e.stopPropagation();
    setEditingProjectId(project.id);
    setEditProjectName(project.name);
  };

  const handleSaveProjectRename = async (project: ProjectRecord) => {
    const validation = validateProjectName(editProjectName, projects, project.id);
    if (!validation.valid) {
      toast.error(validation.error || 'Invalid project name');
      return;
    }
    const trimmed = editProjectName.trim();
    if (trimmed === project.name) {
      setEditingProjectId(null);
      return;
    }
    setIsRenamingProject(true);
    try {
      const updated = await renameProject(project.id, trimmed);
      if (updated) {
        toast.success(`Renamed to "${trimmed}"`);
        setEditingProjectId(null);
        onProjectsChanged?.();
      } else {
        toast.error('Failed to rename project.');
      }
    } finally {
      setIsRenamingProject(false);
    }
  };

  const handleDuplicateProjectItem = async (project: ProjectRecord, e: React.MouseEvent) => {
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
    } finally {
      setBusyProjectId(null);
    }
  };

  const handleExportProjectZip = async (project: ProjectRecord, e: React.MouseEvent) => {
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
      const blob = await createZipBlob(multiProject, { projectName: project.name });
      downloadBlob(blob, zipFilename(project.name));
      toast.success(`Exported "${project.name}.zip"`, { id: toastId });
    } catch (err) {
      toast.error((err as Error).message || 'Failed to export project.', { id: toastId });
    } finally {
      setBusyProjectId(null);
    }
  };

  const handleSaveProjectToCloud = async (project: ProjectRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isAuthenticated) {
      toast.error('Sign in with GitHub to save projects to private cloud storage.');
      return;
    }
    setSavingToCloudId(project.id);
    const toastId = toast.loading(`Saving "${project.name}" to private Supabase cloud...`);
    try {
      const files = await readProjectFiles(project.id);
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
      await onRefreshCloudProjects?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save project to cloud.', {
        id: toastId,
      });
    } finally {
      setSavingToCloudId(null);
    }
  };

  const handleConfirmDeleteProject = async (project: ProjectRecord) => {
    setIsDeletingProject(true);
    try {
      await onDeleteProject(project);
      setPendingDeleteProjectId(null);
      await onRefreshCollections();
    } finally {
      setIsDeletingProject(false);
    }
  };

  // =========================================================================
  // RENDER MODE 1: INVALID COLLECTION URL RECOVERY
  // =========================================================================
  if (invalidCollectionRawId) {
    return (
      <div
        className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6"
        data-testid="collection-invalid-route"
      >
        <VscEmptyState
          testId="collection-invalid-state"
          icon={<AlertCircle className="h-5 w-5 text-warning" aria-hidden />}
          title="Collection path not recognized"
          description="The requested collection link is malformed or unavailable. Return to your collections list."
          action={
            <VscButton
              variant="primary"
              size="sm"
              onClick={onBackToCollections}
              icon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden />}
            >
              Back to Collections
            </VscButton>
          }
        />
      </div>
    );
  }

  // =========================================================================
  // RENDER MODE 2: PUBLIC READ-ONLY COLLECTION VIEW (/app/collections/public/:slug)
  // =========================================================================
  if (publicSlug) {
    return (
      <div
        className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 space-y-5"
        data-testid="public-collection-view"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={onBackToCollections}
            icon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden />}
            data-testid="public-collection-back-btn"
          >
            Collections
          </VscButton>
          <VscBadge tone="success" testId="public-collection-readonly-badge">
            <Globe className="h-3 w-3" aria-hidden />
            <span>Public Read-Only View</span>
          </VscBadge>
        </div>

        {publicState.loading ? (
          <div
            className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-16 text-xs text-content-muted"
            data-testid="public-collection-loading"
          >
            <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
            Loading public collection...
          </div>
        ) : publicState.status === 'unconfigured' ? (
          <VscEmptyState
            testId="public-collection-unconfigured"
            icon={<Cloud className="h-5 w-5" aria-hidden />}
            title="Public cloud collections unavailable"
            description="Cloud sharing requires Supabase configuration. Your private local projects and collections remain available offline."
            action={
              <VscButton variant="primary" size="sm" onClick={onOpenProjects}>
                Browse Local Projects
              </VscButton>
            }
          />
        ) : publicState.status === 'error' ? (
          <VscEmptyState
            testId="public-collection-error"
            icon={<AlertCircle className="h-5 w-5 text-danger" aria-hidden />}
            title="Could not load public collection"
            description={publicState.errorMessage || 'Network or service error occurred.'}
            action={
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => void loadPublicCollection(publicSlug)}
                icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
              >
                Retry
              </VscButton>
            }
          />
        ) : publicState.status !== 'ok' || !publicState.data ? (
          <VscEmptyState
            testId="public-collection-unavailable"
            icon={<Lock className="h-5 w-5" aria-hidden />}
            title="Collection is private or unavailable"
            description="This public collection link may have been unpublished, revoked by its owner, or does not exist."
            action={
              <VscButton variant="primary" size="sm" onClick={onBackToCollections}>
                View My Collections
              </VscButton>
            }
          />
        ) : (
          <>
            <VscCard className="bg-surface-base p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 items-start gap-3">
                  <span
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] border ${
                      COLLECTION_COLOR_META[publicState.data.collection.color].iconSurfaceClass
                    }`}
                  >
                    {renderCollectionIcon(publicState.data.collection.icon, 'h-5 w-5')}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-lg font-semibold text-content-primary">
                        {publicState.data.collection.name}
                      </h1>
                      <VscBadge tone="success">
                        <Globe className="h-2.5 w-2.5" aria-hidden />
                        <span>Public</span>
                      </VscBadge>
                      <VscBadge tone="neutral">
                        {publicState.data.projects.length} project
                        {publicState.data.projects.length === 1 ? '' : 's'}
                      </VscBadge>
                    </div>
                    {publicState.data.collection.description && (
                      <p className="mt-1 text-xs leading-relaxed text-content-secondary">
                        {publicState.data.collection.description}
                      </p>
                    )}
                    <p className="mt-1.5 text-[11px] text-content-muted">
                      Published {formatCollectionTimestamp(publicState.data.collection.publishedAt)}{' '}
                      · No login required to view or fork locally
                    </p>
                  </div>
                </div>
              </div>
            </VscCard>

            <div className="flex items-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base px-3 py-2 text-[11px] text-content-secondary">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
              <span>
                Only explicitly published, secret-sanitized project snapshots appear here. Forking a
                project creates an editable local copy in your browser.
              </span>
            </div>

            {publicState.data.projects.length === 0 ? (
              <VscEmptyState
                testId="public-collection-empty-projects"
                icon={<FolderKanban className="h-5 w-5" aria-hidden />}
                title="No published projects in this collection"
                description="The owner has not selected any publishable projects for public display."
              />
            ) : (
              <ul
                className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                data-testid="public-collection-project-list"
              >
                {publicState.data.projects.map((pubProj) => {
                  const frameworkLabel =
                    FRAMEWORK_DISPLAY_LABEL[pubProj.projectType] || 'Static HTML';
                  const isForking = forkingPublicKey === pubProj.sourceProjectKey;
                  return (
                    <li
                      key={pubProj.id}
                      data-testid={`public-project-card-${pubProj.sourceProjectKey}`}
                      className="list-none"
                    >
                      <VscCard className="flex h-full flex-col justify-between bg-surface-base p-3.5">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                              {renderProjectTypeIcon(pubProj.projectType, 'h-4 w-4')}
                            </span>
                            <VscBadge tone="neutral">{frameworkLabel}</VscBadge>
                          </div>
                          <h2 className="mt-3 truncate text-xs font-semibold text-content-primary">
                            {pubProj.projectName}
                          </h2>
                          <p className="mt-1 text-[11px] text-content-muted">
                            {pubProj.fileCount} sanitized file{pubProj.fileCount === 1 ? '' : 's'} ·
                            Entry: {pubProj.entry}
                          </p>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-stroke-subtle pt-2.5">
                          <VscButton
                            variant="ghost"
                            size="xs"
                            onClick={() => setInspectPublicProject(pubProj)}
                            icon={<Eye className="h-3.5 w-3.5" aria-hidden />}
                            data-testid={`public-project-inspect-${pubProj.sourceProjectKey}`}
                          >
                            Inspect Files
                          </VscButton>
                          <VscButton
                            variant="primary"
                            size="xs"
                            loading={isForking}
                            onClick={() => void handleForkPublicProject(pubProj)}
                            icon={<PanelsTopLeft className="h-3.5 w-3.5" aria-hidden />}
                            data-testid={`public-project-fork-${pubProj.sourceProjectKey}`}
                          >
                            Fork to IDE
                          </VscButton>
                        </div>
                      </VscCard>
                    </li>
                  );
                })}
              </ul>
            )}

            <VscDialog
              isOpen={Boolean(inspectPublicProject)}
              onClose={() => setInspectPublicProject(null)}
              title={
                inspectPublicProject
                  ? `Files in "${inspectPublicProject.projectName}"`
                  : 'Inspect Files'
              }
              subtitle="Read-only sanitized public snapshot"
              icon={<Eye className="h-4 w-4" aria-hidden />}
              testId="public-project-files-dialog"
              maxWidthClass="max-w-2xl"
              footer={
                <>
                  <VscButton
                    variant="ghost"
                    size="sm"
                    onClick={() => setInspectPublicProject(null)}
                  >
                    Close
                  </VscButton>
                  {inspectPublicProject && (
                    <VscButton
                      variant="primary"
                      size="sm"
                      loading={forkingPublicKey === inspectPublicProject.sourceProjectKey}
                      onClick={() => {
                        const target = inspectPublicProject;
                        setInspectPublicProject(null);
                        void handleForkPublicProject(target);
                      }}
                      icon={<PanelsTopLeft className="h-3.5 w-3.5" aria-hidden />}
                    >
                      Fork to Local IDE
                    </VscButton>
                  )}
                </>
              }
            >
              {inspectPublicProject && (
                <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
                  {inspectPublicProject.files.map((file) => (
                    <div
                      key={file.path}
                      className="rounded-[4px] border border-stroke-subtle bg-surface-base overflow-hidden"
                    >
                      <div className="flex items-center justify-between border-b border-stroke-subtle bg-surface-overlay px-3 py-1.5 text-[11px] font-mono text-content-secondary">
                        <span>{file.path}</span>
                        <span>{file.language || 'text'}</span>
                      </div>
                      <pre className="max-h-48 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-content-primary">
                        {file.content}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </VscDialog>
          </>
        )}
      </div>
    );
  }

  // =========================================================================
  // RENDER MODE 3: COLLECTION DETAIL VIEW (/app/collections/:collectionId)
  // =========================================================================
  if (activeCollectionId) {
    if (isLoading) {
      return (
        <div
          className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6"
          data-testid="collection-detail-loading"
        >
          <div className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-16 text-xs text-content-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
            Loading collection...
          </div>
        </div>
      );
    }

    if (!activeCollection) {
      return (
        <div
          className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6"
          data-testid="collection-not-found"
        >
          <VscEmptyState
            testId="collection-not-found-state"
            icon={<Folders className="h-5 w-5" aria-hidden />}
            title="Collection not found"
            description="This collection may have been deleted or lives in another browser profile."
            action={
              <VscButton
                variant="primary"
                size="sm"
                onClick={onBackToCollections}
                icon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden />}
              >
                Back to Collections
              </VscButton>
            }
          />
        </div>
      );
    }

    const memberships = membershipsByCollection.get(activeCollection.id) ?? [];
    const { resolved, missingProjectIds } = resolveCollectionProjects(memberships, projects);
    const filteredResolved = detailSearch.trim()
      ? resolved.filter((item) =>
          item.project.name.toLowerCase().includes(detailSearch.trim().toLowerCase()),
        )
      : resolved;
    const colorMeta = COLLECTION_COLOR_META[activeCollection.color];

    return (
      <div
        className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 space-y-5"
        data-testid="collection-detail-view"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={onBackToCollections}
            icon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden />}
            data-testid="collection-back-btn"
          >
            Back to Collections
          </VscButton>

          <div className="inline-flex items-center rounded-[4px] border border-stroke-subtle bg-surface-base p-0.5">
            <button
              type="button"
              onClick={() => handleSetViewMode('grid')}
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
              data-testid="collections-view-grid"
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
              data-testid="collections-view-list"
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

        {/* Collection Header Card */}
        <VscCard className="bg-surface-base p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] border ${colorMeta.iconSurfaceClass}`}
              >
                {renderCollectionIcon(activeCollection.icon, 'h-5 w-5')}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1
                    className="truncate text-lg font-semibold text-content-primary"
                    data-testid="collection-detail-title"
                  >
                    {activeCollection.name}
                  </h1>
                  <VscBadge
                    tone={activeCollection.visibility === 'public' ? 'success' : 'neutral'}
                    testId="collection-detail-visibility-badge"
                  >
                    {activeCollection.visibility === 'public' ? (
                      <>
                        <Globe className="h-2.5 w-2.5" aria-hidden />
                        <span>Public</span>
                      </>
                    ) : (
                      <>
                        <Lock className="h-2.5 w-2.5" aria-hidden />
                        <span>Private</span>
                      </>
                    )}
                  </VscBadge>
                  <VscBadge tone="neutral" testId="collection-detail-count-badge">
                    {resolved.length} project{resolved.length === 1 ? '' : 's'}
                  </VscBadge>
                  {activeCollection.cloudId && (
                    <VscBadge tone="accent">
                      <Cloud className="h-2.5 w-2.5" aria-hidden />
                      <span>Synced</span>
                    </VscBadge>
                  )}
                </div>
                {activeCollection.description && (
                  <p className="mt-1 text-xs leading-relaxed text-content-secondary">
                    {activeCollection.description}
                  </p>
                )}
                <p className="mt-1.5 text-[11px] text-content-muted">
                  Created {formatCollectionTimestamp(activeCollection.createdAt)} · Updated{' '}
                  {formatCollectionTimestamp(activeCollection.updatedAt)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => setAddProjectsTarget(activeCollection)}
                icon={<FolderPlus className="h-3.5 w-3.5" aria-hidden />}
                data-testid="collection-detail-add-projects-btn"
              >
                Add Projects
              </VscButton>
              <VscButton
                variant="secondary"
                size="sm"
                onClick={() => setShareTargetId(activeCollection.id)}
                icon={<Share2 className="h-3.5 w-3.5" aria-hidden />}
                data-testid="collection-detail-share-btn"
              >
                Share
              </VscButton>
              <VscButton
                variant="secondary"
                size="sm"
                onClick={() =>
                  setEditorState({ open: true, mode: 'edit', target: activeCollection })
                }
                icon={<Edit3 className="h-3.5 w-3.5" aria-hidden />}
                data-testid="collection-detail-edit-btn"
              >
                Rename
              </VscButton>
              <VscButton
                variant="secondary"
                size="sm"
                onClick={() => void handleDuplicateCollection(activeCollection)}
                icon={<Copy className="h-3.5 w-3.5" aria-hidden />}
                data-testid="collection-detail-duplicate-btn"
              >
                Duplicate
              </VscButton>
              <VscButton
                variant="ghost"
                size="sm"
                onClick={() => setDeleteTarget(activeCollection)}
                icon={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />}
                data-testid="collection-detail-delete-btn"
              >
                Delete
              </VscButton>
            </div>
          </div>
        </VscCard>

        {/* Graceful missing project reference notice */}
        {missingProjectIds.length > 0 && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-warning/40 bg-warning-subtle px-4 py-3 text-xs text-content-primary"
            data-testid="collection-missing-refs-banner"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
              <span>
                {missingProjectIds.length} deleted project reference
                {missingProjectIds.length === 1 ? '' : 's'} hidden safely.
              </span>
            </div>
            <VscButton
              variant="secondary"
              size="xs"
              onClick={() => {
                void pruneMissingProjectReferences(
                  activeCollection.id,
                  new Set(projects.map((p) => p.id)),
                ).then(async (removed) => {
                  if (removed > 0) {
                    toast.success(`Cleaned up ${removed} missing project reference(s).`);
                    await onRefreshCollections();
                  }
                });
              }}
              data-testid="collection-prune-refs-btn"
            >
              Clean Up References
            </VscButton>
          </div>
        )}

        {/* Filter projects inside collection */}
        {resolved.length > 0 && (
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-content-muted"
              aria-hidden
            />
            <input
              type="text"
              value={detailSearch}
              onChange={(e) => setDetailSearch(e.target.value)}
              placeholder={`Search projects in "${activeCollection.name}"...`}
              aria-label="Search projects in collection"
              data-testid="collection-detail-search"
              className="h-8 w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] pl-8 pr-7 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:border-accent focus:outline-none"
            />
            {detailSearch && (
              <button
                type="button"
                onClick={() => setDetailSearch('')}
                aria-label="Clear collection project search"
                className="absolute right-2.5 top-2 text-content-muted hover:text-content-primary"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </div>
        )}

        {/* Collection Projects List */}
        {resolved.length === 0 ? (
          <VscEmptyState
            testId="collection-detail-empty"
            icon={<FolderPlus className="h-5 w-5" aria-hidden />}
            title="No projects in this collection yet"
            description="Add existing local projects to this collection without duplicating files."
            action={
              <>
                <VscButton
                  variant="primary"
                  size="sm"
                  onClick={() => setAddProjectsTarget(activeCollection)}
                  icon={<FolderPlus className="h-3.5 w-3.5" aria-hidden />}
                >
                  Add Projects
                </VscButton>
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={onCreateNewProject}
                  icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
                >
                  New Project
                </VscButton>
              </>
            }
          />
        ) : filteredResolved.length === 0 ? (
          <VscEmptyState
            testId="collection-detail-no-results"
            icon={<Search className="h-5 w-5" aria-hidden />}
            title="No matching projects in this collection"
            description="Adjust your search query to view all projects in this collection."
            action={
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => setDetailSearch('')}
                icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
              >
                Clear Search
              </VscButton>
            }
          />
        ) : (
          <ul
            className={
              viewMode === 'grid'
                ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'
                : 'space-y-2'
            }
            data-testid="collection-detail-project-list"
          >
            {filteredResolved.map(({ membership, project }) => (
              <LocalProjectCardItem
                key={project.id}
                project={project}
                viewMode={viewMode}
                isEditing={editingProjectId === project.id}
                editName={editProjectName}
                isRenaming={isRenamingProject}
                isConfirmingDelete={pendingDeleteProjectId === project.id}
                isDeleting={isDeletingProject}
                isBusy={busyProjectId === project.id}
                isSavingToCloud={savingToCloudId === project.id}
                isAuthenticated={isAuthenticated}
                renameInputRef={renameInputRef}
                onOpen={onOpenProject}
                onStartRename={handleStartRenameProject}
                onEditNameChange={setEditProjectName}
                onSaveRename={(proj) => void handleSaveProjectRename(proj)}
                onCancelRename={() => setEditingProjectId(null)}
                onDuplicate={(proj, e) => void handleDuplicateProjectItem(proj, e)}
                onExportZip={(proj, e) => void handleExportProjectZip(proj, e)}
                onSaveToCloud={(proj, e) => void handleSaveProjectToCloud(proj, e)}
                onManageCollections={(proj) => onManageProjectCollections(proj)}
                collectionCount={(collectionsByProject.get(project.id) ?? []).length}
                isPublishableInCollection={membership.publishable && !project.importSource?.isPrivate}
                onTogglePublishable={(proj) => {
                  if (proj.importSource?.isPrivate) {
                    toast.error('Projects imported from private GitHub repositories must stay private.');
                    return;
                  }
                  void setCollectionProjectPublishable(
                    activeCollection.id,
                    proj.id,
                    !membership.publishable,
                  ).then(async () => {
                    toast.success(
                      !membership.publishable
                        ? `"${proj.name}" marked publishable for sharing.`
                        : `"${proj.name}" marked private in sharing.`,
                    );
                    await onRefreshCollections();
                  });
                }}
                onRemoveFromCollection={(proj) => {
                  void removeProjectFromCollection(activeCollection.id, proj.id).then(
                    async (ok) => {
                      if (ok) {
                        toast.success(`Removed "${proj.name}" from "${activeCollection.name}".`);
                        await onRefreshCollections();
                      }
                    },
                  );
                }}
                onRequestDelete={(id) => setPendingDeleteProjectId(id)}
                onConfirmDelete={(proj) => void handleConfirmDeleteProject(proj)}
                onCancelDelete={() => setPendingDeleteProjectId(null)}
              />
            ))}
          </ul>
        )}

        {/* Shared Dialogs */}
        <CollectionEditorDialog
          isOpen={editorState.open}
          mode={editorState.mode}
          initialCollection={editorState.target}
          existingCollections={collections}
          isSubmitting={isSavingCollection}
          onClose={() => setEditorState({ open: false, mode: 'create', target: null })}
          onSubmit={handleSaveEditor}
        />

        <AddProjectsToCollectionDialog
          isOpen={Boolean(addProjectsTarget)}
          collection={addProjectsTarget}
          projects={projects}
          currentMemberIds={
            addProjectsTarget
              ? (membershipsByCollection.get(addProjectsTarget.id) ?? []).map((m) => m.projectId)
              : []
          }
          isSaving={isSavingMembers}
          onClose={() => setAddProjectsTarget(null)}
          onSaveMembers={handleSaveCollectionMembers}
          onCreateNewProject={onCreateNewProject}
        />

        <ShareCollectionDialog
          isOpen={Boolean(shareTargetCollection)}
          collection={shareTargetCollection}
          memberships={
            shareTargetCollection
              ? membershipsByCollection.get(shareTargetCollection.id) ?? []
              : []
          }
          localProjects={projects}
          cloudProjects={cloudProjects}
          isAuthenticated={isAuthenticated}
          isCloudConfigured={isCloudConfigured}
          isWorking={isShareWorking}
          onClose={() => setShareTargetId(null)}
          onSignIn={onSignIn}
          onTogglePublishable={async (projectId, nextVal) => {
            if (!shareTargetCollection) return;
            await setCollectionProjectPublishable(shareTargetCollection.id, projectId, nextVal);
            await onRefreshCollections();
          }}
          onSyncCloud={async () => {
            if (!shareTargetCollection) return;
            setIsShareWorking(true);
            try {
              const items = membershipsByCollection.get(shareTargetCollection.id) ?? [];
              const res = await syncCollectionToCloud(shareTargetCollection, items);
              await onRefreshCollections();
              toast.success(
                res.skippedLocalOnlyCount > 0
                  ? `Synced metadata (${res.syncedCloudProjectCount} cloud project(s) linked; ${res.skippedLocalOnlyCount} local-only kept private).`
                  : 'Collection synced to Private Cloud.',
              );
            } catch (err) {
              toast.error(err instanceof Error ? err.message : 'Cloud sync failed.');
            } finally {
              setIsShareWorking(false);
            }
          }}
          onPublish={async (publishableProjectIds) => {
            if (!shareTargetCollection) return;
            setIsShareWorking(true);
            try {
              const res = await publishCollection({
                collection: shareTargetCollection,
                publishableProjectIds,
                localProjects: projects,
                cloudProjects,
              });
              await onRefreshCollections();
              toast.success(
                `Published "${res.collection.name}" (${res.publishedProjectCount} project(s)).`,
              );
            } catch (err) {
              toast.error(err instanceof Error ? err.message : 'Failed to publish collection.');
            } finally {
              setIsShareWorking(false);
            }
          }}
          onUnpublish={async () => {
            if (!shareTargetCollection) return;
            setIsShareWorking(true);
            try {
              await unpublishCollection(shareTargetCollection);
              await onRefreshCollections();
              toast.success('Collection unpublished and public link revoked.');
            } catch (err) {
              toast.error(err instanceof Error ? err.message : 'Failed to unpublish collection.');
            } finally {
              setIsShareWorking(false);
            }
          }}
          onOpenPublicUrl={(slug) => {
            setShareTargetId(null);
            onOpenPublicCollection(slug);
          }}
        />

        <DeleteCollectionDialog
          isOpen={Boolean(deleteTarget)}
          collection={deleteTarget}
          projectCount={
            deleteTarget ? validCountByCollection.get(deleteTarget.id) ?? 0 : 0
          }
          isDeleting={isDeletingCollection}
          onClose={() => setDeleteTarget(null)}
          onConfirmDelete={handleConfirmDeleteCollection}
        />
      </div>
    );
  }

  // =========================================================================
  // RENDER MODE 4: COLLECTIONS LISTING VIEW (/app/collections)
  // =========================================================================
  const hasFilters = searchQuery.trim().length > 0 || visibilityFilter !== 'all';

  return (
    <div
      className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 space-y-5"
      data-testid="collections-view"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold text-content-primary">Collections</h1>
            <VscBadge tone="neutral" testId="collections-total-badge">
              {collections.length}
            </VscBadge>
          </div>
          <p className="mt-0.5 text-xs text-content-secondary">
            Organize local and cloud projects into private sets with optional revocable public sharing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAuthenticated && isCloudConfigured && (
            <VscButton
              variant="secondary"
              size="sm"
              loading={isPullingCloud}
              onClick={() => void handlePullCloudCollections()}
              icon={<Cloud className="h-3.5 w-3.5 text-accent" aria-hidden />}
              data-testid="collections-sync-cloud-btn"
            >
              Sync Cloud
            </VscButton>
          )}
          <VscButton
            variant="secondary"
            size="sm"
            onClick={onOpenProjects}
            icon={<FolderKanban className="h-3.5 w-3.5" aria-hidden />}
            data-testid="collections-browse-projects-btn"
          >
            Browse Projects
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => setEditorState({ open: true, mode: 'create', target: null })}
            icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
            data-testid="collections-new-btn"
          >
            New Collection
          </VscButton>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[6px] border border-stroke-subtle bg-surface-base p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-content-muted"
            aria-hidden
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search collections by name or description..."
            aria-label="Search collections"
            data-testid="collections-search-input"
            className="h-8 w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] pl-8 pr-7 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:border-accent focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear collections search"
              className="absolute right-2.5 top-2 text-content-muted hover:text-content-primary"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>

        <div className="w-36">
          <VscSelect
            value={visibilityFilter}
            onChange={(val) => setVisibilityFilter(val as 'all' | 'private' | 'public')}
            ariaLabel="Filter collections by visibility"
            testId="collections-visibility-filter"
            options={[
              { value: 'all', label: 'All Visibility' },
              { value: 'private', label: 'Private Only' },
              { value: 'public', label: 'Public Only' },
            ]}
          />
        </div>

        <div className="w-44">
          <VscSelect
            value={sortOption}
            onChange={(val) => handleSetSortOption(val as CollectionSortOption)}
            ariaLabel="Sort collections"
            testId="collections-sort-select"
            options={[
              { value: 'updated', label: 'Last Modified' },
              { value: 'name-asc', label: 'Name (A to Z)' },
              { value: 'name-desc', label: 'Name (Z to A)' },
              { value: 'created-desc', label: 'Created (Newest)' },
              { value: 'most-projects', label: 'Most Projects' },
            ]}
          />
        </div>

        <div className="inline-flex items-center rounded-[4px] border border-stroke-subtle bg-surface-raised p-0.5">
          <button
            type="button"
            onClick={() => handleSetViewMode('grid')}
            aria-label="Grid view"
            aria-pressed={viewMode === 'grid'}
            data-testid="collections-view-grid"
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
            data-testid="collections-view-list"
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

        {hasFilters && (
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearchQuery('');
              setVisibilityFilter('all');
            }}
            icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
            data-testid="collections-reset-filters-btn"
          >
            Reset
          </VscButton>
        )}
      </div>

      {/* Body States */}
      {isLoading ? (
        <div
          className="flex items-center justify-center gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base py-16 text-xs text-content-muted"
          data-testid="collections-loading"
        >
          <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
          Loading collections...
        </div>
      ) : loadError ? (
        <VscEmptyState
          testId="collections-error"
          icon={<AlertCircle className="h-5 w-5 text-danger" aria-hidden />}
          title="Unable to load collections"
          description={loadError}
          action={
            <VscButton
              variant="primary"
              size="sm"
              onClick={() => void onRefreshCollections()}
              icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
            >
              Retry
            </VscButton>
          }
        />
      ) : collections.length === 0 ? (
        <VscEmptyState
          testId="collections-empty"
          icon={<Folders className="h-5 w-5" aria-hidden />}
          title="No collections yet"
          description="Create a private collection to group related local workspaces, templates, and demos without duplicating project files."
          action={
            <>
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => setEditorState({ open: true, mode: 'create', target: null })}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
                data-testid="collections-empty-create-btn"
              >
                New Collection
              </VscButton>
              <VscButton
                variant="secondary"
                size="sm"
                onClick={onOpenProjects}
                icon={<FolderKanban className="h-3.5 w-3.5" aria-hidden />}
              >
                Browse Projects
              </VscButton>
            </>
          }
        />
      ) : filteredCollections.length === 0 ? (
        <VscEmptyState
          testId="collections-no-search-results"
          icon={<Search className="h-5 w-5" aria-hidden />}
          title="No matching collections"
          description="Adjust your search query or visibility filter to view your collections."
          action={
            <VscButton
              variant="primary"
              size="sm"
              onClick={() => {
                setSearchQuery('');
                setVisibilityFilter('all');
              }}
              icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
            >
              Clear Filters
            </VscButton>
          }
        />
      ) : (
        <ul
          className={
            viewMode === 'grid'
              ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'
              : 'space-y-2'
          }
          data-testid="collections-list"
        >
          {filteredCollections.map((col) => {
            const count = validCountByCollection.get(col.id) ?? 0;
            const colorMeta = COLLECTION_COLOR_META[col.color];
            const menuOpen = openMenuId === col.id;

            const renderMenu = () => (
              <div
                className="relative"
                ref={menuOpen ? menuWrapperRef : undefined}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => setOpenMenuId((prev) => (prev === col.id ? null : col.id))}
                  aria-label={`More actions for ${col.name}`}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  data-testid={`collection-menu-btn-${col.id}`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                >
                  <MoreVertical className="h-3.5 w-3.5" aria-hidden />
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    aria-label={`Actions for ${col.name}`}
                    data-testid={`collection-menu-${col.id}`}
                    className="absolute right-0 top-full z-40 mt-1 w-48 rounded-[6px] border border-[var(--vscode-menu-border)] bg-[var(--vscode-menu-background)] p-1 shadow-[var(--vscode-shadow-dropdown)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        onSelectCollection(col.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
                    >
                      <Folders className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>Open Collection</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        setAddProjectsTarget(col);
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
                    >
                      <FolderPlus className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>Add Projects</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        setEditorState({ open: true, mode: 'edit', target: col });
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
                    >
                      <Edit3 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>Rename / Edit</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        void handleDuplicateCollection(col);
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
                    >
                      <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>Duplicate</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        setShareTargetId(col.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
                    >
                      <Share2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>Share &amp; Visibility</span>
                    </button>
                    <div className="my-1 border-t border-[var(--vscode-menu-separatorBackground)]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuId(null);
                        setDeleteTarget(col);
                      }}
                      className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-danger hover:bg-danger-subtle"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>Delete Collection</span>
                    </button>
                  </div>
                )}
              </div>
            );

            if (viewMode === 'grid') {
              return (
                <li
                  key={col.id}
                  data-testid="collection-card-item"
                  data-collection-id={col.id}
                  className="list-none"
                >
                  <VscCard className="group flex h-full flex-col justify-between bg-surface-base p-3.5 hover:border-stroke-strong">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border ${colorMeta.iconSurfaceClass}`}
                        >
                          {renderCollectionIcon(col.icon, 'h-4 w-4')}
                        </span>
                        <div className="flex items-center gap-1">
                          <VscBadge
                            tone={col.visibility === 'public' ? 'success' : 'neutral'}
                            testId={`collection-visibility-badge-${col.id}`}
                          >
                            {col.visibility === 'public' ? (
                              <>
                                <Globe className="h-2.5 w-2.5" aria-hidden />
                                <span>Public</span>
                              </>
                            ) : (
                              <>
                                <Lock className="h-2.5 w-2.5" aria-hidden />
                                <span>Private</span>
                              </>
                            )}
                          </VscBadge>
                          {renderMenu()}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onSelectCollection(col.id)}
                        data-testid={`collection-open-btn-${col.id}`}
                        className="mt-3 block w-full rounded-[4px] text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <h2 className="truncate text-xs font-semibold text-content-primary transition-colors group-hover:text-accent">
                          {col.name}
                        </h2>
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-content-secondary">
                          {col.description || 'No description added.'}
                        </p>
                      </button>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-stroke-subtle pt-2.5">
                      <span
                        className="truncate text-[11px] text-content-muted"
                        data-testid={`collection-project-count-${col.id}`}
                      >
                        {count} project{count === 1 ? '' : 's'} · Updated{' '}
                        {formatCollectionTimestamp(col.updatedAt)}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => setAddProjectsTarget(col)}
                          aria-label={`Add projects to ${col.name}`}
                          title="Add projects"
                          className="rounded-[4px] p-1 text-content-muted hover:bg-surface-hover hover:text-content-primary"
                        >
                          <FolderPlus className="h-3.5 w-3.5" aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() => setShareTargetId(col.id)}
                          aria-label={`Share ${col.name}`}
                          title="Share & visibility"
                          className="rounded-[4px] p-1 text-content-muted hover:bg-surface-hover hover:text-accent"
                        >
                          <Share2 className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </VscCard>
                </li>
              );
            }

            return (
              <li
                key={col.id}
                data-testid="collection-card-item"
                data-collection-id={col.id}
                className="group relative flex items-center justify-between gap-3 rounded-[6px] border border-stroke-subtle bg-surface-base px-4 py-3 transition-colors hover:border-stroke-strong"
              >
                <button
                  type="button"
                  onClick={() => onSelectCollection(col.id)}
                  data-testid={`collection-open-btn-${col.id}`}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-[4px] text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                >
                  <span
                    className={`grid h-9 w-9 shrink-0 place-items-center rounded-[4px] border ${colorMeta.iconSurfaceClass}`}
                  >
                    {renderCollectionIcon(col.icon, 'h-4 w-4')}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-xs font-semibold text-content-primary group-hover:text-accent">
                        {col.name}
                      </span>
                      <VscBadge
                        tone={col.visibility === 'public' ? 'success' : 'neutral'}
                        testId={`collection-visibility-badge-${col.id}`}
                      >
                        {col.visibility === 'public' ? 'Public' : 'Private'}
                      </VscBadge>
                      <VscBadge tone="neutral" testId={`collection-project-count-${col.id}`}>
                        {count} project{count === 1 ? '' : 's'}
                      </VscBadge>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-content-muted">
                      {col.description ? `${col.description} · ` : ''}
                      Updated {formatCollectionTimestamp(col.updatedAt)}
                    </p>
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setAddProjectsTarget(col)}
                    aria-label={`Add projects to ${col.name}`}
                    title="Add projects"
                    className="hidden rounded-[4px] p-1.5 text-content-muted hover:bg-surface-hover hover:text-content-primary sm:inline-flex"
                  >
                    <FolderPlus className="h-3.5 w-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShareTargetId(col.id)}
                    aria-label={`Share ${col.name}`}
                    title="Share & visibility"
                    className="hidden rounded-[4px] p-1.5 text-content-muted hover:bg-surface-hover hover:text-accent sm:inline-flex"
                  >
                    <Share2 className="h-3.5 w-3.5" aria-hidden />
                  </button>
                  {renderMenu()}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="flex items-center gap-1.5 pt-1 text-[11px] text-content-muted">
        <HardDrive className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>
          Collections store local project references in IndexedDB without duplicating files.
          Deleting a collection never deletes its projects.
        </span>
      </p>

      {/* Dialogs */}
      <CollectionEditorDialog
        isOpen={editorState.open}
        mode={editorState.mode}
        initialCollection={editorState.target}
        existingCollections={collections}
        isSubmitting={isSavingCollection}
        onClose={() => setEditorState({ open: false, mode: 'create', target: null })}
        onSubmit={handleSaveEditor}
      />

      <AddProjectsToCollectionDialog
        isOpen={Boolean(addProjectsTarget)}
        collection={addProjectsTarget}
        projects={projects}
        currentMemberIds={
          addProjectsTarget
            ? (membershipsByCollection.get(addProjectsTarget.id) ?? []).map((m) => m.projectId)
            : []
        }
        isSaving={isSavingMembers}
        onClose={() => setAddProjectsTarget(null)}
        onSaveMembers={handleSaveCollectionMembers}
        onCreateNewProject={onCreateNewProject}
      />

      <ShareCollectionDialog
        isOpen={Boolean(shareTargetCollection)}
        collection={shareTargetCollection}
        memberships={
          shareTargetCollection
            ? membershipsByCollection.get(shareTargetCollection.id) ?? []
            : []
        }
        localProjects={projects}
        cloudProjects={cloudProjects}
        isAuthenticated={isAuthenticated}
        isCloudConfigured={isCloudConfigured}
        isWorking={isShareWorking}
        onClose={() => setShareTargetId(null)}
        onSignIn={onSignIn}
        onTogglePublishable={async (projectId, nextVal) => {
          if (!shareTargetCollection) return;
          const targetProject = projects.find((p) => p.id === projectId);
          if (targetProject?.importSource?.isPrivate) {
            toast.error('Projects imported from private GitHub repositories must stay private.');
            return;
          }
          await setCollectionProjectPublishable(shareTargetCollection.id, projectId, nextVal);
          await onRefreshCollections();
        }}
        onSyncCloud={async () => {
          if (!shareTargetCollection) return;
          setIsShareWorking(true);
          try {
            const items = membershipsByCollection.get(shareTargetCollection.id) ?? [];
            const res = await syncCollectionToCloud(shareTargetCollection, items);
            await onRefreshCollections();
            toast.success(
              res.skippedLocalOnlyCount > 0
                ? `Synced metadata (${res.syncedCloudProjectCount} cloud project(s) linked; ${res.skippedLocalOnlyCount} local-only kept private).`
                : 'Collection synced to Private Cloud.',
            );
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Cloud sync failed.');
          } finally {
            setIsShareWorking(false);
          }
        }}
        onPublish={async (publishableProjectIds) => {
          if (!shareTargetCollection) return;
          setIsShareWorking(true);
          try {
            const res = await publishCollection({
              collection: shareTargetCollection,
              publishableProjectIds,
              localProjects: projects,
              cloudProjects,
            });
            await onRefreshCollections();
            toast.success(
              `Published "${res.collection.name}" (${res.publishedProjectCount} project(s)).`,
            );
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to publish collection.');
          } finally {
            setIsShareWorking(false);
          }
        }}
        onUnpublish={async () => {
          if (!shareTargetCollection) return;
          setIsShareWorking(true);
          try {
            await unpublishCollection(shareTargetCollection);
            await onRefreshCollections();
            toast.success('Collection unpublished and public link revoked.');
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to unpublish collection.');
          } finally {
            setIsShareWorking(false);
          }
        }}
        onOpenPublicUrl={(slug) => {
          setShareTargetId(null);
          onOpenPublicCollection(slug);
        }}
      />

      <DeleteCollectionDialog
        isOpen={Boolean(deleteTarget)}
        collection={deleteTarget}
        projectCount={deleteTarget ? validCountByCollection.get(deleteTarget.id) ?? 0 : 0}
        isDeleting={isDeletingCollection}
        onClose={() => setDeleteTarget(null)}
        onConfirmDelete={handleConfirmDeleteCollection}
      />
    </div>
  );
};

export default DashboardCollectionsView;

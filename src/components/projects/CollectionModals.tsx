import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  FolderPlus,
  Folders,
  Github,
  Globe,
  Link2Off,
  Lock,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { ProjectRecord } from '../../services/projects/projectDatabase';
import type { CloudProjectRecord } from '../../services/projects/cloudProjectService';
import {
  COLLECTION_COLOR_KEYS,
  COLLECTION_DESCRIPTION_MAX_LENGTH,
  COLLECTION_ICON_KEYS,
  validateCollectionName,
  type CollectionColorKey,
  type CollectionIconKey,
  type CollectionMembershipRecord,
  type CollectionRecord,
} from '../../services/collections/collectionTypes';
import {
  COLLECTION_COLOR_META,
  COLLECTION_ICON_LABELS,
  renderCollectionIcon,
} from './collectionVisuals';
import { FRAMEWORK_DISPLAY_LABEL, renderProjectTypeIcon } from './dashboardTemplatesCatalog';
import { VscBadge, VscButton, VscDialog, VscEmptyState, VscInput } from '../ui/vscPrimitives';
import { publicCollectionUrl } from '../../utils/appRoutes';

export interface CollectionEditorDialogProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  initialCollection?: CollectionRecord | null;
  existingCollections: CollectionRecord[];
  isSubmitting?: boolean;
  onClose: () => void;
  onSubmit: (values: {
    name: string;
    description: string;
    icon: CollectionIconKey;
    color: CollectionColorKey;
  }) => Promise<void> | void;
}

export const CollectionEditorDialog: React.FC<CollectionEditorDialogProps> = ({
  isOpen,
  mode,
  initialCollection,
  existingCollections,
  isSubmitting = false,
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<CollectionIconKey>('folder');
  const [color, setColor] = useState<CollectionColorKey>('accent');
  const [error, setError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (mode === 'edit' && initialCollection) {
      setName(initialCollection.name);
      setDescription(initialCollection.description);
      setIcon(initialCollection.icon);
      setColor(initialCollection.color);
    } else {
      setName('');
      setDescription('');
      setIcon('folder');
      setColor('accent');
    }
    setError(null);
    const timer = window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [isOpen, mode, initialCollection]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateCollectionName(
      name,
      existingCollections,
      mode === 'edit' ? initialCollection?.id : undefined,
    );
    if (!validation.valid) {
      setError(validation.error || 'Invalid collection name.');
      return;
    }
    setError(null);
    await onSubmit({
      name: name.trim(),
      description: description.trim().slice(0, COLLECTION_DESCRIPTION_MAX_LENGTH),
      icon,
      color,
    });
  };

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={onClose}
      title={mode === 'create' ? 'New Collection' : 'Edit Collection'}
      subtitle={
        mode === 'create'
          ? 'Group related local or cloud projects without duplicating files.'
          : 'Update collection name, description, and visual badge.'
      }
      icon={<Folders className="h-4 w-4" aria-hidden />}
      testId="collection-editor-dialog"
      footer={
        <>
          <VscButton variant="ghost" size="sm" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            type="submit"
            form="collection-editor-form"
            loading={isSubmitting}
            data-testid="collection-editor-submit"
          >
            {mode === 'create' ? 'Create Collection' : 'Save Changes'}
          </VscButton>
        </>
      }
    >
      <form id="collection-editor-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <VscInput
          ref={nameInputRef}
          label="Collection Name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(null);
          }}
          placeholder="e.g. React Starters, Client Demos, Backend Labs"
          error={error ?? undefined}
          maxLength={100}
          data-testid="collection-name-input"
        />

        <div className="flex flex-col gap-1">
          <label
            htmlFor="collection-description-input"
            className="text-[11px] font-medium text-content-secondary"
          >
            Description (optional)
          </label>
          <textarea
            id="collection-description-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={COLLECTION_DESCRIPTION_MAX_LENGTH}
            rows={3}
            placeholder="Describe what belongs in this collection..."
            data-testid="collection-description-input"
            className="w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-2.5 py-2 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:border-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          />
          <span className="text-right text-[10px] text-content-muted">
            {description.length}/{COLLECTION_DESCRIPTION_MAX_LENGTH}
          </span>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-content-secondary">Icon</span>
          <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="Collection icon">
            {COLLECTION_ICON_KEYS.map((key) => {
              const selected = icon === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={COLLECTION_ICON_LABELS[key]}
                  onClick={() => setIcon(key)}
                  data-testid={`collection-icon-${key}`}
                  className={`flex flex-col items-center justify-center gap-1 rounded-[4px] border py-2 text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                    selected
                      ? 'border-accent bg-accent-subtle text-accent font-semibold'
                      : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
                  }`}
                >
                  {renderCollectionIcon(key, 'h-3.5 w-3.5')}
                  <span className="truncate">{COLLECTION_ICON_LABELS[key]}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-content-secondary">Color Accent</span>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Collection color">
            {COLLECTION_COLOR_KEYS.map((key) => {
              const selected = color === key;
              const meta = COLLECTION_COLOR_META[key];
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setColor(key)}
                  data-testid={`collection-color-${key}`}
                  className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                    selected
                      ? 'border-accent bg-accent-subtle text-content-primary font-semibold'
                      : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
                  }`}
                >
                  <span className={`h-2.5 w-2.5 rounded-full ${meta.swatchClass}`} aria-hidden />
                  <span>{meta.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {mode === 'create' && (
          <div className="flex items-center gap-2 rounded-[4px] border border-stroke-subtle bg-surface-base px-3 py-2 text-[11px] text-content-secondary">
            <Lock className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden />
            <span>New collections are private by default and stored locally in IndexedDB.</span>
          </div>
        )}
      </form>
    </VscDialog>
  );
};

export interface AddProjectsToCollectionDialogProps {
  isOpen: boolean;
  collection: CollectionRecord | null;
  projects: ProjectRecord[];
  currentMemberIds: string[];
  isSaving?: boolean;
  onClose: () => void;
  onSaveMembers: (projectIds: string[]) => Promise<void> | void;
  onCreateNewProject?: () => void;
}

export const AddProjectsToCollectionDialog: React.FC<AddProjectsToCollectionDialogProps> = ({
  isOpen,
  collection,
  projects,
  currentMemberIds,
  isSaving = false,
  onClose,
  onSaveMembers,
  onCreateNewProject,
}) => {
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const sessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const nextKey = isOpen ? collection?.id ?? '__open__' : null;
    if (sessionKeyRef.current === nextKey) return;
    sessionKeyRef.current = nextKey;
    if (!isOpen) return;
    setSearch('');
    setSelectedIds(new Set(currentMemberIds));
  }, [isOpen, collection?.id, currentMemberIds]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q));
  }, [projects, search]);

  const toggleProject = (projectId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={onClose}
      title={collection ? `Manage Projects in "${collection.name}"` : 'Add Projects'}
      subtitle="Select existing local projects to include in this collection."
      icon={<FolderPlus className="h-4 w-4" aria-hidden />}
      testId="add-projects-dialog"
      footer={
        <>
          <span className="mr-auto text-[11px] text-content-muted">
            {selectedIds.size} selected
          </span>
          <VscButton variant="ghost" size="sm" onClick={onClose} disabled={isSaving}>
            Cancel
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            loading={isSaving}
            onClick={() => void onSaveMembers(Array.from(selectedIds))}
            data-testid="add-projects-save-btn"
          >
            Save Selection
          </VscButton>
        </>
      }
    >
      {projects.length === 0 ? (
        <VscEmptyState
          testId="add-projects-empty"
          icon={<FolderPlus className="h-5 w-5" aria-hidden />}
          title="No local projects available"
          description="Create a project first, then organize it into one or more collections."
          action={
            onCreateNewProject && (
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => {
                  onClose();
                  onCreateNewProject();
                }}
                icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
              >
                New Project
              </VscButton>
            )
          }
        />
      ) : (
        <div className="space-y-3">
          <VscInput
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter projects by name..."
            aria-label="Filter projects"
            leadingIcon={<Search className="h-3.5 w-3.5" />}
            data-testid="add-projects-search"
          />

          <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1" data-testid="add-projects-list">
            {filteredProjects.length === 0 ? (
              <li className="rounded-[4px] border border-stroke-subtle bg-surface-base py-6 text-center text-xs text-content-muted">
                No projects match &quot;{search}&quot;.
              </li>
            ) : (
              filteredProjects.map((project) => {
                const checked = selectedIds.has(project.id);
                const framework = FRAMEWORK_DISPLAY_LABEL[project.projectType || 'plain'] || 'Static HTML';
                return (
                  <li key={project.id} className="list-none">
                    <button
                      type="button"
                      onClick={() => toggleProject(project.id)}
                      role="checkbox"
                      aria-checked={checked}
                      data-testid={`add-project-option-${project.id}`}
                      className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                        checked
                          ? 'border-accent bg-accent-subtle'
                          : 'border-stroke-subtle bg-surface-base hover:bg-surface-hover'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border ${
                            checked
                              ? 'border-accent bg-accent text-accent-fg'
                              : 'border-stroke-strong bg-surface-raised'
                          }`}
                          aria-hidden
                        >
                          {checked && <Check className="h-3 w-3" />}
                        </span>
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-surface-overlay text-content-secondary">
                          {renderProjectTypeIcon(project.projectType, 'h-3.5 w-3.5')}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-content-primary">
                            {project.name}
                          </div>
                          <div className="text-[11px] text-content-muted">
                            {framework} · {project.fileCount} file{project.fileCount === 1 ? '' : 's'}
                          </div>
                        </div>
                      </div>
                      <VscBadge tone={checked ? 'accent' : 'neutral'}>
                        {checked ? 'Included' : 'Add'}
                      </VscBadge>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </VscDialog>
  );
};

export interface ProjectCollectionsDialogProps {
  isOpen: boolean;
  project: ProjectRecord | null;
  collections: CollectionRecord[];
  assignedCollectionIds: string[];
  isSaving?: boolean;
  onClose: () => void;
  onSaveAssignments: (collectionIds: string[]) => Promise<void> | void;
  onQuickCreateCollection: (name: string) => Promise<CollectionRecord | null>;
}

export const ProjectCollectionsDialog: React.FC<ProjectCollectionsDialogProps> = ({
  isOpen,
  project,
  collections,
  assignedCollectionIds,
  isSaving = false,
  onClose,
  onSaveAssignments,
  onQuickCreateCollection,
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [newCollectionName, setNewCollectionName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const sessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const nextKey = isOpen ? project?.id ?? '__open__' : null;
    if (sessionKeyRef.current === nextKey) return;
    sessionKeyRef.current = nextKey;
    if (!isOpen) return;
    setSelectedIds(new Set(assignedCollectionIds));
    setNewCollectionName('');
  }, [isOpen, project?.id, assignedCollectionIds]);

  const toggleCollection = (collectionId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(collectionId)) next.delete(collectionId);
      else next.add(collectionId);
      return next;
    });
  };

  const handleQuickCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateCollectionName(newCollectionName, collections);
    if (!validation.valid) {
      toast.error(validation.error || 'Invalid collection name.');
      return;
    }
    setIsCreating(true);
    try {
      const created = await onQuickCreateCollection(newCollectionName.trim());
      if (created) {
        setSelectedIds((prev) => new Set([...prev, created.id]));
        setNewCollectionName('');
        toast.success(`Created collection "${created.name}".`);
      }
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={onClose}
      title={project ? `Collections for "${project.name}"` : 'Assign to Collections'}
      subtitle="A project can belong to multiple collections without duplicating files."
      icon={<Folders className="h-4 w-4" aria-hidden />}
      testId="project-collections-dialog"
      footer={
        <>
          <VscButton variant="ghost" size="sm" onClick={onClose} disabled={isSaving}>
            Cancel
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            loading={isSaving}
            onClick={() => void onSaveAssignments(Array.from(selectedIds))}
            data-testid="project-collections-save-btn"
          >
            Save Collections
          </VscButton>
        </>
      }
    >
      <div className="space-y-4">
        <form onSubmit={(e) => void handleQuickCreate(e)} className="flex items-end gap-2">
          <div className="flex-1">
            <VscInput
              label="Quick Create Collection"
              value={newCollectionName}
              onChange={(e) => setNewCollectionName(e.target.value)}
              placeholder="New collection name..."
              maxLength={100}
              data-testid="quick-create-collection-input"
            />
          </div>
          <VscButton
            type="submit"
            variant="secondary"
            size="sm"
            loading={isCreating}
            disabled={!newCollectionName.trim()}
            icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
            data-testid="quick-create-collection-btn"
          >
            Create
          </VscButton>
        </form>

        {collections.length === 0 ? (
          <div className="rounded-[4px] border border-stroke-subtle bg-surface-base py-6 text-center text-xs text-content-muted">
            No collections yet. Create one above to organize this project.
          </div>
        ) : (
          <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1" data-testid="project-collections-list">
            {collections.map((col) => {
              const checked = selectedIds.has(col.id);
              const colorMeta = COLLECTION_COLOR_META[col.color];
              return (
                <li key={col.id} className="list-none">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => toggleCollection(col.id)}
                    data-testid={`project-collection-toggle-${col.id}`}
                    className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                      checked
                        ? 'border-accent bg-accent-subtle'
                        : 'border-stroke-subtle bg-surface-base hover:bg-surface-hover'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border ${
                          checked
                            ? 'border-accent bg-accent text-accent-fg'
                            : 'border-stroke-strong bg-surface-raised'
                        }`}
                        aria-hidden
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border ${colorMeta.iconSurfaceClass}`}
                      >
                        {renderCollectionIcon(col.icon, 'h-3.5 w-3.5')}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-content-primary">
                          {col.name}
                        </div>
                        <div className="text-[11px] text-content-muted">
                          {col.visibility === 'public' ? 'Public collection' : 'Private collection'}
                        </div>
                      </div>
                    </div>
                    <VscBadge tone={col.visibility === 'public' ? 'success' : 'neutral'}>
                      {col.visibility === 'public' ? 'Public' : 'Private'}
                    </VscBadge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </VscDialog>
  );
};

export interface ShareCollectionDialogProps {
  isOpen: boolean;
  collection: CollectionRecord | null;
  memberships: CollectionMembershipRecord[];
  localProjects: ProjectRecord[];
  cloudProjects: CloudProjectRecord[];
  isAuthenticated: boolean;
  isCloudConfigured: boolean;
  isWorking?: boolean;
  onClose: () => void;
  onSignIn: () => void;
  onTogglePublishable: (projectId: string, publishable: boolean) => Promise<void> | void;
  onPublish: (publishableProjectIds: string[]) => Promise<void> | void;
  onUnpublish: () => Promise<void> | void;
  onSyncCloud: () => Promise<void> | void;
  onOpenPublicUrl: (slug: string) => void;
}

export const ShareCollectionDialog: React.FC<ShareCollectionDialogProps> = ({
  isOpen,
  collection,
  memberships,
  localProjects,
  cloudProjects,
  isAuthenticated,
  isCloudConfigured,
  isWorking = false,
  onClose,
  onSignIn,
  onTogglePublishable,
  onPublish,
  onUnpublish,
  onSyncCloud,
  onOpenPublicUrl,
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [isOpen, collection?.publicSlug]);

  const localById = useMemo(() => new Map(localProjects.map((p) => [p.id, p])), [localProjects]);
  const cloudById = useMemo(() => new Map(cloudProjects.map((p) => [p.id, p])), [cloudProjects]);

  const resolvedMembers = useMemo(
    () =>
      memberships
        .map((m) => {
          const local = localById.get(m.projectId);
          const cloud = cloudById.get(m.projectId);
          if (!local && !cloud) return null;
          return {
            membership: m,
            name: local?.name || cloud?.name || 'Untitled Project',
            projectType: local?.projectType || cloud?.project_type || 'plain',
            fileCount: local?.fileCount ?? cloud?.file_count ?? 0,
            isPrivateRepo: Boolean(local?.importSource?.isPrivate),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [memberships, localById, cloudById],
  );

  const selectedPublishableIds = resolvedMembers
    .filter((m) => m.membership.publishable && !m.isPrivateRepo)
    .map((m) => m.membership.projectId);

  const sharePath =
    collection?.visibility === 'public' && collection.publicSlug
      ? publicCollectionUrl(collection.publicSlug)
      : '';
  const fullShareUrl =
    sharePath && typeof window !== 'undefined'
      ? `${window.location.origin}${sharePath}`
      : sharePath;

  const handleCopy = async () => {
    if (!fullShareUrl) return;
    try {
      await navigator.clipboard.writeText(fullShareUrl);
      setCopied(true);
      toast.success('Public collection link copied.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Unable to copy link automatically.');
    }
  };

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={onClose}
      title={collection ? `Share "${collection.name}"` : 'Share Collection'}
      subtitle="Private by default. Control cloud sync and revocable public read-only links."
      icon={<Share2 className="h-4 w-4" aria-hidden />}
      testId="share-collection-dialog"
      maxWidthClass="max-w-xl"
      footer={
        <>
          <VscButton variant="ghost" size="sm" onClick={onClose} disabled={isWorking}>
            Close
          </VscButton>
          {isAuthenticated && isCloudConfigured && collection && (
            <>
              <VscButton
                variant="secondary"
                size="sm"
                loading={isWorking}
                onClick={() => void onSyncCloud()}
                icon={<Cloud className="h-3.5 w-3.5" aria-hidden />}
                data-testid="share-sync-cloud-btn"
              >
                Sync Metadata
              </VscButton>
              {collection.visibility === 'public' && (
                <VscButton
                  variant="danger"
                  size="sm"
                  loading={isWorking}
                  onClick={() => void onUnpublish()}
                  icon={<Link2Off className="h-3.5 w-3.5" aria-hidden />}
                  data-testid="share-unpublish-btn"
                >
                  Unpublish
                </VscButton>
              )}
              <VscButton
                variant="primary"
                size="sm"
                loading={isWorking}
                disabled={selectedPublishableIds.length === 0}
                onClick={() => void onPublish(selectedPublishableIds)}
                icon={<Globe className="h-3.5 w-3.5" aria-hidden />}
                data-testid="share-publish-btn"
              >
                {collection.visibility === 'public' ? 'Update Public Snapshot' : 'Publish Collection'}
              </VscButton>
            </>
          )}
        </>
      }
    >
      {collection && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-stroke-subtle bg-surface-base p-3">
            <div className="flex items-center gap-2">
              {collection.visibility === 'public' ? (
                <Globe className="h-4 w-4 text-success" aria-hidden />
              ) : (
                <Lock className="h-4 w-4 text-content-muted" aria-hidden />
              )}
              <div>
                <div className="text-xs font-semibold text-content-primary">
                  Visibility: {collection.visibility === 'public' ? 'Public Read-Only Link' : 'Private'}
                </div>
                <p className="text-[11px] text-content-muted">
                  {collection.visibility === 'public'
                    ? 'Anyone with the link can inspect or fork selected projects without login.'
                    : 'Visible only in your local workspace (and your private cloud if synced).'}
                </p>
              </div>
            </div>
            <VscBadge
              tone={collection.visibility === 'public' ? 'success' : 'neutral'}
              testId="share-visibility-badge"
            >
              {collection.visibility === 'public' ? 'Public' : 'Private'}
            </VscBadge>
          </div>

          {collection.visibility === 'public' && fullShareUrl && (
            <div
              className="space-y-2 rounded-[6px] border border-stroke-strong bg-surface-base p-3"
              data-testid="share-public-link-box"
            >
              <span className="block text-[11px] font-medium text-content-secondary">
                Public Read-Only URL
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={fullShareUrl}
                  aria-label="Public collection URL"
                  data-testid="share-public-url-input"
                  className="min-w-0 flex-1 rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--vscode-input-foreground)]"
                />
                <VscButton
                  variant="secondary"
                  size="xs"
                  onClick={() => void handleCopy()}
                  icon={copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  data-testid="share-copy-link-btn"
                >
                  {copied ? 'Copied' : 'Copy'}
                </VscButton>
                <VscButton
                  variant="ghost"
                  size="xs"
                  onClick={() => collection.publicSlug && onOpenPublicUrl(collection.publicSlug)}
                  icon={<ExternalLink className="h-3.5 w-3.5" />}
                  data-testid="share-open-public-btn"
                >
                  Preview
                </VscButton>
              </div>
            </div>
          )}

          {!isCloudConfigured ? (
            <div
              className="rounded-[6px] border border-stroke-subtle bg-surface-base p-3 text-xs text-content-secondary"
              data-testid="share-cloud-unconfigured"
            >
              <p className="font-semibold text-content-primary">Cloud sharing is not configured</p>
              <p className="mt-1 text-[11px] text-content-muted">
                Supabase environment configuration is absent in this build. Private local collections
                continue working offline without an account.
              </p>
            </div>
          ) : !isAuthenticated ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-stroke-subtle bg-surface-base p-3"
              data-testid="share-auth-required"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-content-primary">
                  Sign in required to publish public links
                </p>
                <p className="mt-0.5 text-[11px] text-content-muted">
                  Guest collections stay private in this browser. Sign in with GitHub to sync or
                  publish a revocable link.
                </p>
              </div>
              <VscButton
                variant="primary"
                size="xs"
                onClick={onSignIn}
                icon={<Github className="h-3.5 w-3.5" aria-hidden />}
                data-testid="share-signin-btn"
              >
                Sign in
              </VscButton>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-content-secondary">
                Select Projects to Expose Publicly ({selectedPublishableIds.length} of{' '}
                {resolvedMembers.length})
              </span>
            </div>

            <div className="flex items-start gap-2 rounded-[4px] border border-stroke-subtle bg-surface-base px-3 py-2 text-[11px] text-content-secondary">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden />
              <span>
                Only checked projects are published. Private projects stay hidden, and .env files,
                keys, tokens, and GitHub repo metadata are stripped automatically.
              </span>
            </div>

            {resolvedMembers.length === 0 ? (
              <div className="rounded-[4px] border border-stroke-subtle bg-surface-base py-5 text-center text-xs text-content-muted">
                Add at least one project to this collection before publishing.
              </div>
            ) : (
              <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1" data-testid="share-publishable-list">
                {resolvedMembers.map(({ membership, name, projectType, fileCount, isPrivateRepo }) => {
                  const checked = membership.publishable && !isPrivateRepo;
                  return (
                    <li key={membership.projectId} className="list-none">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        disabled={isWorking || isPrivateRepo}
                        onClick={() => !isPrivateRepo && void onTogglePublishable(membership.projectId, !checked)}
                        data-testid={`share-publishable-toggle-${membership.projectId}`}
                        className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60 disabled:cursor-not-allowed ${
                          checked
                            ? 'border-accent bg-accent-subtle'
                            : 'border-stroke-subtle bg-surface-base hover:bg-surface-hover'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border ${
                              checked
                                ? 'border-accent bg-accent text-accent-fg'
                                : 'border-stroke-strong bg-surface-raised'
                            }`}
                            aria-hidden
                          >
                            {checked && <Check className="h-3 w-3" />}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-content-primary">
                              {name}
                            </div>
                            <div className="text-[11px] text-content-muted">
                              {FRAMEWORK_DISPLAY_LABEL[projectType] || 'Static HTML'} · {fileCount}{' '}
                              file{fileCount === 1 ? '' : 's'}
                            </div>
                          </div>
                        </div>
                        <VscBadge tone={checked ? 'success' : 'neutral'}>
                          {isPrivateRepo ? 'Private Repo (Locked)' : checked ? 'Publishable' : 'Private'}
                        </VscBadge>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </VscDialog>
  );
};

export interface DeleteCollectionDialogProps {
  isOpen: boolean;
  collection: CollectionRecord | null;
  projectCount: number;
  isDeleting?: boolean;
  onClose: () => void;
  onConfirmDelete: () => Promise<void> | void;
}

export const DeleteCollectionDialog: React.FC<DeleteCollectionDialogProps> = ({
  isOpen,
  collection,
  projectCount,
  isDeleting = false,
  onClose,
  onConfirmDelete,
}) => (
  <VscDialog
    isOpen={isOpen}
    onClose={onClose}
    title="Delete Collection"
    subtitle={collection ? collection.name : undefined}
    icon={<AlertTriangle className="h-4 w-4 text-danger" aria-hidden />}
    testId="delete-collection-dialog"
    maxWidthClass="max-w-md"
    footer={
      <>
        <VscButton variant="ghost" size="sm" onClick={onClose} disabled={isDeleting}>
          Cancel
        </VscButton>
        <VscButton
          variant="danger"
          size="sm"
          loading={isDeleting}
          onClick={() => void onConfirmDelete()}
          icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
          data-testid="confirm-delete-collection-btn"
        >
          Delete Collection
        </VscButton>
      </>
    }
  >
    <div className="space-y-3 text-xs text-content-secondary">
      <p>
        Are you sure you want to delete{' '}
        <span className="font-semibold text-content-primary">
          {collection?.name || 'this collection'}
        </span>
        ?
      </p>
      <div className="rounded-[4px] border border-stroke-subtle bg-surface-base p-3 text-[11px] text-content-secondary">
        Deleting this collection removes only the grouping ({projectCount} linked project
        {projectCount === 1 ? '' : 's'}). Your local and cloud projects will NOT be deleted.
      </div>
    </div>
  </VscDialog>
);

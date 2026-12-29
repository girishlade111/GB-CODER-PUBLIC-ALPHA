import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Cloud,
  Copy,
  Download,
  Edit3,
  FolderMinus,
  Folders,
  Github,
  Globe,
  HardDrive,
  Lock,
  Loader2,
  MoreVertical,
  PanelsTopLeft,
  ShieldCheck,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { ProjectRecord } from '../../services/projects/projectDatabase';
import type { CloudProjectRecord } from '../../services/projects/cloudProjectService';
import { isLegacyPlainProject } from '../../services/projects/legacyProjectMigration';
import { VscBadge, VscCard } from '../ui/vscPrimitives';
import { FRAMEWORK_DISPLAY_LABEL, renderProjectTypeIcon } from './dashboardTemplatesSummary';

const formatRelativeTimestamp = (timestamp: number): string => {
  const elapsed = Date.now() - timestamp;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (elapsed < minute) return 'just now';
  if (elapsed < hour) {
    const minutes = Math.floor(elapsed / minute);
    return `${minutes}m ago`;
  }
  if (elapsed < day) {
    const hours = Math.floor(elapsed / hour);
    return `${hours}h ago`;
  }
  if (elapsed < 7 * day) {
    const days = Math.floor(elapsed / day);
    return `${days}d ago`;
  }

  return new Date(timestamp).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

export interface LocalProjectCardProps {
  project: ProjectRecord;
  viewMode: 'grid' | 'list';
  isEditing: boolean;
  editName: string;
  isRenaming: boolean;
  isConfirmingDelete: boolean;
  isDeleting: boolean;
  isBusy: boolean;
  isSavingToCloud: boolean;
  isAuthenticated: boolean;
  renameInputRef: React.RefObject<HTMLInputElement>;
  onOpen: (project: ProjectRecord) => void;
  onStartRename: (project: ProjectRecord, e: React.MouseEvent | React.KeyboardEvent) => void;
  onEditNameChange: (value: string) => void;
  onSaveRename: (project: ProjectRecord) => void;
  onCancelRename: () => void;
  onDuplicate: (project: ProjectRecord, e: React.MouseEvent) => void;
  onExportZip: (project: ProjectRecord, e: React.MouseEvent) => void;
  onSaveToCloud: (project: ProjectRecord, e: React.MouseEvent) => void;
  onManageCollections?: (project: ProjectRecord, e: React.MouseEvent) => void;
  onRecoverProject?: (project: ProjectRecord, e: React.MouseEvent) => void;
  collectionCount?: number;
  onRemoveFromCollection?: (project: ProjectRecord, e: React.MouseEvent) => void;
  isPublishableInCollection?: boolean;
  onTogglePublishable?: (project: ProjectRecord, e: React.MouseEvent) => void;
  onRequestDelete: (projectId: string) => void;
  onConfirmDelete: (project: ProjectRecord) => void;
  onCancelDelete: () => void;
}

export const LocalProjectCardItem: React.FC<LocalProjectCardProps> = ({
  project,
  viewMode,
  isEditing,
  editName,
  isRenaming,
  isConfirmingDelete,
  isDeleting,
  isBusy,
  isSavingToCloud,
  isAuthenticated,
  renameInputRef,
  onOpen,
  onStartRename,
  onEditNameChange,
  onSaveRename,
  onCancelRename,
  onDuplicate,
  onExportZip,
  onSaveToCloud,
  onManageCollections,
  onRecoverProject,
  collectionCount,
  onRemoveFromCollection,
  isPublishableInCollection,
  onTogglePublishable,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuPopupRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const updatePosition = () => {
      const btn = menuTriggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const menuWidth = 192;
      const approxHeight = menuPopupRef.current?.offsetHeight || 280;
      const spaceBelow = vh - rect.bottom - 8;
      const spaceAbove = rect.top - 8;
      const openUpward = spaceBelow < approxHeight && spaceAbove > spaceBelow;
      const maxH = Math.max(140, Math.min(360, openUpward ? spaceAbove : spaceBelow));
      const left = Math.max(8, Math.min(rect.right - menuWidth, vw - menuWidth - 8));
      setMenuStyle({
        position: 'fixed',
        left,
        width: menuWidth,
        maxHeight: maxH,
        top: openUpward ? undefined : rect.bottom + 4,
        bottom: openUpward ? vh - rect.top + 4 : undefined,
        zIndex: 100010,
        visibility: 'visible',
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(target) &&
        (!menuPopupRef.current || !menuPopupRef.current.contains(target))
      ) {
        setMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
        return;
      }
      if (!menuPopupRef.current) return;
      const items = Array.from(
        menuPopupRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
      );
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(currentIdx + 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(currentIdx - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  const frameworkLabel = FRAMEWORK_DISPLAY_LABEL[project.projectType || 'plain'] || 'Static HTML';
  const isLegacy = isLegacyPlainProject(project);

  const renderContextMenu = () => (
    <div className="relative" ref={menuContainerRef}>
      <button
        ref={menuTriggerRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setMenuOpen((open) => !open);
        }}
        aria-label={`More actions for ${project.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-testid={`project-menu-btn-${project.id}`}
        className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <MoreVertical className="h-3.5 w-3.5" aria-hidden />
      </button>

      {menuOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuPopupRef}
            role="menu"
            aria-label={`Actions for ${project.name}`}
            data-testid={`project-menu-${project.id}`}
            style={menuStyle}
            onClick={(e) => e.stopPropagation()}
            className="overflow-y-auto rounded-[6px] border border-[var(--vscode-menu-border)] bg-[var(--vscode-menu-background)] p-1 shadow-[var(--vscode-shadow-dropdown)]"
          >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              onOpen(project);
            }}
            className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
          >
            <PanelsTopLeft className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>Open in VS Code IDE</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={(e) => {
              setMenuOpen(false);
              onStartRename(project, e);
            }}
            className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
          >
            <Edit3 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>Rename</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isBusy}
            onClick={(e) => {
              setMenuOpen(false);
              onDuplicate(project, e);
            }}
            className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)] disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>Duplicate</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isBusy}
            onClick={(e) => {
              setMenuOpen(false);
              onExportZip(project, e);
            }}
            className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>Export ZIP</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isBusy || isSavingToCloud}
            onClick={(e) => {
              setMenuOpen(false);
              onSaveToCloud(project, e);
            }}
            className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)] disabled:opacity-50"
          >
            <UploadCloud className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{isAuthenticated ? 'Save to Private Cloud' : 'Cloud Backup (Sign in)'}</span>
          </button>
          {onRecoverProject && (
            <button
              type="button"
              role="menuitem"
              onClick={(e) => {
                setMenuOpen(false);
                onRecoverProject(project, e);
              }}
              data-testid={`project-menu-recover-${project.id}`}
              className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>Review &amp; Recover Files...</span>
            </button>
          )}
          {onManageCollections && (
            <button
              type="button"
              role="menuitem"
              onClick={(e) => {
                setMenuOpen(false);
                onManageCollections(project, e);
              }}
              data-testid={`project-menu-collections-${project.id}`}
              className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
            >
              <Folders className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>Add to Collection...</span>
            </button>
          )}
          {onTogglePublishable && (
            <button
              type="button"
              role="menuitem"
              onClick={(e) => {
                setMenuOpen(false);
                onTogglePublishable(project, e);
              }}
              data-testid={`project-menu-publishable-${project.id}`}
              className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
            >
              {isPublishableInCollection ? (
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
              ) : (
                <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden />
              )}
              <span>
                {isPublishableInCollection ? 'Keep Private in Share' : 'Allow in Public Share'}
              </span>
            </button>
          )}
          {onRemoveFromCollection && (
            <button
              type="button"
              role="menuitem"
              onClick={(e) => {
                setMenuOpen(false);
                onRemoveFromCollection(project, e);
              }}
              data-testid={`project-menu-remove-collection-${project.id}`}
              className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-menu-selectionBackground)] hover:text-[var(--vscode-menu-selectionForeground)]"
            >
              <FolderMinus className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>Remove from Collection</span>
            </button>
          )}
          <div className="my-1 border-t border-[var(--vscode-menu-separatorBackground)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              onRequestDelete(project.id);
            }}
            className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-xs text-danger hover:bg-danger-subtle"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>Delete</span>
          </button>
          </div>,
          document.body,
        )}
    </div>
  );

  const renderRenameEditor = () => (
    <div
      className="flex items-center gap-1.5 max-w-md"
      onClick={(e) => e.stopPropagation()}
    >
      <input
        ref={renameInputRef}
        type="text"
        value={editName}
        disabled={isRenaming}
        onChange={(e) => onEditNameChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSaveRename(project);
          if (e.key === 'Escape') onCancelRename();
        }}
        data-testid="dashboard-rename-input"
        aria-label="New project name"
        className="w-full rounded-[4px] border border-accent bg-[var(--vscode-input-background)] px-2.5 py-1 text-xs text-[var(--vscode-input-foreground)] outline-none"
      />
      <button
        type="button"
        onClick={() => onSaveRename(project)}
        disabled={isRenaming}
        data-testid="dashboard-rename-save"
        aria-label="Save project name"
        className="rounded-[4px] p-1 text-success hover:bg-success-subtle"
      >
        <Check className="h-3.5 w-3.5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={onCancelRename}
        disabled={isRenaming}
        data-testid="dashboard-rename-cancel"
        aria-label="Cancel rename"
        className="rounded-[4px] p-1 text-content-muted hover:bg-surface-hover hover:text-content-primary"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );

  const renderDeleteConfirm = () => (
    <div
      className="flex flex-wrap items-center gap-1.5"
      onClick={(e) => e.stopPropagation()}
    >
      <span className="text-[11px] text-content-secondary">Delete permanently?</span>
      <button
        type="button"
        onClick={() => onConfirmDelete(project)}
        disabled={isDeleting}
        data-testid="dashboard-confirm-delete"
        className="rounded-[4px] bg-danger px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
      >
        {isDeleting ? 'Deleting...' : 'Delete'}
      </button>
      <button
        type="button"
        onClick={onCancelDelete}
        disabled={isDeleting}
        data-testid="dashboard-cancel-delete"
        className="rounded-[4px] border border-stroke-subtle bg-surface-base px-2.5 py-1 text-[11px] font-medium text-content-secondary hover:bg-surface-hover"
      >
        Cancel
      </button>
    </div>
  );

  if (viewMode === 'grid') {
    return (
      <li
        data-testid="dashboard-project-item"
        data-project-id={project.id}
        className="list-none"
      >
        <VscCard className="group flex h-full flex-col justify-between p-3.5 bg-surface-base hover:border-stroke-strong">
          <div>
            <div className="flex items-start justify-between gap-2">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent"
                aria-hidden
              >
                {renderProjectTypeIcon(project.projectType, 'h-4 w-4')}
              </span>
              <div className="flex items-center gap-1">
                <VscBadge tone="neutral">
                  <HardDrive className="h-2.5 w-2.5" aria-hidden />
                  <span>Local</span>
                </VscBadge>
                {renderContextMenu()}
              </div>
            </div>

            <div className="mt-3">
              {isEditing ? (
                renderRenameEditor()
              ) : (
                <button
                  type="button"
                  onClick={() => onOpen(project)}
                  data-testid="dashboard-open-project"
                  className="block w-full text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded-[4px]"
                >
                  <h3 className="truncate text-xs font-semibold text-content-primary group-hover:text-accent transition-colors">
                    {project.name}
                  </h3>
                </button>
              )}

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <VscBadge tone="neutral" testId="project-framework-badge">
                  {frameworkLabel}
                </VscBadge>
                {isLegacy && (
                  <VscBadge tone="warning" testId="project-style-badge">
                    Legacy Static
                  </VscBadge>
                )}
                {typeof collectionCount === 'number' && collectionCount > 0 && (
                  <VscBadge tone="accent" testId={`project-collections-badge-${project.id}`}>
                    <Folders className="h-2.5 w-2.5" aria-hidden />
                    <span>{collectionCount}</span>
                  </VscBadge>
                )}
                {isPublishableInCollection && (
                  <VscBadge tone="success" testId={`project-publishable-badge-${project.id}`}>
                    <Globe className="h-2.5 w-2.5" aria-hidden />
                    <span>Publishable</span>
                  </VscBadge>
                )}
              </div>
            </div>
          </div>

          <div className="mt-3 border-t border-stroke-subtle pt-2.5">
            {isConfirmingDelete ? (
              renderDeleteConfirm()
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[11px] text-content-muted">
                  Opened {formatRelativeTimestamp(project.lastOpenedAt)} · {project.fileCount}{' '}
                  file{project.fileCount === 1 ? '' : 's'}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={(e) => onSaveToCloud(project, e)}
                    disabled={isBusy || isSavingToCloud}
                    aria-label={`Save ${project.name} to Cloud`}
                    data-testid={`dashboard-save-cloud-btn-${project.id}`}
                    title={
                      isAuthenticated
                        ? 'Save to Private Cloud'
                        : 'Sign in with GitHub to save to cloud'
                    }
                    className="rounded-[4px] p-1 text-content-muted hover:bg-surface-hover hover:text-accent disabled:opacity-50"
                  >
                    {isSavingToCloud ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden />
                    ) : (
                      <UploadCloud className="h-3.5 w-3.5" aria-hidden />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => onExportZip(project, e)}
                    disabled={isBusy}
                    aria-label={`Export ${project.name} as ZIP`}
                    data-testid={`dashboard-export-btn-${project.id}`}
                    title="Export ZIP"
                    className="rounded-[4px] p-1 text-content-muted hover:bg-surface-hover hover:text-content-primary disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
              </div>
            )}
          </div>
        </VscCard>
      </li>
    );
  }

  // List view
  return (
    <li
      data-testid="dashboard-project-item"
      data-project-id={project.id}
      className="group relative flex items-center justify-between gap-3 rounded-[6px] border border-stroke-subtle bg-surface-base px-4 py-3 transition-colors hover:border-stroke-strong"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          className="grid h-9 w-9 shrink-0 place-items-center rounded-[4px] bg-accent-subtle text-accent"
          aria-hidden
        >
          {renderProjectTypeIcon(project.projectType, 'h-4 w-4')}
        </span>

        <div className="min-w-0 flex-1">
          {isEditing ? (
            renderRenameEditor()
          ) : (
            <button
              type="button"
              onClick={() => onOpen(project)}
              data-testid="dashboard-open-project"
              className="block w-full truncate text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded-[4px]"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-xs font-semibold text-content-primary group-hover:text-accent transition-colors">
                  {project.name}
                </span>
                <VscBadge tone="neutral" testId="project-framework-badge">
                  {frameworkLabel}
                </VscBadge>
                <VscBadge tone="neutral">
                  <HardDrive className="h-2.5 w-2.5" aria-hidden />
                  <span>Local</span>
                </VscBadge>
                {isLegacy && (
                  <VscBadge tone="warning" testId="project-style-badge">
                    Legacy Static
                  </VscBadge>
                )}
                {typeof collectionCount === 'number' && collectionCount > 0 && (
                  <VscBadge tone="accent" testId={`project-collections-badge-${project.id}`}>
                    <Folders className="h-2.5 w-2.5" aria-hidden />
                    <span>{collectionCount}</span>
                  </VscBadge>
                )}
                {isPublishableInCollection && (
                  <VscBadge tone="success" testId={`project-publishable-badge-${project.id}`}>
                    <Globe className="h-2.5 w-2.5" aria-hidden />
                    <span>Publishable</span>
                  </VscBadge>
                )}
              </div>
              <span className="mt-0.5 block truncate text-[11px] text-content-muted">
                Opened {formatRelativeTimestamp(project.lastOpenedAt)} · {project.fileCount} file
                {project.fileCount === 1 ? '' : 's'}
              </span>
            </button>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {isConfirmingDelete ? (
          renderDeleteConfirm()
        ) : (
          <>
            <button
              type="button"
              onClick={(e) => onSaveToCloud(project, e)}
              disabled={isBusy || isSavingToCloud}
              aria-label={`Save ${project.name} to Cloud`}
              data-testid={`dashboard-save-cloud-btn-${project.id}`}
              title={
                isAuthenticated
                  ? 'Save to private Supabase Cloud Projects'
                  : 'Sign in with GitHub to enable cloud backup'
              }
              className="rounded-[4px] p-1.5 text-content-muted opacity-80 sm:opacity-0 transition-opacity hover:bg-surface-hover hover:text-accent group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-50"
            >
              {isSavingToCloud ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden />
              ) : (
                <UploadCloud className="h-3.5 w-3.5" aria-hidden />
              )}
            </button>
            <button
              type="button"
              onClick={(e) => onStartRename(project, e)}
              aria-label={`Rename ${project.name}`}
              data-testid={`dashboard-rename-btn-${project.id}`}
              title="Rename project"
              className="hidden sm:inline-flex rounded-[4px] p-1.5 text-content-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-content-primary group-hover:opacity-100 focus-visible:opacity-100"
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={(e) => onDuplicate(project, e)}
              disabled={isBusy}
              aria-label={`Duplicate ${project.name}`}
              data-testid={`dashboard-duplicate-btn-${project.id}`}
              title="Duplicate project"
              className="hidden sm:inline-flex rounded-[4px] p-1.5 text-content-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-content-primary group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={(e) => onExportZip(project, e)}
              disabled={isBusy}
              aria-label={`Export ${project.name} as ZIP`}
              data-testid={`dashboard-export-btn-${project.id}`}
              title="Export as ZIP"
              className="hidden sm:inline-flex rounded-[4px] p-1.5 text-content-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-content-primary group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onRequestDelete(project.id)}
              aria-label={`Delete ${project.name}`}
              data-testid={`dashboard-delete-btn-${project.id}`}
              title="Delete project"
              className="hidden sm:inline-flex rounded-[4px] p-1.5 text-content-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
            {renderContextMenu()}
          </>
        )}
      </div>
    </li>
  );
};

export interface CloudProjectCardProps {
  cloudProject: CloudProjectRecord;
  viewMode: 'grid' | 'list';
  isOpening: boolean;
  isConfirmingDelete: boolean;
  isDeleting: boolean;
  onOpen: (cloudProject: CloudProjectRecord) => void;
  onExportZip: (cloudProject: CloudProjectRecord, e: React.MouseEvent) => void;
  onRequestDelete: (id: string) => void;
  onConfirmDelete: (cloudProject: CloudProjectRecord) => void;
  onCancelDelete: () => void;
}

export const CloudProjectCardItem: React.FC<CloudProjectCardProps> = ({
  cloudProject,
  viewMode,
  isOpening,
  isConfirmingDelete,
  isDeleting,
  onOpen,
  onExportZip,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}) => {
  const frameworkLabel =
    FRAMEWORK_DISPLAY_LABEL[cloudProject.project_type || 'plain'] || 'Static HTML';
  const updatedMs = new Date(cloudProject.updated_at).getTime();

  return (
    <li
      data-testid="dashboard-cloud-project-item"
      data-cloud-project-id={cloudProject.id}
      className={
        viewMode === 'grid'
          ? 'list-none'
          : 'group relative flex items-center justify-between gap-3 rounded-[6px] border border-stroke-subtle bg-surface-base px-4 py-3 transition-colors hover:border-stroke-strong'
      }
    >
      <div
        className={
          viewMode === 'grid'
            ? 'flex h-full flex-col justify-between rounded-[6px] border border-stroke-subtle bg-surface-base p-3.5 hover:border-stroke-strong transition-colors'
            : 'flex min-w-0 flex-1 items-center justify-between gap-3'
        }
      >
        <div className="flex min-w-0 items-start gap-3">
          <span
            className="grid h-9 w-9 shrink-0 place-items-center rounded-[4px] bg-accent-subtle text-accent"
            aria-hidden
          >
            <Cloud className="h-4 w-4" />
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-content-primary">
                {cloudProject.name}
              </span>
              <VscBadge tone="accent">Rev {cloudProject.cloud_revision}</VscBadge>
              <VscBadge tone="neutral">{frameworkLabel}</VscBadge>
              {cloudProject.editor_style === 'plain' && (
                <VscBadge tone="warning">Legacy Static</VscBadge>
              )}
              {cloudProject.source_repo_full_name && (
                <VscBadge tone="neutral">
                  <Github className="h-2.5 w-2.5" aria-hidden />
                  <span className="truncate max-w-[110px]">
                    {cloudProject.source_repo_full_name}
                  </span>
                </VscBadge>
              )}
            </div>
            <span className="mt-0.5 block truncate text-[11px] text-content-muted">
              Updated {formatRelativeTimestamp(updatedMs)} · {cloudProject.file_count} file
              {cloudProject.file_count === 1 ? '' : 's'} · Private Supabase Cloud
            </span>
          </div>
        </div>

        <div
          className={
            viewMode === 'grid'
              ? 'mt-3 flex items-center justify-end gap-1.5 border-t border-stroke-subtle pt-2.5'
              : 'flex shrink-0 items-center gap-1.5'
          }
        >
          {isConfirmingDelete ? (
            <>
              <span className="text-[11px] text-content-secondary">Delete from cloud?</span>
              <button
                type="button"
                onClick={() => onConfirmDelete(cloudProject)}
                disabled={isDeleting}
                data-testid="dashboard-confirm-delete-cloud"
                className="rounded-[4px] bg-danger px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {isDeleting ? 'Deleting...' : 'Delete'}
              </button>
              <button
                type="button"
                onClick={onCancelDelete}
                disabled={isDeleting}
                className="rounded-[4px] border border-stroke-subtle bg-surface-base px-2.5 py-1 text-[11px] font-medium text-content-secondary hover:bg-surface-hover"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onOpen(cloudProject)}
                disabled={isOpening}
                data-testid={`dashboard-open-cloud-btn-${cloudProject.id}`}
                className="inline-flex items-center gap-1.5 rounded-[4px] bg-accent px-2.5 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-hover transition-colors disabled:opacity-50"
              >
                {isOpening ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    <span>Opening...</span>
                  </>
                ) : (
                  <>
                    <PanelsTopLeft className="h-3.5 w-3.5" aria-hidden />
                    <span>Open in IDE</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={(e) => onExportZip(cloudProject, e)}
                aria-label={`Export ${cloudProject.name} as ZIP`}
                title="Export cloud project as ZIP"
                className="rounded-[4px] p-1.5 text-content-muted hover:bg-surface-hover hover:text-content-primary"
              >
                <Download className="h-3.5 w-3.5" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => onRequestDelete(cloudProject.id)}
                aria-label={`Delete ${cloudProject.name} from Cloud`}
                title="Delete from Supabase Cloud"
                className="rounded-[4px] p-1.5 text-content-muted hover:bg-surface-hover hover:text-danger"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>
    </li>
  );
};

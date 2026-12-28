import React from 'react';
import { FolderOpen, RotateCcw, X } from 'lucide-react';

export interface RecoverableProjectSummary {
  id: string;
  name: string;
}

export interface WorkspaceRestorePromptProps {
  isOpen: boolean;
  projects: RecoverableProjectSummary[];
  activeProjectName?: string | null;
  /** When true, renders inline inside a coordinated status stack instead of fixed-positioned. */
  inline?: boolean;
  onRestore: () => void;
  onDismiss: () => void;
}

/**
 * Non-destructive workspace restore banner/modal shown after a browser reload
 * when previously opened projects are detected in metadata.
 *
 * Declining restoration never deletes saved IndexedDB project records.
 * Restoring never auto-launches heavy browser runtimes.
 */
export const WorkspaceRestorePrompt: React.FC<WorkspaceRestorePromptProps> = ({
  isOpen,
  projects,
  activeProjectName,
  inline = false,
  onRestore,
  onDismiss,
}) => {
  if (!isOpen || projects.length === 0) return null;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    }
  };

  const containerClass = inline
    ? 'w-full rounded-[6px] border border-stroke-strong bg-surface-raised p-4 text-xs text-content-primary shadow-2xl'
    : 'fixed bottom-4 right-4 z-40 w-[calc(100%-2rem)] max-w-sm rounded-[6px] border border-stroke-strong bg-surface-raised p-4 text-xs text-content-primary shadow-2xl';

  return (
    <div
      role="region"
      aria-label="Restore previous workspace"
      data-testid="workspace-restore-prompt"
      onKeyDown={handleKeyDown}
      className={containerClass}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <RotateCcw className="h-4 w-4 shrink-0 text-accent" aria-hidden />
          <h2 className="text-xs font-semibold text-content-primary">
            Restore previous workspace ({projects.length} project{projects.length === 1 ? '' : 's'})
          </h2>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss restore prompt"
          data-testid="workspace-restore-dismiss-x"
          className="rounded-[2px] p-0.5 text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      <p className="mb-2 text-[11px] leading-relaxed text-content-secondary">
        Reopen your last workspace tabs without starting runtimes automatically. Declining keeps all saved projects intact.
      </p>

      <ul className="mb-3 max-h-28 space-y-1 overflow-y-auto rounded-[4px] border border-stroke-subtle bg-surface-base p-2">
        {projects.map((proj) => (
          <li
            key={proj.id}
            className="flex items-center justify-between gap-2 text-[11px] text-content-primary"
            data-testid={`restore-project-item-${proj.id}`}
          >
            <span className="flex items-center gap-1.5 truncate">
              <FolderOpen className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
              <span className="truncate">{proj.name}</span>
            </span>
            {activeProjectName && proj.name === activeProjectName && (
              <span className="shrink-0 rounded-[2px] border border-stroke-subtle px-1 text-[10px] text-content-secondary">
                Active
              </span>
            )}
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onDismiss}
          data-testid="workspace-restore-decline-btn"
          className="rounded-[3px] border border-stroke-subtle bg-surface-base px-3 py-1.5 text-[11px] text-content-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          Not Now
        </button>
        <button
          type="button"
          onClick={onRestore}
          data-testid="workspace-restore-accept-btn"
          className="rounded-[3px] bg-accent px-3 py-1.5 text-[11px] font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          Restore Workspace
        </button>
      </div>
    </div>
  );
};

export default WorkspaceRestorePrompt;

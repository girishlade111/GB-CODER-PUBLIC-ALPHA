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
  onRestore,
  onDismiss,
}) => {
  if (!isOpen || projects.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Restore previous workspace"
      data-testid="workspace-restore-prompt"
      className="fixed bottom-4 right-4 z-[9000] w-[calc(100%-2rem)] max-w-sm rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] p-4 text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl"
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <RotateCcw className="h-4 w-4 shrink-0 text-[var(--vscode-button-background,#0078d4)]" />
          <h2 className="text-xs font-semibold">
            Restore previous workspace ({projects.length} project{projects.length === 1 ? '' : 's'})
          </h2>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss restore prompt"
          data-testid="workspace-restore-dismiss-x"
          className="rounded-[2px] p-0.5 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <p className="mb-2 text-[11px] leading-relaxed text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
        Reopen your last workspace tabs without starting runtimes automatically. Declining keeps all saved projects intact.
      </p>

      <ul className="mb-3 max-h-28 space-y-1 overflow-y-auto rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2">
        {projects.map((proj) => (
          <li
            key={proj.id}
            className="flex items-center justify-between gap-2 text-[11px]"
            data-testid={`restore-project-item-${proj.id}`}
          >
            <span className="flex items-center gap-1.5 truncate">
              <FolderOpen className="h-3 w-3 shrink-0 opacity-70" />
              <span className="truncate">{proj.name}</span>
            </span>
            {activeProjectName && proj.name === activeProjectName && (
              <span className="shrink-0 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1 text-[10px] opacity-80">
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
          className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-3 py-1.5 text-[11px] hover:bg-white/10"
        >
          Not Now
        </button>
        <button
          type="button"
          onClick={onRestore}
          data-testid="workspace-restore-accept-btn"
          className="rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-[11px] font-medium text-[var(--vscode-button-foreground,#ffffff)] hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)]"
        >
          Restore Workspace
        </button>
      </div>
    </div>
  );
};

export default WorkspaceRestorePrompt;

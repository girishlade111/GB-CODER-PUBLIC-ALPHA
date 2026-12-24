import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, Save, Trash2, X } from 'lucide-react';

export interface CloseAllProjectItem {
  id: string;
  name: string;
  dirtyCount: number;
}

export interface CloseAllProjectsModalProps {
  isOpen: boolean;
  projects: CloseAllProjectItem[];
  isSaving?: boolean;
  failedProjects?: Array<{ id: string; name: string; reason: string }>;
  onSaveAllAndClose: () => void;
  onDiscardAllAndClose: () => void;
  onCancel: () => void;
}

export const CloseAllProjectsModal: React.FC<CloseAllProjectsModalProps> = ({
  isOpen,
  projects,
  isSaving = false,
  failedProjects = [],
  onSaveAllAndClose,
  onDiscardAllAndClose,
  onCancel,
}) => {
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    if (!isOpen) setConfirmDiscard(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, isSaving, onCancel]);

  if (!isOpen) return null;

  const dirtyProjects = projects.filter((p) => p.dirtyCount > 0);

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="close-all-projects-title"
      data-testid="close-all-projects-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] p-4 text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <h2 id="close-all-projects-title" className="text-sm font-semibold">
              Close all {projects.length} open project tabs
            </h2>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            aria-label="Cancel close all"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className="text-[11px] leading-relaxed text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
          Closing workspace tabs never deletes permanent saved projects or checkpoints.
          {dirtyProjects.length > 0
            ? ` ${dirtyProjects.length} project(s) have unsaved changes (each is saved independently).`
            : ''}
        </p>

        <ul className="max-h-36 space-y-1 overflow-y-auto rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2 text-[11px]">
          {projects.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2">
              <span className="truncate">{p.name}</span>
              <span className={p.dirtyCount > 0 ? 'text-amber-300' : 'opacity-60'}>
                {p.dirtyCount > 0 ? `${p.dirtyCount} unsaved` : 'Clean'}
              </span>
            </li>
          ))}
        </ul>

        {failedProjects.length > 0 && (
          <div
            role="alert"
            data-testid="close-all-failed-banner"
            className="rounded-[4px] border border-red-500/50 bg-red-950/60 px-3 py-2 text-[11px] text-red-200 space-y-1"
          >
            <div className="font-medium">Could not save all projects. Affected tabs remain open:</div>
            {failedProjects.map((fp) => (
              <div key={fp.id}>
                {fp.name}: {fp.reason}
              </div>
            ))}
          </div>
        )}

        {confirmDiscard && (
          <div className="rounded-[4px] border border-amber-500/50 bg-amber-950/50 px-3 py-2 text-[11px] text-amber-200">
            Confirm discard: all unsaved edits in the listed tabs will be lost.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            data-testid="close-all-cancel-btn"
            className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-3 py-1.5 text-xs hover:bg-white/10"
          >
            Cancel
          </button>

          {dirtyProjects.length > 0 &&
            (!confirmDiscard ? (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setConfirmDiscard(true)}
                data-testid="close-all-discard-btn"
                className="flex items-center gap-1.5 rounded-[3px] border border-red-500/40 bg-red-950/40 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/60"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Discard All</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSaving}
                onClick={onDiscardAllAndClose}
                data-testid="close-all-confirm-discard-btn"
                className="flex items-center gap-1.5 rounded-[3px] border border-red-500/70 bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-600"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Confirm Discard</span>
              </button>
            ))}

          <button
            type="button"
            disabled={isSaving}
            onClick={onSaveAllAndClose}
            data-testid="close-all-save-btn"
            className="flex items-center gap-1.5 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)] disabled:opacity-60"
          >
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            <span>{dirtyProjects.length > 0 ? 'Save All & Close' : 'Close All'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default CloseAllProjectsModal;

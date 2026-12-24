import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, Save, Trash2, X } from 'lucide-react';

export interface CloseProjectConfirmModalProps {
  isOpen: boolean;
  projectName: string;
  dirtyCount: number;
  errorMessage?: string | null;
  isSaving?: boolean;
  onSaveAndClose: () => void;
  onDiscardAndClose: () => void;
  onCancel: () => void;
}

export const CloseProjectConfirmModal: React.FC<CloseProjectConfirmModalProps> = ({
  isOpen,
  projectName,
  dirtyCount,
  errorMessage,
  isSaving = false,
  onSaveAndClose,
  onDiscardAndClose,
  onCancel,
}) => {
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setConfirmDiscard(false);
    }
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

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="close-project-dialog-title"
      data-testid="close-project-confirm-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] p-4 text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <h2 id="close-project-dialog-title" className="text-sm font-semibold">
              Unsaved changes in {projectName}
            </h2>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            aria-label="Cancel closing project"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className="mb-3 leading-relaxed text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
          This project tab has {dirtyCount} unsaved file{dirtyCount === 1 ? '' : 's'}. Closing the tab does not delete the saved project or its checkpoints.
        </p>

        {errorMessage && (
          <div
            className="mb-3 rounded-[4px] border border-red-500/50 bg-red-950/60 px-3 py-2 text-[11px] text-red-200"
            data-testid="close-project-error"
            role="alert"
          >
            {errorMessage}
          </div>
        )}

        {confirmDiscard && (
          <div className="mb-3 rounded-[4px] border border-amber-500/50 bg-amber-950/50 px-3 py-2 text-[11px] text-amber-200">
            Confirm discard: unsaved edits in {projectName} will be lost when this tab closes.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            data-testid="close-project-cancel-btn"
            className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-transparent px-3 py-1.5 text-xs hover:bg-white/10 disabled:opacity-50"
          >
            Cancel
          </button>

          {!confirmDiscard ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => setConfirmDiscard(true)}
              data-testid="close-project-discard-btn"
              className="flex items-center gap-1.5 rounded-[3px] border border-red-500/40 bg-red-950/40 px-3 py-1.5 text-xs text-red-200 hover:bg-red-900/60 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Discard Changes</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isSaving}
              onClick={onDiscardAndClose}
              data-testid="close-project-confirm-discard-btn"
              className="flex items-center gap-1.5 rounded-[3px] border border-red-500/70 bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-600 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Confirm Discard</span>
            </button>
          )}

          <button
            type="button"
            disabled={isSaving}
            onClick={onSaveAndClose}
            data-testid="close-project-save-btn"
            className="flex items-center gap-1.5 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-xs font-medium text-[var(--vscode-button-foreground,#ffffff)] hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)] disabled:opacity-60"
          >
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            <span>{isSaving ? 'Saving...' : 'Save & Close'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default CloseProjectConfirmModal;

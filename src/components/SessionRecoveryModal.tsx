import React, { useEffect, useRef } from 'react';
import { AlertCircle, RotateCcw, Trash2, Code2, X, FilePlus2 } from 'lucide-react';

interface SessionRecoveryModalProps {
  lastSavedAt: string;
  onRestore: () => void;
  onStartFresh: () => void;
  onDiscardDraft?: () => void;
  onDismiss?: () => void;
  onViewDiff?: () => void;
  hasActiveProject?: boolean;
  activeProjectName?: string | null;
}

const SessionRecoveryModal: React.FC<SessionRecoveryModalProps> = ({
  lastSavedAt,
  onRestore,
  onStartFresh,
  onDiscardDraft,
  onDismiss,
  onViewDiff,
  hasActiveProject = false,
  activeProjectName = null,
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const restoreBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    restoreBtnRef.current?.focus();
    return () => {
      previousFocusRef.current?.focus();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && onDismiss) {
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
        return;
      }
      if (event.key === 'Tab' && modalRef.current) {
        const focusables = modalRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onDismiss]);

  const timeAgo = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffInMinutes = Math.floor((now.getTime() - date.getTime()) / 60000);
    
    if (diffInMinutes < 1) return 'just now';
    if (diffInMinutes < 60) return `${diffInMinutes} minute${diffInMinutes === 1 ? '' : 's'} ago`;
    const diffInHours = Math.floor(diffInMinutes / 60);
    if (diffInHours < 24) return `${diffInHours} hour${diffInHours === 1 ? '' : 's'} ago`;
    return date.toLocaleDateString();
  };

  const projectLabel = activeProjectName || 'your current project';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-recovery-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismiss?.();
      }}
    >
      <div ref={modalRef} className="w-full max-w-md p-6 rounded-lg border border-stroke-dark bg-product">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-md bg-accent/10">
              <AlertCircle className="w-6 h-6 text-accent" />
            </div>
            <h2
              id="session-recovery-title"
              className="font-sans text-[18px] font-medium text-content-on-dark"
            >
              {hasActiveProject ? 'Unsaved Draft Found' : 'Session Recovered'}
            </h2>
          </div>
          {onDismiss && (
            <button
              type="button"
              data-testid="session-recovery-dismiss-btn"
              onClick={onDismiss}
              aria-label="Dismiss recovery prompt without discarding saved data"
              className="p-1.5 rounded-md text-content-on-dark-soft hover:text-content-on-dark hover:bg-product-elevated transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <p className="mb-6 text-content-on-dark-soft text-sm">
          {hasActiveProject
            ? `We found an unsaved draft from your last session (${timeAgo(lastSavedAt)}). Discarding it only clears the draft and keeps "${projectLabel}" intact.`
            : `We found unsaved work from your last session (${timeAgo(lastSavedAt)}). Would you like to restore it?`}
        </p>

        <div className="flex flex-col gap-3">
          <button
            ref={restoreBtnRef}
            type="button"
            data-testid="session-recovery-restore-btn"
            onClick={onRestore}
            className="flex items-center justify-center gap-2 w-full py-2.5 px-4 bg-accent hover:bg-accent-hover text-content-on-dark rounded-md font-medium transition-colors text-sm"
          >
            <RotateCcw className="w-4 h-4" />
            {hasActiveProject ? 'Restore Unsaved Draft' : 'Restore Session'}
          </button>

          {hasActiveProject && onDiscardDraft && (
            <button
              type="button"
              data-testid="session-recovery-discard-draft-btn"
              onClick={onDiscardDraft}
              className="flex items-center justify-center gap-2 w-full py-2 px-4 rounded-md font-medium transition-colors border border-stroke-dark bg-product-elevated hover:bg-product-active text-content-on-dark text-sm"
            >
              <Trash2 className="w-4 h-4" />
              Discard Draft & Keep Project
            </button>
          )}
          
          <div className="flex gap-3">
            {onViewDiff && (
              <button
                type="button"
                data-testid="session-recovery-diff-btn"
                onClick={onViewDiff}
                className="flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-md font-medium transition-colors border border-stroke-dark bg-product-elevated hover:bg-product-active text-content-on-dark-soft hover:text-content-on-dark text-sm"
              >
                <Code2 className="w-4 h-4" />
                View Diff
              </button>
            )}
            
            {hasActiveProject ? (
              <button
                type="button"
                data-testid="session-recovery-new-blank-btn"
                onClick={onStartFresh}
                className="flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-md font-medium transition-colors border border-stroke-dark bg-transparent hover:bg-product-elevated text-content-on-dark-soft hover:text-content-on-dark text-sm"
              >
                <FilePlus2 className="w-4 h-4" />
                New Blank Project
              </button>
            ) : (
              <button
                type="button"
                data-testid="session-recovery-start-fresh-btn"
                onClick={onStartFresh}
                className="flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-md font-medium transition-colors bg-danger hover:bg-danger/90 text-white text-sm"
              >
                <Trash2 className="w-4 h-4 text-white" />
                Start Fresh
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SessionRecoveryModal;

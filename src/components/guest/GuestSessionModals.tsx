import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, FlaskConical, Info, Save, Trash2, X } from 'lucide-react';
import { VscBadge, VscButton } from '../ui/vscPrimitives';
import type { GuestStarterKind } from '../../services/guest/guestSessionStore';

function useDialogFocusTrap(
  isOpen: boolean,
  containerRef: React.RefObject<HTMLDivElement | null>,
  onEscape: () => void,
  onRestoreFocus?: () => void,
): void {
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onRestoreRef = useRef(onRestoreFocus);
  onRestoreRef.current = onRestoreFocus;

  useEffect(() => {
    if (!isOpen) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
    ) {
      lastFocusedRef.current = active;
    } else {
      lastFocusedRef.current = null;
    }

    const focusTimer = window.setTimeout(() => {
      const container = containerRef.current;
      if (!container) return;
      const firstInput = container.querySelector<HTMLElement>(
        'input:not([disabled]), button:not([disabled])',
      );
      firstInput?.focus();
    }, 10);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onEscapeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown, true);
      const prev = lastFocusedRef.current;
      if (prev && prev.isConnected) {
        window.requestAnimationFrame(() => prev.focus());
      } else if (onRestoreRef.current) {
        window.requestAnimationFrame(() => onRestoreRef.current?.());
      }
    };
  }, [isOpen, containerRef]);
}

export interface StartGuestSessionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStart: (options: { name: string; starterKind: GuestStarterKind }) => void;
}

export const StartGuestSessionModal: React.FC<StartGuestSessionModalProps> = ({
  isOpen,
  onClose,
  onStart,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [name, setName] = useState('Guest Scratchpad');
  const [starterKind, setStarterKind] = useState<GuestStarterKind>('sample-static');

  useDialogFocusTrap(isOpen, dialogRef, onClose);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    onStart({
      name: name.trim() || 'Guest Scratchpad',
      starterKind,
    });
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="guest-session-start-modal"
        className="w-full max-w-lg rounded-lg border border-stroke-strong bg-surface-raised p-5 text-content-primary shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <FlaskConical className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-semibold text-content-primary">
                Start Disposable Guest Session
              </h2>
              <p id={descId} className="mt-0.5 text-xs text-content-secondary">
                Temporary in-memory workspace. No account or backend required.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Start Guest Session dialog"
            className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="rounded border border-stroke-subtle bg-surface-base p-3">
            <div className="flex items-center gap-2 font-medium text-content-primary">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              Available in Guest Session
            </div>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-content-secondary">
              <li>Create, edit, rename, duplicate, and delete temporary files and folders.</li>
              <li>Syntax highlighting and sandboxed static HTML/CSS/JS live preview.</li>
              <li>In-memory session save (Ctrl+S), explicit Export ZIP, and Save as New Project.</li>
              <li>Independent per browser tab without touching your normal projects.</li>
            </ul>
          </div>

          <div className="rounded border border-stroke-subtle bg-surface-base p-3">
            <div className="flex items-center gap-2 font-medium text-content-primary">
              <Info className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              Disabled or Discarded for Isolation
            </div>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-content-secondary">
              <li>Browser reload or closing the tab discards all temporary guest content.</li>
              <li>Permanent checkpoints, file timeline, database studio, Git, cloud sync, WebContainer, and inherited credentials/BYOK keys are disabled.</li>
              <li>This is not browser incognito mode and does not clear browser history, downloads, or network logs.</li>
            </ul>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3 pt-1">
            <div>
              <label
                htmlFor="guest-session-name-input"
                className="mb-1 block text-xs font-medium text-content-primary"
              >
                Temporary Workspace Name
              </label>
              <input
                id="guest-session-name-input"
                type="text"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-testid="guest-start-name-input"
                className="w-full rounded border border-stroke-strong bg-surface-base px-2.5 py-1.5 text-xs text-content-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="Guest Scratchpad"
              />
            </div>

            <fieldset>
              <legend className="mb-1 text-xs font-medium text-content-primary">
                Starter Template (Offline Static)
              </legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex cursor-pointer items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-xs hover:border-stroke-strong">
                  <input
                    type="radio"
                    name="guest-starter"
                    value="sample-static"
                    checked={starterKind === 'sample-static'}
                    onChange={() => setStarterKind('sample-static')}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block font-medium text-content-primary">Sample HTML/CSS/JS</span>
                    <span className="block text-content-muted">Interactive counter demo</span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-xs hover:border-stroke-strong">
                  <input
                    type="radio"
                    name="guest-starter"
                    value="blank-static"
                    checked={starterKind === 'blank-static'}
                    onChange={() => setStarterKind('blank-static')}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block font-medium text-content-primary">Blank Static Starter</span>
                    <span className="block text-content-muted">Minimal index, style, script</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <VscButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={onClose}
                data-testid="guest-start-cancel-btn"
              >
                Cancel
              </VscButton>
              <VscButton
                type="submit"
                variant="primary"
                size="sm"
                data-testid="guest-start-confirm-btn"
                icon={<FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                Start Guest Session
              </VscButton>
            </div>
          </form>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export interface SaveGuestProjectModalProps {
  isOpen: boolean;
  defaultName: string;
  fileCount: number;
  error: string | null;
  isSaving: boolean;
  onClose: () => void;
  onConfirm: (name: string) => void;
}

export const SaveGuestProjectModal: React.FC<SaveGuestProjectModalProps> = ({
  isOpen,
  defaultName,
  fileCount,
  error,
  isSaving,
  onClose,
  onConfirm,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [name, setName] = useState(defaultName);

  useEffect(() => {
    if (isOpen) {
      setName(defaultName);
    }
  }, [isOpen, defaultName]);

  useDialogFocusTrap(isOpen, dialogRef, () => {
    if (!isSaving) onClose();
  });

  if (!isOpen || typeof document === 'undefined') return null;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    onConfirm(name.trim());
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="guest-save-project-modal"
        className="w-full max-w-md rounded-lg border border-stroke-strong bg-surface-raised p-5 text-content-primary shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={titleId} className="text-base font-semibold text-content-primary">
              Save Guest Work as New Project
            </h2>
            <p id={descId} className="mt-0.5 text-xs text-content-secondary">
              Creates a fresh permanent project with {fileCount} source {fileCount === 1 ? 'file' : 'files'}. No temporary session metadata or credentials are copied.
            </p>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            aria-label="Close Save as New Project dialog"
            className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label
              htmlFor="guest-save-project-name"
              className="mb-1 block text-xs font-medium text-content-primary"
            >
              New Project Name
            </label>
            <input
              id="guest-save-project-name"
              type="text"
              maxLength={100}
              disabled={isSaving}
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="guest-save-name-input"
              className="w-full rounded border border-stroke-strong bg-surface-base px-2.5 py-1.5 text-xs text-content-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>

          {error && (
            <div
              role="alert"
              data-testid="guest-save-error"
              className="flex items-start gap-2 rounded border border-danger/50 bg-surface-base p-2.5 text-xs text-danger"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <VscButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={isSaving}
              onClick={onClose}
              data-testid="guest-save-cancel-btn"
            >
              Cancel
            </VscButton>
            <VscButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={isSaving || !name.trim()}
              data-testid="guest-save-confirm-btn"
              icon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              {isSaving ? 'Saving...' : 'Create Project'}
            </VscButton>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
};

export interface EndGuestSessionModalProps {
  isOpen: boolean;
  sessionName: string;
  fileCount: number;
  hasUserEdits: boolean;
  onCancel: () => void;
  onSaveAsProject: () => void;
  onExportZip: () => void;
  onConfirmEnd: () => void;
}

export const EndGuestSessionModal: React.FC<EndGuestSessionModalProps> = ({
  isOpen,
  sessionName,
  fileCount,
  hasUserEdits,
  onCancel,
  onSaveAsProject,
  onExportZip,
  onConfirmEnd,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useDialogFocusTrap(isOpen, dialogRef, onCancel);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="guest-end-session-modal"
        className="w-full max-w-md rounded-lg border border-stroke-strong bg-surface-raised p-5 text-content-primary shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-content-primary">
              End Disposable Guest Session?
            </h2>
            <p id={descId} className="mt-1 text-xs text-content-secondary">
              Ending &quot;{sessionName}&quot; discards {fileCount} temporary {fileCount === 1 ? 'file' : 'files'} from memory.
              {hasUserEdits ? ' Your temporary edits have not been saved as a permanent project.' : ''}
              {' '}Your normal projects and browser storage will remain untouched.
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <VscBadge tone="warning">Temporary data only</VscBadge>
          <span className="text-xs text-content-muted">Permanent projects are not affected.</span>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <VscButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={onCancel}
            data-testid="guest-end-cancel-btn"
          >
            Cancel
          </VscButton>
          <VscButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={onExportZip}
            data-testid="guest-end-export-btn"
          >
            Export ZIP
          </VscButton>
          <VscButton
            type="button"
            variant="primary"
            size="sm"
            onClick={onSaveAsProject}
            data-testid="guest-end-save-btn"
          >
            Save as New Project
          </VscButton>
          <VscButton
            type="button"
            variant="danger"
            size="sm"
            onClick={onConfirmEnd}
            data-testid="guest-end-confirm-btn"
            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Discard &amp; End Session
          </VscButton>
        </div>
      </div>
    </div>,
    document.body,
  );
};

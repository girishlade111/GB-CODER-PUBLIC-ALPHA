import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export type WorkbenchModalRequest =
  | {
      kind: 'input';
      title: string;
      description?: string;
      label: string;
      placeholder?: string;
      initialValue?: string;
      confirmLabel: string;
      validate?: (value: string) => string | null;
      onConfirm: (value: string) => void | Promise<void>;
    }
  | {
      kind: 'confirm';
      title: string;
      description: string;
      confirmLabel: string;
      destructive?: boolean;
      onConfirm: () => void | Promise<void>;
    }
  | {
      kind: 'save-discard-cancel';
      title: string;
      description: string;
      saveLabel?: string;
      discardLabel?: string;
      cancelLabel?: string;
      onSave: () => boolean | void | Promise<boolean | void>;
      onDiscard: () => void | Promise<void>;
    }
  | {
      kind: 'about';
      title: string;
      version: string;
      details: Array<{ label: string; value: string }>;
    };

interface WorkbenchActionModalProps {
  request: WorkbenchModalRequest | null;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

export const WorkbenchActionModal: React.FC<WorkbenchActionModalProps> = ({
  request,
  onClose,
  onRestoreFocus,
}) => {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!request) return;
    setError(null);
    setIsSubmitting(false);
    if (request.kind === 'input') {
      setValue(request.initialValue ?? '');
      const t = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
      return () => clearTimeout(t);
    } else {
      const t = setTimeout(() => {
        confirmBtnRef.current?.focus();
      }, 20);
      return () => clearTimeout(t);
    }
  }, [request]);

  const dismiss = () => {
    if (isSubmitting) return;
    onClose();
    requestAnimationFrame(() => onRestoreFocus?.());
  };

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  if (!request || typeof document === 'undefined') return null;

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isSubmitting) return;
    if (request.kind === 'input') {
      const trimmed = value.trim();
      const validationError = request.validate ? request.validate(trimmed) : null;
      if (validationError) {
        setError(validationError);
        inputRef.current?.focus();
        return;
      }
      setIsSubmitting(true);
      try {
        await request.onConfirm(trimmed);
        onClose();
        requestAnimationFrame(() => onRestoreFocus?.());
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsSubmitting(false);
      }
    } else if (request.kind === 'confirm') {
      setIsSubmitting(true);
      try {
        await request.onConfirm();
        onClose();
        requestAnimationFrame(() => onRestoreFocus?.());
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsSubmitting(false);
      }
    } else {
      dismiss();
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[99998] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workbench-action-modal-title"
      data-testid="workbench-action-modal"
      onClick={dismiss}
    >
      <div
        className="w-full max-w-md rounded-[6px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-[var(--vscode-menu-foreground,#cccccc)] shadow-[var(--vscode-shadow-dialog)] overflow-hidden font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--vscode-sideBar-border,#333333)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-2.5">
          <h2 id="workbench-action-modal-title" className="text-xs font-semibold text-[var(--vscode-editor-foreground,#e5e5e5)]">
            {request.title}
          </h2>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Close dialog"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.08))] hover:text-[var(--vscode-editor-foreground,#e5e5e5)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {request.kind === 'input' && (
          <form onSubmit={handleSubmit} className="space-y-3 p-4 text-xs">
            {request.description && (
              <p className="text-[11px] leading-relaxed text-[var(--vscode-tab-inactiveForeground,#a0a0a0)]">
                {request.description}
              </p>
            )}
            <div className="space-y-1.5">
              <label htmlFor="workbench-action-input" className="block text-[11px] font-medium">
                {request.label}
              </label>
              <input
                ref={inputRef}
                id="workbench-action-input"
                type="text"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={request.placeholder}
                data-testid="workbench-action-input"
                className="w-full rounded-[3px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1e1e1e)] px-2.5 py-1.5 text-xs text-[var(--vscode-input-foreground,#e5e5e5)] outline-none focus:border-[var(--vscode-focusBorder,#007fd4)]"
              />
              {error && (
                <p role="alert" className="text-[11px] text-[var(--vscode-inputValidation-errorForeground,#f48771)]">
                  {error}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={dismiss}
                className="rounded-[3px] border border-[var(--vscode-sideBar-border,#3c3c3c)] px-3 py-1.5 text-[11px] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.08))]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                data-testid="workbench-action-confirm"
                className="rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-[11px] font-medium text-[var(--vscode-button-foreground,#ffffff)] hover:opacity-90 disabled:opacity-50"
              >
                {request.confirmLabel}
              </button>
            </div>
          </form>
        )}

        {request.kind === 'confirm' && (
          <div className="space-y-4 p-4 text-xs">
            <p className="leading-relaxed text-[var(--vscode-menu-foreground,#cccccc)]">
              {request.description}
            </p>
            {error && (
              <p role="alert" className="text-[11px] text-[var(--vscode-inputValidation-errorForeground,#f48771)]">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={dismiss}
                className="rounded-[3px] border border-[var(--vscode-sideBar-border,#3c3c3c)] px-3 py-1.5 text-[11px] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.08))]"
              >
                Cancel
              </button>
              <button
                ref={confirmBtnRef}
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleSubmit()}
                data-testid="workbench-action-confirm"
                className={`rounded-[3px] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50 ${
                  request.destructive
                    ? 'bg-red-600'
                    : 'bg-[var(--vscode-button-background,#0078d4)]'
                }`}
              >
                {request.confirmLabel}
              </button>
            </div>
          </div>
        )}

        {request.kind === 'save-discard-cancel' && (
          <div className="space-y-4 p-4 text-xs">
            <p className="leading-relaxed text-[var(--vscode-menu-foreground,#cccccc)]">
              {request.description}
            </p>
            {error && (
              <p role="alert" className="text-[11px] text-[var(--vscode-inputValidation-errorForeground,#f48771)]">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={dismiss}
                data-testid="workbench-action-cancel"
                className="rounded-[3px] border border-[var(--vscode-sideBar-border,#3c3c3c)] px-3 py-1.5 text-[11px] hover:bg-[var(--vscode-list-hoverBackground,rgba(255,255,255,0.08))] disabled:opacity-50"
              >
                {request.cancelLabel ?? 'Cancel'}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={async () => {
                  if (isSubmitting) return;
                  setIsSubmitting(true);
                  setError(null);
                  try {
                    await request.onDiscard();
                    onClose();
                    requestAnimationFrame(() => onRestoreFocus?.());
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setIsSubmitting(false);
                  }
                }}
                data-testid="workbench-action-discard"
                className="rounded-[3px] bg-red-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {request.discardLabel ?? "Don't Save"}
              </button>
              <button
                ref={confirmBtnRef}
                type="button"
                disabled={isSubmitting}
                onClick={async () => {
                  if (isSubmitting) return;
                  setIsSubmitting(true);
                  setError(null);
                  try {
                    const result = await request.onSave();
                    if (result === false) {
                      setError('Save failed. Your changes were kept open so you do not lose edits.');
                      return;
                    }
                    onClose();
                    requestAnimationFrame(() => onRestoreFocus?.());
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setIsSubmitting(false);
                  }
                }}
                data-testid="workbench-action-save"
                className="rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {request.saveLabel ?? 'Save'}
              </button>
            </div>
          </div>
        )}

        {request.kind === 'about' && (
          <div className="space-y-3 p-4 text-xs">
            <div className="text-sm font-semibold text-[var(--vscode-editor-foreground,#e5e5e5)]">
              GB Coder IDE
            </div>
            <div className="text-[11px] text-[var(--vscode-tab-inactiveForeground,#a0a0a0)]">
              Version {request.version}
            </div>
            <dl className="divide-y divide-[var(--vscode-sideBar-border,#333333)] rounded-[4px] border border-[var(--vscode-sideBar-border,#333333)]">
              {request.details.map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-4 px-3 py-1.5 text-[11px]">
                  <dt className="text-[var(--vscode-tab-inactiveForeground,#a0a0a0)]">{row.label}</dt>
                  <dd className="truncate font-mono text-[var(--vscode-editor-foreground,#e5e5e5)]">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex justify-end pt-1">
              <button
                ref={confirmBtnRef}
                type="button"
                onClick={dismiss}
                className="rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};

export default WorkbenchActionModal;

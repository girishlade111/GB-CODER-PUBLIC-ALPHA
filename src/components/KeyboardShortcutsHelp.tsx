import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Keyboard, Search, X } from 'lucide-react';
import {
  ACTIVE_KEYBOARD_SHORTCUTS,
  SHORTCUT_CATEGORIES,
  detectIsMac,
  formatShortcutKeys,
} from '../constants/keyboardShortcuts';

export interface KeyboardShortcutsHelpProps {
  isOpen: boolean;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const KeyboardShortcutsHelp: React.FC<KeyboardShortcutsHelpProps> = ({
  isOpen,
  onClose,
  onRestoreFocus,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const titleId = useId();
  const descriptionId = useId();
  const searchInputId = useId();

  const modalRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  const isMac = useMemo(() => detectIsMac(), []);

  const restoreFocus = useCallback(() => {
    const previous = lastFocusedRef.current;
    lastFocusedRef.current = null;
    if (
      previous &&
      previous.isConnected &&
      previous !== document.body &&
      previous !== document.documentElement &&
      !previous.closest('[data-testid="command-palette-modal"]')
    ) {
      previous.focus();
      return;
    }
    onRestoreFocus?.();
  }, [onRestoreFocus]);

  const handleDismiss = useCallback(() => {
    onClose();
    requestAnimationFrame(() => restoreFocus());
  }, [onClose, restoreFocus]);

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement &&
      !active.closest('[data-testid="command-palette-modal"]') &&
      !active.closest('[data-testid="keyboard-shortcuts-modal"]')
    ) {
      lastFocusedRef.current = active;
    } else {
      lastFocusedRef.current = null;
    }
    searchInputRef.current?.focus();
    const rafId = requestAnimationFrame(() => {
      if (modalRef.current && !modalRef.current.contains(document.activeElement)) {
        searchInputRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handleDismiss();
        return;
      }
      if (event.key === 'Tab' && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 || rect.height > 0;
        });
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement as HTMLElement | null;
        if (!current || !modalRef.current.contains(current)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && current === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && current === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, handleDismiss]);

  const filteredSections = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return SHORTCUT_CATEGORIES.map((category) => {
      const shortcuts = ACTIVE_KEYBOARD_SHORTCUTS.filter((item) => {
        if (item.category !== category) return false;
        if (!query) return true;
        const displayKeys = formatShortcutKeys(item.keys, isMac).toLowerCase();
        return (
          item.description.toLowerCase().includes(query) ||
          item.keys.toLowerCase().includes(query) ||
          displayKeys.includes(query) ||
          item.context.toLowerCase().includes(query) ||
          item.id.toLowerCase().includes(query) ||
          (item.availability?.toLowerCase().includes(query) ?? false)
        );
      });
      return { category, shortcuts };
    }).filter((section) => section.shortcuts.length > 0);
  }, [searchQuery, isMac]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/60 p-3 sm:p-6"
      onClick={handleDismiss}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-testid="keyboard-shortcuts-modal"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-[6px] border border-stroke-strong bg-surface-raised text-content-primary shadow-[var(--vscode-shadow-dialog)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stroke-subtle bg-surface-base px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-start gap-2.5">
            <Keyboard className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id={titleId} className="font-sans text-base font-semibold text-content-primary sm:text-lg">
                Keyboard Shortcuts
              </h2>
              <p id={descriptionId} className="mt-0.5 text-xs text-content-secondary">
                Active shortcuts for {isMac ? 'macOS' : 'Windows/Linux'}. Some chords depend on editor or view context.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Close Keyboard Shortcuts dialog"
            className="shrink-0 rounded-[4px] p-1.5 text-content-secondary transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Search */}
        <div className="shrink-0 border-b border-stroke-subtle bg-surface-base/60 px-4 py-3 sm:px-6">
          <label htmlFor={searchInputId} className="sr-only">
            Search keyboard shortcuts
          </label>
          <div className="flex items-center gap-2 rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-3 py-1.5 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent">
            <Search className="h-4 w-4 shrink-0 text-content-muted" aria-hidden="true" />
            <input
              ref={searchInputRef}
              id={searchInputId}
              type="text"
              placeholder="Search shortcuts, commands, or context..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="min-w-0 flex-1 border-none bg-transparent text-xs text-[var(--vscode-input-foreground)] outline-none placeholder:text-[var(--vscode-input-placeholderForeground)] sm:text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="shrink-0 rounded-[4px] p-0.5 text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {filteredSections.length === 0 ? (
            <div
              role="status"
              className="rounded-[4px] border border-stroke-subtle bg-surface-base px-4 py-10 text-center text-sm text-content-secondary"
            >
              No shortcuts found for &quot;{searchQuery}&quot;.
            </div>
          ) : (
            <div className="space-y-6">
              {filteredSections.map((section) => (
                <section key={section.category} aria-label={section.category}>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-content-secondary">
                    {section.category}
                  </h3>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {section.shortcuts.map((shortcut) => (
                      <div
                        key={shortcut.id}
                        data-shortcut-id={shortcut.id}
                        className="flex min-w-0 items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-base px-3 py-2.5 transition-colors hover:border-stroke-strong hover:bg-surface-hover"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-xs font-medium text-content-primary sm:text-sm">
                            {shortcut.description}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center rounded-[4px] border border-stroke-subtle bg-surface-overlay px-1.5 py-0.5 text-[10px] font-medium leading-none text-content-secondary">
                              {shortcut.context}
                            </span>
                            {shortcut.availability && (
                              <span className="text-[11px] leading-snug text-content-muted">
                                {shortcut.availability}
                              </span>
                            )}
                          </div>
                        </div>
                        <kbd className="shrink-0 whitespace-nowrap rounded-[4px] border border-stroke-strong bg-surface-overlay px-2 py-1 font-mono text-[11px] font-medium text-content-primary">
                          {formatShortcutKeys(shortcut.keys, isMac)}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default KeyboardShortcutsHelp;

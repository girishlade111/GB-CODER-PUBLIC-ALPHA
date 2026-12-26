import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Info,
  Plus,
  Search,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import {
  type ExternalLibrary,
  validateExternalLibraryUrl,
  validateNewExternalLibrary,
} from '../services/externalLibraryValidation';
import { VscSelect } from './ui/vscPrimitives';

export interface ExternalLibraryPersistResult {
  ok: boolean;
  error?: string;
}

export interface ExternalLibraryManagerProps {
  isOpen: boolean;
  onClose: () => void;
  libraries: ExternalLibrary[];
  onLibrariesChange: (
    libraries: ExternalLibrary[],
  ) => void | ExternalLibraryPersistResult | Promise<ExternalLibraryPersistResult>;
  projectName?: string;
  projectType?: 'plain' | 'react' | 'vue';
  supportsExternalLibraries?: boolean;
  unsupportedReason?: string;
  onRestoreFocus?: () => void;
  persistenceMode?: 'project' | 'legacy';
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const POPULAR_LIBRARIES: ReadonlyArray<{
  name: string;
  url: string;
  type: 'css' | 'js';
  description: string;
}> = [
  { name: 'Bootstrap', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css', type: 'css', description: 'CSS Framework' },
  { name: 'Tailwind CSS', url: 'https://cdn.tailwindcss.com', type: 'css', description: 'Utility-first CSS Framework' },
  { name: 'jQuery', url: 'https://code.jquery.com/jquery-3.7.1.min.js', type: 'js', description: 'JavaScript Library' },
  { name: 'React', url: 'https://unpkg.com/react@18/umd/react.development.js', type: 'js', description: 'JavaScript Library' },
  { name: 'Vue.js', url: 'https://unpkg.com/vue@3/dist/vue.global.js', type: 'js', description: 'JavaScript Framework' },
  { name: 'Font Awesome', url: 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css', type: 'css', description: 'Icon Library' },
  { name: 'Chart.js', url: 'https://cdn.jsdelivr.net/npm/chart.js', type: 'js', description: 'JavaScript Charting' },
  { name: 'AOS (Animate On Scroll)', url: 'https://unpkg.com/aos@2.3.1/dist/aos.css', type: 'css', description: 'CSS Animation Library' },
  { name: 'AOS JS', url: 'https://unpkg.com/aos@2.3.1/dist/aos.js', type: 'js', description: 'JavaScript Animation Library' },
  { name: 'SweetAlert2', url: 'https://cdn.jsdelivr.net/npm/sweetalert2@11/dist/sweetalert2.min.css', type: 'css', description: 'JavaScript Alert Library' },
  { name: 'SweetAlert2 JS', url: 'https://cdn.jsdelivr.net/npm/sweetalert2@11/dist/sweetalert2.min.js', type: 'js', description: 'JavaScript Alert Library' },
];

const ExternalLibraryManager: React.FC<ExternalLibraryManagerProps> = ({
  isOpen,
  onClose,
  libraries,
  onLibrariesChange,
  projectName,
  projectType,
  supportsExternalLibraries = true,
  unsupportedReason,
  onRestoreFocus,
  persistenceMode = 'project',
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customType, setCustomType] = useState<'css' | 'js'>('css');
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const titleId = useId();
  const descriptionId = useId();
  const searchInputId = useId();
  const customUrlInputId = useId();
  const customUrlErrorId = useId();

  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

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
    setValidationError(null);
    setStatusMessage(null);
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement &&
      !active.closest('[data-testid="command-palette-modal"]') &&
      !active.closest('[data-testid="external-library-manager-modal"]')
    ) {
      lastFocusedRef.current = active;
    } else {
      lastFocusedRef.current = null;
    }
    closeBtnRef.current?.focus();
    const rafId = requestAnimationFrame(() => {
      if (modalRef.current && !modalRef.current.contains(document.activeElement)) {
        closeBtnRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        handleDismiss();
        return;
      }
      if (event.key === 'Tab' && modalRef.current) {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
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
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, handleDismiss]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const filteredLibraries = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    if (!query) return POPULAR_LIBRARIES;
    return POPULAR_LIBRARIES.filter(
      (lib) =>
        lib.name.toLowerCase().includes(query) ||
        lib.description.toLowerCase().includes(query) ||
        lib.url.toLowerCase().includes(query),
    );
  }, [searchTerm]);

  const normalizedAddedUrls = useMemo(() => {
    const set = new Set<string>();
    for (const lib of libraries) {
      const checked = validateExternalLibraryUrl(lib.url);
      set.add(checked.ok ? checked.url : lib.url);
    }
    return set;
  }, [libraries]);

  const isLibraryAdded = useCallback(
    (url: string) => {
      const checked = validateExternalLibraryUrl(url);
      return normalizedAddedUrls.has(checked.ok ? checked.url : url);
    },
    [normalizedAddedUrls],
  );

  const customUrlValidation = useMemo(() => {
    const trimmed = customUrl.trim();
    if (!trimmed) return null;
    const urlCheck = validateExternalLibraryUrl(trimmed);
    if (!urlCheck.ok) return urlCheck;
    if (normalizedAddedUrls.has(urlCheck.url)) {
      return { ok: false as const, error: 'This library URL is already added to this project.' };
    }
    return urlCheck;
  }, [customUrl, normalizedAddedUrls]);

  const applyChange = useCallback(
    async (next: ExternalLibrary[], successText: string): Promise<boolean> => {
      setIsSaving(true);
      setStatusMessage(null);
      try {
        const result = await onLibrariesChange(next);
        if (result && result.ok === false) {
          setStatusMessage({
            kind: 'error',
            text: result.error || 'Could not save external library configuration locally.',
          });
          return false;
        }
        setStatusMessage({ kind: 'success', text: successText });
        return true;
      } catch (err) {
        setStatusMessage({
          kind: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'Could not save external library configuration locally.',
        });
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [onLibrariesChange],
  );

  const addLibrary = async (library: {
    name: string;
    url: string;
    type: 'css' | 'js';
    description?: string;
  }) => {
    if (!supportsExternalLibraries) {
      setValidationError(
        unsupportedReason ||
          'External CDN library injection is only supported for plain HTML/CSS/JS projects.',
      );
      return false;
    }

    const checked = validateNewExternalLibrary(library, libraries);
    if (!checked.ok) {
      setValidationError(checked.error);
      return false;
    }

    setValidationError(null);
    return applyChange([...libraries, checked.library], `Added "${checked.library.name}".`);
  };

  const removeLibrary = async (lib: ExternalLibrary) => {
    setValidationError(null);
    await applyChange(
      libraries.filter((item) => item.id !== lib.id),
      `Removed "${lib.name}".`,
    );
  };

  const addCustomLibrary = async () => {
    if (!supportsExternalLibraries) return;
    const trimmed = customUrl.trim();
    if (!trimmed) {
      setValidationError('Enter a library URL.');
      return;
    }
    const ok = await addLibrary({
      name: `Custom ${customType.toUpperCase()}`,
      url: trimmed,
      type: customType,
      description: 'Custom HTTPS library',
    });
    if (ok) {
      setCustomUrl('');
    }
  };

  const copyToClipboard = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      setStatusMessage({ kind: 'error', text: 'Clipboard access was blocked by the browser.' });
    }
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const activeCustomError = validationError ?? (customUrlValidation && !customUrlValidation.ok ? customUrlValidation.error : null);
  const canAddCustom =
    supportsExternalLibraries &&
    !isSaving &&
    Boolean(customUrl.trim()) &&
    Boolean(customUrlValidation?.ok);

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
        data-testid="external-library-manager-modal"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-[6px] border border-stroke-strong bg-surface-raised text-content-primary shadow-[var(--vscode-shadow-dialog)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stroke-subtle bg-surface-base px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <h2 id={titleId} className="font-sans text-base font-semibold text-content-primary sm:text-lg">
              External Library Manager
            </h2>
            <p id={descriptionId} className="mt-0.5 text-xs text-content-secondary">
              {projectName
                ? `Project: ${projectName}${projectType ? ` (${projectType})` : ''}. Saved locally per project.`
                : persistenceMode === 'legacy'
                  ? 'Saved locally in this browser for legacy views and exports.'
                  : 'Manage HTTPS stylesheet and script URLs for static previews and exports.'}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleDismiss}
            aria-label="Close External Library Manager dialog"
            className="shrink-0 rounded-[4px] p-1.5 text-content-secondary transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Notices */}
        <div className="shrink-0 space-y-2 border-b border-stroke-subtle bg-surface-base/60 px-4 py-2.5 sm:px-6">
          {!supportsExternalLibraries && (
            <div
              role="status"
              data-testid="external-lib-unsupported-notice"
              className="flex items-start gap-2 rounded-[4px] border border-stroke-strong bg-surface-overlay px-3 py-2 text-xs text-content-primary"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>
                {unsupportedReason ||
                  'External CDN tag injection is only available for plain HTML/CSS/JS projects. Use package.json or the Dependencies panel for framework and runtime projects.'}
              </span>
            </div>
          )}

          <div className="flex items-start gap-2 rounded-[4px] border border-stroke-subtle bg-surface-base px-3 py-1.5 text-[11px] text-content-secondary">
            {isOffline ? (
              <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-content-secondary" aria-hidden="true" />
            ) : (
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
            )}
            <span>
              Library URLs persist locally offline, while uncached external CDN files require network access to load in preview.
            </span>
          </div>

          {statusMessage && (
            <div
              role={statusMessage.kind === 'error' ? 'alert' : 'status'}
              data-testid="external-lib-status"
              className={`flex items-center gap-2 rounded-[4px] border px-3 py-1.5 text-xs ${
                statusMessage.kind === 'error'
                  ? 'border-danger/40 bg-danger-subtle text-danger'
                  : 'border-success/40 bg-success-subtle text-success'
              }`}
            >
              {statusMessage.kind === 'error' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          {/* Left Panel - Add Libraries */}
          <div className="min-w-0 flex-1 border-b border-stroke-subtle p-4 sm:p-5 lg:flex lg:flex-col lg:overflow-hidden lg:border-b-0 lg:border-r">
            <h3 className="mb-3 text-sm font-semibold text-content-primary">
              Add Libraries
            </h3>

            {/* Search */}
            <div className="relative mb-3">
              <label htmlFor={searchInputId} className="sr-only">
                Search popular libraries
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-content-muted"
                aria-hidden="true"
              />
              <input
                id={searchInputId}
                type="text"
                placeholder="Search libraries..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] py-2 pl-9 pr-3 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:border-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              />
            </div>

            {/* Custom Library Input */}
            <div className="mb-4 rounded-[4px] border border-stroke-subtle bg-surface-base p-3">
              <h4 className="mb-2 text-xs font-medium text-content-primary">
                Add Custom HTTPS Library
              </h4>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void addCustomLibrary();
                }}
                noValidate
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="w-full sm:w-28 sm:shrink-0">
                    <VscSelect
                      value={customType}
                      onChange={(val) => {
                        setCustomType(val as 'css' | 'js');
                        setValidationError(null);
                      }}
                      ariaLabel="Library type"
                      testId="external-lib-type-select"
                      disabled={!supportsExternalLibraries}
                      options={[
                        { value: 'css', label: 'CSS' },
                        { value: 'js', label: 'JavaScript' },
                      ]}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label htmlFor={customUrlInputId} className="sr-only">
                      Custom library HTTPS URL
                    </label>
                    <input
                      id={customUrlInputId}
                      type="url"
                      placeholder="https://cdn.example.com/library.js"
                      value={customUrl}
                      disabled={!supportsExternalLibraries}
                      aria-invalid={Boolean(activeCustomError) || undefined}
                      aria-describedby={activeCustomError ? customUrlErrorId : undefined}
                      onChange={(e) => {
                        setCustomUrl(e.target.value);
                        setValidationError(null);
                      }}
                      className={`w-full min-w-0 rounded-[4px] border bg-[var(--vscode-input-background)] px-3 py-1.5 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 ${
                        activeCustomError
                          ? 'border-danger focus:border-danger'
                          : 'border-[var(--vscode-input-border)] focus:border-accent'
                      }`}
                    />
                  </div>
                  <button
                    type="submit"
                    data-testid="external-lib-custom-add-btn"
                    disabled={!canAddCustom}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[4px] border border-accent bg-accent px-3.5 py-1.5 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add
                  </button>
                </div>
                {activeCustomError && (
                  <p
                    id={customUrlErrorId}
                    role="alert"
                    data-testid="external-lib-url-error"
                    className="mt-2 flex items-start gap-1.5 text-[11px] text-danger"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="break-words">{activeCustomError}</span>
                  </p>
                )}
              </form>
            </div>

            {/* Popular Libraries */}
            <div className="min-h-0 space-y-2.5 lg:flex-1 lg:overflow-y-auto lg:pr-1">
              {filteredLibraries.length === 0 ? (
                <div className="rounded-[4px] border border-stroke-subtle bg-surface-base px-4 py-8 text-center text-xs text-content-secondary">
                  No popular libraries match &quot;{searchTerm}&quot;.
                </div>
              ) : (
                filteredLibraries.map((lib) => {
                  const added = isLibraryAdded(lib.url);
                  return (
                    <div
                      key={lib.url}
                      className="rounded-[4px] border border-stroke-subtle bg-surface-base p-3 transition-colors hover:border-stroke-strong hover:bg-surface-hover"
                    >
                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <h4 className="break-words text-xs font-semibold text-content-primary sm:text-sm">
                              {lib.name}
                            </h4>
                            <span className="inline-flex items-center rounded-[4px] border border-stroke-subtle bg-surface-overlay px-1.5 py-0.5 text-[10px] font-medium leading-none text-content-secondary">
                              {lib.type.toUpperCase()}
                            </span>
                          </div>
                          <p className="mb-2 text-xs text-content-secondary">
                            {lib.description}
                          </p>
                          <div className="flex items-start gap-1.5">
                            <code className="min-w-0 flex-1 break-all rounded-[4px] border border-stroke-subtle bg-surface-overlay px-2 py-1 font-mono text-[11px] leading-relaxed text-content-primary">
                              {lib.url}
                            </code>
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(lib.url)}
                              aria-label={`Copy ${lib.name} URL`}
                              title="Copy URL"
                              className="shrink-0 rounded-[4px] border border-stroke-subtle bg-surface-raised p-1.5 text-content-secondary transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            >
                              {copiedUrl === lib.url ? (
                                <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void addLibrary(lib)}
                          disabled={!supportsExternalLibraries || isSaving || added}
                          className="inline-flex shrink-0 items-center justify-center gap-1 rounded-[4px] border border-accent bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:border-stroke-subtle disabled:bg-surface-overlay disabled:text-content-muted"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          {added ? 'Added' : 'Add'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Panel - Current Libraries */}
          <div className="min-w-0 flex-1 p-4 sm:p-5 lg:flex lg:w-[44%] lg:flex-none lg:flex-col lg:overflow-hidden">
            <h3 className="mb-3 text-sm font-semibold text-content-primary">
              Current Libraries ({libraries.length})
            </h3>

            {libraries.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-[4px] border border-stroke-subtle bg-surface-base px-4 py-10 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-stroke-subtle bg-surface-overlay">
                  <ExternalLink className="h-5 w-5 text-content-muted" aria-hidden="true" />
                </div>
                <p className="text-sm font-medium text-content-primary">
                  No external libraries added yet.
                </p>
                <p className="mt-1 max-w-xs text-xs text-content-secondary">
                  {supportsExternalLibraries
                    ? 'Add a popular library or paste a custom HTTPS URL from the left panel.'
                    : 'External CDN injection is disabled for this project type.'}
                </p>
              </div>
            ) : (
              <div className="min-h-0 space-y-2.5 lg:flex-1 lg:overflow-y-auto lg:pr-1">
                {libraries.map((lib) => (
                  <div
                    key={lib.id}
                    data-testid="external-lib-item"
                    className="rounded-[4px] border border-stroke-subtle bg-surface-base p-3 transition-colors hover:border-stroke-strong"
                  >
                    <div className="flex items-start gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1.5 flex flex-wrap items-center gap-2">
                          <h4 className="break-words text-xs font-semibold text-content-primary sm:text-sm">
                            {lib.name}
                          </h4>
                          <span className="inline-flex items-center whitespace-nowrap rounded-[4px] border border-stroke-subtle bg-surface-overlay px-1.5 py-0.5 text-[10px] font-medium leading-none text-content-secondary">
                            {lib.type.toUpperCase()}
                          </span>
                        </div>
                        <code className="block break-all rounded-[4px] border border-stroke-subtle bg-surface-overlay px-2 py-1.5 font-mono text-[11px] leading-relaxed text-content-primary">
                          {lib.url}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void removeLibrary(lib)}
                        disabled={isSaving}
                        aria-label={`Remove ${lib.name}`}
                        title="Remove library"
                        className="shrink-0 rounded-[4px] border border-stroke-subtle bg-surface-raised p-2 text-danger transition-colors hover:border-danger/40 hover:bg-danger-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger disabled:opacity-50"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default ExternalLibraryManager;

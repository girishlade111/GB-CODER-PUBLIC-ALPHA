import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  addLabEntry,
  clearLabCollection,
  exportLabStateJson,
  getLabCapability,
  importLabStateJson,
  isSupportedLabStorageKind,
  listLabEntries,
  removeLabEntry,
  STORAGE_LAB_CAPABILITIES,
  updateLabEntry,
  type LabEntry,
  type LabImportConflictStrategy,
  type LabStorageKind,
  type LabValueFormat,
} from '../../services/storageLab/storageStateLabStore';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { openStorageOfflineModal } from '../../services/storage/openStorageOfflineEvent';
import { VscBadge, VscButton } from '../ui/vscPrimitives';
import ActualProjectStoragePanel from './ActualProjectStoragePanel';

export interface BrowserStorageLabModalProps {
  isOpen: boolean;
  contextId: string;
  contextName: string;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

export const BrowserStorageLabModal: React.FC<BrowserStorageLabModalProps> = ({
  isOpen,
  contextId,
  contextName,
  onClose,
  onRestoreFocus,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const isGuest = isGuestProjectId(contextId);
  const [labMode, setLabMode] = useState<'actual' | 'simulated'>(() =>
    isGuest ? 'simulated' : 'actual',
  );
  const actualNestedOpenRef = useRef(false);
  const handleActualNestedDialogChange = useCallback((open: boolean) => {
    actualNestedOpenRef.current = open;
  }, []);
  const [activeKind, setActiveKind] = useState<LabStorageKind>('localStorage');
  const [entries, setEntries] = useState<LabEntry[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | LabValueFormat>('all');
  const [sortBy, setSortBy] = useState<'key' | 'size' | 'updated'>('key');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [editorMode, setEditorMode] = useState<'none' | 'add' | 'edit'>('none');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftKey, setDraftKey] = useState('');
  const [draftValue, setDraftValue] = useState('');
  const [draftFormat, setDraftFormat] = useState<LabValueFormat>('text');
  const [draftCookiePath, setDraftCookiePath] = useState('/');
  const [draftCookiePersistent, setDraftCookiePersistent] = useState(true);

  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importStrategy, setImportStrategy] = useState<LabImportConflictStrategy>('skip');

  const capability = getLabCapability(activeKind);

  const refresh = useCallback(() => {
    if (!isSupportedLabStorageKind(activeKind)) {
      setEntries([]);
      return;
    }
    const res = listLabEntries(contextId, activeKind);
    setEntries(res.entries);
    if (res.warning) {
      setStatusMessage(res.warning);
    }
  }, [contextId, activeKind]);

  useEffect(() => {
    if (!isOpen) return;
    setEditorMode('none');
    setEditingKey(null);
    setConfirmClearOpen(false);
    setImportOpen(false);
    setErrorMessage(null);
    setStatusMessage(null);
    refresh();
  }, [isOpen, contextId, activeKind, refresh]);

  // Place initial focus on Close button and capture opener ONCE per modal open.
  useEffect(() => {
    if (!isOpen) return;
    const prev = document.activeElement;
    if (prev instanceof HTMLElement && prev !== document.body && prev !== document.documentElement) {
      lastFocusedRef.current = prev;
    } else {
      lastFocusedRef.current = null;
    }
    const timer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 10);
    return () => {
      window.clearTimeout(timer);
      const target = lastFocusedRef.current;
      if (target && target.isConnected) {
        window.requestAnimationFrame(() => target.focus());
      } else if (onRestoreFocus) {
        window.requestAnimationFrame(() => onRestoreFocus());
      }
    };
  }, [isOpen, onRestoreFocus]);

  // Accessible Escape & Tab focus-trap handling
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (labMode === 'actual') {
          if (actualNestedOpenRef.current) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (confirmClearOpen) {
          setConfirmClearOpen(false);
        } else if (importOpen) {
          setImportOpen(false);
        } else if (editorMode !== 'none') {
          setEditorMode('none');
        } else {
          onClose();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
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
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, onClose, confirmClearOpen, importOpen, editorMode, labMode]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = entries.filter((e) => {
      if (formatFilter !== 'all' && e.format !== formatFilter) return false;
      if (!q) return true;
      return e.key.toLowerCase().includes(q) || e.value.toLowerCase().includes(q);
    });
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === 'size') return b.value.length - a.value.length;
      if (sortBy === 'updated') return b.updatedAt - a.updatedAt;
      return a.key.localeCompare(b.key);
    });
    return sorted;
  }, [entries, searchQuery, formatFilter, sortBy]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, kind: LabStorageKind) => {
    const order = STORAGE_LAB_CAPABILITIES.map((c) => c.kind);
    const idx = order.indexOf(kind);
    let next: LabStorageKind | null = null;
    if (event.key === 'ArrowRight') next = order[(idx + 1) % order.length];
    else if (event.key === 'ArrowLeft') next = order[(idx - 1 + order.length) % order.length];
    else if (event.key === 'Home') next = order[0];
    else if (event.key === 'End') next = order[order.length - 1];
    if (!next) return;
    event.preventDefault();
    setActiveKind(next);
    tabRefs.current[next]?.focus();
  };

  const openAddForm = () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setEditorMode('add');
    setEditingKey(null);
    setDraftKey('');
    setDraftValue('');
    setDraftFormat('text');
    setDraftCookiePath('/');
    setDraftCookiePersistent(true);
    setConfirmClearOpen(false);
    setImportOpen(false);
  };

  const openEditForm = (entry: LabEntry) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setEditorMode('edit');
    setEditingKey(entry.key);
    setDraftKey(entry.key);
    setDraftValue(entry.value);
    setDraftFormat(entry.format);
    setDraftCookiePath(entry.cookiePath ?? '/');
    setDraftCookiePersistent(entry.cookiePersistent !== false);
    setConfirmClearOpen(false);
    setImportOpen(false);
  };

  const handleSaveEntry = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isSupportedLabStorageKind(activeKind)) return;
    setErrorMessage(null);
    setStatusMessage(null);
    const result =
      editorMode === 'edit' && editingKey
        ? updateLabEntry(contextId, activeKind, editingKey, {
            value: draftValue,
            format: draftFormat,
            cookiePath: draftCookiePath,
            cookiePersistent: draftCookiePersistent,
          })
        : addLabEntry(contextId, activeKind, {
            key: draftKey,
            value: draftValue,
            format: draftFormat,
            cookiePath: draftCookiePath,
            cookiePersistent: draftCookiePersistent,
          });
    if (!result.ok) {
      setErrorMessage(result.error ?? 'Operation failed.');
      return;
    }
    setEntries(result.entries ?? []);
    setEditorMode('none');
    setEditingKey(null);
    setStatusMessage(
      editorMode === 'edit'
        ? `Updated simulated entry "${draftKey}".`
        : `Added simulated entry "${draftKey.trim()}".`,
    );
  };

  const handleRemoveEntry = (key: string) => {
    if (!isSupportedLabStorageKind(activeKind)) return;
    setErrorMessage(null);
    const result = removeLabEntry(contextId, activeKind, key);
    if (!result.ok) {
      setErrorMessage(result.error ?? 'Failed to remove entry.');
      return;
    }
    setEntries(result.entries ?? []);
    setStatusMessage(`Removed simulated entry "${key}".`);
  };

  const handleConfirmClear = () => {
    if (!isSupportedLabStorageKind(activeKind)) return;
    setErrorMessage(null);
    const result = clearLabCollection(contextId, activeKind);
    if (!result.ok) {
      setErrorMessage(result.error ?? 'Failed to clear collection.');
      return;
    }
    setEntries([]);
    setConfirmClearOpen(false);
    setStatusMessage(`Cleared simulated ${activeKind} for this ${isGuest ? 'guest session' : 'project'} only.`);
  };

  const handleExport = () => {
    if (!isSupportedLabStorageKind(activeKind)) return;
    const json = exportLabStateJson(contextId, contextName, activeKind);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = contextName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40) || 'lab';
    a.href = url;
    a.download = `gb-coder-lab-${safeName}-${activeKind}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMessage(`Exported ${entries.length} simulated ${activeKind} entries (no app credentials or unrelated storage included).`);
  };

  const handleImportSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isSupportedLabStorageKind(activeKind)) return;
    setErrorMessage(null);
    const res = importLabStateJson(contextId, activeKind, importText, importStrategy);
    if (!res.ok) {
      setErrorMessage(res.error ?? 'Import rejected.');
      return;
    }
    setEntries(res.entries ?? []);
    setImportOpen(false);
    setImportText('');
    setStatusMessage(
      `Imported: ${res.addedCount} added, ${res.overwrittenCount} overwritten, ${res.skippedCount} skipped.`,
    );
  };

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/60 p-3 sm:p-4"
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
        data-testid="storage-lab-modal"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-stroke-strong bg-surface-raised text-content-primary shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stroke-subtle px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Database className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <h2 id={titleId} className="text-sm font-semibold text-content-primary sm:text-base">
                Browser Storage State Lab
              </h2>
              <VscBadge tone="warning" testId="storage-lab-mode-badge">
                {labMode === 'actual'
                  ? isGuest
                    ? 'UNAVAILABLE'
                    : 'ACTUAL'
                  : capability.simulated
                    ? 'SIMULATED'
                    : 'UNAVAILABLE'}
              </VscBadge>
            </div>
            <p id={descId} data-testid="storage-lab-subtitle" className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {contextName}
              {labMode === 'actual'
                ? isGuest
                  ? ' (permanent project storage disabled in disposable guest session)'
                  : ' (permitted project-scoped storage records)'
                : isGuest
                  ? ' (in-memory virtual lab state, cleared when guest session ends)'
                  : capability.simulated
                    ? ' (isolated virtual lab state, never exposes parent origin storage)'
                    : ' (preview-origin storage unavailable under opaque sandbox)'}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Browser Storage State Lab dialog"
            data-testid="storage-lab-close-btn"
            className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Primary Mode Selector: Actual Project Storage vs Simulated Storage */}
        <div
          role="tablist"
          aria-label="Storage Lab mode"
          className="flex shrink-0 items-center gap-1.5 border-b border-stroke-subtle bg-surface-base px-4 py-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={labMode === 'actual'}
            data-testid="storage-lab-mode-actual"
            onClick={() => setLabMode('actual')}
            className={`rounded border px-3 py-1 text-xs transition-colors focus:outline-none focus:ring-2 focus:ring-accent ${
              labMode === 'actual'
                ? 'border-accent bg-surface-raised font-medium text-content-primary'
                : 'border-transparent text-content-secondary hover:bg-surface-overlay hover:text-content-primary'
            }`}
          >
            Actual Project Storage
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={labMode === 'simulated'}
            data-testid="storage-lab-mode-simulated"
            onClick={() => setLabMode('simulated')}
            className={`rounded border px-3 py-1 text-xs transition-colors focus:outline-none focus:ring-2 focus:ring-accent ${
              labMode === 'simulated'
                ? 'border-accent bg-surface-raised font-medium text-content-primary'
                : 'border-transparent text-content-secondary hover:bg-surface-overlay hover:text-content-primary'
            }`}
          >
            Simulated Storage
          </button>
        </div>

        {/* Capability tabs (Simulated mode only) */}
        {labMode === 'simulated' && (
        <div
          role="tablist"
          aria-label="Browser storage types"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-stroke-subtle bg-surface-base px-3 py-2"
        >
          {STORAGE_LAB_CAPABILITIES.map((cap) => {
            const selected = activeKind === cap.kind;
            return (
              <button
                key={cap.kind}
                ref={(el) => {
                  tabRefs.current[cap.kind] = el;
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                data-testid={`storage-lab-tab-${cap.kind}`}
                onClick={() => setActiveKind(cap.kind)}
                onKeyDown={(e) => handleTabKeyDown(e, cap.kind)}
                className={`flex shrink-0 items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition-colors focus:outline-none focus:ring-2 focus:ring-accent ${
                  selected
                    ? 'border-accent bg-surface-raised font-medium text-content-primary'
                    : 'border-transparent text-content-secondary hover:bg-surface-overlay hover:text-content-primary'
                }`}
              >
                <span>{cap.label}</span>
                <span
                  className={`rounded px-1 py-0.5 text-[10px] font-medium ${
                    cap.simulated
                      ? 'bg-surface-overlay text-content-secondary'
                      : 'bg-surface-overlay text-content-muted'
                  }`}
                >
                  {cap.simulated ? 'SIM' : 'N/A'}
                </span>
              </button>
            );
          })}
        </div>
        )}

        {/* Body */}
        <div
          role="tabpanel"
          className="min-h-0 flex-1 overflow-y-auto p-4 text-xs"
        >
          {labMode === 'actual' ? (
            <ActualProjectStoragePanel
              projectId={contextId}
              projectName={contextName}
              onCloseModal={onClose}
              onNestedDialogChange={handleActualNestedDialogChange}
            />
          ) : (
          <>
          {/* Honest capability notice */}
          <div
            data-testid="storage-lab-capability-notice"
            className="mb-3 flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-3 text-content-secondary"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium text-content-primary">
                {capability.label}: {capability.simulated ? 'Simulated Virtual Lab Store' : 'Unavailable Under Opaque Preview Sandbox'}
              </p>
              <p className="mt-0.5">{capability.reason}</p>
            </div>
          </div>

          {!isSupportedLabStorageKind(activeKind) ? (
            <div
              data-testid="storage-lab-unavailable-panel"
              className="rounded border border-stroke-subtle bg-surface-base p-4 text-center"
            >
              <p className="font-medium text-content-primary">
                Real preview-origin {capability.label} cannot be inspected directly.
              </p>
              <p className="mx-auto mt-1 max-w-lg text-content-secondary">
                GB Coder keeps static previews in an opaque sandbox (sandbox=&quot;allow-scripts&quot; without allow-same-origin) so untrusted preview code cannot access your projects or credentials.
              </p>
              <div className="mt-3">
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    openStorageOfflineModal('storage');
                  }}
                  data-testid="storage-lab-open-explorer-btn"
                >
                  Open App Storage Footprint Explorer
                </VscButton>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Alerts */}
              {errorMessage && (
                <div
                  role="alert"
                  data-testid="storage-lab-error"
                  className="flex items-start gap-2 rounded border border-danger/50 bg-surface-base p-2.5 text-danger"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{errorMessage}</span>
                </div>
              )}
              {statusMessage && (
                <div
                  role="status"
                  data-testid="storage-lab-status"
                  className="flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-content-primary"
                >
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                  <span>{statusMessage}</span>
                </div>
              )}

              {/* Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative min-w-0 flex-1 sm:max-w-xs">
                  <Search
                    className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    aria-label="Filter simulated storage entries"
                    placeholder="Search keys or values..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    data-testid="storage-lab-search"
                    className="w-full rounded border border-stroke-strong bg-surface-base py-1.5 pl-7 pr-2.5 text-xs text-content-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-0.5 rounded border border-stroke-subtle bg-surface-base p-0.5">
                    {(['all', 'text', 'json'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setFormatFilter(fmt)}
                        aria-pressed={formatFilter === fmt}
                        data-testid={`storage-lab-filter-${fmt}`}
                        className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                          formatFilter === fmt
                            ? 'bg-accent text-accent-fg font-medium'
                            : 'text-content-muted hover:text-content-primary'
                        }`}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-0.5 rounded border border-stroke-subtle bg-surface-base p-0.5">
                    {(['key', 'size', 'updated'] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setSortBy(s)}
                        aria-pressed={sortBy === s}
                        data-testid={`storage-lab-sort-${s}`}
                        className={`rounded px-1.5 py-0.5 text-[10px] capitalize ${
                          sortBy === s
                            ? 'bg-surface-overlay text-content-primary font-medium'
                            : 'text-content-muted hover:text-content-primary'
                        }`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  <VscButton
                    variant="primary"
                    size="sm"
                    onClick={openAddForm}
                    data-testid="storage-lab-add-btn"
                    icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Add Entry
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={refresh}
                    data-testid="storage-lab-refresh-btn"
                    icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Refresh
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setImportOpen((v) => !v);
                      setEditorMode('none');
                      setConfirmClearOpen(false);
                      setErrorMessage(null);
                    }}
                    data-testid="storage-lab-import-btn"
                    icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Import
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={handleExport}
                    data-testid="storage-lab-export-btn"
                    icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Export
                  </VscButton>
                  <VscButton
                    variant="danger"
                    size="sm"
                    disabled={entries.length === 0}
                    onClick={() => {
                      setConfirmClearOpen(true);
                      setEditorMode('none');
                      setImportOpen(false);
                    }}
                    data-testid="storage-lab-clear-btn"
                    icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Clear {capability.label}
                  </VscButton>
                </div>
              </div>

              {/* Add / Edit Entry Form */}
              {editorMode !== 'none' && (
                <form
                  onSubmit={handleSaveEntry}
                  data-testid="storage-lab-entry-form"
                  className="space-y-2.5 rounded border border-stroke-strong bg-surface-base p-3"
                >
                  <div className="font-medium text-content-primary">
                    {editorMode === 'edit' ? `Edit "${editingKey}"` : `Add Simulated ${capability.label} Entry`}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <label htmlFor="lab-entry-key" className="mb-1 block text-content-secondary">
                        Key
                      </label>
                      <input
                        id="lab-entry-key"
                        type="text"
                        value={draftKey}
                        disabled={editorMode === 'edit'}
                        onChange={(e) => setDraftKey(e.target.value)}
                        data-testid="storage-lab-key-input"
                        placeholder="theme_mode"
                        className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 text-xs text-content-primary disabled:opacity-60 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                      />
                    </div>
                    <div>
                      <span className="mb-1 block text-content-secondary">Value Format</span>
                      <div className="flex items-center gap-1.5">
                        {(['text', 'json'] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            onClick={() => setDraftFormat(fmt)}
                            aria-pressed={draftFormat === fmt}
                            data-testid={`storage-lab-format-${fmt}`}
                            className={`rounded border px-2.5 py-1 text-xs ${
                              draftFormat === fmt
                                ? 'border-accent bg-accent text-accent-fg font-medium'
                                : 'border-stroke-strong bg-surface-raised text-content-secondary hover:text-content-primary'
                            }`}
                          >
                            {fmt === 'json' ? 'JSON' : 'Text'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="lab-entry-value" className="mb-1 block text-content-secondary">
                      Value
                    </label>
                    <textarea
                      id="lab-entry-value"
                      rows={3}
                      value={draftValue}
                      onChange={(e) => setDraftValue(e.target.value)}
                      data-testid="storage-lab-value-input"
                      placeholder={draftFormat === 'json' ? '{"enabled": true}' : 'Enter simulated value'}
                      className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 font-mono text-xs text-content-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  {activeKind === 'cookies' && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label htmlFor="lab-cookie-path" className="mb-1 block text-content-secondary">
                          Simulated Path
                        </label>
                        <input
                          id="lab-cookie-path"
                          type="text"
                          value={draftCookiePath}
                          onChange={(e) => setDraftCookiePath(e.target.value)}
                          className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 text-xs text-content-primary"
                        />
                      </div>
                      <label className="mt-5 flex cursor-pointer items-center gap-2 text-content-secondary">
                        <input
                          type="checkbox"
                          checked={draftCookiePersistent}
                          onChange={(e) => setDraftCookiePersistent(e.target.checked)}
                        />
                        <span>Persist across reloads (uncheck for session cookie)</span>
                      </label>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <VscButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setEditorMode('none')}
                      data-testid="storage-lab-form-cancel"
                    >
                      Cancel
                    </VscButton>
                    <VscButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      data-testid="storage-lab-form-save"
                    >
                      {editorMode === 'edit' ? 'Save Changes' : 'Add Entry'}
                    </VscButton>
                  </div>
                </form>
              )}

              {/* Import Form */}
              {importOpen && (
                <form
                  onSubmit={handleImportSubmit}
                  data-testid="storage-lab-import-form"
                  className="space-y-2.5 rounded border border-stroke-strong bg-surface-base p-3"
                >
                  <div className="font-medium text-content-primary">
                    Import Safe Lab State JSON ({capability.label})
                  </div>
                  <p className="text-content-muted">
                    Only validated schemaVersion 1 lab exports matching &quot;{activeKind}&quot; are accepted.
                  </p>
                  <textarea
                    rows={5}
                    aria-label="Lab state JSON to import"
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    data-testid="storage-lab-import-textarea"
                    placeholder='{"schemaVersion":1,"storageKind":"localStorage","entries":[]}'
                    className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1.5 font-mono text-xs text-content-primary"
                  />
                  <div className="flex flex-wrap items-center gap-3 text-content-secondary">
                    <span>Duplicate keys:</span>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="lab-import-strategy"
                        checked={importStrategy === 'skip'}
                        onChange={() => setImportStrategy('skip')}
                      />
                      <span>Skip existing</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="lab-import-strategy"
                        checked={importStrategy === 'overwrite'}
                        onChange={() => setImportStrategy('overwrite')}
                      />
                      <span>Overwrite existing</span>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <VscButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setImportOpen(false)}
                    >
                      Cancel
                    </VscButton>
                    <VscButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      data-testid="storage-lab-import-submit"
                    >
                      Validate &amp; Import
                    </VscButton>
                  </div>
                </form>
              )}

              {/* Scoped Clear Confirmation */}
              {confirmClearOpen && (
                <div
                  role="alertdialog"
                  aria-label={`Confirm clearing simulated ${capability.label}`}
                  data-testid="storage-lab-clear-confirm"
                  className="space-y-2 rounded border border-danger/50 bg-surface-base p-3"
                >
                  <p className="font-medium text-content-primary">
                    Clear all {entries.length} simulated {capability.label} entries for &quot;{contextName}&quot;?
                  </p>
                  <p className="text-content-secondary">
                    This clears only this lab collection. Your normal projects, credentials, and unrelated browser storage remain untouched.
                  </p>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <VscButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setConfirmClearOpen(false)}
                      data-testid="storage-lab-clear-cancel-btn"
                    >
                      Cancel
                    </VscButton>
                    <VscButton
                      type="button"
                      variant="danger"
                      size="sm"
                      onClick={handleConfirmClear}
                      data-testid="storage-lab-clear-confirm-btn"
                    >
                      Confirm Scoped Reset
                    </VscButton>
                  </div>
                </div>
              )}

              {/* Entries List */}
              {filteredEntries.length === 0 ? (
                <div
                  data-testid="storage-lab-empty"
                  className="rounded border border-stroke-subtle bg-surface-base p-6 text-center text-content-secondary"
                >
                  {entries.length === 0
                    ? `No simulated ${capability.label} entries yet for this ${isGuest ? 'guest session' : 'project'}.`
                    : 'No entries match your search filter.'}
                </div>
              ) : (
                <div className="overflow-x-auto rounded border border-stroke-subtle">
                  <table className="w-full table-fixed border-collapse text-left text-xs">
                    <thead className="bg-surface-base text-content-secondary">
                      <tr>
                        <th className="w-[30%] border-b border-stroke-subtle px-3 py-2 font-medium">Key</th>
                        <th className="border-b border-stroke-subtle px-3 py-2 font-medium">Value</th>
                        <th className="w-[100px] border-b border-stroke-subtle px-3 py-2 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stroke-subtle bg-surface-raised">
                      {filteredEntries.map((entry) => (
                        <tr key={entry.key} data-testid={`storage-lab-row-${entry.key}`}>
                          <td className="break-all px-3 py-2 align-top font-mono text-content-primary">
                            <div>{entry.key}</div>
                            <div className="mt-0.5 flex flex-wrap gap-1 font-sans text-[10px] text-content-muted">
                              <span>{entry.format.toUpperCase()}</span>
                              <span>{new TextEncoder().encode(entry.value).byteLength} B</span>
                              {activeKind === 'cookies' && (
                                <span>
                                  {entry.cookiePersistent === false ? 'session' : 'persistent'} {entry.cookiePath ?? '/'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="break-all px-3 py-2 align-top font-mono text-content-secondary">
                            {entry.value}
                          </td>
                          <td className="px-3 py-2 align-top text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => openEditForm(entry)}
                                aria-label={`Edit ${entry.key}`}
                                data-testid={`storage-lab-edit-${entry.key}`}
                                className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveEntry(entry.key)}
                                aria-label={`Remove ${entry.key}`}
                                data-testid={`storage-lab-remove-${entry.key}`}
                                className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-danger"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default BrowserStorageLabModal;

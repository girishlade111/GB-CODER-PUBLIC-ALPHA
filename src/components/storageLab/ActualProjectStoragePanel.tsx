import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  ACTUAL_STORAGE_SCOPES,
  clearSelectedActualRecords,
  exportSelectedActualRecords,
  getActualStorageScope,
  inspectActualProjectStorage,
  type ActualStorageRecord,
  type ActualStorageScopeId,
} from '../../services/storageLab/actualProjectStorageService';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { openStorageOfflineModal } from '../../services/storage/openStorageOfflineEvent';
import { VscBadge, VscButton } from '../ui/vscPrimitives';

export interface ActualProjectStoragePanelProps {
  projectId: string;
  projectName: string;
  onCloseModal: () => void;
  onNestedDialogChange?: (open: boolean) => void;
}

function formatSize(bytes: number | null, kind: ActualStorageRecord['sizeKind']): string {
  if (bytes === null) return 'Unknown';
  const suffix = kind === 'estimated' ? ' (est.)' : '';
  if (bytes < 1024) return `${bytes} B${suffix}`;
  return `${(bytes / 1024).toFixed(1)} KiB${suffix}`;
}

export const ActualProjectStoragePanel: React.FC<ActualProjectStoragePanelProps> = ({
  projectId,
  projectName,
  onCloseModal,
  onNestedDialogChange,
}) => {
  const isGuest = isGuestProjectId(projectId);
  const [scopeId, setScopeId] = useState<ActualStorageScopeId>('checkpoints');
  const [records, setRecords] = useState<ActualStorageRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<'none' | 'export' | 'clear'>('none');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;

  useEffect(() => {
    onNestedDialogChange?.(confirmClearOpen);
  }, [confirmClearOpen, onNestedDialogChange]);

  useEffect(() => {
    return () => {
      onNestedDialogChange?.(false);
    };
  }, [onNestedDialogChange]);

  // Listen for Escape while confirmClearOpen is true (handled cleanly via parent too)
  useEffect(() => {
    if (!confirmClearOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onNestedDialogChange?.(false);
        setConfirmClearOpen(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [confirmClearOpen, onNestedDialogChange]);

  const scope = getActualStorageScope(scopeId) ?? ACTUAL_STORAGE_SCOPES[0];

  const loadRecords = useCallback(
    async (targetProjectId: string, targetScopeId: ActualStorageScopeId) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++requestSeqRef.current;

      setLoading(true);
      setErrorMessage(null);
      setSelectedIds(new Set());
      setConfirmClearOpen(false);

      const res = await inspectActualProjectStorage(targetProjectId, targetScopeId, {
        expectedProjectId: activeProjectRef.current,
        signal: controller.signal,
      });

      // Discard stale responses after project/scope switch or unmount.
      if (
        controller.signal.aborted ||
        seq !== requestSeqRef.current ||
        activeProjectRef.current !== targetProjectId
      ) {
        return;
      }

      setLoading(false);
      if (res.stale) return;
      if (!res.ok) {
        setRecords([]);
        setErrorMessage(res.error ?? res.unavailableReason ?? 'Unable to inspect scope.');
        return;
      }
      setRecords(res.records);
      setLastRefreshedAt(res.inspectedAt);
    },
    [],
  );

  useEffect(() => {
    if (isGuest) {
      setRecords([]);
      setSelectedIds(new Set());
      setErrorMessage(null);
      setLoading(false);
      return;
    }
    void loadRecords(projectId, scopeId);
    return () => {
      abortRef.current?.abort();
    };
  }, [isGuest, projectId, scopeId, loadRecords]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.displayName.toLowerCase().includes(q) ||
        r.summary.toLowerCase().includes(q) ||
        r.recordId.toLowerCase().includes(q),
    );
  }, [records, searchQuery]);

  const selectableIds = useMemo(
    () => filteredRecords.filter((r) => !r.protected).map((r) => r.recordId),
    [filteredRecords],
  );
  const selectedRecords = useMemo(
    () => records.filter((r) => selectedIds.has(r.recordId)),
    [records, selectedIds],
  );
  const selectedExportableCount = selectedRecords.filter((r) => r.exportable && !r.protected && !r.sensitive).length;
  const selectedClearableCount = selectedRecords.filter((r) => r.clearable && !r.protected).length;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const allSelected = selectableIds.length > 0 && selectableIds.every((id) => prev.has(id));
      if (allSelected) return new Set();
      return new Set(selectableIds);
    });
  };

  const handleExportSelected = async () => {
    if (selectedIds.size === 0 || busyAction !== 'none') return;
    setBusyAction('export');
    setErrorMessage(null);
    setStatusMessage(null);

    const res = await exportSelectedActualRecords({
      projectId,
      projectName,
      scopeId,
      selectedIds: Array.from(selectedIds),
      expectedProjectId: activeProjectRef.current,
    });
    setBusyAction('none');

    if (!res.ok || !res.json || !res.filename) {
      setErrorMessage(res.error ?? 'Selected records could not be exported.');
      return;
    }

    const blob = new Blob([res.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    const excludedNote =
      res.excludedIds.length > 0
        ? ` (${res.excludedIds.length} excluded: protected or flagged sensitive)`
        : '';
    setStatusMessage(
      `Exported ${res.exportedCount} record${res.exportedCount === 1 ? '' : 's'} from ${scope.label}${excludedNote}.`,
    );
  };

  const handleConfirmClear = async () => {
    if (selectedIds.size === 0 || busyAction !== 'none') return;
    setBusyAction('clear');
    setErrorMessage(null);
    setStatusMessage(null);

    const res = await clearSelectedActualRecords({
      projectId,
      scopeId,
      selectedIds: Array.from(selectedIds),
      expectedProjectId: activeProjectRef.current,
    });
    setBusyAction('none');
    setConfirmClearOpen(false);

    if (res.ok) {
      setStatusMessage(
        `Removed ${res.removedIds.length} record${res.removedIds.length === 1 ? '' : 's'} from ${scope.label} (${res.remainingCount} remaining).`,
      );
    } else if (res.partial) {
      setErrorMessage(
        `Partial removal: removed ${res.removedIds.length}, failed ${res.failedIds.length}. ${Object.values(res.failedReasons)[0] ?? ''}`.trim(),
      );
    } else {
      setErrorMessage(res.error ?? 'Failed to clear selected records.');
    }

    await loadRecords(projectId, scopeId);
  };

  if (isGuest) {
    return (
      <div
        data-testid="actual-storage-guest-disabled"
        className="space-y-3 rounded border border-stroke-subtle bg-surface-base p-5 text-center"
      >
        <Lock className="mx-auto h-5 w-5 text-accent" aria-hidden="true" />
        <p className="font-medium text-content-primary">
          Actual Project Storage is disabled in Disposable Guest Sessions.
        </p>
        <p className="mx-auto max-w-lg text-content-secondary">
          Guest sessions do not create or access permanent project storage records. Switch to Simulated Storage to experiment safely in memory for this tab only.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="actual-storage-panel">
      {/* Scope selector */}
      <div
        role="tablist"
        aria-label="Permitted project storage scopes"
        className="flex flex-wrap items-center gap-1.5"
      >
        {ACTUAL_STORAGE_SCOPES.map((s) => {
          const active = s.id === scopeId;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`actual-scope-tab-${s.id}`}
              onClick={() => {
                setScopeId(s.id);
                setStatusMessage(null);
                setErrorMessage(null);
              }}
              className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition-colors focus:outline-none focus:ring-2 focus:ring-accent ${
                active
                  ? 'border-accent bg-surface-raised font-medium text-content-primary'
                  : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-overlay hover:text-content-primary'
              }`}
            >
              <span>{s.label}</span>
              {s.protectedScope && <Lock className="h-3 w-3 text-content-muted" aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      {/* Scope disclosure */}
      <div
        data-testid="actual-scope-info"
        className="flex flex-wrap items-start justify-between gap-2 rounded border border-stroke-subtle bg-surface-base p-3 text-content-secondary"
      >
        <div className="flex min-w-0 items-start gap-2">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-content-primary">{scope.label}</span>
              <VscBadge tone="accent">{scope.backend}</VscBadge>
              {scope.protectedScope && <VscBadge tone="neutral">Protected Read-Only</VscBadge>}
              {!scope.reversible && scope.clearable && (
                <VscBadge tone="warning">Irreversible Delete</VscBadge>
              )}
            </div>
            <p className="mt-0.5">{scope.description}</p>
            <p className="mt-0.5 text-[11px] text-content-muted">
              Store: {scope.storeName} | Preview-origin IndexedDB and CacheStorage remain unavailable under opaque sandbox=&quot;allow-scripts&quot;.
              {lastRefreshedAt ? ` | Last loaded: ${new Date(lastRefreshedAt).toLocaleTimeString()}` : ''}
            </p>
          </div>
        </div>
        <VscButton
          variant="ghost"
          size="sm"
          onClick={() => {
            onCloseModal();
            openStorageOfflineModal('storage');
          }}
        >
          Footprint Explorer
        </VscButton>
      </div>

      {scope.protectedScope && scope.protectionReason && (
        <div
          data-testid="actual-scope-protected-notice"
          className="flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-content-secondary"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>{scope.protectionReason}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          data-testid="actual-storage-error"
          className="flex items-start gap-2 rounded border border-danger/50 bg-surface-base p-2.5 text-danger"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}
      {statusMessage && (
        <div
          role="status"
          data-testid="actual-storage-status"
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
            aria-label="Filter actual project storage records"
            placeholder="Filter records..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            data-testid="actual-storage-search"
            className="w-full rounded border border-stroke-strong bg-surface-base py-1.5 pl-7 pr-2.5 text-xs text-content-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-content-muted" data-testid="actual-storage-count">
            {records.length} record{records.length === 1 ? '' : 's'}
            {selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ''}
          </span>
          <VscButton
            variant="secondary"
            size="sm"
            disabled={loading || busyAction !== 'none'}
            onClick={() => void loadRecords(projectId, scopeId)}
            data-testid="actual-storage-refresh-btn"
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />}
          >
            Refresh
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            disabled={!scope.exportable || selectedExportableCount === 0 || busyAction !== 'none'}
            onClick={() => void handleExportSelected()}
            data-testid="actual-storage-export-btn"
            icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Export Selected ({selectedExportableCount})
          </VscButton>
          <VscButton
            variant="danger"
            size="sm"
            disabled={!scope.clearable || selectedClearableCount === 0 || busyAction !== 'none'}
            onClick={() => setConfirmClearOpen(true)}
            data-testid="actual-storage-clear-btn"
            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Clear Selected ({selectedClearableCount})
          </VscButton>
        </div>
      </div>

      {/* Confirmation dialog for scoped clearing */}
      {confirmClearOpen && (
        <div
          role="alertdialog"
          aria-label={`Confirm clearing ${selectedClearableCount} selected ${scope.label} records`}
          data-testid="actual-storage-clear-confirm"
          className="space-y-2 rounded border border-danger/50 bg-surface-base p-3"
        >
          <p className="font-medium text-content-primary">
            Clear {selectedClearableCount} selected record{selectedClearableCount === 1 ? '' : 's'} from &quot;{scope.label}&quot; in project &quot;{projectName}&quot;?
          </p>
          <p className="text-content-secondary">
            {scope.reversible
              ? 'This tab layout can be rebuilt when you reopen files.'
              : 'This deletion is irreversible for the selected records.'}{' '}
            Unselected records and other projects remain completely untouched.
          </p>
          <div className="max-h-24 overflow-y-auto rounded border border-stroke-subtle bg-surface-raised p-2 font-mono text-[11px] text-content-secondary">
            {selectedRecords
              .filter((r) => r.clearable && !r.protected)
              .map((r) => r.displayName)
              .join('\n')}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <VscButton
              variant="secondary"
              size="sm"
              disabled={busyAction !== 'none'}
              onClick={() => setConfirmClearOpen(false)}
              data-testid="actual-storage-clear-cancel-btn"
            >
              Cancel
            </VscButton>
            {scope.exportable && selectedExportableCount > 0 && (
              <VscButton
                variant="secondary"
                size="sm"
                disabled={busyAction !== 'none'}
                onClick={() => void handleExportSelected()}
                data-testid="actual-storage-clear-export-first-btn"
              >
                Export Selected First
              </VscButton>
            )}
            <VscButton
              variant="danger"
              size="sm"
              disabled={busyAction !== 'none'}
              onClick={() => void handleConfirmClear()}
              data-testid="actual-storage-clear-confirm-btn"
            >
              {busyAction === 'clear' ? 'Clearing...' : 'Confirm Clear'}
            </VscButton>
          </div>
        </div>
      )}

      {/* Records table */}
      {loading ? (
        <div
          data-testid="actual-storage-loading"
          className="rounded border border-stroke-subtle bg-surface-base p-6 text-center text-content-secondary"
        >
          Loading actual project storage records...
        </div>
      ) : filteredRecords.length === 0 ? (
        <div
          data-testid="actual-storage-empty"
          className="rounded border border-stroke-subtle bg-surface-base p-6 text-center text-content-secondary"
        >
          {records.length === 0
            ? `No persisted ${scope.label} records found for "${projectName}".`
            : 'No records match your filter.'}
        </div>
      ) : (
        <div
          className="overflow-hidden rounded border border-stroke-subtle"
          data-testid="actual-storage-list"
        >
          {/* Header row (tablet/desktop >= md) */}
          <div className="hidden grid-cols-[2.25rem_minmax(0,34%)_minmax(0,1fr)_6.5rem] items-center border-b border-stroke-subtle bg-surface-base text-xs font-medium text-content-secondary md:grid">
            <div className="px-2 py-2 text-center">
              <input
                type="checkbox"
                aria-label="Select all clearable records"
                disabled={selectableIds.length === 0}
                checked={
                  selectableIds.length > 0 &&
                  selectableIds.every((id) => selectedIds.has(id))
                }
                onChange={toggleSelectAll}
                data-testid="actual-storage-select-all"
              />
            </div>
            <div className="px-3 py-2">Record</div>
            <div className="px-3 py-2">Permitted Metadata / Preview</div>
            <div className="px-3 py-2 text-right">Size</div>
          </div>

          {/* Mobile select-all bar (< md) */}
          <div className="flex items-center justify-between border-b border-stroke-subtle bg-surface-base px-3 py-2 text-xs text-content-secondary md:hidden">
            <label className="flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                aria-label="Select all clearable records on mobile"
                disabled={selectableIds.length === 0}
                checked={
                  selectableIds.length > 0 &&
                  selectableIds.every((id) => selectedIds.has(id))
                }
                onChange={toggleSelectAll}
              />
              <span>Select all clearable</span>
            </label>
            <span className="font-mono text-[11px] text-content-muted">
              {filteredRecords.length} shown
            </span>
          </div>

          {/* Responsive rows: stacked cards on mobile (< md), aligned grid on >= md */}
          <ul
            role="list"
            className="divide-y divide-stroke-subtle bg-surface-raised text-xs"
          >
            {filteredRecords.map((rec) => {
              const checked = selectedIds.has(rec.recordId);
              return (
                <li
                  key={rec.recordId}
                  data-testid={`actual-storage-row-${rec.recordId}`}
                  className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 gap-y-1 px-3 py-2.5 md:grid-cols-[2.25rem_minmax(0,34%)_minmax(0,1fr)_6.5rem] md:gap-0 md:p-0"
                >
                  <div className="pt-0.5 text-center md:px-2 md:py-2">
                    <input
                      type="checkbox"
                      aria-label={`Select ${rec.displayName}`}
                      disabled={rec.protected}
                      checked={checked}
                      onChange={() => toggleSelect(rec.recordId)}
                      data-testid={`actual-storage-check-${rec.recordId}`}
                    />
                  </div>
                  <div className="min-w-0 font-mono text-content-primary md:px-3 md:py-2">
                    <div className="flex items-baseline justify-between gap-2 md:block">
                      <span className="min-w-0 [overflow-wrap:anywhere] font-medium">
                        {rec.displayName}
                      </span>
                      <span className="shrink-0 text-[11px] text-content-muted md:hidden">
                        {formatSize(rec.sizeBytes, rec.sizeKind)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 font-sans text-[10px] text-content-muted">
                      <span className="min-w-0 [overflow-wrap:anywhere]" title={rec.recordId}>
                        {rec.recordId}
                      </span>
                      {rec.protected && <VscBadge tone="neutral">Protected</VscBadge>}
                      {rec.sensitive && <VscBadge tone="warning">Sensitive</VscBadge>}
                    </div>
                  </div>
                  <div className="col-start-2 min-w-0 text-content-secondary md:col-start-auto md:px-3 md:py-2">
                    <div className="min-w-0 [overflow-wrap:anywhere]">{rec.summary}</div>
                    {rec.protectionReason && (
                      <div className="mt-0.5 text-[11px] text-content-muted">
                        {rec.protectionReason}
                      </div>
                    )}
                  </div>
                  <div className="hidden px-3 py-2 text-right font-mono text-[11px] text-content-muted md:block">
                    {formatSize(rec.sizeBytes, rec.sizeKind)}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
};

export default ActualProjectStoragePanel;

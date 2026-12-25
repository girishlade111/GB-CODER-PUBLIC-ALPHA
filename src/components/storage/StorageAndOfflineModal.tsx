import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Download,
  HardDrive,
  Info,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { formatBytes } from '../../services/projectArchiveService';
import {
  loadStoragePreferences,
  storagePersistenceService,
} from '../../services/storagePersistenceService';
import {
  scanStorageFootprint,
  type StorageFootprintReport,
} from '../../services/storage/storageAccountingService';
import {
  buildCacheCleanupPlan,
  executeCacheCleanupPlan,
  type CacheCleanupPlan,
  type CacheCleanupResult,
} from '../../services/storage/storageCleanupService';
import {
  getOfflinePrepCatalog,
  prepareSelectedOfflineAssets,
  runOfflineReadinessCheck,
  type OfflinePrepItem,
  type OfflineReadinessReport,
  type OfflineReadinessStatus,
} from '../../services/offline/offlineReadinessService';
import type { StorageOfflineTab } from '../../services/storage/openStorageOfflineEvent';
import { VscBadge, VscButton, VscCard } from '../ui/vscPrimitives';

export interface StorageAndOfflineModalProps {
  isOpen: boolean;
  initialTab: StorageOfflineTab;
  onClose: () => void;
  onExportBackup?: () => void;
  activeProjectName?: string | null;
  activeProjectFiles?: readonly ProjectFile[];
  activeRuntimeIds?: ReadonlySet<string>;
}

function statusBadgeTone(
  status: OfflineReadinessStatus,
): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'ready') return 'success';
  if (status === 'partial') return 'warning';
  if (status === 'not-ready') return 'danger';
  return 'neutral';
}

function statusLabel(status: OfflineReadinessStatus): string {
  if (status === 'ready') return 'READY';
  if (status === 'partial') return 'PARTIAL';
  if (status === 'not-ready') return 'NOT READY';
  return 'UNKNOWN';
}

function formatSizeOrUnknown(bytes: number | null): string {
  if (bytes === null) return 'Unknown';
  return formatBytes(bytes);
}

export const StorageAndOfflineModal: React.FC<StorageAndOfflineModalProps> = ({
  isOpen,
  initialTab,
  onClose,
  onExportBackup,
  activeProjectName,
  activeProjectFiles,
  activeRuntimeIds,
}) => {
  const [activeTab, setActiveTab] = useState<StorageOfflineTab>(initialTab);
  const [storageReport, setStorageReport] = useState<StorageFootprintReport | null>(null);
  const [storageScanning, setStorageScanning] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [selectedCacheIds, setSelectedCacheIds] = useState<Set<string>>(new Set());
  const [cleanupPlan, setCleanupPlan] = useState<CacheCleanupPlan | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<CacheCleanupResult | null>(null);
  const [retryingPersist, setRetryingPersist] = useState(false);

  const [offlineReport, setOfflineReport] = useState<OfflineReadinessReport | null>(null);
  const [offlineScanning, setOfflineScanning] = useState(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [selectedPrepIds, setSelectedPrepIds] = useState<Set<OfflinePrepItem['id']>>(new Set());
  const [prepBusy, setPrepBusy] = useState(false);
  const [prepProgress, setPrepProgress] = useState<string | null>(null);
  const [prepNotes, setPrepNotes] = useState<string[]>([]);
  const [prepErrors, setPrepErrors] = useState<Array<{ id: string; error: string }>>([]);

  const storageAbortRef = useRef<AbortController | null>(null);
  const offlineAbortRef = useRef<AbortController | null>(null);
  const prepAbortRef = useRef<AbortController | null>(null);
  const storageTabRef = useRef<HTMLButtonElement | null>(null);
  const offlineTabRef = useRef<HTMLButtonElement | null>(null);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, tab: StorageOfflineTab) => {
    const order: StorageOfflineTab[] = ['storage', 'offline'];
    const currentIndex = order.indexOf(tab);
    let nextTab: StorageOfflineTab | null = null;
    if (event.key === 'ArrowRight') nextTab = order[(currentIndex + 1) % order.length];
    else if (event.key === 'ArrowLeft') nextTab = order[(currentIndex - 1 + order.length) % order.length];
    else if (event.key === 'Home') nextTab = order[0];
    else if (event.key === 'End') nextTab = order[order.length - 1];
    if (!nextTab) return;
    event.preventDefault();
    setActiveTab(nextTab);
    (nextTab === 'storage' ? storageTabRef.current : offlineTabRef.current)?.focus();
  };

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, isOpen]);

  const runStorageScan = useCallback(async () => {
    storageAbortRef.current?.abort();
    const controller = new AbortController();
    storageAbortRef.current = controller;
    setStorageScanning(true);
    setStorageError(null);
    try {
      const report = await scanStorageFootprint({
        signal: controller.signal,
        activeRuntimeIds,
      });
      if (!controller.signal.aborted) {
        setStorageReport(report);
        // Prune selections that no longer exist or became protected.
        const selectableIds = new Set(
          report.cacheEntries.filter((e) => !e.isProtected).map((e) => e.entryId),
        );
        setSelectedCacheIds((prev) => {
          const next = new Set<string>();
          for (const id of prev) {
            if (selectableIds.has(id)) next.add(id);
          }
          return next;
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setStorageError(err instanceof Error ? err.message : 'Storage scan failed.');
      }
    } finally {
      if (storageAbortRef.current === controller) {
        storageAbortRef.current = null;
      }
      setStorageScanning(false);
    }
  }, [activeRuntimeIds]);

  const runOfflineScan = useCallback(async () => {
    offlineAbortRef.current?.abort();
    const controller = new AbortController();
    offlineAbortRef.current = controller;
    setOfflineScanning(true);
    setOfflineError(null);
    try {
      const prefs = loadStoragePreferences();
      const report = await runOfflineReadinessCheck({
        signal: controller.signal,
        projectFiles: activeProjectFiles,
        includeProjectDependencies: prefs.includeExternalDependencyScan,
      });
      if (!controller.signal.aborted) {
        setOfflineReport(report);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setOfflineError(err instanceof Error ? err.message : 'Offline readiness check failed.');
      }
    } finally {
      if (offlineAbortRef.current === controller) {
        offlineAbortRef.current = null;
      }
      setOfflineScanning(false);
    }
  }, [activeProjectFiles]);

  useEffect(() => {
    if (!isOpen) return;
    const prefs = loadStoragePreferences();
    if (activeTab === 'storage' && !storageReport && !storageScanning && prefs.autoRefreshExplorerOnOpen) {
      void runStorageScan();
    }
    if (activeTab === 'offline' && !offlineReport && !offlineScanning) {
      void runOfflineScan();
    }
  }, [isOpen, activeTab, storageReport, storageScanning, offlineReport, offlineScanning, runStorageScan, runOfflineScan]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (cleanupPlan) {
          setCleanupPlan(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, cleanupPlan, onClose]);

  useEffect(() => {
    return () => {
      storageAbortRef.current?.abort();
      offlineAbortRef.current?.abort();
      prepAbortRef.current?.abort();
    };
  }, []);

  const prepCatalog = useMemo<OfflinePrepItem[]>(
    () => (offlineReport ? getOfflinePrepCatalog(offlineReport.databaseEngines, offlineReport) : []),
    [offlineReport],
  );

  const toggleCacheSelection = (entryId: string) => {
    setCleanupResult(null);
    setSelectedCacheIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  };

  const handlePreviewCleanup = () => {
    if (!storageReport || selectedCacheIds.size === 0) return;
    setCleanupResult(null);
    const plan = buildCacheCleanupPlan(storageReport, selectedCacheIds, { activeRuntimeIds });
    setCleanupPlan(plan);
  };

  const handleConfirmCleanup = async () => {
    if (!cleanupPlan) return;
    setCleanupBusy(true);
    try {
      const result = await executeCacheCleanupPlan(cleanupPlan, {
        confirmed: true,
        activeRuntimeIds,
      });
      setCleanupResult(result);
      setCleanupPlan(null);
      setSelectedCacheIds(new Set());
      // Refresh both storage footprint and offline readiness after cleanup.
      await Promise.all([runStorageScan(), runOfflineScan()]);
    } finally {
      setCleanupBusy(false);
    }
  };

  const handleRetryPersistence = async () => {
    setRetryingPersist(true);
    try {
      await storagePersistenceService.requestStoragePersistence({ force: true });
      await runStorageScan();
    } finally {
      setRetryingPersist(false);
    }
  };

  const togglePrepSelection = (id: OfflinePrepItem['id']) => {
    setSelectedPrepIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePrepareOffline = async () => {
    if (selectedPrepIds.size === 0) return;
    prepAbortRef.current?.abort();
    const controller = new AbortController();
    prepAbortRef.current = controller;
    setPrepBusy(true);
    setPrepProgress('Starting explicit offline asset preparation...');
    setPrepNotes([]);
    setPrepErrors([]);
    try {
      const result = await prepareSelectedOfflineAssets(Array.from(selectedPrepIds), {
        signal: controller.signal,
        onProgress: (msg) => setPrepProgress(msg),
      });
      setPrepNotes(result.notes);
      setPrepErrors(result.failed);
      setPrepProgress(
        result.cancelled
          ? 'Preparation cancelled.'
          : result.ok
            ? 'Preparation completed. Rechecking offline readiness...'
            : 'Preparation finished with errors.',
      );
      await runOfflineScan();
      await runStorageScan();
    } finally {
      if (prepAbortRef.current === controller) {
        prepAbortRef.current = null;
      }
      setPrepBusy(false);
    }
  };

  if (!isOpen) return null;

  const permanentCats = (storageReport?.categories ?? []).filter((c) => c.bucket === 'permanent');
  const disposableCats = (storageReport?.categories ?? []).filter((c) => c.bucket === 'disposable-cache');
  const unverifiedCats = (storageReport?.categories ?? []).filter((c) => c.bucket === 'unverified');
  const maxPermBytes = Math.max(
    1,
    ...permanentCats.map((c) => (typeof c.logicalBytes === 'number' ? c.logicalBytes : 0)),
  );
  const selectableCacheEntries = (storageReport?.cacheEntries ?? []).filter(
    (e) => e.category !== 'app-shell-cache',
  );
  const protectedShellEntries = (storageReport?.cacheEntries ?? []).filter(
    (e) => e.category === 'app-shell-cache',
  );

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Storage Footprint Explorer and Offline Readiness"
      data-testid="storage-offline-modal"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-stroke-subtle bg-surface-raised text-content-primary shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-subtle bg-surface-base px-4 py-3">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-accent" aria-hidden />
            <h2 className="text-sm font-semibold">Storage & Offline Readiness</h2>
          </div>
          <div className="flex items-center gap-2">
            <div
              role="tablist"
              aria-label="Storage and offline sections"
              className="flex rounded border border-stroke-subtle bg-surface-canvas p-0.5 text-xs"
            >
              <button
                ref={storageTabRef}
                id="storage-offline-tab-storage"
                type="button"
                role="tab"
                aria-selected={activeTab === 'storage'}
                aria-controls="storage-offline-panel-storage"
                tabIndex={activeTab === 'storage' ? 0 : -1}
                data-testid="tab-storage-explorer"
                onClick={() => setActiveTab('storage')}
                onKeyDown={(e) => handleTabKeyDown(e, 'storage')}
                className={`rounded px-2.5 py-1 font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  activeTab === 'storage'
                    ? 'bg-accent text-accent-fg'
                    : 'text-content-secondary hover:text-content-primary'
                }`}
              >
                Storage Explorer
              </button>
              <button
                ref={offlineTabRef}
                id="storage-offline-tab-offline"
                type="button"
                role="tab"
                aria-selected={activeTab === 'offline'}
                aria-controls="storage-offline-panel-offline"
                tabIndex={activeTab === 'offline' ? 0 : -1}
                data-testid="tab-offline-readiness"
                onClick={() => setActiveTab('offline')}
                onKeyDown={(e) => handleTabKeyDown(e, 'offline')}
                className={`rounded px-2.5 py-1 font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  activeTab === 'offline'
                    ? 'bg-accent text-accent-fg'
                    : 'text-content-secondary hover:text-content-primary'
                }`}
              >
                Offline Readiness
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Storage and Offline Readiness dialog"
              data-testid="btn-close-storage-offline"
              className="rounded p-1 text-content-muted hover:bg-surface-hover hover:text-content-primary"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {activeTab === 'storage' && (
            <div
              id="storage-offline-panel-storage"
              role="tabpanel"
              aria-labelledby="storage-offline-tab-storage"
              tabIndex={0}
              className="space-y-4 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded"
              data-testid="storage-explorer-panel"
            >
              {/* Top actions */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-content-muted">
                  {storageReport
                    ? `Last measured: ${new Date(storageReport.measuredAt).toLocaleString()}`
                    : 'Not yet scanned in this view.'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onExportBackup && (
                    <VscButton
                      variant="secondary"
                      size="sm"
                      onClick={onExportBackup}
                      icon={<Archive className="h-3.5 w-3.5" aria-hidden />}
                    >
                      Export Backup
                    </VscButton>
                  )}
                  {storageScanning ? (
                    <VscButton
                      variant="ghost"
                      size="sm"
                      onClick={() => storageAbortRef.current?.abort()}
                      data-testid="btn-cancel-storage-scan"
                    >
                      Cancel Scan
                    </VscButton>
                  ) : (
                    <VscButton
                      variant="primary"
                      size="sm"
                      onClick={() => void runStorageScan()}
                      data-testid="btn-refresh-storage-scan"
                      icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
                    >
                      Refresh
                    </VscButton>
                  )}
                </div>
              </div>

              {storageError && (
                <div
                  role="alert"
                  className="rounded border border-red-500/40 bg-surface-canvas p-3 text-red-300"
                >
                  {storageError}
                </div>
              )}

              {/* Browser estimate summary */}
              {storageReport && (
                <VscCard className="bg-surface-canvas p-3 space-y-2" data-testid="storage-estimate-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-content-primary">
                        Browser Storage Estimate (Origin-Wide)
                      </span>
                      <VscBadge tone="neutral">Estimate</VscBadge>
                      <VscBadge
                        tone={storageReport.browserEstimate.persisted ? 'success' : 'warning'}
                      >
                        {storageReport.browserEstimate.persisted ? 'Persisted' : 'Best-effort'}
                      </VscBadge>
                    </div>
                    {!storageReport.browserEstimate.persisted && (
                      <VscButton
                        variant="secondary"
                        size="sm"
                        disabled={retryingPersist}
                        onClick={() => void handleRetryPersistence()}
                      >
                        {retryingPersist ? 'Requesting...' : 'Retry Persistence'}
                      </VscButton>
                    )}
                  </div>

                  {storageReport.browserEstimate.supported ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-4 text-[11px]">
                      <div>
                        <span className="text-content-muted">Estimated usage:</span>{' '}
                        <span className="font-medium text-content-primary">
                          {formatSizeOrUnknown(storageReport.browserEstimate.usageBytes)}
                        </span>
                      </div>
                      <div>
                        <span className="text-content-muted">Estimated quota:</span>{' '}
                        <span className="font-medium text-content-primary">
                          {formatSizeOrUnknown(storageReport.browserEstimate.quotaBytes)}
                        </span>
                      </div>
                      <div>
                        <span className="text-content-muted">Estimated remaining:</span>{' '}
                        <span className="font-medium text-content-primary">
                          {formatSizeOrUnknown(storageReport.browserEstimate.remainingBytes)}
                        </span>
                      </div>
                      <div>
                        <span className="text-content-muted">Warning threshold:</span>{' '}
                        <span className="font-medium text-content-primary">
                          {storageReport.browserEstimate.thresholdPercent}%
                          {storageReport.browserEstimate.percentUsed !== null
                            ? ` (${storageReport.browserEstimate.percentUsed.toFixed(1)}% used)`
                            : ''}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-content-muted">
                      {storageReport.browserEstimate.unavailableReason ||
                        'Browser storage estimate API is unavailable.'}
                    </p>
                  )}

                  <p className="text-[11px] text-content-muted">
                    Browser estimates differ from logical record sizes below because of IndexedDB overhead,
                    compression, and browser-internal metadata.
                  </p>
                </VscCard>
              )}

              {!storageReport && storageScanning && (
                <div className="py-8 text-center text-content-muted">
                  Scanning application-owned storage scopes...
                </div>
              )}

              {!storageReport && !storageScanning && (
                <div className="rounded border border-stroke-subtle bg-surface-canvas p-6 text-center space-y-2">
                  <p className="text-content-secondary">
                    Click Refresh to inspect GB Coder projects, checkpoints, databases, and caches.
                  </p>
                  <VscButton
                    variant="primary"
                    size="sm"
                    onClick={() => void runStorageScan()}
                  >
                    Scan Storage Footprint
                  </VscButton>
                </div>
              )}

              {storageReport && (
                <>
                  {/* Section A: Permanent User-Owned Data */}
                  <VscCard className="bg-surface-canvas p-3 space-y-3" data-testid="storage-permanent-section">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden />
                        <h3 className="text-xs font-semibold text-content-primary">
                          A. User-Owned Permanent Data (Protected)
                        </h3>
                      </div>
                      <span className="text-[11px] text-content-secondary">
                        Measured logical total: {formatBytes(storageReport.totals.permanentLogicalBytes)}
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="border-b border-stroke-subtle text-content-muted">
                            <th className="py-1.5 pr-3 font-medium">Category</th>
                            <th className="py-1.5 pr-3 font-medium">Logical Size</th>
                            <th className="py-1.5 pr-3 font-medium">Share</th>
                            <th className="py-1.5 pr-3 font-medium">Items</th>
                            <th className="py-1.5 font-medium">Notes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {permanentCats.map((cat) => {
                            const ratio =
                              typeof cat.logicalBytes === 'number'
                                ? Math.min(100, Math.round((cat.logicalBytes / maxPermBytes) * 100))
                                : 0;
                            return (
                              <tr key={cat.id} className="border-b border-stroke-subtle/60 align-top">
                                <td className="py-1.5 pr-3 font-medium text-content-primary">
                                  {cat.label}
                                </td>
                                <td className="py-1.5 pr-3 whitespace-nowrap">
                                  {cat.logicalBytes === null
                                    ? `Unavailable (${cat.status})`
                                    : formatBytes(cat.logicalBytes)}
                                </td>
                                <td className="py-1.5 pr-3 w-24">
                                  <div
                                    className="h-1.5 w-full rounded bg-surface-raised overflow-hidden"
                                    aria-hidden
                                  >
                                    <div
                                      className="h-full bg-accent"
                                      style={{ width: `${ratio}%` }}
                                    />
                                  </div>
                                </td>
                                <td className="py-1.5 pr-3">{cat.entryCount}</td>
                                <td className="py-1.5 text-content-muted">
                                  {cat.note || cat.description}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Checkpoint deduplication */}
                    {storageReport.checkpointDeduplication.available && (
                      <div
                        className="rounded border border-stroke-subtle bg-surface-base p-2.5 text-[11px] space-y-1"
                        data-testid="checkpoint-dedup-summary"
                      >
                        <div className="font-medium text-content-primary">
                          Content-Addressed Checkpoint Deduplication
                        </div>
                        <p className="text-content-secondary">
                          {storageReport.checkpointDeduplication.checkpointCount} checkpoint(s) reference{' '}
                          {formatBytes(storageReport.checkpointDeduplication.logicalReferenceBytes)} logical total,
                          stored as {storageReport.checkpointDeduplication.uniqueBlobCount} unique blob(s) (
                          {formatBytes(storageReport.checkpointDeduplication.uniqueBlobBytes)} counted once).
                          Shared blobs: {storageReport.checkpointDeduplication.sharedBlobCount} (
                          {storageReport.checkpointDeduplication.crossProjectSharedBlobCount} across projects).
                          Deduplication savings:{' '}
                          {formatBytes(storageReport.checkpointDeduplication.dedupSavedBytes)}.
                        </p>
                      </div>
                    )}

                    {/* Per-project breakdown */}
                    {storageReport.projects.length > 0 && (
                      <div className="space-y-1.5">
                        <h4 className="text-[11px] font-semibold text-content-primary">
                          Per-Project Logical Breakdown
                        </h4>
                        <div className="overflow-x-auto">
                          <table
                            className="w-full border-collapse text-left text-[11px]"
                            data-testid="per-project-storage-table"
                          >
                            <thead>
                              <tr className="border-b border-stroke-subtle text-content-muted">
                                <th className="py-1 pr-3 font-medium">Project</th>
                                <th className="py-1 pr-3 font-medium">Files</th>
                                <th className="py-1 pr-3 font-medium">Checkpoint Refs</th>
                                <th className="py-1 pr-3 font-medium">Local DBs</th>
                                <th className="py-1 font-medium">Audit Runs</th>
                              </tr>
                            </thead>
                            <tbody>
                              {storageReport.projects.map((p) => (
                                <tr key={p.projectId} className="border-b border-stroke-subtle/50">
                                  <td className="py-1 pr-3 font-medium text-content-primary">
                                    {p.projectName}
                                  </td>
                                  <td className="py-1 pr-3">
                                    {formatBytes(p.fileLogicalBytes)} ({p.fileCount})
                                  </td>
                                  <td className="py-1 pr-3">
                                    {formatBytes(p.checkpointLogicalReferenceBytes)} ({p.checkpointCount})
                                  </td>
                                  <td className="py-1 pr-3">
                                    {formatBytes(p.databaseLogicalBytes)} ({p.databaseCount})
                                  </td>
                                  <td className="py-1">
                                    {formatBytes(p.auditLogicalBytes)} ({p.auditRunCount})
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-[10px] text-content-muted">
                          Note: Checkpoint references are per-project logical sizes; shared content-addressed
                          blobs are counted only once in the global Checkpoints total above.
                        </p>
                      </div>
                    )}

                    <p className="text-[11px] text-content-muted">
                      To remove projects, checkpoints, databases, or collections, use their dedicated workflows
                      (Projects dashboard, Time Machine, Database Studio, Collections). Always export a backup first.
                    </p>
                  </VscCard>

                  {/* Section B: Potentially Disposable Cache Data */}
                  <VscCard className="bg-surface-canvas p-3 space-y-3" data-testid="storage-disposable-section">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Database className="h-4 w-4 text-accent" aria-hidden />
                        <h3 className="text-xs font-semibold text-content-primary">
                          B. Potentially Disposable Cache Data
                        </h3>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-content-secondary">
                          Known size: {formatBytes(storageReport.totals.disposableKnownCacheBytes)}
                          {storageReport.totals.unknownSizeCacheEntries > 0
                            ? ` (+${storageReport.totals.unknownSizeCacheEntries} unknown)`
                            : ''}
                        </span>
                        <VscButton
                          variant="secondary"
                          size="sm"
                          disabled={selectedCacheIds.size === 0 || cleanupBusy}
                          onClick={handlePreviewCleanup}
                          data-testid="btn-preview-cache-cleanup"
                          icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
                        >
                          Preview Cleanup ({selectedCacheIds.size})
                        </VscButton>
                      </div>
                    </div>

                    {cleanupResult && (
                      <div
                        role="status"
                        data-testid="cache-cleanup-result"
                        className={`rounded border p-2.5 text-[11px] ${
                          cleanupResult.ok
                            ? 'border-emerald-500/40 bg-surface-base text-emerald-300'
                            : 'border-amber-500/40 bg-surface-base text-amber-300'
                        }`}
                      >
                        {cleanupResult.error ? (
                          <p>{cleanupResult.error}</p>
                        ) : (
                          <p>
                            Removed {cleanupResult.removedCount} cache entry(s), reclaimed{' '}
                            {formatBytes(cleanupResult.knownReclaimedBytes)} known bytes
                            {cleanupResult.unknownSizeRemovedCount > 0
                              ? ` (${cleanupResult.unknownSizeRemovedCount} unknown-size entry(s) removed)`
                              : ''}
                            {cleanupResult.skippedProtectedCount > 0
                              ? `, skipped ${cleanupResult.skippedProtectedCount} protected entry(s)`
                              : ''}
                            {cleanupResult.failedCount > 0
                              ? `, ${cleanupResult.failedCount} failed`
                              : ''}
                            .
                          </p>
                        )}
                      </div>
                    )}

                    {/* Cleanup preview panel */}
                    {cleanupPlan && (
                      <div
                        data-testid="cache-cleanup-preview"
                        className="rounded border border-amber-500/50 bg-surface-base p-3 space-y-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-amber-300">
                            Confirm Disposable Cache Cleanup
                          </span>
                          <span className="text-content-muted">
                            Expires {new Date(cleanupPlan.expiresAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="text-content-secondary">
                          Selected {cleanupPlan.candidates.length} cache entry(s) totaling{' '}
                          {formatBytes(cleanupPlan.knownReclaimableBytes)} known bytes
                          {cleanupPlan.unknownSizeCount > 0
                            ? ` plus ${cleanupPlan.unknownSizeCount} entry(s) with unknown size`
                            : ''}
                          . Permanent project files, checkpoints, databases, and active app shell are never deleted.
                        </p>
                        {cleanupPlan.affectedCapabilities.length > 0 && (
                          <ul className="list-disc pl-4 text-content-secondary space-y-0.5">
                            {cleanupPlan.affectedCapabilities.map((cap) => (
                              <li key={cap}>{cap}</li>
                            ))}
                          </ul>
                        )}
                        <div className="max-h-32 overflow-y-auto rounded border border-stroke-subtle bg-surface-canvas p-2 space-y-0.5">
                          {cleanupPlan.candidates.map((c) => (
                            <div key={c.entryId} className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono text-[10px]">{c.displayLabel}</span>
                              <span className="shrink-0 text-content-muted">
                                {c.sizeBytes === null ? 'Unknown' : formatBytes(c.sizeBytes)}
                              </span>
                            </div>
                          ))}
                        </div>
                        {cleanupPlan.rejected.length > 0 && (
                          <p className="text-amber-300">
                            Excluded {cleanupPlan.rejected.length} protected/ineligible item(s).
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <VscButton
                            variant="ghost"
                            size="sm"
                            onClick={() => setCleanupPlan(null)}
                            data-testid="btn-cancel-cleanup-preview"
                          >
                            Cancel
                          </VscButton>
                          <VscButton
                            variant="danger"
                            size="sm"
                            disabled={cleanupBusy || cleanupPlan.candidates.length === 0}
                            onClick={() => void handleConfirmCleanup()}
                            data-testid="btn-confirm-cleanup-delete"
                          >
                            {cleanupBusy ? 'Removing...' : 'Confirm Remove Selected'}
                          </VscButton>
                        </div>
                      </div>
                    )}

                    {/* Category summary */}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {disposableCats.map((cat) => (
                        <div
                          key={cat.id}
                          className="rounded border border-stroke-subtle bg-surface-base p-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-content-primary">{cat.label}</span>
                            <span>
                              {cat.logicalBytes === null ? 'Unknown' : formatBytes(cat.logicalBytes)}
                            </span>
                          </div>
                          <p className="text-content-muted mt-0.5">
                            {cat.entryCount} item(s). {cat.note || cat.description}
                          </p>
                        </div>
                      ))}
                    </div>

                    {/* Selectable exact cache entries */}
                    {selectableCacheEntries.length === 0 ? (
                      <p className="text-[11px] text-content-muted">
                        No disposable CacheStorage entries found in known GB Coder cache namespaces.
                      </p>
                    ) : (
                      <div className="max-h-60 overflow-y-auto rounded border border-stroke-subtle bg-surface-base">
                        <table className="w-full border-collapse text-left text-[11px]">
                          <thead className="sticky top-0 bg-surface-base border-b border-stroke-subtle text-content-muted">
                            <tr>
                              <th className="py-1.5 pl-2 pr-2 w-8">Sel</th>
                              <th className="py-1.5 pr-2 font-medium">Entry</th>
                              <th className="py-1.5 pr-2 font-medium">Cache</th>
                              <th className="py-1.5 pr-2 font-medium">Size</th>
                              <th className="py-1.5 pr-2 font-medium">Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectableCacheEntries.map((entry) => {
                              const checked = selectedCacheIds.has(entry.entryId);
                              return (
                                <tr
                                  key={entry.entryId}
                                  className="border-b border-stroke-subtle/50 hover:bg-surface-hover/40"
                                >
                                  <td className="py-1 pl-2 pr-2">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={entry.isProtected}
                                      onChange={() => toggleCacheSelection(entry.entryId)}
                                      aria-label={`Select cache entry ${entry.displayLabel}`}
                                      data-testid={`cache-entry-checkbox-${entry.cacheName}`}
                                    />
                                  </td>
                                  <td className="py-1 pr-2 font-mono text-[10px] truncate max-w-[260px]" title={entry.requestUrl}>
                                    {entry.displayLabel}
                                  </td>
                                  <td className="py-1 pr-2 text-content-muted">{entry.cacheName}</td>
                                  <td className="py-1 pr-2 whitespace-nowrap">
                                    {entry.sizeBytes === null
                                      ? entry.isOpaque
                                        ? 'Unknown (opaque)'
                                        : 'Unknown'
                                      : `${formatBytes(entry.sizeBytes)}${entry.sizeStatus === 'header' ? ' (hdr)' : ''}`}
                                  </td>
                                  <td className="py-1 pr-2">
                                    {entry.isProtected ? (
                                      <VscBadge tone="warning">Protected</VscBadge>
                                    ) : (
                                      <VscBadge tone="neutral">Disposable</VscBadge>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </VscCard>

                  {/* Section C: Unverified / Protected / Unknown */}
                  <VscCard className="bg-surface-canvas p-3 space-y-2" data-testid="storage-unverified-section">
                    <div className="flex items-center gap-2">
                      <Info className="h-4 w-4 text-content-secondary" aria-hidden />
                      <h3 className="text-xs font-semibold text-content-primary">
                        C. Protected App Shell & Unverified Storage
                      </h3>
                    </div>
                    {unverifiedCats.map((cat) => (
                      <div key={cat.id} className="flex items-center justify-between text-[11px]">
                        <span className="text-content-primary font-medium">{cat.label}</span>
                        <span className="text-content-secondary">
                          {cat.logicalBytes === null ? 'Unknown' : formatBytes(cat.logicalBytes)} ({cat.entryCount} entries)
                        </span>
                      </div>
                    ))}
                    {protectedShellEntries.length > 0 && (
                      <p className="text-[11px] text-content-muted">
                        {protectedShellEntries.length} active service-worker app shell entry(s) are protected from deletion.
                      </p>
                    )}
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-content-muted">
                      {storageReport.limitations.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                      {storageReport.disclosures.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </VscCard>
                </>
              )}
            </div>
          )}

          {activeTab === 'offline' && (
            <div
              id="storage-offline-panel-offline"
              role="tabpanel"
              aria-labelledby="storage-offline-tab-offline"
              tabIndex={0}
              className="space-y-4 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded"
              data-testid="offline-readiness-panel"
            >
              {/* Header status */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {offlineReport?.navigatorOnline === false ? (
                    <VscBadge tone="warning">
                      <span className="inline-flex items-center gap-1">
                        <WifiOff className="h-3 w-3" aria-hidden />
                        Network hint: Offline
                      </span>
                    </VscBadge>
                  ) : (
                    <VscBadge tone="neutral">
                      <span className="inline-flex items-center gap-1">
                        <Wifi className="h-3 w-3" aria-hidden />
                        Network hint: {offlineReport?.navigatorOnline ? 'Online' : 'Unknown'}
                      </span>
                    </VscBadge>
                  )}
                  {offlineReport && (
                    <>
                      <VscBadge tone={offlineReport.serviceWorkerActive ? 'success' : 'warning'}>
                        SW: {offlineReport.serviceWorkerState}
                      </VscBadge>
                      <VscBadge tone={offlineReport.indexedDbAvailable ? 'success' : 'danger'}>
                        IndexedDB: {offlineReport.indexedDbAvailable ? 'Available' : 'Unavailable'}
                      </VscBadge>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {offlineScanning ? (
                    <VscButton
                      variant="ghost"
                      size="sm"
                      onClick={() => offlineAbortRef.current?.abort()}
                    >
                      Cancel
                    </VscButton>
                  ) : (
                    <VscButton
                      variant="primary"
                      size="sm"
                      onClick={() => void runOfflineScan()}
                      data-testid="btn-recheck-offline"
                      icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
                    >
                      Recheck Readiness
                    </VscButton>
                  )}
                </div>
              </div>

              {offlineError && (
                <div
                  role="alert"
                  className="rounded border border-red-500/40 bg-surface-canvas p-3 text-red-300"
                >
                  {offlineError}
                </div>
              )}

              {offlineScanning && !offlineReport && (
                <div className="py-8 text-center text-content-muted">
                  Inspecting service worker, caches, and runtime readiness...
                </div>
              )}

              {offlineReport && (
                <>
                  {/* Category assessments */}
                  <div className="space-y-2">
                    {offlineReport.categories.map((cat) => (
                      <VscCard
                        key={cat.id}
                        className="bg-surface-canvas p-3 space-y-2"
                        data-testid={`offline-category-${cat.id}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-content-primary">{cat.label}</span>
                            <VscBadge tone={statusBadgeTone(cat.status)}>
                              {statusLabel(cat.status)}
                            </VscBadge>
                          </div>
                          <span className="text-[10px] text-content-muted">
                            Checked {new Date(cat.checkedAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="text-[11px] text-content-secondary">{cat.summary}</p>
                        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 text-[11px] text-content-muted">
                          <div>
                            <span className="font-medium text-content-secondary">Warm offline:</span>{' '}
                            {cat.warmOfflineNote}
                          </div>
                          <div>
                            <span className="font-medium text-content-secondary">Cold offline:</span>{' '}
                            {cat.coldStartNote}
                          </div>
                        </div>
                        <div className="space-y-1">
                          {cat.checkedResources.map((res) => (
                            <div
                              key={res.name}
                              className="flex flex-wrap items-start justify-between gap-2 rounded border border-stroke-subtle/60 bg-surface-base px-2 py-1 text-[11px]"
                            >
                              <div className="flex items-center gap-1.5">
                                {res.state === 'cached' || res.state === 'available' ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden />
                                ) : (
                                  <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden />
                                )}
                                <span className="font-medium text-content-primary">{res.name}</span>
                              </div>
                              <span className="text-content-muted">{res.detail}</span>
                            </div>
                          ))}
                        </div>
                        {cat.missingDependencies.length > 0 && (
                          <div className="text-[11px] text-amber-300">
                            Missing / online-required: {cat.missingDependencies.join('; ')}
                          </div>
                        )}
                        {cat.recoveryActions.length > 0 && (
                          <div className="text-[11px] text-content-secondary">
                            Recovery: {cat.recoveryActions.join(' ')}
                          </div>
                        )}
                      </VscCard>
                    ))}
                  </div>

                  {/* External Project Dependencies */}
                  {offlineReport.projectDependencies && (
                    <VscCard
                      className="bg-surface-canvas p-3 space-y-2"
                      data-testid="offline-project-deps"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-content-primary">
                          Active Project External Dependencies
                          {activeProjectName ? `: ${activeProjectName}` : ''}
                        </h3>
                        <span className="text-[11px] text-content-muted">
                          Scanned {offlineReport.projectDependencies.scannedFileCount}/
                          {offlineReport.projectDependencies.totalFileCount} file(s)
                        </span>
                      </div>
                      {offlineReport.projectDependencies.dependencies.length === 0 ? (
                        <p className="text-[11px] text-content-secondary">
                          No external URLs or dynamic imports detected in the scanned project files.
                        </p>
                      ) : (
                        <div className="max-h-48 overflow-y-auto rounded border border-stroke-subtle bg-surface-base">
                          <table className="w-full border-collapse text-left text-[11px]">
                            <thead className="sticky top-0 bg-surface-base border-b border-stroke-subtle text-content-muted">
                              <tr>
                                <th className="py-1 pl-2 pr-2 font-medium">Type</th>
                                <th className="py-1 pr-2 font-medium">Confidence</th>
                                <th className="py-1 pr-2 font-medium">Target (redacted)</th>
                                <th className="py-1 pr-2 font-medium">Source</th>
                              </tr>
                            </thead>
                            <tbody>
                              {offlineReport.projectDependencies.dependencies.map((dep, idx) => (
                                <tr key={`${dep.path}-${dep.line}-${idx}`} className="border-b border-stroke-subtle/50">
                                  <td className="py-1 pl-2 pr-2 whitespace-nowrap">{dep.kind}</td>
                                  <td className="py-1 pr-2 whitespace-nowrap">
                                    <VscBadge
                                      tone={
                                        dep.confidence === 'verified-static'
                                          ? 'warning'
                                          : dep.confidence === 'dynamic-unresolved'
                                            ? 'danger'
                                            : 'neutral'
                                      }
                                    >
                                      {dep.confidence}
                                    </VscBadge>
                                  </td>
                                  <td className="py-1 pr-2 font-mono text-[10px] break-all">{dep.target}</td>
                                  <td className="py-1 pr-2 whitespace-nowrap text-content-muted">
                                    {dep.path}:{dep.line}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-content-muted">
                        {offlineReport.projectDependencies.limitations.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </ul>
                    </VscCard>
                  )}

                  {/* Explicit Prepare for Offline */}
                  <VscCard className="bg-surface-canvas p-3 space-y-3" data-testid="offline-prep-panel">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Download className="h-4 w-4 text-accent" aria-hidden />
                        <h3 className="text-xs font-semibold text-content-primary">
                          Prepare for Offline (Explicit Opt-In)
                        </h3>
                      </div>
                      <div className="flex items-center gap-2">
                        {prepBusy ? (
                          <VscButton
                            variant="ghost"
                            size="sm"
                            onClick={() => prepAbortRef.current?.abort()}
                            data-testid="btn-cancel-offline-prep"
                          >
                            Cancel
                          </VscButton>
                        ) : (
                          <VscButton
                            variant="primary"
                            size="sm"
                            disabled={selectedPrepIds.size === 0}
                            onClick={() => void handlePrepareOffline()}
                            data-testid="btn-prepare-offline"
                          >
                            Prepare Selected ({selectedPrepIds.size})
                          </VscButton>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      {prepCatalog.map((item) => {
                        const checked = selectedPrepIds.has(item.id);
                        return (
                          <label
                            key={item.id}
                            className="flex items-start justify-between gap-3 rounded border border-stroke-subtle bg-surface-base p-2 cursor-pointer"
                          >
                            <div className="flex items-start gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={prepBusy}
                                onChange={() => togglePrepSelection(item.id)}
                                data-testid={`prep-checkbox-${item.id}`}
                                className="mt-0.5"
                              />
                              <div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-content-primary">
                                    {item.label}
                                  </span>
                                  {item.version && (
                                    <span className="text-[10px] text-content-muted">
                                      v{item.version}
                                    </span>
                                  )}
                                  {item.alreadyPrepared && (
                                    <VscBadge tone="success">Cached</VscBadge>
                                  )}
                                  {item.integrityVerified && (
                                    <VscBadge tone="neutral">SHA-256</VscBadge>
                                  )}
                                </div>
                                <p className="text-[11px] text-content-secondary">
                                  {item.description}
                                </p>
                                <p className="text-[10px] text-content-muted">{item.note}</p>
                              </div>
                            </div>
                            <span className="shrink-0 text-[11px] text-content-secondary">
                              {item.approximateBytes !== null
                                ? `~${formatBytes(item.approximateBytes)}`
                                : 'Size varies'}
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    {prepProgress && (
                      <p className="text-[11px] text-content-secondary" role="status">
                        {prepProgress}
                      </p>
                    )}
                    {prepNotes.length > 0 && (
                      <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-emerald-300">
                        {prepNotes.map((n) => (
                          <li key={n}>{n}</li>
                        ))}
                      </ul>
                    )}
                    {prepErrors.length > 0 && (
                      <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-red-300">
                        {prepErrors.map((e) => (
                          <li key={e.id}>
                            {e.id}: {e.error}
                          </li>
                        ))}
                      </ul>
                    )}
                  </VscCard>

                  {/* Disclosures */}
                  <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-content-muted">
                    {offlineReport.disclosures.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default StorageAndOfflineModal;

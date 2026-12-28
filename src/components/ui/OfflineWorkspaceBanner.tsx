import React, { Suspense, useEffect, useState } from 'react';
import { AlertTriangle, Download, HardDrive, RefreshCw, ShieldCheck, WifiOff, X } from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import {
  applyPwaUpdate,
  dismissOfflineReady,
  getPwaUpdateState,
  postponePwaUpdate,
  registerPwaUpdates,
  subscribePwaUpdate,
  type PwaUpdateState,
} from '../../services/pwaUpdateService';
import {
  loadStoragePreferences,
  STORAGE_PREFERENCES_UPDATED_EVENT,
  storagePersistenceService,
  type StoragePersistenceStatus,
} from '../../services/storagePersistenceService';
import {
  OPEN_STORAGE_OFFLINE_EVENT,
  openStorageOfflineModal,
  type OpenStorageOfflineDetail,
  type StorageOfflineTab,
} from '../../services/storage/openStorageOfflineEvent';

const LazyStorageAndOfflineModal = React.lazy(() =>
  import('../storage/StorageAndOfflineModal').then((m) => ({
    default: m.StorageAndOfflineModal,
  })),
);

interface OfflineWorkspaceBannerProps {
  /** Flushes active project edits before an approved service-worker reload. */
  onFlushBeforeReload?: () => Promise<boolean>;
  /** Opens backup/export flow when storage quota is high or a write fails. */
  onExportBackup?: () => void;
  /** Latest storage write failure message (clears on retry/dismiss). */
  storageWriteError?: string | null;
  onDismissStorageError?: () => void;
  onRetrySave?: () => void;
  /** Active project metadata for scoped external dependency scanning. */
  activeProjectName?: string | null;
  activeProjectFiles?: readonly ProjectFile[];
  /** Optional non-modal banner slot stacked above status cards to prevent bottom-right overlap. */
  topSlot?: React.ReactNode;
}

export const OfflineWorkspaceBanner: React.FC<OfflineWorkspaceBannerProps> = ({
  onFlushBeforeReload,
  onExportBackup,
  storageWriteError,
  onDismissStorageError,
  onRetrySave,
  activeProjectName,
  activeProjectFiles,
  topSlot,
}) => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [showOfflineDetails, setShowOfflineDetails] = useState(false);
  const [pwaState, setPwaState] = useState<PwaUpdateState>(() => getPwaUpdateState());
  const [quotaStatus, setQuotaStatus] = useState<StoragePersistenceStatus | null>(null);
  const [dismissedQuota, setDismissedQuota] = useState(false);
  const [explorerState, setExplorerState] = useState<{ open: boolean; tab: StorageOfflineTab }>({
    open: false,
    tab: 'storage',
  });

  useEffect(() => {
    void registerPwaUpdates();
    const unsub = subscribePwaUpdate(() => setPwaState(getPwaUpdateState()));
    return unsub;
  }, []);

  useEffect(() => {
    const handleOpen = (e: Event) => {
      const detail = (e as CustomEvent<OpenStorageOfflineDetail>).detail;
      const tab: StorageOfflineTab = detail?.tab === 'offline' ? 'offline' : 'storage';
      setExplorerState({ open: true, tab });
    };
    window.addEventListener(OPEN_STORAGE_OFFLINE_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_STORAGE_OFFLINE_EVENT, handleOpen);
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const checkQuota = async () => {
      const prefs = loadStoragePreferences();
      const status = await storagePersistenceService.getStoragePersistenceStatus(
        prefs.quotaWarningThresholdPercent,
      );
      if (active) setQuotaStatus(status);
    };
    const handlePrefsUpdated = () => {
      setDismissedQuota(false);
      void checkQuota();
    };
    void checkQuota();
    window.addEventListener(STORAGE_PREFERENCES_UPDATED_EVENT, handlePrefsUpdated);
    const interval = window.setInterval(() => void checkQuota(), 5 * 60 * 1000);
    return () => {
      active = false;
      window.removeEventListener(STORAGE_PREFERENCES_UPDATED_EVENT, handlePrefsUpdated);
      window.clearInterval(interval);
    };
  }, []);

  const showUpdate = pwaState.needRefresh && !pwaState.postponed;
  const showQuotaWarning = Boolean(quotaStatus?.isNearQuota && !dismissedQuota);
  const showOffline = !isOnline;

  const hasBanner =
    showOffline ||
    showUpdate ||
    showQuotaWarning ||
    Boolean(storageWriteError) ||
    pwaState.offlineReady;

  if (!hasBanner && !topSlot && !explorerState.open) {
    return null;
  }

  return (
    <>
      {(hasBanner || topSlot) && (
        <div
          className="fixed bottom-4 right-4 z-40 flex max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] max-w-sm flex-col gap-2 overflow-y-auto"
          data-testid="workspace-status-stack"
        >
      {topSlot}
      {showOffline && (
        <div
          role="status"
          aria-live="polite"
          data-testid="offline-indicator"
          className="rounded-lg border border-amber-500/40 bg-surface-raised p-3 text-xs text-content-primary shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-amber-300">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
              <span>Offline mode</span>
            </div>
            <button
              type="button"
              onClick={() => setShowOfflineDetails((v) => !v)}
              className="text-[11px] text-accent hover:underline"
            >
              {showOfflineDetails ? 'Hide limits' : 'What works?'}
            </button>
          </div>
          <p className="mt-1 text-[11px] text-content-secondary">
            Editing, local IndexedDB saving, static preview, and backups remain available.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => openStorageOfflineModal('offline')}
              data-testid="btn-banner-open-offline-readiness"
              className="inline-flex items-center gap-1 rounded border border-stroke-subtle bg-surface-base px-2 py-1 text-[11px] font-medium hover:bg-surface-hover"
            >
              <ShieldCheck className="h-3 w-3" aria-hidden />
              Check readiness
            </button>
          </div>
          {showOfflineDetails && (
            <div className="mt-2 space-y-1 border-t border-stroke-subtle pt-2 text-[11px] text-content-secondary">
              <p>
                <span className="font-medium text-content-primary">Available offline:</span>{' '}
                open/edit saved projects, static HTML/CSS/JS preview, snapshots, ZIP/encrypted backup export, compressed share link generation.
              </p>
              <p>
                <span className="font-medium text-content-primary">Requires network or prior cache:</span>{' '}
                npm installs, remote templates, GitHub sync, BYOK AI APIs, and uncached WASM databases or compilers.
              </p>
            </div>
          )}
        </div>
      )}

      {storageWriteError && (
        <div
          role="alert"
          data-testid="storage-write-failure-banner"
          className="rounded-lg border border-red-500/40 bg-surface-raised p-3 text-xs text-content-primary shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-red-400">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <span>Save failed</span>
            </div>
            {onDismissStorageError && (
              <button
                type="button"
                onClick={onDismissStorageError}
                aria-label="Dismiss save failure notice"
                className="rounded p-0.5 text-content-muted hover:text-content-primary"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </div>
          <p className="mt-1 text-[11px] text-content-secondary">{storageWriteError}</p>
          <p className="mt-1 text-[11px] text-content-muted">
            Your unsaved edits remain open in memory. Export a backup before closing this tab.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {onRetrySave && (
              <button
                type="button"
                onClick={onRetrySave}
                className="inline-flex items-center gap-1 rounded border border-stroke-subtle bg-surface-base px-2.5 py-1 text-[11px] font-medium hover:bg-surface-hover"
              >
                <RefreshCw className="h-3 w-3" aria-hidden />
                Retry save
              </button>
            )}
            {onExportBackup && (
              <button
                type="button"
                onClick={onExportBackup}
                className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg hover:bg-accent-hover"
              >
                <Download className="h-3 w-3" aria-hidden />
                Export project
              </button>
            )}
          </div>
        </div>
      )}

      {showQuotaWarning && quotaStatus?.estimate && (
        <div
          role="status"
          aria-live="polite"
          data-testid="storage-quota-warning-banner"
          className="rounded-lg border border-amber-500/40 bg-surface-raised p-3 text-xs text-content-primary shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <span>Storage estimate at {quotaStatus.estimate.percentUsed.toFixed(0)}%</span>
            </div>
            <button
              type="button"
              onClick={() => setDismissedQuota(true)}
              aria-label="Dismiss storage warning"
              className="rounded p-0.5 text-content-muted hover:text-content-primary"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
          <p className="mt-1 text-[11px] text-content-secondary">{quotaStatus.warning}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => openStorageOfflineModal('storage')}
              data-testid="btn-banner-open-storage-explorer"
              className="inline-flex items-center gap-1 rounded border border-stroke-subtle bg-surface-base px-2.5 py-1 text-[11px] font-medium hover:bg-surface-hover"
            >
              <HardDrive className="h-3 w-3" aria-hidden />
              Storage Explorer
            </button>
            {onExportBackup && (
              <button
                type="button"
                onClick={onExportBackup}
                className="inline-flex items-center gap-1 rounded border border-stroke-subtle bg-surface-base px-2.5 py-1 text-[11px] font-medium hover:bg-surface-hover"
              >
                <Download className="h-3 w-3" aria-hidden />
                Export backup
              </button>
            )}
          </div>
        </div>
      )}

      {showUpdate && (
        <div
          role="status"
          aria-live="polite"
          data-testid="pwa-update-banner"
          className="rounded-lg border border-accent/40 bg-surface-raised p-3 text-xs text-content-primary shadow-lg"
        >
          <p className="font-medium text-content-primary">Update available</p>
          <p className="mt-1 text-[11px] text-content-secondary">
            A newer version of GB Coder is ready. Pending edits are saved before reloading.
          </p>
          {pwaState.error && (
            <p className="mt-1 text-[11px] text-red-400">{pwaState.error}</p>
          )}
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void applyPwaUpdate(onFlushBeforeReload)}
              disabled={pwaState.isUpdating}
              data-testid="btn-pwa-apply-update"
              className="rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
            >
              {pwaState.isUpdating ? 'Saving...' : 'Save & Reload'}
            </button>
            <button
              type="button"
              onClick={postponePwaUpdate}
              disabled={pwaState.isUpdating}
              data-testid="btn-pwa-postpone-update"
              className="rounded border border-stroke-subtle bg-surface-base px-2.5 py-1 text-[11px] font-medium text-content-secondary hover:bg-surface-hover"
            >
              Later
            </button>
          </div>
        </div>
      )}

      {pwaState.offlineReady && !showUpdate && (
        <div
          role="status"
          aria-live="polite"
          data-testid="pwa-offline-ready"
          className="flex items-center justify-between gap-2 rounded-lg border border-stroke-subtle bg-surface-raised px-3 py-2 text-[11px] text-content-secondary shadow-lg"
        >
          <span>App shell cached for offline use.</span>
          <button
            type="button"
            onClick={dismissOfflineReady}
            aria-label="Dismiss offline ready notice"
            className="rounded p-0.5 text-content-muted hover:text-content-primary"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      )}
        </div>
      )}
      {explorerState.open && (
        <Suspense fallback={null}>
          <LazyStorageAndOfflineModal
            isOpen={explorerState.open}
            initialTab={explorerState.tab}
            onClose={() => setExplorerState((prev) => ({ ...prev, open: false }))}
            onExportBackup={onExportBackup}
            activeProjectName={activeProjectName}
            activeProjectFiles={activeProjectFiles}
          />
        </Suspense>
      )}
    </>
  );
};

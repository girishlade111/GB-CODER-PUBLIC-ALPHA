/**
 * Lightweight event bus for opening the lazy-loaded Storage Footprint Explorer
 * and Offline Readiness modal from Settings, Banners, or Command Palette without
 * pulling storage/offline scanning modules into the initial JS bundle.
 */

export const OPEN_STORAGE_OFFLINE_EVENT = 'gb-coder:open-storage-offline';

export type StorageOfflineTab = 'storage' | 'offline';

export interface OpenStorageOfflineDetail {
  tab: StorageOfflineTab;
}

export function openStorageOfflineModal(tab: StorageOfflineTab): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent<OpenStorageOfflineDetail>(OPEN_STORAGE_OFFLINE_EVENT, {
        detail: { tab },
      }),
    );
  } catch {
    // Non-window environments
  }
}

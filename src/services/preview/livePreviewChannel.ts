/**
 * Live Preview Channel Service.
 *
 * Bridges the GB Coder IDE editor window and detached / popout preview windows
 * via the browser-native `BroadcastChannel` API and storage fallbacks.
 *
 * Enables real-time, zero-cloud-cost live synchronization:
 * - WebContainer in-browser dev servers (Vite HMR over WebSocket + port updates)
 * - Standard multi-file HTML/CSS/JS compilations
 */

import {
  isKnownWebContainerHost,
  isLoopbackUrl,
  isSafePreviewUrl,
} from '../webcontainer/previewProvenance';

export interface DevServerPreviewState {
  type: 'dev_server';
  url: string;
  port: number;
  label?: string;
  projectId?: string | null;
  sessionEpoch?: number;
  /** True only when the owning IDE tab verified this origin via webcontainerService.getVerifiedPreviewOrigins(). */
  originVerified?: boolean;
  timestamp: number;
}

export interface StandaloneCodePreviewState {
  type: 'standalone_code';
  html: string;
  css: string;
  javascript: string;
  projectId?: string | null;
  sessionEpoch?: number;
  timestamp: number;
}

export type LivePreviewPayload =
  | DevServerPreviewState
  | StandaloneCodePreviewState
  | { type: 'dev_server_offline'; projectId?: string | null; sessionEpoch?: number; timestamp: number }
  | { type: 'reload'; projectId?: string | null; sessionEpoch?: number; timestamp: number }
  | { type: 'preview_sync_request'; projectId?: string | null; timestamp: number };

/**
 * Checks whether a preview broadcast payload belongs to `activeProjectId`.
 * Payloads stamped with a different projectId are rejected to prevent stale
 * cross-project preview/reload leakage.
 */
export function isPreviewPayloadForProject(
  payload: LivePreviewPayload | null | undefined,
  activeProjectId: string | null | undefined,
): boolean {
  if (!payload || !activeProjectId) return false;
  if (!('projectId' in payload) || !payload.projectId) return false;
  return payload.projectId === activeProjectId;
}

const CHANNEL_NAME = 'gbcoder_live_preview_channel';
const STORAGE_KEY = 'gbcoder_live_preview_last_state';

function isAllowedDevServerPayload(payload: LivePreviewPayload | null | undefined): boolean {
  if (!payload || payload.type !== 'dev_server') return true;
  try {
    const parsed = new URL(String(payload.url || '').trim());
    const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
    return (
      isSafePreviewUrl(payload.url, hostOrigin) &&
      (isKnownWebContainerHost(parsed.hostname) || isLoopbackUrl(parsed))
    );
  } catch {
    return false;
  }
}

function sanitizeStoredState(raw: unknown): LivePreviewPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as LivePreviewPayload;
  if (candidate.type === 'dev_server') {
    if (!isAllowedDevServerPayload(candidate)) return null;
    // Storage hydration never grants privileged originVerified status; live BroadcastChannel sync must confirm provenance.
    return { ...candidate, originVerified: false };
  }
  if (
    candidate.type === 'standalone_code' ||
    candidate.type === 'dev_server_offline' ||
    candidate.type === 'reload' ||
    candidate.type === 'preview_sync_request'
  ) {
    return candidate;
  }
  return null;
}

class LivePreviewChannel {
  private channel: BroadcastChannel | null = null;
  private storageListener: ((event: StorageEvent) => void) | null = null;
  private listeners = new Set<(payload: LivePreviewPayload) => void>();
  private currentState: LivePreviewPayload | null = null;
  private latestEpochByProject = new Map<string, { epoch: number; timestamp: number }>();

  constructor() {
    if (typeof window !== 'undefined') {
      // Restore last known state from storage so new tabs hydrate instantly
      try {
        const stored = sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY);
        if (stored) {
          this.currentState = sanitizeStoredState(JSON.parse(stored));
        }
      } catch {
        // Ignored
      }

      if ('BroadcastChannel' in window) {
        try {
          this.channel = new BroadcastChannel(CHANNEL_NAME);
          this.channel.onmessage = (event: MessageEvent<LivePreviewPayload>) => {
            if (event.data) {
              this.handleIncoming(event.data);
            }
          };
        } catch (err) {
          console.warn('[LivePreviewChannel] BroadcastChannel init error:', err);
        }
      }

      // Fallback cross-tab listener using storage event
      this.storageListener = (event: StorageEvent) => {
        if (event.key === STORAGE_KEY && event.newValue) {
          try {
            const parsed = sanitizeStoredState(JSON.parse(event.newValue));
            if (parsed) this.handleIncoming(parsed);
          } catch {
            // Ignored
          }
        }
      };
      window.addEventListener('storage', this.storageListener);
    }
  }

  /**
   * Releases the underlying BroadcastChannel handle and storage listener.
   * Does not close while active subscribers remain unless `force` is true.
   */
  public dispose(force = false): void {
    if (!force && this.listeners.size > 0) return;
    if (this.channel) {
      try {
        this.channel.onmessage = null;
        this.channel.close();
      } catch {
        // Already closed
      }
      this.channel = null;
    }
    if (this.storageListener && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      try {
        window.removeEventListener('storage', this.storageListener);
      } catch {
        // Ignore non-browser test mock
      }
      this.storageListener = null;
    }
    if (force) {
      this.listeners.clear();
    }
  }

  private handleIncoming(payload: LivePreviewPayload) {
    // Validate dev_server URL BEFORE recording epoch watermark so an untrusted
    // URL with a spoofed high sessionEpoch can never poison legitimate updates.
    if (payload.type === 'dev_server' && !isAllowedDevServerPayload(payload)) {
      return;
    }
    // Reject stale dev_server / offline broadcasts from older session epochs for the same project.
    if (
      (payload.type === 'dev_server' || payload.type === 'dev_server_offline') &&
      payload.projectId &&
      typeof payload.sessionEpoch === 'number'
    ) {
      const seen = this.latestEpochByProject.get(payload.projectId);
      if (
        seen &&
        (payload.sessionEpoch < seen.epoch ||
          (payload.sessionEpoch === seen.epoch && payload.timestamp < seen.timestamp))
      ) {
        return;
      }
      this.latestEpochByProject.set(payload.projectId, {
        epoch: payload.sessionEpoch,
        timestamp: payload.timestamp,
      });
    }
    if (payload.type !== 'reload' && payload.type !== 'preview_sync_request') {
      this.currentState = payload;
    }
    this.listeners.forEach((listener) => {
      try {
        listener(payload);
      } catch (err) {
        console.error('[LivePreviewChannel] Listener error:', err);
      }
    });
  }

  private persistAndNotify(payload: LivePreviewPayload) {
    if ('projectId' in payload && typeof payload.projectId === 'string' && payload.projectId.startsWith('guest-')) {
      if (payload.type !== 'reload') {
        this.currentState = payload;
      }
      this.handleIncoming(payload);
      return;
    }
    if (payload.type !== 'reload' && payload.type !== 'preview_sync_request') {
      this.currentState = payload;
      try {
        // Never persist privileged originVerified flags to browser storage.
        const storable =
          payload.type === 'dev_server' ? { ...payload, originVerified: false } : payload;
        const json = JSON.stringify(storable);
        sessionStorage.setItem(STORAGE_KEY, json);
        localStorage.setItem(STORAGE_KEY, json);
      } catch {
        // Ignored
      }
    }

    try {
      this.channel?.postMessage(payload);
    } catch (err) {
      console.warn('[LivePreviewChannel] PostMessage error:', err);
    }

    // Also notify local listeners in the current tab
    this.handleIncoming(payload);
  }

  /**
   * Broadcasts an active dev server URL (e.g. WebContainer Vite server).
   */
  public broadcastDevServer(
    url: string,
    port: number,
    label?: string,
    meta?: { projectId?: string | null; sessionEpoch?: number; originVerified?: boolean },
  ): void {
    this.persistAndNotify({
      type: 'dev_server',
      url,
      port,
      label: label || `Port ${port}`,
      projectId: meta?.projectId ?? undefined,
      sessionEpoch: meta?.sessionEpoch,
      originVerified: meta?.originVerified === true,
      timestamp: Date.now(),
    });
  }

  /**
   * Asks the owning IDE tab to re-broadcast its current verified dev-server
   * provenance so a freshly opened/reloaded popout never grants privileged
   * iframe capabilities from a raw query-string URL alone.
   */
  public requestPreviewSync(projectId?: string | null): void {
    const payload: LivePreviewPayload = {
      type: 'preview_sync_request',
      projectId: projectId ?? undefined,
      timestamp: Date.now(),
    };
    try {
      this.channel?.postMessage(payload);
    } catch {
      // BroadcastChannel unavailable
    }
  }

  /**
   * Broadcasts compiled standalone code (for standard HTML/CSS/JS preview).
   */
  public broadcastCode(
    html: string,
    css: string,
    javascript: string,
    meta?: { projectId?: string | null; sessionEpoch?: number },
  ): void {
    this.persistAndNotify({
      type: 'standalone_code',
      html,
      css,
      javascript,
      projectId: meta?.projectId ?? undefined,
      sessionEpoch: meta?.sessionEpoch,
      timestamp: Date.now(),
    });
  }

  /**
   * Triggers a hard reload across all preview windows.
   */
  public broadcastReload(meta?: { projectId?: string | null; sessionEpoch?: number }): void {
    this.persistAndNotify({
      type: 'reload',
      projectId: meta?.projectId ?? undefined,
      sessionEpoch: meta?.sessionEpoch,
      timestamp: Date.now(),
    });
  }

  /**
   * Broadcasts that the active development server has stopped or exited.
   */
  public broadcastServerOffline(meta?: { projectId?: string | null; sessionEpoch?: number }): void {
    this.persistAndNotify({
      type: 'dev_server_offline',
      projectId: meta?.projectId ?? undefined,
      sessionEpoch: meta?.sessionEpoch,
      timestamp: Date.now(),
    });
  }

  /**
   * Returns the current cached preview state for immediate hydration.
   */
  public getCurrentState(): LivePreviewPayload | null {
    if (this.currentState) return this.currentState;
    try {
      const stored = sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY);
      if (stored) {
        this.currentState = sanitizeStoredState(JSON.parse(stored));
      }
    } catch {
      // Ignored
    }
    return this.currentState;
  }

  /**
   * Subscribes to live preview payload events.
   */
  public subscribe(listener: (payload: LivePreviewPayload) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export const livePreviewChannel = new LivePreviewChannel();

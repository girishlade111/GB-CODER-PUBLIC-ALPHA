import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw, X } from 'lucide-react';
import { isChunkLoadError } from '../../utils/loadChunk';

interface LazyChunkBoundaryProps {
  /** Human-readable component name shown in localized failure feedback. */
  label: string;
  /** Visual container mode: compact inline sidebar panel or modal overlay. */
  variant: 'panel' | 'modal';
  /** Called when the user clicks Retry to re-attempt loading the lazy chunk. */
  onRetry: () => void;
  /** Called when the user dismisses the failure UI (required for modal overlays). */
  onClose?: () => void;
  /** Optional test ID prefix for deterministic QA automation. */
  testId?: string;
  children: ReactNode;
}

interface LazyChunkBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * Localized ErrorBoundary for on-demand IDE tools (SnapshotManagerModal, FileTimelinePanel).
 *
 * Isolates dynamic-import failures inside the affected modal or panel so active
 * Monaco editor models, unsaved buffers, terminals, and the surrounding IDE remain
 * fully usable with an explicit retry action.
 */
export class LazyChunkBoundary extends Component<LazyChunkBoundaryProps, LazyChunkBoundaryState> {
  public state: LazyChunkBoundaryState = { hasError: false, error: null };

  public static getDerivedStateFromError(error: Error): LazyChunkBoundaryState {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[LazyChunkBoundary:${this.props.label}]`, error, info);
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onRetry();
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { label, variant, onClose, testId } = this.props;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const isChunkErr = isChunkLoadError(this.state.error);
    const message = isOffline
      ? `${label} is unavailable offline. Reconnect or prepare offline assets before retrying.`
      : isChunkErr
        ? `Failed to load ${label}. Check your connection or retry. Your open editor tabs and unsaved changes are safe.`
        : `Could not open ${label}. ${this.state.error?.message || 'An unexpected error occurred.'}`;

    if (variant === 'modal') {
      return (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label={`Failed to load ${label}`}
          data-testid={testId || 'lazy-chunk-error-modal'}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-[1px] p-4"
        >
          <div className="w-full max-w-md rounded-md border border-[#3c3c3c] bg-[#252526] text-[#cccccc] shadow-2xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 text-[#f48771]">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold text-[#e0e0e0]">
                    Unable to load {label}
                  </h2>
                  <p className="mt-1 text-xs text-[#cccccc] leading-relaxed">{message}</p>
                </div>
              </div>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={`Close ${label} error`}
                  data-testid="lazy-chunk-close"
                  className="p-1 rounded hover:bg-[#37373d] text-[#9d9d9d] hover:text-[#e0e0e0]"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 text-xs rounded border border-[#3c3c3c] bg-[#2d2d30] text-[#cccccc] hover:bg-[#37373d]"
                >
                  Close
                </button>
              )}
              <button
                type="button"
                onClick={this.handleRetry}
                data-testid="lazy-chunk-retry"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-[#0078d4] text-white hover:bg-[#026ec1]"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        role="alert"
        data-testid={testId || 'lazy-chunk-error-panel'}
        className="px-3 py-3 text-[11px] bg-[#1f1f1f] text-[#f48771] space-y-2 border border-[#3c3c3c]/60 m-1 rounded"
      >
        <div className="flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span className="leading-relaxed">{message}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            data-testid="lazy-chunk-retry"
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-[#3c3c3c] bg-[#252526] text-[#cccccc] hover:bg-[#2a2d2e]"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>Retry</span>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              data-testid="lazy-chunk-close"
              className="px-2 py-1 text-[11px] text-[#9d9d9d] hover:text-[#cccccc]"
            >
              Close
            </button>
          )}
        </div>
      </div>
    );
  }
}

function extractSafeSameOriginChunkUrl(error: unknown): string | null {
  if (typeof window === 'undefined') return null;
  const message = error instanceof Error ? error.message : String(error ?? '');
  const match = message.match(/https?:\/\/[^\s'"]+?\/app\/assets\/[A-Za-z0-9._-]+\.js/i);
  if (!match) return null;
  try {
    const parsed = new URL(match[0]);
    if (parsed.origin !== window.location.origin) return null;
    if (!parsed.pathname.startsWith('/app/assets/') || !parsed.pathname.endsWith('.js')) return null;
    if (parsed.pathname.includes('..')) return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Loads an on-demand IDE feature module without triggering a full-page reload
 * (preserving active Monaco editor models and unsaved buffers).
 *
 * When a user explicitly retries after a network failure (`attempt > 0`),
 * Chromium keeps rejected ES module map entries cached per exact URL specifier.
 * For verified same-origin `/app/assets/*.js` URLs only, appending a retry query
 * parameter allows a genuine network retry without reloading the IDE.
 */
export async function loadIdeFeatureChunk<T>(
  factory: () => Promise<T>,
  attempt = 0,
  lastFailedUrl?: string | null,
  onChunkErrorUrl?: (url: string | null) => void,
): Promise<T> {
  if (attempt > 0 && lastFailedUrl) {
    const safeUrl = extractSafeSameOriginChunkUrl(lastFailedUrl);
    if (safeUrl) {
      try {
        const retryUrl = `${safeUrl}?__retry=${attempt}`;
        const mod = (await import(/* @vite-ignore */ retryUrl)) as T;
        onChunkErrorUrl?.(null);
        return mod;
      } catch (retryErr) {
        onChunkErrorUrl?.(extractSafeSameOriginChunkUrl(retryErr) ?? safeUrl);
        throw retryErr;
      }
    }
  }

  try {
    const mod = await factory();
    onChunkErrorUrl?.(null);
    return mod;
  } catch (err) {
    const failedUrl = extractSafeSameOriginChunkUrl(err);
    onChunkErrorUrl?.(failedUrl);
    throw err;
  }
}

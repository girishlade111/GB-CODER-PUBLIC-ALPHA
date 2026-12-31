import React, { Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import Tooltip from '../ui/Tooltip';
import Codicon from '../ui/Codicon';
import StackBlitzStartupLoader from '../vscode/StackBlitzStartupLoader';
import { devServerManager } from '../../services/webcontainer/devServerManager';
import {
  webcontainerService,
  ProjectStartupStage,
  WebContainerRuntimeError,
} from '../../services/webcontainer/webcontainerService';
import { evaluatePreviewProvenance, getPreviewIframeAttributes } from '../../services/webcontainer/previewProvenance';
import { defaultPreviewRouter } from '../../services/orchestration/previewRouter';
import type { ProjectFile } from '../../types/files';
import type {
  NativeExecutionRequest,
  NativeRuntimeSnapshot,
} from '../../services/nativeRuntime/types';
import type { ProjectStartupSnapshot } from '../../services/runtime/projectStartupCoordinator';

const NativeRuntimePreview = lazy(() => import('../vscode/NativeRuntimePreview'));
const MultiDevicePreview = lazy(() => import('./MultiDevicePreview'));
import { loadResponsiveSettings } from '../../services/preview/responsivePreviewStore';

interface WorkbenchLivePreviewProps {
  activePreview: { url: string; port: number; label: string } | null;
  staticFallbackDoc?: string | null;
  activeProjectId?: string | null;
  sessionEpoch?: number;
  webcontainerState: {
    startupStage: ProjectStartupStage;
    serverPort: number | null;
    serverUrl?: string | null;
    runtimeError?: WebContainerRuntimeError | null;
  };
  deviceViewport: 'desktop' | 'tablet' | 'mobile';
  setDeviceViewport: (v: 'desktop' | 'tablet' | 'mobile') => void;
  isReloadingPreview: boolean;
  onReloadPreview: () => Promise<void>;
  onOpenInNewTab: () => void;
  previewLoadError: string | null;
  copiedUrl: boolean;
  setCopiedUrl: (v: boolean) => void;
  previewIframeRef: React.RefObject<HTMLIFrameElement>;
  onIframeLoad: () => void;
  onIframeError: () => void;
  onOpenTerminal: () => void;
  onStartDevServer: () => void;
  onInstallDependencies: () => void;
  onRestartDevServer: () => void;
  onRetryBoot?: () => void;
  onReloadPage?: () => void;
  onMaximizeWidth?: () => void;
  onFullscreen?: () => void;
  coordinatorSnapshot?: ProjectStartupSnapshot | null;
  onCancelStartup?: () => void;
  onRetryFailedStage?: () => void;
  onStartManually?: () => void;
  onSelectTarget?: (targetId: string) => void;
  onOpenRuntimeSettings?: () => void;
  onOpenRestrictedMode?: () => void;
  trustRequired?: boolean;
  trustReason?: string;
  onReviewTrust?: () => void;
  nativeRuntimeActive?: boolean;
  nativeRuntimeState?: NativeRuntimeSnapshot;
  projectFiles?: ProjectFile[];
  activeFilePath?: string | null;
  onRunNative?: (req?: NativeExecutionRequest) => void;
  onCancelNative?: () => void;
  onResetNative?: () => void;
  onOpenWebsiteAudit?: () => void;
  onOpenVisualRegression?: () => void;
  isVisualEditActive?: boolean;
  onToggleVisualEdit?: () => void;
  visualEditPanel?: React.ReactNode;
}

export const WorkbenchLivePreview: React.FC<WorkbenchLivePreviewProps> = ({
  activePreview,
  staticFallbackDoc = null,
  activeProjectId,
  sessionEpoch,
  webcontainerState,
  deviceViewport,
  setDeviceViewport,
  isReloadingPreview,
  onReloadPreview,
  onOpenInNewTab,
  previewLoadError,
  copiedUrl,
  setCopiedUrl,
  previewIframeRef,
  onIframeLoad,
  onIframeError,
  onOpenTerminal,
  onStartDevServer,
  onInstallDependencies,
  onRestartDevServer,
  onRetryBoot,
  onReloadPage,
  onMaximizeWidth,
  onFullscreen,
  coordinatorSnapshot,
  onCancelStartup,
  onRetryFailedStage,
  onStartManually,
  onSelectTarget,
  onOpenRuntimeSettings,
  onOpenRestrictedMode,
  trustRequired = false,
  trustReason,
  onReviewTrust,
  nativeRuntimeActive = false,
  nativeRuntimeState,
  projectFiles = [],
  activeFilePath = null,
  onRunNative,
  onCancelNative,
  onResetNative,
  onOpenWebsiteAudit,
  onOpenVisualRegression,
  isVisualEditActive = false,
  onToggleVisualEdit,
  visualEditPanel,
}) => {
  const devServerState = React.useSyncExternalStore(
    (cb) => devServerManager.subscribe(cb),
    () => devServerManager.getState(),
    () => devServerManager.getState(),
  );
  const activePorts = devServerState.ports.filter((p) => p.active);
  const activePortsKey = activePorts.map((p) => `${p.port}:${p.url || ''}`).join('|');
  const [previewRouterTick, setPreviewRouterTick] = React.useState(0);
  React.useEffect(
    () => defaultPreviewRouter.subscribe(() => setPreviewRouterTick((t) => t + 1)),
    [],
  );
  const previewRouterRoutes = React.useMemo(() => {
    void previewRouterTick;
    return activeProjectId ? defaultPreviewRouter.listByProject(activeProjectId) : [];
  }, [activeProjectId, previewRouterTick]);
  const activeRoutedPreview = React.useMemo(() => {
    void previewRouterTick;
    return activeProjectId ? defaultPreviewRouter.getActive(activeProjectId) : null;
  }, [activeProjectId, previewRouterTick]);
  const hasMultiRuntimeRoutes = new Set(previewRouterRoutes.map((r) => r.runtimeId)).size > 1;
  React.useEffect(() => {
    if (!activeProjectId) return;
    for (const p of activePorts) {
      if (p.url) {
        try {
          defaultPreviewRouter.register({
            id: `${activeProjectId}:wc:${p.port}`,
            projectId: activeProjectId,
            label: `:${p.port}`,
            runtimeId: 'webcontainer',
            kind: 'dev-server',
            url: p.url,
            activePath: '/',
            status: 'ready',
            lastUpdatedAt: Date.now(),
          });
        } catch {
          // Reject non-local preview URLs per PreviewRouter policy
        }
      }
    }
    if (nativeRuntimeActive && nativeRuntimeState?.runtimeId) {
      defaultPreviewRouter.register({
        id: `${activeProjectId}:native:${nativeRuntimeState.runtimeId}`,
        projectId: activeProjectId,
        label: nativeRuntimeState.capabilities?.label || nativeRuntimeState.runtimeId,
        runtimeId: nativeRuntimeState.runtimeId,
        kind: nativeRuntimeState.lastResult?.html ? 'virtual-http' : 'static-bundle',
        activePath: nativeRuntimeState.currentPath || '/',
        status: nativeRuntimeState.status === 'error' ? 'error' : 'ready',
        lastUpdatedAt: Date.now(),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId, activePortsKey, nativeRuntimeActive, nativeRuntimeState?.runtimeId, nativeRuntimeState?.currentPath, nativeRuntimeState?.status, nativeRuntimeState?.capabilities?.label, Boolean(nativeRuntimeState?.lastResult?.html)]);
  const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
  const previewProvenance = activePreview?.url
    ? evaluatePreviewProvenance(
        activePreview.url,
        webcontainerService.getVerifiedPreviewOrigins(),
        hostOrigin,
      )
    : null;
  const safePreviewUrl =
    previewProvenance?.allowed && activePreview?.url ? activePreview.url : null;
  const effectivePreviewError =
    previewLoadError ||
    (activePreview?.url && previewProvenance && !previewProvenance.allowed
      ? previewProvenance.reason || 'Preview URL rejected by provenance check.'
      : null);

  const [isMultiDeviceMode, setIsMultiDeviceMode] = React.useState<boolean>(
    () => loadResponsiveSettings().defaultMode === 'multi',
  );

  // Measure actual preview container width via ResizeObserver (independent of viewport width).
  const rootContainerRef = React.useRef<HTMLDivElement>(null);
  const [panelWidth, setPanelWidth] = React.useState<number>(420);
  React.useEffect(() => {
    const el = rootContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const w = el.getBoundingClientRect().width;
      if (w > 0) setPanelWidth(Math.round(w));
    };
    measure();
    const ro = new ResizeObserver(() => {
      if (!rafId) rafId = window.requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  // Accessible portal dropdown menus (never clipped by overflow-hidden ancestors).
  type ToolbarMenuId = 'devices' | 'tools' | 'more';
  const [openMenu, setOpenMenu] = React.useState<ToolbarMenuId | null>(null);
  const [menuPos, setMenuPos] = React.useState<{ top: number; left: number; width: number }>({
    top: 40,
    left: 8,
    width: 220,
  });
  const devicesBtnRef = React.useRef<HTMLButtonElement>(null);
  const toolsBtnRef = React.useRef<HTMLButtonElement>(null);
  const moreBtnRef = React.useRef<HTMLButtonElement>(null);
  const menuPortalRef = React.useRef<HTMLDivElement>(null);

  const closeMenu = React.useCallback((restoreFocus = false) => {
    setOpenMenu((prev) => {
      if (restoreFocus && prev) {
        const refMap = { devices: devicesBtnRef, tools: toolsBtnRef, more: moreBtnRef };
        window.requestAnimationFrame(() => refMap[prev].current?.focus());
      }
      return null;
    });
  }, []);

  const toggleMenu = React.useCallback(
    (id: ToolbarMenuId, triggerEl: HTMLButtonElement | null, preferredWidth = 220) => {
      setOpenMenu((prev) => {
        if (prev === id) return null;
        if (triggerEl && typeof window !== 'undefined') {
          const rect = triggerEl.getBoundingClientRect();
          const maxLeft = Math.max(8, window.innerWidth - preferredWidth - 8);
          const left = Math.min(maxLeft, Math.max(8, rect.right - preferredWidth));
          const top = Math.min(Math.max(8, window.innerHeight - 280), rect.bottom + 4);
          setMenuPos({ top, left, width: Math.min(preferredWidth, window.innerWidth - 16) });
        }
        return id;
      });
    },
    [],
  );

  React.useEffect(() => {
    if (!openMenu) return;
    const focusFirstItem = () => {
      const container = menuPortalRef.current;
      if (!container) return;
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'),
      );
      if (items.length > 0) items[0].focus();
    };
    const raf = window.requestAnimationFrame(focusFirstItem);
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuPortalRef.current?.contains(target) ||
        devicesBtnRef.current?.contains(target) ||
        toolsBtnRef.current?.contains(target) ||
        moreBtnRef.current?.contains(target)
      ) {
        return;
      }
      closeMenu(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
        return;
      }
      const container = menuPortalRef.current;
      if (!container) return;
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'),
      );
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(currentIdx + 1 + items.length) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(currentIdx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      }
    };
    const onWindowResize = () => closeMenu(false);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onWindowResize);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onWindowResize);
    };
  }, [openMenu, closeMenu]);

  React.useEffect(() => {
    const onToggle = () => setIsMultiDeviceMode((v) => !v);
    window.addEventListener('gb-coder:toggle-multi-preview', onToggle);
    return () => window.removeEventListener('gb-coder:toggle-multi-preview', onToggle);
  }, []);

  const canUseMultiDevice = !nativeRuntimeActive && Boolean(safePreviewUrl || staticFallbackDoc);
  const toolbarTier: 'wide' | 'medium' | 'narrow' | 'ultra' =
    panelWidth >= 760 ? 'wide' : panelWidth >= 480 ? 'medium' : panelWidth >= 310 ? 'narrow' : 'ultra';
  const showBackForward = toolbarTier === 'wide';
  const showAddressBar = toolbarTier === 'wide' || toolbarTier === 'medium';
  const showDropdownLabels = toolbarTier === 'wide';
  const showExpandInline = toolbarTier !== 'ultra';
  const showFullscreenInline = toolbarTier !== 'ultra';
  const activeToolCount = Number(Boolean(isVisualEditActive));
  const currentDeviceLabel =
    isMultiDeviceMode && canUseMultiDevice
      ? 'Multi'
      : deviceViewport === 'mobile'
      ? 'Mobile'
      : deviceViewport === 'tablet'
      ? 'Tablet'
      : 'Fit';
  const currentDeviceIcon =
    isMultiDeviceMode && canUseMultiDevice
      ? 'layout'
      : deviceViewport === 'mobile'
      ? 'device-mobile'
      : deviceViewport === 'tablet'
      ? 'tablet'
      : 'device-desktop';

  const copiedResetTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    return () => {
      if (copiedResetTimerRef.current !== null) {
        window.clearTimeout(copiedResetTimerRef.current);
      }
    };
  }, []);

  const copyPreviewUrl = async () => {
    if (activePreview?.url && !safePreviewUrl) {
      toast.error(
        previewProvenance?.reason || 'Preview URL rejected by provenance check. Copy blocked.',
      );
      return;
    }
    if (!safePreviewUrl) {
      toast('Development server is offline or preview URL is unavailable.');
      return;
    }
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
      setCopiedUrl(false);
      toast.error('Clipboard is unavailable in this browser context. Copy the URL manually.');
      return;
    }
    try {
      await navigator.clipboard.writeText(safePreviewUrl);
      setCopiedUrl(true);
      toast.success('URL copied to clipboard!');
      if (copiedResetTimerRef.current !== null) {
        window.clearTimeout(copiedResetTimerRef.current);
      }
      copiedResetTimerRef.current = window.setTimeout(() => {
        copiedResetTimerRef.current = null;
        setCopiedUrl(false);
      }, 2000);
    } catch {
      setCopiedUrl(false);
      toast.error('Clipboard permission denied. Copy the preview URL manually.');
    }
  };

  return (
    <div
      ref={rootContainerRef}
      data-testid="preview-panel-root"
      data-toolbar-tier={toolbarTier}
      data-panel-width={panelWidth}
      className="flex h-full w-full min-h-0 flex-col overflow-hidden bg-[#1f1f1f] select-none"
    >
      {/* Container-Width Responsive Preview Toolbar */}
      <div
        data-testid="preview-toolbar"
        className="flex h-[35px] shrink-0 items-center justify-between gap-1 border-b border-[#2b2b2b] bg-[#181818] px-1.5 text-xs overflow-hidden"
      >
        {/* Left group: optional Back/Forward + Refresh + flexible Address Bar */}
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          {showBackForward && (
            <>
              <Tooltip label="Browser history navigation is disabled across container sandbox origin" side="bottom">
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  aria-label="Back"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#6e7681] cursor-not-allowed"
                >
                  <Codicon name="arrow-left" className="text-[14px]" />
                </button>
              </Tooltip>
              <Tooltip label="Browser history navigation is disabled across container sandbox origin" side="bottom">
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  aria-label="Forward"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#6e7681] cursor-not-allowed"
                >
                  <Codicon name="arrow-right" className="text-[14px]" />
                </button>
              </Tooltip>
            </>
          )}
          <Tooltip label={!activePreview?.url ? 'Dev server offline' : 'Reload Preview'} side="bottom">
            <button
              type="button"
              onClick={() => void onReloadPreview()}
              disabled={isReloadingPreview || !activePreview?.url}
              aria-label="Reload Preview"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4] ${
                !activePreview?.url
                  ? 'text-[#6e7681] cursor-not-allowed'
                  : isReloadingPreview
                  ? 'text-[#0078d4] cursor-wait'
                  : 'text-[#cccccc] hover:bg-white/10'
              }`}
              data-testid="preview-reload-btn"
            >
              <Codicon
                name="refresh"
                className={`text-[14px] ${isReloadingPreview ? 'animate-spin' : ''}`}
              />
            </button>
          </Tooltip>

          {showAddressBar && (
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[2px] border border-[#2b2b2b] bg-[#1f1f1f] px-2 h-[22px] text-[11px] text-[#cccccc] font-mono mx-1 group cursor-pointer hover:border-[#0078d4] transition-colors overflow-hidden"
              onClick={() => void copyPreviewUrl()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void copyPreviewUrl();
                }
              }}
              title={
                activePreview?.url || webcontainerState.serverPort
                  ? 'Click to copy URL'
                  : 'Development server offline'
              }
              role="button"
              tabIndex={0}
              data-testid="preview-address-bar"
              aria-label={
                activePreview?.url || webcontainerState.serverPort
                  ? `Live preview URL: ${activePreview?.url || `localhost:${webcontainerState.serverPort}/`}`
                  : 'Development server offline'
              }
            >
              <Codicon
                name={activePreview?.url || webcontainerState.serverPort ? 'lock' : 'circle-slash'}
                className={`text-[11px] shrink-0 ${
                  activePreview?.url || webcontainerState.serverPort ? 'text-[#4ec9b0]' : 'text-[#6e7681]'
                }`}
              />
              <span className="truncate text-[#cccccc] text-[11px]">
                {activePreview?.url
                  ? activePreview.url.replace(/^https?:\/\//, '')
                  : webcontainerState.serverPort
                  ? `localhost:${webcontainerState.serverPort}/`
                  : 'localhost (Offline)'}
              </span>
              {(activePreview?.url || webcontainerState.serverPort) && (
                <span className="ml-auto opacity-0 group-hover:opacity-100 text-[#999999] hover:text-white shrink-0">
                  <Codicon name={copiedUrl ? 'check' : 'copy'} className={`text-[11px] ${copiedUrl ? 'text-[#4ec9b0]' : ''}`} />
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right group: Devices dropdown, Tools dropdown, Open External, Expand, Fullscreen, More */}
        <div className="flex shrink-0 items-center gap-0.5">
          {/* Devices Dropdown */}
          <Tooltip label={`Viewport: ${currentDeviceLabel}`} side="bottom">
            <button
              ref={devicesBtnRef}
              type="button"
              onClick={() => toggleMenu('devices', devicesBtnRef.current, 230)}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'devices'}
              aria-label="Devices"
              data-testid="preview-devices-btn"
              className={`flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4] ${
                openMenu === 'devices' || isMultiDeviceMode || deviceViewport !== 'desktop'
                  ? 'bg-[#0078d4]/20 text-white border border-[#0078d4]/50'
                  : 'text-[#cccccc] hover:bg-white/10 hover:text-white border border-transparent'
              }`}
            >
              <Codicon name={currentDeviceIcon} className="text-[13px]" />
              {showDropdownLabels && <span>{currentDeviceLabel}</span>}
              <Codicon name="chevron-down" className="text-[10px] opacity-80" />
            </button>
          </Tooltip>

          {/* Tools Dropdown */}
          <Tooltip label="Preview Tools" side="bottom">
            <button
              ref={toolsBtnRef}
              type="button"
              onClick={() => toggleMenu('tools', toolsBtnRef.current, 230)}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'tools'}
              aria-label="Preview Tools"
              data-testid="preview-tools-btn"
              className={`flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4] ${
                openMenu === 'tools' || activeToolCount > 0
                  ? 'bg-[#0078d4]/20 text-white border border-[#0078d4]/50'
                  : 'text-[#cccccc] hover:bg-white/10 hover:text-white border border-transparent'
              }`}
            >
              <Codicon name="tools" className="text-[13px]" />
              {showDropdownLabels && <span>Tools</span>}
              <Codicon name="chevron-down" className="text-[10px] opacity-80" />
            </button>
          </Tooltip>

          {/* Open in New Window (prioritized visible at all widths) */}
          <Tooltip
            label={!activePreview?.url ? 'Preview not ready (server offline)' : 'Open in New Window'}
            side="bottom"
          >
            <button
              type="button"
              onClick={onOpenInNewTab}
              disabled={!activePreview?.url}
              aria-label="Open in New Window"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4] ${
                !activePreview?.url
                  ? 'text-[#6e7681] cursor-not-allowed'
                  : 'text-[#cccccc] hover:bg-white/10 hover:text-white'
              }`}
              data-testid="preview-open-new-tab-btn"
            >
              <Codicon name="link-external" className="text-[13px]" />
            </button>
          </Tooltip>

          {/* Expand / Restore Panel Width */}
          {onMaximizeWidth && showExpandInline && (
            <Tooltip label="Expand or Restore Panel Width" side="bottom">
              <button
                type="button"
                onClick={onMaximizeWidth}
                aria-label="Expand or Restore Panel Width"
                data-testid="preview-expand-width-btn"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
              >
                <Codicon name="split-horizontal" className="text-[13px]" />
              </button>
            </Tooltip>
          )}

          {/* Fullscreen Toggle */}
          {onFullscreen && showFullscreenInline && (
            <Tooltip label="Fullscreen Preview" side="bottom">
              <button
                type="button"
                onClick={onFullscreen}
                aria-label="Fullscreen Preview"
                data-testid="preview-fullscreen-btn"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
              >
                <Codicon name="screen-full" className="text-[13px]" />
              </button>
            </Tooltip>
          )}

          {/* More Actions Menu (always visible on narrow/ultra or when extra routes/ports exist) */}
          {(!showAddressBar || !showBackForward || hasMultiRuntimeRoutes || activePorts.length > 1) && (
            <Tooltip label="More Preview Actions" side="bottom">
              <button
                ref={moreBtnRef}
                type="button"
                onClick={() => toggleMenu('more', moreBtnRef.current, 230)}
                aria-haspopup="menu"
                aria-expanded={openMenu === 'more'}
                aria-label="More Preview Actions"
                data-testid="preview-more-btn"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4] ${
                  openMenu === 'more'
                    ? 'bg-[#0078d4]/20 text-white'
                    : 'text-[#cccccc] hover:bg-white/10 hover:text-white'
                }`}
              >
                <Codicon name="ellipsis" className="text-[13px]" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Portal Dropdown Menus (unclipped across overflow-hidden ancestors) */}
      {openMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuPortalRef}
            role="menu"
            aria-label={
              openMenu === 'devices'
                ? 'Device Viewports'
                : openMenu === 'tools'
                ? 'Preview Tools'
                : 'More Preview Actions'
            }
            data-testid={`preview-menu-${openMenu}`}
            style={{
              position: 'fixed',
              top: `${menuPos.top}px`,
              left: `${menuPos.left}px`,
              width: `${menuPos.width}px`,
            }}
            className="z-[99999] rounded-[6px] border border-[#3c3c3c] bg-[#1f1f1f] p-1 text-xs text-[#cccccc] shadow-2xl select-none"
          >
            {openMenu === 'devices' && (
              <>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!isMultiDeviceMode && deviceViewport === 'desktop'}
                  data-testid="device-opt-desktop"
                  onClick={() => {
                    setIsMultiDeviceMode(false);
                    setDeviceViewport('desktop');
                    closeMenu(true);
                  }}
                  className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left transition-colors ${
                    !isMultiDeviceMode && deviceViewport === 'desktop'
                      ? 'bg-[#04395e] text-white'
                      : 'hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Codicon name="device-desktop" className="text-[13px]" />
                    <span>Responsive (Fit Panel)</span>
                  </span>
                  <span className="text-[10px] font-mono opacity-70">100%</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!isMultiDeviceMode && deviceViewport === 'tablet'}
                  data-testid="device-opt-tablet"
                  onClick={() => {
                    setIsMultiDeviceMode(false);
                    setDeviceViewport('tablet');
                    closeMenu(true);
                  }}
                  className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left transition-colors ${
                    !isMultiDeviceMode && deviceViewport === 'tablet'
                      ? 'bg-[#04395e] text-white'
                      : 'hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Codicon name="tablet" className="text-[13px]" />
                    <span>Tablet</span>
                  </span>
                  <span className="text-[10px] font-mono opacity-70">768px</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!isMultiDeviceMode && deviceViewport === 'mobile'}
                  data-testid="device-opt-mobile"
                  onClick={() => {
                    setIsMultiDeviceMode(false);
                    setDeviceViewport('mobile');
                    closeMenu(true);
                  }}
                  className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left transition-colors ${
                    !isMultiDeviceMode && deviceViewport === 'mobile'
                      ? 'bg-[#04395e] text-white'
                      : 'hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Codicon name="device-mobile" className="text-[13px]" />
                    <span>Mobile</span>
                  </span>
                  <span className="text-[10px] font-mono opacity-70">375px</span>
                </button>
                <div className="my-1 border-t border-[#2b2b2b]" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isMultiDeviceMode && canUseMultiDevice}
                  disabled={!canUseMultiDevice}
                  data-testid="btn-toggle-multi-preview"
                  onClick={() => {
                    if (nativeRuntimeActive) {
                      toast('Multi-device preview is unavailable for native runtimes. Use single preview.');
                      return;
                    }
                    setIsMultiDeviceMode((v) => !v);
                    closeMenu(true);
                  }}
                  className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                    isMultiDeviceMode && canUseMultiDevice
                      ? 'bg-[#04395e] text-white'
                      : 'hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Codicon name="layout" className="text-[13px]" />
                    <span>Multi-Device Preview</span>
                  </span>
                  <span className="text-[10px] font-mono opacity-70">
                    {isMultiDeviceMode && canUseMultiDevice ? 'On' : 'Off'}
                  </span>
                </button>
              </>
            )}

            {openMenu === 'tools' && (
              <>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={Boolean(isVisualEditActive)}
                  disabled={!onToggleVisualEdit}
                  data-testid="btn-toggle-visual-edit"
                  title={
                    safePreviewUrl
                      ? 'Cross-origin WebContainer preview: opens inspector with sandbox restriction notice'
                      : 'Inspect and visually edit elements in static preview'
                  }
                  onClick={() => {
                    onToggleVisualEdit?.();
                    closeMenu(true);
                  }}
                  className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                    isVisualEditActive ? 'bg-[#04395e] text-white' : 'hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Codicon name="inspect" className="text-[13px]" />
                    <span>Inspect &amp; Visual Edit</span>
                  </span>
                  <span className="text-[10px] font-mono opacity-70">
                    {isVisualEditActive ? 'On' : safePreviewUrl ? 'Static only' : 'Off'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onOpenWebsiteAudit}
                  data-testid="btn-open-website-audit"
                  onClick={() => {
                    onOpenWebsiteAudit?.();
                    closeMenu(true);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-white/10 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Codicon name="checklist" className="text-[13px]" />
                  <span>Website Quality Audit</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!onOpenVisualRegression}
                  data-testid="btn-open-visual-regression"
                  onClick={() => {
                    onOpenVisualRegression?.();
                    closeMenu(true);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-white/10 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Codicon name="diff" className="text-[13px]" />
                  <span>Visual Regression Board</span>
                </button>
              </>
            )}

            {openMenu === 'more' && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void copyPreviewUrl();
                    closeMenu(true);
                  }}
                  data-testid="more-opt-copy-url"
                  className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-white/10 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Codicon name={copiedUrl ? 'check' : 'copy'} className="text-[13px]" />
                    <span>Copy Preview URL</span>
                  </span>
                  <span className="truncate max-w-[90px] text-[10px] font-mono opacity-70">
                    {safePreviewUrl
                      ? `:${activePreview?.port ?? webcontainerState.serverPort ?? ''}`
                      : activePreview?.url
                      ? 'Blocked'
                      : 'Offline'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled
                  title="Browser history navigation is disabled across container sandbox origin"
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left opacity-45 cursor-not-allowed"
                >
                  <Codicon name="arrow-left" className="text-[13px]" />
                  <span>Back (Unavailable in Sandbox)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled
                  title="Browser history navigation is disabled across container sandbox origin"
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left opacity-45 cursor-not-allowed"
                >
                  <Codicon name="arrow-right" className="text-[13px]" />
                  <span>Forward (Unavailable in Sandbox)</span>
                </button>
                {onMaximizeWidth && !showExpandInline && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onMaximizeWidth();
                      closeMenu(true);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-white/10 transition-colors"
                  >
                    <Codicon name="split-horizontal" className="text-[13px]" />
                    <span>Expand / Restore Width</span>
                  </button>
                )}
                {onFullscreen && !showFullscreenInline && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onFullscreen();
                      closeMenu(true);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-white/10 transition-colors"
                  >
                    <Codicon name="screen-full" className="text-[13px]" />
                    <span>Fullscreen Preview</span>
                  </button>
                )}
                {hasMultiRuntimeRoutes && activeProjectId && (
                  <>
                    <div className="my-1 border-t border-[#2b2b2b]" />
                    <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#858585]">Runtimes</div>
                    {previewRouterRoutes.map((route) => {
                      const isSelected = activeRoutedPreview?.id === route.id;
                      return (
                        <button
                          key={route.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          onClick={() => {
                            defaultPreviewRouter.selectActive(activeProjectId, route.id);
                            if (route.kind === 'dev-server' && route.label.startsWith(':')) {
                              const portNum = Number(route.label.slice(1));
                              if (Number.isFinite(portNum)) devServerManager.selectPort(portNum);
                            }
                            closeMenu(true);
                          }}
                          className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left font-mono text-[11px] ${
                            isSelected ? 'bg-[#04395e] text-white' : 'hover:bg-white/10'
                          }`}
                        >
                          <span>{route.label}</span>
                          <span className="opacity-70">{route.runtimeId}</span>
                        </button>
                      );
                    })}
                  </>
                )}
                {activePorts.length > 1 && (
                  <>
                    <div className="my-1 border-t border-[#2b2b2b]" />
                    <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#858585]">Ports</div>
                    {activePorts.map((p) => {
                      const isSelected =
                        (devServerState.selectedPort ?? devServerState.serverPort ?? activePreview?.port) === p.port;
                      return (
                        <button
                          key={p.port}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          onClick={() => {
                            devServerManager.selectPort(p.port);
                            closeMenu(true);
                          }}
                          className={`flex w-full items-center rounded px-2.5 py-1.5 text-left font-mono text-[11px] ${
                            isSelected ? 'bg-[#04395e] text-white' : 'hover:bg-white/10'
                          }`}
                        >
                          Port :{p.port}
                        </button>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>,
          document.body,
        )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-hidden relative bg-[#1f1f1f] flex flex-col">
        <div className="min-w-0 min-h-0 flex-1 relative overflow-hidden">
        {isMultiDeviceMode && canUseMultiDevice ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-xs text-[#858585]">
                Loading multi-device preview...
              </div>
            }
          >
            <MultiDevicePreview
              projectId={activeProjectId || 'default-project'}
              safePreviewUrl={safePreviewUrl}
              previewProvenance={previewProvenance}
              staticFallbackDoc={staticFallbackDoc}
              onExitMultiDevice={() => setIsMultiDeviceMode(false)}
              onReloadRuntime={onReloadPreview}
            />
          </Suspense>
        ) : nativeRuntimeActive &&
          !(safePreviewUrl && (!activeRoutedPreview || activeRoutedPreview.runtimeId === 'webcontainer')) &&
          nativeRuntimeState &&
          onRunNative &&
          onCancelNative &&
          onResetNative ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-xs text-[#858585]">
                Loading runtime panel...
              </div>
            }
          >
            <NativeRuntimePreview
              snapshot={nativeRuntimeState}
              files={projectFiles}
              activePath={activeFilePath}
              deviceViewport={deviceViewport}
              trustRequired={trustRequired}
              trustReason={trustReason}
              onReviewTrust={onReviewTrust}
              onRun={onRunNative}
              onCancel={onCancelNative}
              onReset={onResetNative}
            />
          </Suspense>
        ) : trustRequired ? (
          <StackBlitzStartupLoader
            operationPending={false}
            activeProjectId={activeProjectId}
            sessionEpoch={sessionEpoch}
            stage={webcontainerState.startupStage}
            serverPort={webcontainerState.serverPort}
            runtimeError={webcontainerState.runtimeError}
            onOpenTerminal={onOpenTerminal}
            trustRequired={true}
            trustReason={trustReason}
            onReviewTrust={onReviewTrust}
            onOpenRestrictedMode={onOpenRestrictedMode}
            coordinatorSnapshot={coordinatorSnapshot}
          />
        ) : safePreviewUrl ? (
          <div
            className={`h-full w-full flex overflow-auto ${
              deviceViewport === 'mobile'
                ? 'p-4 bg-[#181818]'
                : deviceViewport === 'tablet'
                ? 'p-2 bg-[#181818]'
                : ''
            }`}
          >
            <div
              data-testid="preview-viewport-frame"
              data-device-viewport={deviceViewport}
              style={{
                width:
                  deviceViewport === 'mobile'
                    ? '375px'
                    : deviceViewport === 'tablet'
                    ? '768px'
                    : '100%',
                height: '100%',
              }}
              className={`flex shrink-0 mx-auto flex-col bg-white overflow-hidden transition-all duration-200 ${
                deviceViewport !== 'desktop'
                  ? 'rounded border border-[#2b2b2b] shadow-xl'
                  : ''
              }`}
            >
              {(() => {
                const iframeAttrs = getPreviewIframeAttributes(previewProvenance);
                return (
                  <iframe
                    key={iframeAttrs.key}
                    ref={previewIframeRef}
                    src={safePreviewUrl}
                    title="Simple Browser preview"
                    onLoad={onIframeLoad}
                    onError={onIframeError}
                    className="isolate min-h-0 flex-1 border-0 bg-white"
                    allow={iframeAttrs.allow}
                    sandbox={iframeAttrs.sandbox}
                    data-testid="preview-iframe"
                  />
                );
              })()}
            </div>
            {effectivePreviewError && (
              <div className="absolute top-2 inset-x-4 z-20 flex items-center justify-between gap-2 rounded-[2px] bg-[#252526] border border-[#f14c4c] px-3 py-1.5 text-xs text-[#f14c4c] shadow-lg">
                <span className="flex items-center gap-1.5">
                  <Codicon name="error" className="text-[14px]" />
                  {effectivePreviewError}
                </span>
                <button
                  type="button"
                  onClick={() => void onReloadPreview()}
                  className="rounded-[2px] bg-[#f14c4c] hover:bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white transition-colors"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        ) : effectivePreviewError ? (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="max-w-md rounded-[2px] border border-[#f14c4c] bg-[#252526] p-4 text-xs text-[#f14c4c]">
              <div className="flex items-center gap-2 font-medium">
                <Codicon name="shield" className="text-[14px]" />
                <span>Blocked unsafe preview URL</span>
              </div>
              <p className="mt-1.5 text-[#cccccc]">{effectivePreviewError}</p>
            </div>
          </div>
        ) : staticFallbackDoc ? (
          <div
            className={`h-full w-full flex overflow-auto ${
              deviceViewport === 'mobile'
                ? 'p-4 bg-[#181818]'
                : deviceViewport === 'tablet'
                ? 'p-2 bg-[#181818]'
                : ''
            }`}
          >
            <div
              data-testid="preview-viewport-frame"
              data-device-viewport={deviceViewport}
              style={{
                width:
                  deviceViewport === 'mobile'
                    ? '375px'
                    : deviceViewport === 'tablet'
                    ? '768px'
                    : '100%',
                height: '100%',
              }}
              className={`flex shrink-0 mx-auto flex-col bg-white overflow-hidden transition-all duration-200 ${
                deviceViewport !== 'desktop'
                  ? 'rounded border border-[#2b2b2b] shadow-xl'
                  : ''
              }`}
            >
              <iframe
                ref={previewIframeRef}
                title="Static fallback preview"
                srcDoc={staticFallbackDoc}
                sandbox="allow-scripts"
                onLoad={onIframeLoad}
                onError={onIframeError}
                className="isolate min-h-0 flex-1 border-0 bg-white"
                data-testid="static-fallback-preview-iframe"
              />
            </div>
          </div>
        ) : (
          <StackBlitzStartupLoader
            operationPending={webcontainerService.isAutomaticStartupBusy()}
            activeProjectId={activeProjectId}
            sessionEpoch={sessionEpoch}
            stage={webcontainerState.startupStage}
            serverPort={webcontainerState.serverPort}
            runtimeError={webcontainerState.runtimeError}
            bootDiagnostics={webcontainerService.getBootDiagnostics()}
            coordinatorSnapshot={coordinatorSnapshot}
            onOpenTerminal={onOpenTerminal}
            onStartDevServer={onStartDevServer}
            onInstallDependencies={onInstallDependencies}
            onRetryBoot={onRetryBoot}
            onReloadPage={onReloadPage}
            onCancel={onCancelStartup}
            onRetryFailedStage={onRetryFailedStage}
            onStartManually={onStartManually}
            onSelectTarget={onSelectTarget}
            onOpenRuntimeSettings={onOpenRuntimeSettings}
            onRestart={() => void onRestartDevServer()}
            onRetryInstall={() => {
              onOpenTerminal();
              webcontainerService.requestRestart('Retry Installation');
            }}
          />
        )}
        </div>
        {visualEditPanel}
      </div>
    </div>
  );
};

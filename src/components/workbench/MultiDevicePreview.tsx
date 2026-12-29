import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Info,
  Plus,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  HARD_MAX_PANELS,
  MAX_VIEWPORT_DIMENSION,
  MIN_VIEWPORT_DIMENSION,
  RESPONSIVE_PRESETS,
  RESPONSIVE_SYNC_CHANNEL,
  computeScaledWrapperSize,
  computeZoomScale,
  createPanelFromPreset,
  createSyncLoopGuard,
  injectStaticScrollSync,
  loadResponsiveSettings,
  parsePreviewSyncMessage,
  resetPanelToPreset,
  saveResponsiveSettings,
  togglePanelOrientation,
  validateViewportDimensions,
  type PreviewLayoutMode,
  type PreviewPanelConfig,
  type PreviewZoomMode,
  type ResponsivePresetId,
} from '../../services/preview/responsivePreviewStore';
import { previewReloadService } from '../../services/preview/previewReloadService';
import {
  getPreviewIframeAttributes,
  type PreviewProvenanceResult,
} from '../../services/webcontainer/previewProvenance';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';

export interface MultiDevicePreviewProps {
  projectId: string;
  safePreviewUrl: string | null;
  previewProvenance: PreviewProvenanceResult | null;
  staticFallbackDoc: string | null;
  onExitMultiDevice: () => void;
  onReloadRuntime?: () => Promise<void>;
}

const ZOOM_OPTIONS = [
  { value: 'fit', label: 'Fit' },
  { value: '50', label: '50%' },
  { value: '75', label: '75%' },
  { value: '100', label: '100%' },
  { value: '125', label: '125%' },
];

const ADD_PRESET_OPTIONS = RESPONSIVE_PRESETS.map((p) => ({
  value: p.id,
  label: `${p.label} (${p.width}x${p.height})`,
}));

interface SingleViewportCardProps {
  panel: PreviewPanelConfig;
  isActive: boolean;
  isPaused: boolean;
  canRemove: boolean;
  showDeviceFrame: boolean;
  projectId: string;
  sessionToken: string;
  safePreviewUrl: string | null;
  previewProvenance: PreviewProvenanceResult | null;
  staticDoc: string | null;
  reloadNonce: number;
  onSelect: () => void;
  onTogglePause: () => void;
  onUpdate: (next: PreviewPanelConfig) => void;
  onRemove: () => void;
  onReloadOne: () => void;
  registerIframe: (panelId: string, el: HTMLIFrameElement | null) => void;
}

const SingleViewportCard: React.FC<SingleViewportCardProps> = ({
  panel,
  isActive,
  isPaused,
  canRemove,
  showDeviceFrame,
  projectId,
  sessionToken,
  safePreviewUrl,
  previewProvenance,
  staticDoc,
  reloadNonce,
  onSelect,
  onTogglePause,
  onUpdate,
  onRemove,
  onReloadOne,
  registerIframe,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 420, height: 520 });
  const [draftW, setDraftW] = useState(String(panel.width));
  const [draftH, setDraftH] = useState(String(panel.height));
  const [dimError, setDimError] = useState<string | null>(null);

  useEffect(() => {
    setDraftW(String(panel.width));
    setDraftH(String(panel.height));
    setDimError(null);
  }, [panel.width, panel.height]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const rect = el.getBoundingClientRect();
      const pad = showDeviceFrame ? 36 : 16;
      setStageSize({
        width: Math.max(120, Math.floor(rect.width - pad)),
        height: Math.max(120, Math.floor(rect.height - pad)),
      });
    };
    measure();
    const ro = new ResizeObserver(() => {
      if (!rafId) rafId = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [showDeviceFrame]);

  const scale = computeZoomScale(
    panel.zoom,
    stageSize.width,
    stageSize.height,
    panel.width,
    panel.height,
  );
  const wrapper = computeScaledWrapperSize(panel.width, panel.height, scale);

  const commitDimensions = (rawW: string, rawH: string) => {
    const check = validateViewportDimensions(rawW, rawH);
    if (!check.valid || check.width === undefined || check.height === undefined) {
      setDimError(check.error || 'Invalid dimensions.');
      return;
    }
    setDimError(null);
    onUpdate({
      ...panel,
      presetId: panel.presetId,
      width: check.width,
      height: check.height,
      orientation: check.width >= check.height ? 'landscape' : 'portrait',
    });
  };

  const iframeAttrs = safePreviewUrl ? getPreviewIframeAttributes(previewProvenance) : null;
  const frameKey = `${projectId}:${panel.id}:${reloadNonce}:${sessionToken}:${Boolean(staticDoc && staticDoc.includes(RESPONSIVE_SYNC_CHANNEL))}`;

  return (
    <div
      onClick={onSelect}
      data-testid={`viewport-panel-${panel.id}`}
      data-viewport-width={panel.width}
      data-viewport-height={panel.height}
      data-viewport-scale={scale}
      className={`flex min-w-0 flex-1 flex-col overflow-hidden rounded-[4px] border bg-[#1b1b1b] transition-colors ${
        isActive ? 'border-[#0078d4]' : 'border-[#2b2b2b]'
      }`}
    >
      {/* Panel Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#2b2b2b] bg-[#222222] px-2 py-1.5 text-[11px] text-[#cccccc]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-semibold text-[#e5e5e5] truncate">{panel.label}</span>
          <span
            className="font-mono text-[10px] text-[#9d9d9d] shrink-0"
            data-testid={`viewport-readout-${panel.id}`}
          >
            {panel.width}x{panel.height}px | {Math.round(scale * 100)}%
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 shrink-0">
          <input
            type="number"
            min={MIN_VIEWPORT_DIMENSION}
            max={MAX_VIEWPORT_DIMENSION}
            value={draftW}
            onChange={(e) => setDraftW(e.target.value)}
            onBlur={() => commitDimensions(draftW, draftH)}
            onKeyDown={(e) => e.key === 'Enter' && commitDimensions(draftW, draftH)}
            aria-label={`${panel.label} width`}
            data-testid={`viewport-width-input-${panel.id}`}
            className="w-14 rounded-[2px] border border-[#3c3c3c] bg-[#181818] px-1 py-0.5 text-[10px] font-mono text-[#e5e5e5] outline-none focus:border-[#0078d4]"
          />
          <span className="text-[10px] text-[#6e7681]">x</span>
          <input
            type="number"
            min={MIN_VIEWPORT_DIMENSION}
            max={MAX_VIEWPORT_DIMENSION}
            value={draftH}
            onChange={(e) => setDraftH(e.target.value)}
            onBlur={() => commitDimensions(draftW, draftH)}
            onKeyDown={(e) => e.key === 'Enter' && commitDimensions(draftW, draftH)}
            aria-label={`${panel.label} height`}
            data-testid={`viewport-height-input-${panel.id}`}
            className="w-14 rounded-[2px] border border-[#3c3c3c] bg-[#181818] px-1 py-0.5 text-[10px] font-mono text-[#e5e5e5] outline-none focus:border-[#0078d4]"
          />

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onUpdate(togglePanelOrientation(panel));
            }}
            title={`Switch to ${panel.orientation === 'portrait' ? 'landscape' : 'portrait'}`}
            aria-label={`Rotate ${panel.label}`}
            data-testid={`viewport-rotate-${panel.id}`}
            className="rounded-[2px] border border-[#3c3c3c] bg-[#181818] px-1.5 py-0.5 text-[10px] hover:bg-[#2a2d2e] cursor-pointer"
          >
            {panel.orientation === 'portrait' ? 'Port' : 'Land'}
          </button>

          <div className="w-16" onClick={(e) => e.stopPropagation()}>
            <VscSelect
              value={panel.zoom}
              onChange={(val) => onUpdate({ ...panel, zoom: val as PreviewZoomMode })}
              ariaLabel={`${panel.label} zoom`}
              testId={`viewport-zoom-${panel.id}`}
              options={ZOOM_OPTIONS}
            />
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onUpdate(resetPanelToPreset(panel));
            }}
            title="Reset dimensions to preset"
            aria-label={`Reset ${panel.label} dimensions`}
            className="p-1 rounded-[2px] hover:bg-[#2a2d2e] text-[#9d9d9d] hover:text-white cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePause();
            }}
            aria-pressed={isPaused}
            title={isPaused ? 'Resume viewport preview' : 'Pause viewport preview to save resources'}
            aria-label={isPaused ? `Enable ${panel.label}` : `Disable ${panel.label}`}
            data-testid={`viewport-pause-${panel.id}`}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] cursor-pointer ${
              isPaused
                ? 'border-[#0078d4] bg-[#0078d4]/20 text-white'
                : 'border-[#3c3c3c] bg-[#181818] text-[#9d9d9d] hover:text-white'
            }`}
          >
            {isPaused ? 'Paused' : 'Live'}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReloadOne();
            }}
            title="Reload this viewport"
            aria-label={`Reload ${panel.label}`}
            data-testid={`viewport-reload-${panel.id}`}
            className="p-1 rounded-[2px] hover:bg-[#2a2d2e] text-[#9d9d9d] hover:text-white cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
          {canRemove && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
              title="Remove viewport panel"
              aria-label={`Remove ${panel.label}`}
              data-testid={`viewport-remove-${panel.id}`}
              className="p-1 rounded-[2px] hover:bg-danger/20 text-[#9d9d9d] hover:text-danger cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {dimError && (
        <div className="px-2 py-1 text-[10px] text-danger bg-[#252526] border-b border-[#2b2b2b]" role="alert">
          {dimError}
        </div>
      )}

      {/* Viewport Stage */}
      <div
        ref={stageRef}
        className="flex min-h-[260px] flex-1 items-start justify-center overflow-auto bg-[#141414] p-2"
      >
        <div
          className={
            showDeviceFrame
              ? 'rounded-[18px] border border-[#3c3c3c] bg-[#0f0f0f] p-2.5 shadow-xl'
              : 'border border-[#2b2b2b] bg-white shadow-sm'
          }
          style={showDeviceFrame ? undefined : { width: `${wrapper.width}px`, height: `${wrapper.height}px` }}
        >
          {showDeviceFrame && (
            <div className="mb-1.5 flex items-center justify-center">
              <div className="h-1 w-10 rounded-full bg-[#3c3c3c]" aria-hidden />
            </div>
          )}
          <div
            className="overflow-hidden bg-white"
            style={{ width: `${wrapper.width}px`, height: `${wrapper.height}px` }}
          >
            {isPaused ? (
              <div
                data-testid={`viewport-paused-placeholder-${panel.id}`}
                className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#1a1a1a] p-4 text-center text-xs text-[#9d9d9d]"
              >
                <span>Viewport paused ({panel.width}x{panel.height} CSS px).</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePause();
                  }}
                  className="rounded border border-[#3c3c3c] bg-[#252526] px-2.5 py-1 text-[11px] text-white hover:bg-[#2a2d2e]"
                >
                  Resume Preview
                </button>
              </div>
            ) : safePreviewUrl && iframeAttrs ? (
              <iframe
                key={frameKey}
                ref={(el) => registerIframe(panel.id, el)}
                src={safePreviewUrl}
                title={`${panel.label} (${panel.width}x${panel.height}) preview`}
                sandbox={iframeAttrs.sandbox}
                allow={iframeAttrs.allow}
                data-testid={`viewport-iframe-${panel.id}`}
                style={{
                  width: `${panel.width}px`,
                  height: `${panel.height}px`,
                  transform: `scale(${scale})`,
                  transformOrigin: 'top left',
                  border: 0,
                  display: 'block',
                  backgroundColor: '#ffffff',
                }}
              />
            ) : staticDoc ? (
              <iframe
                key={frameKey}
                ref={(el) => registerIframe(panel.id, el)}
                srcDoc={staticDoc}
                title={`${panel.label} (${panel.width}x${panel.height}) static preview`}
                sandbox="allow-scripts"
                data-testid={`viewport-iframe-${panel.id}`}
                style={{
                  width: `${panel.width}px`,
                  height: `${panel.height}px`,
                  transform: `scale(${scale})`,
                  transformOrigin: 'top left',
                  border: 0,
                  display: 'block',
                  backgroundColor: '#ffffff',
                }}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center p-4 text-center text-xs text-[#6e7681]">
                No active preview source. Start the dev server or open a static HTML project.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const MultiDevicePreview: React.FC<MultiDevicePreviewProps> = ({
  projectId,
  safePreviewUrl,
  previewProvenance,
  staticFallbackDoc,
  onExitMultiDevice,
  onReloadRuntime,
}) => {
  const initialSettings = useMemo(() => loadResponsiveSettings(), []);
  const [panels, setPanels] = useState<PreviewPanelConfig[]>(initialSettings.panels);
  const [maxPanels] = useState<number>(initialSettings.maxPanels);
  const [layout, setLayout] = useState<PreviewLayoutMode>(initialSettings.layout);
  const [showDeviceFrame, setShowDeviceFrame] = useState<boolean>(initialSettings.showDeviceFrame);
  const [scrollSyncEnabled, setScrollSyncEnabled] = useState<boolean>(initialSettings.scrollSyncEnabled);
  const [activePanelId, setActivePanelId] = useState<string>(initialSettings.panels[0]?.id ?? '');
  const [selectedAddPreset, setSelectedAddPreset] = useState<Exclude<ResponsivePresetId, 'custom'>>('tablet');
  const [reloadNonceMap, setReloadNonceMap] = useState<Record<string, number>>({});
  const [pausedPanelIds, setPausedPanelIds] = useState<Set<string>>(() => new Set());
  const [isRefreshingAll, setIsRefreshingAll] = useState(false);

  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const sourceWindowMap = useRef<Map<string, Window>>(new Map());
  const loopGuardRef = useRef(createSyncLoopGuard(120));
  const refreshTimerRef = useRef<number | null>(null);

  // Fresh per-project session token scopes opaque-origin static srcDoc scroll sync strictly.
  const sessionToken = useMemo(() => {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch {
      // fallback
    }
    return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const isStaticMode = !safePreviewUrl && Boolean(staticFallbackDoc);
  const effectiveMaxPanels = Math.min(HARD_MAX_PANELS, Math.max(2, maxPanels));
  const multiRootRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(420);

  useEffect(() => {
    const el = multiRootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(Math.round(w));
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

  const persist = useCallback(
    (next: Partial<{
      panels: PreviewPanelConfig[];
      layout: PreviewLayoutMode;
      showDeviceFrame: boolean;
      scrollSyncEnabled: boolean;
    }>) => {
      saveResponsiveSettings(next);
    },
    [],
  );

  // Reset iframe maps & scroll loop guard on project switch to prevent stale cross-project state.
  useEffect(() => {
    const map = iframeRefs.current;
    const winMap = sourceWindowMap.current;
    const guard = loopGuardRef.current;
    map.clear();
    winMap.clear();
    guard.reset();
    return () => {
      map.clear();
      winMap.clear();
      guard.reset();
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [projectId]);

  const registerIframe = useCallback((panelId: string, el: HTMLIFrameElement | null) => {
    if (el) {
      iframeRefs.current.set(panelId, el);
      if (el.contentWindow) {
        sourceWindowMap.current.set(panelId, el.contentWindow);
      }
    } else {
      iframeRefs.current.delete(panelId);
      sourceWindowMap.current.delete(panelId);
    }
  }, []);

  // Token-scoped scroll synchronization ONLY for opaque-origin static srcDoc frames.
  useEffect(() => {
    if (!scrollSyncEnabled || !isStaticMode) return;
    const onMessage = (event: MessageEvent) => {
      // Refresh contentWindow mappings right before validation.
      iframeRefs.current.forEach((el, pid) => {
        if (el.contentWindow) sourceWindowMap.current.set(pid, el.contentWindow);
      });
      const parsed = parsePreviewSyncMessage(event, {
        expectedSources: sourceWindowMap.current,
        expectedOrigin: 'null',
        expectedProjectId: projectId,
        expectedSessionToken: sessionToken,
      });
      if (!parsed) return;
      if (!loopGuardRef.current.shouldAccept(parsed.panelId)) return;

      iframeRefs.current.forEach((el, pid) => {
        if (pid === parsed.panelId || !el.contentWindow) return;
        try {
          el.contentWindow.postMessage(
            {
              channel: RESPONSIVE_SYNC_CHANNEL,
              type: 'scroll-apply',
              projectId,
              sessionToken,
              ratioX: parsed.ratioX,
              ratioY: parsed.ratioY,
            },
            '*',
          );
        } catch {
          // ignore detached frame
        }
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [scrollSyncEnabled, isStaticMode, projectId, sessionToken]);

  const handleAddPanel = () => {
    if (panels.length >= effectiveMaxPanels) {
      toast(`Maximum ${effectiveMaxPanels} concurrent preview panels reached.`);
      return;
    }
    const created = createPanelFromPreset(selectedAddPreset, undefined, loadResponsiveSettings().defaultZoom);
    const next = [...panels, created];
    setPanels(next);
    setActivePanelId(created.id);
    persist({ panels: next });
  };

  const handleUpdatePanel = (updated: PreviewPanelConfig) => {
    const next = panels.map((p) => (p.id === updated.id ? updated : p));
    setPanels(next);
    persist({ panels: next });
  };

  const handleRemovePanel = (panelId: string) => {
    if (panels.length <= 1) return;
    const next = panels.filter((p) => p.id !== panelId);
    setPanels(next);
    if (activePanelId === panelId) {
      setActivePanelId(next[0]?.id ?? '');
    }
    persist({ panels: next });
  };

  const handleCompareBreakpoints = () => {
    const zoom = loadResponsiveSettings().defaultZoom;
    const next = [
      createPanelFromPreset('mobile', 'vp-bp-mobile', zoom),
      createPanelFromPreset('tablet', 'vp-bp-tablet', zoom),
      createPanelFromPreset('desktop', 'vp-bp-desktop', zoom),
    ];
    setPanels(next);
    setPausedPanelIds(new Set());
    setActivePanelId(next[0].id);
    persist({ panels: next });
  };

  const handleTogglePause = (panelId: string) => {
    setPausedPanelIds((prev) => {
      const next = new Set(prev);
      if (next.has(panelId)) next.delete(panelId);
      else next.add(panelId);
      return next;
    });
  };

  const handleReloadOne = async (panelId: string) => {
    if (safePreviewUrl) {
      const iframe = iframeRefs.current.get(panelId) ?? null;
      await previewReloadService.reloadPreview(iframe, { serverUrl: safePreviewUrl, timeoutMs: 350 });
    } else {
      setReloadNonceMap((prev) => ({ ...prev, [panelId]: (prev[panelId] ?? 0) + 1 }));
    }
  };

  const handleRefreshAll = () => {
    if (refreshTimerRef.current !== null) return;
    setIsRefreshingAll(true);
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void (async () => {
        try {
          if (safePreviewUrl) {
            const elements = panels
              .map((p) => iframeRefs.current.get(p.id))
              .filter((el): el is HTMLIFrameElement => Boolean(el));
            await previewReloadService.reloadMultiple(elements, {
              serverUrl: safePreviewUrl,
              timeoutMs: 350,
            });
            await onReloadRuntime?.();
          } else {
            setReloadNonceMap((prev) => {
              const next = { ...prev };
              for (const p of panels) next[p.id] = (next[p.id] ?? 0) + 1;
              return next;
            });
          }
        } finally {
          setIsRefreshingAll(false);
        }
      })();
    }, 300);
  };

  return (
    <div
      ref={multiRootRef}
      className="flex h-full w-full min-h-0 flex-col bg-[#181818] text-xs text-[#cccccc]"
      data-testid="multi-device-preview"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b2b2b] bg-[#202020] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="w-44">
            <VscSelect
              value={selectedAddPreset}
              onChange={(val) => setSelectedAddPreset(val as Exclude<ResponsivePresetId, 'custom'>)}
              ariaLabel="Select viewport preset to add"
              testId="multi-preview-preset-select"
              options={ADD_PRESET_OPTIONS}
            />
          </div>
          <VscButton
            variant="secondary"
            size="xs"
            onClick={handleAddPanel}
            disabled={panels.length >= effectiveMaxPanels}
            data-testid="btn-add-viewport"
            icon={<Plus className="h-3 w-3" />}
          >
            Add ({panels.length}/{effectiveMaxPanels})
          </VscButton>

          <VscButton
            variant="secondary"
            size="xs"
            onClick={handleCompareBreakpoints}
            data-testid="btn-compare-breakpoints"
            title="Load Mobile (390px), Tablet (768px), and Desktop (1440px) side-by-side"
          >
            Breakpoints
          </VscButton>

          <button
            type="button"
            onClick={() => {
              const next: PreviewLayoutMode = layout === 'side-by-side' ? 'stacked' : 'side-by-side';
              setLayout(next);
              persist({ layout: next });
            }}
            data-testid="btn-toggle-preview-layout"
            className="rounded-[4px] border border-[#3c3c3c] bg-[#181818] px-2 py-1 text-[11px] hover:bg-[#2a2d2e] cursor-pointer"
          >
            {layout === 'side-by-side' ? 'Stacked' : 'Side-by-side'}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !showDeviceFrame;
              setShowDeviceFrame(next);
              persist({ showDeviceFrame: next });
            }}
            data-testid="btn-toggle-device-frames"
            className={`rounded-[4px] border px-2 py-1 text-[11px] flex items-center gap-1 cursor-pointer ${
              showDeviceFrame
                ? 'border-[#0078d4] bg-[#0078d4]/20 text-white'
                : 'border-[#3c3c3c] bg-[#181818] hover:bg-[#2a2d2e]'
            }`}
          >
            <Smartphone className="h-3 w-3" />
            Frames
          </button>

          <button
            type="button"
            disabled={!isStaticMode}
            onClick={() => {
              const next = !scrollSyncEnabled;
              setScrollSyncEnabled(next);
              persist({ scrollSyncEnabled: next });
            }}
            title={
              isStaticMode
                ? 'Synchronize normalized scroll position across static preview panels'
                : 'Scroll sync unavailable on cross-origin dev-server frames (sandbox boundary)'
            }
            data-testid="btn-toggle-scroll-sync"
            className={`rounded-[4px] border px-2 py-1 text-[11px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              scrollSyncEnabled && isStaticMode
                ? 'border-[#0078d4] bg-[#0078d4]/20 text-white'
                : 'border-[#3c3c3c] bg-[#181818] hover:bg-[#2a2d2e]'
            }`}
          >
            Scroll Sync: {scrollSyncEnabled && isStaticMode ? 'On' : 'Off'}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <VscButton
            variant="secondary"
            size="xs"
            onClick={handleRefreshAll}
            disabled={isRefreshingAll}
            data-testid="btn-refresh-all-viewports"
            icon={<RefreshCw className={`h-3 w-3 ${isRefreshingAll ? 'animate-spin' : ''}`} />}
          >
            Refresh All
          </VscButton>
          <VscButton
            variant="ghost"
            size="xs"
            onClick={onExitMultiDevice}
            data-testid="btn-exit-multi-preview"
            icon={<X className="h-3 w-3" />}
          >
            Single
          </VscButton>
        </div>
      </div>

      {/* Honest Simulation Notice */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b2b2b] bg-[#1a1a1a] px-2.5 py-1 text-[10px] text-[#9d9d9d]">
        <span className="flex items-center gap-1.5">
          <Info className="h-3 w-3 text-[#4fc1ff] shrink-0" aria-hidden />
          <span>
            Viewport simulation only: does not emulate touch, user agent, device pixel ratio, CPU, or network throttling.
          </span>
        </span>
        {!isStaticMode && safePreviewUrl ? (
          <VscBadge tone="neutral">Shared Dev Server (Scroll sync unavailable cross-origin)</VscBadge>
        ) : (
          <VscBadge tone="success">Isolated Static Preview</VscBadge>
        )}
      </div>

      {/* Panels Grid — adaptive by actual container width, never browser viewport */}
      <div
        className={`flex-1 min-h-0 overflow-auto p-2 gap-2 ${
          layout === 'side-by-side' && containerWidth >= 780 ? 'flex flex-row' : 'flex flex-col'
        }`}
      >
        {panels.map((panel) => {
          const panelStaticDoc =
            isStaticMode && staticFallbackDoc
              ? scrollSyncEnabled
                ? injectStaticScrollSync(staticFallbackDoc, projectId, sessionToken, panel.id)
                : staticFallbackDoc
              : null;
          return (
            <SingleViewportCard
              key={`${projectId}:${panel.id}`}
              panel={panel}
              isActive={activePanelId === panel.id}
              isPaused={pausedPanelIds.has(panel.id)}
              canRemove={panels.length > 1}
              showDeviceFrame={showDeviceFrame}
              projectId={projectId}
              sessionToken={sessionToken}
              safePreviewUrl={safePreviewUrl}
              previewProvenance={previewProvenance}
              staticDoc={panelStaticDoc}
              reloadNonce={reloadNonceMap[panel.id] ?? 0}
              onSelect={() => setActivePanelId(panel.id)}
              onTogglePause={() => handleTogglePause(panel.id)}
              onUpdate={handleUpdatePanel}
              onRemove={() => handleRemovePanel(panel.id)}
              onReloadOne={() => void handleReloadOne(panel.id)}
              registerIframe={registerIframe}
            />
          );
        })}
      </div>
    </div>
  );
};

export default MultiDevicePreview;

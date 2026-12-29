import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Laptop,
  Maximize2,
  Minimize2,
  Monitor,
  Radio,
  RotateCcw,
  Smartphone,
  Tablet,
} from 'lucide-react';
import {
  isPreviewPayloadForProject,
  livePreviewChannel,
  LivePreviewPayload,
} from '../../services/preview/livePreviewChannel';
import {
  evaluatePreviewProvenance,
  getPreviewIframeAttributes,
  isKnownWebContainerHost,
  isLoopbackUrl,
  isSafePreviewUrl,
  normalizeOrigin,
} from '../../services/webcontainer/previewProvenance';
import { PREVIEW_STORAGE_SHIM_SCRIPT } from '../../services/consoleBridge';

type DeviceWidth = '100%' | '1440px' | '768px' | '375px';

export const LivePreviewPopoutPage: React.FC = () => {
  const pinnedProjectId = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('projectId');
    return raw && raw.trim() ? raw.trim() : null;
  }, []);

  // Synchronous initialization: parse query params immediately on first paint
  const [payload, setPayload] = useState<LivePreviewPayload | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlParam = params.get('url');
      const portParam = params.get('port');
      const projParam = params.get('projectId')?.trim() || null;
      if (urlParam) {
        try {
          const parsed = new URL(urlParam.trim());
          const hostOrigin = window.location.origin;
          if (
            isSafePreviewUrl(urlParam, hostOrigin) &&
            (isKnownWebContainerHost(parsed.hostname) || isLoopbackUrl(parsed))
          ) {
            return {
              type: 'dev_server',
              url: urlParam.trim(),
              port: portParam ? parseInt(portParam, 10) : 5173,
              label: `Port ${portParam || 5173}`,
              projectId: projParam ?? undefined,
              timestamp: Date.now(),
            };
          }
        } catch {
          // Ignore malformed/untrusted query URL
        }
      }
      const stored = livePreviewChannel.getCurrentState();
      if (projParam && stored && !isPreviewPayloadForProject(stored, projParam)) {
        return null;
      }
      return stored;
    }
    return livePreviewChannel.getCurrentState();
  });

  const [deviceWidth, setDeviceWidth] = useState<DeviceWidth>('100%');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isConnected, setIsConnected] = useState(true);
  const [copied, setCopied] = useState(false);
  // Origins explicitly verified by an owning IDE tab via same-origin BroadcastChannel.
  // Never populated from raw `?url=` query strings alone so untrusted URLs cannot
  // acquire unsandboxed WebContainer ServiceWorker privileges.
  const [verifiedOrigins, setVerifiedOrigins] = useState<string[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestEpochRef = useRef<{ projectId: string; epoch: number; timestamp: number } | null>(null);
  const [srcDocRevision, setSrcDocRevision] = useState(0);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const isAllowedDevUrl = (url: string): boolean => {
      try {
        const parsed = new URL(url.trim());
        const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
        return (
          isSafePreviewUrl(url, hostOrigin) &&
          (isKnownWebContainerHost(parsed.hostname) || isLoopbackUrl(parsed))
        );
      } catch {
        return false;
      }
    };

    const unsubscribe = livePreviewChannel.subscribe((newPayload) => {
      // Strictly reject broadcasts for other projects when pinned via ?projectId=...
      if (pinnedProjectId && !isPreviewPayloadForProject(newPayload, pinnedProjectId)) {
        return;
      }

      if (newPayload.type === 'preview_sync_request') {
        return;
      }

      if (newPayload.type === 'reload') {
        handleManualReload();
        return;
      }

      if (newPayload.type === 'dev_server_offline') {
        // Clear stale URL and revoke verified runtime origin privileges immediately.
        setIsConnected(false);
        setVerifiedOrigins([]);
        setPayload((prev) => {
          if (!prev) return null;
          if (newPayload.projectId && 'projectId' in prev && prev.projectId && prev.projectId !== newPayload.projectId) {
            return prev;
          }
          return null;
        });
        return;
      }

      if (newPayload.type === 'standalone_code') {
        // Switching to standalone static code revokes any previously verified dev-server origin privileges.
        setVerifiedOrigins([]);
        setIsConnected(true);
        setPayload(newPayload);
        return;
      }

      if (newPayload.type === 'dev_server') {
        if (!isAllowedDevUrl(newPayload.url)) {
          return;
        }
        if (newPayload.projectId && typeof newPayload.sessionEpoch === 'number') {
          const prevSeen = latestEpochRef.current;
          if (
            prevSeen &&
            prevSeen.projectId === newPayload.projectId &&
            (newPayload.sessionEpoch < prevSeen.epoch ||
              (newPayload.sessionEpoch === prevSeen.epoch && newPayload.timestamp < prevSeen.timestamp))
          ) {
            return;
          }
          latestEpochRef.current = {
            projectId: newPayload.projectId,
            epoch: newPayload.sessionEpoch,
            timestamp: newPayload.timestamp,
          };
        }
        if (newPayload.originVerified === true && Boolean(newPayload.projectId)) {
          const origin = normalizeOrigin(newPayload.url);
          // Scope verified origins strictly to the active dev-server origin and projectId so switching projects or unscoped messages never grant stale privileges.
          setVerifiedOrigins(origin ? [origin] : []);
        } else {
          setVerifiedOrigins([]);
        }
      }

      setIsConnected(true);
      setPayload(newPayload);
    });

    // Ask the active owning IDE tab to confirm provenance for this popout session.
    livePreviewChannel.requestPreviewSync(pinnedProjectId);

    return unsubscribe;
  }, [pinnedProjectId]);

  const handleManualReload = () => {
    if (iframeRef.current) {
      try {
        iframeRef.current.contentWindow?.location?.reload();
      } catch {
        // Cross-origin fallback: re-assigning src reloads without destroying DOM node
        const currentSrc = iframeRef.current.src;
        iframeRef.current.src = currentSrc;
      }
    }
    setSrcDocRevision((revision) => revision + 1);
  };

  const handleCopyUrl = async () => {
    try {
      if (typeof window !== 'undefined') {
        await navigator.clipboard.writeText(window.location.href);
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
      }
    } catch (err) {
      console.warn('Copy failed:', err);
    }
  };

  const toggleBrowserFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await containerRef.current?.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch (err) {
      console.warn('Fullscreen error:', err);
    }
  };

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const srcDoc = useMemo(() => {
    if (!payload || payload.type !== 'standalone_code') return null;
    const { html, css, javascript } = payload;
    const trimmed = (html || '').trim();
    if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || trimmed.startsWith('<!doctype')) {
      return trimmed;
    }
    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Live Preview</title>
  ${PREVIEW_STORAGE_SHIM_SCRIPT}
  <style>
    ${css || ''}
  </style>
</head>
<body>
  ${html || ''}
  <script>
    try {
      ${javascript || ''}
    } catch (err) {
      console.error('[LivePreview]', err);
    }
  </script>
</body>
</html>
    `.trim();
  }, [payload]);

  const devServerUrl = useMemo(() => {
    if (payload?.type !== 'dev_server') return null;
    const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
    return isSafePreviewUrl(payload.url, hostOrigin) ? payload.url.trim() : null;
  }, [payload]);
  const devServerProvenance = useMemo(() => {
    if (!devServerUrl) return null;
    const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
    return evaluatePreviewProvenance(devServerUrl, verifiedOrigins, hostOrigin);
  }, [devServerUrl, verifiedOrigins]);
  const devServerIframeAttrs = useMemo(
    () => (devServerProvenance?.allowed ? getPreviewIframeAttributes(devServerProvenance) : null),
    [devServerProvenance],
  );
  const devServerPort = payload?.type === 'dev_server' ? payload.port : null;

  return (
    <div
      ref={containerRef}
      className="flex h-screen w-screen flex-col overflow-hidden bg-[#121110] text-[#faf9f5]"
    >
      {/* Top Browser Bar */}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-[#2d2b27] bg-[#1a1917] px-3">
        {/* Left: Branding & Status */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 rounded-md bg-[#252320] px-2 py-1 text-xs">
            <span
              className={`h-2 w-2 rounded-full ${
                isConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
              }`}
            />
            <span className="font-semibold text-xs tracking-tight text-white">
              GB Coder Live
            </span>
          </div>

          {devServerPort && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-400 border border-emerald-500/20">
              <Radio className="h-3 w-3" />
              Port {devServerPort}
            </span>
          )}

          {pinnedProjectId && (
            <span
              data-testid="popout-pinned-badge"
              className="hidden sm:inline-flex items-center rounded bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-300 border border-sky-500/20"
            >
              Pinned
            </span>
          )}

          {!isConnected && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-400 border border-amber-500/20">
              IDE Disconnected
            </span>
          )}
        </div>

        {/* Center: Address Bar */}
        <div className="mx-2 flex max-w-xl flex-1 items-center rounded-lg border border-[#3a3631] bg-[#121110] px-3 py-1 text-xs text-[#b8b5ad]">
          <span className="truncate font-mono text-[11px]">
            {devServerUrl || (payload ? 'in-memory://app-preview' : 'connecting...')}
          </span>
        </div>

        {/* Right: Controls & Viewport presets */}
        <div className="flex items-center gap-1">
          {/* Device Size Toggles */}
          <div className="hidden md:flex items-center rounded-md bg-[#252320] p-0.5 border border-[#3a3631]">
            <button
              onClick={() => setDeviceWidth('100%')}
              title="Responsive 100%"
              className={`rounded p-1 text-xs transition-colors ${
                deviceWidth === '100%'
                  ? 'bg-accent text-white'
                  : 'text-[#8e8b82] hover:text-white'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setDeviceWidth('1440px')}
              title="Desktop (1440px)"
              className={`rounded p-1 text-xs transition-colors ${
                deviceWidth === '1440px'
                  ? 'bg-accent text-white'
                  : 'text-[#8e8b82] hover:text-white'
              }`}
            >
              <Laptop className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setDeviceWidth('768px')}
              title="Tablet (768px)"
              className={`rounded p-1 text-xs transition-colors ${
                deviceWidth === '768px'
                  ? 'bg-accent text-white'
                  : 'text-[#8e8b82] hover:text-white'
              }`}
            >
              <Tablet className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setDeviceWidth('375px')}
              title="Mobile (375px)"
              className={`rounded p-1 text-xs transition-colors ${
                deviceWidth === '375px'
                  ? 'bg-accent text-white'
                  : 'text-[#8e8b82] hover:text-white'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Reload Button */}
          <button
            onClick={handleManualReload}
            title="Reload Preview"
            data-testid="popout-reload-btn"
            className="rounded-md p-1.5 text-[#b8b5ad] hover:bg-[#252320] hover:text-white transition-colors"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          {/* Copy Preview URL Button */}
          <button
            onClick={handleCopyUrl}
            title={copied ? 'Copied Preview URL!' : 'Copy Preview URL'}
            data-testid="popout-copy-url-btn"
            className="rounded-md p-1.5 text-[#b8b5ad] hover:bg-[#252320] hover:text-white transition-colors"
          >
            {copied ? (
              <Check className="h-4 w-4 text-emerald-400" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>

          {/* Fullscreen Toggle */}
          <button
            onClick={toggleBrowserFullscreen}
            title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
            data-testid="popout-fullscreen-btn"
            className="rounded-md p-1.5 text-[#b8b5ad] hover:bg-[#252320] hover:text-white transition-colors"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4 text-accent" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      {/* Main Preview Container */}
      <main className="relative flex flex-1 items-center justify-center overflow-auto bg-[#0a0a09] p-0">
        {devServerUrl && devServerProvenance?.allowed && devServerIframeAttrs ? (
          <div
            style={{ width: deviceWidth }}
            className="h-full max-h-full transition-all duration-200 flex flex-col shadow-2xl bg-white"
          >
            <iframe
              key={devServerIframeAttrs.key}
              ref={iframeRef}
              src={devServerUrl}
              title="Live Dev Server"
              className="h-full w-full border-0 bg-white"
              allow={devServerIframeAttrs.allow}
              sandbox={devServerIframeAttrs.sandbox}
              data-testid="popout-preview-iframe"
            />
          </div>
        ) : devServerUrl && devServerProvenance && !devServerProvenance.allowed ? (
          <div
            data-testid="popout-unverified-notice"
            className="flex flex-col items-center justify-center p-8 text-center text-[#8e8b82]"
          >
            <div className="h-10 w-10 rounded-full bg-[#1a1917] flex items-center justify-center mb-4 border border-[#2d2b27]">
              <Radio className="h-5 w-5 text-amber-400" />
            </div>
            <h2 className="text-base font-semibold text-white">
              Waiting for IDE Origin Verification...
            </h2>
            <p className="mt-1 text-xs max-w-sm leading-relaxed text-[#8e8b82]">
              {devServerProvenance.reason || 'This preview URL cannot be elevated until the owning GB Coder IDE tab confirms it.'}
            </p>
            <p className="mt-3 text-[11px] max-w-xs text-[#6e6b62]">
              Keep the owning GB Coder project open in this browser so runtime provenance can be verified securely.
            </p>
          </div>
        ) : srcDoc ? (
          <div
            style={{ width: deviceWidth }}
            className="h-full max-h-full transition-all duration-200 flex flex-col shadow-2xl bg-white"
          >
            <iframe
              key={srcDocRevision}
              srcDoc={srcDoc}
              title="Live Standalone Preview"
              className="h-full w-full border-0 bg-white"
              sandbox="allow-scripts"
              data-testid="popout-srcdoc-iframe"
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center p-8 text-center text-[#8e8b82]">
            <div className="h-10 w-10 rounded-full bg-[#1a1917] flex items-center justify-center mb-4 border border-[#2d2b27] animate-pulse">
              <Radio className="h-5 w-5 text-accent" />
            </div>
            <h2 className="text-base font-semibold text-white">
              Waiting for Live Preview...
            </h2>
            <p className="mt-1 text-xs max-w-sm leading-relaxed text-[#8e8b82]">
              Start your dev server (e.g. <code className="text-accent">npm run dev</code>)
              in the GB Coder IDE terminal or make an edit to display your live preview here.
            </p>
            <p className="mt-3 text-[11px] max-w-xs text-[#6e6b62]">
              Live WebContainer preview is served dynamically by the active GB Coder IDE session in this browser.
            </p>
          </div>
        )}
      </main>
    </div>
  );
};

export default LivePreviewPopoutPage;

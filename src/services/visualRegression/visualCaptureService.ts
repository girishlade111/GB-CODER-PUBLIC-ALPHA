/**
 * Authorized Preview Capture & Safe Screenshot Import Service (Issue #163 / Phase 12).
 *
 * Privacy & sandbox invariants:
 * - Never weakens `sandbox="allow-scripts"` or adds `allow-same-origin`.
 * - Static opaque-origin iframes and cross-origin WebContainer previews cannot be
 *   read directly via DOM cloning; `iframeDirectReadAvailable` is always `false`.
 * - Live capture uses explicit user-authorized `getDisplayMedia` with Chromium
 *   Region Capture (`CropTarget.fromElement`) when supported.
 * - Never persists uncropped full-screen frames or silently captures another tab.
 * - Stops all capture tracks immediately on cancel, error, modal close, project
 *   switch, or guest session termination.
 * - Imported user-provided images (PNG/JPEG/WebP only; SVG/HTML blocked) are
 *   validated, decoded safely, and explicitly tagged `imported-image`.
 */
import {
  MAX_VISUAL_IMAGE_BYTES,
  MAX_VISUAL_IMAGE_DIMENSION,
  type VisualCaptureCapabilities,
  type VisualCaptureSource,
} from './visualRegressionTypes.ts';

export interface CapturedImageData {
  dataUrl: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  source: VisualCaptureSource;
  sha256: string;
  bytes: number;
  previewMode: 'static' | 'webcontainer' | 'native' | 'imported';
}

export interface CaptureOperationResult {
  ok: boolean;
  status: 'captured' | 'capture-denied' | 'capture-unavailable' | 'comparison-cancelled' | 'error';
  image?: CapturedImageData;
  error?: string;
}

interface CropTargetStatic {
  fromElement: (element: Element) => Promise<unknown>;
}

interface RestrictionTargetStatic {
  fromElement: (element: Element) => Promise<unknown>;
}

interface CaptureHandleInfo {
  origin?: string;
  handle?: string;
}

interface CroppableVideoTrack extends MediaStreamTrack {
  cropTo?: (target: unknown) => Promise<void>;
  restrictTo?: (target: unknown) => Promise<void>;
  getCaptureHandle?: () => CaptureHandleInfo | null;
}

interface MediaDevicesWithCaptureHandle extends MediaDevices {
  setCaptureHandleConfig?: (config: {
    handle?: string;
    exposeOrigin?: boolean;
    permittedOrigins?: string[];
  }) => void;
}

const ALLOWED_IMPORT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const activeStreams = new Set<MediaStream>();
let tabCaptureHandle: string | null = null;
let tabCaptureHandleConfigured = false;

function generateTabCaptureHandle(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `gbcoder-vr-${crypto.randomUUID()}`;
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return `gbcoder-vr-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    }
  } catch {
    // Fallback below
  }
  return `gbcoder-vr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Registers a per-document Capture Handle bound strictly to this origin so live
 * capture tracks can verify they belong to THIS exact GB Coder tab (not another
 * tab, even another open GB Coder tab).
 */
export function ensureTabCaptureHandle(): string | null {
  if (typeof window === 'undefined' || !window.isSecureContext) return null;
  const mediaDevices = navigator?.mediaDevices as MediaDevicesWithCaptureHandle | undefined;
  if (!mediaDevices || typeof mediaDevices.setCaptureHandleConfig !== 'function') return null;

  if (!tabCaptureHandle) {
    tabCaptureHandle = generateTabCaptureHandle();
  }
  if (!tabCaptureHandleConfigured) {
    try {
      mediaDevices.setCaptureHandleConfig({
        handle: tabCaptureHandle,
        exposeOrigin: true,
        permittedOrigins: [window.location.origin],
      });
      tabCaptureHandleConfigured = true;
    } catch {
      return null;
    }
  }
  return tabCaptureHandle;
}

function getBrowserCaptureTrackPrototype(): { cropTo?: unknown; restrictTo?: unknown } | undefined {
  const g = globalThis as {
    BrowserCaptureMediaStreamTrack?: { prototype?: { cropTo?: unknown; restrictTo?: unknown } };
    MediaStreamTrack?: { prototype?: { cropTo?: unknown; restrictTo?: unknown } };
  };
  return g.BrowserCaptureMediaStreamTrack?.prototype ?? g.MediaStreamTrack?.prototype;
}

export function detectVisualCaptureCapabilities(): VisualCaptureCapabilities {
  const secureContext =
    typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  const hasDisplayMedia =
    secureContext &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  const trackProto = getBrowserCaptureTrackPrototype();
  const hasCropTo = typeof trackProto?.cropTo === 'function';
  const hasRestrictTo = typeof trackProto?.restrictTo === 'function';

  const cropTarget = (globalThis as { CropTarget?: CropTargetStatic }).CropTarget;
  const restrictionTarget = (globalThis as { RestrictionTarget?: RestrictionTargetStatic })
    .RestrictionTarget;

  const hasRegionCapture =
    hasDisplayMedia &&
    Boolean(cropTarget && typeof cropTarget.fromElement === 'function') &&
    hasCropTo;
  const hasElementCapture =
    hasDisplayMedia &&
    Boolean(restrictionTarget && typeof restrictionTarget.fromElement === 'function') &&
    hasRestrictTo;

  const hasCaptureHandle =
    secureContext &&
    typeof navigator !== 'undefined' &&
    typeof (navigator.mediaDevices as MediaDevicesWithCaptureHandle | undefined)
      ?.setCaptureHandleConfig === 'function' &&
    typeof (
      globalThis as { MediaStreamTrack?: { prototype?: { getCaptureHandle?: unknown } } }
    ).MediaStreamTrack?.prototype?.getCaptureHandle === 'function';

  const safeLiveCaptureAvailable = hasElementCapture || hasRegionCapture;

  let platformNote: string;
  if (!secureContext) {
    platformNote =
      'Live screen capture requires a secure context (HTTPS or localhost). You can still import real PNG/JPEG/WebP screenshots to compare.';
  } else if (!hasDisplayMedia) {
    platformNote =
      'This browser does not expose screen capture (getDisplayMedia). You can still import real PNG/JPEG/WebP screenshots to compare.';
  } else if (!safeLiveCaptureAvailable) {
    platformNote =
      'Live preview capture is disabled in this browser because preview-only current-tab isolation (Element Capture or Region Capture) is unavailable. Import real PNG/JPEG/WebP screenshots instead.';
  } else if (hasElementCapture) {
    platformNote =
      'User-authorized current-tab capture with Element Capture (RestrictionTarget) and Region Capture fallback is available. Only the preview subtree is captured, excluding overlays and unrelated tabs; direct opaque iframe DOM read remains disabled for security.';
  } else {
    platformNote =
      'User-authorized current-tab capture with Region Capture (CropTarget) is available. Only this tab preview region is captured; unverified tab-crop fallbacks are disabled so unrelated tabs are never stored.';
  }

  return {
    secureContext,
    displayMediaAvailable: hasDisplayMedia,
    elementCaptureAvailable: hasElementCapture,
    regionCaptureAvailable: hasRegionCapture,
    captureHandleAvailable: hasCaptureHandle,
    safeLiveCaptureAvailable,
    iframeDirectReadAvailable: false,
    platformNote,
  };
}

export function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {
    // Best-effort cleanup
  } finally {
    activeStreams.delete(stream);
  }
}

export function stopAllActiveVisualCaptureStreams(): void {
  for (const stream of Array.from(activeStreams)) {
    stopStreamTracks(stream);
  }
}

export async function sha256HexOfString(value: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic non-crypto fallback for restricted environments
  let h1 = 0xdeadbeef ^ value.length;
  let h2 = 0x41c6ce57 ^ value.length;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return 0;
  const payload = dataUrl.slice(comma + 1);
  if (dataUrl.slice(0, comma).includes(';base64')) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  }
  return new TextEncoder().encode(decodeURIComponent(payload)).length;
}

function sniffImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (bytes.length >= 8) {
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'image/png';
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

async function waitForVideoFrame(video: HTMLVideoElement, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('aborted');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new Error('aborted'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const rvf = (video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => void;
    }).requestVideoFrameCallback;
    if (typeof rvf === 'function') {
      rvf.call(video, () => {
        cleanup();
        resolve();
      });
    } else {
      window.setTimeout(() => {
        cleanup();
        resolve();
      }, 150);
    }
  });
}

async function waitForAnimationFrames(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => resolve());
      } else {
        window.setTimeout(resolve, 16);
      }
    });
  }
}

function verifyTrackIdentity(
  track: CroppableVideoTrack,
  expectedHandle: string | null,
): { ok: boolean; error?: string } {
  if (track.readyState !== 'live') {
    return { ok: false, error: 'Capture track is no longer live.' };
  }
  const settings = track.getSettings?.() as { displaySurface?: string } | undefined;
  if (settings?.displaySurface && settings.displaySurface !== 'browser') {
    return {
      ok: false,
      error:
        'Capture rejected: please select this GB Coder browser tab (not a full screen or other window) so unrelated content is never captured.',
    };
  }
  if (expectedHandle && typeof track.getCaptureHandle === 'function') {
    const handle = track.getCaptureHandle();
    const expectedOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    if (handle && (handle.handle !== expectedHandle || handle.origin !== expectedOrigin)) {
      return {
        ok: false,
        error:
          'Capture rejected: the selected browser tab does not match this GB Coder tab.',
      };
    }
  }
  return { ok: true };
}

async function grabPreviewFrameFromStream(
  stream: MediaStream,
  track: CroppableVideoTrack,
  previewElement: HTMLElement,
  source: 'display-media-element' | 'display-media-region',
  viewportWidth: number,
  viewportHeight: number,
  previewMode: 'static' | 'webcontainer' | 'native',
  expectedHandle: string | null,
  signal?: AbortSignal,
  onBeforeGrabFrame?: () => void,
  onAfterGrabFrame?: () => void,
): Promise<CaptureOperationResult> {
  if (!previewElement.isConnected) {
    return {
      ok: false,
      status: 'capture-unavailable',
      error: 'Preview element was removed before frame capture completed.',
    };
  }
  const rectBefore = previewElement.getBoundingClientRect();
  if (rectBefore.width < 10 || rectBefore.height < 10) {
    return {
      ok: false,
      status: 'error',
      error: 'Preview container is not visible or too small to capture safely.',
    };
  }

  const preCheck = verifyTrackIdentity(track, expectedHandle);
  if (!preCheck.ok) {
    return { ok: false, status: 'capture-denied', error: preCheck.error };
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  let overlayHookActive = false;

  try {
    if (onBeforeGrabFrame) {
      onBeforeGrabFrame();
      overlayHookActive = true;
      await waitForAnimationFrames(2);
    }

    await video.play();
    await waitForVideoFrame(video, signal);

    if (signal?.aborted) {
      return { ok: false, status: 'comparison-cancelled', error: 'Capture cancelled.' };
    }

    const postCheck = verifyTrackIdentity(track, expectedHandle);
    if (!postCheck.ok) {
      return { ok: false, status: 'capture-denied', error: postCheck.error };
    }

    if (!previewElement.isConnected) {
      return {
        ok: false,
        status: 'capture-unavailable',
        error: 'Preview element was removed during capture.',
      };
    }

    const rectAfter = previewElement.getBoundingClientRect();
    if (
      Math.abs(rectAfter.width - rectBefore.width) > 2 ||
      Math.abs(rectAfter.height - rectBefore.height) > 2
    ) {
      return {
        ok: false,
        status: 'error',
        error: 'Preview container resized during capture. Retry once layout settles.',
      };
    }

    const vidW = video.videoWidth;
    const vidH = video.videoHeight;
    if (!vidW || !vidH) {
      return { ok: false, status: 'error', error: 'Capture stream produced empty video dimensions.' };
    }

    // Enforce max dimension ceiling
    if (vidW > MAX_VISUAL_IMAGE_DIMENSION || vidH > MAX_VISUAL_IMAGE_DIMENSION) {
      return {
        ok: false,
        status: 'error',
        error: `Captured preview region (${vidW}x${vidH} px) exceeds the ${MAX_VISUAL_IMAGE_DIMENSION} px limit.`,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = vidW;
    canvas.height = vidH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { ok: false, status: 'error', error: 'Canvas 2D context unavailable.' };
    }
    ctx.drawImage(video, 0, 0, vidW, vidH, 0, 0, vidW, vidH);

    const dataUrl = canvas.toDataURL('image/png');
    const bytes = estimateDataUrlBytes(dataUrl);
    if (bytes > MAX_VISUAL_IMAGE_BYTES) {
      return {
        ok: false,
        status: 'error',
        error: `Captured image (${Math.round(bytes / 1024)} KiB) exceeds the ${Math.round(MAX_VISUAL_IMAGE_BYTES / 1024)} KiB limit.`,
      };
    }

    const sha256 = await sha256HexOfString(dataUrl);
    return {
      ok: true,
      status: 'captured',
      image: {
        dataUrl,
        mimeType: 'image/png',
        width: vidW,
        height: vidH,
        viewportWidth,
        viewportHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        source,
        sha256,
        bytes,
        previewMode,
      },
    };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, status: 'comparison-cancelled', error: 'Capture cancelled.' };
    }
    return {
      ok: false,
      status: 'error',
      error: err instanceof Error ? err.message : 'Failed to extract preview frame.',
    };
  } finally {
    if (overlayHookActive && onAfterGrabFrame) {
      try {
        onAfterGrabFrame();
      } catch {
        // ignore restore errors
      }
    }
    try {
      video.pause();
      video.srcObject = null;
    } catch {
      // ignore
    }
  }
}

export interface LiveCaptureSession {
  source: 'display-media-element' | 'display-media-region';
  captureFrame: (
    previewElement: HTMLElement,
    viewportWidth: number,
    viewportHeight: number,
    previewMode: 'static' | 'webcontainer' | 'native',
    signal?: AbortSignal,
    hooks?: { onBeforeGrabFrame?: () => void; onAfterGrabFrame?: () => void },
  ) => Promise<CaptureOperationResult>;
  isActive: () => boolean;
  stop: () => void;
}

/**
 * Starts a user-authorized current-tab capture session scoped strictly to
 * `previewElement` using Element Capture (RestrictionTarget) or Region Capture
 * (CropTarget). Fails closed if current-tab identity or preview-only isolation
 * cannot be proven (unverified tab-crop fallback is disabled).
 */
export async function startAuthorizedCaptureSession(options: {
  previewElement: HTMLElement;
  onEnded?: (reason?: string) => void;
}): Promise<{
  ok: boolean;
  status: 'captured' | 'capture-denied' | 'capture-unavailable' | 'error';
  session?: LiveCaptureSession;
  error?: string;
}> {
  const caps = detectVisualCaptureCapabilities();
  if (!caps.safeLiveCaptureAvailable) {
    return {
      ok: false,
      status: 'capture-unavailable',
      error: caps.platformNote,
    };
  }

  if (!options.previewElement.isConnected) {
    return {
      ok: false,
      status: 'capture-unavailable',
      error: 'Live Preview element is not currently mounted. Open the Preview panel first.',
    };
  }
  const initialRect = options.previewElement.getBoundingClientRect();
  if (initialRect.width < 10 || initialRect.height < 10) {
    return {
      ok: false,
      status: 'error',
      error: 'Live Preview container is hidden or too small to capture safely.',
    };
  }

  const expectedHandle = ensureTabCaptureHandle();

  let stream: MediaStream;
  try {
    const constraints = {
      video: {
        displaySurface: 'browser',
        frameRate: { ideal: 1, max: 5 },
      },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
    } as MediaStreamConstraints;
    stream = await navigator.mediaDevices.getDisplayMedia(constraints);
  } catch (err) {
    const name = (err as { name?: string })?.name ?? '';
    if (name === 'NotAllowedError' || name === 'AbortError' || name === 'PermissionDeniedError') {
      return {
        ok: false,
        status: 'capture-denied',
        error: 'Screen capture permission was denied or cancelled by the user.',
      };
    }
    return {
      ok: false,
      status: 'error',
      error: err instanceof Error ? err.message : 'Unable to start screen capture.',
    };
  }

  activeStreams.add(stream);
  const track = stream.getVideoTracks()[0] as CroppableVideoTrack | undefined;
  if (!track) {
    stopStreamTracks(stream);
    return { ok: false, status: 'error', error: 'Capture stream contained no video track.' };
  }

  const initialIdentity = verifyTrackIdentity(track, expectedHandle);
  if (!initialIdentity.ok) {
    stopStreamTracks(stream);
    return {
      ok: false,
      status: 'capture-denied',
      error: initialIdentity.error,
    };
  }

  let source: 'display-media-element' | 'display-media-region' | null = null;
  const restrictionTarget = (globalThis as { RestrictionTarget?: RestrictionTargetStatic })
    .RestrictionTarget;
  const cropTarget = (globalThis as { CropTarget?: CropTargetStatic }).CropTarget;

  // Prefer Element Capture (RestrictionTarget): excludes occluding modals/overlays
  // and fails if the user selected any tab/window/monitor other than this tab.
  if (
    restrictionTarget &&
    typeof restrictionTarget.fromElement === 'function' &&
    typeof track.restrictTo === 'function'
  ) {
    try {
      const target = await restrictionTarget.fromElement(options.previewElement);
      await track.restrictTo(target);
      source = 'display-media-element';
    } catch {
      source = null;
    }
  }

  // Fallback to Region Capture (CropTarget): still enforces same-tab identity in
  // Chromium (rejects foreign tabs, windows, and monitors).
  if (
    !source &&
    cropTarget &&
    typeof cropTarget.fromElement === 'function' &&
    typeof track.cropTo === 'function'
  ) {
    try {
      const target = await cropTarget.fromElement(options.previewElement);
      await track.cropTo(target);
      source = 'display-media-region';
    } catch {
      source = null;
    }
  }

  // Fail closed: never fall back to unverified full-tab coordinate cropping.
  if (!source) {
    stopStreamTracks(stream);
    return {
      ok: false,
      status: 'capture-denied',
      error:
        'Capture rejected: could not prove preview-only ownership of this GB Coder tab. Select this exact tab (not another tab, window, or screen). Imported Image mode remains available.',
    };
  }

  let active = true;
  const terminate = (reason?: string) => {
    if (!active) return;
    active = false;
    track.removeEventListener('ended', handleEnded);
    track.removeEventListener('capturehandlechange', handleCaptureHandleChange);
    stopStreamTracks(stream);
    options.onEnded?.(reason);
  };
  const handleEnded = () => {
    terminate('Capture session ended by the browser or user.');
  };
  const handleCaptureHandleChange = () => {
    const check = verifyTrackIdentity(track, expectedHandle);
    if (!check.ok) {
      terminate(check.error ?? 'Capture surface changed away from this GB Coder tab.');
    }
  };
  track.addEventListener('ended', handleEnded, { once: true });
  track.addEventListener('capturehandlechange', handleCaptureHandleChange);

  const session: LiveCaptureSession = {
    source,
    isActive: () => active && track.readyState === 'live',
    stop: () => {
      if (!active) return;
      active = false;
      track.removeEventListener('ended', handleEnded);
      track.removeEventListener('capturehandlechange', handleCaptureHandleChange);
      stopStreamTracks(stream);
    },
    captureFrame: async (
      previewEl,
      viewportWidth,
      viewportHeight,
      previewMode,
      signal,
      hooks,
    ) => {
      if (!active || track.readyState !== 'live') {
        return {
          ok: false,
          status: 'capture-unavailable',
          error: 'Capture session has ended. Start a new capture to continue.',
        };
      }
      const res = await grabPreviewFrameFromStream(
        stream,
        track,
        previewEl,
        source,
        viewportWidth,
        viewportHeight,
        previewMode,
        expectedHandle,
        signal,
        hooks?.onBeforeGrabFrame,
        hooks?.onAfterGrabFrame,
      );
      if (res.status === 'capture-denied' && active) {
        terminate(res.error);
      }
      return res;
    },
  };

  return { ok: true, status: 'captured', session };
}

/**
 * One-shot user-authorized preview capture: always stops capture tracks immediately.
 */
export async function captureAuthorizedPreviewOnce(options: {
  previewElement: HTMLElement | null;
  viewportWidth: number;
  viewportHeight: number;
  previewMode: 'static' | 'webcontainer' | 'native';
  signal?: AbortSignal;
  onBeforeRegionGrab?: () => void;
  onAfterRegionGrab?: () => void;
}): Promise<CaptureOperationResult> {
  if (!options.previewElement) {
    return {
      ok: false,
      status: 'capture-unavailable',
      error: 'Live Preview element is not currently mounted. Open the Preview panel first.',
    };
  }
  const started = await startAuthorizedCaptureSession({ previewElement: options.previewElement });
  if (!started.ok || !started.session) {
    return {
      ok: false,
      status: started.status === 'captured' ? 'error' : started.status,
      error: started.error,
    };
  }
  try {
    const needsHideOverlay = started.session.source === 'display-media-region';
    return await started.session.captureFrame(
      options.previewElement,
      options.viewportWidth,
      options.viewportHeight,
      options.previewMode,
      options.signal,
      needsHideOverlay
        ? {
            onBeforeGrabFrame: options.onBeforeRegionGrab,
            onAfterGrabFrame: options.onAfterRegionGrab,
          }
        : undefined,
    );
  } finally {
    started.session.stop();
  }
}

/**
 * Safely validates and decodes a user-provided real screenshot image file
 * (PNG, JPEG, or WebP only). Rejects SVG/HTML and oversized files.
 */
export async function decodeAndValidateImportedImage(
  file: File,
  viewportWidth: number,
  viewportHeight: number,
): Promise<CaptureOperationResult> {
  if (!file) {
    return { ok: false, status: 'error', error: 'No screenshot file selected.' };
  }
  if (!ALLOWED_IMPORT_MIMES.has(file.type)) {
    return {
      ok: false,
      status: 'error',
      error: 'Only PNG, JPEG, or WebP screenshot images are allowed (SVG and HTML are blocked).',
    };
  }
  if (file.size <= 0 || file.size > MAX_VISUAL_IMAGE_BYTES) {
    return {
      ok: false,
      status: 'error',
      error: `Image file size must be between 1 byte and ${Math.round(MAX_VISUAL_IMAGE_BYTES / 1024)} KiB.`,
    };
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    return { ok: false, status: 'error', error: 'Failed to read selected image file.' };
  }

  const sniffed = sniffImageMime(new Uint8Array(buffer));
  if (!sniffed) {
    return {
      ok: false,
      status: 'error',
      error: 'File contents do not match a valid PNG, JPEG, or WebP image header.',
    };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    const safeBlob = new Blob([buffer], { type: sniffed });
    bitmap = await createImageBitmap(safeBlob);
    const width = bitmap.width;
    const height = bitmap.height;
    if (
      width <= 0 ||
      height <= 0 ||
      width > MAX_VISUAL_IMAGE_DIMENSION ||
      height > MAX_VISUAL_IMAGE_DIMENSION
    ) {
      return {
        ok: false,
        status: 'error',
        error: `Image dimensions (${width}x${height} px) exceed the ${MAX_VISUAL_IMAGE_DIMENSION} px limit.`,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { ok: false, status: 'error', error: 'Canvas 2D context unavailable.' };
    }
    ctx.drawImage(bitmap, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    const bytes = estimateDataUrlBytes(dataUrl);
    if (bytes > MAX_VISUAL_IMAGE_BYTES) {
      return {
        ok: false,
        status: 'error',
        error: `Decoded PNG (${Math.round(bytes / 1024)} KiB) exceeds the ${Math.round(MAX_VISUAL_IMAGE_BYTES / 1024)} KiB limit.`,
      };
    }
    const sha256 = await sha256HexOfString(dataUrl);

    return {
      ok: true,
      status: 'captured',
      image: {
        dataUrl,
        mimeType: 'image/png',
        width,
        height,
        viewportWidth,
        viewportHeight,
        devicePixelRatio: 1,
        source: 'imported-image',
        sha256,
        bytes,
        previewMode: 'imported',
      },
    };
  } catch {
    return {
      ok: false,
      status: 'error',
      error: 'Unable to decode image file. The file may be corrupted or truncated.',
    };
  } finally {
    bitmap?.close();
  }
}

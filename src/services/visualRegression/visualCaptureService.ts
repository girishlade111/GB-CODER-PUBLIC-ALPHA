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

interface CroppableVideoTrack extends MediaStreamTrack {
  cropTo?: (target: unknown) => Promise<void>;
}

const ALLOWED_IMPORT_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const activeStreams = new Set<MediaStream>();

export function detectVisualCaptureCapabilities(): VisualCaptureCapabilities {
  const hasDisplayMedia =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const cropTarget = (globalThis as { CropTarget?: CropTargetStatic }).CropTarget;
  const hasRegionCapture =
    hasDisplayMedia && Boolean(cropTarget && typeof cropTarget.fromElement === 'function');

  let platformNote: string;
  if (!hasDisplayMedia) {
    platformNote =
      'This browser does not expose screen capture (getDisplayMedia). You can still import real PNG/JPEG/WebP screenshots to compare.';
  } else if (hasRegionCapture) {
    platformNote =
      'User-authorized tab capture with Region Capture (CropTarget) is available. Only the preview container is captured; direct opaque iframe DOM read remains disabled for security.';
  } else {
    platformNote =
      'User-authorized browser-tab capture is available without Region Capture. Full-screen or other-window captures are rejected so unrelated content is never stored.';
  }

  return {
    displayMediaAvailable: hasDisplayMedia,
    regionCaptureAvailable: hasRegionCapture,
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

async function grabPreviewFrameFromStream(
  stream: MediaStream,
  previewElement: HTMLElement,
  source: 'display-media-region' | 'display-media-cropped',
  viewportWidth: number,
  viewportHeight: number,
  previewMode: 'static' | 'webcontainer' | 'native',
  signal?: AbortSignal,
): Promise<CaptureOperationResult> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;

  try {
    await video.play();
    await waitForVideoFrame(video, signal);

    if (signal?.aborted) {
      return { ok: false, status: 'comparison-cancelled', error: 'Capture cancelled.' };
    }

    const vidW = video.videoWidth;
    const vidH = video.videoHeight;
    if (!vidW || !vidH) {
      return { ok: false, status: 'error', error: 'Capture stream produced empty video dimensions.' };
    }

    let sx = 0;
    let sy = 0;
    let sw = vidW;
    let sh = vidH;

    if (source === 'display-media-cropped') {
      const rect = previewElement.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) {
        return {
          ok: false,
          status: 'error',
          error: 'Preview container is not visible or too small to crop safely.',
        };
      }
      const scaleX = vidW / Math.max(1, window.innerWidth);
      const scaleY = vidH / Math.max(1, window.innerHeight);
      sx = Math.max(0, Math.round(rect.left * scaleX));
      sy = Math.max(0, Math.round(rect.top * scaleY));
      sw = Math.min(vidW - sx, Math.max(1, Math.round(rect.width * scaleX)));
      sh = Math.min(vidH - sy, Math.max(1, Math.round(rect.height * scaleY)));
    }

    // Enforce max dimension ceiling
    const outW = Math.min(MAX_VISUAL_IMAGE_DIMENSION, sw);
    const outH = Math.min(MAX_VISUAL_IMAGE_DIMENSION, sh);
    if (outW !== sw || outH !== sh) {
      return {
        ok: false,
        status: 'error',
        error: `Captured preview region (${sw}x${sh} px) exceeds the ${MAX_VISUAL_IMAGE_DIMENSION} px limit.`,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { ok: false, status: 'error', error: 'Canvas 2D context unavailable.' };
    }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);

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
        width: outW,
        height: outH,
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
    try {
      video.pause();
      video.srcObject = null;
    } catch {
      // ignore
    }
  }
}

export interface LiveCaptureSession {
  source: 'display-media-region' | 'display-media-cropped';
  captureFrame: (
    previewElement: HTMLElement,
    viewportWidth: number,
    viewportHeight: number,
    previewMode: 'static' | 'webcontainer' | 'native',
    signal?: AbortSignal,
  ) => Promise<CaptureOperationResult>;
  isActive: () => boolean;
  stop: () => void;
}

/**
 * Starts a user-authorized tab capture session scoped to `previewElement`.
 * Rejects full-monitor/other-window captures when Region Capture is unavailable.
 */
export async function startAuthorizedCaptureSession(options: {
  previewElement: HTMLElement;
  onEnded?: () => void;
}): Promise<{
  ok: boolean;
  status: 'captured' | 'capture-denied' | 'capture-unavailable' | 'error';
  session?: LiveCaptureSession;
  error?: string;
}> {
  const caps = detectVisualCaptureCapabilities();
  if (!caps.displayMediaAvailable) {
    return {
      ok: false,
      status: 'capture-unavailable',
      error: caps.platformNote,
    };
  }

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

  let source: 'display-media-region' | 'display-media-cropped' = 'display-media-cropped';
  const cropTarget = (globalThis as { CropTarget?: CropTargetStatic }).CropTarget;

  if (cropTarget && typeof cropTarget.fromElement === 'function' && typeof track.cropTo === 'function') {
    try {
      const target = await cropTarget.fromElement(options.previewElement);
      await track.cropTo(target);
      source = 'display-media-region';
    } catch {
      // Fall back to strict tab-only bounding-rect crop if browser rejects cropTo
      source = 'display-media-cropped';
    }
  }

  if (source === 'display-media-cropped') {
    const settings = track.getSettings?.() as { displaySurface?: string } | undefined;
    if (settings?.displaySurface && settings.displaySurface !== 'browser') {
      stopStreamTracks(stream);
      return {
        ok: false,
        status: 'capture-denied',
        error:
          'Capture rejected: please select this browser tab (not a full screen or other window) so unrelated content is never captured.',
      };
    }
  }

  let active = true;
  const handleEnded = () => {
    if (!active) return;
    active = false;
    activeStreams.delete(stream);
    options.onEnded?.();
  };
  track.addEventListener('ended', handleEnded, { once: true });

  const session: LiveCaptureSession = {
    source,
    isActive: () => active && track.readyState === 'live',
    stop: () => {
      if (!active) return;
      active = false;
      track.removeEventListener('ended', handleEnded);
      stopStreamTracks(stream);
    },
    captureFrame: async (previewEl, viewportWidth, viewportHeight, previewMode, signal) => {
      if (!active || track.readyState !== 'live') {
        return {
          ok: false,
          status: 'capture-unavailable',
          error: 'Capture session has ended. Start a new capture to continue.',
        };
      }
      return grabPreviewFrameFromStream(
        stream,
        previewEl,
        source,
        viewportWidth,
        viewportHeight,
        previewMode,
        signal,
      );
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
    return await started.session.captureFrame(
      options.previewElement,
      options.viewportWidth,
      options.viewportHeight,
      options.previewMode,
      options.signal,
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

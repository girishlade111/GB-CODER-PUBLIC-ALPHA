/**
 * Browser image comparison orchestrator (Issue #163 / Phase 12).
 *
 * Uses the lazy off-main-thread Web Worker (`visualRegressionWorker.ts`) when
 * available, with clean cancellation, termination, and deterministic fallback
 * to the exact same `compareRgbaBuffers()` pure engine.
 */
import { compareRgbaBuffers, type CompareRgbaOutput } from './visualComparisonCore.ts';
import type { VisualWorkerRequest, VisualWorkerResponse } from './visualRegressionWorker.ts';
import { estimateDataUrlBytes, sha256HexOfString } from './visualCaptureService.ts';

let activeWorker: Worker | null = null;
let workerCounter = 0;

export function terminateVisualComparisonWorker(): void {
  if (activeWorker) {
    try {
      activeWorker.terminate();
    } catch {
      // ignore
    }
    activeWorker = null;
  }
}

function dataUrlToSafeBlob(dataUrl: string): Blob {
  const [header, payload] = dataUrl.split(',');
  const mime = header?.match(/:(.*?);/)?.[1] ?? 'image/png';
  if (header?.includes(';base64') && payload !== undefined) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(payload ?? '')], { type: mime });
}

async function decodeImageToRgba(dataUrl: string): Promise<{
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}> {
  const blob = dataUrlToSafeBlob(dataUrl);
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, rgba: imgData.data };
  } finally {
    bitmap.close();
  }
}

function rgbaToPngDataUrl(width: number, height: number, rgba: Uint8ClampedArray): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

function runWorkerCompare(
  req: VisualWorkerRequest,
  signal?: AbortSignal,
): Promise<Omit<CompareRgbaOutput, 'diffRgba'> & { diffRgba: Uint8ClampedArray | null }> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker =
        activeWorker ??
        new Worker(new URL('./visualRegressionWorker.ts', import.meta.url), { type: 'module' });
      activeWorker = worker;
    } catch (err) {
      reject(err);
      return;
    }

    const onAbort = () => {
      cleanup();
      terminateVisualComparisonWorker();
      resolve({
        status: 'comparison-cancelled',
        comparedPixels: 0,
        differingPixels: 0,
        diffPercent: 0,
        pixelTolerance: req.pixelTolerance,
        allowedDiffPercent: req.allowedDiffPercent,
        maxChannelDelta: 0,
        baselineWidth: req.baselineWidth,
        baselineHeight: req.baselineHeight,
        currentWidth: req.currentWidth,
        currentHeight: req.currentHeight,
        algorithm: 'premultiplied-rgba-chebyshev-v1',
        diffRgba: null,
        message: 'Comparison cancelled by user.',
      });
    };

    const onMessage = (event: MessageEvent<VisualWorkerResponse>) => {
      if (event.data?.requestId !== req.requestId) return;
      cleanup();
      const { diffBuffer, ...rest } = event.data.result;
      resolve({
        ...rest,
        diffRgba: diffBuffer ? new Uint8ClampedArray(diffBuffer) : null,
      });
    };

    const onError = (err: ErrorEvent) => {
      cleanup();
      terminateVisualComparisonWorker();
      reject(new Error(err.message || 'Visual comparison worker failed.'));
    };

    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.postMessage(req, [req.baselineBuffer, req.currentBuffer]);
  });
}

export interface CompareDataUrlsResult extends Omit<CompareRgbaOutput, 'diffRgba'> {
  diffDataUrl: string | null;
  diffBytes: number;
  diffSha256: string | null;
  usedWorker: boolean;
}

export async function compareImageDataUrls(options: {
  baselineDataUrl: string;
  currentDataUrl: string;
  pixelTolerance: number;
  allowedDiffPercent: number;
  signal?: AbortSignal;
}): Promise<CompareDataUrlsResult> {
  if (options.signal?.aborted) {
    return {
      status: 'comparison-cancelled',
      comparedPixels: 0,
      differingPixels: 0,
      diffPercent: 0,
      pixelTolerance: options.pixelTolerance,
      allowedDiffPercent: options.allowedDiffPercent,
      maxChannelDelta: 0,
      baselineWidth: 0,
      baselineHeight: 0,
      currentWidth: 0,
      currentHeight: 0,
      algorithm: 'premultiplied-rgba-chebyshev-v1',
      diffDataUrl: null,
      diffBytes: 0,
      diffSha256: null,
      usedWorker: false,
      message: 'Comparison cancelled before starting.',
    };
  }

  let baseline: { width: number; height: number; rgba: Uint8ClampedArray };
  let current: { width: number; height: number; rgba: Uint8ClampedArray };
  try {
    [baseline, current] = await Promise.all([
      decodeImageToRgba(options.baselineDataUrl),
      decodeImageToRgba(options.currentDataUrl),
    ]);
  } catch {
    return {
      status: 'error',
      comparedPixels: 0,
      differingPixels: 0,
      diffPercent: 0,
      pixelTolerance: options.pixelTolerance,
      allowedDiffPercent: options.allowedDiffPercent,
      maxChannelDelta: 0,
      baselineWidth: 0,
      baselineHeight: 0,
      currentWidth: 0,
      currentHeight: 0,
      algorithm: 'premultiplied-rgba-chebyshev-v1',
      diffDataUrl: null,
      diffBytes: 0,
      diffSha256: null,
      usedWorker: false,
      message: 'Failed to decode baseline or current screenshot image data.',
    };
  }

  let output: Omit<CompareRgbaOutput, 'diffRgba'> & { diffRgba: Uint8ClampedArray | null };
  let usedWorker = false;

  if (typeof Worker !== 'undefined') {
    try {
      const requestId = `vr-${Date.now()}-${++workerCounter}`;
      const baseCopy = baseline.rgba.slice().buffer;
      const currCopy = current.rgba.slice().buffer;
      output = await runWorkerCompare(
        {
          requestId,
          baselineWidth: baseline.width,
          baselineHeight: baseline.height,
          baselineBuffer: baseCopy,
          currentWidth: current.width,
          currentHeight: current.height,
          currentBuffer: currCopy,
          pixelTolerance: options.pixelTolerance,
          allowedDiffPercent: options.allowedDiffPercent,
        },
        options.signal,
      );
      usedWorker = true;
    } catch {
      output = compareRgbaBuffers({
        baselineWidth: baseline.width,
        baselineHeight: baseline.height,
        baselineRgba: baseline.rgba,
        currentWidth: current.width,
        currentHeight: current.height,
        currentRgba: current.rgba,
        pixelTolerance: options.pixelTolerance,
        allowedDiffPercent: options.allowedDiffPercent,
        shouldCancel: () => Boolean(options.signal?.aborted),
      });
    }
  } else {
    output = compareRgbaBuffers({
      baselineWidth: baseline.width,
      baselineHeight: baseline.height,
      baselineRgba: baseline.rgba,
      currentWidth: current.width,
      currentHeight: current.height,
      currentRgba: current.rgba,
      pixelTolerance: options.pixelTolerance,
      allowedDiffPercent: options.allowedDiffPercent,
      shouldCancel: () => Boolean(options.signal?.aborted),
    });
  }

  const { diffRgba, ...meta } = output;
  if (!diffRgba || meta.baselineWidth <= 0 || meta.baselineHeight <= 0) {
    return {
      ...meta,
      diffDataUrl: null,
      diffBytes: 0,
      diffSha256: null,
      usedWorker,
    };
  }

  const diffDataUrl = rgbaToPngDataUrl(meta.baselineWidth, meta.baselineHeight, diffRgba);
  const diffBytes = estimateDataUrlBytes(diffDataUrl);
  const diffSha256 = await sha256HexOfString(diffDataUrl);
  return {
    ...meta,
    diffDataUrl,
    diffBytes,
    diffSha256,
    usedWorker,
  };
}

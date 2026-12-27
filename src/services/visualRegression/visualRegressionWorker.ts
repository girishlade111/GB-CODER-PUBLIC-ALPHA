/**
 * Dedicated off-main-thread Web Worker for deterministic pixel comparison
 * (Issue #163 / Phase 12).
 *
 * Uses transferable ArrayBuffers so large screenshot diffs never freeze the IDE.
 */
import { compareRgbaBuffers, type CompareRgbaOutput } from './visualComparisonCore.ts';

export interface VisualWorkerRequest {
  requestId: string;
  baselineWidth: number;
  baselineHeight: number;
  baselineBuffer: ArrayBuffer;
  currentWidth: number;
  currentHeight: number;
  currentBuffer: ArrayBuffer;
  pixelTolerance: number;
  allowedDiffPercent: number;
}

export interface VisualWorkerResponse {
  requestId: string;
  result: Omit<CompareRgbaOutput, 'diffRgba'> & { diffBuffer: ArrayBuffer | null };
}

self.onmessage = (event: MessageEvent<VisualWorkerRequest>) => {
  const req = event.data;
  const output = compareRgbaBuffers({
    baselineWidth: req.baselineWidth,
    baselineHeight: req.baselineHeight,
    baselineRgba: new Uint8ClampedArray(req.baselineBuffer),
    currentWidth: req.currentWidth,
    currentHeight: req.currentHeight,
    currentRgba: new Uint8ClampedArray(req.currentBuffer),
    pixelTolerance: req.pixelTolerance,
    allowedDiffPercent: req.allowedDiffPercent,
  });

  const { diffRgba, ...rest } = output;
  const diffBuffer: ArrayBuffer | null = diffRgba ? diffRgba.slice().buffer : null;
  const response: VisualWorkerResponse = {
    requestId: req.requestId,
    result: {
      ...rest,
      diffBuffer,
    },
  };

  if (diffBuffer) {
    (self as unknown as Worker).postMessage(response, [diffBuffer]);
  } else {
    (self as unknown as Worker).postMessage(response);
  }
};

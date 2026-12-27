/**
 * Pure deterministic RGBA pixel comparison engine (Issue #163 / Phase 12).
 *
 * Zero DOM or Worker dependencies so the exact production algorithm runs
 * identically inside `visualRegressionWorker.ts`, main-thread fallback, and
 * Node unit tests.
 *
 * Algorithm (`premultiplied-rgba-chebyshev-v1`):
 * - Checks exact image dimensions first; never silently rescales.
 * - Alpha handling: premultiplies RGB channels by `alpha / 255` so two fully
 *   transparent pixels with different hidden RGB bytes match (`delta = 0`).
 * - Per-pixel delta: `max(|r1a - r2a|, |g1a - g2a|, |b1a - b2a|, |a1 - a2|) / 255`.
 * - A pixel counts as differing when `delta > pixelTolerance`.
 * - `diffPercent = (differingPixels / comparedPixels) * 100` (4 decimal places).
 * - Outcome status:
 *   - `differingPixels === 0` -> `'match'`
 *   - `diffPercent <= allowedDiffPercent` -> `'difference-detected'`
 *   - `diffPercent > allowedDiffPercent` -> `'exceeds-tolerance'`
 * - Difference visualization:
 *   - Matching pixels: dimmed grayscale copy of baseline (`25%` luminance tint).
 *   - Differing pixels: opaque high-contrast crimson/red `(239, 68, 68, 255)`.
 */
import {
  COMPARISON_ALGORITHM_NAME,
  DEFAULT_ALLOWED_DIFF_PERCENT,
  DEFAULT_PIXEL_TOLERANCE,
  MAX_VISUAL_IMAGE_DIMENSION,
  type VisualResultStatus,
} from './visualRegressionTypes.ts';

export interface CompareRgbaInput {
  baselineWidth: number;
  baselineHeight: number;
  baselineRgba: Uint8ClampedArray;
  currentWidth: number;
  currentHeight: number;
  currentRgba: Uint8ClampedArray;
  pixelTolerance?: number;
  allowedDiffPercent?: number;
  shouldCancel?: () => boolean;
}

export interface CompareRgbaOutput {
  status: Extract<
    VisualResultStatus,
    'match' | 'difference-detected' | 'exceeds-tolerance' | 'incompatible-dimensions' | 'comparison-cancelled' | 'error'
  >;
  comparedPixels: number;
  differingPixels: number;
  diffPercent: number;
  pixelTolerance: number;
  allowedDiffPercent: number;
  maxChannelDelta: number;
  baselineWidth: number;
  baselineHeight: number;
  currentWidth: number;
  currentHeight: number;
  algorithm: typeof COMPARISON_ALGORITHM_NAME;
  diffRgba: Uint8ClampedArray | null;
  message?: string;
}

export function clampPixelTolerance(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_PIXEL_TOLERANCE;
  return Math.min(1, Math.max(0, num));
}

export function clampAllowedDiffPercent(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_ALLOWED_DIFF_PERCENT;
  return Math.min(100, Math.max(0, num));
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function compareRgbaBuffers(input: CompareRgbaInput): CompareRgbaOutput {
  const pixelTolerance = clampPixelTolerance(input.pixelTolerance);
  const allowedDiffPercent = clampAllowedDiffPercent(input.allowedDiffPercent);
  const {
    baselineWidth,
    baselineHeight,
    baselineRgba,
    currentWidth,
    currentHeight,
    currentRgba,
    shouldCancel,
  } = input;

  const baseMeta = {
    pixelTolerance,
    allowedDiffPercent,
    baselineWidth,
    baselineHeight,
    currentWidth,
    currentHeight,
    algorithm: COMPARISON_ALGORITHM_NAME,
  };

  if (
    baselineWidth <= 0 ||
    baselineHeight <= 0 ||
    currentWidth <= 0 ||
    currentHeight <= 0 ||
    baselineWidth > MAX_VISUAL_IMAGE_DIMENSION ||
    baselineHeight > MAX_VISUAL_IMAGE_DIMENSION ||
    currentWidth > MAX_VISUAL_IMAGE_DIMENSION ||
    currentHeight > MAX_VISUAL_IMAGE_DIMENSION
  ) {
    return {
      ...baseMeta,
      status: 'error',
      comparedPixels: 0,
      differingPixels: 0,
      diffPercent: 0,
      maxChannelDelta: 0,
      diffRgba: null,
      message: `Image dimensions are invalid or exceed ${MAX_VISUAL_IMAGE_DIMENSION} px limit.`,
    };
  }

  if (baselineWidth !== currentWidth || baselineHeight !== currentHeight) {
    return {
      ...baseMeta,
      status: 'incompatible-dimensions',
      comparedPixels: 0,
      differingPixels: 0,
      diffPercent: 0,
      maxChannelDelta: 0,
      diffRgba: null,
      message: `Incompatible dimensions: baseline is ${baselineWidth}x${baselineHeight} px while current capture is ${currentWidth}x${currentHeight} px. Recapture at the same pixel dimensions to compare.`,
    };
  }

  const expectedLength = baselineWidth * baselineHeight * 4;
  if (baselineRgba.length !== expectedLength || currentRgba.length !== expectedLength) {
    return {
      ...baseMeta,
      status: 'error',
      comparedPixels: 0,
      differingPixels: 0,
      diffPercent: 0,
      maxChannelDelta: 0,
      diffRgba: null,
      message: 'Pixel buffer length does not match reported image dimensions.',
    };
  }

  const comparedPixels = baselineWidth * baselineHeight;
  const diffRgba = new Uint8ClampedArray(expectedLength);
  let differingPixels = 0;
  let maxChannelDelta = 0;
  const cancelCheckInterval = 65536;

  for (let i = 0; i < expectedLength; i += 4) {
    if (shouldCancel && i > 0 && (i & (cancelCheckInterval - 1)) === 0 && shouldCancel()) {
      return {
        ...baseMeta,
        status: 'comparison-cancelled',
        comparedPixels: i / 4,
        differingPixels,
        diffPercent: 0,
        maxChannelDelta: round4(maxChannelDelta),
        diffRgba: null,
        message: 'Comparison cancelled before completion.',
      };
    }

    const r1 = baselineRgba[i];
    const g1 = baselineRgba[i + 1];
    const b1 = baselineRgba[i + 2];
    const a1 = baselineRgba[i + 3];

    const r2 = currentRgba[i];
    const g2 = currentRgba[i + 1];
    const b2 = currentRgba[i + 2];
    const a2 = currentRgba[i + 3];

    const f1 = a1 / 255;
    const f2 = a2 / 255;

    const dr = Math.abs(r1 * f1 - r2 * f2);
    const dg = Math.abs(g1 * f1 - g2 * f2);
    const db = Math.abs(b1 * f1 - b2 * f2);
    const da = Math.abs(a1 - a2);

    const delta = Math.max(dr, dg, db, da) / 255;
    if (delta > maxChannelDelta) maxChannelDelta = delta;

    if (delta > pixelTolerance) {
      differingPixels += 1;
      diffRgba[i] = 239;
      diffRgba[i + 1] = 68;
      diffRgba[i + 2] = 68;
      diffRgba[i + 3] = 255;
    } else {
      // Dimmed grayscale baseline so layout context remains visible.
      const lum = Math.round((0.299 * r1 + 0.587 * g1 + 0.114 * b1) * 0.35 + 24);
      diffRgba[i] = lum;
      diffRgba[i + 1] = lum;
      diffRgba[i + 2] = lum;
      diffRgba[i + 3] = Math.max(40, Math.round(a1 * 0.55));
    }
  }

  const diffPercent = comparedPixels > 0 ? round4((differingPixels / comparedPixels) * 100) : 0;
  const status: CompareRgbaOutput['status'] =
    differingPixels === 0
      ? 'match'
      : diffPercent <= allowedDiffPercent
        ? 'difference-detected'
        : 'exceeds-tolerance';

  return {
    ...baseMeta,
    status,
    comparedPixels,
    differingPixels,
    diffPercent,
    maxChannelDelta: round4(maxChannelDelta),
    diffRgba,
  };
}

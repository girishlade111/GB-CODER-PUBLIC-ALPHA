/**
 * Shared types, limits, and defaults for Phase 12:
 * - Issue #163: Automated Visual Regression (F-P12-01)
 * - Issue #71: Visual Regression Board (F-P12-02)
 */
import type { ResponsivePresetId, ViewportOrientation } from '../preview/responsivePreviewStore.ts';

export const VISUAL_REGRESSION_DB_NAME = 'gb-coder-visual-regression' as const;
export const VISUAL_REGRESSION_DB_VERSION = 1 as const;
export const VISUAL_SCENARIOS_STORE = 'scenarios' as const;
export const VISUAL_IMAGES_STORE = 'images' as const;
export const VISUAL_RESULTS_STORE = 'results' as const;
export const VISUAL_SETTINGS_KEY = 'gb-coder-visual-regression-settings-v1' as const;

export const MAX_VISUAL_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_VISUAL_IMAGE_DIMENSION = 3840;
export const MAX_SCENARIOS_PER_PROJECT = 30;
export const MAX_RESULTS_PER_SCENARIO = 10;

export const DEFAULT_PIXEL_TOLERANCE = 0.05; // 5% normalized channel delta
export const DEFAULT_ALLOWED_DIFF_PERCENT = 0.1; // 0.1% differing pixels allowed
export const DEFAULT_AUTO_COMPARE_DELAY_MS = 1200;

export const COMPARISON_ALGORITHM_NAME = 'premultiplied-rgba-chebyshev-v1' as const;

export type VisualCaptureSource =
  | 'display-media-element'
  | 'display-media-region'
  | 'display-media-cropped'
  | 'imported-image'
  | 'diff-engine';

export type VisualImageRole = 'baseline' | 'current' | 'diff';

export type VisualResultStatus =
  | 'no-baseline'
  | 'awaiting-capture'
  | 'capturing'
  | 'comparing'
  | 'match'
  | 'difference-detected'
  | 'exceeds-tolerance'
  | 'incompatible-dimensions'
  | 'capture-denied'
  | 'capture-unavailable'
  | 'comparison-cancelled'
  | 'error'
  | 'approved';

export type VisualApprovalState = 'none' | 'pending' | 'approved' | 'rejected';

export interface VisualImageRecord {
  id: string;
  projectId: string;
  scenarioId: string;
  role: VisualImageRole;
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
  createdAt: number;
  previewMode?: 'static' | 'webcontainer' | 'native' | 'imported';
  label?: string;
}

export interface VisualScenarioRecord {
  id: string;
  projectId: string;
  name: string;
  viewportId: ResponsivePresetId;
  viewportLabel: string;
  viewportWidth: number;
  viewportHeight: number;
  orientation: ViewportOrientation;
  approvedBaselineId: string | null;
  currentCaptureId: string | null;
  latestResultId: string | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface VisualComparisonResultRecord {
  id: string;
  projectId: string;
  scenarioId: string;
  baselineId: string | null;
  baselineRevision: number;
  currentCaptureId: string | null;
  diffImageId: string | null;
  status: VisualResultStatus;
  approvalState: VisualApprovalState;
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
  message?: string;
  createdAt: number;
  approvedAt?: number;
}

export interface VisualRegressionSettings {
  autoCompareEnabled: boolean;
  debounceMs: number;
  pixelTolerance: number;
  allowedDiffPercent: number;
  maxResultsPerScenario: number;
  maxStoredImageBytes: number;
}

export const DEFAULT_VISUAL_SETTINGS: Readonly<VisualRegressionSettings> = {
  autoCompareEnabled: false,
  debounceMs: DEFAULT_AUTO_COMPARE_DELAY_MS,
  pixelTolerance: DEFAULT_PIXEL_TOLERANCE,
  allowedDiffPercent: DEFAULT_ALLOWED_DIFF_PERCENT,
  maxResultsPerScenario: MAX_RESULTS_PER_SCENARIO,
  maxStoredImageBytes: MAX_VISUAL_IMAGE_BYTES,
};

export interface VisualCaptureCapabilities {
  secureContext: boolean;
  displayMediaAvailable: boolean;
  elementCaptureAvailable: boolean;
  regionCaptureAvailable: boolean;
  captureHandleAvailable: boolean;
  safeLiveCaptureAvailable: boolean;
  iframeDirectReadAvailable: false;
  platformNote: string;
}

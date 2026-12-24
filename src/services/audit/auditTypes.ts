/**
 * Reusable structured model for Website Quality Auditor (Phase 08 / Issue #164).
 * Designed so future #73 Accessibility Walkthrough can reuse findings & rules.
 */

export type AuditCategory = 'seo' | 'accessibility' | 'performance' | 'html';
export type AuditSeverity = 'error' | 'warning' | 'info' | 'manual';
export type MeasurementClassification =
  | 'measured'
  | 'estimated'
  | 'heuristic'
  | 'manual-review'
  | 'unavailable';

export interface AuditSourceRef {
  path: string;
  line: number;
  column?: number;
  approximate?: boolean;
}

export interface AuditViewport {
  label: string;
  width: number;
  height: number;
  /** True when width/height were read directly from the audited iframe. */
  measured?: boolean;
  /** Optional preset label requested by the user when resizing is unsupported. */
  requestedLabel?: string;
}

export interface AuditFinding {
  id: string;
  ruleId: string;
  category: AuditCategory;
  severity: AuditSeverity;
  classification: MeasurementClassification;
  title: string;
  explanation: string;
  evidence: string;
  recommendation: string;
  selector?: string;
  sourceRef?: AuditSourceRef;
  projectId: string;
  runId: string;
  viewport?: AuditViewport;
}

export interface AuditPerformanceMetric {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  classification: MeasurementClassification;
  note?: string;
}

export type AuditExecutionMode = 'rendered-dom' | 'source-only' | 'limited';

export interface AuditRunResult {
  runId: string;
  projectId: string;
  projectName: string;
  timestamp: number;
  categories: AuditCategory[];
  mode: AuditExecutionMode;
  viewport: AuditViewport;
  findings: AuditFinding[];
  metrics: AuditPerformanceMetric[];
  unavailableNotes: string[];
  manualReviewCount: number;
  truncated?: boolean;
}

export interface AuditComparison {
  resolved: AuditFinding[];
  persisted: AuditFinding[];
  newlyDetected: AuditFinding[];
  unverifiable: AuditFinding[];
}

export const ALL_AUDIT_CATEGORIES: readonly AuditCategory[] = [
  'seo',
  'accessibility',
  'performance',
  'html',
];

export const AUDIT_VIEWPORT_PRESETS: readonly AuditViewport[] = [
  { label: 'Desktop', width: 1440, height: 900 },
  { label: 'Tablet', width: 768, height: 1024 },
  { label: 'Mobile', width: 375, height: 812 },
];

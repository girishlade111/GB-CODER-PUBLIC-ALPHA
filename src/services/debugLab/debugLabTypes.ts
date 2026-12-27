/**
 * Shared Run Record, Error Timeline, Build Trail, Output Comparison,
 * Determinism, Input Variants & Generated Test types
 * (Fast-Track Batch 01: Issues #51, #122, #52, #53, #123, #126).
 */

export const DEBUG_LAB_DB_NAME = 'gb-coder-debug-lab' as const;
export const DEBUG_LAB_DB_VERSION = 1 as const;
export const DEBUG_LAB_MAX_RUNS = 40;
export const DEBUG_LAB_MAX_BUILDS = 30;
export const DEBUG_LAB_MAX_ERRORS = 120;
export const DEBUG_LAB_MAX_VARIANTS = 30;
export const DEBUG_LAB_MAX_TESTS = 30;
export const DEBUG_LAB_MAX_COMPARISONS = 30;
export const DEBUG_LAB_MAX_TEXT_BYTES = 32 * 1024; // 32 KiB per stored output/input

export type DebugRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';
export type DebugRunType = 'js-sandbox' | 'build' | 'preview' | 'native' | 'test';
export type ErrorTimelineSource =
  | 'preview'
  | 'runtime'
  | 'compiler'
  | 'terminal'
  | 'editor'
  | 'sandbox';
export type ErrorSeverity = 'error' | 'warning' | 'info';

export interface RunDiagnostic {
  id: string;
  source: ErrorTimelineSource;
  severity: ErrorSeverity;
  message: string;
  path?: string;
  line?: number;
  column?: number;
  code?: string | number;
}

export interface DeterminismConfig {
  enabled: boolean;
  /** Fixed ISO-8601 UTC timestamp applied ONLY inside isolated preview/sandbox runs. */
  fixedIsoDate: string;
  /** 32-bit integer or string seed hashed to Mulberry32 PRNG inside isolated runs only. */
  seed: string;
  updatedAt: number;
}

export const DEFAULT_DETERMINISM_CONFIG: Readonly<DeterminismConfig> = {
  enabled: false,
  fixedIsoDate: '2025-01-01T00:00:00.000Z',
  seed: 'gb-coder-seed-1',
  updatedAt: 0,
};

export interface RunRecord {
  runId: string;
  projectId: string;
  runtimeId: string;
  runType: DebugRunType;
  label: string;
  entryFile?: string;
  inputText: string;
  inputFormat: 'json' | 'text';
  stdout: string;
  stderr: string;
  output: string;
  exitCode: number | null;
  diagnostics: RunDiagnostic[];
  determinism?: {
    enabled: boolean;
    fixedIsoDate?: string;
    seed?: string;
  };
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  status: DebugRunStatus;
  cancelled: boolean;
  variantId?: string;
  parentRunId?: string;
}

export interface ErrorTimelineEntry {
  id: string;
  projectId: string;
  source: ErrorTimelineSource;
  runId: string;
  severity: ErrorSeverity;
  message: string;
  fingerprint: string;
  path?: string;
  line?: number;
  column?: number;
  code?: string | number;
  firstSeenAt: number;
  lastSeenAt: number;
  occurrenceCount: number;
  timestamps: number[];
}

export interface BuildTrailRecord {
  buildId: string;
  projectId: string;
  toolchainId: string;
  language: string;
  label: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  startedAt: number;
  completedAt: number;
  durationMs: number;
  errorCount: number;
  warningCount: number;
  diagnostics: RunDiagnostic[];
  summary: string;
}

export type OutputCompareMode = 'text' | 'json';
export type OutputCompareStatus =
  | 'match'
  | 'mismatch'
  | 'missing-output'
  | 'invalid-json'
  | 'run-failed';

export interface OutputDiffItem {
  kind: 'match' | 'mismatch' | 'added' | 'removed';
  location: string;
  expected?: string;
  actual?: string;
}

export interface OutputComparisonRecord {
  id: string;
  projectId: string;
  runId: string;
  mode: OutputCompareMode;
  status: OutputCompareStatus;
  expectedText: string;
  actualText: string;
  summary: string;
  diffs: OutputDiffItem[];
  redactedFields: string[];
  redactedValues: string[];
  createdAt: number;
}

export interface ExportedComparisonPayload {
  schemaVersion: 1;
  exportedAt: string;
  mode: OutputCompareMode;
  status: OutputCompareStatus;
  summary: string;
  expectedText: string;
  actualText: string;
  diffs: OutputDiffItem[];
  redactionApplied: {
    fields: string[];
    valueCount: number;
    autoSecretRedaction: true;
  };
}

export interface InputVariantRecord {
  id: string;
  projectId: string;
  sourceRunId: string;
  name: string;
  entryFile?: string;
  inputText: string;
  inputFormat: 'json' | 'text';
  lastRunId?: string;
  lastOutput?: string;
  lastStdout?: string;
  lastStderr?: string;
  lastExitCode?: number | null;
  lastStatus?: DebugRunStatus;
  lastDurationMs?: number;
  createdAt: number;
  updatedAt: number;
}

export type TestAssertionKind =
  | 'equals'
  | 'contains'
  | 'json-path-equals'
  | 'exit-code'
  | 'no-stderr';

export interface TestAssertion {
  id: string;
  kind: TestAssertionKind;
  path?: string;
  expected: string;
}

export interface TestAssertionOutcome {
  assertionId: string;
  kind: TestAssertionKind;
  path?: string;
  expected: string;
  actual: string;
  passed: boolean;
  reason?: string;
}

export interface GeneratedTestRunResult {
  runId: string;
  passed: boolean;
  executedAt: number;
  durationMs: number;
  exitCode: number | null;
  actualOutput: string;
  actualStderr: string;
  outcomes: TestAssertionOutcome[];
  error?: string;
}

export interface GeneratedTestRecord {
  id: string;
  projectId: string;
  sourceRunId: string;
  name: string;
  entryFile?: string;
  codeSnapshot?: string;
  inputText: string;
  inputFormat: 'json' | 'text';
  useDeterminism: boolean;
  determinism?: {
    enabled: boolean;
    fixedIsoDate: string;
    seed: string;
  };
  assertions: TestAssertion[];
  lastResult?: GeneratedTestRunResult;
  createdAt: number;
  updatedAt: number;
}

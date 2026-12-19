import type { ProjectFile } from '../../types/files';
import {
  EXECUTION_MODE,
  RuntimePolicyError,
  type RuntimePolicyErrorCode,
} from './executionPolicy';

/**
 * Universal Runtime Registry & Adapter Contracts (MR-01).
 *
 * Keeps engine, language, framework, compiler, database, and tooling
 * capabilities separated so future WASM runtimes and toolchains can be added
 * without redesigning the registry or contracts.
 *
 * Reuses MR-00's `RuntimePolicyError` hierarchy and browser-only constants.
 */

export const REGISTRY_SCHEMA_VERSION = '1.0.0' as const;

export type RuntimeCategory =
  | 'container'
  | 'wasm-vm'
  | 'language-runtime'
  | 'database'
  | 'data-tool';

export type RuntimeSupportLevel =
  | 'verified-full'
  | 'verified-partial'
  | 'experimental'
  | 'planned'
  | 'unsupported';

export type RuntimeAbi =
  | 'webcontainer'
  | 'wasi-preview1'
  | 'wasi-preview2'
  | 'emscripten'
  | 'wasm32-unknown'
  | 'wasm-bindgen'
  | 'js-interpreter'
  | 'custom';

export type RuntimeIsolationModel =
  | 'cross-origin-isolated-worker'
  | 'opaque-iframe-worker'
  | 'dedicated-worker'
  | 'main-thread-wasm'
  | 'none';

export type RuntimeErrorCode =
  | RuntimePolicyErrorCode
  | 'CAPABILITY_UNSUPPORTED'
  | 'ENGINE_NOT_IMPLEMENTED'
  | 'LICENSE_REVIEW_REQUIRED'
  | 'ENVIRONMENT_INVALID'
  | 'INVALID_DESCRIPTOR'
  | 'DUPLICATE_RUNTIME_ID'
  | 'SESSION_NOT_FOUND'
  | 'EXECUTION_FAILED'
  | 'EXECUTION_TIMEOUT'
  | 'EXECUTION_CANCELLED';

export interface RuntimeErrorDetails {
  code: RuntimeErrorCode;
  runtimeId?: string;
  operation?: string;
  recoverable: boolean;
  userAction?: string;
  cause?: unknown;
}

export class RuntimeError extends RuntimePolicyError {
  public readonly runtimeCode: RuntimeErrorCode;
  public readonly operation?: string;
  public readonly cause?: unknown;

  constructor(message: string, details: RuntimeErrorDetails) {
    super(message, {
      code: toPolicyErrorCode(details.code),
      runtimeId: details.runtimeId,
      recoverable: details.recoverable,
      userAction: details.userAction,
    });
    this.name = 'RuntimeError';
    this.runtimeCode = details.code;
    this.operation = details.operation;
    this.cause = details.cause;
  }
}

function toPolicyErrorCode(code: RuntimeErrorCode): RuntimePolicyErrorCode {
  switch (code) {
    case 'REMOTE_EXECUTION_DISABLED':
    case 'EXECUTION_DENIED_UNTRUSTED':
    case 'EXECUTION_DENIED_CONSENT_STALE':
    case 'EXECUTION_DENIED_UNAUTHORIZED_PATH':
    case 'UNSUPPORTED_RUNTIME':
    case 'RUNTIME_UNAVAILABLE':
    case 'SECRET_EXPOSURE_BLOCKED':
      return code;
    case 'CAPABILITY_UNSUPPORTED':
    case 'ENGINE_NOT_IMPLEMENTED':
    case 'INVALID_DESCRIPTOR':
    case 'DUPLICATE_RUNTIME_ID':
      return 'UNSUPPORTED_RUNTIME';
    case 'LICENSE_REVIEW_REQUIRED':
      return 'EXECUTION_DENIED_UNTRUSTED';
    default:
      return 'RUNTIME_UNAVAILABLE';
  }
}

export function createCapabilityUnsupportedError(
  runtimeId: string,
  operation: string,
  detail?: string,
): RuntimeError {
  return new RuntimeError(
    detail || `Runtime "${runtimeId}" does not support operation "${operation}".`,
    {
      code: 'CAPABILITY_UNSUPPORTED',
      runtimeId,
      operation,
      recoverable: false,
      userAction: 'Choose a runtime supporting this capability or use a supported local workflow.',
    },
  );
}

export function createEngineNotImplementedError(
  runtimeId: string,
  supportLevel: RuntimeSupportLevel,
): RuntimeError {
  return new RuntimeError(
    `Runtime "${runtimeId}" is registered as "${supportLevel}" and has no executable adapter integrated in this build. GB Coder never falls back to remote execution.`,
    {
      code: 'ENGINE_NOT_IMPLEMENTED',
      runtimeId,
      operation: 'loadAdapter',
      recoverable: false,
      userAction: 'Use an integrated browser runtime (WebContainer, Pyodide, PHP-WASM, WordPress Playground, or jq WASM).',
    },
  );
}

/** Separated capability domains so engine/language/framework/compiler/database never conflate. */
export interface EngineCapabilities {
  execution: boolean;
  persistentSession: boolean;
  multiFile: boolean;
  cancellation: boolean;
  snapshotState: boolean;
  stdin: boolean;
}

export interface LanguageCapabilities {
  languages: string[];
  repl: boolean;
  scripting: boolean;
  dynamicImport: boolean;
}

export interface FrameworkCapabilities {
  frameworks: string[];
  devServer: boolean;
  htmlPreview: boolean;
  interactiveForms: boolean;
  hmr: boolean;
}

export interface CompilerCapabilities {
  compilation: boolean;
  buildPipeline: boolean;
  wasmTarget: boolean;
  sourceMaps: boolean;
}

export interface DatabaseCapabilities {
  sql: boolean;
  transactions: boolean;
  persistentStorage: boolean;
  schemaInspection: boolean;
  embeddedEngine: boolean;
}

export interface ToolingCapabilities {
  packages: boolean;
  packageManagers: string[];
  terminal: boolean;
  filesystem: boolean;
  networking: 'loopback-virtual' | 'none' | 'cors-fetch';
  debugging: boolean;
  testing: boolean;
}

export interface RuntimeCapabilities {
  engine: EngineCapabilities;
  language: LanguageCapabilities;
  framework: FrameworkCapabilities;
  compiler: CompilerCapabilities;
  database: DatabaseCapabilities;
  tooling: ToolingCapabilities;
}

export interface RuntimeBrowserRequirements {
  secureContext: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  webAssembly: boolean;
  webWorkers: boolean;
  opfsOptional?: boolean;
  minBrowsers?: string[];
}

export interface RuntimeResourceCost {
  initialDownloadTier: 'tiny' | 'small' | 'medium' | 'large' | 'very-large';
  memoryTier: 'low' | 'medium' | 'high' | 'very-high';
  coldStartTier: 'instant' | 'fast' | 'moderate' | 'slow';
  estimatedDownloadMb?: number;
}

export interface RuntimeAssetIntegrity {
  pinningStrategy:
    | 'npm-lockfile'
    | 'immutable-version-url'
    | 'commit-pinned-sha256'
    | 'not-integrated';
  hashAlgorithm?: 'sha256' | 'sri';
  hashesVerified: boolean;
  pinnedAssets?: string[];
}

export interface RuntimeLicenseInfo {
  spdx: string;
  commercialUseStatus: 'approved' | 'review-required' | 'restricted';
  redistributionStatus: 'approved' | 'review-required' | 'restricted' | 'cdn-fetched';
  upstreamSource: string;
  licenseUrl?: string;
  reviewDate: string;
  notes?: string;
}

export interface HistoricalBrowserEvidence {
  ref: string;
  kind: 'browser-e2e' | 'smoke-test' | 'audit';
  note: string;
}

export interface RuntimeEvidence {
  testedVersions: string[];
  testedBrowsers: string[];
  verificationMethod: 'source-inspection' | 'unit-test' | 'browser-e2e' | 'none';
  evidenceRefs: string[];
  lastVerifiedDate?: string;
  historicalEvidence?: HistoricalBrowserEvidence[];
}

export interface RuntimeConstraint {
  code: string;
  severity: 'info' | 'warning' | 'blocker';
  description: string;
  workaround?: string;
}

export interface RuntimeDescriptor {
  id: string;
  name: string;
  category: RuntimeCategory;
  version: string;
  abi: RuntimeAbi;
  supportLevel: RuntimeSupportLevel;
  executionMode: typeof EXECUTION_MODE;
  capabilities: RuntimeCapabilities;
  browserRequirements: RuntimeBrowserRequirements;
  resourceCost: RuntimeResourceCost;
  isolation: RuntimeIsolationModel;
  assetIntegrity: RuntimeAssetIntegrity;
  license: RuntimeLicenseInfo;
  evidence: RuntimeEvidence;
  constraints: RuntimeConstraint[];
  limitations: string[];
  adapterKey?: string;
}

export interface RunTarget {
  projectId: string;
  runtimeId: string;
  version?: string;
  entryFile?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  requestPath?: string;
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  query?: string;
  flags?: string[];
  timeoutMs?: number;
}

export type RuntimeSessionStatus =
  | 'created'
  | 'initializing'
  | 'ready'
  | 'running'
  | 'stopped'
  | 'error'
  | 'disposed';

export interface RuntimeSession {
  sessionId: string;
  runtimeId: string;
  version: string;
  projectId: string;
  status: RuntimeSessionStatus;
  createdAt: number;
  lastActiveAt: number;
  activeExecutionId?: string;
}

export interface RuntimeOutputEvent {
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
  timestamp: number;
}

export interface RuntimeExecutionResponse {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  html?: string;
  statusCode?: number;
  mimeType?: string;
  currentPath?: string;
  durationMs: number;
  truncated?: boolean;
  error?: RuntimeError;
}

export interface RuntimeProbeResult {
  available: boolean;
  reason?: string;
  error?: RuntimeError;
}

export interface RuntimeDiagnostics {
  runtimeId: string;
  version: string;
  supportLevel: RuntimeSupportLevel;
  status: RuntimeSessionStatus | 'idle';
  executionMode: typeof EXECUTION_MODE;
  details: Record<string, unknown>;
}

/**
 * Standardized adapter contract for all current and future browser runtimes.
 * Unsupported operations MUST return/throw typed `RuntimeError` with
 * `runtimeCode === 'CAPABILITY_UNSUPPORTED'`.
 */
export interface RuntimeAdapter {
  readonly id: string;
  readonly descriptor: RuntimeDescriptor;
  probe(): Promise<RuntimeProbeResult>;
  validateEnvironment(): Promise<RuntimeProbeResult>;
  installAssets(onProgress?: (label: string) => void): Promise<void>;
  initialize(
    session: RuntimeSession,
    files: ProjectFile[],
    onLog?: (event: RuntimeOutputEvent) => void,
    onProgress?: (label: string) => void,
  ): Promise<void>;
  mountFiles(session: RuntimeSession, files: ProjectFile[]): Promise<void>;
  execute(
    session: RuntimeSession,
    target: RunTarget,
    onLog?: (event: RuntimeOutputEvent) => void,
  ): Promise<RuntimeExecutionResponse>;
  streamOutput(
    session: RuntimeSession,
    listener: (event: RuntimeOutputEvent) => void,
  ): () => void;
  syncFiles(session: RuntimeSession, files: ProjectFile[]): Promise<void>;
  interrupt(session: RuntimeSession, reason?: string): Promise<void>;
  snapshotState(session: RuntimeSession): Promise<unknown>;
  stop(session: RuntimeSession): Promise<void>;
  dispose(session?: RuntimeSession): Promise<void>;
  getDiagnostics(session?: RuntimeSession): RuntimeDiagnostics;
}

export type LazyRuntimeAdapterFactory = () => Promise<RuntimeAdapter>;

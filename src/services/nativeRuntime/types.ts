import type { ProjectFile } from '../../types/files';

export type NativeRuntimeId =
  | 'python'
  | 'php'
  | 'wordpress'
  | 'jq'
  | 'ruby'
  | 'wasmer'
  | 'micropython'
  | 'quickjs'
  | 'wasmoon'
  | 'fengari'
  | 'webr'
  | 'swi-prolog'
  | 'dotnet';

export type NativeRuntimeStatus =
  | 'idle'
  | 'initializing'
  | 'ready'
  | 'running'
  | 'error'
  | 'disposed';

export interface NativeRuntimeCapabilities {
  id: NativeRuntimeId;
  label: string;
  runtimeName: string;
  license: string;
  supportsTerminalOutput: boolean;
  supportsHtmlPreview: boolean;
  supportsInteractiveForms: boolean;
  supportsPackages: boolean;
  supportsCancellation: boolean;
  supportsMultiFile: boolean;
  experimental: boolean;
  maxExecutionMs: number;
  maxOutputBytes: number;
  limitations: string[];
}

export interface NativeExecutionRequest {
  entryFile?: string;
  requestPath?: string;
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  args?: string[];
  stdin?: string;
  cwd?: string;
  mode?:
    | 'script'
    | 'repl'
    | 'cell'
    | 'pytest'
    | 'wsgi'
    | 'asgi'
    | 'rack'
    | 'module'
    | 'query'
    | 'pengine'
    | 'package'
    | 'blazor'
    | 'assembly';
  query?: string;
  packageRef?: string;
  wasmBase64?: string;
  /** Optional in-memory binary assets (e.g. .NET WASM/DLL `_framework/` files) keyed by workspace-relative path. */
  binaryAssets?: Record<string, Uint8Array>;
  maxSolutions?: number;
  memoryLimitBytes?: number;
  interruptMs?: number;
  hostInterop?: Record<string, unknown>;
  packages?: string[];
  code?: string;
  pytestArgs?: string[];
  env?: Record<string, string>;
  exportPaths?: string[];
  jqFilter?: string;
  jqInputPath?: string;
  jqInputJson?: string;
  jqFlags?: string[];
  /** Optional isolated namespace ID for multi-session REPL state (e.g. Python consoles). */
  namespaceId?: string;
}

export interface NativePlotImage {
  mimeType: 'image/png' | 'image/svg+xml';
  dataBase64?: string;
  svg?: string;
  label?: string;
}

export interface NativeArtifact {
  path: string;
  mimeType: string;
  contentBase64?: string;
  text?: string;
  sizeBytes: number;
}

export interface NativeDataFrameSummary {
  name?: string;
  columns: string[];
  rowCount: number;
  dtypes: Record<string, string>;
  sampleRows: Array<Record<string, unknown>>;
}

export interface NativePytestSummary {
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  exitCode: number;
}

export interface NativeExecutionResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  html?: string;
  statusCode?: number;
  currentPath?: string;
  mimeType?: string;
  durationMs: number;
  truncated?: boolean;
  error?: string;
  plotImages?: NativePlotImage[];
  artifacts?: NativeArtifact[];
  dataframeSummary?: NativeDataFrameSummary;
  pytestSummary?: NativePytestSummary;
  packagesLoaded?: string[];
  cellExpressionResult?: string;
  solutions?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface WordPressSnapshot {
  version: '1';
  createdAt: number;
  siteTitle?: string;
  activeTheme?: string;
  activePlugins: string[];
  dbPath?: string;
  sqliteBase64: string;
  byteLength: number;
  sha256: string;
}

export interface NativeRuntimeSnapshot {
  runtimeId: NativeRuntimeId | null;
  projectId: string | null;
  status: NativeRuntimeStatus;
  stageLabel: string;
  capabilities: NativeRuntimeCapabilities | null;
  lastResult: NativeExecutionResult | null;
  error: string | null;
  currentPath: string;
  runCount: number;
}

export interface NativeLogEntry {
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface NativeRuntimeAdapter {
  readonly id: NativeRuntimeId;
  readonly capabilities: NativeRuntimeCapabilities;
  init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void>;
  syncFiles(files: ProjectFile[]): Promise<void>;
  execute(
    request: NativeExecutionRequest,
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult>;
  cancel(onLog?: (entry: NativeLogEntry) => void): void;
  reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void>;
  dispose(): void;
}

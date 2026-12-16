import type { ProjectFile } from '../../types/files';

export type NativeRuntimeId = 'python' | 'php' | 'wordpress' | 'jq';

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
  jqFilter?: string;
  jqInputPath?: string;
  jqFlags?: string[];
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

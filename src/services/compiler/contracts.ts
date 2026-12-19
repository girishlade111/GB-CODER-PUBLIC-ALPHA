/**
 * GB Coder MR-12: Extensible Browser-Side Compiler & Toolchain Contracts.
 *
 * Strictly separates:
 * - Editor / language recognition
 * - Actual browser-side source compilation
 * - Precompiled artifact execution
 * - Package / build-tool compatibility
 * - Framework and debugging capabilities
 *
 * Zero remote compilation, zero cloud execution, zero native host commands.
 */

export type ToolchainId =
  | 'assemblyscript'
  | 'wabt'
  | 'clang-wasm'
  | 'dotnet-wasm'
  | 'wasmer-wasi';

export type AdvancedLanguageId =
  | 'assemblyscript'
  | 'wat'
  | 'c'
  | 'cpp'
  | 'objc'
  | 'rust'
  | 'go'
  | 'tinygo'
  | 'zig'
  | 'csharp'
  | 'fsharp'
  | 'vbnet'
  | 'java'
  | 'kotlin'
  | 'dart'
  | 'swift'
  | 'cobol'
  | 'fortran';

export type CompilerDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface CompilerDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: CompilerDiagnosticSeverity;
  code?: string;
  message: string;
  source: string;
}

export interface BuildArtifact {
  path: string;
  mimeType: string;
  format: 'wasm' | 'wasi-wasm' | 'wat' | 'js' | 'text' | 'dotnet-bundle';
  bytes?: Uint8Array;
  text?: string;
  sizeBytes: number;
  sha256: string;
  abi?: WasmAbiInspection;
}

export interface WasmAbiInspection {
  valid: boolean;
  magicOk: boolean;
  version: number;
  imports: Array<{ module: string; name: string; kind: string }>;
  exports: Array<{ name: string; kind: string }>;
  isWasiPreview1: boolean;
  hasStartExport: boolean;
  errors: string[];
}

export interface CompilerSourceFile {
  path: string;
  content: string;
}

export interface CompilerBuildRequest {
  projectId: string;
  language: AdvancedLanguageId;
  files: CompilerSourceFile[];
  entryFile?: string;
  standard?: string;
  flags?: string[];
  args?: string[];
  stdin?: string;
  optimize?: 'none' | 'speed' | 'size';
  executeAfterCompile?: boolean;
  timeoutMs?: number;
  onLog?: (level: 'info' | 'warn' | 'error' | 'success', message: string) => void;
  onProgress?: (label: string) => void;
}

export interface CompilerExecutionOutput {
  ran: boolean;
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  exportedResult?: unknown;
  durationMs: number;
  executorId?: string;
}

export interface CompilerBuildResult {
  ok: boolean;
  toolchainId: ToolchainId;
  language: AdvancedLanguageId;
  compileMs: number;
  diagnostics: CompilerDiagnostic[];
  artifacts: BuildArtifact[];
  execution?: CompilerExecutionOutput;
  stdout: string;
  stderr: string;
  cancelled?: boolean;
  error?: string;
}

export type SupportTier = 'verified-browser' | 'precompiled-only' | 'evaluated-blocked' | 'editor-only' | 'unsupported';

export interface ToolchainCapabilityMatrixEntry {
  languageId: AdvancedLanguageId;
  displayName: string;
  fileExtensions: string[];
  editorSupport: 'supported' | 'syntax-only';
  sourceCompilation: SupportTier;
  artifactExecution: SupportTier;
  packageToolSupport: string;
  frameworkSupport: string;
  debuggingSupport: 'diagnostics-only' | 'none';
  compilerPackage?: string;
  compilerVersion?: string;
  license?: string;
  commercialUseStatus: 'approved' | 'review-required' | 'restricted' | 'n/a';
  notes: string;
  limitations: string[];
}

export interface CompilerAdapter {
  readonly id: ToolchainId;
  readonly version: string;
  readonly supportedLanguages: readonly AdvancedLanguageId[];
  compileAndRun(request: CompilerBuildRequest): Promise<CompilerBuildResult>;
  cancel(): void;
  dispose(): void;
}

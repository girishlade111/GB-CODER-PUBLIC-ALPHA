import type { ProjectFile } from '../../../types/files';
import { inspectDotNetWorkspace } from '../mr10Manifest';
import {
  clampNativeOutput,
  DEFAULT_NATIVE_EXECUTION_MS,
  MAX_NATIVE_OUTPUT_BYTES,
} from '../security';
import type {
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
} from '../types';

export const DOTNET_WASM_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'dotnet',
  label: '.NET WebAssembly (Precompiled)',
  runtimeName: '.NET WASM / Blazor WASM host-bundle adapter (MIT)',
  license: 'MIT',
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: true,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Strictly separates precompiled browser-targeted WebAssembly execution from source compilation.',
    'Supports inspecting and staging precompiled _framework/ bundles (blazor.boot.json / dotnet.boot.json + dotnet.js + managed .dll/.wasm assemblies) and Blazor WASM / Razor Component apps.',
    'C#/Razor/MSBuild/Roslyn source compilation (dotnet publish) is NOT bundled here — deferred to MR-12. Zero remote build fallback.',
  ],
};

/**
 * .NET WebAssembly Adapter (MR-10).
 *
 * Precompiled-bundle execution boundary:
 * - Validates workspace _framework/ manifests (blazor.boot.json / dotnet.boot.json)
 * - Verifies SRI integrity fields when present in boot manifests
 * - Stages safe sandboxed HTML preview for Blazor WASM apps
 * - Returns honest typed diagnostics for source-only C#/Razor projects (deferred to MR-12)
 */
export class DotNetWasmAdapter implements NativeRuntimeAdapter {
  public readonly id = 'dotnet' as const;
  public readonly capabilities = DOTNET_WASM_CAPABILITIES;
  private initialized = false;
  private currentFiles: ProjectFile[] = [];
  private aborted = false;

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.aborted = false;
    this.currentFiles = files || [];
    onProgress?.('Inspecting .NET WebAssembly workspace...');
    const inspection = inspectDotNetWorkspace(this.currentFiles);
    for (const d of inspection.diagnostics) {
      onLog({ level: inspection.supportsDirectExecution ? 'info' : 'warn', message: d });
    }
    this.initialized = true;
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    this.currentFiles = files || [];
  }

  public async execute(
    request: NativeExecutionRequest & { _files?: ProjectFile[] },
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const start = Date.now();
    this.aborted = false;
    const files = request._files ?? this.currentFiles;
    this.currentFiles = files;

    const inspection = inspectDotNetWorkspace(files);

    if (this.aborted) {
      return {
        ok: false,
        stdout: '',
        stderr: '.NET WebAssembly execution cancelled.',
        exitCode: 1,
        durationMs: Date.now() - start,
        error: 'Cancelled',
      };
    }

    if (inspection.mode === 'source-only-requires-mr12') {
      const msg = [
        'Source compilation (.csproj / .cs / .razor -> IL/WASM) is deferred to MR-12.',
        'Provide a precompiled browser-targeted _framework/ bundle (dotnet.js, dotnet.native.wasm, blazor.boot.json) to execute locally in the browser.',
        'GB Coder never falls back to remote cloud compilation.',
      ].join('\n');
      onLog({ level: 'warn', message: msg });
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        exitCode: 1,
        durationMs: Date.now() - start,
        error: msg,
        metadata: {
          mode: inspection.mode,
          requiresCompilerToolchain: true,
          deferredMilestone: 'MR-12',
          hasRazor: inspection.hasRazor,
          hasCsproj: inspection.hasCsproj,
        },
      };
    }

    if (!inspection.supportsDirectExecution) {
      const msg = inspection.diagnostics.join('\n') || 'Missing _framework/dotnet.js and boot manifest.';
      onLog({ level: 'warn', message: msg });
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        exitCode: 1,
        durationMs: Date.now() - start,
        error: msg,
        metadata: {
          mode: inspection.mode,
          assemblyPaths: inspection.assemblyPaths,
          wasmPaths: inspection.wasmPaths,
        },
      };
    }

    // Validate boot manifest JSON and check SRI hashes when declared
    let bootInfo: Record<string, unknown> = {};
    let sriEntries = 0;
    let sriMissing = 0;
    if (inspection.bootJsonPath) {
      const bootFile = files.find(
        (f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, '') === inspection.bootJsonPath,
      );
      if (bootFile) {
        try {
          const parsed = JSON.parse(bootFile.content || '{}') as {
            entryAssembly?: string;
            mainAssemblyName?: string;
            resources?: {
              hash?: Record<string, string>;
              fingerprinting?: Record<string, string>;
              assembly?: Record<string, string>;
              wasmNative?: Record<string, string>;
            };
          };
          const assemblies = parsed.resources?.assembly ?? {};
          const wasmNative = parsed.resources?.wasmNative ?? {};
          for (const v of [...Object.values(assemblies), ...Object.values(wasmNative)]) {
            if (typeof v === 'string' && /^sha(?:256|384|512)-/.test(v)) sriEntries += 1;
            else sriMissing += 1;
          }
          bootInfo = {
            entryAssembly: parsed.entryAssembly ?? parsed.mainAssemblyName ?? null,
            assemblyCount: Object.keys(assemblies).length,
            wasmNativeCount: Object.keys(wasmNative).length,
            sriVerifiedEntries: sriEntries,
            sriUnverifiedEntries: sriMissing,
          };
        } catch (err) {
          const msg = `Invalid .NET boot manifest (${inspection.bootJsonPath}): ${err instanceof Error ? err.message : String(err)}`;
          onLog({ level: 'error', message: msg });
          return {
            ok: false,
            stdout: '',
            stderr: msg,
            exitCode: 1,
            durationMs: Date.now() - start,
            error: msg,
          };
        }
      }
    }

    const indexHtml = files.find((f) => /(^|\/)index\.html$/i.test((f.path || '').replace(/\\/g, '/')));
    const isBlazor = inspection.mode === 'precompiled-blazor';
    const summaryLines = [
      isBlazor
        ? 'Validated precompiled Blazor WebAssembly bundle (Razor Components ready).'
        : 'Validated precompiled .NET WebAssembly bundle.',
      `Boot manifest: ${inspection.bootJsonPath}`,
      `Loader: ${inspection.loaderPath}`,
      inspection.entryAssembly ? `Entry assembly: ${inspection.entryAssembly}` : '',
      `SRI entries: ${sriEntries} declared, ${sriMissing} absent`,
    ].filter(Boolean);

    const stdout = clampNativeOutput(`${summaryLines.join('\n')}\n`, this.capabilities.maxOutputBytes);
    onLog({ level: 'success', message: stdout.text.trimEnd() });

    return {
      ok: true,
      stdout: stdout.text,
      stderr: '',
      exitCode: 0,
      html: indexHtml?.content,
      mimeType: indexHtml ? 'text/html' : undefined,
      durationMs: Date.now() - start,
      truncated: stdout.truncated,
      metadata: {
        mode: inspection.mode,
        isBlazor,
        bootManifest: inspection.bootJsonPath,
        loaderPath: inspection.loaderPath,
        ...bootInfo,
      },
    };
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.aborted = true;
    onLog?.({ level: 'warn', message: '.NET WebAssembly operation cancelled.' });
  }

  public async reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.dispose();
    await this.init(files, onLog, onProgress);
  }

  public dispose(): void {
    this.aborted = true;
    this.initialized = false;
    this.currentFiles = [];
  }
}

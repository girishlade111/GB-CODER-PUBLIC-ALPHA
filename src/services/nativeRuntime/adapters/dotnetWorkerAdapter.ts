import type { ProjectFile } from '../../../types/files';
import {
  buildBlazorSandboxHtml,
  buildDotNetWorkerScript,
  DEFAULT_DOTNET_EXECUTION_MS,
  diagnoseDotNetOutput,
  DOTNET_WASM_PINNED_HOST,
  encodeBytesToBase64,
  verifyDotNetBundle,
  type DotNetBundleVerificationResult,
} from '../dotnetBundle';
import { inspectDotNetWorkspace } from '../mr10Manifest';
import { sanitizeRuntimeEnv } from '../../runtime/executionPolicy';
import {
  clampNativeOutput,
  MAX_NATIVE_OUTPUT_BYTES,
} from '../security';
import type {
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
} from '../types';
import { IsolatedWorkerClient } from '../workerClient';

export const DOTNET_WASM_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'dotnet',
  label: '.NET WebAssembly (Precompiled)',
  runtimeName: `.NET WASM / Blazor WASM host adapter (Mono browser-wasm ${DOTNET_WASM_PINNED_HOST.version} target, MIT)`,
  license: DOTNET_WASM_PINNED_HOST.license,
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: true,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: DEFAULT_DOTNET_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Strictly separates editor support, precompiled WebAssembly execution, and source compilation.',
    'Executes genuine precompiled _framework/ bundles (blazor.boot.json / dotnet.boot.json + dotnet.js + managed .wasm/.dll assemblies) entirely in the browser with zero network egress.',
    'All declared SRI hashes (SHA-256 / SHA-384 / SHA-512) are cryptographically verified against actual file bytes before execution. Corrupted assets, invalid manifests, and unsafe paths are rejected.',
    'C#/Razor/MSBuild/Roslyn source compilation (dotnet publish) is NOT bundled here (deferred to MR-12). Zero remote build fallback.',
  ],
};

/**
 * .NET WebAssembly / Blazor WASM Runtime Adapter (FX-02).
 *
 * Replaces the previous manifest-only placeholder with genuine browser-side execution:
 * 1. Cryptographically verifies SHA-256/384/512 SRI digests against actual asset bytes.
 * 2. Headless managed assemblies run inside an opaque-origin sandboxed iframe Web Worker
 *    via the bundle's matching `_framework/dotnet.js` ES module host loader.
 * 3. Precompiled Blazor WebAssembly apps render and handle component interaction inside
 *    a strict local-only sandboxed preview iframe using verified in-memory assets.
 * 4. Source-only C#/Razor projects return honest MR-12 diagnostics without remote fallback.
 */
export class DotNetWasmAdapter implements NativeRuntimeAdapter {
  public readonly id = 'dotnet' as const;
  public readonly capabilities = DOTNET_WASM_CAPABILITIES;
  private currentFiles: ProjectFile[] = [];
  private currentBinaryAssets?: Record<string, Uint8Array>;
  private client: IsolatedWorkerClient | null = null;
  private aborted = false;
  private disposed = false;
  private lastVerifiedBundle: DotNetBundleVerificationResult | null = null;

  private createWorkerClient(): IsolatedWorkerClient {
    // Zero external URL prefixes allowed — all verified assets load from in-memory bytes.
    // Classic worker (moduleWorker: false) supports dynamic import(blobUrl) reliably inside opaque-origin srcdoc iframes.
    return new IsolatedWorkerClient(buildDotNetWorkerScript, false, []);
  }

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.aborted = false;
    this.disposed = false;
    this.currentFiles = files || [];
    onProgress?.('Inspecting .NET WebAssembly workspace...');
    const inspection = inspectDotNetWorkspace(this.currentFiles);
    for (const d of inspection.diagnostics) {
      onLog({ level: inspection.supportsDirectExecution ? 'info' : 'warn', message: d });
    }
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    this.currentFiles = files || [];
    this.lastVerifiedBundle = null;
  }

  private buildSriMetadata(bundle: DotNetBundleVerificationResult): Record<string, unknown> {
    return {
      sriStatus: bundle.sriStatus,
      sriVerifiedEntries: bundle.verifiedAssets.length,
      sriUnverifiedEntries: bundle.unverifiedAssets.length,
      sriFailedEntries: bundle.corruptedAssets.length,
      missingAssetsCount: bundle.missingAssets.length,
      unsafePathsCount: bundle.unsafePaths.length,
      totalBundleBytes: bundle.totalBundleBytes,
      assemblyCount: bundle.assemblyCount,
      wasmNativeCount: bundle.wasmNativeCount,
      bootManifest: bundle.bootManifestPath,
      loaderPath: bundle.loaderPath,
      entryAssembly: bundle.entryAssembly,
      isBlazor: bundle.isBlazor,
    };
  }

  public async execute(
    request: NativeExecutionRequest & { _files?: ProjectFile[] },
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const start = Date.now();
    this.aborted = false;
    const files = request._files ?? this.currentFiles;
    this.currentFiles = files;
    if (request.binaryAssets) {
      this.currentBinaryAssets = request.binaryAssets;
    }

    const inspection = inspectDotNetWorkspace(files);

    if (this.aborted || this.disposed) {
      return {
        ok: false,
        stdout: '',
        stderr: '.NET WebAssembly execution cancelled.',
        exitCode: 1,
        durationMs: Date.now() - start,
        error: 'Cancelled',
      };
    }

    // Source-only workspace: honest MR-12 boundary, zero remote build fallback.
    if (inspection.mode === 'source-only-requires-mr12') {
      const msg = [
        'Source compilation (.csproj / .cs / .razor -> IL/WASM) is deferred to MR-12.',
        'Provide a precompiled browser-targeted _framework/ bundle (dotnet.js, dotnet.native.wasm, blazor.boot.json / dotnet.boot.json, managed .wasm/.dll assemblies) to execute locally in the browser.',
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
          realManagedExecution: false,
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
          realManagedExecution: false,
        },
      };
    }

    // Step 1: Real cryptographic SHA-256 / SHA-384 / SHA-512 byte verification.
    onLog({ level: 'info', message: 'Verifying .NET WebAssembly manifest and SHA-256/384/512 asset integrity...' });
    const bundle = await verifyDotNetBundle(files, {
      binaryAssets: request.binaryAssets ?? this.currentBinaryAssets,
      requireAllSri: false,
    });

    if (this.aborted || this.disposed) {
      return {
        ok: false,
        stdout: '',
        stderr: '.NET WebAssembly execution cancelled.',
        exitCode: 1,
        durationMs: Date.now() - start,
        error: 'Cancelled',
      };
    }

    if (!bundle.ok) {
      const msg = bundle.errors.join('\n') || '.NET WebAssembly bundle integrity verification failed.';
      const diag = diagnoseDotNetOutput(msg);
      const formatted = diag ? `${diag.title}: ${msg}\nRemediation: ${diag.remediation}` : msg;
      onLog({ level: 'error', message: formatted });
      return {
        ok: false,
        stdout: '',
        stderr: formatted,
        exitCode: 1,
        durationMs: Date.now() - start,
        error: formatted,
        metadata: {
          mode: inspection.mode,
          realManagedExecution: false,
          diagnostic: diag,
          ...this.buildSriMetadata(bundle),
        },
      };
    }

    this.lastVerifiedBundle = bundle;

    // Warn honestly when any declared asset omitted SRI integrity (never claim verified).
    if (bundle.unverifiedAssets.length > 0) {
      onLog({
        level: 'warn',
        message: `Integrity note: ${bundle.verifiedAssets.length} asset(s) byte-verified; ${bundle.unverifiedAssets.length} asset(s) had no SRI hash declared and remain unverified.`,
      });
    } else {
      onLog({
        level: 'info',
        message: `Cryptographically verified ${bundle.verifiedAssets.length} .NET bundle asset(s) (${Math.round(bundle.totalBundleBytes / 1024)} KB).`,
      });
    }

    // Step 2: Blazor WebAssembly interactive DOM mode (requires sandboxed preview iframe).
    const shouldRenderBlazor =
      bundle.isBlazor &&
      bundle.indexHtmlPath !== null &&
      request.mode !== 'assembly';

    if (shouldRenderBlazor) {
      const html = buildBlazorSandboxHtml(bundle, { args: request.args });
      const summary = [
        `Staged verified Blazor WebAssembly bundle for sandboxed browser execution.`,
        `Boot manifest: ${bundle.bootManifestPath}`,
        `Loader: ${bundle.blazorJsPath || bundle.dotnetJsPath}`,
        bundle.entryAssembly ? `Entry assembly: ${bundle.entryAssembly}` : '',
        `SRI status: ${bundle.sriStatus} (${bundle.verifiedAssets.length} byte-verified, ${bundle.unverifiedAssets.length} unverified, ${bundle.corruptedAssets.length} failed)`,
        `Sandbox policy: opaque iframe (allow-scripts allow-forms), zero external network egress.`,
      ].filter(Boolean).join('\n');

      const outClamped = clampNativeOutput(`${summary}\n`, this.capabilities.maxOutputBytes);
      onLog({ level: 'success', message: outClamped.text.trimEnd() });
      return {
        ok: true,
        stdout: outClamped.text,
        stderr: '',
        exitCode: 0,
        html,
        mimeType: 'text/html',
        durationMs: Date.now() - start,
        truncated: outClamped.truncated,
        metadata: {
          mode: inspection.mode,
          executionTarget: 'blazor-sandbox-iframe',
          sandboxPolicy: 'blazor-wasm-local',
          realManagedExecution: true,
          ...this.buildSriMetadata(bundle),
        },
      };
    }

    // Step 3: Headless managed assembly execution inside isolated opaque-origin Web Worker.
    if (!this.client || !this.client.isAlive()) {
      this.client = this.createWorkerClient();
    }

    const fwDir = bundle.bootManifestPath
      ? bundle.bootManifestPath.slice(0, bundle.bootManifestPath.lastIndexOf('/') + 1)
      : '_framework/';

    // Prepare verified assets payload (base64 works universally across MessagePort + opaque iframes)
    const workerAssets: Array<{ path: string; b64: string }> = [];
    for (const [assetPath, bytes] of bundle.assets.entries()) {
      workerAssets.push({
        path: assetPath,
        b64: encodeBytesToBase64(bytes),
      });
    }

    const safeEnv = sanitizeRuntimeEnv(request.env);
    const timeoutMs =
      typeof request.interruptMs === 'number' && request.interruptMs > 0
        ? Math.min(request.interruptMs, this.capabilities.maxExecutionMs)
        : this.capabilities.maxExecutionMs;

    try {
      await this.client.call(
        'init',
        {
          fwPrefix: fwDir,
          assets: workerAssets,
          bootConfig: bundle.manifest,
        },
        30_000,
        onLog,
      );

      if (this.aborted || this.disposed) {
        this.client.cancel('.NET WebAssembly execution cancelled.', onLog);
        return {
          ok: false,
          stdout: '',
          stderr: '.NET WebAssembly execution cancelled.',
          exitCode: 1,
          durationMs: Date.now() - start,
          error: 'Cancelled',
        };
      }

      const execRes = await this.client.call<{
        ok: boolean;
        stdout: string;
        stderr: string;
        exitCode: number;
        durationMs: number;
        error?: string;
        realManagedExecution: boolean;
      }>(
        'execute',
        {
          dotnetJsPath: bundle.dotnetJsPath,
          entryAssembly: bundle.entryAssembly,
          args: request.args ?? [],
          env: safeEnv,
        },
        timeoutMs,
        onLog,
      );

      const outClamped = clampNativeOutput(execRes.stdout || '', this.capabilities.maxOutputBytes);
      const errClamped = clampNativeOutput(execRes.stderr || '', this.capabilities.maxOutputBytes);
      const diag = diagnoseDotNetOutput(errClamped.text);

      if (execRes.ok) {
        onLog({ level: 'success', message: `.NET managed assembly exited with code ${execRes.exitCode} (${execRes.durationMs}ms).` });
      } else {
        onLog({ level: 'error', message: errClamped.text || execRes.error || `.NET exited with code ${execRes.exitCode}.` });
      }

      return {
        ok: execRes.ok,
        stdout: outClamped.text,
        stderr: errClamped.text,
        exitCode: execRes.exitCode,
        durationMs: Date.now() - start,
        truncated: outClamped.truncated || errClamped.truncated,
        error: execRes.error,
        metadata: {
          mode: inspection.mode,
          executionTarget: 'isolated-wasm-worker',
          executionEngine: 'dotnet-mono-wasm',
          realManagedExecution: Boolean(execRes.realManagedExecution),
          diagnostic: diag,
          ...this.buildSriMetadata(bundle),
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const diag = diagnoseDotNetOutput(msg);
      onLog({ level: 'error', message: msg });
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        exitCode: 1,
        durationMs: Date.now() - start,
        error: msg,
        metadata: {
          mode: inspection.mode,
          executionTarget: 'isolated-wasm-worker',
          realManagedExecution: false,
          diagnostic: diag,
          ...this.buildSriMetadata(bundle),
        },
      };
    }
  }

  public getLastVerifiedBundle(): DotNetBundleVerificationResult | null {
    return this.lastVerifiedBundle;
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.aborted = true;
    if (this.client) {
      this.client.cancel('.NET WebAssembly operation cancelled; worker terminated.', onLog);
      this.client = null;
    } else {
      onLog?.({ level: 'warn', message: '.NET WebAssembly operation cancelled.' });
    }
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
    this.disposed = true;
    if (this.client) {
      this.client.terminate();
      this.client = null;
    }
    this.lastVerifiedBundle = null;
    this.currentFiles = [];
    this.currentBinaryAssets = undefined;
  }
}

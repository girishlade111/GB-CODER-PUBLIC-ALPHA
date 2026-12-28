import { outputLogService } from '../logging/outputLogService';
import { diagnosticsService } from '../diagnostics/diagnosticsService';
import { mapCompilerDiagnosticsToProblems } from '../orchestration/debugAndTest';
import type {
  AdvancedLanguageId,
  CompilerAdapter,
  CompilerBuildRequest,
  CompilerBuildResult,
  CompilerDiagnostic,
  ToolchainId,
  WasmAbiInspection,
} from './contracts';
import {
  inspectWasmAbi,
  MAX_ARTIFACT_BYTES,
  TOOLCHAIN_CAPABILITY_MATRIX,
} from './manifest';

/**
 * Shared Browser Toolchain Manager (MR-12).
 *
 * Lazily instantiates browser compiler adapters strictly on explicit build intent,
 * forwards diagnostics to the IDE output/diagnostics layer, validates WASM/WASI ABI,
 * and delegates precompiled WASI artifact execution to the registered Wasmer adapter.
 */

const TOOLCHAIN_BY_LANGUAGE: Partial<Record<AdvancedLanguageId, ToolchainId>> = {
  assemblyscript: 'assemblyscript',
  wat: 'wabt',
  c: 'clang-wasm',
  cpp: 'clang-wasm',
  objc: 'clang-wasm',
};

export class ToolchainManager {
  private adapters = new Map<ToolchainId, CompilerAdapter>();
  private lastDiagnostics: CompilerDiagnostic[] = [];
  private activeToolchainId: ToolchainId | null = null;
  private buildSeqByProject = new Map<string, number>();

  public getCompatibilityMatrix() {
    return TOOLCHAIN_CAPABILITY_MATRIX;
  }

  public getLastDiagnostics(): CompilerDiagnostic[] {
    return [...this.lastDiagnostics];
  }

  private async getAdapter(id: ToolchainId): Promise<CompilerAdapter> {
    const existing = this.adapters.get(id);
    if (existing) return existing;
    let adapter: CompilerAdapter;
    switch (id) {
      case 'assemblyscript': {
        const { AssemblyScriptCompilerAdapter } = await import('./adapters/assemblyscriptAdapter');
        adapter = new AssemblyScriptCompilerAdapter();
        break;
      }
      case 'wabt': {
        const { WabtCompilerAdapter } = await import('./adapters/wabtAdapter');
        adapter = new WabtCompilerAdapter();
        break;
      }
      case 'clang-wasm': {
        const { ClangWasmCompilerAdapter } = await import('./adapters/clangWasmAdapter');
        adapter = new ClangWasmCompilerAdapter();
        break;
      }
      default:
        throw new Error(`No browser-side source compiler integrated for toolchain "${id}".`);
    }
    this.adapters.set(id, adapter);
    return adapter;
  }

  public async build(request: CompilerBuildRequest): Promise<CompilerBuildResult> {
    const entry = TOOLCHAIN_CAPABILITY_MATRIX.find((e) => e.languageId === request.language);
    const toolchainId = TOOLCHAIN_BY_LANGUAGE[request.language];
    if (!toolchainId) {
      const msg = entry
        ? `${entry.displayName} source compilation is unsupported in-browser (${entry.notes}). Zero remote compile fallback.`
        : `Unsupported language: ${request.language}`;
      const diag: CompilerDiagnostic = {
        file: request.entryFile || 'project',
        line: 1,
        column: 1,
        severity: 'error',
        message: msg,
        source: 'toolchain-manager',
      };
      this.lastDiagnostics = [diag];
      outputLogService.appendLog('runtime', 'warn', msg);
      return {
        ok: false,
        toolchainId: 'wasmer-wasi',
        language: request.language,
        compileMs: 0,
        diagnostics: [diag],
        artifacts: [],
        stdout: '',
        stderr: msg,
        error: msg,
      };
    }

    const seqKey = request.projectId || '__default__';
    const buildSeq = (this.buildSeqByProject.get(seqKey) ?? 0) + 1;
    this.buildSeqByProject.set(seqKey, buildSeq);
    const buildStartedAt = Date.now();
    this.activeToolchainId = toolchainId;
    const adapter = await this.getAdapter(toolchainId);
    const result = await adapter.compileAndRun(request);
    const buildCompletedAt = Date.now();
    const isLatestForProject = this.buildSeqByProject.get(seqKey) === buildSeq;
    if (isLatestForProject) {
      this.lastDiagnostics = result.diagnostics;
      diagnosticsService.setBuildDiagnostics(
        mapCompilerDiagnosticsToProblems(result.diagnostics, request.projectId),
        request.projectId,
      );
    }
    if (request.projectId) {
      void import('../debugLab/debugLabStore')
        .then((m) =>
          m.recordBuildTrail({
            projectId: request.projectId,
            toolchainId,
            language: request.language,
            label: `${request.language} build (${request.entryFile || toolchainId})`,
            status: result.cancelled ? 'cancelled' : result.ok ? 'succeeded' : 'failed',
            startedAt: buildStartedAt,
            completedAt: buildCompletedAt,
            durationMs: result.compileMs,
            diagnostics: result.diagnostics.map((d, idx) => ({
              id: `tc-${toolchainId}-${idx}-${buildCompletedAt}`,
              source: 'compiler' as const,
              severity: d.severity,
              message: d.message,
              path: d.file,
              line: d.line,
              column: d.column,
              code: d.code,
            })),
            summary: result.ok
              ? `Build succeeded in ${result.compileMs} ms.`
              : result.error || result.stderr || `Build failed (${result.diagnostics.length} diagnostic(s)).`,
          }),
        )
        .catch(() => {
          // Non-fatal if lazy debug lab store is unavailable
        });
    }

    for (const d of result.diagnostics) {
      outputLogService.appendLog(
        'runtime',
        d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warn' : 'info',
        `${d.file}:${d.line}:${d.column} [${d.source}] ${d.message}`,
      );
    }

    for (const art of result.artifacts) {
      if (art.sizeBytes > MAX_ARTIFACT_BYTES) {
        return {
          ...result,
          ok: false,
          error: `Artifact "${art.path}" exceeds ${MAX_ARTIFACT_BYTES / (1024 * 1024)} MB safety limit.`,
        };
      }
    }

    return result;
  }

  public async validateWasmArtifact(bytes: Uint8Array): Promise<WasmAbiInspection> {
    return inspectWasmAbi(bytes);
  }

  public async executeWasiArtifact(
    bytes: Uint8Array,
    options?: { args?: string[]; stdin?: string },
  ) {
    const abi = await inspectWasmAbi(bytes);
    if (!abi.valid) {
      return { ok: false, stdout: '', stderr: abi.errors.join('\n'), exitCode: 1, abi };
    }
    if (!abi.isWasiPreview1 || !abi.hasStartExport) {
      return {
        ok: false,
        stdout: '',
        stderr: 'Artifact is not a WASI Preview 1 module exporting _start.',
        exitCode: 1,
        abi,
      };
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    }
    const { WasmerWorkerAdapter } = await import('../nativeRuntime/adapters/wasmerWorkerAdapter');
    const wasmer = new WasmerWorkerAdapter();
    try {
      const res = await wasmer.execute(
        { wasmBase64: btoa(bin), args: options?.args ?? [], stdin: options?.stdin },
        (e) => outputLogService.appendLog('runtime', e.level, e.message),
      );
      return { ...res, abi };
    } finally {
      wasmer.dispose();
    }
  }

  public cancel(): void {
    if (this.activeToolchainId) {
      this.adapters.get(this.activeToolchainId)?.cancel();
    }
  }

  public disposeAll(): void {
    for (const adapter of this.adapters.values()) {
      adapter.dispose();
    }
    this.adapters.clear();
    this.activeToolchainId = null;
  }
}

export const defaultToolchainManager = new ToolchainManager();

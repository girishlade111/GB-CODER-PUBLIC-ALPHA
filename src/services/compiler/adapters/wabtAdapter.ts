import type {
  BuildArtifact,
  CompilerAdapter,
  CompilerBuildRequest,
  CompilerBuildResult,
  CompilerExecutionOutput,
} from '../contracts';
import {
  inspectWasmAbi,
  parseCompilerDiagnostics,
  sha256Hex,
  WABT_ESM_URL,
  WABT_VERSION,
} from '../manifest';

interface WabtModule {
  parseWat(filename: string, buffer: string | Uint8Array): {
    validate(): void;
    toBinary(opts: { log?: boolean; write_debug_names?: boolean }): { buffer: Uint8Array; log: string };
    destroy(): void;
  };
}

export class WabtCompilerAdapter implements CompilerAdapter {
  public readonly id = 'wabt' as const;
  public readonly version = WABT_VERSION;
  public readonly supportedLanguages = ['wat'] as const;
  private wabt: WabtModule | null = null;
  private cancelled = false;

  private async ensureWabt(onProgress?: (label: string) => void): Promise<WabtModule> {
    if (this.wabt) return this.wabt;
    onProgress?.(`Loading WABT ${WABT_VERSION} WebAssembly toolkit...`);
    const mod = (await import(/* @vite-ignore */ WABT_ESM_URL)) as { default: () => Promise<WabtModule> };
    this.wabt = await mod.default();
    return this.wabt;
  }

  public async compileAndRun(request: CompilerBuildRequest): Promise<CompilerBuildResult> {
    const t0 = performance.now();
    this.cancelled = false;
    const targetFile =
      request.files.find((f) => request.entryFile && f.path === request.entryFile) ||
      request.files.find((f) => /\.wat$/i.test(f.path)) ||
      request.files[0];

    if (!targetFile) {
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics: [{ file: 'main.wat', line: 1, column: 1, severity: 'error', message: 'No .wat source file provided.', source: this.id }],
        artifacts: [],
        stdout: '',
        stderr: 'No .wat source file provided.',
        error: 'No .wat source file provided.',
      };
    }

    let wabt: WabtModule;
    try {
      wabt = await this.ensureWabt(request.onProgress);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics: [],
        artifacts: [],
        stdout: '',
        stderr: msg,
        error: msg,
      };
    }

    if (this.cancelled) {
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics: [],
        artifacts: [],
        stdout: '',
        stderr: 'WAT compilation cancelled.',
        cancelled: true,
        error: 'Cancelled',
      };
    }

    let parsed: ReturnType<WabtModule['parseWat']> | null = null;
    try {
      parsed = wabt.parseWat(targetFile.path, targetFile.content);
      parsed.validate();
      const { buffer } = parsed.toBinary({ write_debug_names: true });
      const bytes = new Uint8Array(buffer);
      const compileMs = Math.round(performance.now() - t0);
      const abi = await inspectWasmAbi(bytes);
      const artifacts: BuildArtifact[] = [
        {
          path: targetFile.path.replace(/\.wat$/i, '.wasm') || 'build.wasm',
          mimeType: 'application/wasm',
          format: abi.isWasiPreview1 ? 'wasi-wasm' : 'wasm',
          bytes,
          sizeBytes: bytes.byteLength,
          sha256: await sha256Hex(bytes),
          abi,
        },
      ];

      let execution: CompilerExecutionOutput | undefined;
      if (request.executeAfterCompile !== false && abi.valid && !abi.isWasiPreview1) {
        const runT0 = performance.now();
        try {
          const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          const { instance } = await WebAssembly.instantiate(ab, {});
          const exp = instance.exports;
          const fnName =
            typeof exp.main === 'function'
              ? 'main'
              : Object.keys(exp).find((k) => typeof exp[k] === 'function');
          let exportedResult: unknown = undefined;
          let runStdout = '';
          if (fnName) {
            const numericArgs = (request.args ?? []).map((a) => Number(a)).filter((n) => Number.isFinite(n));
            exportedResult = (exp[fnName] as (...xs: number[]) => unknown)(...numericArgs);
            runStdout = `${fnName}(${numericArgs.join(', ')}) => ${String(exportedResult)}\n`;
          }
          execution = {
            ran: true,
            ok: true,
            stdout: runStdout,
            stderr: '',
            exitCode: 0,
            exportedResult,
            durationMs: Math.round(performance.now() - runT0),
            executorId: 'webassembly-native',
          };
        } catch (err) {
          execution = {
            ran: true,
            ok: false,
            stdout: '',
            stderr: err instanceof Error ? err.message : String(err),
            exitCode: 1,
            durationMs: Math.round(performance.now() - runT0),
            executorId: 'webassembly-native',
          };
        }
      }

      return {
        ok: true,
        toolchainId: this.id,
        language: request.language,
        compileMs,
        diagnostics: [],
        artifacts,
        execution,
        stdout: execution?.stdout ?? '',
        stderr: execution?.stderr ?? '',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const diagnostics = parseCompilerDiagnostics(msg, this.id, targetFile.path);
      if (diagnostics.length === 0) {
        diagnostics.push({ file: targetFile.path, line: 1, column: 1, severity: 'error', message: msg, source: this.id });
      }
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics,
        artifacts: [],
        stdout: '',
        stderr: msg,
        error: msg,
      };
    } finally {
      try { parsed?.destroy(); } catch {}
    }
  }

  public cancel(): void {
    this.cancelled = true;
  }

  public dispose(): void {
    this.cancelled = true;
  }
}

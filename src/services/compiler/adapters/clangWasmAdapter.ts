import type {
  BuildArtifact,
  CompilerAdapter,
  CompilerBuildRequest,
  CompilerBuildResult,
  CompilerDiagnostic,
  CompilerExecutionOutput,
} from '../contracts';
import {
  CLANG_LLVM_VERSION,
  CLANG_WASM_ASSETS_BASE_URL,
  CLANG_WASM_ESM_URL,
  CLANG_WASM_TOOLCHAIN_ESM_URL,
  CLANG_WASM_VERSION,
  inspectWasmAbi,
  parseCompilerDiagnostics,
  sha256Hex,
} from '../manifest';

interface ClangCompilerHandle {
  language: string;
  std: string | null;
  standards: string[];
  run(
    code: string,
    input?: string,
    options?: {
      std?: string | null;
      args?: string[];
      compileArgs?: string[];
      fileName?: string;
    },
  ): Promise<{
    stdout: string;
    stderr: string;
    output: string;
    errors: string[];
    exitCode: number | null;
    compileMs: number;
    runMs: number | null;
  }>;
  dispose(): void;
}

interface ClangWasmModule {
  createCompiler(
    language: 'c' | 'cpp' | 'objc' | 'objcpp',
    options: {
      baseUrl: string;
      std?: string | null;
      onProgress?: (value: number) => void;
    },
  ): Promise<ClangCompilerHandle>;
}

interface ClangToolchainArtifact {
  bytes: Uint8Array;
  target?: string;
  format?: string;
  fileName?: string;
}

interface ClangToolchainHandle {
  runtime: {
    compileArtifact(
      code: string,
      options: { language: string; fileName: string; compileArgs?: string[] },
    ): Promise<ClangToolchainArtifact>;
  };
  lock<T>(work: () => Promise<T>): Promise<T>;
  captureCompilerOutput<T>(work: () => Promise<T>): Promise<{ result: T; raw: string; error: Error | null }>;
  execute(
    artifact: ClangToolchainArtifact,
    options: {
      args?: string[];
      stdin?: Uint8Array | (() => Uint8Array | null) | string;
      stdout?: (chunk: string) => void;
      stderr?: (chunk: string) => void;
    },
  ): Promise<{ exitCode: number }>;
  dispose(): void;
}

interface ClangToolchainModule {
  CLANG_DRIVER_DEFAULT_ARGS: string[];
  compilerDiagnostics(raw: string): string[];
  createToolchain(options: {
    baseUrl: string;
    onProgress?: (value: number) => void;
  }): Promise<ClangToolchainHandle>;
}

/**
 * LLVM/Clang 22.1.8 + LLD + WASI Preview 1 Browser Compiler Adapter (MR-12).
 *
 * Uses @live-codes/clang-wasm@0.3.0 (MIT) strictly client-side (~29 MB gzipped,
 * lazy-loaded on explicit compile/run intent). Zero remote compilation.
 */
export class ClangWasmCompilerAdapter implements CompilerAdapter {
  public readonly id = 'clang-wasm' as const;
  public readonly version = `${CLANG_WASM_VERSION} (LLVM ${CLANG_LLVM_VERSION})`;
  public readonly supportedLanguages = ['c', 'cpp', 'objc'] as const;
  private mod: ClangWasmModule | null = null;
  private toolchainMod: ClangToolchainModule | null = null;
  private toolchainHandle: ClangToolchainHandle | null = null;
  private handles = new Map<string, ClangCompilerHandle>();
  private cancelled = false;

  private async ensureToolchain(
    onProgress?: (label: string) => void,
  ): Promise<ClangToolchainHandle> {
    if (this.toolchainHandle) return this.toolchainHandle;
    if (!this.toolchainMod) {
      onProgress?.(`Loading LLVM/Clang ${CLANG_LLVM_VERSION} WASM toolchain...`);
      this.toolchainMod = (await import(/* @vite-ignore */ CLANG_WASM_TOOLCHAIN_ESM_URL)) as ClangToolchainModule;
    }
    this.toolchainHandle = await this.toolchainMod.createToolchain({
      baseUrl: CLANG_WASM_ASSETS_BASE_URL,
      onProgress: (p) => {
        if (typeof p === 'number') {
          onProgress?.(`Downloading Clang ${CLANG_LLVM_VERSION} assets (${Math.round(p * 100)}%)...`);
        }
      },
    });
    return this.toolchainHandle;
  }

  private async ensureHandle(
    lang: 'c' | 'cpp' | 'objc',
    onProgress?: (label: string) => void,
  ): Promise<ClangCompilerHandle> {
    const existing = this.handles.get(lang);
    if (existing) return existing;
    if (!this.mod) {
      onProgress?.(`Loading LLVM/Clang ${CLANG_LLVM_VERSION} WASM compiler...`);
      this.mod = (await import(/* @vite-ignore */ CLANG_WASM_ESM_URL)) as ClangWasmModule;
    }
    const handle = await this.mod.createCompiler(lang, {
      baseUrl: CLANG_WASM_ASSETS_BASE_URL,
      onProgress: (p) => {
        if (typeof p === 'number') {
          onProgress?.(`Downloading Clang ${CLANG_LLVM_VERSION} assets (${Math.round(p * 100)}%)...`);
        }
      },
    });
    this.handles.set(lang, handle);
    return handle;
  }

  private inlineLocalHeaders(
    entryContent: string,
    files: Array<{ path: string; content: string }>,
    visited = new Set<string>(),
  ): string {
    const byName = new Map<string, string>();
    for (const f of files) {
      const clean = f.path.replace(/\\/g, '/').replace(/^\/+/, '');
      byName.set(clean, f.content);
      const base = clean.split('/').pop();
      if (base && !byName.has(base)) byName.set(base, f.content);
    }
    return entryContent.replace(/^\s*#include\s+"([^"]+)"\s*$/gm, (match, hdr) => {
      const key = String(hdr).replace(/^\.\//, '');
      if (visited.has(key)) return `/* already included ${key} */`;
      const body = byName.get(key);
      if (!body) return match;
      visited.add(key);
      return `/* begin ${key} */\n${this.inlineLocalHeaders(body, files, visited)}\n/* end ${key} */`;
    });
  }

  public async compileAndRun(request: CompilerBuildRequest): Promise<CompilerBuildResult> {
    const t0 = performance.now();
    this.cancelled = false;
    const lang: 'c' | 'cpp' | 'objc' =
      request.language === 'cpp' ? 'cpp' : request.language === 'objc' ? 'objc' : 'c';
    const entry =
      request.files.find((f) => request.entryFile && f.path === request.entryFile) ||
      request.files.find((f) => (lang === 'cpp' ? /\.(?:cpp|cc|cxx)$/i : lang === 'objc' ? /\.mm?$/i : /\.c$/i).test(f.path)) ||
      request.files[0];

    if (!entry) {
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics: [{ file: 'main', line: 1, column: 1, severity: 'error', message: 'No source file provided.', source: this.id }],
        artifacts: [],
        stdout: '',
        stderr: 'No source file provided.',
        error: 'No source file provided.',
      };
    }

    try {
      const sourceWithHeaders = this.inlineLocalHeaders(entry.content, request.files);
      const fileName = entry.path.split('/').pop() || (lang === 'cpp' ? 'main.cpp' : 'main.c');
      const compileArgs: string[] = [...(request.flags ?? [])];
      if (request.optimize === 'speed') compileArgs.push('-O2');
      else if (request.optimize === 'size') compileArgs.push('-Os');

      // C and C++ go through createToolchain so we can export real .wasm BuildArtifact bytes + ABI inspection
      if (lang === 'c' || lang === 'cpp') {
        const toolchain = await this.ensureToolchain(request.onProgress);
        if (this.cancelled) {
          return {
            ok: false,
            toolchainId: this.id,
            language: request.language,
            compileMs: Math.round(performance.now() - t0),
            diagnostics: [],
            artifacts: [],
            stdout: '',
            stderr: 'Compilation cancelled.',
            cancelled: true,
            error: 'Cancelled',
          };
        }
        if (request.standard) {
          compileArgs.push(`-std=${request.standard}`);
        } else {
          compileArgs.push(lang === 'cpp' ? '-std=gnu++23' : '-std=gnu23');
        }
        request.onProgress?.(`Compiling ${entry.path} with Clang ${CLANG_LLVM_VERSION}...`);
        const tCompile = performance.now();
        const compilerLanguage = lang === 'cpp' ? 'CPP' : 'C';
        const defaultArgs = this.toolchainMod?.CLANG_DRIVER_DEFAULT_ARGS ?? [];
        const compiled = await toolchain.lock(() =>
          toolchain.captureCompilerOutput(() =>
            toolchain.runtime.compileArtifact(sourceWithHeaders, {
              language: compilerLanguage,
              fileName,
              compileArgs: [...defaultArgs, ...compileArgs],
            }),
          ),
        );
        const compileMs = Math.round(performance.now() - tCompile);
        const diagLines = this.toolchainMod?.compilerDiagnostics(compiled.raw) ?? [];
        const diagText = diagLines.join('\n');
        const diagnostics: CompilerDiagnostic[] = parseCompilerDiagnostics(diagText, this.id, entry.path);

        if (compiled.error || !compiled.result?.bytes) {
          if (diagnostics.length === 0) {
            diagnostics.push({
              file: entry.path,
              line: 1,
              column: 1,
              severity: 'error',
              message: diagText.trim() || String(compiled.error?.message ?? compiled.error ?? 'Clang compilation failed.'),
              source: this.id,
            });
          }
          return {
            ok: false,
            toolchainId: this.id,
            language: request.language,
            compileMs,
            diagnostics,
            artifacts: [],
            stdout: '',
            stderr: diagText || String(compiled.error?.message ?? ''),
            error: diagText || String(compiled.error?.message ?? 'Clang compilation failed.'),
          };
        }

        const rawBytes = compiled.result.bytes instanceof Uint8Array
          ? compiled.result.bytes
          : new Uint8Array(compiled.result.bytes);
        const wasmPath = fileName.replace(/\.(?:c|cpp|cc|cxx)$/i, '') + '.wasm';
        const [sha256, abi] = await Promise.all([sha256Hex(rawBytes), inspectWasmAbi(rawBytes)]);
        const artifact: BuildArtifact = {
          path: wasmPath,
          mimeType: 'application/wasm',
          format: abi.isWasiPreview1 ? 'wasi-wasm' : 'wasm',
          bytes: rawBytes,
          sizeBytes: rawBytes.byteLength,
          sha256,
          abi,
        };

        let execution: CompilerExecutionOutput | undefined;
        if (request.executeAfterCompile !== false) {
          const outChunks: string[] = [];
          const errChunks: string[] = [];
          const stdinBytes = request.stdin ? new TextEncoder().encode(request.stdin) : null;
          let sentStdin = false;
          const tRun = performance.now();
          const execRes = await toolchain.execute(compiled.result, {
            args: request.args ?? [],
            stdin: () => {
              if (!stdinBytes || sentStdin) return null;
              sentStdin = true;
              return stdinBytes;
            },
            stdout: (chunk) => { outChunks.push(chunk); },
            stderr: (chunk) => { errChunks.push(chunk); },
          });
          const runMs = Math.round(performance.now() - tRun);
          const ansiRe = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[A-Za-z]`, 'g');
          const cleanAnsi = (s: string) => s.replace(ansiRe, '');
          execution = {
            ran: true,
            ok: execRes.exitCode === 0,
            stdout: cleanAnsi(outChunks.join('')),
            stderr: cleanAnsi(errChunks.join('')),
            exitCode: execRes.exitCode,
            durationMs: runMs,
            executorId: 'clang-wasm-wasi-preview1',
          };
        }

        return {
          ok: execution ? execution.ok : true,
          toolchainId: this.id,
          language: request.language,
          compileMs,
          diagnostics,
          artifacts: [artifact],
          execution,
          stdout: execution?.stdout ?? '',
          stderr: execution?.stderr ?? diagText,
        };
      }

      // Objective-C uses createCompiler (handles libobjc2 + runtime setup)
      const handle = await this.ensureHandle(lang, request.onProgress);
      if (this.cancelled) {
        return {
          ok: false,
          toolchainId: this.id,
          language: request.language,
          compileMs: Math.round(performance.now() - t0),
          diagnostics: [],
          artifacts: [],
          stdout: '',
          stderr: 'Compilation cancelled.',
          cancelled: true,
          error: 'Cancelled',
        };
      }

      let runStd: string | null | undefined = undefined;
      if (request.standard) {
        if (handle.standards.includes(request.standard)) {
          runStd = request.standard;
        } else {
          // Strict ISO standards (e.g. c++20, c17) go via compileArgs with std: null
          runStd = null;
          compileArgs.push(`-std=${request.standard}`);
        }
      }

      request.onProgress?.(`Compiling ${entry.path} with Clang ${CLANG_LLVM_VERSION}...`);
      const res = await handle.run(sourceWithHeaders, request.stdin ?? '', {
        fileName,
        ...(runStd !== undefined ? { std: runStd } : {}),
        args: request.args ?? [],
        compileArgs,
      });

      const diagText = [...(res.errors || []), res.exitCode === null ? res.stderr : ''].filter(Boolean).join('\n');
      const diagnostics: CompilerDiagnostic[] = parseCompilerDiagnostics(diagText, this.id, entry.path);
      const compiledOk = res.exitCode !== null && (!res.errors || res.errors.length === 0);

      if (!compiledOk && diagnostics.length === 0) {
        diagnostics.push({
          file: entry.path,
          line: 1,
          column: 1,
          severity: 'error',
          message: diagText.trim() || 'Clang compilation failed.',
          source: this.id,
        });
      }

      const execution: CompilerExecutionOutput | undefined =
        res.exitCode !== null
          ? {
              ran: true,
              ok: res.exitCode === 0,
              stdout: res.stdout || '',
              stderr: res.stderr || '',
              exitCode: res.exitCode,
              durationMs: res.runMs ?? 0,
              executorId: 'clang-wasm-wasi-preview1',
            }
          : undefined;

      return {
        ok: compiledOk && (execution ? execution.ok : true),
        toolchainId: this.id,
        language: request.language,
        compileMs: res.compileMs,
        diagnostics,
        artifacts: [],
        execution,
        stdout: res.stdout || '',
        stderr: res.stderr || diagText,
        error: compiledOk ? undefined : (diagText || 'Clang compilation failed.'),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics: [{ file: entry.path, line: 1, column: 1, severity: 'error', message: msg, source: this.id }],
        artifacts: [],
        stdout: '',
        stderr: msg,
        error: msg,
      };
    }
  }

  public cancel(): void {
    this.cancelled = true;
  }

  public dispose(): void {
    this.cancelled = true;
    if (this.toolchainHandle) {
      try { this.toolchainHandle.dispose(); } catch {}
      this.toolchainHandle = null;
    }
    for (const h of this.handles.values()) {
      try { h.dispose(); } catch {}
    }
    this.handles.clear();
  }
}

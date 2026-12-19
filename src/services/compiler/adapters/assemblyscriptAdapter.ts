import type {
  BuildArtifact,
  CompilerAdapter,
  CompilerBuildRequest,
  CompilerBuildResult,
  CompilerDiagnostic,
  CompilerExecutionOutput,
} from '../contracts';
import {
  ASSEMBLYSCRIPT_ASC_ESM_URL,
  ASSEMBLYSCRIPT_VERSION,
  inspectWasmAbi,
  parseCompilerDiagnostics,
  sha256Hex,
} from '../manifest';

interface AscModule {
  main(
    argv: string[],
    options: {
      readFile?: (filename: string, baseDir: string) => string | null;
      writeFile?: (filename: string, contents: Uint8Array | string, baseDir: string) => void;
      listFiles?: (dirname: string, baseDir: string) => string[];
      stderr?: { write: (s: string) => void };
      stdout?: { write: (s: string) => void };
    },
  ): Promise<{ error: Error | null; stdout: { toString(): string }; stderr: { toString(): string } }>;
  version?: string;
}

function normalizePath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(?:\.\/)+/, '');
}

function joinPosix(baseDir: string, rel: string): string {
  const parts = (baseDir ? `${baseDir}/${rel}` : rel).replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

export class AssemblyScriptCompilerAdapter implements CompilerAdapter {
  public readonly id = 'assemblyscript' as const;
  public readonly version = ASSEMBLYSCRIPT_VERSION;
  public readonly supportedLanguages = ['assemblyscript'] as const;
  private ascMod: AscModule | null = null;
  private cancelled = false;

  private async ensureAsc(onProgress?: (label: string) => void): Promise<AscModule> {
    if (this.ascMod) return this.ascMod;
    onProgress?.(`Loading AssemblyScript ${ASSEMBLYSCRIPT_VERSION} compiler...`);
    this.ascMod = (await import(/* @vite-ignore */ ASSEMBLYSCRIPT_ASC_ESM_URL)) as unknown as AscModule;
    return this.ascMod;
  }

  public async compileAndRun(request: CompilerBuildRequest): Promise<CompilerBuildResult> {
    const t0 = performance.now();
    this.cancelled = false;
    const fileMap = new Map<string, string>();
    for (const f of request.files) {
      const clean = normalizePath(f.path);
      if (clean && !clean.includes('..') && !clean.includes('\0')) {
        fileMap.set(clean, f.content);
        if (clean.endsWith('.as')) {
          fileMap.set(clean.replace(/\.as$/, '.ts'), f.content);
        }
      }
    }

    const rawEntry = normalizePath(
      request.entryFile ||
        [...fileMap.keys()].find((p) => /\.(?:as|asc\.ts|ts)$/i.test(p)) ||
        'index.ts',
    );
    const entry = rawEntry.endsWith('.as') ? rawEntry.replace(/\.as$/, '.ts') : rawEntry;
    if (!fileMap.has(entry)) {
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs: Math.round(performance.now() - t0),
        diagnostics: [{ file: entry, line: 1, column: 1, severity: 'error', message: `Entry file not found: ${entry}`, source: this.id }],
        artifacts: [],
        stdout: '',
        stderr: `Entry file not found: ${entry}`,
        error: `Entry file not found: ${entry}`,
      };
    }

    let asc: AscModule;
    try {
      asc = await this.ensureAsc(request.onProgress);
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
        stderr: 'Compilation cancelled.',
        cancelled: true,
        error: 'Cancelled',
      };
    }

    const outputs = new Map<string, Uint8Array | string>();
    let ascStdout = '';
    let ascStderr = '';
    const argv = [entry, '--outFile', 'build.wasm', '--textFile', 'build.wat'];
    if (request.optimize === 'speed') argv.push('-O3');
    else if (request.optimize === 'size') argv.push('-Oz');
    else argv.push('-O0');
    if (request.flags?.length) argv.push(...request.flags);

    request.onProgress?.('Compiling AssemblyScript to WebAssembly...');
    const res = await asc.main(argv, {
      readFile: (filename, baseDir) => {
        const direct = normalizePath(filename);
        if (fileMap.has(direct)) return fileMap.get(direct)!;
        const joined = joinPosix(normalizePath(baseDir), filename);
        if (fileMap.has(joined)) return fileMap.get(joined)!;
        if (fileMap.has(`${joined}.ts`)) return fileMap.get(`${joined}.ts`)!;
        if (fileMap.has(`${joined}.as`)) return fileMap.get(`${joined}.as`)!;
        return null;
      },
      writeFile: (filename, contents) => {
        outputs.set(normalizePath(filename), contents);
      },
      listFiles: (dirname, baseDir) => {
        const prefix = joinPosix(normalizePath(baseDir), dirname);
        return [...fileMap.keys()]
          .filter((p) => !prefix || p.startsWith(`${prefix}/`))
          .map((p) => (prefix ? p.slice(prefix.length + 1) : p));
      },
      stdout: { write: (s) => { ascStdout += String(s ?? ''); } },
      stderr: { write: (s) => { ascStderr += String(s ?? ''); } },
    });

    const compileMs = Math.round(performance.now() - t0);
    const diagnostics: CompilerDiagnostic[] = parseCompilerDiagnostics(ascStderr, this.id, entry);
    const wasmRaw = outputs.get('build.wasm');
    const watRaw = outputs.get('build.wat');

    if (res.error || !(wasmRaw instanceof Uint8Array)) {
      const msg = ascStderr || res.error?.message || 'AssemblyScript compilation failed.';
      if (diagnostics.length === 0) {
        diagnostics.push({ file: entry, line: 1, column: 1, severity: 'error', message: msg.trim(), source: this.id });
      }
      return {
        ok: false,
        toolchainId: this.id,
        language: request.language,
        compileMs,
        diagnostics,
        artifacts: [],
        stdout: ascStdout,
        stderr: msg,
        error: msg,
      };
    }

    const abi = await inspectWasmAbi(wasmRaw);
    const artifacts: BuildArtifact[] = [
      {
        path: 'build.wasm',
        mimeType: 'application/wasm',
        format: abi.isWasiPreview1 ? 'wasi-wasm' : 'wasm',
        bytes: wasmRaw,
        sizeBytes: wasmRaw.byteLength,
        sha256: await sha256Hex(wasmRaw),
        abi,
      },
    ];
    if (typeof watRaw === 'string') {
      const watBytes = new TextEncoder().encode(watRaw);
      artifacts.push({
        path: 'build.wat',
        mimeType: 'text/plain',
        format: 'wat',
        text: watRaw,
        sizeBytes: watBytes.byteLength,
        sha256: await sha256Hex(watBytes),
      });
    }

    let execution: CompilerExecutionOutput | undefined;
    if (request.executeAfterCompile !== false && abi.valid) {
      const runT0 = performance.now();
      try {
        const ab = wasmRaw.buffer.slice(wasmRaw.byteOffset, wasmRaw.byteOffset + wasmRaw.byteLength) as ArrayBuffer;
        const { instance } = await WebAssembly.instantiate(ab, {
          env: {
            abort: (msg: number, file: number, line: number, col: number) => {
              throw new Error(`AssemblyScript abort(${msg}, ${file}, ${line}, ${col})`);
            },
          },
        });
        const exp = instance.exports;
        const callName =
          typeof exp.main === 'function'
            ? 'main'
            : typeof exp.compute === 'function'
              ? 'compute'
              : Object.keys(exp).find((k) => !k.startsWith('__') && typeof exp[k] === 'function');
        let exportedResult: unknown = undefined;
        let runStdout = '';
        if (callName) {
          const numericArgs = (request.args ?? []).map((a) => Number(a)).filter((n) => Number.isFinite(n));
          exportedResult = (exp[callName] as (...xs: number[]) => unknown)(...numericArgs);
          runStdout = `${callName}(${numericArgs.join(', ')}) => ${String(exportedResult)}\n`;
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
        const errMsg = err instanceof Error ? err.message : String(err);
        execution = {
          ran: true,
          ok: false,
          stdout: '',
          stderr: errMsg,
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
      diagnostics,
      artifacts,
      execution,
      stdout: execution?.stdout ?? ascStdout,
      stderr: execution?.stderr ?? ascStderr,
    };
  }

  public cancel(): void {
    this.cancelled = true;
  }

  public dispose(): void {
    this.cancelled = true;
  }
}

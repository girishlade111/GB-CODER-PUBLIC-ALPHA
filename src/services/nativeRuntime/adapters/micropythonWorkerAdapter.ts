import type { ProjectFile } from '../../../types/files';
import {
  analyzePythonEngineCompatibility,
  MICROPYTHON_CDN_PREFIX,
  MICROPYTHON_ESM_BYTES,
  MICROPYTHON_ESM_SHA256,
  MICROPYTHON_ESM_URL,
  MICROPYTHON_PKG_VERSION,
  MICROPYTHON_VERSION,
  MICROPYTHON_WASM_BYTES,
  MICROPYTHON_WASM_SHA256,
  MICROPYTHON_WASM_URL,
} from '../mr10Manifest';
import {
  buildWorkerSecurityPreamble,
  buildWorkerSha256Helper,
  clampNativeOutput,
  DEFAULT_NATIVE_EXECUTION_MS,
  MAX_NATIVE_OUTPUT_BYTES,
  sanitizeNativeEntryPath,
  sanitizeWorkspaceFiles,
} from '../security';
import type {
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
} from '../types';
import { IsolatedWorkerClient } from '../workerClient';

const MICROPYTHON_ALLOWED_PREFIXES = [MICROPYTHON_CDN_PREFIX];

export const MICROPYTHON_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'micropython',
  label: `MicroPython ${MICROPYTHON_VERSION} (WASM)`,
  runtimeName: `@micropython/micropython-webassembly-pyscript@${MICROPYTHON_PKG_VERSION} (MIT, SHA-256 verified)`,
  license: 'MIT',
  supportsTerminalOutput: true,
  supportsHtmlPreview: false,
  supportsInteractiveForms: false,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    `Lightweight MicroPython ${MICROPYTHON_VERSION} subset running inside an opaque-origin sandboxed Web Worker (~450 KB WASM, SHA-256 verified).`,
    'NOT CPython-compatible: scientific packages (numpy, pandas, scipy, matplotlib, scikit-learn), pytest, pydantic, sqlite3, ctypes, and multiprocessing require Pyodide instead.',
    'Supports multi-file imports, virtual filesystem (/workspace), persistent REPL state, sys.argv, and worker-termination cancellation.',
  ],
};

function buildMicroPythonWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(MICROPYTHON_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let mp = null;
let stdoutLines = [];
let stderrLines = [];
let knownPaths = [];

function writeWorkspace(files) {
  if (!mp || !mp.FS) return;
  const FS = mp.FS;
  try { FS.mkdirTree('/workspace'); } catch {}
  for (const oldRel of knownPaths) {
    try { FS.unlink('/workspace/' + oldRel); } catch {}
  }
  const next = [];
  for (const f of (files || [])) {
    const rel = String(f.path || '').replace(/^\\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\\0')) continue;
    const full = '/workspace/' + rel;
    const dir = full.includes('/') ? full.slice(0, full.lastIndexOf('/')) : '/workspace';
    try { FS.mkdirTree(dir); } catch {}
    FS.writeFile(full, String(f.content ?? ''));
    next.push(rel);
  }
  knownPaths = next;
  try {
    mp.runPython("import sys\\nif '/workspace' not in sys.path: sys.path.insert(0, '/workspace')");
  } catch {}
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading MicroPython ${MICROPYTHON_VERSION} WASM...' });
      const [esmResp, wasmResp] = await Promise.all([
        fetch('${MICROPYTHON_ESM_URL}'),
        fetch('${MICROPYTHON_WASM_URL}'),
      ]);
      if (!esmResp.ok) throw new Error('Failed to fetch micropython.mjs: HTTP ' + esmResp.status);
      if (!wasmResp.ok) throw new Error('Failed to fetch micropython.wasm: HTTP ' + wasmResp.status);
      const [esmBuf, wasmBuf] = await Promise.all([esmResp.arrayBuffer(), wasmResp.arrayBuffer()]);
      if (esmBuf.byteLength !== ${MICROPYTHON_ESM_BYTES}) {
        throw new Error('micropython.mjs byte length mismatch: ' + esmBuf.byteLength);
      }
      if (wasmBuf.byteLength !== ${MICROPYTHON_WASM_BYTES}) {
        throw new Error('micropython.wasm byte length mismatch: ' + wasmBuf.byteLength);
      }
      const [esmSha, wasmSha] = await Promise.all([
        __gbSha256Hex__(new Uint8Array(esmBuf)),
        __gbSha256Hex__(new Uint8Array(wasmBuf)),
      ]);
      if (esmSha !== '${MICROPYTHON_ESM_SHA256}') {
        throw new Error('micropython.mjs SHA-256 mismatch: ' + esmSha);
      }
      if (wasmSha !== '${MICROPYTHON_WASM_SHA256}') {
        throw new Error('micropython.wasm SHA-256 mismatch: ' + wasmSha);
      }
      const esmBlob = new Blob([esmBuf], { type: 'application/javascript' });
      const esmUrl = URL.createObjectURL(esmBlob);
      let mod;
      try {
        mod = await import(esmUrl);
      } finally {
        URL.revokeObjectURL(esmUrl);
      }
      const wasmBytes = new Uint8Array(wasmBuf);
      let wasmBin = '';
      for (let i = 0; i < wasmBytes.length; i += 0x8000) {
        wasmBin += String.fromCharCode.apply(null, wasmBytes.subarray(i, i + 0x8000));
      }
      const wasmDataUrl = 'data:application/wasm;base64,' + btoa(wasmBin);
      mp = await mod.loadMicroPython({
        url: wasmDataUrl,
        stdout: (line) => stdoutLines.push(String(line ?? '')),
        stderr: (line) => stderrLines.push(String(line ?? '')),
        linebuffer: true,
      });
      writeWorkspace((payload && payload.files) || []);
      const version = String(mp.version || '${MICROPYTHON_VERSION}');
      self.postMessage({ kind: 'response', id, ok: true, result: { version, sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      writeWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: knownPaths.length } });
      return;
    }

    if (method === 'execute') {
      if (!mp) throw new Error('MicroPython runtime is not initialized.');
      stdoutLines = [];
      stderrLines = [];
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        writeWorkspace(payload.files);
      }
      const mode = (payload && payload.mode) || 'script';
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const entryFile = (payload && payload.entryFile) ? String(payload.entryFile).replace(/^\\/+/, '') : 'main.py';
      const codeOverride = payload && typeof payload.code === 'string' ? payload.code : null;

      let exitCode = 0;
      let cellResult = undefined;
      try {
        const argvJson = JSON.stringify([entryFile, ...args]);
        mp.runPython(
          'import sys\\n_gb_argv = ' + argvJson + '\\ntry:\\n sys.argv.clear()\\n sys.argv.extend(_gb_argv)\\nexcept Exception:\\n try:\\n  sys.argv = _gb_argv\\n except Exception:\\n  pass',
        );
        if (mode === 'repl' || mode === 'cell') {
          const snippet = codeOverride ?? '';
          const lines = snippet.split('\\n');
          const last = lines[lines.length - 1].trim();
          const isExpr = Boolean(
            last &&
            !/^(?:import|from|def|class|if|for|while|with|try|except|finally|print|del|return|raise|pass|break|continue)\\b/.test(last) &&
            !/^[a-zA-Z_][a-zA-Z0-9_]*\\s*=(?!=)/.test(last),
          );
          if (isExpr && lines.length > 1) {
            await mp.runPythonAsync(lines.slice(0, -1).join('\\n'));
            await mp.runPythonAsync(
              'try:\\n _gb_r = eval(' + JSON.stringify(last) + ')\\n if _gb_r is not None:\\n  print("__GB_EXPR__:" + repr(_gb_r))\\nexcept Exception:\\n ' + last,
            );
          } else {
            const ret = await mp.runPythonAsync(snippet);
            if (ret !== undefined && ret !== null) {
              cellResult = String(ret);
            } else if (isExpr) {
              mp.runPython(
                'try:\\n _gb_r = eval(' + JSON.stringify(last) + ')\\n if _gb_r is not None:\\n  print("__GB_EXPR__:" + repr(_gb_r))\\nexcept Exception:\\n pass',
              );
            }
          }
          const filtered = [];
          for (const line of stdoutLines) {
            if (line.startsWith('__GB_EXPR__:')) {
              cellResult = line.slice('__GB_EXPR__:'.length);
            } else {
              filtered.push(line);
            }
          }
          stdoutLines = filtered;
        } else {
          let source = codeOverride;
          if (source === null) {
            try {
              const bytes = mp.FS.readFile('/workspace/' + entryFile);
              source = new TextDecoder().decode(bytes);
            } catch {
              throw new Error('Entry file not found in MicroPython VFS: ' + entryFile);
            }
          }
          await mp.runPythonAsync(source);
        }
      } catch (pyErr) {
        exitCode = 1;
        stderrLines.push(pyErr && pyErr.message ? pyErr.message : String(pyErr));
      }
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: stdoutLines.join('\\n') + (stdoutLines.length ? '\\n' : ''),
          stderr: stderrLines.join('\\n') + (stderrLines.length ? '\\n' : ''),
          exitCode,
          cellExpressionResult: cellResult,
          durationMs,
        },
      });
      return;
    }

    throw new Error('Unknown MicroPython worker method: ' + method);
  } catch (err) {
    self.postMessage({
      kind: 'response',
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
`;
}

export class MicroPythonWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'micropython' as const;
  public readonly capabilities = MICROPYTHON_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      this.worker = new IsolatedWorkerClient(
        buildMicroPythonWorkerScript,
        false,
        MICROPYTHON_ALLOWED_PREFIXES,
      );
    }
    return this.worker;
  }

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    if (this.initialized && this.worker?.isAlive()) return;
    const compat = analyzePythonEngineCompatibility(files);
    if (compat.cpythonOnlyImports.length > 0) {
      onLog({
        level: 'warn',
        message: `MicroPython compatibility note: detected CPython/Pyodide modules (${compat.cpythonOnlyImports.join(', ')}). Switch to Pyodide for full CPython ecosystem support.`,
      });
    }
    const safeFiles = sanitizeWorkspaceFiles(files);
    onLog({ level: 'info', message: `Initializing MicroPython ${MICROPYTHON_VERSION} WASM (SHA-256 verified)...` });
    await this.ensureWorker().call('init', { files: safeFiles }, 60_000, onLog, onProgress);
    this.initialized = true;
    onLog({ level: 'success', message: `MicroPython ${MICROPYTHON_VERSION} ready.` });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.initialized || !this.worker?.isAlive()) return;
    await this.worker.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 15_000);
  }

  public async execute(
    request: NativeExecutionRequest & { _files?: ProjectFile[] },
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const start = Date.now();
    if (!this.initialized || !this.worker?.isAlive()) {
      await this.init(request._files ?? [], onLog);
    }
    let entryFile = 'main.py';
    if (request.entryFile) {
      try {
        entryFile = sanitizeNativeEntryPath(request.entryFile, 'main.py');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: Date.now() - start, error: msg };
      }
    }
    try {
      const res = await this.ensureWorker().call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        cellExpressionResult?: string;
        durationMs: number;
      }>(
        'execute',
        {
          files: request._files ? sanitizeWorkspaceFiles(request._files) : undefined,
          entryFile,
          mode: request.mode ?? 'script',
          code: request.code,
          args: request.args ?? [],
        },
        this.capabilities.maxExecutionMs,
        onLog,
      );
      const stdout = clampNativeOutput(res.stdout, this.capabilities.maxOutputBytes);
      const stderr = clampNativeOutput(res.stderr, this.capabilities.maxOutputBytes);
      const ok = res.exitCode === 0;
      if (stdout.text) onLog({ level: 'info', message: stdout.text.trimEnd() });
      if (stderr.text) onLog({ level: ok ? 'warn' : 'error', message: stderr.text.trimEnd() });
      return {
        ok,
        stdout: stdout.text,
        stderr: stderr.text,
        exitCode: res.exitCode,
        cellExpressionResult: res.cellExpressionResult,
        durationMs: res.durationMs,
        truncated: stdout.truncated || stderr.truncated,
        error: ok ? undefined : (stderr.text || `MicroPython exited with code ${res.exitCode}`),
        metadata: { engine: 'micropython-wasm', version: MICROPYTHON_VERSION, cpythonCompatible: false },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const stderr = clampNativeOutput(message, this.capabilities.maxOutputBytes);
      onLog({ level: 'error', message: stderr.text });
      return {
        ok: false,
        stdout: '',
        stderr: stderr.text,
        exitCode: 1,
        durationMs: Date.now() - start,
        truncated: stderr.truncated,
        error: stderr.text,
      };
    }
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.initialized = false;
    if (this.worker) {
      this.worker.cancel('MicroPython execution cancelled (worker terminated).', onLog);
      this.worker = null;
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
    this.initialized = false;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

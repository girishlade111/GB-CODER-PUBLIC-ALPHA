import type { ProjectFile } from '../../../types/files';
import {
  buildWorkerSecurityPreamble,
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

const PYODIDE_BASE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.8/full/';

export const PYTHON_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'python',
  label: 'Python 3.12 (Pyodide)',
  runtimeName: 'Pyodide v0.27.8 (CPython 3.12 WebAssembly)',
  license: 'MPL-2.0 / PSF',
  supportsTerminalOutput: true,
  supportsHtmlPreview: false,
  supportsInteractiveForms: false,
  supportsPackages: true,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: false,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Runs CPython 3.12 in an isolated Web Worker via Pyodide WebAssembly.',
    'Supports Python standard library modules, multi-file workspace imports, and Pyodide prebuilt pure-Python/WASM packages (e.g. numpy).',
    'Unsupported: native C extensions not compiled for Pyodide (e.g. torch, psycopg2, lxml native), raw TCP/UDP sockets, subprocesses, multiprocessing, and arbitrary outbound network access.',
  ],
};

function buildPyodideWorkerScript(): string {
  const security = buildWorkerSecurityPreamble([PYODIDE_BASE_URL]);
  return `
${security}
let loadPyodideFn = null;
let pyodide = null;
let loadedPackages = new Set();
let stdoutChunks = [];
let stderrChunks = [];
let outputBytes = 0;
let outputTruncated = false;
const MAX_OUTPUT = ${MAX_NATIVE_OUTPUT_BYTES};

function resetBuffers() {
  stdoutChunks = [];
  stderrChunks = [];
  outputBytes = 0;
  outputTruncated = false;
}

function pushChunk(target, line) {
  if (outputTruncated) return;
  const text = String(line ?? '');
  if (outputBytes + text.length > MAX_OUTPUT) {
    outputTruncated = true;
    target.push(text.slice(0, Math.max(0, MAX_OUTPUT - outputBytes)));
    return;
  }
  outputBytes += text.length + 1;
  target.push(text);
}

function writeWorkspace(files) {
  if (!pyodide) return;
  pyodide.FS.mkdirTree('/workspace');
  for (const file of files || []) {
    const clean = String(file.path || '').replace(/^\\/+/, '');
    if (!clean || clean.includes('..')) continue;
    const fullPath = '/workspace/' + clean;
    const slash = fullPath.lastIndexOf('/');
    if (slash > 0) {
      pyodide.FS.mkdirTree(fullPath.slice(0, slash));
    }
    pyodide.FS.writeFile(fullPath, String(file.content ?? ''));
  }
}

async function ensureRequirements(files) {
  const reqFile = (files || []).find((f) => String(f.path || '').toLowerCase() === 'requirements.txt');
  if (!reqFile || !reqFile.content) return;
  const specs = String(reqFile.content)
    .split(/\\r?\\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean)
    .map((line) => line.split(/[<>=!~\\[\\s]/)[0].trim().toLowerCase())
    .filter((name) => /^[a-z0-9._-]+$/i.test(name) && !loadedPackages.has(name));

  for (const pkg of specs) {
    self.postMessage({ kind: 'progress', label: 'Loading Pyodide package: ' + pkg });
    try {
      await pyodide.loadPackage([pkg]);
      loadedPackages.add(pkg);
      self.postMessage({ kind: 'log', level: 'success', message: 'Loaded Pyodide package: ' + pkg });
    } catch (err) {
      const msg = 'Package "' + pkg + '" is not available as a prebuilt Pyodide WASM wheel (native binary extensions and PyPI network installs are disabled in sandbox). ' + (err && err.message ? err.message : '');
      pushChunk(stderrChunks, '[package warning] ' + msg);
      self.postMessage({ kind: 'log', level: 'warn', message: msg });
    }
  }
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading Pyodide WASM runtime...' });
      if (!loadPyodideFn) {
        const mod = await import('${PYODIDE_BASE_URL}pyodide.mjs');
        loadPyodideFn = mod.loadPyodide;
      }
      pyodide = await loadPyodideFn({
        indexURL: '${PYODIDE_BASE_URL}',
        stdout: (line) => pushChunk(stdoutChunks, line),
        stderr: (line) => pushChunk(stderrChunks, line),
      });
      writeWorkspace(payload && payload.files);
      await ensureRequirements(payload && payload.files);
      self.postMessage({ kind: 'response', id, ok: true, result: { ready: true } });
      return;
    }

    if (method === 'syncFiles') {
      if (pyodide) {
        writeWorkspace(payload && payload.files);
      }
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true } });
      return;
    }

    if (method === 'execute') {
      if (!pyodide) throw new Error('Pyodide runtime not initialized.');
      const t0 = performance.now();
      resetBuffers();
      const files = (payload && payload.files) || [];
      writeWorkspace(files);
      await ensureRequirements(files);

      const rawEntry = String((payload && payload.entryFile) || 'main.py').trim();
      if (!rawEntry || /^[a-zA-Z]:|^[/\\\\]/.test(rawEntry) || rawEntry.includes('..') || rawEntry.includes('\\0')) {
        throw new Error('Unsafe entry path rejected: ' + rawEntry);
      }
      const entryFile = rawEntry.replace(/^(?:\\.\\/)+/, '');
      const fullEntry = '/workspace/' + entryFile;
      let exists = true;
      try {
        pyodide.FS.stat(fullEntry);
      } catch {
        exists = false;
      }
      if (!exists) {
        throw new Error('Python entrypoint not found: ' + entryFile);
      }

      const runnerPy = \`
import importlib, os, runpy, sys, traceback
os.chdir('/workspace')
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
importlib.invalidate_caches()
for _m in list(sys.modules.keys()):
    _mod = sys.modules.get(_m)
    _file = getattr(_mod, '__file__', None)
    if isinstance(_file, str) and _file.startswith('/workspace') and _m != '__main__':
        del sys.modules[_m]
_exit_code = 0
try:
    runpy.run_path(\${JSON.stringify(fullEntry)}, run_name='__main__')
except SystemExit as _exc:
    _code = _exc.code
    _exit_code = int(_code) if isinstance(_code, int) else (0 if _code is None else 1)
except Exception:
    traceback.print_exc()
    _exit_code = 1
_exit_code
\`;
      const exitCode = await pyodide.runPythonAsync(runnerPy);
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: stdoutChunks.join('\\n'),
          stderr: stderrChunks.join('\\n'),
          exitCode: Number(exitCode) || 0,
          durationMs,
          truncated: outputTruncated,
        },
      });
      return;
    }

    throw new Error('Unknown Python worker method: ' + method);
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

export class PyodideWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'python' as const;
  public readonly capabilities = PYTHON_CAPABILITIES;
  private client = new IsolatedWorkerClient(buildPyodideWorkerScript, false, [PYODIDE_BASE_URL]);

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    const safeFiles = sanitizeWorkspaceFiles(files);
    onLog({ level: 'info', message: 'Initializing Pyodide 0.27.8 WebAssembly runtime...' });
    await this.client.call('init', { files: safeFiles }, 150_000, onLog, onProgress);
    onLog({ level: 'success', message: 'Python 3.12 (Pyodide) runtime ready.' });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.client.isAlive()) return;
    await this.client.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 10_000);
  }

  public async execute(
    request: NativeExecutionRequest,
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const safeFiles = sanitizeWorkspaceFiles(
      (request as NativeExecutionRequest & { _files?: ProjectFile[] })._files ?? [],
    );
    let entryFile: string;
    try {
      entryFile = sanitizeNativeEntryPath(request.entryFile || 'main.py');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ level: 'error', message: msg });
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        exitCode: 1,
        durationMs: 0,
        error: msg,
      };
    }
    onLog({ level: 'info', message: `python ${entryFile}` });

    try {
      const res = await this.client.call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        durationMs: number;
        truncated?: boolean;
      }>(
        'execute',
        { entryFile, files: safeFiles },
        this.capabilities.maxExecutionMs,
        onLog,
      );

      const outClamped = clampNativeOutput(res.stdout || '');
      const errClamped = clampNativeOutput(res.stderr || '');
      const ok = res.exitCode === 0;
      if (outClamped.text) {
        onLog({ level: ok ? 'info' : 'warn', message: outClamped.text });
      }
      if (errClamped.text) {
        onLog({ level: 'error', message: errClamped.text });
      }
      return {
        ok,
        stdout: outClamped.text,
        stderr: errClamped.text,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        truncated: Boolean(res.truncated || outClamped.truncated || errClamped.truncated),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ level: 'error', message: msg });
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        exitCode: 1,
        durationMs: 0,
        error: msg,
      };
    }
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.client.cancel('Python execution cancelled; worker terminated.', onLog);
  }

  public async reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.client.terminate();
    this.client = new IsolatedWorkerClient(buildPyodideWorkerScript, false, [PYODIDE_BASE_URL]);
    await this.init(files, onLog, onProgress);
  }

  public dispose(): void {
    this.client.terminate();
  }
}

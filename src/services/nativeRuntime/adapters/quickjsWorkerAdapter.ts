import type { ProjectFile } from '../../../types/files';
import {
  QUICKJS_CORE_ESM_URL,
  QUICKJS_CORE_PREFIX,
  QUICKJS_SYNC_EM_URL,
  QUICKJS_SYNC_FFI_URL,
  QUICKJS_SYNC_PREFIX,
  QUICKJS_SYNC_WASM_BYTES,
  QUICKJS_SYNC_WASM_SHA256,
  QUICKJS_SYNC_WASM_URL,
  QUICKJS_VERSION,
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

const QUICKJS_ALLOWED_PREFIXES = [
  QUICKJS_CORE_PREFIX,
  QUICKJS_SYNC_PREFIX,
  'https://cdn.jsdelivr.net/npm/@jitl/quickjs-ffi-types@0.32.0/',
];

const DEFAULT_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_STACK_BYTES = 1024 * 1024;

export const QUICKJS_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'quickjs',
  label: `QuickJS WASM (${QUICKJS_VERSION})`,
  runtimeName: `quickjs-emscripten@${QUICKJS_VERSION} (MIT, SHA-256 verified)`,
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
    'Isolated ES2023 JavaScript VM running inside QuickJS WASM (opaque-origin sandboxed Web Worker, SHA-256 verified).',
    'Enforces explicit memory limit (default 64 MB), stack limit (1 MB), and deterministic interrupt handler.',
    'Supports ES modules from workspace VFS and Promise/async job draining.',
    'NO unrestricted host/DOM access, NO fetch/WebSocket/fs host bindings, and NO Node.js standard library compatibility.',
  ],
};

function buildQuickJsWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(QUICKJS_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let qjsModule = null;
let workspaceMap = new Map();

function normalizeRel(p) {
  const clean = String(p || '').replace(/\\\\/g, '/').replace(/^\\/+/, '').replace(/^(?:\\.\\/)+/, '');
  if (!clean || clean.includes('..') || clean.includes('\\0')) return null;
  return clean;
}

function resolveModulePath(baseName, requestedName) {
  const req = String(requestedName || '').trim();
  if (/^https?:|^node:|^data:|^blob:/i.test(req)) {
    throw new Error('External or Node.js module import blocked in QuickJS sandbox: ' + req);
  }
  const cleanReq = normalizeRel(req);
  if (!cleanReq) throw new Error('Unsafe module path rejected: ' + req);
  if (workspaceMap.has(cleanReq)) return cleanReq;
  const baseDir = baseName && baseName.includes('/') ? baseName.slice(0, baseName.lastIndexOf('/')) : '';
  const parts = (req.startsWith('./') || req.startsWith('../'))
    ? (baseDir ? baseDir + '/' + req : req).split('/')
    : cleanReq.split('/');
  const resolved = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!resolved.length) throw new Error('Module path traversal rejected: ' + req);
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  const candidate = resolved.join('/');
  if (workspaceMap.has(candidate)) return candidate;
  if (workspaceMap.has(candidate + '.js')) return candidate + '.js';
  if (workspaceMap.has(candidate + '.mjs')) return candidate + '.mjs';
  throw new Error('Module not found in QuickJS workspace VFS: ' + req);
}

function setWorkspace(files) {
  const next = new Map();
  for (const f of (files || [])) {
    const rel = normalizeRel(f.path);
    if (!rel) continue;
    next.set(rel, String(f.content ?? ''));
  }
  workspaceMap = next;
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading QuickJS ${QUICKJS_VERSION} WASM...' });
      const [coreMod, ffiMod, emMod, wasmResp] = await Promise.all([
        import('${QUICKJS_CORE_ESM_URL}'),
        import('${QUICKJS_SYNC_FFI_URL}'),
        import('${QUICKJS_SYNC_EM_URL}'),
        fetch('${QUICKJS_SYNC_WASM_URL}'),
      ]);
      if (!wasmResp.ok) throw new Error('Failed to fetch QuickJS wasm: HTTP ' + wasmResp.status);
      const wasmBuf = await wasmResp.arrayBuffer();
      if (wasmBuf.byteLength !== ${QUICKJS_SYNC_WASM_BYTES}) {
        throw new Error('QuickJS WASM byte length mismatch: ' + wasmBuf.byteLength);
      }
      const actualSha = await __gbSha256Hex__(new Uint8Array(wasmBuf));
      if (actualSha !== '${QUICKJS_SYNC_WASM_SHA256}') {
        throw new Error('QuickJS WASM SHA-256 verification failed: ' + actualSha);
      }
      const wasmBytes = new Uint8Array(wasmBuf);
      const variant = {
        type: 'sync',
        importFFI: async () => ffiMod.QuickJSFFI,
        importModuleLoader: async () => (opts) => emMod.default({ ...opts, wasmBinary: wasmBytes }),
      };
      qjsModule = await coreMod.newQuickJSWASMModuleFromVariant(variant);
      setWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${QUICKJS_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      setWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: workspaceMap.size } });
      return;
    }

    if (method === 'execute') {
      if (!qjsModule) throw new Error('QuickJS runtime is not initialized.');
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        setWorkspace(payload.files);
      }
      const entryFile = normalizeRel((payload && payload.entryFile) || 'main.js') || 'main.js';
      const mode = (payload && payload.mode) || 'script';
      const memoryLimitBytes = Number((payload && payload.memoryLimitBytes) || ${DEFAULT_MEMORY_LIMIT_BYTES});
      const interruptMs = Number((payload && payload.interruptMs) || ${DEFAULT_NATIVE_EXECUTION_MS});
      const deadline = Date.now() + interruptMs;

      let source = payload && typeof payload.code === 'string' ? payload.code : null;
      if (source === null) {
        if (!workspaceMap.has(entryFile)) {
          throw new Error('Entry file not found in QuickJS workspace VFS: ' + entryFile);
        }
        source = workspaceMap.get(entryFile);
      }

      const stdout = [];
      const stderr = [];
      const runtime = qjsModule.newRuntime();
      let ctx = null;
      try {
        runtime.setMemoryLimit(memoryLimitBytes);
        runtime.setMaxStackSize(${DEFAULT_MAX_STACK_BYTES});
        runtime.setInterruptHandler(() => Date.now() > deadline);
        runtime.setModuleLoader(
          (moduleName) => {
            const key = normalizeRel(moduleName);
            if (!key || !workspaceMap.has(key)) {
              return { error: new Error('Module not found in VFS: ' + moduleName) };
            }
            return workspaceMap.get(key);
          },
          (baseModuleName, requestedName) => {
            try {
              return resolveModulePath(baseModuleName, requestedName);
            } catch (err) {
              return { error: err };
            }
          },
        );

        ctx = runtime.newContext();
        const formatVal = (h) => {
          const d = ctx.dump(h);
          if (typeof d === 'string') return d;
          try { return JSON.stringify(d); } catch { return String(d); }
        };
        const logFn = ctx.newFunction('log', (...handles) => {
          stdout.push(handles.map(formatVal).join(' '));
        });
        const warnFn = ctx.newFunction('warn', (...handles) => {
          stderr.push('[warn] ' + handles.map(formatVal).join(' '));
        });
        const errorFn = ctx.newFunction('error', (...handles) => {
          stderr.push(handles.map(formatVal).join(' '));
        });
        const consoleObj = ctx.newObject();
        ctx.setProp(consoleObj, 'log', logFn);
        ctx.setProp(consoleObj, 'info', logFn);
        ctx.setProp(consoleObj, 'warn', warnFn);
        ctx.setProp(consoleObj, 'error', errorFn);
        ctx.setProp(ctx.global, 'console', consoleObj);
        logFn.dispose();
        warnFn.dispose();
        errorFn.dispose();
        consoleObj.dispose();

        const isModule = mode === 'module' || entryFile.endsWith('.mjs') || /^\\s*(?:import|export)\\b/m.test(source);
        const evalRes = ctx.evalCode(source, entryFile, isModule ? { type: 'module' } : { type: 'global' });
        let exitCode = 0;
        let cellResult = undefined;
        if (evalRes.error) {
          exitCode = 1;
          const dumped = ctx.dump(evalRes.error);
          evalRes.error.dispose();
          stderr.push(dumped && dumped.message ? (dumped.name ? dumped.name + ': ' + dumped.message : dumped.message) : String(dumped));
        } else {
          if (mode === 'repl' || mode === 'cell') {
            const val = ctx.dump(evalRes.value);
            if (val !== undefined) cellResult = typeof val === 'string' ? val : JSON.stringify(val);
          }
          evalRes.value.dispose();
        }

        // Drain async microtask / Promise jobs with bounded iteration guard
        let jobCount = 0;
        while (runtime.hasPendingJob() && jobCount < 1024) {
          if (Date.now() > deadline) {
            exitCode = 1;
            stderr.push('QuickJS execution interrupted: timeout exceeded while draining async jobs.');
            break;
          }
          const jobRes = runtime.executePendingJob();
          if (jobRes.error) {
            exitCode = 1;
            const errObj = ctx.dump(jobRes.error);
            jobRes.error.dispose();
            stderr.push(errObj && errObj.message ? String(errObj.message) : String(errObj));
          } else {
            jobRes.value.dispose();
          }
          jobCount += 1;
        }

        const durationMs = Math.round(performance.now() - t0);
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            stdout: stdout.join('\\n') + (stdout.length ? '\\n' : ''),
            stderr: stderr.join('\\n') + (stderr.length ? '\\n' : ''),
            exitCode,
            cellExpressionResult: cellResult,
            jobsDrained: jobCount,
            durationMs,
          },
        });
      } finally {
        if (ctx) ctx.dispose();
        runtime.dispose();
      }
      return;
    }

    throw new Error('Unknown QuickJS worker method: ' + method);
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

export class QuickJsWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'quickjs' as const;
  public readonly capabilities = QUICKJS_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      this.worker = new IsolatedWorkerClient(
        buildQuickJsWorkerScript,
        false,
        QUICKJS_ALLOWED_PREFIXES,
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
    onLog({ level: 'info', message: `Initializing QuickJS WASM ${QUICKJS_VERSION} (SHA-256 verified)...` });
    await this.ensureWorker().call('init', { files: sanitizeWorkspaceFiles(files) }, 60_000, onLog, onProgress);
    this.initialized = true;
    onLog({ level: 'success', message: `QuickJS WASM ${QUICKJS_VERSION} ready (isolated, no host DOM/Node).` });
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
    let entryFile = 'main.js';
    if (request.entryFile) {
      try {
        entryFile = sanitizeNativeEntryPath(request.entryFile, 'main.js');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: Date.now() - start, error: msg };
      }
    }
    const interruptMs = Math.min(request.interruptMs ?? this.capabilities.maxExecutionMs, 60_000);
    try {
      const res = await this.ensureWorker().call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        cellExpressionResult?: string;
        jobsDrained?: number;
        durationMs: number;
      }>(
        'execute',
        {
          files: request._files ? sanitizeWorkspaceFiles(request._files) : undefined,
          entryFile,
          mode: request.mode ?? 'script',
          code: request.code,
          memoryLimitBytes: request.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES,
          interruptMs,
        },
        interruptMs + 5_000,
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
        error: ok ? undefined : (stderr.text || `QuickJS exited with code ${res.exitCode}`),
        metadata: { engine: 'quickjs-wasm', version: QUICKJS_VERSION, jobsDrained: res.jobsDrained ?? 0 },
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
      this.worker.cancel('QuickJS execution cancelled (worker terminated).', onLog);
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

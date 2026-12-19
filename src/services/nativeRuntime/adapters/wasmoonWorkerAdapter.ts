import type { ProjectFile } from '../../../types/files';
import {
  evaluateLuaWorkspace,
  WASMOON_CDN_PREFIX,
  WASMOON_ESM_URL,
  WASMOON_LUA_VERSION,
  WASMOON_VERSION,
  WASMOON_WASM_BYTES,
  WASMOON_WASM_SHA256,
  WASMOON_WASM_URL,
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

const WASMOON_ALLOWED_PREFIXES = [WASMOON_CDN_PREFIX];

export const WASMOON_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'wasmoon',
  label: `Wasmoon (Lua ${WASMOON_LUA_VERSION} WASM)`,
  runtimeName: `wasmoon@${WASMOON_VERSION} (Lua ${WASMOON_LUA_VERSION}, MIT, SHA-256 verified)`,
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
    `Lua ${WASMOON_LUA_VERSION} compiled to WebAssembly (~272 KB, SHA-256 verified) inside an opaque-origin sandboxed Web Worker.`,
    'Supports multi-file require() from workspace VFS, persistent REPL state, host interop bindings (safe data values), and pure-Lua dependencies.',
    'LÖVE/Love2D browser ports (love.js / SDL2 / OpenAL / LuaJIT) are NOT supported.',
    'No native C Lua modules (LuaSocket, LuaFileSystem native binaries, LuaRocks network installs).',
  ],
};

function buildWasmoonWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(WASMOON_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let factory = null;
let engine = null;
let stdoutLines = [];
let stderrLines = [];
let knownPaths = [];

async function mountWorkspace(files) {
  if (!factory) return;
  const next = [];
  for (const f of (files || [])) {
    const rel = String(f.path || '').replace(/^\\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\\0')) continue;
    await factory.mountFile(rel, String(f.content ?? ''));
    next.push(rel);
  }
  knownPaths = next;
  if (engine) {
    try {
      await engine.doString("package.path = './?.lua;./?/init.lua;/?.lua;/?/init.lua;lib/?.lua;lib/?/init.lua;' .. package.path");
    } catch {}
  }
}

async function createLuaEngine(hostInterop) {
  if (engine) {
    try { engine.global.close(); } catch {}
  }
  engine = await factory.createEngine({
    openStandardLibs: true,
    injectObjects: false,
    enableProxy: true,
  });
  engine.global.set('print', (...args) => {
    stdoutLines.push(args.map((a) => (typeof a === 'object' && a !== null ? JSON.stringify(a) : String(a))).join('\\t'));
  });
  if (hostInterop && typeof hostInterop === 'object') {
    engine.global.set('__gb_host__', hostInterop);
  }
  await engine.doString("package.path = './?.lua;./?/init.lua;/?.lua;/?/init.lua;lib/?.lua;lib/?/init.lua;' .. package.path");
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading Wasmoon Lua ${WASMOON_LUA_VERSION} WASM...' });
      const [mod, wasmResp] = await Promise.all([
        import('${WASMOON_ESM_URL}'),
        fetch('${WASMOON_WASM_URL}'),
      ]);
      if (!wasmResp.ok) throw new Error('Failed to fetch wasmoon glue.wasm: HTTP ' + wasmResp.status);
      const wasmBuf = await wasmResp.arrayBuffer();
      if (wasmBuf.byteLength !== ${WASMOON_WASM_BYTES}) {
        throw new Error('Wasmoon glue.wasm byte length mismatch: ' + wasmBuf.byteLength);
      }
      const actualSha = await __gbSha256Hex__(new Uint8Array(wasmBuf));
      if (actualSha !== '${WASMOON_WASM_SHA256}') {
        throw new Error('Wasmoon glue.wasm SHA-256 mismatch: ' + actualSha);
      }
      const wasmBytes = new Uint8Array(wasmBuf);
      let wasmBin = '';
      for (let i = 0; i < wasmBytes.length; i += 0x8000) {
        wasmBin += String.fromCharCode.apply(null, wasmBytes.subarray(i, i + 0x8000));
      }
      const wasmDataUrl = 'data:application/wasm;base64,' + btoa(wasmBin);
      factory = new mod.LuaFactory(wasmDataUrl);
      await createLuaEngine(payload && payload.hostInterop);
      await mountWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${WASMOON_VERSION}', luaVersion: '${WASMOON_LUA_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      await mountWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: knownPaths.length } });
      return;
    }

    if (method === 'execute') {
      if (!factory || !engine) throw new Error('Wasmoon runtime is not initialized.');
      stdoutLines = [];
      stderrLines = [];
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        await mountWorkspace(payload.files);
      }
      if (payload && payload.hostInterop && typeof payload.hostInterop === 'object') {
        engine.global.set('__gb_host__', payload.hostInterop);
      }
      const mode = (payload && payload.mode) || 'script';
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const entryFile = (payload && payload.entryFile) ? String(payload.entryFile).replace(/^\\/+/, '') : 'main.lua';
      const codeOverride = payload && typeof payload.code === 'string' ? payload.code : null;

      let exitCode = 0;
      let cellResult = undefined;
      try {
        await engine.doString('arg = ' + ('{' + args.map((a) => JSON.stringify(a)).join(',') + '}'));
        if (mode === 'repl' || mode === 'cell') {
          const ret = await engine.doString(codeOverride ?? '');
          if (ret !== undefined && ret !== null) cellResult = typeof ret === 'string' ? ret : JSON.stringify(ret);
        } else if (codeOverride !== null) {
          await engine.doString(codeOverride);
        } else {
          await engine.doFile(entryFile);
        }
      } catch (luaErr) {
        exitCode = 1;
        stderrLines.push(luaErr && luaErr.message ? luaErr.message : String(luaErr));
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

    throw new Error('Unknown Wasmoon worker method: ' + method);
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

export class WasmoonWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'wasmoon' as const;
  public readonly capabilities = WASMOON_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      this.worker = new IsolatedWorkerClient(buildWasmoonWorkerScript, false, WASMOON_ALLOWED_PREFIXES);
    }
    return this.worker;
  }

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    if (this.initialized && this.worker?.isAlive()) return;
    const evalRes = evaluateLuaWorkspace(files);
    if (evalRes.usesLove2d) {
      onLog({ level: 'warn', message: evalRes.love2dEvaluation.summary });
    }
    onLog({ level: 'info', message: `Initializing Wasmoon (Lua ${WASMOON_LUA_VERSION} WASM, SHA-256 verified)...` });
    await this.ensureWorker().call('init', { files: sanitizeWorkspaceFiles(files) }, 60_000, onLog, onProgress);
    this.initialized = true;
    onLog({ level: 'success', message: `Wasmoon ${WASMOON_VERSION} (Lua ${WASMOON_LUA_VERSION}) ready.` });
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
    let entryFile = 'main.lua';
    if (request.entryFile) {
      try {
        entryFile = sanitizeNativeEntryPath(request.entryFile, 'main.lua');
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
          hostInterop: request.hostInterop,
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
        error: ok ? undefined : (stderr.text || `Wasmoon exited with code ${res.exitCode}`),
        metadata: { engine: 'wasmoon', version: WASMOON_VERSION, luaVersion: WASMOON_LUA_VERSION },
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
      this.worker.cancel('Wasmoon execution cancelled (worker terminated).', onLog);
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

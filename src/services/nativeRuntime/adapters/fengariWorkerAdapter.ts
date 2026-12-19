import type { ProjectFile } from '../../../types/files';
import {
  evaluateLuaWorkspace,
  FENGARI_CDN_PREFIX,
  FENGARI_LUA_VERSION,
  FENGARI_UMD_BYTES,
  FENGARI_UMD_SHA256,
  FENGARI_UMD_URL,
  FENGARI_VERSION,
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

const FENGARI_ALLOWED_PREFIXES = [FENGARI_CDN_PREFIX];

export const FENGARI_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'fengari',
  label: `Fengari (Lua ${FENGARI_LUA_VERSION} JS)`,
  runtimeName: `fengari-web@${FENGARI_VERSION} (Lua ${FENGARI_LUA_VERSION}, MIT, SHA-256 verified)`,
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
    `Pure-JavaScript Lua ${FENGARI_LUA_VERSION} VM (~220 KB, zero WebAssembly required, SHA-256 verified) inside an opaque-origin sandboxed Web Worker.`,
    'Supports multi-file require() from workspace VFS, persistent REPL state, and pure-Lua dependencies.',
    'Slower than Wasmoon WASM for compute-heavy loops; Lua 5.4 syntax (<const>, <close>) requires Wasmoon.',
    'LÖVE/Love2D browser ports (love.js / SDL2 / OpenAL / LuaJIT) are NOT supported.',
    'No native C Lua modules or LuaRocks network installs.',
  ],
};

function buildFengariWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(FENGARI_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let fengari = null;
let L = null;
let stdoutLines = [];
let stderrLines = [];
let workspaceMap = new Map();

function setWorkspace(files) {
  const next = new Map();
  for (const f of (files || [])) {
    const rel = String(f.path || '').replace(/^\\/+/, '').replace(/^(?:\\.\\/)+/, '');
    if (!rel || rel.includes('..') || rel.includes('\\0')) continue;
    next.set(rel, String(f.content ?? ''));
  }
  workspaceMap = next;
}

function captureConsole(fn) {
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  console.log = (...args) => stdoutLines.push(args.map(String).join(' '));
  console.warn = (...args) => stderrLines.push('[warn] ' + args.map(String).join(' '));
  console.error = (...args) => stderrLines.push(args.map(String).join(' '));
  try {
    return fn();
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origErr;
  }
}

function installVfsRequire() {
  if (!fengari || !L) return;
  const { lua, lauxlib, to_luastring, to_jsstring } = fengari;
  const loader = (state) => {
    const modName = to_jsstring(lauxlib.luaL_checkstring(state, 1));
    const candidates = [
      modName,
      modName + '.lua',
      modName.replace(/\\./g, '/') + '.lua',
      modName.replace(/\\./g, '/') + '/init.lua',
      'lib/' + modName.replace(/\\./g, '/') + '.lua',
    ];
    for (const c of candidates) {
      if (workspaceMap.has(c)) {
        const src = workspaceMap.get(c);
        const status = lauxlib.luaL_loadbuffer(state, to_luastring(src), null, to_luastring('@' + c));
        if (status !== lua.LUA_OK) {
          return lua.lua_error(state);
        }
        return 1;
      }
    }
    lua.lua_pushstring(state, to_luastring('\\n\\tno file in VFS for module ' + modName));
    return 1;
  };
  lua.lua_getglobal(L, to_luastring('package'));
  lua.lua_getfield(L, -1, to_luastring('searchers'));
  const len = lua.lua_rawlen(L, -1);
  // Shift built-in searchers so VFS searcher runs right after preload (index 2)
  for (let i = len; i >= 2; i--) {
    lua.lua_rawgeti(L, -1, i);
    lua.lua_rawseti(L, -2, i + 1);
  }
  lua.lua_pushjsfunction(L, loader);
  lua.lua_rawseti(L, -2, 2);
  lua.lua_pop(L, 2);
}

function initLuaState(hostInterop) {
  const { lauxlib, lualib, lua, to_luastring } = fengari;
  L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  // Override print to reliably capture output without relying on console differences
  lua.lua_pushjsfunction(L, (state) => {
    const n = lua.lua_gettop(state);
    const parts = [];
    for (let i = 1; i <= n; i++) {
      lua.lua_getglobal(state, to_luastring('tostring'));
      lua.lua_pushvalue(state, i);
      lua.lua_call(state, 1, 1);
      parts.push(fengari.to_jsstring(lua.lua_tostring(state, -1)));
      lua.lua_pop(state, 1);
    }
    stdoutLines.push(parts.join('\\t'));
    return 0;
  });
  lua.lua_setglobal(L, to_luastring('print'));
  if (hostInterop && typeof hostInterop === 'object') {
    lua.lua_pushjsfunction(L, (state) => {
      lua.lua_pushstring(state, to_luastring(JSON.stringify(hostInterop)));
      return 1;
    });
    lua.lua_setglobal(L, to_luastring('__gb_host_json__'));
  }
  installVfsRequire();
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading Fengari Lua ${FENGARI_LUA_VERSION}...' });
      const resp = await fetch('${FENGARI_UMD_URL}');
      if (!resp.ok) throw new Error('Failed to fetch fengari-web.js: HTTP ' + resp.status);
      const buf = await resp.arrayBuffer();
      if (buf.byteLength !== ${FENGARI_UMD_BYTES}) {
        throw new Error('fengari-web.js byte length mismatch: ' + buf.byteLength);
      }
      const actualSha = await __gbSha256Hex__(new Uint8Array(buf));
      if (actualSha !== '${FENGARI_UMD_SHA256}') {
        throw new Error('fengari-web.js SHA-256 mismatch: ' + actualSha);
      }
      const src = new TextDecoder().decode(buf);
      const modObj = { exports: {} };
      const fn = new Function('module', 'exports', 'self', 'window', src + '\\n;return (typeof fengari !== "undefined" ? fengari : module.exports);');
      // Provide minimal window alias so fengari-web attaches cleanly in worker
      fengari = fn(modObj, modObj.exports, self, self);
      if (!fengari || !fengari.lauxlib) {
        fengari = self.fengari || modObj.exports;
      }
      if (!fengari || !fengari.lauxlib) {
        throw new Error('Failed to load Fengari exports in worker.');
      }
      setWorkspace((payload && payload.files) || []);
      initLuaState(payload && payload.hostInterop);
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${FENGARI_VERSION}', luaVersion: '${FENGARI_LUA_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      setWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: workspaceMap.size } });
      return;
    }

    if (method === 'execute') {
      if (!fengari || !L) throw new Error('Fengari runtime is not initialized.');
      stdoutLines = [];
      stderrLines = [];
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        setWorkspace(payload.files);
      }
      const { lua, lauxlib, to_luastring, to_jsstring } = fengari;
      const mode = (payload && payload.mode) || 'script';
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const entryFile = (payload && payload.entryFile) ? String(payload.entryFile).replace(/^\\/+/, '') : 'main.lua';
      let source = payload && typeof payload.code === 'string' ? payload.code : null;
      if (source === null) {
        if (!workspaceMap.has(entryFile)) {
          throw new Error('Entry file not found in Fengari VFS: ' + entryFile);
        }
        source = workspaceMap.get(entryFile);
      }

      let exitCode = 0;
      let cellResult = undefined;
      captureConsole(() => {
        const argCode = 'arg = {' + args.map((a) => JSON.stringify(a)).join(',') + '}';
        lauxlib.luaL_dostring(L, to_luastring(argCode));
        const exprCandidate = (mode === 'repl' || mode === 'cell') ? ('return ' + source) : null;
        let loaded = exprCandidate ? lauxlib.luaL_loadbuffer(L, to_luastring(exprCandidate), null, to_luastring('=repl')) : -1;
        if (loaded !== lua.LUA_OK) {
          if (exprCandidate) lua.lua_pop(L, 1);
          loaded = lauxlib.luaL_loadbuffer(L, to_luastring(source), null, to_luastring('@' + entryFile));
        }
        if (loaded !== lua.LUA_OK) {
          exitCode = 1;
          stderrLines.push(to_jsstring(lua.lua_tostring(L, -1)));
          lua.lua_pop(L, 1);
          return;
        }
        const baseTop = lua.lua_gettop(L) - 1;
        const status = lua.lua_pcall(L, 0, lua.LUA_MULTRET, 0);
        if (status !== lua.LUA_OK) {
          exitCode = 1;
          stderrLines.push(to_jsstring(lua.lua_tostring(L, -1)));
          lua.lua_pop(L, 1);
          return;
        }
        const retCount = lua.lua_gettop(L) - baseTop;
        if ((mode === 'repl' || mode === 'cell') && retCount > 0) {
          lua.lua_getglobal(L, to_luastring('tostring'));
          lua.lua_pushvalue(L, -2);
          if (lua.lua_pcall(L, 1, 1, 0) === lua.LUA_OK) {
            cellResult = to_jsstring(lua.lua_tostring(L, -1));
            lua.lua_pop(L, 1);
          }
          lua.lua_pop(L, retCount);
        } else if (retCount > 0) {
          lua.lua_pop(L, retCount);
        }
      });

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

    throw new Error('Unknown Fengari worker method: ' + method);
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

export class FengariWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'fengari' as const;
  public readonly capabilities = FENGARI_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      this.worker = new IsolatedWorkerClient(buildFengariWorkerScript, false, FENGARI_ALLOWED_PREFIXES);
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
    onLog({ level: 'info', message: `Initializing Fengari (Lua ${FENGARI_LUA_VERSION} pure JS, SHA-256 verified)...` });
    await this.ensureWorker().call('init', { files: sanitizeWorkspaceFiles(files) }, 60_000, onLog, onProgress);
    this.initialized = true;
    onLog({ level: 'success', message: `Fengari ${FENGARI_VERSION} (Lua ${FENGARI_LUA_VERSION}) ready.` });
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
        error: ok ? undefined : (stderr.text || `Fengari exited with code ${res.exitCode}`),
        metadata: { engine: 'fengari', version: FENGARI_VERSION, luaVersion: FENGARI_LUA_VERSION },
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
      this.worker.cancel('Fengari execution cancelled (worker terminated).', onLog);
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

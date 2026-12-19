import type { ProjectFile } from '../../../types/files';
import {
  SWIPL_CDN_PREFIX,
  SWIPL_DATA_BYTES,
  SWIPL_DATA_SHA256,
  SWIPL_DATA_URL,
  SWIPL_VERSION,
  SWIPL_WASM_BYTES,
  SWIPL_WASM_SHA256,
  SWIPL_WASM_URL,
  SWIPL_WEB_JS_URL,
} from '../mr10Manifest';
import {
  buildWorkerSecurityPreamble,
  buildWorkerSha256Helper,
  clampNativeOutput,
  DEFAULT_NATIVE_EXECUTION_MS,
  MAX_NATIVE_OUTPUT_BYTES,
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

const SWIPL_ALLOWED_PREFIXES = [SWIPL_CDN_PREFIX];
const DEFAULT_MAX_SOLUTIONS = 100;

export const SWI_PROLOG_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'swi-prolog',
  label: `SWI-Prolog ${SWIPL_VERSION} (WASM)`,
  runtimeName: `swipl-wasm@${SWIPL_VERSION} (BSD-2-Clause, SHA-256 verified)`,
  license: 'BSD-2-Clause',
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
    `Runs SWI-Prolog (${SWIPL_VERSION}) via swipl-wasm inside an opaque-origin sandboxed Web Worker (SHA-256 verified).`,
    'Supports consulting workspace .pl files, facts, rules, queries, backtracking, DCGs, and local Pengines-compatible JSON request envelopes.',
    'Remote Pengines HTTP servers and outbound sockets are unsupported (blocked by sandbox CSP).',
  ],
};

function buildSwiPrologWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(SWIPL_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let swipl = null;
let stdoutLines = [];
let stderrLines = [];
let knownPaths = [];

function writeWorkspace(files) {
  if (!swipl || !swipl.FS) return;
  const FS = swipl.FS;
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
}

function serializeTerm(val) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.map(serializeTerm);
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === '$tag' && typeof v === 'string') { out[k] = v; continue; }
      if (k.startsWith('$')) continue;
      out[k] = serializeTerm(v);
    }
    return out;
  }
  return String(val);
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading SWI-Prolog ${SWIPL_VERSION} WASM...' });
      const [jsResp, wasmResp, dataResp] = await Promise.all([
        fetch('${SWIPL_WEB_JS_URL}'),
        fetch('${SWIPL_WASM_URL}'),
        fetch('${SWIPL_DATA_URL}'),
      ]);
      if (!jsResp.ok) throw new Error('Failed to fetch swipl-web.js: HTTP ' + jsResp.status);
      if (!wasmResp.ok) throw new Error('Failed to fetch swipl-web.wasm: HTTP ' + wasmResp.status);
      if (!dataResp.ok) throw new Error('Failed to fetch swipl-web.data: HTTP ' + dataResp.status);
      const [jsText, wasmBuf, dataBuf] = await Promise.all([jsResp.text(), wasmResp.arrayBuffer(), dataResp.arrayBuffer()]);
      if (wasmBuf.byteLength !== ${SWIPL_WASM_BYTES}) {
        throw new Error('swipl-web.wasm byte length mismatch: ' + wasmBuf.byteLength);
      }
      if (dataBuf.byteLength !== ${SWIPL_DATA_BYTES}) {
        throw new Error('swipl-web.data byte length mismatch: ' + dataBuf.byteLength);
      }
      const [wasmSha, dataSha] = await Promise.all([
        __gbSha256Hex__(new Uint8Array(wasmBuf)),
        __gbSha256Hex__(new Uint8Array(dataBuf)),
      ]);
      if (wasmSha !== '${SWIPL_WASM_SHA256}') {
        throw new Error('swipl-web.wasm SHA-256 mismatch: ' + wasmSha);
      }
      if (dataSha !== '${SWIPL_DATA_SHA256}') {
        throw new Error('swipl-web.data SHA-256 mismatch: ' + dataSha);
      }

      const factory = new Function(jsText + '\\n;return SWIPL;')();
      const wasmBytes = new Uint8Array(wasmBuf);
      const dataBytes = new Uint8Array(dataBuf);
      let dataBin = '';
      for (let i = 0; i < dataBytes.length; i += 0x8000) {
        dataBin += String.fromCharCode.apply(null, dataBytes.subarray(i, i + 0x8000));
      }
      const dataUrl = 'data:application/octet-stream;base64,' + btoa(dataBin);
      swipl = await factory({
        arguments: ['-q'],
        wasmBinary: wasmBytes,
        getPreloadedPackage: () => dataBuf,
        locateFile: (file) => {
          if (file.endsWith('.data')) return dataUrl;
          if (file.endsWith('.wasm')) return '${SWIPL_WASM_URL}';
          return '${SWIPL_CDN_PREFIX}dist/swipl/' + file;
        },
        print: (txt) => stdoutLines.push(String(txt ?? '')),
        printErr: (txt) => stderrLines.push(String(txt ?? '')),
      });
      writeWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${SWIPL_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      writeWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: knownPaths.length } });
      return;
    }

    if (method === 'execute') {
      if (!swipl) throw new Error('SWI-Prolog runtime is not initialized.');
      stdoutLines = [];
      stderrLines = [];
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        writeWorkspace(payload.files);
      }

      const mode = (payload && payload.mode) || 'query';
      const maxSolutions = Math.max(1, Math.min(Number((payload && payload.maxSolutions) || ${DEFAULT_MAX_SOLUTIONS}), 1000));
      const solutions = [];
      let exitCode = 0;

      try {
        // Ensure standard list/DCG support is available if bundled
        try { await swipl.prolog.call('use_module(library(lists)).'); } catch {}
        // Consult workspace .pl files requested or entryFile
        const toConsult = [];
        if (payload && payload.entryFile) {
          const rel = String(payload.entryFile).replace(/^\\/+/, '');
          if (rel.toLowerCase().endsWith('.pl') && knownPaths.includes(rel)) {
            toConsult.push('/workspace/' + rel);
          }
        } else {
          for (const p of knownPaths) {
            if (p.toLowerCase().endsWith('.pl')) toConsult.push('/workspace/' + p);
          }
        }
        for (const fullPath of toConsult) {
          await swipl.prolog.call("consult('" + fullPath.replace(/'/g, "\\\\'") + "').");
        }
        if (payload && typeof payload.code === 'string' && payload.code.trim()) {
          const srcPath = '/workspace/__inline_program.pl';
          swipl.FS.writeFile(srcPath, payload.code);
          await swipl.prolog.call("consult('" + srcPath + "').");
        }

        const goal = String((payload && payload.query) || '').trim().replace(/\\.+$/, '');
        if (goal) {
          const q = swipl.prolog.query(goal);
          let count = 0;
          try {
            while (count < maxSolutions) {
              const step = q.next();
              if (!step) break;
              if (step.value && step.value.error) {
                throw new Error(String(step.value.message || step.value.error));
              }
              if (step.value !== undefined && step.value !== null && (!step.done || step.value.$tag === 'bindings' || typeof step.value === 'object')) {
                solutions.push(serializeTerm(step.value));
                count += 1;
              }
              if (step.done) break;
            }
          } finally {
            try { q.close?.(); } catch {}
          }
          if (mode === 'pengine') {
            stdoutLines.push(JSON.stringify({
              event: 'success',
              data: solutions,
              more: solutions.length >= maxSolutions,
              local: true,
            }));
          } else {
            stdoutLines.push(solutions.length ? JSON.stringify(solutions, null, 2) : 'false.');
          }
        } else {
          stdoutLines.push('Consulted ' + toConsult.length + ' Prolog file(s).');
        }
      } catch (plErr) {
        exitCode = 1;
        stderrLines.push(plErr && plErr.message ? plErr.message : String(plErr));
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
          solutions,
          durationMs,
        },
      });
      return;
    }

    throw new Error('Unknown SWI-Prolog worker method: ' + method);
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

export class SwiPrologWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'swi-prolog' as const;
  public readonly capabilities = SWI_PROLOG_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      this.worker = new IsolatedWorkerClient(buildSwiPrologWorkerScript, false, SWIPL_ALLOWED_PREFIXES);
    }
    return this.worker;
  }

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    if (this.initialized && this.worker?.isAlive()) return;
    onLog({ level: 'info', message: `Initializing SWI-Prolog ${SWIPL_VERSION} WASM (BSD-2-Clause, SHA-256 verified)...` });
    await this.ensureWorker().call('init', { files: sanitizeWorkspaceFiles(files) }, 60_000, onLog, onProgress);
    this.initialized = true;
    onLog({ level: 'success', message: `SWI-Prolog ${SWIPL_VERSION} ready.` });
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
    try {
      const res = await this.ensureWorker().call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        solutions?: Array<Record<string, unknown>>;
        durationMs: number;
      }>(
        'execute',
        {
          files: request._files ? sanitizeWorkspaceFiles(request._files) : undefined,
          entryFile: request.entryFile,
          code: request.code,
          query: request.query,
          mode: request.mode ?? 'query',
          maxSolutions: request.maxSolutions ?? DEFAULT_MAX_SOLUTIONS,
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
        solutions: res.solutions,
        durationMs: res.durationMs,
        truncated: stdout.truncated || stderr.truncated,
        error: ok ? undefined : (stderr.text || `SWI-Prolog exited with code ${res.exitCode}`),
        metadata: { engine: 'swi-prolog-wasm', version: SWIPL_VERSION, penginesLocal: true },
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
      this.worker.cancel('SWI-Prolog execution cancelled (worker terminated).', onLog);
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

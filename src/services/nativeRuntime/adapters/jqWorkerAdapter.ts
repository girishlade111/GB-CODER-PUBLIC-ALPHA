import type { ProjectFile } from '../../../types/files';
import {
  buildWorkerSecurityPreamble,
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

const JQ_CDN_PREFIX = 'https://cdn.jsdelivr.net/npm/jq-wasm@3.0.0-jq-1.8.2/';
const JQ_MODULE_URL = `${JQ_CDN_PREFIX}+esm`;
const JQ_WASM_URL = `${JQ_CDN_PREFIX}dist/build/jq.wasm`;

export const JQ_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'jq',
  label: 'jq 1.8.2 (WASM)',
  runtimeName: 'jq-wasm 3.0.0-jq-1.8.2 (jq 1.8.2 WebAssembly)',
  license: 'MIT',
  supportsTerminalOutput: true,
  supportsHtmlPreview: false,
  supportsInteractiveForms: false,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: false,
  experimental: false,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Runs authentic upstream jq 1.8.2 compiled to WebAssembly via jq-wasm inside an isolated Web Worker.',
    'Single-document JSON input processing with genuine jq syntax errors and flags (-r, -c, -S).',
    'Unsupported: shell piping, external file imports outside workspace JSON, and arbitrary network access.',
  ],
};

function buildJqWorkerScript(): string {
  const security = buildWorkerSecurityPreamble([JQ_CDN_PREFIX]);
  return `
${security}
let loadJqFn = null;
let jq = null;
let workspaceFiles = [];

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Loading jq 1.8.2 WASM binary...' });
      if (!loadJqFn) {
        const mod = await import('${JQ_MODULE_URL}');
        loadJqFn = mod.loadJq;
      }
      jq = await loadJqFn({ wasmURL: '${JQ_WASM_URL}' });
      workspaceFiles = (payload && payload.files) || [];
      self.postMessage({ kind: 'response', id, ok: true, result: { version: jq.version } });
      return;
    }

    if (method === 'syncFiles') {
      workspaceFiles = (payload && payload.files) || [];
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true } });
      return;
    }

    if (method === 'execute') {
      if (!jq) throw new Error('jq WASM runtime not initialized.');
      const t0 = performance.now();
      workspaceFiles = (payload && payload.files) || workspaceFiles;

      const filterExpr = String((payload && payload.filterExpr) || '.');
      const inputJson = String((payload && payload.inputJson) || '{}');
      const flags = Array.isArray(payload && payload.flags) ? payload.flags.map(String) : [];

      const res = jq.raw(inputJson, filterExpr, flags);
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: String(res.stdout ?? ''),
          stderr: String(res.stderr ?? ''),
          exitCode: Number(res.exitCode ?? 0),
          durationMs,
        },
      });
      return;
    }

    throw new Error('Unknown jq worker method: ' + method);
  } catch (err) {
    const stderr = err && typeof err.stderr === 'string' && err.stderr
      ? err.stderr
      : (err && err.message ? err.message : String(err));
    if (method === 'execute') {
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: '',
          stderr,
          exitCode: err && typeof err.exitCode === 'number' ? err.exitCode : 1,
          durationMs: 0,
        },
      });
      return;
    }
    self.postMessage({
      kind: 'response',
      id,
      ok: false,
      error: stderr,
    });
  }
};
`;
}

export class JqWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'jq' as const;
  public readonly capabilities = JQ_CAPABILITIES;
  private client = new IsolatedWorkerClient(buildJqWorkerScript, false, [JQ_CDN_PREFIX]);

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    onLog({ level: 'info', message: 'Initializing jq 1.8.2 WebAssembly runtime...' });
    const res = await this.client.call<{ version?: string }>(
      'init',
      { files: sanitizeWorkspaceFiles(files) },
      30_000,
      onLog,
      onProgress,
    );
    onLog({
      level: 'success',
      message: `jq WASM ready (${res?.version || 'jq-1.8.2'}).`,
    });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.client.isAlive()) return;
    await this.client.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 10_000);
  }

  public async execute(
    request: NativeExecutionRequest,
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const files = sanitizeWorkspaceFiles(
      (request as NativeExecutionRequest & { _files?: ProjectFile[] })._files ?? [],
    );

    const filterFile =
      files.find((f) => f.path === request.entryFile) ||
      files.find((f) => f.path.toLowerCase() === 'filter.jq') ||
      files.find((f) => f.path.toLowerCase().endsWith('.jq'));
    const reqInputClean = (request.jqInputPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const reqInputBase = reqInputClean.split('/').pop() || '';
    const inputFile =
      files.find((f) => f.path === request.jqInputPath) ||
      (reqInputClean ? files.find((f) => f.path === reqInputClean || reqInputClean.endsWith(`/${f.path}`)) : undefined) ||
      (reqInputBase ? files.find((f) => f.path.split('/').pop() === reqInputBase) : undefined) ||
      files.find((f) => f.path.toLowerCase() === 'input.json') ||
      files.find((f) => f.path.toLowerCase().endsWith('.json') && f.path !== 'package.json');

    const filterExpr = request.jqFilter ?? filterFile?.content ?? '.';
    const inputJson =
      typeof request.jqInputJson === 'string'
        ? request.jqInputJson
        : (inputFile?.content ?? '{}');

    onLog({
      level: 'info',
      message: `jq ${request.jqFlags?.join(' ') || ''} '${filterExpr.trim().split('\n')[0]}' ${typeof request.jqInputJson === 'string' ? '<inline-json>' : (inputFile?.path || '<input>')}`,
    });

    try {
      const res = await this.client.call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        durationMs: number;
      }>(
        'execute',
        { filterExpr, inputJson, flags: request.jqFlags ?? [] },
        this.capabilities.maxExecutionMs,
        onLog,
      );

      const outClamped = clampNativeOutput(res.stdout || '');
      const errClamped = clampNativeOutput(res.stderr || '');
      const ok = res.exitCode === 0;
      if (outClamped.text) {
        onLog({ level: ok ? 'success' : 'warn', message: outClamped.text });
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
        truncated: outClamped.truncated || errClamped.truncated,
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
    this.client.cancel('jq execution cancelled; worker terminated.', onLog);
  }

  public async reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.client.terminate();
    this.client = new IsolatedWorkerClient(buildJqWorkerScript, false, [JQ_CDN_PREFIX]);
    await this.init(files, onLog, onProgress);
  }

  public dispose(): void {
    this.client.terminate();
  }
}

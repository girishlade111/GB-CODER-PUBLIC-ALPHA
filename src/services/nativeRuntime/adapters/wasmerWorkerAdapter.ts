import type { ProjectFile } from '../../../types/files';
import {
  isValidWasmerPackageRef,
  WASMER_CDN_PREFIX,
  WASMER_ESM_URL,
  WASMER_LICENSE_SPDX,
  WASMER_SDK_VERSION,
  WASMER_WASM_BYTES,
  WASMER_WASM_SHA256,
  WASMER_WASM_URL,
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

const WASMER_ALLOWED_PREFIXES = [WASMER_CDN_PREFIX];

export const WASMER_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'wasmer',
  label: `Wasmer JS SDK ${WASMER_SDK_VERSION}`,
  runtimeName: `@wasmer/sdk@${WASMER_SDK_VERSION} (${WASMER_LICENSE_SPDX}, SHA-256 verified)`,
  license: WASMER_LICENSE_SPDX,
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
    `Runs WASI/WASIX WebAssembly modules in a cross-origin-isolated Web Worker via @wasmer/sdk@${WASMER_SDK_VERSION} (MIT, SHA-256 verified).`,
    'Requires HTTPS secure context, COOP/COEP headers, and SharedArrayBuffer.',
    'External registry package pulls and outbound sockets are blocked by worker sandbox network policy (no remote execution fallback).',
    'Unsupported: native OS executables (ELF/Mach-O/PE) and uncompiled source scripts.',
  ],
};

function buildWasmerWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(WASMER_ALLOWED_PREFIXES, { allowBlobWorkers: true });
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let sdk = null;
let workspaceFiles = [];

function decodeBase64(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function buildDirectory(files) {
  const dir = new sdk.Directory();
  for (const f of (files || [])) {
    const rel = String(f.path || '').replace(/^\\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\\0')) continue;
    const parts = rel.split('/').filter(Boolean);
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? cur + '/' + parts[i] : parts[i];
      try { await dir.createDir(cur); } catch {}
    }
    await dir.writeFile(rel, String(f.content ?? ''));
  }
  return dir;
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading Wasmer JS SDK ${WASMER_SDK_VERSION}...' });
      const [mod, wasmResp] = await Promise.all([
        import('${WASMER_ESM_URL}'),
        fetch('${WASMER_WASM_URL}'),
      ]);
      if (!wasmResp.ok) throw new Error('Failed to fetch wasmer_js_bg.wasm: HTTP ' + wasmResp.status);
      const wasmBuf = await wasmResp.arrayBuffer();
      if (wasmBuf.byteLength !== ${WASMER_WASM_BYTES}) {
        throw new Error('Wasmer WASM byte length mismatch: expected ${WASMER_WASM_BYTES}, got ' + wasmBuf.byteLength);
      }
      const actualSha = await __gbSha256Hex__(new Uint8Array(wasmBuf));
      if (actualSha !== '${WASMER_WASM_SHA256}') {
        throw new Error('Wasmer WASM SHA-256 verification failed: got ' + actualSha);
      }
      self.postMessage({ kind: 'progress', label: 'Initializing Wasmer WASI/WASIX runtime...' });
      await mod.init({ module: new Uint8Array(wasmBuf) });
      sdk = mod;
      workspaceFiles = (payload && payload.files) || [];
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${WASMER_SDK_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      workspaceFiles = (payload && payload.files) || [];
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: workspaceFiles.length } });
      return;
    }

    if (method === 'execute') {
      if (!sdk) throw new Error('Wasmer runtime is not initialized.');
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        workspaceFiles = payload.files;
      }
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const stdinText = typeof (payload && payload.stdin) === 'string' ? payload.stdin : undefined;
      const cwd = (payload && typeof payload.cwd === 'string' && payload.cwd.startsWith('/')) ? payload.cwd : '/workspace';

      if (payload && payload.packageRef) {
        throw new Error('External Wasmer registry downloads are blocked by sandbox network policy. Load a local .wasm module binary instead.');
      }

      let wasmBytes = null;
      if (payload && payload.wasmBase64) {
        wasmBytes = decodeBase64(payload.wasmBase64);
      } else if (payload && payload.entryFile) {
        const rel = String(payload.entryFile).replace(/^\\/+/, '');
        if (!rel.toLowerCase().endsWith('.wasm')) {
          throw new Error('Wasmer executes compiled WASI/WASIX .wasm modules only. Native OS executables and source scripts are unsupported.');
        }
        const entry = workspaceFiles.find((f) => String(f.path || '').replace(/^\\/+/, '') === rel);
        if (!entry) {
          throw new Error('WASM module not found in workspace: ' + rel);
        }
        wasmBytes = new TextEncoder().encode(entry.content);
      } else {
        throw new Error('No WASI/WASIX .wasm module provided to Wasmer runtime.');
      }

      const dir = await buildDirectory(workspaceFiles);
      const module = await WebAssembly.compile(wasmBytes);
      const instance = await sdk.runWasix(module, {
        args,
        cwd,
        env: { HOME: '/workspace', PWD: '/workspace', ...((payload && payload.env) || {}) },
        mount: { '/workspace': dir },
      });

      if (stdinText !== undefined && instance.stdin) {
        try {
          const writer = instance.stdin.getWriter();
          await writer.write(new TextEncoder().encode(stdinText));
          await writer.close();
        } catch {}
      }

      const out = await instance.wait();
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: new TextDecoder().decode(out.stdoutBytes || new Uint8Array()),
          stderr: new TextDecoder().decode(out.stderrBytes || new Uint8Array()),
          exitCode: Number(out.code ?? (out.ok ? 0 : 1)),
          reason: out.ok ? 'exited' : 'error',
          durationMs,
        },
      });
      return;
    }

    throw new Error('Unknown Wasmer worker method: ' + method);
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

export class WasmerWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'wasmer' as const;
  public readonly capabilities = WASMER_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      this.worker = new IsolatedWorkerClient(
        buildWasmerWorkerScript,
        true,
        WASMER_ALLOWED_PREFIXES,
        'dedicated-worker',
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
    if (typeof SharedArrayBuffer === 'undefined') {
      throw new Error('Wasmer JS SDK requires SharedArrayBuffer and cross-origin isolation (COOP/COEP).');
    }
    onLog({ level: 'info', message: `Initializing Wasmer JS SDK ${WASMER_SDK_VERSION} (MIT, SHA-256 verified)...` });
    await this.ensureWorker().call(
      'init',
      { files: sanitizeWorkspaceFiles(files) },
      90_000,
      onLog,
      onProgress,
    );
    this.initialized = true;
    onLog({ level: 'success', message: `Wasmer JS SDK ${WASMER_SDK_VERSION} ready.` });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.initialized || !this.worker?.isAlive()) return;
    await this.worker.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 20_000);
  }

  public async execute(
    request: NativeExecutionRequest & { _files?: ProjectFile[] },
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const start = Date.now();
    if (request.packageRef && !isValidWasmerPackageRef(request.packageRef)) {
      return {
        ok: false,
        stdout: '',
        stderr: `Invalid Wasmer package reference: "${request.packageRef}". Expected "namespace/name[@version]".`,
        exitCode: 1,
        durationMs: Date.now() - start,
        error: 'Invalid package reference',
      };
    }

    if (!this.initialized || !this.worker?.isAlive()) {
      await this.init(request._files ?? [], onLog);
    }

    try {
      const res = await this.ensureWorker().call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        reason?: string;
        durationMs: number;
      }>(
        'execute',
        {
          files: request._files ? sanitizeWorkspaceFiles(request._files) : undefined,
          entryFile: request.entryFile,
          wasmBase64: request.wasmBase64,
          packageRef: request.packageRef,
          args: request.args ?? [],
          stdin: request.stdin,
          cwd: request.cwd,
          env: request.env,
        },
        this.capabilities.maxExecutionMs + 5_000,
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
        durationMs: res.durationMs,
        truncated: stdout.truncated || stderr.truncated,
        error: ok ? undefined : (stderr.text || `Process exited with code ${res.exitCode}`),
        metadata: { reason: res.reason ?? 'exited', sdkVersion: WASMER_SDK_VERSION },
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
      this.worker.cancel('Wasmer execution cancelled (worker terminated).', onLog);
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

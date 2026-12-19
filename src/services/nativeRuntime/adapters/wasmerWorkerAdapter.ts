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
  WASMER_WORKER_URL,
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
  supportsPackages: true,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Runs WASI/WASIX WebAssembly modules in a cross-origin-isolated Web Worker via @wasmer/sdk@0.19.1.',
    'Requires HTTPS secure context, COOP/COEP headers, and SharedArrayBuffer.',
    'Sandbox network mode is strictly disabled (no outbound TCP/DNS/HTTP egress or remote execution fallback).',
    'Unsupported: native OS executables (ELF/Mach-O/PE), host syscalls, and unpinned external registry pulls unless explicitly allowed.',
    'License: Modified MIT — commercial products with >1M MAU or >$1M monthly revenue must display "Wasmer" prominently.',
  ],
};

function buildWasmerWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(WASMER_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let wasmer = null;
let sandbox = null;
let knownWorkspacePaths = [];

function decodeBase64(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function ensureParentDirs(fs, fullPath) {
  const parts = fullPath.split('/').filter(Boolean);
  let cur = '';
  for (let i = 0; i < parts.length - 1; i++) {
    cur += '/' + parts[i];
    try { await fs.mkdir(cur, { recursive: true }); } catch {}
  }
}

async function syncWorkspaceFs(files) {
  if (!sandbox) return;
  const fs = sandbox.fs;
  try { await fs.mkdir('/workspace', { recursive: true }); } catch {}
  const nextPaths = [];
  for (const oldRel of knownWorkspacePaths) {
    try { await fs.remove('/workspace/' + oldRel, { recursive: true }); } catch {}
  }
  for (const f of (files || [])) {
    const rel = String(f.path || '').replace(/^\\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\\0')) continue;
    const full = '/workspace/' + rel;
    await ensureParentDirs(fs, full);
    await fs.writeText(full, String(f.content ?? ''));
    nextPaths.push(rel);
  }
  knownWorkspacePaths = nextPaths;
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
      if (!wasmResp.ok) throw new Error('Failed to fetch wasmer_sdk_js_bg.wasm: HTTP ' + wasmResp.status);
      const wasmBuf = await wasmResp.arrayBuffer();
      if (wasmBuf.byteLength !== ${WASMER_WASM_BYTES}) {
        throw new Error('Wasmer WASM byte length mismatch: expected ${WASMER_WASM_BYTES}, got ' + wasmBuf.byteLength);
      }
      const actualSha = await __gbSha256Hex__(new Uint8Array(wasmBuf));
      if (actualSha !== '${WASMER_WASM_SHA256}') {
        throw new Error('Wasmer WASM SHA-256 verification failed: got ' + actualSha);
      }
      self.postMessage({ kind: 'progress', label: 'Initializing Wasmer WASI/WASIX runtime...' });
      wasmer = await mod.Wasmer.create({
        wasm: new Uint8Array(wasmBuf),
        workerUrl: '${WASMER_WORKER_URL}',
        cache: 'memory',
        parallelism: 2,
        outputBytes: ${MAX_NATIVE_OUTPUT_BYTES},
      });
      sandbox = await wasmer.sandboxes.create({
        network: { mode: 'disabled' },
        env: { HOME: '/workspace', PWD: '/workspace' },
      });
      await syncWorkspaceFs((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${WASMER_SDK_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      await syncWorkspaceFs((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: knownWorkspacePaths.length } });
      return;
    }

    if (method === 'execute') {
      if (!wasmer || !sandbox) throw new Error('Wasmer runtime is not initialized.');
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        await syncWorkspaceFs(payload.files);
      }
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const stdin = typeof (payload && payload.stdin) === 'string' ? payload.stdin : undefined;
      const cwd = (payload && typeof payload.cwd === 'string' && payload.cwd.startsWith('/')) ? payload.cwd : '/workspace';
      const timeoutMs = Number((payload && payload.timeoutMs) || ${DEFAULT_NATIVE_EXECUTION_MS});

      let pkg = null;
      if (payload && payload.wasmBase64) {
        const bytes = decodeBase64(payload.wasmBase64);
        pkg = await wasmer.packages.load(bytes);
      } else if (payload && payload.packageRef) {
        throw new Error('External Wasmer registry downloads are blocked by opaque sandbox network policy. Load a local .wasm module binary instead.');
      } else if (payload && payload.entryFile) {
        const rel = String(payload.entryFile).replace(/^\\/+/, '');
        if (!rel.toLowerCase().endsWith('.wasm')) {
          throw new Error('Wasmer executes compiled WASI/WASIX .wasm modules only. Native OS executables and source scripts are unsupported.');
        }
        const bytes = await sandbox.fs.readFile('/workspace/' + rel);
        pkg = await wasmer.packages.load(bytes);
      } else {
        throw new Error('No WASI/WASIX .wasm module provided to Wasmer runtime.');
      }

      await sandbox.installPackage(pkg);
      const cmd = sandbox.command(pkg, args, {
        cwd,
        env: (payload && payload.env) || {},
      });
      const proc = await cmd.spawn({
        stdin: stdin !== undefined ? 'pipe' : 'closed',
        stdout: 'pipe',
        stderr: 'pipe',
        timeoutMs,
        outputBytes: ${MAX_NATIVE_OUTPUT_BYTES},
      });
      if (stdin !== undefined && proc.stdin) {
        await proc.stdin.write(stdin);
        await proc.stdin.close();
      }
      const decoder = new TextDecoder();
      const readAll = async (stream) => {
        if (!stream) return '';
        let acc = '';
        for await (const chunk of stream) {
          acc += decoder.decode(chunk, { stream: true });
        }
        return acc + decoder.decode();
      };
      const [pipedOut, pipedErr, out] = await Promise.all([
        readAll(proc.stdout),
        readAll(proc.stderr),
        proc.wait({ check: false }),
      ]);
      const stdoutText = pipedOut || out.stdout.text();
      const stderrText = pipedErr || out.stderr.text();
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: stdoutText,
          stderr: stderrText,
          exitCode: Number(out.exitCode ?? (out.ok ? 0 : 1)),
          reason: String(out.reason || 'exited'),
          truncated: Boolean(out.stdout.truncated || out.stderr.truncated),
          durationMs,
        },
      });
      return;
    }

    if (method === 'dispose') {
      try { if (sandbox) await sandbox.close(); } catch {}
      try { if (wasmer) await wasmer.close(); } catch {}
      sandbox = null;
      wasmer = null;
      self.postMessage({ kind: 'response', id, ok: true, result: { disposed: true } });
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
      // @wasmer/sdk requires SharedArrayBuffer / crossOriginIsolated for WASIX threads,
      // so we run it in a dedicated worker under COOP/COEP with our strict security preamble.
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
    const safeFiles = sanitizeWorkspaceFiles(files);
    onLog({ level: 'info', message: `Initializing Wasmer JS SDK ${WASMER_SDK_VERSION} (SHA-256 verified)...` });
    await this.ensureWorker().call(
      'init',
      { files: safeFiles },
      90_000,
      onLog,
      onProgress,
    );
    this.initialized = true;
    onLog({ level: 'success', message: `Wasmer JS SDK ${WASMER_SDK_VERSION} ready (network disabled).` });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.initialized || !this.worker?.isAlive()) return;
    const safeFiles = sanitizeWorkspaceFiles(files);
    await this.worker.call('syncFiles', { files: safeFiles }, 20_000);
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
        truncated?: boolean;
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
          timeoutMs: this.capabilities.maxExecutionMs,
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
        truncated: Boolean(res.truncated || stdout.truncated || stderr.truncated),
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

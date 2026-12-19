import type { ProjectFile } from '../../../types/files';
import {
  evaluateWebRWorkspace,
  WEBR_CDN_PREFIX,
  WEBR_CURATED_PACKAGES,
  WEBR_ESM_BYTES,
  WEBR_ESM_SHA256,
  WEBR_ESM_URL,
  WEBR_REPO_PREFIX,
  WEBR_VERSION,
  WEBR_WASM_BYTES,
  WEBR_WASM_SHA256,
  WEBR_WASM_URL,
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
  NativeArtifact,
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativePlotImage,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
} from '../types';
import { IsolatedWorkerClient } from '../workerClient';

const WEBR_ALLOWED_PREFIXES = [WEBR_CDN_PREFIX, WEBR_REPO_PREFIX];
const WEBR_BOOT_TIMEOUT_MS = 120_000;
const WEBR_EXEC_TIMEOUT_MS = 45_000;

export const WEBR_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'webr',
  label: `webR ${WEBR_VERSION} (R WASM)`,
  runtimeName: `webr@${WEBR_VERSION} (GPL-2.0/GPL-3.0 R core + MIT wrappers)`,
  license: 'GPL-2.0-or-later AND GPL-3.0-or-later AND MIT',
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: false,
  supportsPackages: true,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: WEBR_EXEC_TIMEOUT_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    `Runs R compiled to WebAssembly via webR ${WEBR_VERSION} in an isolated Worker (PostMessage channel; no SharedArrayBuffer required).`,
    `Curated package workflow supports ${WEBR_CURATED_PACKAGES.join(', ')} from repo.r-wasm.org when network allowlist permits.`,
    'Shiny server workflows (shinyApp + httpuv WebSocket loop / Shinylive Service Worker proxy) are NOT supported in opaque-origin sandboxes.',
    'License review required: R core is GPL-2.0/GPL-3.0 (CDN-fetched, not bundled in app dist).',
  ],
};

function buildWebRWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(WEBR_ALLOWED_PREFIXES, { allowBlobWorkers: true, allowAllowedXhr: true });
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let webR = null;
let loadedPackages = new Set();
let knownPaths = [];

async function ensureDir(fs, path) {
  const parts = path.split('/').filter(Boolean);
  let cur = '';
  for (let i = 0; i < parts.length; i++) {
    cur += '/' + parts[i];
    try { await fs.mkdir(cur); } catch {}
  }
}

async function syncWorkspace(files) {
  if (!webR) return;
  const fs = webR.FS;
  try { await fs.mkdir('/workspace'); } catch {}
  for (const oldRel of knownPaths) {
    try { await fs.unlink('/workspace/' + oldRel); } catch {}
  }
  const next = [];
  const encoder = new TextEncoder();
  for (const f of (files || [])) {
    const rel = String(f.path || '').replace(/^\\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\\0')) continue;
    const full = '/workspace/' + rel;
    const dir = full.includes('/') ? full.slice(0, full.lastIndexOf('/')) : '/workspace';
    await ensureDir(fs, dir);
    await fs.writeFile(full, encoder.encode(String(f.content ?? '')));
    next.push(rel);
  }
  knownPaths = next;
  await webR.evalRVoid('setwd("/workspace")');
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Verifying webR ${WEBR_VERSION} manifest...' });
      const [esmResp, wasmResp] = await Promise.all([
        fetch('${WEBR_ESM_URL}'),
        fetch('${WEBR_WASM_URL}'),
      ]);
      if (!esmResp.ok) throw new Error('Failed to fetch webr.mjs: HTTP ' + esmResp.status);
      if (!wasmResp.ok) throw new Error('Failed to fetch R.wasm: HTTP ' + wasmResp.status);
      const [esmBuf, wasmBuf] = await Promise.all([esmResp.arrayBuffer(), wasmResp.arrayBuffer()]);
      if (esmBuf.byteLength !== ${WEBR_ESM_BYTES}) {
        throw new Error('webr.mjs byte length mismatch: ' + esmBuf.byteLength);
      }
      if (wasmBuf.byteLength !== ${WEBR_WASM_BYTES}) {
        throw new Error('R.wasm byte length mismatch: ' + wasmBuf.byteLength);
      }
      const [esmSha, wasmSha] = await Promise.all([
        __gbSha256Hex__(new Uint8Array(esmBuf)),
        __gbSha256Hex__(new Uint8Array(wasmBuf)),
      ]);
      if (esmSha !== '${WEBR_ESM_SHA256}') {
        throw new Error('webr.mjs SHA-256 mismatch: ' + esmSha);
      }
      if (wasmSha !== '${WEBR_WASM_SHA256}') {
        throw new Error('R.wasm SHA-256 mismatch: ' + wasmSha);
      }
      self.postMessage({ kind: 'progress', label: 'Booting webR ${WEBR_VERSION}...' });
      const mod = await import('${WEBR_ESM_URL}');
      webR = new mod.WebR({
        baseUrl: '${WEBR_CDN_PREFIX}',
        channelType: mod.ChannelType.PostMessage,
        interactive: false,
      });
      await webR.init();
      await syncWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { version: '${WEBR_VERSION}', sha256Verified: true } });
      return;
    }

    if (method === 'syncFiles') {
      await syncWorkspace((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true, count: knownPaths.length } });
      return;
    }

    if (method === 'installPackages') {
      if (!webR) throw new Error('webR runtime is not initialized.');
      const pkgs = Array.isArray(payload && payload.packages) ? payload.packages.map(String) : [];
      const allowed = new Set(${JSON.stringify(WEBR_CURATED_PACKAGES)});
      const installed = [];
      for (const pkg of pkgs) {
        if (!allowed.has(pkg)) {
          throw new Error('Package "' + pkg + '" is not in the curated webR allowlist (' + [...allowed].join(', ') + ').');
        }
        self.postMessage({ kind: 'progress', label: 'Installing R package: ' + pkg + '...' });
        await webR.installPackages([pkg], { repos: '${WEBR_REPO_PREFIX}', quiet: true });
        loadedPackages.add(pkg);
        installed.push(pkg);
      }
      self.postMessage({ kind: 'response', id, ok: true, result: { installed, packagesLoaded: [...loadedPackages] } });
      return;
    }

    if (method === 'execute') {
      if (!webR) throw new Error('webR runtime is not initialized.');
      const t0 = performance.now();
      if (payload && Array.isArray(payload.files)) {
        await syncWorkspace(payload.files);
      }
      const mode = (payload && payload.mode) || 'script';
      const entryFile = (payload && payload.entryFile) ? String(payload.entryFile).replace(/^\\/+/, '') : 'main.R';
      let code = payload && typeof payload.code === 'string' ? payload.code : null;
      if (code === null) {
        const raw = await webR.FS.readFile('/workspace/' + entryFile);
        code = new TextDecoder().decode(raw);
      }

      const shelter = await new webR.Shelter();
      const stdout = [];
      const stderr = [];
      const plotImages = [];
      const artifacts = [];
      let exitCode = 0;
      try {
        const capture = await shelter.captureR(code, {
          withAutoprint: mode === 'repl' || mode === 'cell',
          captureStreams: true,
          captureConditions: true,
          captureGraphics: true,
        });
        for (const out of (capture.output || [])) {
          if (out.type === 'stdout') stdout.push(String(out.data ?? ''));
          else if (out.type === 'stderr' || out.type === 'error') stderr.push(String(out.data ?? ''));
          else if (out.type === 'warning' || out.type === 'message') stderr.push(String(out.data?.message ?? out.data ?? ''));
        }
        for (let i = 0; i < (capture.images || []).length; i++) {
          const img = capture.images[i];
          if (img && typeof OffscreenCanvas !== 'undefined') {
            const c = new OffscreenCanvas(img.width || 640, img.height || 480);
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0);
              const blob = await c.convertToBlob({ type: 'image/png' });
              const arr = new Uint8Array(await blob.arrayBuffer());
              let bin = '';
              for (let j = 0; j < arr.length; j += 0x8000) bin += String.fromCharCode.apply(null, arr.subarray(j, j + 0x8000));
              plotImages.push({ mimeType: 'image/png', dataBase64: btoa(bin), label: 'plot-' + (i + 1) + '.png' });
            }
          }
        }
        const exportPaths = Array.isArray(payload && payload.exportPaths) ? payload.exportPaths : [];
        for (const ep of exportPaths) {
          const rel = String(ep || '').replace(/^\\/+/, '');
          if (!rel || rel.includes('..')) continue;
          try {
            const bytes = await webR.FS.readFile('/workspace/' + rel);
            let bin = '';
            for (let j = 0; j < bytes.length; j += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(j, j + 0x8000));
            artifacts.push({ path: rel, mimeType: rel.endsWith('.csv') ? 'text/csv' : rel.endsWith('.json') ? 'application/json' : 'application/octet-stream', contentBase64: btoa(bin), sizeBytes: bytes.length });
          } catch {}
        }
      } catch (rErr) {
        exitCode = 1;
        stderr.push(rErr && rErr.message ? rErr.message : String(rErr));
      } finally {
        await shelter.purge();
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
          plotImages,
          artifacts,
          packagesLoaded: [...loadedPackages],
          durationMs,
        },
      });
      return;
    }

    throw new Error('Unknown webR worker method: ' + method);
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

export class WebRWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'webr' as const;
  public readonly capabilities = WEBR_CAPABILITIES;
  private worker: IsolatedWorkerClient | null = null;
  private initialized = false;

  private ensureWorker(): IsolatedWorkerClient {
    if (!this.worker) {
      // webR spawns its own internal worker using ChannelType.PostMessage; keep it isolated in a dedicated worker with allowBlobWorkers.
      this.worker = new IsolatedWorkerClient(
        buildWebRWorkerScript,
        true,
        WEBR_ALLOWED_PREFIXES,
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
    const evalRes = evaluateWebRWorkspace(files);
    if (evalRes.usesShiny) {
      onLog({ level: 'warn', message: evalRes.shinyEvaluation.summary });
    }
    onLog({ level: 'info', message: `Initializing webR ${WEBR_VERSION} (SHA-256 verified)...` });
    await this.ensureWorker().call('init', { files: sanitizeWorkspaceFiles(files) }, WEBR_BOOT_TIMEOUT_MS, onLog, onProgress);
    this.initialized = true;
    onLog({ level: 'success', message: `webR ${WEBR_VERSION} ready.` });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.initialized || !this.worker?.isAlive()) return;
    await this.worker.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 20_000);
  }

  public async installPackages(
    packages: string[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<{ installed: string[]; packagesLoaded: string[] }> {
    if (!this.initialized || !this.worker?.isAlive()) {
      await this.init([], onLog, onProgress);
    }
    return this.ensureWorker().call('installPackages', { packages }, WEBR_BOOT_TIMEOUT_MS, onLog, onProgress);
  }

  public async execute(
    request: NativeExecutionRequest & { _files?: ProjectFile[] },
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const start = Date.now();
    if (!this.initialized || !this.worker?.isAlive()) {
      await this.init(request._files ?? [], onLog);
    }
    if (request.packages && request.packages.length > 0) {
      await this.installPackages(request.packages, onLog);
    }
    let entryFile = 'main.R';
    if (request.entryFile) {
      try {
        entryFile = sanitizeNativeEntryPath(request.entryFile, 'main.R');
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
        plotImages?: NativePlotImage[];
        artifacts?: NativeArtifact[];
        packagesLoaded?: string[];
        durationMs: number;
      }>(
        'execute',
        {
          files: request._files ? sanitizeWorkspaceFiles(request._files) : undefined,
          entryFile,
          mode: request.mode ?? 'script',
          code: request.code,
          exportPaths: request.exportPaths ?? [],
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
        plotImages: res.plotImages,
        artifacts: res.artifacts,
        packagesLoaded: res.packagesLoaded,
        durationMs: res.durationMs,
        truncated: stdout.truncated || stderr.truncated,
        error: ok ? undefined : (stderr.text || `webR exited with code ${res.exitCode}`),
        metadata: { engine: 'webr', version: WEBR_VERSION },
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
      this.worker.cancel('webR execution cancelled (worker terminated).', onLog);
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

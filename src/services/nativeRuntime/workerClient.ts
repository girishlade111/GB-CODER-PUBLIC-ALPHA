import type { NativeLogEntry } from './types';
import { buildSandboxIframeCsp, redactNativeOutput } from './security';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Isolated Worker RPC client with two execution modes:
 * - Browser mode (`typeof document !== 'undefined'`): hosts the Blob Worker inside
 *   a hidden `<iframe sandbox="allow-scripts">` (opaque `null` origin, no
 *   `allow-same-origin`) with a strict `<meta http-equiv="Content-Security-Policy">`,
 *   preventing access to parent-origin storage, CacheStorage, BroadcastChannel,
 *   cookies, OPFS, and unpinned network hosts even if JS monkey-patches are bypassed.
 * - Headless Node unit test fallback: instantiates `globalThis.Worker` directly
 *   when no DOM exists.
 */
export class IsolatedWorkerClient {
  private worker: Worker | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private port: MessagePort | null = null;
  private frameReadyPromise: Promise<MessagePort> | null = null;
  private blobUrl: string | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  constructor(
    private readonly scriptBuilder: () => string,
    private readonly moduleWorker: boolean,
    private readonly allowedUrlPrefixes: string[] = ['https://cdn.jsdelivr.net/'],
    private readonly sandboxMode: 'opaque-iframe' | 'dedicated-worker' = 'opaque-iframe',
  ) {}

  private handleBridgeMessage(
    msg: Record<string, unknown> | null,
    onLog?: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): void {
    if (!msg || typeof msg !== 'object') return;

    if (msg.kind === 'log') {
      const level =
        msg.level === 'warn' || msg.level === 'error' || msg.level === 'success'
          ? msg.level
          : 'info';
      onLog?.({ level, message: redactNativeOutput(String(msg.message ?? '')) });
      return;
    }

    if (msg.kind === 'progress') {
      onProgress?.(String(msg.label ?? ''));
      return;
    }

    if (msg.kind === 'worker_error') {
      const message = redactNativeOutput(
        String(msg.error ?? 'Native runtime worker failed unexpectedly.'),
      );
      onLog?.({ level: 'error', message });
      this.rejectAll(new Error(message));
      this.terminate();
      return;
    }

    if (msg.kind === 'response' && typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(
          new Error(redactNativeOutput(String(msg.error ?? 'Worker execution failed.'))),
        );
      }
    }
  }

  private ensureOpaqueSandboxFrame(
    onLog?: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<MessagePort> {
    if (this.frameReadyPromise) return this.frameReadyPromise;

    const csp = buildSandboxIframeCsp(this.allowedUrlPrefixes);
    const workerScript = this.scriptBuilder();
    const moduleWorker = this.moduleWorker;

    const hostHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}"></head><body><script>
(function () {
  var worker = null;
  var blobUrl = null;
  var hostPort = null;
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent || !ev.data || ev.data.__gbBootSandbox !== true) return;
    hostPort = ev.ports && ev.ports[0];
    if (!hostPort) return;
    try {
      var blob = new Blob([ev.data.workerScript], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl, ev.data.moduleWorker ? { type: 'module' } : undefined);
      worker.onmessage = function (wEv) {
        hostPort.postMessage(wEv.data);
      };
      worker.onerror = function (wErr) {
        var detail = (wErr && wErr.message) ? wErr.message : '';
        if (!detail && wErr) {
          detail = 'Native runtime worker error' + (wErr.lineno ? ' at line ' + wErr.lineno + ':' + (wErr.colno || 0) : '') + (wErr.type ? ' [' + wErr.type + ']' : '');
        }
        hostPort.postMessage({
          kind: 'worker_error',
          error: detail || 'Native runtime worker error'
        });
      };
      hostPort.onmessage = function (pEv) {
        if (!worker) return;
        if (pEv.data && pEv.data.__gbTerminate === true) {
          try { worker.terminate(); } catch (e) {}
          worker = null;
          if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} blobUrl = null; }
          return;
        }
        worker.postMessage(pEv.data);
      };
      hostPort.postMessage({ kind: 'sandbox_ready' });
    } catch (err) {
      hostPort.postMessage({
        kind: 'worker_error',
        error: err && err.message ? err.message : String(err)
      });
    }
  });
})();
</script></body></html>`;

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('title', 'Isolated WASM Runtime Sandbox');
    iframe.setAttribute('data-testid', 'native-worker-sandbox-iframe');
    iframe.style.display = 'none';
    this.iframe = iframe;

    this.frameReadyPromise = new Promise<MessagePort>((resolve, reject) => {
      const channel = new MessageChannel();
      this.port = channel.port1;

      const bootTimer = setTimeout(() => {
        reject(new Error('Isolated sandbox frame initialization timed out.'));
        this.terminate();
      }, 15_000);

      channel.port1.onmessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown> | null;
        if (msg && msg.kind === 'sandbox_ready') {
          clearTimeout(bootTimer);
          resolve(channel.port1);
          return;
        }
        if (msg && msg.kind === 'worker_error' && !this.pending.size) {
          clearTimeout(bootTimer);
          reject(new Error(String(msg.error ?? 'Worker sandbox startup failed.')));
        }
        this.handleBridgeMessage(msg, onLog, onProgress);
      };

      iframe.onload = () => {
        try {
          if (!iframe.contentWindow) {
            clearTimeout(bootTimer);
            reject(new Error('Sandbox iframe window unavailable.'));
            return;
          }
          iframe.contentWindow.postMessage(
            {
              __gbBootSandbox: true,
              workerScript,
              moduleWorker,
            },
            '*',
            [channel.port2],
          );
        } catch (err) {
          clearTimeout(bootTimer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };

      iframe.srcdoc = hostHtml;
      document.body.appendChild(iframe);
    });

    return this.frameReadyPromise;
  }

  private ensureDirectWorker(
    onLog?: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Worker {
    if (this.worker) return this.worker;

    const blob = new Blob([this.scriptBuilder()], { type: 'application/javascript' });
    this.blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(
      this.blobUrl,
      this.moduleWorker ? { type: 'module' } : undefined,
    );

    worker.onmessage = (event: MessageEvent) => {
      this.handleBridgeMessage(event.data as Record<string, unknown> | null, onLog, onProgress);
    };

    worker.onerror = (err: ErrorEvent) => {
      const message = redactNativeOutput(err.message || 'Native runtime worker failed unexpectedly.');
      onLog?.({ level: 'error', message });
      this.rejectAll(new Error(message));
      this.terminate();
    };

    this.worker = worker;
    return worker;
  }

  private rejectAll(error: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(error);
      this.pending.delete(id);
    }
  }

  public isAlive(): boolean {
    return this.worker !== null || this.iframe !== null;
  }

  public async call<T = unknown>(
    method: string,
    payload: unknown,
    timeoutMs: number,
    onLog?: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<T> {
    const id = this.nextId++;

    if (this.sandboxMode !== 'dedicated-worker' && typeof document !== 'undefined' && document.body) {
      const port = await this.ensureOpaqueSandboxFrame(onLog, onProgress);
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          this.terminate();
          reject(
            new Error(
              `Execution timed out after ${Math.round(timeoutMs / 1000)}s and the worker was terminated.`,
            ),
          );
        }, timeoutMs);

        this.pending.set(id, {
          resolve: resolve as (value: unknown) => void,
          reject,
          timer,
        });

        port.postMessage({ id, method, payload });
      });
    }

    const worker = this.ensureDirectWorker(onLog, onProgress);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.terminate();
        reject(
          new Error(
            `Execution timed out after ${Math.round(timeoutMs / 1000)}s and the worker was terminated.`,
          ),
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      worker.postMessage({ id, method, payload });
    });
  }

  public cancel(reason = 'Execution cancelled by user.', onLog?: (entry: NativeLogEntry) => void): void {
    onLog?.({ level: 'warn', message: reason });
    this.rejectAll(new Error(reason));
    this.terminate();
  }

  public terminate(): void {
    this.rejectAll(new Error('Runtime worker disposed.'));
    if (this.port) {
      try {
        this.port.postMessage({ __gbTerminate: true });
      } catch {}
      try {
        this.port.close();
      } catch {}
      this.port = null;
    }
    if (this.iframe) {
      try {
        this.iframe.srcdoc = '';
      } catch {}
      try {
        this.iframe.remove();
      } catch {}
      this.iframe = null;
    }
    this.frameReadyPromise = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
  }
}

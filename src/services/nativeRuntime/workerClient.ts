import type { NativeLogEntry } from './types';
import { redactNativeOutput } from './security';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Isolated Blob Worker RPC client with request correlation, execution timeouts,
 * log streaming, and immediate worker termination for cancellation/disposal.
 */
export class IsolatedWorkerClient {
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  constructor(
    private readonly scriptBuilder: () => string,
    private readonly moduleWorker: boolean,
  ) {}

  private ensureWorker(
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
      const msg = event.data as Record<string, unknown> | null;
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

      if (msg.kind === 'response' && typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(redactNativeOutput(String(msg.error ?? 'Worker execution failed.'))));
        }
      }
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
    return this.worker !== null;
  }

  public call<T = unknown>(
    method: string,
    payload: unknown,
    timeoutMs: number,
    onLog?: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<T> {
    const worker = this.ensureWorker(onLog, onProgress);
    const id = this.nextId++;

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

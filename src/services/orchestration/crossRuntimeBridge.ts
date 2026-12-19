import { redactNativeOutput } from '../nativeRuntime/security';

/**
 * MR-13 Cross-Runtime Bridge.
 *
 * Project-scoped browser-local RPC & virtual HTTP request/response router.
 * Connects frontend runtimes (WebContainer/Node) with Python WSGI/ASGI, PHP,
 * Ruby Rack handlers, and local database engines strictly inside the browser.
 *
 * Enforces:
 * - Project isolation (blocks cross-project calls)
 * - Explicit route permissions
 * - Correlation IDs
 * - Timeouts & AbortSignal cancellation
 * - Payload size bounds
 * - Secret redaction on logs & responses
 * - Zero remote proxy / outbound network egress
 */

export type BridgeHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface BridgeHttpRequest {
  projectId: string;
  targetService: string;
  method: BridgeHttpMethod;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  correlationId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BridgeHttpResponse {
  ok: boolean;
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  mimeType: string;
  correlationId: string;
  durationMs: number;
  serviceId: string;
  error?: string;
}

export interface BridgeLogEntry {
  correlationId: string;
  projectId: string;
  source: string;
  target: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  at: number;
  error?: string;
}

export type BridgeHandler = (
  req: Required<Pick<BridgeHttpRequest, 'method' | 'path' | 'correlationId'>> & {
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{
  statusCode: number;
  body: string;
  headers?: Record<string, string>;
  mimeType?: string;
}>;

interface RegisteredService {
  projectId: string;
  serviceId: string;
  runtimeId: string;
  kind: 'wsgi' | 'asgi' | 'php' | 'rack' | 'database' | 'rpc';
  allowedMethods: Set<BridgeHttpMethod>;
  handler: BridgeHandler;
}

const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const DEFAULT_BRIDGE_TIMEOUT_MS = 15_000;
const MAX_BRIDGE_LOGS = 200;

function makeCorrelationId(): string {
  return `br-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class CrossRuntimeBridge {
  private services = new Map<string, RegisteredService>();
  private logs: BridgeLogEntry[] = [];

  private key(projectId: string, serviceId: string): string {
    return `${projectId}::${serviceId}`;
  }

  public registerService(options: {
    projectId: string;
    serviceId: string;
    runtimeId: string;
    kind: RegisteredService['kind'];
    allowedMethods?: BridgeHttpMethod[];
    handler: BridgeHandler;
  }): void {
    const cleanService = String(options.serviceId || '').trim();
    if (!cleanService || /^https?:\/\//i.test(cleanService)) {
      throw new Error(`Invalid local bridge service ID: "${options.serviceId}". Remote URLs are forbidden.`);
    }
    this.services.set(this.key(options.projectId, cleanService), {
      projectId: options.projectId,
      serviceId: cleanService,
      runtimeId: options.runtimeId,
      kind: options.kind,
      allowedMethods: new Set(options.allowedMethods ?? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      handler: options.handler,
    });
  }

  public unregisterService(projectId: string, serviceId: string): void {
    this.services.delete(this.key(projectId, serviceId));
  }

  public listServices(projectId: string): Array<{ serviceId: string; runtimeId: string; kind: string }> {
    return [...this.services.values()]
      .filter((s) => s.projectId === projectId)
      .map((s) => ({ serviceId: s.serviceId, runtimeId: s.runtimeId, kind: s.kind }));
  }

  public getLogs(projectId: string): BridgeLogEntry[] {
    return this.logs.filter((l) => l.projectId === projectId);
  }

  private recordLog(entry: BridgeLogEntry): void {
    this.logs.unshift(entry);
    if (this.logs.length > MAX_BRIDGE_LOGS) this.logs.length = MAX_BRIDGE_LOGS;
  }

  public async dispatch(request: BridgeHttpRequest, callerSource = 'frontend'): Promise<BridgeHttpResponse> {
    const t0 = Date.now();
    const correlationId = request.correlationId || makeCorrelationId();
    const safePath = (request.path || '/').startsWith('/') ? request.path : `/${request.path}`;

    // Reject remote URLs or SSRF-style targets
    if (/^https?:\/\//i.test(request.targetService) || /^https?:\/\//i.test(request.path)) {
      const error = 'Remote HTTP proxying is disabled. CrossRuntimeBridge routes browser-local services only.';
      this.recordLog({
        correlationId,
        projectId: request.projectId,
        source: callerSource,
        target: request.targetService,
        method: request.method,
        path: safePath,
        statusCode: 403,
        durationMs: 0,
        at: t0,
        error,
      });
      return {
        ok: false,
        statusCode: 403,
        headers: {},
        body: '',
        mimeType: 'text/plain',
        correlationId,
        durationMs: 0,
        serviceId: request.targetService,
        error,
      };
    }

    const bodyText = request.body ?? '';
    if (bodyText.length > MAX_PAYLOAD_BYTES) {
      const error = `Request payload exceeds ${MAX_PAYLOAD_BYTES / (1024 * 1024)} MB bridge limit.`;
      return {
        ok: false,
        statusCode: 413,
        headers: {},
        body: '',
        mimeType: 'text/plain',
        correlationId,
        durationMs: 0,
        serviceId: request.targetService,
        error,
      };
    }

    // Strict project-scoped lookup (zero cross-project leakage!)
    const service = this.services.get(this.key(request.projectId, request.targetService));
    if (!service) {
      const error = `Local service "${request.targetService}" not registered in project "${request.projectId}".`;
      this.recordLog({
        correlationId,
        projectId: request.projectId,
        source: callerSource,
        target: request.targetService,
        method: request.method,
        path: safePath,
        statusCode: 404,
        durationMs: Date.now() - t0,
        at: t0,
        error,
      });
      return {
        ok: false,
        statusCode: 404,
        headers: {},
        body: '',
        mimeType: 'text/plain',
        correlationId,
        durationMs: Date.now() - t0,
        serviceId: request.targetService,
        error,
      };
    }

    if (!service.allowedMethods.has(request.method)) {
      const error = `Method ${request.method} denied by service "${service.serviceId}" permission policy.`;
      return {
        ok: false,
        statusCode: 405,
        headers: {},
        body: '',
        mimeType: 'text/plain',
        correlationId,
        durationMs: Date.now() - t0,
        serviceId: service.serviceId,
        error,
      };
    }

    const ac = new AbortController();
    const timeoutMs = Math.min(request.timeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS, 60_000);
    const timer = setTimeout(() => ac.abort(`Bridge timeout after ${timeoutMs}ms`), timeoutMs);
    if (request.signal) {
      const outerSignal = request.signal;
      if (outerSignal.aborted) ac.abort(outerSignal.reason);
      else outerSignal.addEventListener('abort', () => ac.abort(outerSignal.reason), { once: true });
    }

    try {
      const raw = await Promise.race([
        service.handler({
          method: request.method,
          path: safePath,
          headers: { ...(request.headers ?? {}), 'x-correlation-id': correlationId },
          body: bodyText,
          correlationId,
          signal: ac.signal,
        }),
        new Promise<never>((_, reject) => {
          ac.signal.addEventListener('abort', () => reject(new Error(String(ac.signal.reason || 'Bridge request aborted'))), { once: true });
        }),
      ]);
      clearTimeout(timer);
      const durationMs = Date.now() - t0;
      const safeBody = redactNativeOutput(raw.body ?? '').slice(0, MAX_PAYLOAD_BYTES);
      const statusCode = raw.statusCode ?? 200;
      this.recordLog({
        correlationId,
        projectId: request.projectId,
        source: callerSource,
        target: service.serviceId,
        method: request.method,
        path: safePath,
        statusCode,
        durationMs,
        at: Date.now(),
      });
      return {
        ok: statusCode >= 200 && statusCode < 400,
        statusCode,
        headers: { ...(raw.headers ?? {}), 'x-correlation-id': correlationId },
        body: safeBody,
        mimeType: raw.mimeType ?? 'application/json',
        correlationId,
        durationMs,
        serviceId: service.serviceId,
      };
    } catch (err) {
      clearTimeout(timer);
      const error = redactNativeOutput(err instanceof Error ? err.message : String(err));
      const statusCode = ac.signal.aborted ? 504 : 500;
      const durationMs = Date.now() - t0;
      this.recordLog({
        correlationId,
        projectId: request.projectId,
        source: callerSource,
        target: service.serviceId,
        method: request.method,
        path: safePath,
        statusCode,
        durationMs,
        at: Date.now(),
        error,
      });
      return {
        ok: false,
        statusCode,
        headers: { 'x-correlation-id': correlationId },
        body: '',
        mimeType: 'text/plain',
        correlationId,
        durationMs,
        serviceId: service.serviceId,
        error,
      };
    }
  }
}

export const defaultCrossRuntimeBridge = new CrossRuntimeBridge();

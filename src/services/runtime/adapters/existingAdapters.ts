import type { ProjectFile } from '../../../types/files';
import type { NativeRuntimeAdapter, NativeRuntimeId } from '../../nativeRuntime/types';
import {
  describeWebContainerUnavailableReason,
  getWebContainerUnavailableReason,
} from '../../webcontainer/webcontainerSupport';
import { EXECUTION_MODE, authorizeExecution } from '../executionPolicy';
import {
  RuntimeError,
  createCapabilityUnsupportedError,
  type RunTarget,
  type RuntimeAdapter,
  type RuntimeDescriptor,
  type RuntimeDiagnostics,
  type RuntimeExecutionResponse,
  type RuntimeOutputEvent,
  type RuntimeProbeResult,
  type RuntimeSession,
} from '../contracts';

function toOutputEvent(level: string, message: string): RuntimeOutputEvent {
  return {
    stream: level === 'error' ? 'stderr' : level === 'info' ? 'system' : 'stdout',
    text: message,
    timestamp: Date.now(),
  };
}

/**
 * Thin adapter wrapper over existing `NativeRuntimeAdapter` implementations
 * (Pyodide, PHP, WordPress, jq). Never duplicates execution logic.
 */
export function createNativeRuntimeBridgeAdapter(
  descriptor: RuntimeDescriptor,
  nativeId: NativeRuntimeId,
  loadNativeAdapter: () => Promise<NativeRuntimeAdapter>,
): RuntimeAdapter {
  let instance: NativeRuntimeAdapter | null = null;
  let status: RuntimeSession['status'] | 'idle' = 'idle';
  const listeners = new Set<(event: RuntimeOutputEvent) => void>();
  let activeExecution: AbortController | null = null;

  const emit = (event: RuntimeOutputEvent, direct?: (e: RuntimeOutputEvent) => void) => {
    direct?.(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber error
      }
    }
  };

  const ensureNative = async (): Promise<NativeRuntimeAdapter> => {
    if (!instance) {
      instance = await loadNativeAdapter();
    }
    return instance;
  };

  const checkEnv = (): RuntimeProbeResult => {
    if (typeof WebAssembly === 'undefined') {
      return {
        available: false,
        reason: `WebAssembly is unavailable in this environment; cannot run ${descriptor.name}.`,
        error: new RuntimeError(
          `WebAssembly is unavailable in this environment; cannot run ${descriptor.name}.`,
          {
            code: 'ENVIRONMENT_INVALID',
            runtimeId: descriptor.id,
            operation: 'validateEnvironment',
            recoverable: false,
          },
        ),
      };
    }
    if (typeof Worker === 'undefined') {
      return {
        available: false,
        reason: `Web Workers are unavailable in this environment; cannot isolate ${descriptor.name}.`,
        error: new RuntimeError(
          `Web Workers are unavailable in this environment; cannot isolate ${descriptor.name}.`,
          {
            code: 'ENVIRONMENT_INVALID',
            runtimeId: descriptor.id,
            operation: 'validateEnvironment',
            recoverable: false,
          },
        ),
      };
    }
    return { available: true };
  };

  return {
    id: descriptor.id,
    descriptor,

    async probe(): Promise<RuntimeProbeResult> {
      return checkEnv();
    },

    async validateEnvironment(): Promise<RuntimeProbeResult> {
      return checkEnv();
    },

    async installAssets(): Promise<void> {
      if (!descriptor.capabilities.tooling.packages) {
        throw createCapabilityUnsupportedError(
          descriptor.id,
          'installAssets',
          `Runtime "${descriptor.id}" fetches pinned assets on initialize and does not support separate package asset installation.`,
        );
      }
      await ensureNative();
    },

    async initialize(session, files, onLog, onProgress): Promise<void> {
      const auth = authorizeExecution({
        projectId: session.projectId,
        intent: 'native-init',
        files,
        requestedRuntime: descriptor.id,
      });
      if (!auth.allowed) {
        throw new RuntimeError(auth.reason || 'Initialization blocked by execution policy.', {
          code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
          runtimeId: descriptor.id,
          operation: 'initialize',
          recoverable: true,
        });
      }
      const adapter = await ensureNative();
      status = 'initializing';
      await adapter.init(
        files,
        (entry) => emit(toOutputEvent(entry.level, entry.message), onLog),
        onProgress,
      );
      status = 'ready';
    },

    async mountFiles(_session, files): Promise<void> {
      const adapter = await ensureNative();
      await adapter.syncFiles(files);
    },

    async execute(session, target, onLog): Promise<RuntimeExecutionResponse> {
      const auth = authorizeExecution({
        projectId: session.projectId,
        intent: 'native-run',
        targetPath: target.entryFile,
        requestedRuntime: descriptor.id,
      });
      if (!auth.allowed) {
        const err = new RuntimeError(auth.reason || 'Execution blocked by execution policy.', {
          code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
          runtimeId: descriptor.id,
          operation: 'execute',
          recoverable: true,
        });
        return {
          ok: false,
          stdout: '',
          stderr: err.message,
          exitCode: 1,
          durationMs: 0,
          error: err,
        };
      }

      const adapter = await ensureNative();
      status = 'running';
      const result = await adapter.execute(
        {
          entryFile: target.entryFile,
          requestPath: target.requestPath,
          method: target.method,
          body: target.body,
          contentType: target.contentType,
          args: target.args,
          cwd: target.cwd,
          interruptMs: target.timeoutMs,
          jqFilter: nativeId === 'jq' ? target.query : undefined,
          jqInputPath: nativeId === 'jq' ? target.entryFile : undefined,
          jqFlags: nativeId === 'jq' ? target.flags : undefined,
        },
        (entry) => emit(toOutputEvent(entry.level, entry.message), onLog),
      );
      status = 'ready';
      return {
        ok: result.ok,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        html: result.html,
        statusCode: result.statusCode,
        mimeType: result.mimeType,
        currentPath: result.currentPath,
        durationMs: result.durationMs,
        truncated: result.truncated,
        error: result.ok
          ? undefined
          : new RuntimeError(result.error || result.stderr || 'Runtime execution failed.', {
              code: 'EXECUTION_FAILED',
              runtimeId: descriptor.id,
              operation: 'execute',
              recoverable: true,
            }),
      };
    },

    streamOutput(_session, listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async syncFiles(_session, files): Promise<void> {
      const adapter = await ensureNative();
      await adapter.syncFiles(files);
    },

    async interrupt(_session, reason): Promise<void> {
      if (instance) {
        instance.cancel((entry) => emit(toOutputEvent(entry.level, entry.message)));
      }
      if (reason) {
        emit({ stream: 'system', text: reason, timestamp: Date.now() });
      }
      status = 'stopped';
    },

    async snapshotState(): Promise<unknown> {
      throw createCapabilityUnsupportedError(descriptor.id, 'snapshotState');
    },

    async stop(): Promise<void> {
      if (instance) {
        instance.cancel();
      }
      status = 'stopped';
    },

    async dispose(): Promise<void> {
      if (instance) {
        instance.dispose();
        instance = null;
      }
      listeners.clear();
      status = 'disposed';
    },

    getDiagnostics(session): RuntimeDiagnostics {
      return {
        runtimeId: descriptor.id,
        version: descriptor.version,
        supportLevel: descriptor.supportLevel,
        status: session?.status ?? status,
        executionMode: EXECUTION_MODE,
        details: {
          nativeId,
          initialized: instance !== null,
          isolation: descriptor.isolation,
        },
      };
    },
  };
}

/**
 * Thin adapter wrapper over the existing `webcontainerService` singleton.
 * Dynamically imports `webcontainerService` only on initialization/execution.
 */
export function createWebContainerBridgeAdapter(
  descriptor: RuntimeDescriptor,
): RuntimeAdapter {
  let status: RuntimeSession['status'] | 'idle' = 'idle';
  const listeners = new Set<(event: RuntimeOutputEvent) => void>();

  const emit = (event: RuntimeOutputEvent, direct?: (e: RuntimeOutputEvent) => void) => {
    direct?.(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber error
      }
    }
  };

  const checkEnv = (): RuntimeProbeResult => {
    const reason = getWebContainerUnavailableReason({
      crossOriginIsolated:
        typeof globalThis !== 'undefined' && Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated),
      isSecureContext:
        typeof globalThis !== 'undefined' && Boolean((globalThis as { isSecureContext?: boolean }).isSecureContext),
      sharedArrayBufferAvailable: typeof SharedArrayBuffer !== 'undefined',
      status: 'idle',
    });
    if (reason) {
      const message = describeWebContainerUnavailableReason(reason);
      return {
        available: false,
        reason: message,
        error: new RuntimeError(message, {
          code: 'ENVIRONMENT_INVALID',
          runtimeId: descriptor.id,
          operation: 'validateEnvironment',
          recoverable: true,
        }),
      };
    }
    return { available: true };
  };

  const getService = async () => {
    const mod = await import('../../webcontainer/webcontainerService');
    return mod.webcontainerService;
  };

  return {
    id: descriptor.id,
    descriptor,

    async probe(): Promise<RuntimeProbeResult> {
      return checkEnv();
    },

    async validateEnvironment(): Promise<RuntimeProbeResult> {
      return checkEnv();
    },

    async installAssets(): Promise<void> {
      throw createCapabilityUnsupportedError(
        descriptor.id,
        'installAssets',
        'WebContainer assets are managed by @webcontainer/api during boot; use package installation inside a project session.',
      );
    },

    async initialize(session, files): Promise<void> {
      const auth = authorizeExecution({
        projectId: session.projectId,
        intent: 'user-run',
        files,
        requestedRuntime: descriptor.id,
      });
      if (!auth.allowed) {
        throw new RuntimeError(auth.reason || 'Initialization blocked by execution policy.', {
          code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
          runtimeId: descriptor.id,
          operation: 'initialize',
          recoverable: true,
        });
      }
      const env = checkEnv();
      if (!env.available) {
        throw env.error!;
      }
      const service = await getService();
      status = 'initializing';
      service.attachProject(session.projectId);
      await service.boot();
      if (files.length > 0) {
        await service.mountProject(files, undefined, undefined, session.projectId);
      }
      status = 'ready';
    },

    async mountFiles(session, files: ProjectFile[]): Promise<void> {
      const auth = authorizeExecution({
        projectId: session.projectId,
        intent: 'user-run',
        files,
        requestedRuntime: descriptor.id,
      });
      if (!auth.allowed) {
        throw new RuntimeError(auth.reason || 'Mount blocked by execution policy.', {
          code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
          runtimeId: descriptor.id,
          operation: 'mountFiles',
          recoverable: true,
        });
      }
      const service = await getService();
      await service.mountProject(files, undefined, undefined, session.projectId);
    },

    async execute(session, target: RunTarget, onLog): Promise<RuntimeExecutionResponse> {
      const auth = authorizeExecution({
        projectId: session.projectId,
        intent: 'user-run',
        targetPath: target.cwd,
        requestedRuntime: descriptor.id,
      });
      if (!auth.allowed) {
        const err = new RuntimeError(auth.reason || 'Execution blocked by execution policy.', {
          code: auth.errorCode || 'EXECUTION_DENIED_UNTRUSTED',
          runtimeId: descriptor.id,
          operation: 'execute',
          recoverable: true,
        });
        return {
          ok: false,
          stdout: '',
          stderr: err.message,
          exitCode: 1,
          durationMs: 0,
          error: err,
        };
      }

      if (!target.command?.trim()) {
        throw new RuntimeError('WebContainer execute requires target.command.', {
          code: 'EXECUTION_FAILED',
          runtimeId: descriptor.id,
          operation: 'execute',
          recoverable: true,
        });
      }

      const service = await getService();
      const controller = new AbortController();
      activeExecution = controller;
      status = 'running';
      const start = Date.now();
      let stdout = '';
      try {
        const res = await service.runCommand(
          target.command.trim(),
          target.args ?? [],
          (chunk) => {
            stdout += chunk;
            emit({ stream: 'stdout', text: chunk, timestamp: Date.now() }, onLog);
          },
          { cwd: target.cwd, projectId: session.projectId, signal: controller.signal },
        );
        status = 'ready';
        return {
          ok: res.exitCode === 0,
          stdout,
          stderr: '',
          exitCode: res.exitCode,
          durationMs: Date.now() - start,
        };
      } finally {
        if (activeExecution === controller) activeExecution = null;
      }
    },

    streamOutput(_session, listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async syncFiles(session, files): Promise<void> {
      const service = await getService();
      for (const file of files) {
        await service.writeFile(file.path, file.content, session.projectId);
      }
    },

    async interrupt(): Promise<void> {
      activeExecution?.abort();
      status = 'stopped';
    },

    async snapshotState(): Promise<unknown> {
      throw createCapabilityUnsupportedError(descriptor.id, 'snapshotState');
    },

    async stop(): Promise<void> {
      activeExecution?.abort();
      status = 'stopped';
    },

    async dispose(): Promise<void> {
      const service = await getService();
      service.detachProject();
      listeners.clear();
      status = 'disposed';
    },

    getDiagnostics(session): RuntimeDiagnostics {
      return {
        runtimeId: descriptor.id,
        version: descriptor.version,
        supportLevel: descriptor.supportLevel,
        status: session?.status ?? status,
        executionMode: EXECUTION_MODE,
        details: {
          isolation: descriptor.isolation,
          crossOriginIsolatedRequired: true,
        },
      };
    },
  };
}

export async function loadPyodideBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'python', async () => {
    const { PyodideWorkerAdapter } = await import('../../nativeRuntime/adapters/pyodideWorkerAdapter');
    return new PyodideWorkerAdapter();
  });
}

export async function loadPhpBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'php', async () => {
    const { PhpWorkerAdapter } = await import('../../nativeRuntime/adapters/phpWorkerAdapter');
    return new PhpWorkerAdapter('php');
  });
}

export async function loadWordPressBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'wordpress', async () => {
    const { PhpWorkerAdapter } = await import('../../nativeRuntime/adapters/phpWorkerAdapter');
    return new PhpWorkerAdapter('wordpress');
  });
}

export async function loadJqBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'jq', async () => {
    const { JqWorkerAdapter } = await import('../../nativeRuntime/adapters/jqWorkerAdapter');
    return new JqWorkerAdapter();
  });
}

export async function loadRubyBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'ruby', async () => {
    const { RubyWorkerAdapter } = await import('../../nativeRuntime/adapters/rubyWorkerAdapter');
    return new RubyWorkerAdapter();
  });
}

export async function loadWasmerBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'wasmer', async () => {
    const { WasmerWorkerAdapter } = await import('../../nativeRuntime/adapters/wasmerWorkerAdapter');
    return new WasmerWorkerAdapter();
  });
}

export async function loadMicroPythonBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'micropython', async () => {
    const { MicroPythonWorkerAdapter } = await import('../../nativeRuntime/adapters/micropythonWorkerAdapter');
    return new MicroPythonWorkerAdapter();
  });
}

export async function loadQuickJsBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'quickjs', async () => {
    const { QuickJsWorkerAdapter } = await import('../../nativeRuntime/adapters/quickjsWorkerAdapter');
    return new QuickJsWorkerAdapter();
  });
}

export async function loadWasmoonBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'wasmoon', async () => {
    const { WasmoonWorkerAdapter } = await import('../../nativeRuntime/adapters/wasmoonWorkerAdapter');
    return new WasmoonWorkerAdapter();
  });
}

export async function loadFengariBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'fengari', async () => {
    const { FengariWorkerAdapter } = await import('../../nativeRuntime/adapters/fengariWorkerAdapter');
    return new FengariWorkerAdapter();
  });
}

export async function loadWebRBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'webr', async () => {
    const { WebRWorkerAdapter } = await import('../../nativeRuntime/adapters/webrWorkerAdapter');
    return new WebRWorkerAdapter();
  });
}

export async function loadSwiPrologBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'swi-prolog', async () => {
    const { SwiPrologWorkerAdapter } = await import('../../nativeRuntime/adapters/swiPrologWorkerAdapter');
    return new SwiPrologWorkerAdapter();
  });
}

export async function loadDotNetBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createNativeRuntimeBridgeAdapter(descriptor, 'dotnet', async () => {
    const { DotNetWasmAdapter } = await import('../../nativeRuntime/adapters/dotnetWorkerAdapter');
    return new DotNetWasmAdapter();
  });
}

function createDatabaseBridgeAdapter(
  descriptor: RuntimeDescriptor,
  loadDbAdapter: () => Promise<import('../../database/contracts').DatabaseAdapter>,
): RuntimeAdapter {
  let instance: import('../../database/contracts').DatabaseAdapter | null = null;
  let status: RuntimeSession['status'] | 'idle' = 'idle';
  const listeners = new Set<(event: RuntimeOutputEvent) => void>();

  const emit = (event: RuntimeOutputEvent, direct?: (e: RuntimeOutputEvent) => void) => {
    direct?.(event);
    for (const listener of listeners) {
      try { listener(event); } catch {}
    }
  };

  const ensureAdapter = async () => {
    if (!instance) instance = await loadDbAdapter();
    return instance;
  };

  const checkEnv = (): RuntimeProbeResult => {
    if (typeof WebAssembly === 'undefined') {
      return {
        available: false,
        reason: `WebAssembly unavailable; cannot run ${descriptor.name}.`,
        error: new RuntimeError(`WebAssembly unavailable; cannot run ${descriptor.name}.`, {
          code: 'ENVIRONMENT_INVALID',
          runtimeId: descriptor.id,
          operation: 'validateEnvironment',
          recoverable: false,
        }),
      };
    }
    return { available: true };
  };

  return {
    id: descriptor.id,
    descriptor,
    async probe() { return checkEnv(); },
    async validateEnvironment() { return checkEnv(); },
    async installAssets() {
      await ensureAdapter();
    },
    async initialize(session, _files, onLog, onProgress) {
      const adapter = await ensureAdapter();
      status = 'initializing';
      await adapter.open({
        projectId: session.projectId,
        databaseId: `rt-${session.sessionId}`,
        databaseName: `${descriptor.id}-session`,
        preferPersistent: true,
        onLog: (level, msg) => emit({ stream: level === 'error' ? 'stderr' : 'system', text: msg, timestamp: Date.now() }, onLog),
        onProgress,
      });
      status = 'ready';
    },
    async mountFiles() {
      // Database engines import files explicitly via DatabaseManager
    },
    async execute(_session, target, onLog): Promise<RuntimeExecutionResponse> {
      const adapter = await ensureAdapter();
      status = 'running';
      const sql = target.query || target.command || 'SELECT 1;';
      const res = await adapter.execute(sql);
      status = 'ready';
      const text = res.ok ? JSON.stringify(res.rows, null, 2) : (res.error || 'Database query failed.');
      emit({ stream: res.ok ? 'stdout' : 'stderr', text, timestamp: Date.now() }, onLog);
      return {
        ok: res.ok,
        stdout: res.ok ? `${text}\n` : '',
        stderr: res.ok ? '' : text,
        exitCode: res.ok ? 0 : 1,
        durationMs: res.durationMs,
        truncated: res.truncated,
        error: res.ok
          ? undefined
          : new RuntimeError(res.error || 'Database query failed.', {
              code: 'EXECUTION_FAILED',
              runtimeId: descriptor.id,
              operation: 'execute',
              recoverable: true,
            }),
      };
    },
    streamOutput(_session, listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async syncFiles() {},
    async interrupt(_session, reason) {
      instance?.cancel();
      if (reason) emit({ stream: 'system', text: reason, timestamp: Date.now() });
      status = 'stopped';
    },
    async snapshotState() {
      if (!instance) throw createCapabilityUnsupportedError(descriptor.id, 'snapshotState');
      return instance.exportSqlDump();
    },
    async stop() {
      instance?.cancel();
      await instance?.close();
      status = 'stopped';
    },
    async dispose() {
      instance?.dispose();
      instance = null;
      listeners.clear();
      status = 'disposed';
    },
    getDiagnostics(session): RuntimeDiagnostics {
      return {
        runtimeId: descriptor.id,
        version: descriptor.version,
        supportLevel: descriptor.supportLevel,
        status: session?.status ?? status,
        executionMode: EXECUTION_MODE,
        details: {
          open: instance?.isOpen() ?? false,
          persistence: instance?.getPersistenceStatus() ?? null,
        },
      };
    },
  };
}

export async function loadSqliteBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createDatabaseBridgeAdapter(descriptor, async () => {
    const { SqliteWasmAdapter } = await import('../../database/adapters/sqliteAdapter');
    return new SqliteWasmAdapter();
  });
}

export async function loadPgliteBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createDatabaseBridgeAdapter(descriptor, async () => {
    const { PGliteAdapter } = await import('../../database/adapters/pgliteAdapter');
    return new PGliteAdapter();
  });
}

export async function loadDuckDbBridge(descriptor: RuntimeDescriptor): Promise<RuntimeAdapter> {
  return createDatabaseBridgeAdapter(descriptor, async () => {
    const { DuckDbWasmAdapter } = await import('../../database/adapters/duckdbAdapter');
    return new DuckDbWasmAdapter();
  });
}

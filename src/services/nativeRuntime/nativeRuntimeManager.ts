import type { ProjectFile } from '../../types/files';
import { outputLogService } from '../logging/outputLogService';
import {
  authorizeExecution,
  createUnsupportedRuntimeError,
} from '../runtime/executionPolicy';
import { type ProjectTrustLevel } from '../webcontainer/runtimeTrust';
import type { PhpWorkerAdapter } from './adapters/phpWorkerAdapter';
import type { PyodideWorkerAdapter, PythonPackageOperationResult } from './adapters/pyodideWorkerAdapter';
import type {
  NativeDataFrameSummary,
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativeRuntimeAdapter,
  NativeRuntimeId,
  NativeRuntimeSnapshot,
  WordPressSnapshot,
} from './types';

export function detectNativeRuntimeFromFiles(
  files: ProjectFile[],
  frameworkId?: string | null,
): NativeRuntimeId | null {
  if (frameworkId === 'wordpress') return 'wordpress';
  if (frameworkId === 'php') return 'php';
  if (frameworkId === 'python') return 'python';
  if (frameworkId === 'jq') return 'jq';
  if (frameworkId === 'ruby') return 'ruby';
  if (frameworkId === 'micropython') return 'micropython';
  if (frameworkId === 'quickjs') return 'quickjs';
  if (frameworkId === 'wasmoon') return 'wasmoon';
  if (frameworkId === 'fengari') return 'fengari';
  if (frameworkId === 'webr') return 'webr';
  if (frameworkId === 'swi-prolog') return 'swi-prolog';
  if (frameworkId === 'dotnet') return 'dotnet';
  if (frameworkId === 'wasmer') return 'wasmer';

  const paths = (files || []).map((f) => (f.path || '').replace(/^\/+/, '').toLowerCase());
  if (paths.some((p) => /(^|\/)dockerfile$/i.test(p) || /docker-compose\.ya?ml$/i.test(p))) {
    return null;
  }
  if (
    paths.some(
      (p) =>
        p.startsWith('wp-content/') ||
        p === 'wp-config.php' ||
        p === 'wp-load.php' ||
        p === 'blueprint.json',
    )
  ) {
    return 'wordpress';
  }
  if (paths.some((p) => p.endsWith('.php'))) {
    return 'php';
  }
  if (paths.some((p) => p.endsWith('.jq'))) {
    return 'jq';
  }
  if (
    paths.some((p) => p.endsWith('micropython.json')) ||
    (files || []).some((f) => /\.py$/i.test(f.path || '') && /#\s*runtime:\s*micropython/i.test(f.content || ''))
  ) {
    return 'micropython';
  }
  if (paths.some((p) => p.endsWith('.py'))) {
    return 'python';
  }
  if (paths.some((p) => p.endsWith('.rb') || p.endsWith('/gemfile') || p === 'gemfile' || p === 'config.ru')) {
    return 'ruby';
  }
  if (paths.some((p) => p.endsWith('.r') || p.endsWith('.rmd') || p.endsWith('.qmd'))) {
    return 'webr';
  }
  if (paths.some((p) => p.endsWith('.pl') || p.endsWith('.prolog'))) {
    return 'swi-prolog';
  }
  if (paths.some((p) => p.endsWith('.lua'))) {
    const combined = (files || [])
      .filter((f) => /\.lua$/i.test(f.path || ''))
      .map((f) => f.content || '')
      .join('\n');
    return /--\s*lua\s*[:=]?\s*5\.3\b/i.test(combined) || /\bfengari\b/i.test(combined)
      ? 'fengari'
      : 'wasmoon';
  }
  if (
    paths.some(
      (p) =>
        p.endsWith('.csproj') ||
        p.endsWith('.razor') ||
        /(^|\/)_framework\/(?:blazor|dotnet)\.boot\.json$/i.test(p),
    )
  ) {
    return 'dotnet';
  }
  if (paths.some((p) => p.endsWith('.wasm')) && !paths.some((p) => p === 'package.json')) {
    return 'wasmer';
  }
  return null;
}

const INITIAL_SNAPSHOT: NativeRuntimeSnapshot = {
  runtimeId: null,
  projectId: null,
  status: 'idle',
  stageLabel: 'Idle',
  capabilities: null,
  lastResult: null,
  error: null,
  currentPath: '/',
  runCount: 0,
};

async function createAdapterInstance(runtimeId: NativeRuntimeId): Promise<NativeRuntimeAdapter> {
  switch (runtimeId) {
    case 'python': {
      const { PyodideWorkerAdapter } = await import('./adapters/pyodideWorkerAdapter');
      return new PyodideWorkerAdapter();
    }
    case 'php': {
      const { PhpWorkerAdapter } = await import('./adapters/phpWorkerAdapter');
      return new PhpWorkerAdapter('php');
    }
    case 'wordpress': {
      const { PhpWorkerAdapter } = await import('./adapters/phpWorkerAdapter');
      return new PhpWorkerAdapter('wordpress');
    }
    case 'jq': {
      const { JqWorkerAdapter } = await import('./adapters/jqWorkerAdapter');
      return new JqWorkerAdapter();
    }
    case 'ruby': {
      const { RubyWorkerAdapter } = await import('./adapters/rubyWorkerAdapter');
      return new RubyWorkerAdapter();
    }
    case 'wasmer': {
      const { WasmerWorkerAdapter } = await import('./adapters/wasmerWorkerAdapter');
      return new WasmerWorkerAdapter();
    }
    case 'micropython': {
      const { MicroPythonWorkerAdapter } = await import('./adapters/micropythonWorkerAdapter');
      return new MicroPythonWorkerAdapter();
    }
    case 'quickjs': {
      const { QuickJsWorkerAdapter } = await import('./adapters/quickjsWorkerAdapter');
      return new QuickJsWorkerAdapter();
    }
    case 'wasmoon': {
      const { WasmoonWorkerAdapter } = await import('./adapters/wasmoonWorkerAdapter');
      return new WasmoonWorkerAdapter();
    }
    case 'fengari': {
      const { FengariWorkerAdapter } = await import('./adapters/fengariWorkerAdapter');
      return new FengariWorkerAdapter();
    }
    case 'webr': {
      const { WebRWorkerAdapter } = await import('./adapters/webrWorkerAdapter');
      return new WebRWorkerAdapter();
    }
    case 'swi-prolog': {
      const { SwiPrologWorkerAdapter } = await import('./adapters/swiPrologWorkerAdapter');
      return new SwiPrologWorkerAdapter();
    }
    case 'dotnet': {
      const { DotNetWasmAdapter } = await import('./adapters/dotnetWorkerAdapter');
      return new DotNetWasmAdapter();
    }
    default: {
      throw createUnsupportedRuntimeError(String(runtimeId));
    }
  }
}

class NativeRuntimeManager {
  private snapshot: NativeRuntimeSnapshot = INITIAL_SNAPSHOT;
  private listeners = new Set<() => void>();
  private adapter: NativeRuntimeAdapter | null = null;
  private activeEpoch = 0;
  private initPromise: Promise<void> | null = null;
  private latestFiles: ProjectFile[] = [];

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): NativeRuntimeSnapshot => this.snapshot;

  private updateSnapshot(partial: Partial<NativeRuntimeSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private emitLog = (entry: NativeLogEntry): void => {
    outputLogService.appendLog('runtime', entry.level, entry.message);
  };

  private checkTrust(
    projectId: string,
    files: ProjectFile[],
    trustLevel?: ProjectTrustLevel,
    importSource?: { repoFullName?: string; commitSha?: string },
    intent: 'native-init' | 'native-run' | 'native-reset' = 'native-init',
  ): { allowed: boolean; reason?: string } {
    const auth = authorizeExecution({
      projectId,
      intent,
      files,
      trustLevel,
      importSource,
    });
    if (!auth.allowed) {
      return {
        allowed: false,
        reason:
          auth.reason ||
          'Execution blocked until imported repository is explicitly trusted.',
      };
    }
    return { allowed: true };
  }

  public async activateProject(options: {
    projectId: string;
    runtimeId: NativeRuntimeId;
    files: ProjectFile[];
    trustLevel?: ProjectTrustLevel;
    importSource?: { repoFullName?: string; commitSha?: string };
    autoRun?: boolean;
  }): Promise<void> {
    const { projectId, runtimeId, files, trustLevel, importSource, autoRun = true } = options;
    this.latestFiles = files;

    const switching =
      this.snapshot.projectId !== projectId || this.snapshot.runtimeId !== runtimeId;

    if (switching) {
      this.dispose();
    }

    const epoch = ++this.activeEpoch;
    const trustCheck = this.checkTrust(projectId, files, trustLevel, importSource);
    if (!trustCheck.allowed) {
      this.updateSnapshot({
        runtimeId,
        projectId,
        status: 'idle',
        stageLabel: 'Execution blocked pending repository trust approval',
        error: null,
        lastResult: null,
      });
      return;
    }

    await this.ensureInitialized(projectId, runtimeId, files, epoch);
    if (epoch !== this.activeEpoch || this.snapshot.status === 'error') return;

    if (autoRun) {
      await this.execute({ _files: files } as NativeExecutionRequest & { _files?: ProjectFile[] }, files);
    }
  }

  private async ensureInitialized(
    projectId: string,
    runtimeId: NativeRuntimeId,
    files: ProjectFile[],
    epoch: number,
  ): Promise<void> {
    if (this.adapter && this.snapshot.status === 'ready' && this.snapshot.runtimeId === runtimeId) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      try {
        const adapter = await createAdapterInstance(runtimeId);
        if (epoch !== this.activeEpoch) {
          adapter.dispose();
          return;
        }
        this.adapter = adapter;
        this.updateSnapshot({
          runtimeId,
          projectId,
          status: 'initializing',
          stageLabel: `Initializing ${adapter.capabilities.label}...`,
          capabilities: adapter.capabilities,
          error: null,
        });

        await adapter.init(files, this.emitLog, (label) => {
          if (epoch === this.activeEpoch && label) {
            this.updateSnapshot({ stageLabel: label });
          }
        });

        if (epoch !== this.activeEpoch) {
          adapter.dispose();
          return;
        }

        this.updateSnapshot({
          status: 'ready',
          stageLabel: `${adapter.capabilities.label} Ready`,
          capabilities: adapter.capabilities,
          error: null,
        });
      } catch (err) {
        if (epoch !== this.activeEpoch) return;
        const message = err instanceof Error ? err.message : String(err);
        this.emitLog({ level: 'error', message });
        this.adapter?.dispose();
        this.adapter = null;
        this.updateSnapshot({
          status: 'error',
          stageLabel: 'Runtime initialization failed',
          error: message,
        });
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  public async syncFiles(projectId: string, files: ProjectFile[]): Promise<void> {
    if (this.snapshot.projectId !== projectId || !this.adapter) return;
    this.latestFiles = files;
    if (this.snapshot.status === 'ready') {
      try {
        await this.adapter.syncFiles(files);
      } catch {
        // Sync errors surface explicitly during next execute()
      }
    }
  }

  public async listPythonPackages(): Promise<string[]> {
    if (this.snapshot.runtimeId !== 'python' || !this.adapter) return [];
    const py = this.adapter as PyodideWorkerAdapter;
    return typeof py.listPackages === 'function' ? py.listPackages() : [];
  }

  public async installPythonPackages(names: string[]): Promise<PythonPackageOperationResult> {
    const projectId = this.snapshot.projectId;
    if (this.snapshot.runtimeId !== 'python' || !projectId || !this.adapter) {
      return {
        installed: [],
        alreadyLoaded: [],
        rejected: [],
        errors: [{ name: 'runtime', message: 'Python runtime is not initialized.' }],
      };
    }
    const trustCheck = this.checkTrust(projectId, this.latestFiles, undefined, undefined, 'native-run');
    if (!trustCheck.allowed) {
      return {
        installed: [],
        alreadyLoaded: [],
        rejected: [],
        errors: [{ name: 'trust', message: trustCheck.reason || 'Untrusted repository cannot install packages.' }],
      };
    }
    const py = this.adapter as PyodideWorkerAdapter;
    return py.installPackages(names, this.emitLog, (label) => {
      if (label) this.updateSnapshot({ stageLabel: label });
    });
  }

  public async removePythonPackage(name: string): Promise<{ removed: string; packagesLoaded: string[]; note: string }> {
    if (this.snapshot.runtimeId !== 'python' || !this.adapter) {
      return { removed: name, packagesLoaded: [], note: 'Python runtime is not initialized.' };
    }
    const py = this.adapter as PyodideWorkerAdapter;
    return py.removePackage(name);
  }

  public async inspectPythonDataset(path: string): Promise<NativeDataFrameSummary | null> {
    if (this.snapshot.runtimeId !== 'python' || !this.adapter) return null;
    const py = this.adapter as PyodideWorkerAdapter;
    return py.inspectDataset(path);
  }

  public async exportWordPressSnapshot(): Promise<WordPressSnapshot | null> {
    if (this.snapshot.runtimeId !== 'wordpress' || !this.adapter) return null;
    const wp = this.adapter as PhpWorkerAdapter;
    return wp.exportWordPressSnapshot();
  }

  public async importWordPressSnapshot(
    snapshot: WordPressSnapshot,
  ): Promise<{ restored: boolean; byteLength: number; sha256: string } | null> {
    if (this.snapshot.runtimeId !== 'wordpress' || !this.adapter) return null;
    const wp = this.adapter as PhpWorkerAdapter;
    return wp.importWordPressSnapshot(snapshot);
  }

  public async listWordPressExtensions() {
    if (this.snapshot.runtimeId !== 'wordpress' || !this.adapter) return null;
    const wp = this.adapter as PhpWorkerAdapter;
    return wp.listWordPressExtensions();
  }

  public async execute(
    request: NativeExecutionRequest,
    filesOverride?: ProjectFile[],
  ): Promise<NativeExecutionResult> {
    const runtimeId = this.snapshot.runtimeId;
    const projectId = this.snapshot.projectId;
    if (!runtimeId || !projectId) {
      return {
        ok: false,
        stdout: '',
        stderr: 'No active native runtime selected.',
        exitCode: 1,
        durationMs: 0,
      };
    }

    const files = filesOverride ?? this.latestFiles;
    this.latestFiles = files;
    const trustCheck = this.checkTrust(projectId, files, undefined, undefined, 'native-run');
    if (!trustCheck.allowed) {
      const reason = trustCheck.reason || 'Untrusted repository cannot run code.';
      this.emitLog({ level: 'warn', message: reason });
      return {
        ok: false,
        stdout: '',
        stderr: reason,
        exitCode: 1,
        durationMs: 0,
        error: reason,
      };
    }

    const epoch = this.activeEpoch;
    if (!this.adapter) {
      await this.ensureInitialized(projectId, runtimeId, files, epoch);
      if (!this.adapter || epoch !== this.activeEpoch) {
        return {
          ok: false,
          stdout: '',
          stderr: this.snapshot.error || 'Native runtime initialization failed.',
          exitCode: 1,
          durationMs: 0,
        };
      }
    }

    this.updateSnapshot({
      status: 'running',
      stageLabel: `Running ${this.adapter.capabilities.label}...`,
      error: null,
    });

    const enrichedRequest = { ...request, _files: files } as NativeExecutionRequest & {
      _files: ProjectFile[];
    };
    const result = await this.adapter.execute(enrichedRequest, this.emitLog);

    if (epoch !== this.activeEpoch) {
      return result;
    }

    this.updateSnapshot({
      status: 'ready',
      stageLabel: result.ok
        ? `${this.adapter.capabilities.label} (${result.durationMs}ms)`
        : `${this.adapter.capabilities.label} reported error`,
      lastResult: result,
      currentPath: result.currentPath ?? this.snapshot.currentPath,
      error: result.error ?? null,
      runCount: this.snapshot.runCount + 1,
    });

    return result;
  }

  public cancel(): void {
    if (!this.adapter) return;
    this.activeEpoch += 1;
    this.adapter.cancel(this.emitLog);
    this.adapter = null;
    this.initPromise = null;
    this.updateSnapshot({
      status: 'idle',
      stageLabel: 'Execution cancelled (worker terminated)',
      error: null,
    });
  }

  public async reset(files?: ProjectFile[]): Promise<void> {
    const runtimeId = this.snapshot.runtimeId;
    const projectId = this.snapshot.projectId;
    if (!runtimeId || !projectId) return;
    const targetFiles = files ?? this.latestFiles;
    this.latestFiles = targetFiles;
    const trustCheck = this.checkTrust(projectId, targetFiles, undefined, undefined, 'native-reset');
    if (!trustCheck.allowed) {
      const reason = trustCheck.reason || 'Untrusted repository cannot initialize runtime.';
      this.emitLog({ level: 'warn', message: reason });
      this.updateSnapshot({
        status: 'idle',
        stageLabel: 'Execution blocked pending repository trust approval',
        error: null,
        lastResult: null,
      });
      return;
    }
    this.activeEpoch += 1;
    const epoch = this.activeEpoch;
    this.adapter?.dispose();
    this.adapter = null;
    this.initPromise = null;
    this.updateSnapshot({
      status: 'initializing',
      stageLabel: 'Resetting runtime workspace...',
      lastResult: null,
      error: null,
      currentPath: '/',
    });
    await this.ensureInitialized(projectId, runtimeId, targetFiles, epoch);
    if (epoch === this.activeEpoch && this.adapter && this.snapshot.status === 'ready') {
      await this.execute({}, targetFiles);
    }
  }

  public dispose(): void {
    this.activeEpoch += 1;
    if (this.adapter) {
      this.adapter.dispose();
      this.adapter = null;
    }
    this.initPromise = null;
    this.latestFiles = [];
    this.updateSnapshot(INITIAL_SNAPSHOT);
  }
}

export const nativeRuntimeManager = new NativeRuntimeManager();

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__GBCODER_NATIVE_RUNTIME__ = nativeRuntimeManager;
}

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

const IGNORED_NATIVE_DETECT_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  'coverage',
  '.turbo',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'obj',
  '__macosx',
  '.pytest_cache',
]);

function isIgnoredNativePath(rawPath: string): boolean {
  const clean = (rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (IGNORED_NATIVE_DETECT_DIRS.has(parts[i].toLowerCase())) return true;
  }
  return false;
}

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

  const relevantFiles = (files || []).filter((f) => f && f.path && !isIgnoredNativePath(f.path));
  const paths = relevantFiles.map((f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase());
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
    relevantFiles.some((f) => /\.py$/i.test(f.path || '') && /#\s*runtime:\s*micropython/i.test(f.content || ''))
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
    const combined = relevantFiles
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

export interface NativeTargetSessionSnapshot extends NativeRuntimeSnapshot {
  targetId: string;
  rootDir: string;
  workerActive: boolean;
  lastActivityAt: number;
  isBusy: boolean;
  generation: number;
}

interface NativeSessionRecord {
  key: string;
  projectId: string;
  targetId: string;
  runtimeId: NativeRuntimeId;
  rootDir: string;
  adapter: NativeRuntimeAdapter | null;
  activeEpoch: number;
  initPromise: Promise<void> | null;
  latestFiles: ProjectFile[];
  lastActivityAt: number;
  snapshot: NativeRuntimeSnapshot;
}

function makeNativeSessionKey(projectId: string, targetId: string): string {
  return `${projectId}::${targetId}`;
}

function scopeFilesToRootDir(files: ProjectFile[], rootDir: string): ProjectFile[] {
  const cleanRoot = (rootDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleanRoot) return files;
  const prefix = `${cleanRoot}/`;
  const scoped: ProjectFile[] = [];
  for (const file of files || []) {
    const cleanPath = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (cleanPath.startsWith(prefix)) {
      scoped.push({ ...file, path: cleanPath.slice(prefix.length) });
    }
  }
  return scoped.length > 0 ? scoped : files;
}

class NativeRuntimeManager {
  private sessions = new Map<string, NativeSessionRecord>();
  private primaryKeyByProject = new Map<string, string>();
  private activePrimaryKey: string | null = null;
  private snapshot: NativeRuntimeSnapshot = INITIAL_SNAPSHOT;
  private listeners = new Set<() => void>();

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): NativeRuntimeSnapshot => this.snapshot;

  public getTargetSnapshot(projectId: string, targetId: string): NativeTargetSessionSnapshot | null {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec) return null;
    return {
      ...rec.snapshot,
      targetId: rec.targetId,
      rootDir: rec.rootDir,
      workerActive: Boolean(rec.adapter),
      lastActivityAt: rec.lastActivityAt,
      isBusy: rec.snapshot.status === 'initializing' || rec.snapshot.status === 'running',
      generation: rec.activeEpoch,
    };
  }

  public listProjectSessions(projectId: string): NativeTargetSessionSnapshot[] {
    const list: NativeTargetSessionSnapshot[] = [];
    for (const rec of this.sessions.values()) {
      if (rec.projectId !== projectId) continue;
      list.push({
        ...rec.snapshot,
        targetId: rec.targetId,
        rootDir: rec.rootDir,
        workerActive: Boolean(rec.adapter),
        lastActivityAt: rec.lastActivityAt,
        isBusy: rec.snapshot.status === 'initializing' || rec.snapshot.status === 'running',
        generation: rec.activeEpoch,
      });
    }
    return list;
  }

  public listAllSessions(): NativeTargetSessionSnapshot[] {
    const list: NativeTargetSessionSnapshot[] = [];
    for (const rec of this.sessions.values()) {
      list.push({
        ...rec.snapshot,
        targetId: rec.targetId,
        rootDir: rec.rootDir,
        workerActive: Boolean(rec.adapter),
        lastActivityAt: rec.lastActivityAt,
        isBusy: rec.snapshot.status === 'initializing' || rec.snapshot.status === 'running',
        generation: rec.activeEpoch,
      });
    }
    return list;
  }

  public getActiveRuntimeCount(projectId?: string): number {
    let count = 0;
    for (const rec of this.sessions.values()) {
      if (projectId && rec.projectId !== projectId) continue;
      if (
        rec.adapter &&
        (rec.snapshot.status === 'ready' ||
          rec.snapshot.status === 'running' ||
          rec.snapshot.status === 'initializing')
      ) {
        count += 1;
      }
    }
    return count;
  }

  public setPrimarySelection(projectId: string, targetId: string): void {
    const key = makeNativeSessionKey(projectId, targetId);
    if (this.sessions.has(key)) {
      this.primaryKeyByProject.set(projectId, key);
      this.activePrimaryKey = key;
      this.syncPrimarySnapshot();
    }
  }

  private getOrCreateRecord(
    projectId: string,
    targetId: string,
    runtimeId: NativeRuntimeId,
    rootDir = '',
  ): NativeSessionRecord {
    const key = makeNativeSessionKey(projectId, targetId);
    let rec = this.sessions.get(key);
    if (rec && rec.runtimeId !== runtimeId) {
      this.disposeRecord(rec);
      rec = undefined;
    }
    if (!rec) {
      rec = {
        key,
        projectId,
        targetId,
        runtimeId,
        rootDir,
        adapter: null,
        activeEpoch: 0,
        initPromise: null,
        latestFiles: [],
        lastActivityAt: Date.now(),
        snapshot: {
          ...INITIAL_SNAPSHOT,
          runtimeId,
          projectId,
        },
      };
      this.sessions.set(key, rec);
    } else if (rootDir && rec.rootDir !== rootDir) {
      rec.rootDir = rootDir;
    }
    return rec;
  }

  private getPrimaryRecord(): NativeSessionRecord | null {
    if (this.activePrimaryKey) {
      const rec = this.sessions.get(this.activePrimaryKey);
      if (rec) return rec;
    }
    const first = this.sessions.values().next();
    return first.done ? null : first.value;
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private syncPrimarySnapshot(): void {
    const primary = this.getPrimaryRecord();
    this.snapshot = primary ? primary.snapshot : INITIAL_SNAPSHOT;
    this.notifyListeners();
  }

  private updateRecordSnapshot(
    rec: NativeSessionRecord,
    partial: Partial<NativeRuntimeSnapshot>,
  ): void {
    rec.snapshot = { ...rec.snapshot, ...partial };
    rec.lastActivityAt = Date.now();
    if (!this.activePrimaryKey || this.activePrimaryKey === rec.key) {
      this.activePrimaryKey = rec.key;
      this.snapshot = rec.snapshot;
    }
    this.notifyListeners();
  }

  private disposeRecord(rec: NativeSessionRecord): void {
    rec.activeEpoch += 1;
    if (rec.adapter) {
      try {
        rec.adapter.dispose();
      } catch {
        // Ignore disposal error
      }
      rec.adapter = null;
    }
    rec.initPromise = null;
    rec.latestFiles = [];
    rec.snapshot = {
      ...INITIAL_SNAPSHOT,
      runtimeId: rec.runtimeId,
      projectId: rec.projectId,
    };
    rec.lastActivityAt = Date.now();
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

  public async activateTarget(options: {
    projectId: string;
    targetId: string;
    runtimeId: NativeRuntimeId;
    files: ProjectFile[];
    rootDir?: string;
    trustLevel?: ProjectTrustLevel;
    importSource?: { repoFullName?: string; commitSha?: string };
    autoRun?: boolean;
    makePrimary?: boolean;
  }): Promise<NativeTargetSessionSnapshot> {
    const {
      projectId,
      targetId,
      runtimeId,
      files,
      rootDir = '',
      trustLevel,
      importSource,
      autoRun = false,
      makePrimary = false,
    } = options;

    const rec = this.getOrCreateRecord(projectId, targetId, runtimeId, rootDir);
    rec.latestFiles = files;

    if (makePrimary || !this.activePrimaryKey || !this.sessions.has(this.activePrimaryKey)) {
      this.activePrimaryKey = rec.key;
      this.primaryKeyByProject.set(projectId, rec.key);
    }

    const trustCheck = this.checkTrust(projectId, files, trustLevel, importSource);
    if (!trustCheck.allowed) {
      this.updateRecordSnapshot(rec, {
        runtimeId,
        projectId,
        status: 'idle',
        stageLabel: 'Execution blocked pending repository trust approval',
        error: null,
        lastResult: null,
      });
      return this.getTargetSnapshot(projectId, targetId)!;
    }

    const epoch = ++rec.activeEpoch;
    await this.ensureRecordInitialized(rec, scopeFilesToRootDir(files, rec.rootDir), epoch);
    if (epoch !== rec.activeEpoch || rec.snapshot.status === 'error') {
      return this.getTargetSnapshot(projectId, targetId)!;
    }

    if (autoRun) {
      await this.executeTarget(
        projectId,
        targetId,
        { cwd: rec.rootDir || undefined },
        files,
      );
    }

    return this.getTargetSnapshot(projectId, targetId)!;
  }

  public async activateProject(options: {
    projectId: string;
    runtimeId: NativeRuntimeId;
    files: ProjectFile[];
    trustLevel?: ProjectTrustLevel;
    importSource?: { repoFullName?: string; commitSha?: string };
    autoRun?: boolean;
    targetId?: string;
    rootDir?: string;
  }): Promise<void> {
    const targetId = options.targetId ?? `native:${options.runtimeId}:${options.rootDir || 'root'}`;
    await this.activateTarget({
      projectId: options.projectId,
      targetId,
      runtimeId: options.runtimeId,
      files: options.files,
      rootDir: options.rootDir ?? '',
      trustLevel: options.trustLevel,
      importSource: options.importSource,
      autoRun: options.autoRun ?? true,
      makePrimary: true,
    });
  }

  private async ensureRecordInitialized(
    rec: NativeSessionRecord,
    scopedFiles: ProjectFile[],
    epoch: number,
  ): Promise<void> {
    if (rec.adapter && rec.snapshot.status === 'ready') {
      return;
    }
    if (rec.initPromise) {
      return rec.initPromise;
    }

    rec.initPromise = (async () => {
      try {
        const adapter = await createAdapterInstance(rec.runtimeId);
        if (epoch !== rec.activeEpoch) {
          adapter.dispose();
          return;
        }
        rec.adapter = adapter;
        this.updateRecordSnapshot(rec, {
          runtimeId: rec.runtimeId,
          projectId: rec.projectId,
          status: 'initializing',
          stageLabel: `Initializing ${adapter.capabilities.label}...`,
          capabilities: adapter.capabilities,
          error: null,
        });

        await adapter.init(scopedFiles, this.emitLog, (label) => {
          if (epoch === rec.activeEpoch && label) {
            this.updateRecordSnapshot(rec, { stageLabel: label });
          }
        });

        if (epoch !== rec.activeEpoch) {
          adapter.dispose();
          return;
        }

        this.updateRecordSnapshot(rec, {
          status: 'ready',
          stageLabel: `${adapter.capabilities.label} Ready`,
          capabilities: adapter.capabilities,
          error: null,
        });
      } catch (err) {
        if (epoch !== rec.activeEpoch) return;
        const message = err instanceof Error ? err.message : String(err);
        this.emitLog({ level: 'error', message });
        rec.adapter?.dispose();
        rec.adapter = null;
        this.updateRecordSnapshot(rec, {
          status: 'error',
          stageLabel: 'Runtime initialization failed',
          error: message,
        });
      } finally {
        rec.initPromise = null;
      }
    })();

    return rec.initPromise;
  }

  public async syncTargetFiles(
    projectId: string,
    targetId: string,
    files: ProjectFile[],
  ): Promise<void> {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec || !rec.adapter) return;
    rec.latestFiles = files;
    if (rec.snapshot.status === 'ready') {
      try {
        await rec.adapter.syncFiles(scopeFilesToRootDir(files, rec.rootDir));
      } catch {
        // Sync errors surface explicitly during next execute()
      }
    }
  }

  public async syncFiles(projectId: string, files: ProjectFile[]): Promise<void> {
    await this.syncProjectFiles(projectId, files);
  }

  public async syncProjectFiles(projectId: string, files: ProjectFile[]): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const rec of this.sessions.values()) {
      if (rec.projectId !== projectId || !rec.adapter) continue;
      rec.latestFiles = files;
      if (rec.snapshot.status === 'ready') {
        tasks.push(
          rec.adapter.syncFiles(scopeFilesToRootDir(files, rec.rootDir)).catch(() => {
            // Sync errors surface explicitly during next execute()
          }),
        );
      }
    }
    await Promise.all(tasks);
  }

  private findSessionForRuntime(runtimeId: NativeRuntimeId, projectId?: string): NativeSessionRecord | null {
    const primary = this.getPrimaryRecord();
    if (
      primary &&
      primary.runtimeId === runtimeId &&
      (!projectId || primary.projectId === projectId)
    ) {
      return primary;
    }
    for (const rec of this.sessions.values()) {
      if (rec.runtimeId === runtimeId && (!projectId || rec.projectId === projectId)) {
        return rec;
      }
    }
    return null;
  }

  public async listPythonPackages(projectId?: string): Promise<string[]> {
    const rec = this.findSessionForRuntime('python', projectId);
    if (!rec?.adapter) return [];
    const py = rec.adapter as PyodideWorkerAdapter;
    return typeof py.listPackages === 'function' ? py.listPackages() : [];
  }

  public async listPythonPackagesForTarget(projectId: string, targetId: string): Promise<string[]> {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec?.adapter || rec.runtimeId !== 'python') return [];
    const py = rec.adapter as PyodideWorkerAdapter;
    return typeof py.listPackages === 'function' ? py.listPackages() : [];
  }

  public async installPythonPackagesForTarget(
    projectId: string,
    targetId: string,
    names: string[],
    onLog?: (line: string) => void,
  ): Promise<PythonPackageOperationResult> {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec || !rec.adapter || rec.runtimeId !== 'python') {
      return {
        installed: [],
        alreadyLoaded: [],
        rejected: [],
        errors: [{ name: 'runtime', message: `Python target "${targetId}" is not initialized.` }],
      };
    }
    const trustCheck = this.checkTrust(rec.projectId, rec.latestFiles, undefined, undefined, 'native-run');
    if (!trustCheck.allowed) {
      return {
        installed: [],
        alreadyLoaded: [],
        rejected: [],
        errors: [{ name: 'trust', message: trustCheck.reason || 'Untrusted repository cannot install packages.' }],
      };
    }
    const py = rec.adapter as PyodideWorkerAdapter;
    return py.installPackages(
      names,
      (entry) => {
        this.emitLog(entry);
        onLog?.(entry.message);
      },
      (label) => {
        if (label) {
          this.updateRecordSnapshot(rec, { stageLabel: label });
          onLog?.(label);
        }
      },
    );
  }

  public async installPythonPackages(
    names: string[],
    projectId?: string,
  ): Promise<PythonPackageOperationResult> {
    const rec = this.findSessionForRuntime('python', projectId);
    if (!rec || !rec.adapter) {
      return {
        installed: [],
        alreadyLoaded: [],
        rejected: [],
        errors: [{ name: 'runtime', message: 'Python runtime is not initialized.' }],
      };
    }
    const trustCheck = this.checkTrust(rec.projectId, rec.latestFiles, undefined, undefined, 'native-run');
    if (!trustCheck.allowed) {
      return {
        installed: [],
        alreadyLoaded: [],
        rejected: [],
        errors: [{ name: 'trust', message: trustCheck.reason || 'Untrusted repository cannot install packages.' }],
      };
    }
    const py = rec.adapter as PyodideWorkerAdapter;
    return py.installPackages(names, this.emitLog, (label) => {
      if (label) this.updateRecordSnapshot(rec, { stageLabel: label });
    });
  }

  public async removePythonPackage(
    name: string,
    projectId?: string,
  ): Promise<{ removed: string; packagesLoaded: string[]; note: string }> {
    const rec = this.findSessionForRuntime('python', projectId);
    if (!rec?.adapter) {
      return { removed: name, packagesLoaded: [], note: 'Python runtime is not initialized.' };
    }
    const py = rec.adapter as PyodideWorkerAdapter;
    return py.removePackage(name);
  }

  public async inspectPythonDataset(path: string, projectId?: string): Promise<NativeDataFrameSummary | null> {
    const rec = this.findSessionForRuntime('python', projectId);
    if (!rec?.adapter) return null;
    const py = rec.adapter as PyodideWorkerAdapter;
    return py.inspectDataset(path);
  }

  public async resetPythonNamespace(
    projectId: string,
    targetId: string,
    namespaceId: string,
  ): Promise<boolean> {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec?.adapter || rec.runtimeId !== 'python') return false;
    const py = rec.adapter as PyodideWorkerAdapter;
    if (typeof py.resetNamespace !== 'function') return false;
    await py.resetNamespace(namespaceId);
    return true;
  }

  public getTargetGeneration(projectId: string, targetId: string): number {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    return rec?.activeEpoch ?? 0;
  }

  public async exportWordPressSnapshot(projectId?: string): Promise<WordPressSnapshot | null> {
    const rec = this.findSessionForRuntime('wordpress', projectId);
    if (!rec?.adapter) return null;
    const wp = rec.adapter as PhpWorkerAdapter;
    return wp.exportWordPressSnapshot();
  }

  public async importWordPressSnapshot(
    snapshot: WordPressSnapshot,
    projectId?: string,
  ): Promise<{ restored: boolean; byteLength: number; sha256: string } | null> {
    const rec = this.findSessionForRuntime('wordpress', projectId);
    if (!rec?.adapter) return null;
    const wp = rec.adapter as PhpWorkerAdapter;
    return wp.importWordPressSnapshot(snapshot);
  }

  public async listWordPressExtensions(projectId?: string) {
    const rec = this.findSessionForRuntime('wordpress', projectId);
    if (!rec?.adapter) return null;
    const wp = rec.adapter as PhpWorkerAdapter;
    return wp.listWordPressExtensions();
  }

  public async executeTarget(
    projectId: string,
    targetId: string,
    request: NativeExecutionRequest,
    filesOverride?: ProjectFile[],
  ): Promise<NativeExecutionResult> {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec) {
      return {
        ok: false,
        stdout: '',
        stderr: `No initialized native runtime session found for target "${targetId}".`,
        exitCode: 1,
        durationMs: 0,
      };
    }

    const files = filesOverride ?? rec.latestFiles;
    rec.latestFiles = files;
    const trustCheck = this.checkTrust(rec.projectId, files, undefined, undefined, 'native-run');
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

    const epoch = rec.activeEpoch;
    const scopedFiles = scopeFilesToRootDir(files, rec.rootDir);
    if (!rec.adapter) {
      await this.ensureRecordInitialized(rec, scopedFiles, epoch);
      if (!rec.adapter || epoch !== rec.activeEpoch) {
        return {
          ok: false,
          stdout: '',
          stderr: rec.snapshot.error || 'Native runtime initialization failed.',
          exitCode: 1,
          durationMs: 0,
        };
      }
    }

    this.updateRecordSnapshot(rec, {
      status: 'running',
      stageLabel: `Running ${rec.adapter.capabilities.label}...`,
      error: null,
    });

    const enrichedRequest = { ...request, _files: scopedFiles } as NativeExecutionRequest & {
      _files: ProjectFile[];
    };
    const result = await rec.adapter.execute(enrichedRequest, this.emitLog);

    if (epoch !== rec.activeEpoch) {
      return result;
    }

    this.updateRecordSnapshot(rec, {
      status: 'ready',
      stageLabel: result.ok
        ? `${rec.adapter.capabilities.label} (${result.durationMs}ms)`
        : `${rec.adapter.capabilities.label} reported error`,
      lastResult: result,
      currentPath: result.currentPath ?? rec.snapshot.currentPath,
      error: result.error ?? null,
      runCount: rec.snapshot.runCount + 1,
    });

    return result;
  }

  public async execute(
    request: NativeExecutionRequest,
    filesOverride?: ProjectFile[],
  ): Promise<NativeExecutionResult> {
    const primary = this.getPrimaryRecord();
    if (!primary) {
      return {
        ok: false,
        stdout: '',
        stderr: 'No active native runtime selected.',
        exitCode: 1,
        durationMs: 0,
      };
    }
    return this.executeTarget(primary.projectId, primary.targetId, request, filesOverride);
  }

  public cancelTarget(projectId: string, targetId: string): void {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec) return;
    rec.activeEpoch += 1;
    if (rec.adapter) {
      rec.adapter.cancel(this.emitLog);
      rec.adapter = null;
    }
    rec.initPromise = null;
    this.updateRecordSnapshot(rec, {
      status: 'idle',
      stageLabel: 'Execution cancelled (worker terminated)',
      error: null,
    });
  }

  public cancel(): void {
    const primary = this.getPrimaryRecord();
    if (!primary) return;
    this.cancelTarget(primary.projectId, primary.targetId);
  }

  public stopTarget(projectId: string, targetId: string): boolean {
    const key = makeNativeSessionKey(projectId, targetId);
    const rec = this.sessions.get(key);
    if (!rec) return false;
    this.disposeRecord(rec);
    this.sessions.delete(key);
    if (this.activePrimaryKey === key) {
      this.activePrimaryKey = null;
    }
    if (this.primaryKeyByProject.get(projectId) === key) {
      this.primaryKeyByProject.delete(projectId);
    }
    this.syncPrimarySnapshot();
    return true;
  }

  public async resetTarget(
    projectId: string,
    targetId: string,
    files?: ProjectFile[],
    options?: { autoRun?: boolean },
  ): Promise<void> {
    const rec = this.sessions.get(makeNativeSessionKey(projectId, targetId));
    if (!rec) return;
    const targetFiles = files ?? rec.latestFiles;
    rec.latestFiles = targetFiles;
    const trustCheck = this.checkTrust(rec.projectId, targetFiles, undefined, undefined, 'native-reset');
    if (!trustCheck.allowed) {
      const reason = trustCheck.reason || 'Untrusted repository cannot initialize runtime.';
      this.emitLog({ level: 'warn', message: reason });
      this.updateRecordSnapshot(rec, {
        status: 'idle',
        stageLabel: 'Execution blocked pending repository trust approval',
        error: null,
        lastResult: null,
      });
      return;
    }
    rec.activeEpoch += 1;
    const epoch = rec.activeEpoch;
    rec.adapter?.dispose();
    rec.adapter = null;
    rec.initPromise = null;
    this.updateRecordSnapshot(rec, {
      status: 'initializing',
      stageLabel: 'Resetting runtime workspace...',
      lastResult: null,
      error: null,
      currentPath: '/',
    });
    await this.ensureRecordInitialized(rec, scopeFilesToRootDir(targetFiles, rec.rootDir), epoch);
    if (options?.autoRun !== false && epoch === rec.activeEpoch && rec.adapter && rec.snapshot.status === 'ready') {
      await this.executeTarget(projectId, targetId, {}, targetFiles);
    }
  }

  public async reset(files?: ProjectFile[]): Promise<void> {
    const primary = this.getPrimaryRecord();
    if (!primary) return;
    await this.resetTarget(primary.projectId, primary.targetId, files, { autoRun: true });
  }

  public disposeProject(projectId: string): void {
    for (const [key, rec] of Array.from(this.sessions.entries())) {
      if (rec.projectId !== projectId) continue;
      this.disposeRecord(rec);
      this.sessions.delete(key);
      if (this.activePrimaryKey === key) this.activePrimaryKey = null;
    }
    this.primaryKeyByProject.delete(projectId);
    this.syncPrimarySnapshot();
  }

  public disposeOtherProjects(keepProjectId: string): void {
    for (const [key, rec] of Array.from(this.sessions.entries())) {
      if (rec.projectId === keepProjectId) continue;
      this.disposeRecord(rec);
      this.sessions.delete(key);
      if (this.activePrimaryKey === key) this.activePrimaryKey = null;
      this.primaryKeyByProject.delete(rec.projectId);
    }
    this.syncPrimarySnapshot();
  }

  public dispose(): void {
    for (const rec of this.sessions.values()) {
      this.disposeRecord(rec);
    }
    this.sessions.clear();
    this.primaryKeyByProject.clear();
    this.activePrimaryKey = null;
    this.snapshot = INITIAL_SNAPSHOT;
    this.notifyListeners();
  }
}

export const nativeRuntimeManager = new NativeRuntimeManager();

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__GBCODER_NATIVE_RUNTIME__ = nativeRuntimeManager;
}

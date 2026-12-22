import React, { useEffect, useMemo, useState } from 'react';
import Codicon from '../ui/Codicon';
import type { ProjectFile } from '../../types/files';
import type { IdeWorkspaceSnapshot } from '../../services/runtime/ideRuntimeBridge';
import {
  defaultTaskOrchestrator,
  type OrchestrationSummary,
  type TaskConfiguration,
  type TaskRunState,
} from '../../services/orchestration/taskOrchestrator';
import {
  createUnsupportedDebugAdapter,
  discoverTestsFromFiles,
  getDebugUnsupportedReason,
} from '../../services/orchestration/debugAndTest';
import {
  createJsDebugAdapter,
  type JsDebugSnapshot,
} from '../../services/orchestration/jsDebugAdapter';
import { defaultToolchainManager } from '../../services/compiler/toolchainManager';
import { detectToolchainFromFiles } from '../../services/compiler/manifest';
import type {
  BuildArtifact,
  CompilerDiagnostic,
  WasmAbiInspection,
} from '../../services/compiler/contracts';

export interface OrchestrationPanelProps {
  projectId: string;
  files: ProjectFile[];
  snapshot: IdeWorkspaceSnapshot;
  onRunTarget: (targetId: string, options?: { engineId?: string }) => void | Promise<void>;
  onRunTestsInTerminal?: (command: string) => void;
}

type ActiveTab = 'tasks' | 'compiler' | 'tests' | 'debug';

export const OrchestrationPanel: React.FC<OrchestrationPanelProps> = ({
  projectId,
  files,
  snapshot,
  onRunTarget,
  onRunTestsInTerminal,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<ActiveTab>('tasks');
  const [taskTick, setTaskTick] = useState(0);
  const [runningAll, setRunningAll] = useState(false);
  const [lastSummary, setLastSummary] = useState<OrchestrationSummary | null>(null);
  const [compileBusy, setCompileBusy] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [compileDiagnostics, setCompileDiagnostics] = useState<CompilerDiagnostic[]>([]);
  const [compileArtifacts, setCompileArtifacts] = useState<BuildArtifact[]>([]);
  const [abiReport, setAbiReport] = useState<Record<string, WasmAbiInspection>>({});
  const [compileStdout, setCompileStdout] = useState('');

  const debuggableFiles = useMemo(
    () =>
      files.filter((f) => /\.(?:[mc]?[jt]sx?)$/i.test(f.path)),
    [files],
  );

  const [selectedDebugRuntime, setSelectedDebugRuntime] = useState<string>(() =>
    files.some((f) => /\.(?:[mc]?[jt]sx?)$/i.test(f.path)) ? 'javascript-local' : 'webcontainer',
  );
  const [debugEntryFile, setDebugEntryFile] = useState<string>('');
  const [bpLineInput, setBpLineInput] = useState<string>('');
  const [bpConditionInput, setBpConditionInput] = useState<string>('');
  const [watchInput, setWatchInput] = useState<string>('');
  const [debugError, setDebugError] = useState<string | null>(null);

  const jsDebugAdapter = useMemo(() => createJsDebugAdapter(), []);
  const [jsDebugSnap, setJsDebugSnap] = useState<JsDebugSnapshot>(() => jsDebugAdapter.getSnapshot());

  useEffect(() => {
    const unsub = jsDebugAdapter.subscribe(setJsDebugSnap);
    return () => {
      unsub();
      void jsDebugAdapter.stop();
    };
  }, [jsDebugAdapter]);

  useEffect(() => {
    if (debuggableFiles.length === 0) {
      setDebugEntryFile('');
      return;
    }
    if (!debuggableFiles.some((f) => f.path === debugEntryFile)) {
      setDebugEntryFile(debuggableFiles[0].path);
    }
  }, [debuggableFiles, debugEntryFile]);

  useEffect(() => {
    if (selectedDebugRuntime !== 'javascript-local' || !debugEntryFile) return;
    const f = debuggableFiles.find((item) => item.path === debugEntryFile);
    if (!f) return;
    void jsDebugAdapter.verifyBreakpointsForSource(f.path, f.content).catch(() => {});
  }, [selectedDebugRuntime, debugEntryFile, debuggableFiles, jsDebugAdapter]);

  useEffect(() => {
    const unsub = defaultTaskOrchestrator.subscribe(() => setTaskTick((t) => t + 1));
    return unsub;
  }, []);

  // Register workspace tasks passively whenever targets change (zero execution).
  const registeredTaskIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const group of snapshot.groups) {
      for (const vm of group.targets) {
        const taskId = `${projectId}::${vm.target.id}`;
        seen.add(taskId);
        ids.push(taskId);
        const engineId = vm.resolution.selectedEngineId ?? 'unknown';
        const cfg: TaskConfiguration = {
          id: taskId,
          projectId,
          name: `${vm.subproject.name || 'root'}: ${vm.target.id}`,
          kind: vm.target.kind === 'test' ? 'test' : vm.target.kind === 'build' ? 'build' : 'run',
          runtimeId: engineId,
          dependsOn: [],
          execute: async (ctx) => {
            if (ctx.signal.aborted) {
              return { ok: false, stderr: 'Cancelled before start.', exitCode: 130 };
            }
            if (!vm.resolution.selectedEngineId || vm.disabledReasons.run) {
              return {
                ok: false,
                stderr: vm.disabledReasons.run || 'No compatible browser runtime resolved.',
                exitCode: 1,
              };
            }
            ctx.log('info', `Launching target ${vm.target.id} on ${engineId}`);
            await onRunTarget(vm.target.id, { engineId });
            return { ok: true, stdout: `Started ${vm.target.id} (${engineId}).`, exitCode: 0 };
          },
        };
        if (!defaultTaskOrchestrator.getTaskState(taskId)) {
          defaultTaskOrchestrator.registerTask(cfg);
        }
      }
    }
    // Remove stale tasks no longer in this project snapshot
    for (const existing of defaultTaskOrchestrator.listTasks(projectId)) {
      if (!seen.has(existing.id)) {
        defaultTaskOrchestrator.unregisterTask(existing.id);
      }
    }
    return ids;
  }, [projectId, snapshot.groups, onRunTarget]);

  const plan = useMemo(() => {
    void taskTick;
    return defaultTaskOrchestrator.getPlan(projectId);
  }, [projectId, taskTick]);

  const taskStates = useMemo(() => {
    void taskTick;
    const list: TaskRunState[] = [];
    for (const id of registeredTaskIds) {
      const st = defaultTaskOrchestrator.getTaskState(id);
      if (st) list.push(st);
    }
    return list;
  }, [registeredTaskIds, taskTick]);

  const compilerDetection = useMemo(() => detectToolchainFromFiles(files), [files]);

  const compilerEntry = compilerDetection?.entry ?? null;

  const canCompileInBrowser = Boolean(compilerDetection?.canCompileInBrowser);

  const discoveredTests = useMemo(() => discoverTestsFromFiles(files), [files]);

  const debugAdapter = useMemo(
    () =>
      selectedDebugRuntime === 'javascript-local'
        ? jsDebugAdapter
        : createUnsupportedDebugAdapter(selectedDebugRuntime),
    [selectedDebugRuntime, jsDebugAdapter],
  );

  const debugRuntimeOptions = useMemo(() => {
    const engines = new Set<string>(['javascript-local', 'webcontainer']);
    for (const s of snapshot.sessions) engines.add(s.engineId);
    for (const g of snapshot.groups) {
      for (const t of g.targets) {
        if (t.resolution.selectedEngineId) engines.add(t.resolution.selectedEngineId);
      }
    }
    return [...engines];
  }, [snapshot.sessions, snapshot.groups]);

  useEffect(() => {
    if (!debugRuntimeOptions.includes(selectedDebugRuntime)) {
      setSelectedDebugRuntime(debugRuntimeOptions[0] ?? 'javascript-local');
    }
  }, [debugRuntimeOptions, selectedDebugRuntime]);

  const handleAddBreakpoint = async () => {
    const lineNum = Number.parseInt(bpLineInput, 10);
    if (!debugEntryFile || Number.isNaN(lineNum) || lineNum < 1) return;
    setDebugError(null);
    jsDebugAdapter.setBreakpoint(debugEntryFile, lineNum, bpConditionInput || undefined);
    const f = debuggableFiles.find((item) => item.path === debugEntryFile);
    if (f) {
      await jsDebugAdapter.verifyBreakpointsForSource(f.path, f.content).catch(() => {});
    }
    setBpLineInput('');
    setBpConditionInput('');
  };

  const handleDebugStart = async () => {
    const f = debuggableFiles.find((item) => item.path === debugEntryFile);
    if (!f) {
      setDebugError('Select a JavaScript or TypeScript file to debug.');
      return;
    }
    setDebugError(null);
    try {
      await jsDebugAdapter.start({
        projectId,
        entryFile: f.path,
        source: f.content,
      });
    } catch (err) {
      setDebugError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDebugControl = async (
    op: 'continue' | 'pause' | 'stepOver' | 'stepInto' | 'stepOut' | 'stop',
  ) => {
    setDebugError(null);
    try {
      if (op === 'stop') await jsDebugAdapter.stop();
      else if (op === 'continue') await jsDebugAdapter.continue();
      else if (op === 'pause') await jsDebugAdapter.pause();
      else if (op === 'stepOver') await jsDebugAdapter.stepOver();
      else if (op === 'stepInto') await jsDebugAdapter.stepInto();
      else if (op === 'stepOut') await jsDebugAdapter.stepOut();
    } catch (err) {
      setDebugError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEvaluateWatch = async () => {
    if (!watchInput.trim()) return;
    setDebugError(null);
    await jsDebugAdapter.evaluateWatch(watchInput);
    setWatchInput('');
  };

  const handleRunAll = async () => {
    if (runningAll || registeredTaskIds.length === 0) return;
    setRunningAll(true);
    try {
      const summary = await defaultTaskOrchestrator.runAll(projectId, { mode: 'sequential' });
      setLastSummary(summary);
    } finally {
      setRunningAll(false);
    }
  };

  const handleStopAll = () => {
    defaultTaskOrchestrator.stopAll(projectId);
    setRunningAll(false);
  };

  const handleCompileAndRun = async () => {
    if (!compilerDetection || !canCompileInBrowser || compileBusy) return;
    setCompileBusy(true);
    setCompileError(null);
    setCompileStdout('');
    setAbiReport({});
    try {
      const result = await defaultToolchainManager.build({
        projectId,
        language: compilerDetection.languageId,
        files: files.map((f) => ({ path: f.path, content: f.content })),
        entryFile: compilerDetection.entryFile ?? undefined,
        executeAfterCompile: true,
      });
      setCompileDiagnostics(result.diagnostics);
      setCompileArtifacts(result.artifacts);
      setCompileStdout(result.stdout || '');
      if (!result.ok) {
        setCompileError(result.error || result.stderr || 'Compilation failed.');
      }
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : String(err));
    } finally {
      setCompileBusy(false);
    }
  };

  const handleValidateAbi = async (artifact: BuildArtifact) => {
    if (!artifact.bytes) return;
    const report = await defaultToolchainManager.validateWasmArtifact(artifact.bytes);
    setAbiReport((prev) => ({ ...prev, [artifact.path]: report }));
  };

  const canRunDiscoveredTests = Boolean(
    onRunTestsInTerminal &&
      discoveredTests.some((t) => t.framework === 'vitest' || t.framework === 'jest') &&
      snapshot.sessions.some((s) => s.engineId === 'webcontainer' && s.state === 'running'),
  );

  return (
    <section
      className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-editor-background)] p-2 flex flex-col gap-2"
      data-testid="orchestration-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-testid="orchestration-toggle-btn"
          className="text-left text-[10px] font-semibold uppercase tracking-wider text-[var(--vscode-foreground)] cursor-pointer hover:underline focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder)] rounded px-0.5"
        >
          Workflows & Tooling ({taskStates.length} tasks, {discoveredTests.length} tests)
        </button>
        <div className="flex items-center gap-1">
          {(['tasks', 'compiler', 'tests', 'debug'] as const).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setExpanded(true);
              }}
              data-testid={`orchestration-tab-${id}`}
              className={`rounded border px-1.5 py-0.5 text-[10px] capitalize cursor-pointer focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder)] ${
                tab === id && expanded
                  ? 'border-[var(--vscode-focusBorder)] bg-[var(--vscode-button-background)] text-[var(--vscode-button-foreground)]'
                  : 'border-[var(--vscode-widget-border)] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)]'
              }`}
            >
              {id}
            </button>
          ))}
        </div>
      </div>

      {expanded && tab === 'tasks' && (
        <div className="flex flex-col gap-2" data-testid="orchestration-tasks-view">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={runningAll || taskStates.length === 0}
              onClick={() => {
                void handleRunAll();
              }}
              data-testid="orchestration-run-all-btn"
              className="inline-flex items-center gap-1 rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-background)] px-2 py-0.5 text-[10px] text-[var(--vscode-button-foreground)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              <Codicon name="play-circle" className="text-[11px]" />
              <span>{runningAll ? 'Running...' : 'Run All'}</span>
            </button>
            <button
              type="button"
              disabled={!runningAll}
              onClick={handleStopAll}
              data-testid="orchestration-stop-all-btn"
              className="inline-flex items-center gap-1 rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
            >
              <Codicon name="debug-stop" className="text-[11px]" />
              <span>Stop All</span>
            </button>
            <span className="ml-auto text-[10px] text-[var(--vscode-descriptionForeground)]">
              {plan.waves.length} wave(s)
            </span>
          </div>

          {plan.cycles.length > 0 && (
            <div role="alert" className="rounded border border-[var(--vscode-errorForeground)] p-1.5 text-[10px] text-[var(--vscode-errorForeground)]">
              Dependency cycle detected: {plan.cycles.map((c) => c.join(' -> ')).join('; ')}
            </div>
          )}

          {taskStates.length === 0 ? (
            <div className="py-1 text-[10px] text-[var(--vscode-descriptionForeground)]">
              No runnable targets detected in workspace.
            </div>
          ) : (
            <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
              {taskStates.map((st) => (
                <div
                  key={st.taskId}
                  className="flex items-center justify-between gap-2 rounded border border-[var(--vscode-widget-border)] px-2 py-1 text-[10px]"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-[var(--vscode-foreground)]">{st.name}</div>
                    <div className="text-[9px] text-[var(--vscode-descriptionForeground)]">
                      {st.kind} | {st.runtimeId}
                      {typeof st.durationMs === 'number' ? ` | ${st.durationMs}ms` : ''}
                    </div>
                  </div>
                  <span className="shrink-0 rounded border border-[var(--vscode-widget-border)] px-1 py-0.5 text-[9px] font-mono text-[var(--vscode-foreground)]">
                    {st.status}
                  </span>
                </div>
              ))}
            </div>
          )}

          {lastSummary && (
            <div role="status" className="rounded border border-[var(--vscode-widget-border)] px-2 py-1 text-[10px] text-[var(--vscode-descriptionForeground)]">
              Last run: {lastSummary.succeededIds.length} succeeded, {lastSummary.failedIds.length} failed, {lastSummary.skippedIds.length} skipped ({lastSummary.durationMs}ms).
            </div>
          )}
        </div>
      )}

      {expanded && tab === 'compiler' && (
        <div className="flex flex-col gap-2" data-testid="orchestration-compiler-view">
          {!compilerDetection ? (
            <div className="py-1 text-[10px] text-[var(--vscode-descriptionForeground)]">
              No compilable source files (.as, .wat, .c, .cpp) detected in active workspace.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="font-semibold text-[var(--vscode-foreground)]">
                  {compilerEntry?.displayName ?? compilerDetection.languageId} ({compilerDetection.entryFile ?? 'workspace'})
                </span>
                <span className="rounded border border-[var(--vscode-widget-border)] px-1 py-0.5 text-[9px] text-[var(--vscode-descriptionForeground)]">
                  {compilerEntry?.sourceCompilation ?? 'unsupported'}
                </span>
              </div>
              {compilerEntry && (
                <div className="text-[10px] text-[var(--vscode-descriptionForeground)]">
                  Toolchain: {compilerEntry.compilerPackage} {compilerEntry.compilerVersion} ({compilerEntry.license})
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!canCompileInBrowser || compileBusy}
                  onClick={() => {
                    void handleCompileAndRun();
                  }}
                  data-testid="compiler-build-btn"
                  className="inline-flex items-center gap-1 rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-background)] px-2 py-0.5 text-[10px] text-[var(--vscode-button-foreground)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Codicon name="tools" className="text-[11px]" />
                  <span>{compileBusy ? 'Compiling...' : 'Compile & Run'}</span>
                </button>
                {compileBusy && (
                  <button
                    type="button"
                    onClick={() => defaultToolchainManager.cancel()}
                    className="rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {!canCompileInBrowser && (
                <div className="rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px] text-[var(--vscode-descriptionForeground)]">
                  Source compilation disabled in-browser for {compilerDetection.languageId}. {compilerEntry?.notes ?? 'No verified client-side compiler.'}
                </div>
              )}
              {compileError && (
                <div role="alert" className="rounded border border-[var(--vscode-errorForeground)] p-1.5 text-[10px] text-[var(--vscode-errorForeground)] font-mono">
                  {compileError}
                </div>
              )}
              {compileStdout && (
                <pre className="max-h-24 overflow-y-auto rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px] font-mono text-[var(--vscode-foreground)] whitespace-pre-wrap">
                  {compileStdout}
                </pre>
              )}
              {compileDiagnostics.length > 0 && (
                <div className="text-[10px] text-[var(--vscode-descriptionForeground)]">
                  Diagnostics sent to Problems panel: {compileDiagnostics.length}
                </div>
              )}
              {compileArtifacts.length > 0 && (
                <div className="flex flex-col gap-1">
                  {compileArtifacts.map((art) => {
                    const abi = abiReport[art.path];
                    return (
                      <div key={art.path} className="flex flex-col gap-1 rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[var(--vscode-foreground)] truncate">{art.path} ({art.sizeBytes} bytes)</span>
                          {art.path.endsWith('.wasm') && art.bytes && (
                            <button
                              type="button"
                              onClick={() => {
                                void handleValidateAbi(art);
                              }}
                              className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[9px] cursor-pointer hover:bg-[var(--vscode-list-hoverBackground)]"
                            >
                              Validate ABI
                            </button>
                          )}
                        </div>
                        {abi && (
                          <div className="text-[9px] text-[var(--vscode-descriptionForeground)]">
                            valid={String(abi.valid)}, wasi-p1={String(abi.isWasiPreview1)}, _start={String(abi.hasStartExport)}, exports={abi.exports.length}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {expanded && tab === 'tests' && (
        <div className="flex flex-col gap-2" data-testid="orchestration-tests-view">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--vscode-descriptionForeground)]">
              {discoveredTests.length} test(s) discovered passively
            </span>
            <button
              type="button"
              disabled={!canRunDiscoveredTests}
              onClick={() => onRunTestsInTerminal?.('npm test')}
              title={
                canRunDiscoveredTests
                  ? 'Run npm test in active WebContainer terminal'
                  : 'Start WebContainer runtime for JS/TS tests. Native test runners execute via runtime panel.'
              }
              data-testid="orchestration-run-tests-btn"
              className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-background)] px-2 py-0.5 text-[10px] text-[var(--vscode-button-foreground)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              Run Tests
            </button>
          </div>
          {discoveredTests.length === 0 ? (
            <div className="py-1 text-[10px] text-[var(--vscode-descriptionForeground)]">
              No *.test.*, *.spec.*, test_*.py, or *_test.rb files detected.
            </div>
          ) : (
            <div className="flex flex-col gap-1 max-h-36 overflow-y-auto">
              {discoveredTests.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between gap-2 rounded border border-[var(--vscode-widget-border)] px-2 py-1 text-[10px]"
                >
                  <span className="truncate font-mono text-[var(--vscode-foreground)]">{t.name}</span>
                  <span className="shrink-0 text-[9px] text-[var(--vscode-descriptionForeground)]">
                    {t.framework} | {t.file}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {expanded && tab === 'debug' && (
        <div className="flex flex-col gap-2" data-testid="orchestration-debug-view">
          <div className="flex flex-wrap gap-1" role="group" aria-label="Debug runtime target">
            {debugRuntimeOptions.map((rid) => (
              <button
                key={rid}
                type="button"
                onClick={() => setSelectedDebugRuntime(rid)}
                data-testid={`debug-runtime-${rid}`}
                className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer ${
                  selectedDebugRuntime === rid
                    ? 'border-[var(--vscode-focusBorder)] bg-[var(--vscode-button-background)] text-[var(--vscode-button-foreground)]'
                    : 'border-[var(--vscode-widget-border)] text-[var(--vscode-descriptionForeground)] hover:bg-[var(--vscode-list-hoverBackground)]'
                }`}
              >
                {rid}
              </button>
            ))}
          </div>

          {selectedDebugRuntime === 'javascript-local' ? (
            <div className="flex flex-col gap-2" data-testid="js-debugger-controls">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="text-[var(--vscode-descriptionForeground)]">
                  Browser-local JS/TS debugger (isolated Web Worker)
                </span>
                <span
                  data-testid="debug-status-badge"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--vscode-foreground)]"
                >
                  {jsDebugSnap.status}
                  {jsDebugSnap.pausedFrame
                    ? ` @ ${jsDebugSnap.pausedFrame.file}:${jsDebugSnap.pausedFrame.line}`
                    : ''}
                </span>
              </div>

              {debuggableFiles.length === 0 ? (
                <div className="rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px] text-[var(--vscode-descriptionForeground)]">
                  No JavaScript or TypeScript files in workspace to debug.
                </div>
              ) : (
                <div className="flex flex-wrap gap-1" role="group" aria-label="Debug entry file">
                  {debuggableFiles.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => setDebugEntryFile(f.path)}
                      data-testid={`debug-entry-${f.path}`}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                        debugEntryFile === f.path
                          ? 'border-[var(--vscode-focusBorder)] bg-[var(--vscode-list-activeSelectionBackground)] text-[var(--vscode-list-activeSelectionForeground)]'
                          : 'border-[var(--vscode-widget-border)] text-[var(--vscode-descriptionForeground)] hover:bg-[var(--vscode-list-hoverBackground)]'
                      }`}
                    >
                      {f.path}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={!debugEntryFile || jsDebugSnap.status === 'running' || jsDebugSnap.status === 'paused'}
                  onClick={() => void handleDebugStart()}
                  data-testid="debug-start-btn"
                  className="inline-flex items-center gap-1 rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-background)] px-2 py-0.5 text-[10px] text-[var(--vscode-button-foreground)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Codicon name="debug-start" className="text-[11px]" />
                  <span>Start</span>
                </button>
                <button
                  type="button"
                  disabled={jsDebugSnap.status !== 'paused'}
                  onClick={() => void handleDebugControl('continue')}
                  data-testid="debug-continue-btn"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
                >
                  Continue
                </button>
                <button
                  type="button"
                  disabled={jsDebugSnap.status !== 'running'}
                  onClick={() => void handleDebugControl('pause')}
                  data-testid="debug-pause-btn"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
                >
                  Pause
                </button>
                <button
                  type="button"
                  disabled={jsDebugSnap.status !== 'paused'}
                  onClick={() => void handleDebugControl('stepOver')}
                  data-testid="debug-step-over-btn"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
                >
                  Step Over
                </button>
                <button
                  type="button"
                  disabled={jsDebugSnap.status !== 'paused'}
                  onClick={() => void handleDebugControl('stepInto')}
                  data-testid="debug-step-into-btn"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
                >
                  Step Into
                </button>
                <button
                  type="button"
                  disabled={jsDebugSnap.status !== 'paused'}
                  onClick={() => void handleDebugControl('stepOut')}
                  data-testid="debug-step-out-btn"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
                >
                  Step Out
                </button>
                <button
                  type="button"
                  disabled={jsDebugSnap.status !== 'running' && jsDebugSnap.status !== 'paused'}
                  onClick={() => void handleDebugControl('stop')}
                  data-testid="debug-stop-btn"
                  className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--vscode-list-hoverBackground)]"
                >
                  Stop
                </button>
              </div>

              {(debugError || jsDebugSnap.lastError) && (
                <div
                  role="alert"
                  data-testid="debug-error"
                  className="rounded border border-[var(--vscode-errorForeground)] p-1.5 text-[10px] font-mono text-[var(--vscode-errorForeground)]"
                >
                  {debugError || jsDebugSnap.lastError}
                </div>
              )}

              {/* Breakpoints */}
              <div className="flex flex-col gap-1 rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px]">
                <div className="font-semibold text-[var(--vscode-foreground)]">Breakpoints</div>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    value={bpLineInput}
                    onChange={(e) => setBpLineInput(e.target.value)}
                    placeholder="Line"
                    aria-label="Breakpoint line number"
                    data-testid="debug-bp-line-input"
                    className="w-16 rounded border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-input-foreground)]"
                  />
                  <input
                    type="text"
                    value={bpConditionInput}
                    onChange={(e) => setBpConditionInput(e.target.value)}
                    placeholder="Condition (optional)"
                    aria-label="Breakpoint condition"
                    data-testid="debug-bp-condition-input"
                    className="flex-1 min-w-0 rounded border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-input-foreground)]"
                  />
                  <button
                    type="button"
                    disabled={!debugEntryFile || !bpLineInput}
                    onClick={() => void handleAddBreakpoint()}
                    data-testid="debug-add-bp-btn"
                    className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer hover:bg-[var(--vscode-list-hoverBackground)]"
                  >
                    Add
                  </button>
                </div>
                {jsDebugSnap.breakpoints.length === 0 ? (
                  <div className="text-[9px] text-[var(--vscode-descriptionForeground)]">
                    No breakpoints set.
                  </div>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {jsDebugSnap.breakpoints.map((bp) => (
                      <div key={bp.id} className="flex items-center justify-between gap-2 font-mono text-[9px]">
                        <span className="truncate text-[var(--vscode-foreground)]">
                          {bp.file}:{bp.line}
                          {bp.condition ? ` [${bp.condition}]` : ''}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="rounded border border-[var(--vscode-widget-border)] px-1">
                            {bp.verified ? 'verified' : 'unverified'}
                          </span>
                          <button
                            type="button"
                            onClick={() => jsDebugAdapter.removeBreakpoint(bp.id)}
                            className="rounded border border-[var(--vscode-widget-border)] px-1 cursor-pointer hover:bg-[var(--vscode-list-hoverBackground)]"
                            aria-label={`Remove breakpoint ${bp.file}:${bp.line}`}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Call Stack & Variables */}
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 text-[10px]">
                <div className="rounded border border-[var(--vscode-widget-border)] p-1.5" data-testid="debug-callstack">
                  <div className="font-semibold text-[var(--vscode-foreground)] mb-1">Call Stack</div>
                  {jsDebugSnap.callStack.length === 0 ? (
                    <div className="text-[9px] text-[var(--vscode-descriptionForeground)]">Not paused.</div>
                  ) : (
                    <div className="flex flex-col gap-0.5 font-mono text-[9px]">
                      {jsDebugSnap.callStack.map((fr) => (
                        <div key={fr.id} className="truncate">
                          {fr.name} ({fr.file}:{fr.line})
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded border border-[var(--vscode-widget-border)] p-1.5" data-testid="debug-variables">
                  <div className="font-semibold text-[var(--vscode-foreground)] mb-1">Variables</div>
                  {jsDebugSnap.variables.length === 0 ? (
                    <div className="text-[9px] text-[var(--vscode-descriptionForeground)]">
                      {jsDebugSnap.status === 'paused' ? 'No locals captured.' : 'Not paused.'}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5 font-mono text-[9px] max-h-24 overflow-y-auto">
                      {jsDebugSnap.variables.map((v) => (
                        <div key={v.name} className="truncate">
                          {v.name}: {v.value} ({v.type})
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Watch Expressions */}
              <div className="flex flex-col gap-1 rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px]" data-testid="debug-watches">
                <div className="font-semibold text-[var(--vscode-foreground)]">Watch Expressions</div>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={watchInput}
                    onChange={(e) => setWatchInput(e.target.value)}
                    placeholder="Expression (e.g. a + b)"
                    aria-label="Watch expression"
                    data-testid="debug-watch-input"
                    className="flex-1 min-w-0 rounded border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-input-foreground)]"
                  />
                  <button
                    type="button"
                    disabled={jsDebugSnap.status !== 'paused' || !watchInput.trim()}
                    onClick={() => void handleEvaluateWatch()}
                    data-testid="debug-eval-watch-btn"
                    className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] disabled:opacity-40 cursor-pointer hover:bg-[var(--vscode-list-hoverBackground)]"
                  >
                    Evaluate
                  </button>
                </div>
                {jsDebugSnap.watches.map((w) => (
                  <div key={w.expression} className="font-mono text-[9px] truncate">
                    {w.expression} = {w.ok ? w.value : `Error: ${w.error}`}
                  </div>
                ))}
              </div>

              {/* Output */}
              {(jsDebugSnap.stdout.length > 0 || jsDebugSnap.stderr.length > 0) && (
                <pre
                  data-testid="debug-console-output"
                  className="max-h-24 overflow-y-auto rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px] font-mono whitespace-pre-wrap text-[var(--vscode-foreground)]"
                >
                  {[...jsDebugSnap.stdout, ...jsDebugSnap.stderr.map((l) => `[stderr] ${l}`)].join('\n')}
                </pre>
              )}
            </div>
          ) : (
            <>
              <div
                data-testid="debug-unsupported-reason"
                className="rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px] text-[var(--vscode-descriptionForeground)]"
              >
                {getDebugUnsupportedReason(selectedDebugRuntime)}
              </div>
              <div className="grid grid-cols-2 gap-1 text-[10px]">
                {Object.entries(debugAdapter.capabilities).map(([cap, enabled]) => (
                  <button
                    key={cap}
                    type="button"
                    disabled={!enabled}
                    className="flex items-center justify-between rounded border border-[var(--vscode-widget-border)] px-2 py-1 text-[10px] disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <span>{cap}</span>
                    <span className="font-mono text-[9px]">{enabled ? 'on' : 'off'}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};

export default OrchestrationPanel;

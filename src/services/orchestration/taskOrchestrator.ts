import { redactNativeOutput } from '../nativeRuntime/security';
import type { ProjectGraph } from '../runtime/projectGraphBuilder';

/**
 * MR-13 Task Orchestrator.
 *
 * Orchestrates multi-runtime tasks (run, build, test, debug) using explicit
 * dependency graphs, topological ordering, cycle detection, readiness checks,
 * parallel/sequential execution modes, bounded restart policies, environment
 * scopes, cancellation, and partial failure isolation.
 *
 * Never stops unrelated sessions on task failure. Zero remote execution.
 */

export type TaskKind = 'run' | 'build' | 'test' | 'debug';
export type RestartPolicy = 'none' | 'on-failure' | 'always';
export type TaskExecutionStatus =
  | 'idle'
  | 'pending'
  | 'waiting-readiness'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'skipped';

export interface TaskConfiguration {
  id: string;
  projectId: string;
  name: string;
  kind: TaskKind;
  runtimeId: string;
  dependsOn: string[];
  env?: Record<string, string>;
  restartPolicy?: RestartPolicy;
  maxRestarts?: number;
  timeoutMs?: number;
  readinessCheck?: (signal: AbortSignal) => Promise<boolean>;
  execute: (ctx: TaskRunContext) => Promise<{ ok: boolean; stdout?: string; stderr?: string; exitCode?: number }>;
}

export interface TaskRunContext {
  projectId: string;
  taskId: string;
  attempt: number;
  env: Record<string, string>;
  signal: AbortSignal;
  log: (level: 'info' | 'warn' | 'error' | 'success', message: string) => void;
}

export interface TaskRunState {
  taskId: string;
  projectId: string;
  name: string;
  kind: TaskKind;
  runtimeId: string;
  status: TaskExecutionStatus;
  attempts: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  error?: string;
  stdout: string;
  stderr: string;
}

export interface OrchestrationPlan {
  waves: string[][];
  order: string[];
  cycles: string[][];
  missingDependencies: Array<{ taskId: string; missingId: string }>;
}

export interface OrchestrationSummary {
  ok: boolean;
  mode: 'parallel' | 'sequential';
  cancelled: boolean;
  plan: OrchestrationPlan;
  tasks: Record<string, TaskRunState>;
  succeededIds: string[];
  failedIds: string[];
  skippedIds: string[];
  durationMs: number;
}

const DEFAULT_TASK_TIMEOUT_MS = 60_000;
const MAX_CONCURRENT_TASKS = 4;

/**
 * Computes deterministic topological execution waves and detects cycles /
 * missing dependencies without executing any task.
 */
export function buildOrchestrationPlan(tasks: TaskConfiguration[]): OrchestrationPlan {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const missingDependencies: Array<{ taskId: string; missingId: string }> = [];
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const t of tasks) {
    inDegree.set(t.id, 0);
    dependents.set(t.id, []);
  }

  for (const t of tasks) {
    for (const dep of t.dependsOn || []) {
      if (!byId.has(dep)) {
        missingDependencies.push({ taskId: t.id, missingId: dep });
        continue;
      }
      inDegree.set(t.id, (inDegree.get(t.id) ?? 0) + 1);
      dependents.get(dep)!.push(t.id);
    }
  }

  const waves: string[][] = [];
  const order: string[] = [];
  let ready = tasks.filter((t) => (inDegree.get(t.id) ?? 0) === 0).map((t) => t.id).sort();

  while (ready.length > 0) {
    waves.push(ready);
    const nextReady: string[] = [];
    for (const id of ready) {
      order.push(id);
      for (const child of dependents.get(id) ?? []) {
        const deg = (inDegree.get(child) ?? 0) - 1;
        inDegree.set(child, deg);
        if (deg === 0) nextReady.push(child);
      }
    }
    ready = nextReady.sort();
  }

  const cycles: string[][] = [];
  if (order.length < tasks.length) {
    const remaining = new Set(tasks.map((t) => t.id).filter((id) => !order.includes(id)));
    const visited = new Set<string>();
    for (const startId of remaining) {
      if (visited.has(startId)) continue;
      const stack: string[] = [];
      const inStack = new Set<string>();
      const dfs = (id: string) => {
        if (inStack.has(id)) {
          const idx = stack.indexOf(id);
          cycles.push([...stack.slice(idx), id]);
          return;
        }
        if (visited.has(id) || !remaining.has(id)) return;
        visited.add(id);
        stack.push(id);
        inStack.add(id);
        const task = byId.get(id);
        for (const dep of task?.dependsOn ?? []) {
          if (remaining.has(dep)) dfs(dep);
        }
        stack.pop();
        inStack.delete(id);
      };
      dfs(startId);
    }
  }

  return { waves, order, cycles, missingDependencies };
}

export class TaskOrchestrator {
  private tasks = new Map<string, TaskConfiguration>();
  private states = new Map<string, TaskRunState>();
  private controllers = new Map<string, AbortController>();
  private runningProjects = new Set<string>();
  private listeners = new Set<() => void>();
  private globalEnv: Record<string, string> = {};

  public isProjectRunning(projectId: string): boolean {
    return this.runningProjects.has(projectId);
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const l of this.listeners) {
      try { l(); } catch {}
    }
  }

  public setGlobalEnv(env: Record<string, string>): void {
    this.globalEnv = { ...env };
  }

  public registerTask(task: TaskConfiguration): void {
    this.tasks.set(task.id, task);
    this.states.set(task.id, {
      taskId: task.id,
      projectId: task.projectId,
      name: task.name,
      kind: task.kind,
      runtimeId: task.runtimeId,
      status: 'idle',
      attempts: 0,
      stdout: '',
      stderr: '',
    });
    this.notify();
  }

  public unregisterTask(taskId: string): void {
    this.stopTask(taskId);
    this.tasks.delete(taskId);
    this.states.delete(taskId);
    this.notify();
  }

  public listTasks(projectId?: string): TaskConfiguration[] {
    const all = [...this.tasks.values()];
    return projectId ? all.filter((t) => t.projectId === projectId) : all;
  }

  public getTaskState(taskId: string): TaskRunState | undefined {
    const s = this.states.get(taskId);
    return s ? { ...s } : undefined;
  }

  public getPlan(projectId?: string): OrchestrationPlan {
    return buildOrchestrationPlan(this.listTasks(projectId));
  }

  public stopTask(taskId: string): void {
    const ac = this.controllers.get(taskId);
    if (ac) {
      ac.abort('Stopped by user');
      this.controllers.delete(taskId);
    }
    const state = this.states.get(taskId);
    if (state && (state.status === 'running' || state.status === 'pending' || state.status === 'waiting-readiness')) {
      this.states.set(taskId, { ...state, status: 'cancelled', finishedAt: Date.now() });
      this.notify();
    }
  }

  public stopAll(projectId?: string): void {
    for (const task of this.listTasks(projectId)) {
      this.stopTask(task.id);
    }
  }

  private async runSingleTask(task: TaskConfiguration, outerSignal?: AbortSignal): Promise<TaskRunState> {
    const ac = new AbortController();
    this.controllers.set(task.id, ac);
    if (outerSignal) {
      if (outerSignal.aborted) ac.abort(outerSignal.reason);
      else outerSignal.addEventListener('abort', () => ac.abort(outerSignal.reason), { once: true });
    }

    const maxRestarts = task.restartPolicy && task.restartPolicy !== 'none'
      ? Math.max(0, Math.min(task.maxRestarts ?? 2, 5))
      : 0;
    const timeoutMs = task.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    const mergedEnv = { ...this.globalEnv, ...(task.env ?? {}) };
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let attempts = 0;
    let lastError: string | undefined;
    let succeeded = false;

    const updateState = (patch: Partial<TaskRunState>) => {
      const prev = this.states.get(task.id)!;
      this.states.set(task.id, { ...prev, ...patch });
      this.notify();
    };

    try {
      while (attempts <= maxRestarts) {
        if (ac.signal.aborted) {
          updateState({ status: 'cancelled', attempts, finishedAt: Date.now(), durationMs: Date.now() - startedAt, stdout, stderr });
          return this.getTaskState(task.id)!;
        }
        attempts += 1;
        updateState({ status: 'running', attempts, startedAt, error: undefined });

        const timer = setTimeout(() => ac.abort(`Timed out after ${timeoutMs}ms`), timeoutMs);
        try {
          const res = await task.execute({
            projectId: task.projectId,
            taskId: task.id,
            attempt: attempts,
            env: mergedEnv,
            signal: ac.signal,
            log: (level, message) => {
              const safe = redactNativeOutput(message);
              if (level === 'error') stderr += `${safe}\n`;
              else stdout += `${safe}\n`;
            },
          });
          clearTimeout(timer);
          if (res.stdout) stdout += redactNativeOutput(res.stdout);
          if (res.stderr) stderr += redactNativeOutput(res.stderr);

          if (res.ok) {
            if (task.readinessCheck) {
              updateState({ status: 'waiting-readiness', stdout, stderr });
              const ready = await task.readinessCheck(ac.signal);
              if (!ready) {
                throw new Error(`Readiness check failed for task "${task.name}".`);
              }
            }
            succeeded = true;
            if (task.restartPolicy !== 'always' || attempts > maxRestarts) break;
          } else {
            lastError = redactNativeOutput(res.stderr || `Task exited with code ${res.exitCode ?? 1}`);
            if (task.restartPolicy === 'none' || !task.restartPolicy) break;
          }
        } catch (err) {
          clearTimeout(timer);
          lastError = redactNativeOutput(err instanceof Error ? err.message : String(err));
          if (ac.signal.aborted) break;
          if (task.restartPolicy === 'none' || !task.restartPolicy) break;
        }
      }

      const finalStatus: TaskExecutionStatus = ac.signal.aborted
        ? 'cancelled'
        : succeeded
          ? 'succeeded'
          : 'failed';
      updateState({
        status: finalStatus,
        attempts,
        stdout,
        stderr,
        error: finalStatus === 'succeeded' ? undefined : lastError,
        finishedAt: Date.now(),
        durationMs: Date.now() - startedAt,
      });
      return this.getTaskState(task.id)!;
    } finally {
      this.controllers.delete(task.id);
    }
  }

  /**
   * Executes a single task while preventing duplicate runs and dependency violations.
   */
  public async runTask(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<TaskRunState> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Task "${taskId}" is not registered.`);
    }
    if (this.controllers.has(taskId)) {
      throw new Error(`Task "${task.name}" is already running.`);
    }
    for (const depId of task.dependsOn || []) {
      const depTask = this.tasks.get(depId);
      if (!depTask) {
        const st: TaskRunState = {
          ...(this.states.get(taskId)!),
          status: 'failed',
          error: `Missing dependency "${depId}".`,
          finishedAt: Date.now(),
        };
        this.states.set(taskId, st);
        this.notify();
        return st;
      }
      const depState = this.states.get(depId);
      if (!depState || depState.status !== 'succeeded') {
        const st: TaskRunState = {
          ...(this.states.get(taskId)!),
          status: 'skipped',
          error: `Dependency "${depTask.name}" has not succeeded (status: ${depState?.status ?? 'unknown'}).`,
          finishedAt: Date.now(),
        };
        this.states.set(taskId, st);
        this.notify();
        return st;
      }
    }
    return this.runSingleTask(task, options?.signal);
  }

  public async runAll(
    projectId: string,
    options?: {
      mode?: 'parallel' | 'sequential';
      maxConcurrency?: number;
      signal?: AbortSignal;
    },
  ): Promise<OrchestrationSummary> {
    if (this.runningProjects.has(projectId)) {
      throw new Error(`Task orchestration is already running for project "${projectId}".`);
    }
    this.runningProjects.add(projectId);
    try {
      return await this.executeAllInternal(projectId, options);
    } finally {
      this.runningProjects.delete(projectId);
    }
  }

  private async executeAllInternal(
    projectId: string,
    options?: {
      mode?: 'parallel' | 'sequential';
      maxConcurrency?: number;
      signal?: AbortSignal;
    },
  ): Promise<OrchestrationSummary> {
    const t0 = Date.now();
    const mode = options?.mode ?? 'parallel';
    const maxConcurrency = Math.max(1, Math.min(options?.maxConcurrency ?? MAX_CONCURRENT_TASKS, MAX_CONCURRENT_TASKS));
    const projectTasks = this.listTasks(projectId);
    const byId = new Map(projectTasks.map((t) => [t.id, t]));
    const plan = buildOrchestrationPlan(projectTasks);

    const results: Record<string, TaskRunState> = {};
    const succeededIds: string[] = [];
    const failedIds: string[] = [];
    const skippedIds: string[] = [];

    const missingDepTasks = new Map<string, string>();
    for (const missing of plan.missingDependencies) {
      if (!missingDepTasks.has(missing.taskId)) {
        missingDepTasks.set(missing.taskId, missing.missingId);
      }
    }

    if (plan.cycles.length > 0) {
      for (const t of projectTasks) {
        if (!plan.order.includes(t.id)) {
          const st: TaskRunState = {
            ...(this.states.get(t.id) ?? {
              taskId: t.id, projectId: t.projectId, name: t.name, kind: t.kind, runtimeId: t.runtimeId, attempts: 0, stdout: '', stderr: '',
            }),
            status: 'failed',
            error: `Dependency cycle detected: ${plan.cycles.map((c) => c.join(' -> ')).join('; ')}`,
            finishedAt: Date.now(),
          };
          this.states.set(t.id, st);
          results[t.id] = st;
          failedIds.push(t.id);
        }
      }
      this.notify();
    }

    const failedSet = new Set(failedIds);

    for (const wave of plan.waves) {
      if (options?.signal?.aborted) {
        for (const id of wave) {
          skippedIds.push(id);
          const prev = this.states.get(id)!;
          const next: TaskRunState = { ...prev, status: 'cancelled', finishedAt: Date.now() };
          this.states.set(id, next);
          results[id] = next;
        }
        continue;
      }

      const runnable: TaskConfiguration[] = [];
      for (const id of wave) {
        const task = byId.get(id)!;
        const missingDep = missingDepTasks.get(id);
        if (missingDep) {
          failedIds.push(id);
          failedSet.add(id);
          const prev = this.states.get(id)!;
          const next: TaskRunState = {
            ...prev,
            status: 'failed',
            error: `Missing dependency "${missingDep}".`,
            finishedAt: Date.now(),
          };
          this.states.set(id, next);
          results[id] = next;
          this.notify();
          continue;
        }
        const blockedBy = (task.dependsOn || []).find((d) => failedSet.has(d) || skippedIds.includes(d));
        if (blockedBy) {
          skippedIds.push(id);
          const prev = this.states.get(id)!;
          const next: TaskRunState = {
            ...prev,
            status: 'skipped',
            error: `Skipped because dependency "${blockedBy}" did not succeed.`,
            finishedAt: Date.now(),
          };
          this.states.set(id, next);
          results[id] = next;
          this.notify();
          continue;
        }
        runnable.push(task);
      }

      if (mode === 'sequential' || runnable.length <= 1) {
        for (const task of runnable) {
          const st = await this.runSingleTask(task, options?.signal);
          results[task.id] = st;
          if (st.status === 'succeeded') succeededIds.push(task.id);
          else {
            failedIds.push(task.id);
            failedSet.add(task.id);
          }
        }
      } else {
        for (let i = 0; i < runnable.length; i += maxConcurrency) {
          const batch = runnable.slice(i, i + maxConcurrency);
          const batchRes = await Promise.all(batch.map((t) => this.runSingleTask(t, options?.signal)));
          for (const st of batchRes) {
            results[st.taskId] = st;
            if (st.status === 'succeeded') succeededIds.push(st.taskId);
            else {
              failedIds.push(st.taskId);
              failedSet.add(st.taskId);
            }
          }
        }
      }
    }

    return {
      ok: failedIds.length === 0 && !options?.signal?.aborted,
      mode,
      cancelled: Boolean(options?.signal?.aborted),
      plan,
      tasks: results,
      succeededIds,
      failedIds,
      skippedIds,
      durationMs: Date.now() - t0,
    };
  }
}

/**
 * Projects a deterministic MR-02 ProjectGraph into reusable TaskConfiguration entries.
 * Execution behavior is supplied by the caller so this helper stays passive and testable.
 */
export function createTasksFromProjectGraph(
  graph: ProjectGraph,
  executor: (target: ProjectGraph['runTargets'][number], ctx: TaskRunContext) => Promise<{ ok: boolean; stdout?: string; stderr?: string; exitCode?: number }>,
): TaskConfiguration[] {
  const validKinds = new Set<TaskKind>(['run', 'build', 'test', 'debug']);
  return graph.runTargets.map((t) => {
    const kind: TaskKind = validKinds.has(t.kind as TaskKind) ? (t.kind as TaskKind) : 'run';
    return {
      id: t.id,
      projectId: graph.workspace.projectId,
      name: t.name,
      kind,
      runtimeId: t.candidateEngineIds[0] ?? 'unassigned',
      dependsOn: [...(t.dependsOn ?? [])],
      execute: (ctx) => executor(t, ctx),
    };
  });
}

export const defaultTaskOrchestrator = new TaskOrchestrator();

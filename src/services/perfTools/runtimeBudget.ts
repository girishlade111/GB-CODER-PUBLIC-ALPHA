/**
 * Runtime Budget Monitor (#57).
 *
 * Tracks ONLY genuinely measurable browser-local runtime counters:
 * - Elapsed duration (ms)
 * - Output bytes (UTF-8)
 * - Console message count
 * - Error count
 *
 * Explicitly does NOT invent CPU %, per-project process memory, GPU usage,
 * or network bandwidth. Prevents duplicate timers, rejects stale run samples,
 * and stops sampling immediately on run exit, stop, project switch, or cleanup.
 */

export interface RuntimeBudgetThresholds {
  maxDurationMs: number;
  maxOutputBytes: number;
  maxMessageCount: number;
  maxErrorCount: number;
}

export const DEFAULT_RUNTIME_THRESHOLDS: RuntimeBudgetThresholds = {
  maxDurationMs: 5000,
  maxOutputBytes: 64 * 1024,
  maxMessageCount: 100,
  maxErrorCount: 3,
};

export const UNSUPPORTED_RUNTIME_METRICS = [
  { metric: 'CPU %', reason: 'Not exposed per sandboxed runtime in standard browsers.' },
  { metric: 'Per-Project Process Memory', reason: 'Shared JS heap cannot be reliably attributed to one project run.' },
  { metric: 'GPU Usage', reason: 'Unavailable from browser JavaScript APIs.' },
  { metric: 'Network Bandwidth', reason: 'Isolated preview requests are not accurately attributable per runtime.' },
] as const;

export interface RuntimeSample {
  projectId: string;
  runId: string;
  elapsedMs: number;
  outputBytes: number;
  messageCount: number;
  errorCount: number;
  sampledAt: number;
}

export interface RuntimeWarningEvent {
  id: string;
  projectId: string;
  runId: string;
  metric: keyof RuntimeBudgetThresholds;
  actual: number;
  threshold: number;
  message: string;
  at: number;
}

export interface RuntimeMonitorSnapshot {
  active: boolean;
  projectId: string | null;
  runId: string | null;
  current: RuntimeSample | null;
  peaks: {
    elapsedMs: number;
    outputBytes: number;
    messageCount: number;
    errorCount: number;
  };
  warnings: RuntimeWarningEvent[];
  sampleCount: number;
}

const enc = new TextEncoder();

export class RuntimeBudgetMonitor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private active = false;
  private projectId: string | null = null;
  private runId: string | null = null;
  private startedAt = 0;
  private outputBytes = 0;
  private messageCount = 0;
  private errorCount = 0;
  private sampleCount = 0;
  private peaks = { elapsedMs: 0, outputBytes: 0, messageCount: 0, errorCount: 0 };
  private warnings: RuntimeWarningEvent[] = [];
  private firedMetrics = new Set<string>();
  private thresholds: RuntimeBudgetThresholds = { ...DEFAULT_RUNTIME_THRESHOLDS };
  private listener: ((snap: RuntimeMonitorSnapshot) => void) | null = null;

  public start(params: {
    projectId: string;
    runId: string;
    thresholds: RuntimeBudgetThresholds;
    intervalMs?: number;
    onUpdate?: (snap: RuntimeMonitorSnapshot) => void;
  }): void {
    this.stop(); // Guarantees zero duplicate intervals
    this.active = true;
    this.projectId = params.projectId;
    this.runId = params.runId;
    this.thresholds = { ...params.thresholds };
    this.listener = params.onUpdate ?? null;
    this.startedAt = Date.now();
    this.outputBytes = 0;
    this.messageCount = 0;
    this.errorCount = 0;
    this.sampleCount = 0;
    this.peaks = { elapsedMs: 0, outputBytes: 0, messageCount: 0, errorCount: 0 };
    this.warnings = [];
    this.firedMetrics.clear();

    const intervalMs = Math.max(100, Math.min(2000, params.intervalMs ?? 250));
    this.recordTick();
    this.timer = setInterval(() => this.recordTick(), intervalMs);
  }

  public recordOutput(projectId: string, runId: string, text: string, isError = false): boolean {
    if (!this.active || projectId !== this.projectId || runId !== this.runId) return false;
    this.outputBytes += enc.encode(text || '').byteLength;
    this.messageCount += 1;
    if (isError) this.errorCount += 1;
    this.recordTick();
    return true;
  }

  public recordTick(): RuntimeSample | null {
    if (!this.active || !this.projectId || !this.runId) return null;
    const elapsedMs = Math.max(0, Date.now() - this.startedAt);
    const sample: RuntimeSample = {
      projectId: this.projectId,
      runId: this.runId,
      elapsedMs,
      outputBytes: this.outputBytes,
      messageCount: this.messageCount,
      errorCount: this.errorCount,
      sampledAt: Date.now(),
    };
    this.sampleCount++;
    this.peaks = {
      elapsedMs: Math.max(this.peaks.elapsedMs, elapsedMs),
      outputBytes: Math.max(this.peaks.outputBytes, this.outputBytes),
      messageCount: Math.max(this.peaks.messageCount, this.messageCount),
      errorCount: Math.max(this.peaks.errorCount, this.errorCount),
    };

    const check = (metric: keyof RuntimeBudgetThresholds, actual: number, threshold: number, label: string) => {
      if (threshold > 0 && actual > threshold && !this.firedMetrics.has(metric)) {
        this.firedMetrics.add(metric);
        this.warnings.unshift({
          id: `rbw-${metric}-${sample.sampledAt}`,
          projectId: sample.projectId,
          runId: sample.runId,
          metric,
          actual,
          threshold,
          message: `${label} exceeded limit: ${actual} > ${threshold}.`,
          at: sample.sampledAt,
        });
      }
    };
    check('maxDurationMs', elapsedMs, this.thresholds.maxDurationMs, 'Elapsed duration (ms)');
    check('maxOutputBytes', this.outputBytes, this.thresholds.maxOutputBytes, 'Output size (bytes)');
    check('maxMessageCount', this.messageCount, this.thresholds.maxMessageCount, 'Console messages');
    check('maxErrorCount', this.errorCount, this.thresholds.maxErrorCount, 'Error count');

    this.listener?.(this.getSnapshot(sample));
    return sample;
  }

  public stop(): RuntimeMonitorSnapshot {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.active = false;
    const snap = this.getSnapshot(null);
    this.listener?.(snap);
    return snap;
  }

  public getSnapshot(current: RuntimeSample | null = null): RuntimeMonitorSnapshot {
    return {
      active: this.active,
      projectId: this.projectId,
      runId: this.runId,
      current,
      peaks: { ...this.peaks },
      warnings: [...this.warnings],
      sampleCount: this.sampleCount,
    };
  }
}

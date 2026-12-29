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

export type RuntimeEnforcementMode = 'warn-only' | 'stop-on-limit';

export interface RuntimeBudgetThresholds {
  maxDurationMs: number;
  maxOutputBytes: number;
  maxMessageCount: number;
  maxErrorCount: number;
  warningThresholdPct?: number;
  enforcementMode?: RuntimeEnforcementMode;
}

export const DEFAULT_RUNTIME_THRESHOLDS: RuntimeBudgetThresholds = {
  maxDurationMs: 5000,
  maxOutputBytes: 64 * 1024,
  maxMessageCount: 100,
  maxErrorCount: 3,
  warningThresholdPct: 80,
  enforcementMode: 'warn-only',
};

export interface TabMemoryEstimate {
  supported: boolean;
  usedJSHeapSize: number | null;
  totalJSHeapSize: number | null;
  note: string;
}

export function getTabMemoryEstimate(): TabMemoryEstimate {
  const perfMem = (typeof performance !== 'undefined' ? (performance as unknown as { memory?: { usedJSHeapSize?: number; totalJSHeapSize?: number } }).memory : undefined);
  if (perfMem && typeof perfMem.usedJSHeapSize === 'number') {
    return {
      supported: true,
      usedJSHeapSize: perfMem.usedJSHeapSize,
      totalJSHeapSize: typeof perfMem.totalJSHeapSize === 'number' ? perfMem.totalJSHeapSize : null,
      note: 'Shared browser-tab JS heap estimate (includes IDE UI; NOT attributable to a single project run).',
    };
  }
  return {
    supported: false,
    usedJSHeapSize: null,
    totalJSHeapSize: null,
    note: 'Browser does not expose performance.memory JS heap estimates.',
  };
}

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
  severity: 'warning' | 'exceeded';
  metric: keyof Pick<RuntimeBudgetThresholds, 'maxDurationMs' | 'maxOutputBytes' | 'maxMessageCount' | 'maxErrorCount'>;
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
  limitExceeded: boolean;
  stoppedByBudget: boolean;
  stopReason: string | null;
}

const MAX_WARNING_HISTORY = 50;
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
  private firedKeys = new Set<string>();
  private limitExceeded = false;
  private stoppedByBudget = false;
  private stopReason: string | null = null;
  private thresholds: RuntimeBudgetThresholds = { ...DEFAULT_RUNTIME_THRESHOLDS };
  private listener: ((snap: RuntimeMonitorSnapshot) => void) | null = null;
  private onLimitExceeded: ((ev: RuntimeWarningEvent) => void) | null = null;

  public start(params: {
    projectId: string;
    runId: string;
    thresholds: RuntimeBudgetThresholds;
    intervalMs?: number;
    onUpdate?: (snap: RuntimeMonitorSnapshot) => void;
    onLimitExceeded?: (ev: RuntimeWarningEvent) => void;
  }): void {
    this.stop(); // Guarantees zero duplicate intervals
    this.active = true;
    this.projectId = params.projectId;
    this.runId = params.runId;
    this.thresholds = {
      ...DEFAULT_RUNTIME_THRESHOLDS,
      ...params.thresholds,
    };
    this.listener = params.onUpdate ?? null;
    this.onLimitExceeded = params.onLimitExceeded ?? null;
    this.startedAt = Date.now();
    this.outputBytes = 0;
    this.messageCount = 0;
    this.errorCount = 0;
    this.sampleCount = 0;
    this.peaks = { elapsedMs: 0, outputBytes: 0, messageCount: 0, errorCount: 0 };
    this.warnings = [];
    this.firedKeys.clear();
    this.limitExceeded = false;
    this.stoppedByBudget = false;
    this.stopReason = null;

    const intervalMs = Math.max(100, Math.min(2000, params.intervalMs ?? 250));
    this.recordTick();
    this.timer = setInterval(() => this.recordTick(), intervalMs);
  }

  public recordOutput(projectId: string, runId: string, text: string, isError = false): boolean {
    if (!this.active || projectId !== this.projectId || runId !== this.runId) return false;
    // Always measure real emitted UTF-8 bytes; never trust external metadata.
    this.outputBytes += enc.encode(typeof text === 'string' ? text : String(text ?? '')).byteLength;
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

    const warnPct = Math.max(1, Math.min(100, this.thresholds.warningThresholdPct ?? 80));
    const check = (
      metric: 'maxDurationMs' | 'maxOutputBytes' | 'maxMessageCount' | 'maxErrorCount',
      actual: number,
      threshold: number,
      label: string,
    ) => {
      if (!threshold || threshold <= 0) return;
      if (actual > threshold && !this.firedKeys.has(`exc:${metric}`)) {
        this.firedKeys.add(`exc:${metric}`);
        this.limitExceeded = true;
        const ev: RuntimeWarningEvent = {
          id: `rbw-exc-${metric}-${sample.sampledAt}`,
          projectId: sample.projectId,
          runId: sample.runId,
          severity: 'exceeded',
          metric,
          actual,
          threshold,
          message: `${label} exceeded limit: ${actual} > ${threshold}.`,
          at: sample.sampledAt,
        };
        this.warnings.unshift(ev);
        if (this.warnings.length > MAX_WARNING_HISTORY) this.warnings.length = MAX_WARNING_HISTORY;
        if (this.thresholds.enforcementMode === 'stop-on-limit' && !this.stoppedByBudget) {
          this.stoppedByBudget = true;
          this.stopReason = ev.message;
          const cb = this.onLimitExceeded;
          this.stop();
          cb?.(ev);
        }
      } else if (
        actual <= threshold &&
        actual >= (threshold * warnPct) / 100 &&
        warnPct < 100 &&
        !this.firedKeys.has(`warn:${metric}`) &&
        !this.firedKeys.has(`exc:${metric}`)
      ) {
        this.firedKeys.add(`warn:${metric}`);
        this.warnings.unshift({
          id: `rbw-warn-${metric}-${sample.sampledAt}`,
          projectId: sample.projectId,
          runId: sample.runId,
          severity: 'warning',
          metric,
          actual,
          threshold,
          message: `${label} reached warning threshold (${warnPct}%): ${actual} / ${threshold}.`,
          at: sample.sampledAt,
        });
        if (this.warnings.length > MAX_WARNING_HISTORY) this.warnings.length = MAX_WARNING_HISTORY;
      }
    };

    check('maxDurationMs', elapsedMs, this.thresholds.maxDurationMs, 'Elapsed duration (ms)');
    if (!this.active) return sample;
    check('maxOutputBytes', this.outputBytes, this.thresholds.maxOutputBytes, 'Output size (bytes)');
    if (!this.active) return sample;
    check('maxMessageCount', this.messageCount, this.thresholds.maxMessageCount, 'Console messages');
    if (!this.active) return sample;
    check('maxErrorCount', this.errorCount, this.thresholds.maxErrorCount, 'Error count');

    if (this.active) this.listener?.(this.getSnapshot(sample));
    return sample;
  }

  public stop(reason?: string): RuntimeMonitorSnapshot {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.active = false;
    if (reason && !this.stopReason) this.stopReason = reason;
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
      limitExceeded: this.limitExceeded,
      stoppedByBudget: this.stoppedByBudget,
      stopReason: this.stopReason,
    };
  }
}

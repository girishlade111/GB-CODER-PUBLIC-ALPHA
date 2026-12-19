import { RuntimeError, type RuntimeDescriptor } from './contracts';

/**
 * Configurable Resource Scheduler (MR-04).
 *
 * Tracks active, idle, and suspended sessions, enforces concurrency limits and
 * WebContainer singleton constraints, and evicts ONLY idle sessions past
 * timeout. All memory figures are explicitly labeled as tier estimates.
 */

export interface ResourceSchedulerLimits {
  maxActiveSessions: number;
  maxConcurrentWorkers: number;
  idleTimeoutMs: number;
  maxEstimatedMemoryMb: number;
  singletonEngineIds: readonly string[];
}

export const DEFAULT_SCHEDULER_LIMITS: Readonly<ResourceSchedulerLimits> = {
  maxActiveSessions: 4,
  maxConcurrentWorkers: 3,
  idleTimeoutMs: 10 * 60 * 1000,
  maxEstimatedMemoryMb: 1536,
  singletonEngineIds: ['webcontainer'],
};

const TIER_MEMORY_ESTIMATE_MB: Record<RuntimeDescriptor['resourceCost']['memoryTier'], number> = {
  low: 48,
  medium: 128,
  high: 320,
  'very-high': 512,
};

export interface ScheduledSessionEntry {
  sessionId: string;
  projectId: string;
  engineId: string;
  state: 'active' | 'idle' | 'suspended';
  estimatedMemoryMb: number;
  isEstimate: true;
  lastActiveAt: number;
  isWorkerIsolated: boolean;
}

export interface ResourceSnapshot {
  activeCount: number;
  idleCount: number;
  suspendedCount: number;
  workerCount: number;
  estimatedTotalMemoryMb: number;
  memoryValuesAreEstimates: true;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  warnings: string[];
}

export class ResourceScheduler {
  private readonly limits: ResourceSchedulerLimits;
  private readonly sessions = new Map<string, ScheduledSessionEntry>();

  constructor(limits?: Partial<ResourceSchedulerLimits>) {
    this.limits = {
      ...DEFAULT_SCHEDULER_LIMITS,
      ...limits,
      singletonEngineIds: limits?.singletonEngineIds ?? DEFAULT_SCHEDULER_LIMITS.singletonEngineIds,
    };
  }

  public getLimits(): Readonly<ResourceSchedulerLimits> {
    return this.limits;
  }

  public estimateMemoryMb(descriptor: RuntimeDescriptor): number {
    return TIER_MEMORY_ESTIMATE_MB[descriptor.resourceCost.memoryTier];
  }

  /**
   * Checks whether a session can be scheduled without exceeding limits or
   * violating singleton engine constraints. Throws typed `RuntimeError` on
   * hard limit violation.
   */
  public acquire(sessionId: string, projectId: string, descriptor: RuntimeDescriptor): ScheduledSessionEntry {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.state = 'active';
      existing.lastActiveAt = Date.now();
      return { ...existing };
    }

    // Singleton constraint (e.g. WebContainer cannot run two projects simultaneously)
    if (this.limits.singletonEngineIds.includes(descriptor.id)) {
      for (const entry of this.sessions.values()) {
        if (entry.engineId === descriptor.id && entry.state !== 'suspended') {
          throw new RuntimeError(
            `Singleton runtime "${descriptor.id}" is already held by session "${entry.sessionId}" (project "${entry.projectId}"). Stop or switch it before starting another.`,
            {
              code: 'RUNTIME_UNAVAILABLE',
              runtimeId: descriptor.id,
              operation: 'scheduler.acquire',
              recoverable: true,
              userAction: 'Stop the existing session or switch projects before starting a new WebContainer.',
            },
          );
        }
      }
    }

    const activeCount = Array.from(this.sessions.values()).filter((s) => s.state === 'active').length;
    if (activeCount >= this.limits.maxActiveSessions) {
      throw new RuntimeError(
        `Active runtime session limit reached (${activeCount}/${this.limits.maxActiveSessions}).`,
        {
          code: 'RUNTIME_UNAVAILABLE',
          runtimeId: descriptor.id,
          operation: 'scheduler.acquire',
          recoverable: true,
          userAction: 'Stop or suspend an idle runtime session to free capacity.',
        },
      );
    }

    const isWorkerIsolated =
      descriptor.isolation === 'opaque-iframe-worker' ||
      descriptor.isolation === 'dedicated-worker' ||
      descriptor.isolation === 'cross-origin-isolated-worker';

    if (isWorkerIsolated) {
      const workerCount = Array.from(this.sessions.values()).filter(
        (s) => s.isWorkerIsolated && s.state !== 'suspended',
      ).length;
      if (workerCount >= this.limits.maxConcurrentWorkers) {
        throw new RuntimeError(
          `Concurrent worker limit reached (${workerCount}/${this.limits.maxConcurrentWorkers}).`,
          {
            code: 'RUNTIME_UNAVAILABLE',
            runtimeId: descriptor.id,
            operation: 'scheduler.acquire',
            recoverable: true,
            userAction: 'Close an unused worker runtime before starting another.',
          },
        );
      }
    }

    const estimatedMemoryMb = this.estimateMemoryMb(descriptor);
    const currentEstimated = Array.from(this.sessions.values())
      .filter((s) => s.state !== 'suspended')
      .reduce((sum, s) => sum + s.estimatedMemoryMb, 0);

    if (currentEstimated + estimatedMemoryMb > this.limits.maxEstimatedMemoryMb) {
      throw new RuntimeError(
        `Estimated runtime memory budget exceeded (${currentEstimated + estimatedMemoryMb} MB est. > ${this.limits.maxEstimatedMemoryMb} MB limit).`,
        {
          code: 'RUNTIME_UNAVAILABLE',
          runtimeId: descriptor.id,
          operation: 'scheduler.acquire',
          recoverable: true,
          userAction: 'Stop idle runtimes before starting another heavy engine.',
        },
      );
    }

    const record: ScheduledSessionEntry = {
      sessionId,
      projectId,
      engineId: descriptor.id,
      state: 'active',
      estimatedMemoryMb,
      isEstimate: true,
      lastActiveAt: Date.now(),
      isWorkerIsolated,
    };
    this.sessions.set(sessionId, record);
    return { ...record };
  }

  public markIdle(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.state = 'idle';
      entry.lastActiveAt = Date.now();
    }
  }

  public markActive(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.state = 'active';
      entry.lastActiveAt = Date.now();
    }
  }

  public markSuspended(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.state = 'suspended';
      entry.lastActiveAt = Date.now();
    }
  }

  public release(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  /**
   * Safely shuts down ONLY idle sessions exceeding `idleTimeoutMs`.
   * Never touches `active` sessions or workspace data.
   */
  public async evictIdleSessions(
    stopSession: (sessionId: string) => Promise<void>,
    now: number = Date.now(),
  ): Promise<string[]> {
    const evicted: string[] = [];
    for (const entry of Array.from(this.sessions.values())) {
      if (entry.state !== 'idle') continue;
      if (now - entry.lastActiveAt < this.limits.idleTimeoutMs) continue;
      await stopSession(entry.sessionId);
      this.sessions.delete(entry.sessionId);
      evicted.push(entry.sessionId);
    }
    return evicted;
  }

  public getSnapshot(): ResourceSnapshot {
    const entries = Array.from(this.sessions.values());
    const activeCount = entries.filter((e) => e.state === 'active').length;
    const idleCount = entries.filter((e) => e.state === 'idle').length;
    const suspendedCount = entries.filter((e) => e.state === 'suspended').length;
    const workerCount = entries.filter((e) => e.isWorkerIsolated && e.state !== 'suspended').length;
    const estimatedTotalMemoryMb = entries
      .filter((e) => e.state !== 'suspended')
      .reduce((sum, e) => sum + e.estimatedMemoryMb, 0);

    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
    const deviceMemoryGb = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null;
    const hardwareConcurrency = typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null;

    const warnings: string[] = [];
    if (estimatedTotalMemoryMb >= this.limits.maxEstimatedMemoryMb * 0.8) {
      warnings.push(
        `Estimated runtime memory usage (~${estimatedTotalMemoryMb} MB) is near configured limit (${this.limits.maxEstimatedMemoryMb} MB).`,
      );
    }
    if (deviceMemoryGb !== null && deviceMemoryGb <= 4 && estimatedTotalMemoryMb >= 512) {
      warnings.push(
        `Low reported device memory (${deviceMemoryGb} GB) with heavy browser runtimes (~${estimatedTotalMemoryMb} MB est.).`,
      );
    }

    return {
      activeCount,
      idleCount,
      suspendedCount,
      workerCount,
      estimatedTotalMemoryMb,
      memoryValuesAreEstimates: true,
      deviceMemoryGb,
      hardwareConcurrency,
      warnings,
    };
  }
}

export const resourceScheduler = new ResourceScheduler();

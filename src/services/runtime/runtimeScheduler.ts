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
  idleTimeoutMs: 15 * 60 * 1000,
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
  /** True when this session shares an already-acquired singleton engine instance (e.g. same-project WebContainer targets). */
  sharedInstance?: boolean;
  /** Non-empty when automatic idle eviction must NOT stop this session. */
  protectionReason?: string | null;
}

export interface ResourceSnapshot {
  activeCount: number;
  activeInstanceCount: number;
  sharedProcessCount: number;
  idleCount: number;
  suspendedCount: number;
  workerCount: number;
  estimatedTotalMemoryMb: number;
  memoryValuesAreEstimates: true;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  warnings: string[];
}

export interface IdleEligibilityEntry {
  sessionId: string;
  projectId: string;
  engineId: string;
  eligible: boolean;
  idleMs: number;
  reason: string;
}

export class ResourceScheduler {
  private limits: ResourceSchedulerLimits;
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

  public configure(limits: Partial<ResourceSchedulerLimits>): Readonly<ResourceSchedulerLimits> {
    this.limits = {
      ...this.limits,
      ...limits,
      singletonEngineIds: limits.singletonEngineIds ?? this.limits.singletonEngineIds,
    };
    return this.limits;
  }

  public estimateMemoryMb(descriptor: RuntimeDescriptor): number {
    return TIER_MEMORY_ESTIMATE_MB[descriptor.resourceCost.memoryTier];
  }

  /**
   * Checks whether a session can be scheduled without exceeding limits or
   * violating singleton engine constraints. Throws typed `RuntimeError` on
   * hard limit violation. Same-project targets may safely share a singleton
   * container (tracking distinct processes separately from instances).
   */
  public acquire(
    sessionId: string,
    projectId: string,
    descriptor: RuntimeDescriptor,
    options?: { allowSameProjectShare?: boolean; protectionReason?: string | null },
  ): ScheduledSessionEntry {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.state = 'active';
      existing.lastActiveAt = Date.now();
      if (options?.protectionReason !== undefined) {
        existing.protectionReason = options.protectionReason;
      }
      return { ...existing };
    }

    let sharedInstance = false;
    // Singleton constraint (e.g. WebContainer cannot run two DIFFERENT projects simultaneously,
    // while compatible same-project targets can share the single booted instance).
    if (this.limits.singletonEngineIds.includes(descriptor.id)) {
      for (const entry of this.sessions.values()) {
        if (entry.engineId === descriptor.id && entry.state !== 'suspended') {
          if (entry.projectId === projectId && options?.allowSameProjectShare !== false) {
            sharedInstance = true;
            continue;
          }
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

    const activeEntries = Array.from(this.sessions.values()).filter((s) => s.state === 'active');
    const activeInstanceCount = activeEntries.filter((s) => !s.sharedInstance).length;
    if (!sharedInstance && activeInstanceCount >= this.limits.maxActiveSessions) {
      throw new RuntimeError(
        `Active runtime session limit reached (${activeInstanceCount}/${this.limits.maxActiveSessions}).`,
        {
          code: 'RUNTIME_UNAVAILABLE',
          runtimeId: descriptor.id,
          operation: 'scheduler.acquire',
          recoverable: true,
          userAction: 'Stop an idle runtime session to free capacity.',
        },
      );
    }

    const isWorkerIsolated =
      descriptor.isolation === 'opaque-iframe-worker' ||
      descriptor.isolation === 'dedicated-worker' ||
      descriptor.isolation === 'cross-origin-isolated-worker';

    if (isWorkerIsolated && !sharedInstance) {
      const workerCount = Array.from(this.sessions.values()).filter(
        (s) => s.isWorkerIsolated && !s.sharedInstance && s.state !== 'suspended',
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

    // Shared process within an existing container adds minimal incremental memory overhead estimate.
    const estimatedMemoryMb = sharedInstance
      ? Math.min(32, this.estimateMemoryMb(descriptor))
      : this.estimateMemoryMb(descriptor);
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
      sharedInstance,
      protectionReason: options?.protectionReason ?? null,
    };
    this.sessions.set(sessionId, record);
    return { ...record };
  }

  public setProtected(sessionId: string, reason: string | null): void {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.protectionReason = reason;
    }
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

  public getIdleEligibility(now: number = Date.now()): IdleEligibilityEntry[] {
    const results: IdleEligibilityEntry[] = [];
    for (const entry of this.sessions.values()) {
      const idleMs = Math.max(0, now - entry.lastActiveAt);
      if (entry.state === 'suspended') {
        results.push({
          sessionId: entry.sessionId,
          projectId: entry.projectId,
          engineId: entry.engineId,
          eligible: false,
          idleMs,
          reason: 'Already suspended.',
        });
      } else if (entry.protectionReason) {
        results.push({
          sessionId: entry.sessionId,
          projectId: entry.projectId,
          engineId: entry.engineId,
          eligible: false,
          idleMs,
          reason: entry.protectionReason,
        });
      } else if (entry.state !== 'idle') {
        results.push({
          sessionId: entry.sessionId,
          projectId: entry.projectId,
          engineId: entry.engineId,
          eligible: false,
          idleMs,
          reason: 'Active execution in progress.',
        });
      } else if (idleMs < this.limits.idleTimeoutMs) {
        const remainingMin = Math.ceil((this.limits.idleTimeoutMs - idleMs) / 60000);
        results.push({
          sessionId: entry.sessionId,
          projectId: entry.projectId,
          engineId: entry.engineId,
          eligible: false,
          idleMs,
          reason: `Idle below timeout (${remainingMin}m remaining).`,
        });
      } else {
        results.push({
          sessionId: entry.sessionId,
          projectId: entry.projectId,
          engineId: entry.engineId,
          eligible: true,
          idleMs,
          reason: `Idle for ${Math.floor(idleMs / 60000)}m (exceeds timeout).`,
        });
      }
    }
    return results;
  }

  /**
   * Safely shuts down ONLY idle, unprotected sessions exceeding `idleTimeoutMs`.
   * Never touches `active` sessions, protected sessions, or workspace data.
   */
  public async evictIdleSessions(
    stopSession: (sessionId: string) => Promise<void>,
    now: number = Date.now(),
  ): Promise<string[]> {
    const evicted: string[] = [];
    for (const entry of Array.from(this.sessions.values())) {
      if (entry.state !== 'idle') continue;
      if (entry.protectionReason) continue;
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
    const activeInstanceCount = entries.filter((e) => e.state !== 'suspended' && !e.sharedInstance).length;
    const sharedProcessCount = entries.filter((e) => e.state !== 'suspended' && Boolean(e.sharedInstance)).length;
    const idleCount = entries.filter((e) => e.state === 'idle').length;
    const suspendedCount = entries.filter((e) => e.state === 'suspended').length;
    const workerCount = entries.filter(
      (e) => e.isWorkerIsolated && !e.sharedInstance && e.state !== 'suspended',
    ).length;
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
      activeInstanceCount,
      sharedProcessCount,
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

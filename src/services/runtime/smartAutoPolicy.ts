/**
 * Smart Auto Resource Policy (FEATURE-010).
 *
 * Evaluates conservative browser capability estimates before automatic runtime
 * activation. Never claims exact free RAM. Missing optional browser signals
 * (deviceMemory, hardwareConcurrency, storage.estimate) never block startup.
 *
 * - Hard browser blockers (missing COOP/COEP, SharedArrayBuffer, WebAssembly,
 *   Workers, insecure context) block BOTH Smart Auto and Automatic modes.
 * - Advisory resource risks trigger a clear manual-start recommendation in
 *   Smart Auto mode, while Automatic mode may proceed with a warning.
 */

export interface BrowserCapabilitySignals {
  isSecureContext: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBufferAvailable: boolean;
  webAssemblyAvailable: boolean;
  webWorkersAvailable: boolean;
  /** Estimate from navigator.deviceMemory in GB (optional; null if unavailable). */
  deviceMemoryGb: number | null;
  /** Estimate from navigator.hardwareConcurrency (optional; null if unavailable). */
  hardwareConcurrency: number | null;
  /** Estimate from navigator.storage.estimate() (optional; null if unavailable). */
  storageUsageBytes: number | null;
  storageQuotaBytes: number | null;
  activeRuntimeCount: number;
  previousStartupFailures: number;
}

export type SmartAutoDecision = 'auto-start' | 'recommend-manual' | 'blocked';

export interface SmartAutoEvaluation {
  decision: SmartAutoDecision;
  hardBlocked: boolean;
  hardBlockerCode:
    | 'insecure-context'
    | 'missing-isolation'
    | 'missing-sab'
    | 'missing-wasm'
    | 'missing-workers'
    | null;
  hardBlockerMessage: string | null;
  advisoryRisks: string[];
  summary: string;
  signals: BrowserCapabilitySignals;
  signalsAreEstimates: true;
}

export interface SmartAutoPolicyOptions {
  runtimeId: string;
  requiresCrossOriginIsolation: boolean;
  isHeavyRuntime: boolean;
  activeRuntimeCount?: number;
  previousStartupFailures?: number;
  /** Optional controlled capability injection for tests or diagnostics. */
  overrideSignals?: Partial<BrowserCapabilitySignals>;
}

const LOW_STORAGE_AVAILABLE_BYTES = 100 * 1024 * 1024; // 100 MB
const HIGH_STORAGE_USAGE_RATIO = 0.95;

export async function collectBrowserCapabilitySignals(options?: {
  activeRuntimeCount?: number;
  previousStartupFailures?: number;
  overrideSignals?: Partial<BrowserCapabilitySignals>;
}): Promise<BrowserCapabilitySignals> {
  const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {};
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          deviceMemory?: number;
          storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> };
        })
      : undefined;

  let storageUsageBytes: number | null = null;
  let storageQuotaBytes: number | null = null;

  if (
    options?.overrideSignals?.storageUsageBytes === undefined &&
    options?.overrideSignals?.storageQuotaBytes === undefined &&
    typeof nav?.storage?.estimate === 'function'
  ) {
    try {
      const est = await nav.storage.estimate();
      if (typeof est.usage === 'number' && Number.isFinite(est.usage)) {
        storageUsageBytes = est.usage;
      }
      if (typeof est.quota === 'number' && Number.isFinite(est.quota) && est.quota > 0) {
        storageQuotaBytes = est.quota;
      }
    } catch {
      // Optional signal unavailable
    }
  }

  const base: BrowserCapabilitySignals = {
    isSecureContext: Boolean(g.isSecureContext),
    crossOriginIsolated: Boolean(g.crossOriginIsolated),
    sharedArrayBufferAvailable: typeof SharedArrayBuffer !== 'undefined',
    webAssemblyAvailable: typeof WebAssembly !== 'undefined',
    webWorkersAvailable: typeof Worker !== 'undefined',
    deviceMemoryGb:
      typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
        ? nav.deviceMemory
        : null,
    hardwareConcurrency:
      typeof nav?.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)
        ? nav.hardwareConcurrency
        : null,
    storageUsageBytes,
    storageQuotaBytes,
    activeRuntimeCount: options?.activeRuntimeCount ?? 0,
    previousStartupFailures: options?.previousStartupFailures ?? 0,
  };

  if (!options?.overrideSignals) return base;
  return { ...base, ...options.overrideSignals };
}

export function evaluateSmartAutoPolicy(
  signals: BrowserCapabilitySignals,
  options: Pick<SmartAutoPolicyOptions, 'runtimeId' | 'requiresCrossOriginIsolation' | 'isHeavyRuntime'>,
): SmartAutoEvaluation {
  const { runtimeId, requiresCrossOriginIsolation, isHeavyRuntime } = options;

  // 1. Hard browser limitations (never overridable by Automatic mode)
  if (!signals.isSecureContext) {
    const msg = `${runtimeId} requires a secure HTTPS context (or localhost).`;
    return {
      decision: 'blocked',
      hardBlocked: true,
      hardBlockerCode: 'insecure-context',
      hardBlockerMessage: msg,
      advisoryRisks: [],
      summary: msg,
      signals,
      signalsAreEstimates: true,
    };
  }

  if (requiresCrossOriginIsolation) {
    if (!signals.crossOriginIsolated) {
      const msg = `${runtimeId} requires cross-origin isolation (COOP/COEP headers).`;
      return {
        decision: 'blocked',
        hardBlocked: true,
        hardBlockerCode: 'missing-isolation',
        hardBlockerMessage: msg,
        advisoryRisks: [],
        summary: msg,
        signals,
        signalsAreEstimates: true,
      };
    }
    if (!signals.sharedArrayBufferAvailable) {
      const msg = `${runtimeId} requires SharedArrayBuffer, which is unavailable in this browser.`;
      return {
        decision: 'blocked',
        hardBlocked: true,
        hardBlockerCode: 'missing-sab',
        hardBlockerMessage: msg,
        advisoryRisks: [],
        summary: msg,
        signals,
        signalsAreEstimates: true,
      };
    }
  }

  if (runtimeId !== 'static-preview') {
    if (!signals.webAssemblyAvailable) {
      const msg = `${runtimeId} requires WebAssembly, which is unavailable in this browser.`;
      return {
        decision: 'blocked',
        hardBlocked: true,
        hardBlockerCode: 'missing-wasm',
        hardBlockerMessage: msg,
        advisoryRisks: [],
        summary: msg,
        signals,
        signalsAreEstimates: true,
      };
    }
    if (runtimeId !== 'webcontainer' && !signals.webWorkersAvailable) {
      const msg = `${runtimeId} requires Web Workers for isolated execution.`;
      return {
        decision: 'blocked',
        hardBlocked: true,
        hardBlockerCode: 'missing-workers',
        hardBlockerMessage: msg,
        advisoryRisks: [],
        summary: msg,
        signals,
        signalsAreEstimates: true,
      };
    }
  }

  // 2. Conservative advisory risk signals (Smart Auto recommends manual start)
  const advisoryRisks: string[] = [];

  if (signals.deviceMemoryGb !== null) {
    if (signals.deviceMemoryGb <= 2) {
      advisoryRisks.push(
        `Low estimated device memory (<= ${signals.deviceMemoryGb} GB reported by browser).`,
      );
    } else if (isHeavyRuntime && signals.deviceMemoryGb <= 4 && signals.activeRuntimeCount > 0) {
      advisoryRisks.push(
        `Estimated device memory is limited (${signals.deviceMemoryGb} GB reported) while ${signals.activeRuntimeCount} runtime(s) are active.`,
      );
    }
  }

  if (isHeavyRuntime && signals.hardwareConcurrency !== null && signals.hardwareConcurrency <= 2) {
    advisoryRisks.push(
      `Limited CPU thread count reported (${signals.hardwareConcurrency} logical cores).`,
    );
  }

  if (signals.storageQuotaBytes !== null && signals.storageQuotaBytes > 0 && signals.storageUsageBytes !== null) {
    const available = Math.max(0, signals.storageQuotaBytes - signals.storageUsageBytes);
    const ratio = signals.storageUsageBytes / signals.storageQuotaBytes;
    if (available < LOW_STORAGE_AVAILABLE_BYTES || ratio >= HIGH_STORAGE_USAGE_RATIO) {
      const availMb = Math.round(available / (1024 * 1024));
      const pct = Math.round(ratio * 100);
      advisoryRisks.push(
        `Estimated browser storage is nearly full (~${availMb} MB remaining, ${pct}% used).`,
      );
    }
  }

  if (signals.previousStartupFailures >= 2) {
    advisoryRisks.push(
      `Previous automatic startup failed ${signals.previousStartupFailures} times in this session.`,
    );
  }

  if (advisoryRisks.length > 0) {
    return {
      decision: 'recommend-manual',
      hardBlocked: false,
      hardBlockerCode: null,
      hardBlockerMessage: null,
      advisoryRisks,
      summary: `Smart Auto recommends starting manually: ${advisoryRisks[0]}`,
      signals,
      signalsAreEstimates: true,
    };
  }

  return {
    decision: 'auto-start',
    hardBlocked: false,
    hardBlockerCode: null,
    hardBlockerMessage: null,
    advisoryRisks: [],
    summary: 'Browser capability estimates look suitable for automatic startup.',
    signals,
    signalsAreEstimates: true,
  };
}

export interface MultiRuntimeBudgetInput {
  signals: BrowserCapabilitySignals;
  lowResourceMode: 'auto' | 'on' | 'off';
  configuredMax: 'auto' | number;
  activeInstanceCount: number;
  isHeavyRuntime: boolean;
  isPrimary: boolean;
  requiresCrossOriginIsolation: boolean;
  runtimeId: string;
}

export interface MultiRuntimeBudgetResult {
  allowAutoStart: boolean;
  deferReason: string | null;
  effectiveLimit: number;
  lowResourceActive: boolean;
  hardBlocked: boolean;
  hardBlockerMessage: string | null;
  evaluation: SmartAutoEvaluation;
  signalsAreEstimates: true;
}

export function evaluateMultiRuntimeBudget(
  input: MultiRuntimeBudgetInput,
): MultiRuntimeBudgetResult {
  const evaluation = evaluateSmartAutoPolicy(input.signals, {
    runtimeId: input.runtimeId,
    requiresCrossOriginIsolation: input.requiresCrossOriginIsolation,
    isHeavyRuntime: input.isHeavyRuntime,
  });

  if (evaluation.hardBlocked) {
    return {
      allowAutoStart: false,
      deferReason: evaluation.hardBlockerMessage,
      effectiveLimit: 0,
      lowResourceActive: input.lowResourceMode === 'on',
      hardBlocked: true,
      hardBlockerMessage: evaluation.hardBlockerMessage,
      evaluation,
      signalsAreEstimates: true,
    };
  }

  let effectiveLimit: number;
  let lowResourceActive = input.lowResourceMode === 'on';
  if (typeof input.configuredMax === 'number' && Number.isFinite(input.configuredMax)) {
    effectiveLimit = Math.max(1, Math.min(6, Math.round(input.configuredMax)));
    if (input.lowResourceMode === 'auto') {
      lowResourceActive =
        (input.signals.deviceMemoryGb !== null && input.signals.deviceMemoryGb <= 2) ||
        (input.signals.hardwareConcurrency !== null && input.signals.hardwareConcurrency <= 2);
    }
  } else if (input.lowResourceMode === 'on') {
    effectiveLimit = 1;
    lowResourceActive = true;
  } else if (input.lowResourceMode === 'off') {
    effectiveLimit =
      input.signals.hardwareConcurrency !== null && input.signals.hardwareConcurrency >= 8 ? 4 : 3;
    lowResourceActive = false;
  } else {
    const mem = input.signals.deviceMemoryGb;
    const cores = input.signals.hardwareConcurrency;
    if (mem !== null && mem <= 2) {
      effectiveLimit = 1;
      lowResourceActive = true;
    } else if ((mem !== null && mem <= 4) || (cores !== null && cores <= 2)) {
      effectiveLimit = 2;
      lowResourceActive = true;
    } else if (mem !== null && mem >= 8 && cores !== null && cores >= 4) {
      effectiveLimit = 3;
      lowResourceActive = false;
    } else {
      effectiveLimit = 2;
      lowResourceActive = false;
    }
  }

  // Primary runtime on constrained devices still honors Smart Auto advisory checks
  if (input.activeInstanceCount >= effectiveLimit) {
    return {
      allowAutoStart: false,
      deferReason: `Waiting for capacity (${input.activeInstanceCount}/${effectiveLimit} concurrent runtime instances active).`,
      effectiveLimit,
      lowResourceActive,
      hardBlocked: false,
      hardBlockerMessage: null,
      evaluation,
      signalsAreEstimates: true,
    };
  }

  if (
    !input.isPrimary &&
    lowResourceActive &&
    input.isHeavyRuntime &&
    input.activeInstanceCount >= 1
  ) {
    return {
      allowAutoStart: false,
      deferReason:
        input.lowResourceMode === 'on'
          ? 'Deferred in Low Resource Mode (On). Start manually or turn Low Resource Mode Off.'
          : 'Deferred by Smart Auto due to limited browser capability estimates. Start manually if needed.',
      effectiveLimit,
      lowResourceActive,
      hardBlocked: false,
      hardBlockerMessage: null,
      evaluation,
      signalsAreEstimates: true,
    };
  }

  if (!input.isPrimary && evaluation.decision === 'recommend-manual' && input.activeInstanceCount >= 1) {
    return {
      allowAutoStart: false,
      deferReason: evaluation.summary,
      effectiveLimit,
      lowResourceActive,
      hardBlocked: false,
      hardBlockerMessage: null,
      evaluation,
      signalsAreEstimates: true,
    };
  }

  return {
    allowAutoStart: true,
    deferReason: null,
    effectiveLimit,
    lowResourceActive,
    hardBlocked: false,
    hardBlockerMessage: null,
    evaluation,
    signalsAreEstimates: true,
  };
}

import type { RuntimeDescriptor, RuntimeSupportLevel } from './contracts';
import type { CompatibilityEvaluation } from './compatibilityEvaluator';

/**
 * Deterministic Runtime Ranker (MR-03).
 *
 * Uses strictly descriptor metadata and caller-provided cache/preference
 * signals. Never invents performance benchmarks or uses non-deterministic input.
 */

export interface ScoreBreakdown {
  supportEvidence: number;
  capabilityCoverage: number;
  securityAndIsolation: number;
  browserPortability: number;
  resourceEfficiency: number;
  cacheBonus: number;
  preferenceBonus: number;
}

export interface RankedCandidate {
  rank: number;
  engineId: string;
  name: string;
  version: string;
  supportLevel: RuntimeSupportLevel;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  evaluation: CompatibilityEvaluation;
  reasons: string[];
}

export interface RankingOptions {
  cachedEngineIds?: ReadonlySet<string> | readonly string[];
  preferredEngineId?: string | null;
}

const SUPPORT_SCORE: Record<RuntimeSupportLevel, number> = {
  'verified-full': 40,
  'verified-partial': 30,
  experimental: 15,
  planned: 5,
  unsupported: 0,
};

const SUPPORT_ORDER: Record<RuntimeSupportLevel, number> = {
  'verified-full': 0,
  'verified-partial': 1,
  experimental: 2,
  planned: 3,
  unsupported: 4,
};

const ISOLATION_SCORE: Record<RuntimeDescriptor['isolation'], number> = {
  'opaque-iframe-worker': 12,
  'cross-origin-isolated-worker': 12,
  'dedicated-worker': 9,
  'main-thread-wasm': 3,
  none: 0,
};

const DOWNLOAD_COST_SCORE: Record<RuntimeDescriptor['resourceCost']['initialDownloadTier'], number> = {
  tiny: 6,
  small: 5,
  medium: 3,
  large: 2,
  'very-large': 1,
};

const MEMORY_COST_SCORE: Record<RuntimeDescriptor['resourceCost']['memoryTier'], number> = {
  low: 5,
  medium: 4,
  high: 2,
  'very-high': 1,
};

const COLD_START_SCORE: Record<RuntimeDescriptor['resourceCost']['coldStartTier'], number> = {
  instant: 4,
  fast: 3,
  moderate: 2,
  slow: 1,
};

export class DeterministicRanker {
  /**
   * Ranks already-compatible evaluations deterministically with explainable
   * score breakdowns and stable tie-breaking.
   */
  public static rank(
    entries: Array<{ descriptor: RuntimeDescriptor; evaluation: CompatibilityEvaluation }>,
    options: RankingOptions = {},
  ): RankedCandidate[] {
    const cachedSet = new Set<string>(
      options.cachedEngineIds ? Array.from(options.cachedEngineIds) : [],
    );
    const preferredId = options.preferredEngineId ?? null;

    const scored = entries
      .filter((entry) => entry.evaluation.compatible)
      .map(({ descriptor, evaluation }) => {
        const reasons: string[] = [];

        const supportEvidence = SUPPORT_SCORE[descriptor.supportLevel];
        reasons.push(`support:${descriptor.supportLevel}(+${supportEvidence})`);

        const capabilityCoverage =
          evaluation.matchedDialects.length * 8 +
          evaluation.matchedFrameworks.length * 6 +
          evaluation.matchedLanguages.length * 4 +
          (evaluation.hasAdapter ? 6 : 0);
        if (capabilityCoverage > 0) {
          reasons.push(`coverage(+${capabilityCoverage})`);
        }

        const securityAndIsolation =
          ISOLATION_SCORE[descriptor.isolation] +
          (descriptor.assetIntegrity.hashesVerified ? 3 : 0) +
          (descriptor.license.commercialUseStatus === 'approved' ? 2 : 0);

        // Portability reflects declared browser requirements (fewer blockers = broader browser support)
        const browserPortability =
          (descriptor.browserRequirements.crossOriginIsolated ? 0 : 4) +
          (descriptor.browserRequirements.sharedArrayBuffer ? 0 : 2);

        const resourceEfficiency =
          DOWNLOAD_COST_SCORE[descriptor.resourceCost.initialDownloadTier] +
          MEMORY_COST_SCORE[descriptor.resourceCost.memoryTier] +
          COLD_START_SCORE[descriptor.resourceCost.coldStartTier];

        const cacheBonus = cachedSet.has(descriptor.id) ? 5 : 0;
        if (cacheBonus > 0) reasons.push('cached(+5)');

        const preferenceBonus = preferredId && preferredId === descriptor.id ? 25 : 0;
        if (preferenceBonus > 0) reasons.push('user-preference(+25)');

        const scoreBreakdown: ScoreBreakdown = {
          supportEvidence,
          capabilityCoverage,
          securityAndIsolation,
          browserPortability,
          resourceEfficiency,
          cacheBonus,
          preferenceBonus,
        };

        const score =
          supportEvidence +
          capabilityCoverage +
          securityAndIsolation +
          browserPortability +
          resourceEfficiency +
          cacheBonus +
          preferenceBonus;

        return {
          rank: 0,
          engineId: descriptor.id,
          name: descriptor.name,
          version: descriptor.version,
          supportLevel: descriptor.supportLevel,
          score,
          scoreBreakdown,
          evaluation,
          reasons,
        };
      });

    // Strict stable tie-breaking: score desc, supportOrder asc, hasAdapter desc, engineId asc.
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const sDiff = SUPPORT_ORDER[a.supportLevel] - SUPPORT_ORDER[b.supportLevel];
      if (sDiff !== 0) return sDiff;
      if (a.evaluation.hasAdapter !== b.evaluation.hasAdapter) {
        return a.evaluation.hasAdapter ? -1 : 1;
      }
      return a.engineId.localeCompare(b.engineId);
    });

    return scored.map((item, idx) => ({ ...item, rank: idx + 1 }));
  }
}

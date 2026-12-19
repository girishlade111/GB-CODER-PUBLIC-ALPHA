import type { ProjectFile } from '../../types/files';
import {
  computeExecutionConfigHash,
  runtimeTrustRegistry,
  type ProjectTrustLevel,
} from '../webcontainer/runtimeTrust';
import { EXECUTION_MODE, authorizeExecution } from './executionPolicy';
import {
  CompatibilityEvaluator,
  detectCurrentBrowserEnvironment,
  type BrowserEnvironmentSnapshot,
  type CompatibilityEvaluation,
  type CompatibilityLevel,
} from './compatibilityEvaluator';
import { DeterministicRanker, type RankedCandidate } from './deterministicRanker';
import {
  runtimePreferencesStore,
  type RuntimePreferencesStore,
  type StoredRuntimePreference,
} from './runtimePreferences';
import {
  ProjectGraphBuilder,
  type GraphRunTargetNode,
  type ProjectGraph,
} from './projectGraphBuilder';
import { defaultRuntimeRegistry } from './runtimeCatalog';
import type { UniversalRuntimeRegistry } from './runtimeRegistry';
import type { WorkspaceScanResult } from './workspaceScanner';

/**
 * Deterministic Runtime Resolver (MR-03).
 *
 * Strictly passive: evaluates metadata, applies hard compatibility/licensing/
 * trust filters, ranks deterministically, and returns actionable selection
 * decisions without downloading, importing, or booting any runtime engine.
 */

export type ResolutionStatus =
  | 'auto-selected'
  | 'recommended'
  | 'user-selection-required'
  | 'confirmation-required'
  | 'planned-only'
  | 'unsupported';

export interface TargetResolutionResult {
  targetId: string;
  targetName: string;
  subprojectId: string;
  kind: GraphRunTargetNode['kind'];
  status: ResolutionStatus;
  selectedEngineId: string | null;
  compatibilityLevel: CompatibilityLevel;
  rankedCandidates: RankedCandidate[];
  alternatives: RankedCandidate[];
  plannedCandidates: RankedCandidate[];
  rejectedCandidates: CompatibilityEvaluation[];
  rejectionReasons: string[];
  evidence: string[];
  limitations: string[];
  requiredUserAction: string | null;
  appliedPreference: StoredRuntimePreference | null;
  stalePreferenceWarning: string | null;
  overrideRejectedReason: string | null;
  trustAllowed: boolean;
  trustReason?: string;
  executionMode: typeof EXECUTION_MODE;
  executedCode: false;
  networkRequests: 0;
}

export interface ProjectResolutionResult {
  projectId: string;
  executionMode: typeof EXECUTION_MODE;
  targets: TargetResolutionResult[];
  hasAmbiguity: boolean;
  hasUnsupportedTargets: boolean;
  hasConfirmationRequired: boolean;
  executedCode: false;
  networkRequests: 0;
}

export interface ResolveOptions {
  registry?: UniversalRuntimeRegistry;
  preferences?: RuntimePreferencesStore;
  environment?: BrowserEnvironmentSnapshot;
  cachedEngineIds?: ReadonlySet<string> | readonly string[];
  trustLevel?: ProjectTrustLevel;
  configHash?: string;
  files?: ProjectFile[];
  requireApprovedLicense?: boolean;
}

function hasMaterialAmbiguity(target: GraphRunTargetNode): boolean {
  return target.ambiguityReasons.some(
    (reason) =>
      /Mixed Node\.js and Python/i.test(reason) ||
      /No recognized framework/i.test(reason),
  );
}

export class RuntimeResolver {
  /**
   * Resolves a single `GraphRunTargetNode` passively against registered runtimes.
   */
  public static resolveTarget(
    projectId: string,
    target: GraphRunTargetNode,
    options: ResolveOptions = {},
  ): TargetResolutionResult {
    const registry = options.registry ?? defaultRuntimeRegistry;
    const preferences = options.preferences ?? runtimePreferencesStore;
    const environment = options.environment ?? detectCurrentBrowserEnvironment();
    const configHash =
      options.configHash ??
      (options.files ? computeExecutionConfigHash(options.files) : undefined);

    // Trust check via MR-00 executionPolicy + runtimeTrustRegistry (passive check only).
    const trustCheck = options.trustLevel === 'untrusted'
      ? {
          allowed: runtimeTrustRegistry.getTrust(projectId).userConsented,
          reason: runtimeTrustRegistry.getTrust(projectId).userConsented
            ? undefined
            : 'Execution blocked: untrusted imported repository requires explicit user trust approval.',
        }
      : authorizeExecution({
          projectId,
          intent: 'user-run',
          requestedRuntime: 'resolver-check',
        });

    const prefLookup = preferences.resolvePreference({
      projectId,
      subprojectId: target.subprojectId,
      targetId: target.id,
      currentConfigHash: configHash,
    });

    const descriptors = registry.getAll();
    const compatibleEntries: Array<{
      descriptor: (typeof descriptors)[number];
      evaluation: CompatibilityEvaluation;
    }> = [];
    const rejectedCandidates: CompatibilityEvaluation[] = [];

    for (const descriptor of descriptors) {
      const evaluation = CompatibilityEvaluator.evaluate(target, descriptor, {
        environment,
        hasAdapter: registry.hasAdapter(descriptor.id),
        requireApprovedLicense: options.requireApprovedLicense,
      });
      if (evaluation.compatible) {
        compatibleEntries.push({ descriptor, evaluation });
      } else {
        rejectedCandidates.push(evaluation);
      }
    }

    // Validate preference against hard compatibility, license, and trust gates.
    let appliedPreference: StoredRuntimePreference | null = null;
    let overrideRejectedReason: string | null = null;
    if (prefLookup.preference) {
      const prefEngineId = prefLookup.preference.engineId;
      const matched = compatibleEntries.find((e) => e.descriptor.id === prefEngineId);
      if (!matched) {
        const rej = rejectedCandidates.find((r) => r.engineId === prefEngineId);
        overrideRejectedReason = rej
          ? `Preferred engine "${prefEngineId}" rejected: ${rej.rejectionReasons.map((r) => r.message).join(' ')}`
          : `Preferred engine "${prefEngineId}" is not registered or incompatible.`;
      } else if (!matched.evaluation.runnable) {
        overrideRejectedReason = `Preferred engine "${prefEngineId}" is planned/informational and not runnable yet.`;
      } else if (!trustCheck.allowed) {
        overrideRejectedReason = `Preferred engine "${prefEngineId}" cannot run until repository trust is approved.`;
      } else {
        appliedPreference = prefLookup.preference;
      }
    }

    const rankedAll = DeterministicRanker.rank(compatibleEntries, {
      cachedEngineIds: options.cachedEngineIds,
      preferredEngineId: appliedPreference?.engineId ?? null,
    });

    const rankedRunnable = rankedAll.filter((c) => c.evaluation.runnable);
    const plannedCandidates = rankedAll.filter((c) => !c.evaluation.runnable);

    const rejectionReasons = Array.from(
      new Set(
        rejectedCandidates
          .flatMap((r) => r.rejectionReasons.map((x) => `${r.engineId}: ${x.message}`))
          .slice(0, 12),
      ),
    );

    // Selection state machine (strictly passive metadata decision)
    let status: ResolutionStatus;
    let selectedEngineId: string | null = null;
    let compatibilityLevel: CompatibilityLevel = 'incompatible';
    let requiredUserAction: string | null = null;
    let evidence: string[] = [];
    let limitations: string[] = [];

    if (rankedRunnable.length === 0) {
      if (plannedCandidates.length > 0) {
        status = 'planned-only';
        compatibilityLevel = 'informational';
        evidence = plannedCandidates.flatMap((c) => c.evaluation.evidence);
        limitations = Array.from(new Set(plannedCandidates.flatMap((c) => c.evaluation.limitations)));
        requiredUserAction = `No runnable browser engine is integrated yet. Informational planned option(s): ${plannedCandidates.map((c) => c.engineId).join(', ')}.`;
      } else {
        status = 'unsupported';
        compatibilityLevel = 'incompatible';
        requiredUserAction =
          rejectionReasons.length > 0
            ? 'No compatible browser runtime found. Review rejection reasons or run this project locally outside the browser.'
            : 'No compatible browser runtime found for this target.';
      }
    } else {
      const top = rankedRunnable[0];
      const second = rankedRunnable[1];
      const tiedTop = Boolean(second && second.score === top.score);
      const isAmbiguous =
        !appliedPreference && (hasMaterialAmbiguity(target) || tiedTop);

      selectedEngineId = isAmbiguous ? null : top.engineId;
      compatibilityLevel = top.evaluation.compatibilityLevel;
      evidence = [...top.evaluation.evidence];
      limitations = [...top.evaluation.limitations];

      if (isAmbiguous) {
        status = 'user-selection-required';
        requiredUserAction = tiedTop
          ? `Multiple compatible engines tied at score ${top.score} (${top.engineId}, ${second.engineId}). Select an engine explicitly.`
          : 'Project target is ambiguous. Select a runtime explicitly before execution.';
      } else if (top.evaluation.requiresConfirmation) {
        status = 'confirmation-required';
        requiredUserAction = `Engine "${top.engineId}" is ${top.evaluation.compatibilityLevel} (or requires license/native-dependency review). Review limitations and confirm explicitly before running.`;
      } else if (rankedRunnable.length === 1 && top.evaluation.compatibilityLevel === 'verified') {
        status = 'auto-selected';
        requiredUserAction = trustCheck.allowed
          ? null
          : 'Approve repository trust before running the selected engine.';
      } else {
        status = 'recommended';
        requiredUserAction = trustCheck.allowed
          ? null
          : 'Approve repository trust before running the recommended engine.';
      }
    }

    const alternatives = selectedEngineId
      ? rankedRunnable.filter((c) => c.engineId !== selectedEngineId)
      : rankedRunnable;

    return {
      targetId: target.id,
      targetName: target.name,
      subprojectId: target.subprojectId,
      kind: target.kind,
      status,
      selectedEngineId,
      compatibilityLevel,
      rankedCandidates: rankedRunnable,
      alternatives,
      plannedCandidates,
      rejectedCandidates,
      rejectionReasons,
      evidence: Array.from(new Set(evidence)),
      limitations: Array.from(new Set(limitations)),
      requiredUserAction,
      appliedPreference,
      stalePreferenceWarning: prefLookup.stale ? prefLookup.reason ?? 'Saved preference is stale.' : null,
      overrideRejectedReason,
      trustAllowed: trustCheck.allowed,
      trustReason: trustCheck.reason,
      executionMode: EXECUTION_MODE,
      executedCode: false,
      networkRequests: 0,
    };
  }

  /**
   * Resolves every runnable target in a `ProjectGraph` independently.
   * Never assumes one runtime per repository.
   */
  public static resolveProject(
    graph: ProjectGraph,
    options: ResolveOptions = {},
  ): ProjectResolutionResult {
    const targets = graph.runTargets.map((target) =>
      this.resolveTarget(graph.workspace.projectId, target, options),
    );
    return {
      projectId: graph.workspace.projectId,
      executionMode: EXECUTION_MODE,
      targets,
      hasAmbiguity: targets.some((t) => t.status === 'user-selection-required'),
      hasUnsupportedTargets: targets.some((t) => t.status === 'unsupported'),
      hasConfirmationRequired: targets.some((t) => t.status === 'confirmation-required'),
      executedCode: false,
      networkRequests: 0,
    };
  }

  /**
   * Convenience API for MR-04 / MR-06: builds graph from a passive scan and
   * resolves all targets deterministically.
   */
  public static resolveFromScan(
    scan: WorkspaceScanResult,
    options: ResolveOptions = {},
  ): ProjectResolutionResult {
    const graph = ProjectGraphBuilder.build(scan, options.registry);
    return this.resolveProject(graph, {
      ...options,
      trustLevel: options.trustLevel ?? scan.trustLevel,
    });
  }
}

export const defaultRuntimeResolver = RuntimeResolver;

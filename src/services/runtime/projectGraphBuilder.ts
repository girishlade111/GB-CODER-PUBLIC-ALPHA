import type {
  RuntimeCapabilities,
  RuntimeConstraint,
  RuntimeSupportLevel,
} from './contracts';
import { defaultRuntimeRegistry } from './runtimeCatalog';
import type { UniversalRuntimeRegistry } from './runtimeRegistry';
import type {
  DetectedSubproject,
  SubprojectSupportMatrix,
  WorkspaceScanResult,
} from './workspaceScanner';

/**
 * Deterministic Project Graph Builder (MR-02).
 *
 * Produces:
 *   Workspace -> Subprojects -> RunTargets -> RequiredCapabilities -> CandidateEngines
 *
 * Strictly passive: performs metadata lookup only. No ranking, no selection,
 * no runtime boot, no downloads, and no execution.
 */

export type RunTargetKind =
  | 'dev-server'
  | 'script'
  | 'build'
  | 'test'
  | 'database'
  | 'preview'
  | 'entry';

export interface RequiredCapabilitySpec {
  id: string;
  languages: string[];
  frameworks: string[];
  requiresDevServer: boolean;
  requiresCompilation: boolean;
  requiresDatabase: boolean;
  requiresTerminal: boolean;
  requiresPackages: boolean;
  requiresHtmlPreview: boolean;
}

export interface CandidateEngineRef {
  engineId: string;
  name: string;
  version: string;
  supportLevel: RuntimeSupportLevel;
  hasAdapter: boolean;
  matchedOn: string[];
  licenseStatus: 'approved' | 'review-required' | 'restricted';
}

export interface GraphRunTargetNode {
  id: string;
  subprojectId: string;
  name: string;
  kind: RunTargetKind;
  command?: string;
  entryFile?: string;
  cwd: string;
  dependsOn: string[];
  requiredCapabilities: RequiredCapabilitySpec;
  candidateEngineIds: string[];
  evidencePaths: string[];
  confidence: 'high' | 'medium' | 'low';
  constraints: RuntimeConstraint[];
  ambiguityReasons: string[];
}

export interface GraphSubprojectNode {
  id: string;
  rootPath: string;
  name: string;
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  support: SubprojectSupportMatrix;
  runTargetIds: string[];
  dependsOnSubprojectIds: string[];
  evidencePaths: string[];
  confidence: 'high' | 'medium' | 'low';
  constraints: RuntimeConstraint[];
  ambiguityReasons: string[];
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: 'contains' | 'depends_on' | 'requires_capability' | 'candidate_engine';
}

export interface ProjectGraph {
  workspace: {
    id: string;
    projectId: string;
    sourceKind: WorkspaceScanResult['sourceKind'];
    isEmpty: boolean;
    isMonorepo: boolean;
    isMixedLanguage: boolean;
    subprojectIds: string[];
  };
  subprojects: GraphSubprojectNode[];
  runTargets: GraphRunTargetNode[];
  capabilities: RequiredCapabilitySpec[];
  candidateEngines: CandidateEngineRef[];
  edges: GraphEdge[];
  circularDependencies: string[][];
  warnings: string[];
  conflicts: string[];
  builtAt: number;
  executedCode: false;
}

function classifyScriptKind(scriptName: string, command: string): RunTargetKind {
  const name = scriptName.toLowerCase();
  const cmd = command.toLowerCase();
  if (/^(?:dev|start|serve|develop|dev:server|start:dev)\b/.test(name) || /\b(?:vite|next dev|astro dev|ng serve|runserver|uvicorn)\b/.test(cmd)) {
    return 'dev-server';
  }
  if (/^(?:test|e2e|unit|lint|check|typecheck)\b/.test(name) || /\b(?:vitest|jest|mocha|pytest|cargo test|go test|rspec|phpunit)\b/.test(cmd)) {
    return 'test';
  }
  if (/^(?:build|compile|bundle|type-check)\b/.test(name) || /\b(?:vite build|next build|tsc|cargo build|go build|webpack|esbuild)\b/.test(cmd)) {
    return 'build';
  }
  if (/^(?:db|migrate|seed|prisma|drizzle)\b/.test(name) || /\b(?:prisma|drizzle-kit|sqlite|psql|alembic|migrate)\b/.test(cmd)) {
    return 'database';
  }
  if (/^(?:preview)\b/.test(name)) {
    return 'preview';
  }
  return 'script';
}

function detectScriptDependencies(
  currentTargetId: string,
  command: string,
  siblingMap: Map<string, string>,
): string[] {
  const deps = new Set<string>();
  const refPattern = /\b(?:npm run|pnpm(?: run)?|yarn|bun run)\s+([a-zA-Z0-9:_-]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = refPattern.exec(command)) !== null) {
    const targetId = siblingMap.get(match[1]);
    if (targetId && targetId !== currentTargetId) {
      deps.add(targetId);
    }
  }
  return Array.from(deps).sort();
}

function matchesCapabilities(
  caps: RuntimeCapabilities,
  req: RequiredCapabilitySpec,
): { matches: boolean; matchedOn: string[] } {
  const matchedOn: string[] = [];

  for (const lang of req.languages) {
    if (caps.language.languages.some((l) => l.toLowerCase() === lang.toLowerCase())) {
      matchedOn.push(`language:${lang}`);
    }
  }
  for (const fw of req.frameworks) {
    if (caps.framework.frameworks.some((f) => f.toLowerCase() === fw.toLowerCase())) {
      matchedOn.push(`framework:${fw}`);
    }
  }
  if (req.requiresDatabase && caps.database.sql) {
    matchedOn.push('database:sql');
  }
  if (matchedOn.length === 0) {
    return { matches: false, matchedOn: [] };
  }

  if (req.requiresDevServer && caps.framework.devServer) matchedOn.push('capability:devServer');
  if (req.requiresCompilation && caps.compiler.compilation) matchedOn.push('capability:compilation');
  if (req.requiresTerminal && caps.tooling.terminal) matchedOn.push('capability:terminal');
  if (req.requiresPackages && caps.tooling.packages) matchedOn.push('capability:packages');
  if (req.requiresHtmlPreview && caps.framework.htmlPreview) matchedOn.push('capability:htmlPreview');

  return { matches: true, matchedOn };
}

function detectCycles(adjacency: Map<string, string[]>): string[][] {
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenKey = new Set<string>();

  const dfs = (node: string) => {
    visited.add(node);
    inStack.add(node);
    stack.push(node);

    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      if (!visited.has(next)) {
        dfs(next);
      } else if (inStack.has(next)) {
        const startIdx = stack.indexOf(next);
        if (startIdx !== -1) {
          const cycle = [...stack.slice(startIdx), next];
          const key = cycle.join('->');
          if (!seenKey.has(key)) {
            seenKey.add(key);
            cycles.push(cycle);
          }
        }
      }
    }

    stack.pop();
    inStack.delete(node);
  };

  for (const node of Array.from(adjacency.keys()).sort()) {
    if (!visited.has(node)) dfs(node);
  }
  return cycles;
}

function buildSubprojectConstraints(sp: DetectedSubproject): RuntimeConstraint[] {
  const constraints: RuntimeConstraint[] = [];
  if (sp.hasContainerConfig) {
    constraints.push({
      code: 'CONTAINER_RUNTIME_UNSUPPORTED',
      severity: 'blocker',
      description: 'Dockerfile/docker-compose detected; container execution is unavailable in browser-only mode.',
    });
  }
  if (sp.hasNativeDependencyWarnings) {
    constraints.push({
      code: 'NATIVE_DEPENDENCY_WARNING',
      severity: 'warning',
      description: 'One or more dependencies require native binaries or OS bindings unavailable in browser runtimes.',
    });
  }
  if (sp.conflicts.length > 0) {
    constraints.push({
      code: 'MANIFEST_CONFLICT',
      severity: 'warning',
      description: sp.conflicts.join(' '),
    });
  }
  return constraints;
}

export class ProjectGraphBuilder {
  /**
   * Builds a deterministic capability and candidate-engine graph from a passive
   * `WorkspaceScanResult`. Uses only metadata lookup against the provided registry.
   */
  public static build(
    scan: WorkspaceScanResult,
    registry: UniversalRuntimeRegistry = defaultRuntimeRegistry,
  ): ProjectGraph {
    const workspaceId = `ws:${scan.projectId}`;
    const allDescriptors = registry.getAll();
    const subprojects: GraphSubprojectNode[] = [];
    const runTargets: GraphRunTargetNode[] = [];
    const capabilitiesMap = new Map<string, RequiredCapabilitySpec>();
    const candidateEnginesMap = new Map<string, CandidateEngineRef>();
    const edges: GraphEdge[] = [];
    const adjacency = new Map<string, string[]>();

    for (const sp of scan.subprojects) {
      const spConstraints = buildSubprojectConstraints(sp);
      const spTargetIds: string[] = [];
      const siblingScriptTargets = new Map<string, string>();
      const scriptEntries = Object.entries(sp.scripts).sort(([a], [b]) => a.localeCompare(b));

      for (const [scriptName] of scriptEntries) {
        siblingScriptTargets.set(scriptName, `target:${sp.id}:script:${scriptName}`);
      }

      const registerTarget = (
        id: string,
        name: string,
        kind: RunTargetKind,
        opts: {
          command?: string;
          entryFile?: string;
          dependsOn?: string[];
          extraLanguages?: string[];
          requiresDatabase?: boolean;
          evidencePaths?: string[];
          confidence?: 'high' | 'medium' | 'low';
          ambiguityReasons?: string[];
        },
      ) => {
        const capId = `cap:${sp.id}:${kind}`;
        const reqCaps: RequiredCapabilitySpec = {
          id: capId,
          languages: Array.from(new Set([...(opts.extraLanguages ?? sp.languages)])).sort(),
          frameworks: [...sp.frameworks],
          requiresDevServer: kind === 'dev-server',
          requiresCompilation: kind === 'build',
          requiresDatabase: Boolean(opts.requiresDatabase || kind === 'database'),
          requiresTerminal: kind === 'script' || kind === 'test' || kind === 'build',
          requiresPackages: Object.keys(sp.dependencies).length > 0,
          requiresHtmlPreview: kind === 'dev-server' || kind === 'preview',
        };
        if (!capabilitiesMap.has(capId)) {
          capabilitiesMap.set(capId, reqCaps);
        }

        const candidateIds: string[] = [];
        for (const desc of allDescriptors) {
          const match = matchesCapabilities(desc.capabilities, reqCaps);
          if (!match.matches) continue;
          candidateIds.push(desc.id);
          if (!candidateEnginesMap.has(desc.id)) {
            candidateEnginesMap.set(desc.id, {
              engineId: desc.id,
              name: desc.name,
              version: desc.version,
              supportLevel: desc.supportLevel,
              hasAdapter: registry.hasAdapter(desc.id),
              matchedOn: match.matchedOn,
              licenseStatus: desc.license.commercialUseStatus,
            });
          }
          edges.push({ from: capId, to: `engine:${desc.id}`, kind: 'candidate_engine' });
        }
        candidateIds.sort();

        const targetAmbiguity = [...(opts.ambiguityReasons ?? sp.ambiguityReasons)];
        if (candidateIds.length > 1) {
          targetAmbiguity.push(`Multiple candidate engines match capabilities: ${candidateIds.join(', ')}.`);
        }
        if (candidateIds.length === 0) {
          targetAmbiguity.push('No registered browser engine matches required capabilities.');
        }

        const dependsOn = opts.dependsOn ?? [];
        runTargets.push({
          id,
          subprojectId: sp.id,
          name,
          kind,
          command: opts.command,
          entryFile: opts.entryFile,
          cwd: sp.rootPath || '.',
          dependsOn,
          requiredCapabilities: reqCaps,
          candidateEngineIds: candidateIds,
          evidencePaths: Array.from(new Set(opts.evidencePaths ?? sp.evidencePaths)).sort(),
          confidence: opts.confidence ?? sp.confidence,
          constraints: [...spConstraints],
          ambiguityReasons: Array.from(new Set(targetAmbiguity)),
        });

        spTargetIds.push(id);
        edges.push({ from: sp.id, to: id, kind: 'contains' });
        edges.push({ from: id, to: capId, kind: 'requires_capability' });
        for (const depId of dependsOn) {
          edges.push({ from: id, to: depId, kind: 'depends_on' });
        }
        adjacency.set(id, dependsOn);
      };

      // Script-based targets
      for (const [scriptName, command] of scriptEntries) {
        const targetId = siblingScriptTargets.get(scriptName)!;
        const kind = classifyScriptKind(scriptName, command);
        const dependsOn = detectScriptDependencies(targetId, command, siblingScriptTargets);
        registerTarget(targetId, scriptName, kind, {
          command,
          dependsOn,
          requiresDatabase: kind === 'database',
        });
      }

      // Entry-point targets (when useful or no scripts exist)
      for (const entry of sp.entryPoints) {
        const targetId = `target:${sp.id}:entry:${entry}`;
        const lower = entry.toLowerCase();
        const kind: RunTargetKind = lower.endsWith('.html') ? 'preview' : 'entry';
        registerTarget(targetId, entry, kind, {
          entryFile: entry,
          evidencePaths: [entry, ...sp.evidencePaths],
        });
      }

      // Database task target if SQL/database hints exist without explicit db script
      if (sp.databaseHints.length > 0 && !spTargetIds.some((id) => id.includes(':script:db'))) {
        registerTarget(`target:${sp.id}:database:detected`, `database (${sp.databaseHints.join(', ')})`, 'database', {
          requiresDatabase: true,
          extraLanguages: [
            'sql',
            ...sp.databaseHints.filter((h) => ['postgresql', 'sqlite', 'duckdb'].includes(h)),
          ],
          confidence: 'medium',
        });
      }

      subprojects.push({
        id: sp.id,
        rootPath: sp.rootPath,
        name: sp.name,
        languages: sp.languages,
        frameworks: sp.frameworks,
        packageManagers: sp.packageManagers,
        support: sp.support,
        runTargetIds: spTargetIds,
        dependsOnSubprojectIds: sp.internalDependsOn,
        evidencePaths: sp.evidencePaths,
        confidence: sp.confidence,
        constraints: spConstraints,
        ambiguityReasons: sp.ambiguityReasons,
      });

      edges.push({ from: workspaceId, to: sp.id, kind: 'contains' });
      for (const depSpId of sp.internalDependsOn) {
        edges.push({ from: sp.id, to: depSpId, kind: 'depends_on' });
      }
      adjacency.set(sp.id, sp.internalDependsOn);
    }

    const circularDependencies = detectCycles(adjacency);
    const warnings = [...scan.warnings];
    if (circularDependencies.length > 0) {
      warnings.push(`Detected ${circularDependencies.length} circular dependency cycle(s).`);
    }

    // Deduplicate edges deterministically
    const edgeSet = new Set<string>();
    const uniqueEdges: GraphEdge[] = [];
    for (const edge of edges) {
      const key = `${edge.from}|${edge.kind}|${edge.to}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        uniqueEdges.push(edge);
      }
    }
    uniqueEdges.sort((a, b) =>
      `${a.from}|${a.kind}|${a.to}`.localeCompare(`${b.from}|${b.kind}|${b.to}`),
    );

    return {
      workspace: {
        id: workspaceId,
        projectId: scan.projectId,
        sourceKind: scan.sourceKind,
        isEmpty: scan.isEmpty,
        isMonorepo: scan.isMonorepo,
        isMixedLanguage: scan.isMixedLanguage,
        subprojectIds: subprojects.map((s) => s.id),
      },
      subprojects,
      runTargets,
      capabilities: Array.from(capabilitiesMap.values()).sort((a, b) => a.id.localeCompare(b.id)),
      candidateEngines: Array.from(candidateEnginesMap.values()).sort((a, b) =>
        a.engineId.localeCompare(b.engineId),
      ),
      edges: uniqueEdges,
      circularDependencies,
      warnings: Array.from(new Set(warnings)),
      conflicts: Array.from(new Set(scan.conflicts)),
      builtAt: Date.now(),
      executedCode: false,
    };
  }
}

/**
 * Convenience helper combining passive scan + deterministic graph build for MR-03.
 */
export function scanAndBuildProjectGraph(
  scan: WorkspaceScanResult,
  registry?: UniversalRuntimeRegistry,
): ProjectGraph {
  return ProjectGraphBuilder.build(scan, registry);
}

/**
 * Route Asset Budgets service (#109).
 *
 * Reuses the Batch 03 Project Dependency Graph (`buildProjectDependencyGraph`)
 * to discover real HTML entry routes and attribute actual referenced assets.
 * Deduplicates shared assets per route so each asset is counted ONCE per route.
 * Never reports unknown/missing attribution as zero bytes.
 */

import type { ProjectFile } from '../../types/files.ts';
import { buildProjectDependencyGraph, filterGraphByDepth } from '../projectTools/dependencyGraph.ts';
import { classifyArtifactCategory, measureProjectFileExactBytes, type ArtifactCategory } from './buildOutputExplorer.ts';

export interface RouteBudgetConfig {
  routeId: string;
  maxTotalBytes: number;
  maxJsBytes: number;
  maxCssBytes: number;
  maxAssetBytes: number;
  warningThresholdPct: number; // e.g., 80 -> warn at >= 80% of budget
}

export const DEFAULT_ROUTE_BUDGET = (routeId: string): RouteBudgetConfig => ({
  routeId,
  maxTotalBytes: 250 * 1024,
  maxJsBytes: 150 * 1024,
  maxCssBytes: 50 * 1024,
  maxAssetBytes: 150 * 1024,
  warningThresholdPct: 80,
});

export interface AttributedRouteAsset {
  path: string;
  category: ArtifactCategory;
  bytes: number;
  shared: boolean;
  relation: 'entry' | 'direct' | 'transitive';
}

export type RouteBudgetStatus = 'ok' | 'warning' | 'exceeded' | 'partial';

export const MAX_BUDGET_BYTES = 100 * 1024 * 1024; // 100 MB sanity bound

export const ROUTE_BUDGET_PRESETS: Record<
  'light' | 'standard' | 'media-rich',
  { label: string; maxTotalBytes: number; maxJsBytes: number; maxCssBytes: number; maxAssetBytes: number; warningThresholdPct: number }
> = {
  light: { label: 'Light (100 KB)', maxTotalBytes: 100 * 1024, maxJsBytes: 50 * 1024, maxCssBytes: 20 * 1024, maxAssetBytes: 40 * 1024, warningThresholdPct: 80 },
  standard: { label: 'Standard (250 KB)', maxTotalBytes: 250 * 1024, maxJsBytes: 150 * 1024, maxCssBytes: 50 * 1024, maxAssetBytes: 150 * 1024, warningThresholdPct: 80 },
  'media-rich': { label: 'Media-Rich (600 KB)', maxTotalBytes: 600 * 1024, maxJsBytes: 200 * 1024, maxCssBytes: 80 * 1024, maxAssetBytes: 400 * 1024, warningThresholdPct: 85 },
};

export function validateRouteBudgetConfig(cfg: Partial<RouteBudgetConfig>): { ok: boolean; error?: string } {
  const fields: Array<[string, number | undefined]> = [
    ['maxTotalBytes', cfg.maxTotalBytes],
    ['maxJsBytes', cfg.maxJsBytes],
    ['maxCssBytes', cfg.maxCssBytes],
    ['maxAssetBytes', cfg.maxAssetBytes],
  ];
  for (const [name, val] of fields) {
    if (val === undefined) continue;
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 1 || val > MAX_BUDGET_BYTES) {
      return { ok: false, error: `${name} must be a finite number between 1 and ${MAX_BUDGET_BYTES} bytes.` };
    }
  }
  if (cfg.warningThresholdPct !== undefined) {
    if (
      typeof cfg.warningThresholdPct !== 'number' ||
      !Number.isFinite(cfg.warningThresholdPct) ||
      cfg.warningThresholdPct < 1 ||
      cfg.warningThresholdPct > 100
    ) {
      return { ok: false, error: 'warningThresholdPct must be between 1 and 100.' };
    }
  }
  return { ok: true };
}

export interface RouteBudgetCheck {
  routeId: string;
  assets: AttributedRouteAsset[];
  unresolvedRefs: string[];
  totalBytes: number;
  jsBytes: number;
  cssBytes: number;
  assetBytes: number;
  sharedBytes: number;
  maxTotalBytes: number;
  remainingBytes: number;
  excessBytes: number;
  utilizationPct: number;
  largestAsset: AttributedRouteAsset | null;
  partialAttribution: boolean;
  status: RouteBudgetStatus;
  messages: string[];
}

export function discoverHtmlRoutes(files: ProjectFile[]): string[] {
  return files
    .map((f) => f.path.replace(/\\/g, '/'))
    .filter((p) => /\.html?$/i.test(p))
    .sort();
}

export function evaluateRouteAssetBudgets(
  files: ProjectFile[],
  configs: Record<string, RouteBudgetConfig> = {},
): RouteBudgetCheck[] {
  const routes = discoverHtmlRoutes(files);
  if (routes.length === 0) return [];

  const fileMap = new Map<string, ProjectFile>();
  for (const f of files) {
    fileMap.set(f.path.replace(/\\/g, '/'), f);
  }
  const graph = buildProjectDependencyGraph(files);

  // First pass: collect deduplicated asset set per route to detect shared assets
  const routeAssetSets = new Map<string, Set<string>>();
  const routeDirectSets = new Map<string, Set<string>>();
  const routeUnresolved = new Map<string, string[]>();
  const assetRouteCount = new Map<string, number>();

  for (const route of routes) {
    const closure = filterGraphByDepth(graph, route, 8, 'out');
    const direct = new Set(
      graph.edges
        .filter((e) => e.from === route && e.status === 'resolved')
        .map((e) => e.to),
    );
    const unresolved = closure.edges
      .filter((e) => e.status === 'missing')
      .map((e) => `${e.from}:${e.specifier}`);

    const uniquePaths = new Set<string>([route]);
    for (const id of closure.nodeIds) {
      if (fileMap.has(id)) uniquePaths.add(id);
    }
    routeAssetSets.set(route, uniquePaths);
    routeDirectSets.set(route, direct);
    routeUnresolved.set(route, Array.from(new Set(unresolved)));

    for (const p of uniquePaths) {
      if (p === route) continue;
      assetRouteCount.set(p, (assetRouteCount.get(p) ?? 0) + 1);
    }
  }

  return routes.map((route) => {
    const cfg = configs[route] ?? DEFAULT_ROUTE_BUDGET(route);
    const uniquePaths = routeAssetSets.get(route)!;
    const direct = routeDirectSets.get(route)!;
    const unresolvedRefs = routeUnresolved.get(route)!;

    const assets: AttributedRouteAsset[] = [];
    let totalBytes = 0;
    let jsBytes = 0;
    let cssBytes = 0;
    let assetBytes = 0;
    let sharedBytes = 0;

    for (const p of Array.from(uniquePaths).sort()) {
      const f = fileMap.get(p);
      if (!f) continue;
      const bytes = measureProjectFileExactBytes(f);
      const category = classifyArtifactCategory(p);
      const shared = p !== route && (assetRouteCount.get(p) ?? 0) >= 2;
      const relation: AttributedRouteAsset['relation'] =
        p === route ? 'entry' : direct.has(p) ? 'direct' : 'transitive';

      assets.push({ path: p, category, bytes, shared, relation });
      totalBytes += bytes;
      if (category === 'js') jsBytes += bytes;
      else if (category === 'css') cssBytes += bytes;
      else if (category === 'image' || category === 'wasm' || category === 'other') assetBytes += bytes;
      if (shared) sharedBytes += bytes;
    }

    const partialAttribution = unresolvedRefs.length > 0;
    const messages: string[] = [];
    let exceeded = false;
    let warning = false;

    const checkLimit = (label: string, actual: number, limit: number) => {
      if (limit <= 0) return;
      if (actual > limit) {
        exceeded = true;
        messages.push(`${label} budget exceeded: ${actual} B > ${limit} B.`);
      } else if (actual >= (limit * cfg.warningThresholdPct) / 100) {
        warning = true;
        messages.push(`${label} approaching limit: ${actual} B / ${limit} B (${cfg.warningThresholdPct}% threshold).`);
      }
    };

    checkLimit('Total', totalBytes, cfg.maxTotalBytes);
    checkLimit('JavaScript', jsBytes, cfg.maxJsBytes);
    checkLimit('CSS', cssBytes, cfg.maxCssBytes);
    checkLimit('Assets', assetBytes, cfg.maxAssetBytes);

    if (partialAttribution) {
      messages.push(`Partial attribution: ${unresolvedRefs.length} unresolved reference(s) excluded (not counted as zero).`);
    }

    const status: RouteBudgetStatus = exceeded
      ? 'exceeded'
      : warning
        ? 'warning'
        : partialAttribution
          ? 'partial'
          : 'ok';

    const largestAsset = assets.reduce<AttributedRouteAsset | null>(
      (max, cur) => (!max || cur.bytes > max.bytes ? cur : max),
      null,
    );
    const maxTotalBytes = Math.max(0, cfg.maxTotalBytes);
    const remainingBytes = Math.max(0, maxTotalBytes - totalBytes);
    const excessBytes = Math.max(0, totalBytes - maxTotalBytes);
    const utilizationPct = maxTotalBytes > 0 ? Math.round((totalBytes / maxTotalBytes) * 1000) / 10 : 0;

    return {
      routeId: route,
      assets,
      unresolvedRefs,
      totalBytes,
      jsBytes,
      cssBytes,
      assetBytes,
      sharedBytes,
      maxTotalBytes,
      remainingBytes,
      excessBytes,
      utilizationPct,
      largestAsset,
      partialAttribution,
      status,
      messages,
    };
  });
}

export function exportSanitizedRouteBudgetReportJson(checks: RouteBudgetCheck[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      attributionNote: 'Measured from local project file graph; shared assets deduplicated per route.',
      routes: checks.map((c) => ({
        routeId: c.routeId,
        status: c.status,
        totalBytes: c.totalBytes,
        maxTotalBytes: c.maxTotalBytes,
        utilizationPct: c.utilizationPct,
        remainingBytes: c.remainingBytes,
        excessBytes: c.excessBytes,
        jsBytes: c.jsBytes,
        cssBytes: c.cssBytes,
        assetBytes: c.assetBytes,
        sharedBytes: c.sharedBytes,
        partialAttribution: c.partialAttribution,
        unresolvedRefCount: c.unresolvedRefs.length,
        largestAsset: c.largestAsset?.path ?? null,
        messages: c.messages,
      })),
    },
    null,
    2,
  );
}

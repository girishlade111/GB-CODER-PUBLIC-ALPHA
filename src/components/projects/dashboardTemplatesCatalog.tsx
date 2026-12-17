import React, { useSyncExternalStore } from 'react';
import {
  ALL_UNIFIED_CATEGORIES,
  getUnifiedCategoriesWithCounts,
  isRemoteTemplatePinnedTrusted,
  listUnifiedTemplates,
  subscribeUnifiedRegistry,
  unifiedTemplateRegistry,
  type UnifiedTemplateDescriptor,
} from '../../services/templates/unifiedTemplateRegistry';
import type {
  FrameworkStarterSpec,
  StarterCategory,
  StarterCompatibility,
  WebsiteTemplateShortcut,
} from './dashboardTemplatesSummary';

export {
  FRAMEWORK_DISPLAY_LABEL,
  getStarterStatusBadge,
  renderProjectTypeIcon,
  renderStarterIcon,
  type FrameworkStarterSpec,
  type StarterCategory,
  type StarterCompatibility,
  type WebsiteTemplateShortcut,
} from './dashboardTemplatesSummary';

export const ALL_STARTER_CATEGORIES: readonly StarterCategory[] = ALL_UNIFIED_CATEGORIES.filter(
  (c): c is StarterCategory => c !== 'Ready-Made Websites',
);

const BUILTIN_STARTER_KEYS = new Set(['starter', 'blank', 'empty', 'react', 'vue']);

function toStarterSpec(d: UnifiedTemplateDescriptor): FrameworkStarterSpec {
  const compatibility: StarterCompatibility =
    d.verificationStatus === 'unsupported'
      ? 'unsupported'
      : d.verificationStatus === 'experimental'
        ? 'experimental'
        : 'ready';
  const starterCategories = d.categories.filter(
    (c): c is StarterCategory => c !== 'Ready-Made Websites',
  );
  return {
    id: d.id,
    name: d.name,
    framework: d.framework,
    language: d.language,
    languageVariant: d.languageVariant,
    variants: d.variants,
    variantGroup: d.variantGroup,
    description: d.description,
    categories: starterCategories.length > 0 ? starterCategories : ['Vanilla'],
    compatibility,
    verificationStatus: d.verificationStatus,
    compatibilityLabel: d.badge || (compatibility === 'ready' ? 'Ready' : 'Experimental'),
    runtimeNotes: d.runtimeNotes,
    projectType: d.projectType,
    source: d.source || 'bundled',
    runtimeType: d.runtimeType,
    executionKind: d.startupConfig.executionKind,
    trustVerifiedByPinnedManifest: isRemoteTemplatePinnedTrusted(d),
    ...(BUILTIN_STARTER_KEYS.has(d.id)
      ? { builtinTemplate: d.id as FrameworkStarterSpec['builtinTemplate'] }
      : {}),
    unifiedTemplateId: d.id,
    iconKey: d.iconKey,
    tags: d.tags || [],
  };
}

export function getFrameworkStarters(): FrameworkStarterSpec[] {
  return listUnifiedTemplates({
    kind: 'starter',
    includePlanned: false,
  }).map(toStarterSpec);
}

export const FRAMEWORK_STARTERS: FrameworkStarterSpec[] = getFrameworkStarters();

export function useStarterCatalog(): {
  starters: FrameworkStarterSpec[];
  categories: StarterCategory[];
} {
  const revision = useSyncExternalStore(
    subscribeUnifiedRegistry,
    () => unifiedTemplateRegistry.getSnapshot(),
    () => unifiedTemplateRegistry.getSnapshot(),
  );
  return React.useMemo(() => {
    void revision;
    return {
      starters: getFrameworkStarters(),
      categories: getAvailableStarterCategories(),
    };
  }, [revision]);
}

/**
 * Returns only categories that currently contain at least one genuinely available starter.
 * Empty categories remain hidden until their runtimes are implemented.
 */
export const getAvailableStarterCategories = (): StarterCategory[] =>
  getUnifiedCategoriesWithCounts({ kind: 'starter', includePlanned: false })
    .map((item) => item.category)
    .filter((c): c is StarterCategory => c !== 'Ready-Made Websites');

const SHORTCUT_CATEGORY_LABEL: Record<string, string> = {
  saas: 'SaaS',
  'ai-agents': 'AI Agents',
  react: 'React',
  vue: 'Vue',
  startup: 'Startup',
  portfolio: 'Portfolio',
};

export const FEATURED_WEBSITE_TEMPLATES: WebsiteTemplateShortcut[] = listUnifiedTemplates({
  kind: 'website',
  includePlanned: false,
  includeLegacy: false,
})
  .filter((t) => t.featured)
  .map((t) => ({
    id: t.id,
    name: t.name,
    categoryLabel: SHORTCUT_CATEGORY_LABEL[t.category] || t.subcategory || t.category,
    projectType: t.legacyProjectType || t.projectType,
    description: t.description,
  }));

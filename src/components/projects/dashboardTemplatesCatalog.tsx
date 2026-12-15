import React from 'react';
import {
  Atom,
  BarChart3,
  Blocks,
  BookOpen,
  Bot,
  Briefcase,
  FileCode2,
  FilePlus2,
  Globe,
  Layers,
  LayoutTemplate,
  Palette,
  Rocket,
  Shapes,
  ShoppingBag,
  Terminal,
  Triangle,
  Wrench,
} from 'lucide-react';
import type { ProjectType } from '../../types/files';
import {
  ALL_UNIFIED_CATEGORIES,
  getUnifiedCategoriesWithCounts,
  listUnifiedTemplates,
  type TemplateIconKey,
  type TemplateVerificationStatus,
  type UnifiedTemplateCategory,
  type UnifiedTemplateDescriptor,
} from '../../services/templates/unifiedTemplateRegistry';

export type StarterCategory = Exclude<UnifiedTemplateCategory, 'Ready-Made Websites'>;

export const ALL_STARTER_CATEGORIES: readonly StarterCategory[] = ALL_UNIFIED_CATEGORIES.filter(
  (c): c is StarterCategory => c !== 'Ready-Made Websites',
);

export type StarterCompatibility = 'ready' | 'experimental';

export interface FrameworkStarterSpec {
  id: string;
  name: string;
  framework: string;
  languageVariant: string;
  description: string;
  categories: StarterCategory[];
  compatibility: StarterCompatibility;
  verificationStatus: TemplateVerificationStatus;
  compatibilityLabel: string;
  runtimeNotes: string;
  projectType: ProjectType;
  /** Legacy scaffold key preserved for test IDs and backwards compatibility */
  builtinTemplate?: 'starter' | 'blank' | 'empty' | 'react' | 'vue';
  /** Authoritative registry key resolved via unifiedTemplateRegistry */
  unifiedTemplateId: string;
  iconKey: TemplateIconKey;
}

const BUILTIN_STARTER_KEYS = new Set(['starter', 'blank', 'empty', 'react', 'vue']);

function toStarterSpec(d: UnifiedTemplateDescriptor): FrameworkStarterSpec {
  const compatibility: StarterCompatibility =
    d.verificationStatus === 'experimental' ? 'experimental' : 'ready';
  const starterCategories = d.categories.filter(
    (c): c is StarterCategory => c !== 'Ready-Made Websites',
  );
  return {
    id: d.id,
    name: d.name,
    framework: d.framework,
    languageVariant: d.languageVariant,
    description: d.description,
    categories: starterCategories.length > 0 ? starterCategories : ['Vanilla'],
    compatibility,
    verificationStatus: d.verificationStatus,
    compatibilityLabel: d.badge || (compatibility === 'ready' ? 'Ready' : 'Experimental'),
    runtimeNotes: d.runtimeNotes,
    projectType: d.projectType,
    ...(BUILTIN_STARTER_KEYS.has(d.id)
      ? { builtinTemplate: d.id as FrameworkStarterSpec['builtinTemplate'] }
      : {}),
    unifiedTemplateId: d.id,
    iconKey: d.iconKey,
  };
}

export const FRAMEWORK_STARTERS: FrameworkStarterSpec[] = listUnifiedTemplates({
  kind: 'starter',
  includePlanned: false,
}).map(toStarterSpec);

/**
 * Returns only categories that currently contain at least one genuinely available starter.
 * Empty categories remain hidden until their runtimes are implemented.
 */
export const getAvailableStarterCategories = (): StarterCategory[] =>
  getUnifiedCategoriesWithCounts({ kind: 'starter', includePlanned: false })
    .map((item) => item.category)
    .filter((c): c is StarterCategory => c !== 'Ready-Made Websites');

export interface WebsiteTemplateShortcut {
  id: string;
  name: string;
  categoryLabel: string;
  projectType: 'plain' | 'react' | 'vue' | 'nextjs';
  description: string;
}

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

export const renderStarterIcon = (
  iconKey: TemplateIconKey | string,
  className = 'h-4 w-4',
): React.ReactNode => {
  switch (iconKey) {
    case 'react':
      return <Atom className={className} aria-hidden />;
    case 'vue':
      return <Layers className={className} aria-hidden />;
    case 'nextjs':
      return <Triangle className={className} aria-hidden />;
    case 'astro':
      return <BookOpen className={className} aria-hidden />;
    case 'angular':
      return <Blocks className={className} aria-hidden />;
    case 'node':
      return <Terminal className={className} aria-hidden />;
    case 'blank':
      return <FileCode2 className={className} aria-hidden />;
    case 'empty':
      return <FilePlus2 className={className} aria-hidden />;
    case 'bot':
      return <Bot className={className} aria-hidden />;
    case 'rocket':
      return <Rocket className={className} aria-hidden />;
    case 'briefcase':
      return <Briefcase className={className} aria-hidden />;
    case 'shopping-bag':
      return <ShoppingBag className={className} aria-hidden />;
    case 'bar-chart':
      return <BarChart3 className={className} aria-hidden />;
    case 'wrench':
      return <Wrench className={className} aria-hidden />;
    case 'palette':
      return <Palette className={className} aria-hidden />;
    case 'layout':
      return <LayoutTemplate className={className} aria-hidden />;
    case 'globe':
      return <Globe className={className} aria-hidden />;
    case 'html':
    default:
      return <Shapes className={className} aria-hidden />;
  }
};

export const renderProjectTypeIcon = (
  projectType: ProjectType | 'nextjs' | undefined,
  className = 'h-4 w-4',
): React.ReactNode => {
  switch (projectType) {
    case 'react':
      return <Atom className={className} aria-hidden />;
    case 'vue':
      return <Layers className={className} aria-hidden />;
    case 'nextjs':
      return <Triangle className={className} aria-hidden />;
    default:
      return <Globe className={className} aria-hidden />;
  }
};

export const FRAMEWORK_DISPLAY_LABEL: Record<string, string> = {
  plain: 'Static HTML',
  react: 'React (Vite)',
  vue: 'Vue (Vite)',
  nextjs: 'Next.js',
};

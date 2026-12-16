import React, { useSyncExternalStore } from 'react';
import {
  Atom,
  BarChart3,
  Blocks,
  BookOpen,
  Bot,
  Box,
  Braces,
  Briefcase,
  Clapperboard,
  Code2,
  Database,
  FileCode2,
  FilePlus2,
  Glasses,
  Globe,
  Layers,
  LayoutTemplate,
  Palette,
  Rocket,
  Server,
  Shapes,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Terminal,
  Triangle,
  Webhook,
  Wrench,
  Zap,
} from 'lucide-react';
import type { ProjectType } from '../../types/files';
import {
  ALL_UNIFIED_CATEGORIES,
  getUnifiedCategoriesWithCounts,
  isRemoteTemplatePinnedTrusted,
  listUnifiedTemplates,
  subscribeUnifiedRegistry,
  unifiedTemplateRegistry,
  type TemplateIconKey,
  type TemplateRuntimeType,
  type TemplateSourceKind,
  type TemplateStartupConfig,
  type TemplateVerificationStatus,
  type UnifiedTemplateCategory,
  type UnifiedTemplateDescriptor,
} from '../../services/templates/unifiedTemplateRegistry';

export type StarterCategory = Exclude<UnifiedTemplateCategory, 'Ready-Made Websites'>;

export const ALL_STARTER_CATEGORIES: readonly StarterCategory[] = ALL_UNIFIED_CATEGORIES.filter(
  (c): c is StarterCategory => c !== 'Ready-Made Websites',
);

export type StarterCompatibility = 'ready' | 'experimental' | 'unsupported';

export interface FrameworkStarterSpec {
  id: string;
  name: string;
  framework: string;
  language: string;
  languageVariant: string;
  variants?: string[];
  variantGroup?: string;
  description: string;
  categories: StarterCategory[];
  compatibility: StarterCompatibility;
  verificationStatus: TemplateVerificationStatus;
  compatibilityLabel: string;
  runtimeNotes: string;
  projectType: ProjectType;
  source: TemplateSourceKind;
  runtimeType?: UnifiedTemplateDescriptor['runtimeType'];
  executionKind: TemplateStartupConfig['executionKind'];
  trustVerifiedByPinnedManifest: boolean;
  /** Legacy scaffold key preserved for test IDs and backwards compatibility */
  builtinTemplate?: 'starter' | 'blank' | 'empty' | 'react' | 'vue';
  /** Authoritative registry key resolved via unifiedTemplateRegistry */
  unifiedTemplateId: string;
  iconKey: TemplateIconKey;
  tags: string[];
}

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
    case 'atom':
      return <Atom className={className} aria-hidden />;
    case 'vue':
    case 'layers':
      return <Layers className={className} aria-hidden />;
    case 'nextjs':
      return <Triangle className={className} aria-hidden />;
    case 'astro':
      return <BookOpen className={className} aria-hidden />;
    case 'nuxt':
      return <Layers className={className} aria-hidden />;
    case 'remix':
      return <Rocket className={className} aria-hidden />;
    case 'sveltekit':
      return <Zap className={className} aria-hidden />;
    case 'quasar':
      return <Atom className={className} aria-hidden />;
    case 'webcontainer':
      return <Terminal className={className} aria-hidden />;
    case 'docusaurus':
    case 'starlight':
    case 'vitepress':
      return <BookOpen className={className} aria-hidden />;
    case 'slidev':
      return <LayoutTemplate className={className} aria-hidden />;
    case 'eleventy':
      return <FileCode2 className={className} aria-hidden />;
    case 'ladle':
      return <Blocks className={className} aria-hidden />;
    case 'tresjs':
      return <Box className={className} aria-hidden />;
    case 'remotion':
      return <Clapperboard className={className} aria-hidden />;
    case 'gsap':
      return <Sparkles className={className} aria-hidden />;
    case 'nativescript':
      return <Smartphone className={className} aria-hidden />;
    case 'visionos':
      return <Glasses className={className} aria-hidden />;
    case 'python':
      return <Code2 className={className} aria-hidden />;
    case 'php':
      return <Server className={className} aria-hidden />;
    case 'wordpress':
      return <Globe className={className} aria-hidden />;
    case 'jq':
      return <Braces className={className} aria-hidden />;
    case 'angular':
    case 'blocks':
      return <Blocks className={className} aria-hidden />;
    case 'node':
    case 'terminal':
      return <Terminal className={className} aria-hidden />;
    case 'server':
      return <Server className={className} aria-hidden />;
    case 'database':
      return <Database className={className} aria-hidden />;
    case 'webhook':
      return <Webhook className={className} aria-hidden />;
    case 'zap':
      return <Zap className={className} aria-hidden />;
    case 'blank':
    case 'file-code':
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

export function getStarterStatusBadge(starter: {
  verificationStatus: TemplateVerificationStatus;
  runtimeType?: TemplateRuntimeType;
  executionKind?: string;
}): { tone: 'success' | 'accent' | 'neutral' | 'warning'; label: string } {
  switch (starter.verificationStatus) {
    case 'verified':
      return {
        tone: 'success',
        label:
          starter.runtimeType === 'wasm-sandbox'
            ? 'WASM Sandbox'
            : starter.executionKind === 'web-server'
              ? 'Web Server'
              : 'Verified',
      };
    case 'cli-only':
      return {
        tone: 'accent',
        label: starter.executionKind === 'test-runner' ? 'Test Runner' : 'CLI Only',
      };
    case 'unsupported':
      return { tone: 'neutral', label: 'Edit Only' };
    case 'simulated':
      return { tone: 'warning', label: 'Simulated Router' };
    default:
      return { tone: 'warning', label: 'Experimental' };
  }
}

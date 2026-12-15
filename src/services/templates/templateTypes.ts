import type { ProjectType } from '../../types/files';

export type UnifiedTemplateCategory =
  | 'Popular'
  | 'Frontend'
  | 'Backend'
  | 'Fullstack'
  | 'Docs/Blogs/Slides'
  | 'Creative'
  | 'Mobile/VR'
  | 'Vanilla'
  | 'Native Languages'
  | 'Ready-Made Websites';

export const ALL_UNIFIED_CATEGORIES: readonly UnifiedTemplateCategory[] = [
  'Popular',
  'Frontend',
  'Backend',
  'Fullstack',
  'Docs/Blogs/Slides',
  'Creative',
  'Mobile/VR',
  'Vanilla',
  'Native Languages',
  'Ready-Made Websites',
];

export type TemplateCategory =
  | 'business'
  | 'ai-agents'
  | 'startup'
  | 'saas'
  | 'ecommerce'
  | 'portfolio'
  | 'landing'
  | 'dashboard'
  | 'utility'
  | 'plain'
  | 'react'
  | 'vue'
  | 'nextjs';

export interface TemplateCategoryInfo {
  id: TemplateCategory;
  name: string;
  icon: string;
  description: string;
  color: string;
}

export type TemplateFramework =
  | 'vanilla'
  | 'typescript'
  | 'react'
  | 'react-vite'
  | 'vue'
  | 'vue-vite'
  | 'nextjs'
  | 'astro'
  | 'angular'
  | 'svelte'
  | 'sveltekit'
  | 'express'
  | 'node-cli';

export type TemplateSupportStatus =
  | 'ready'
  | 'experimental'
  | 'client_simulated'
  | 'planned_phase_1e'
  | 'planned_phase_1f'
  | 'deprecated';

export type TemplateVerificationStatus =
  | 'verified'
  | 'experimental'
  | 'cli-only'
  | 'simulated'
  | 'unsupported'
  | 'planned';

export type TemplateRuntimeType =
  | 'webcontainer'
  | 'client-simulated'
  | 'planned';

export type TemplateKind = 'starter' | 'website';

export type TemplateIconKey =
  | 'react'
  | 'vue'
  | 'html'
  | 'blank'
  | 'empty'
  | 'nextjs'
  | 'astro'
  | 'angular'
  | 'node'
  | 'globe'
  | 'layout'
  | 'bot'
  | 'rocket'
  | 'briefcase'
  | 'shopping-bag'
  | 'bar-chart'
  | 'wrench'
  | 'palette'
  | 'book';

export interface TemplateStartupConfig {
  requiresInstall: boolean;
  requiresBuildStep: boolean;
  devCommand: string | null;
  buildCommand: string | null;
  defaultPort: number | null;
  executionKind: 'dev-server' | 'static-preview' | 'cli-only' | 'empty' | 'planned';
  autoInstall: boolean;
  autoStart: boolean;
}

export type TemplatePayload =
  | { html: string; css: string; javascript: string }
  | { files: { path: string; content: string }[] };

export interface CodeTemplate {
  id: string;
  name: string;
  description: string;
  category: TemplateCategory | 'plain' | 'react' | 'vue' | 'nextjs';
  subcategory?: string;
  tags: string[];
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  features?: string[];
  projectType: 'plain' | 'react' | 'vue' | 'nextjs';
  previewImage?: string;
  author?: string;
}

export interface UnifiedTemplateDescriptor {
  id: string;
  aliases?: string[];
  name: string;
  title: string;
  description: string;
  kind: TemplateKind;
  framework: TemplateFramework;
  language: string;
  languageVariant: string;
  variants?: string[];
  /** Legacy domain category key (used by TemplateSelectorModal & enhancedTemplateService) */
  category: string;
  /** Multi-category membership in the Phase 12 taxonomy */
  categories: UnifiedTemplateCategory[];
  /** Optional Ready-Made Website domain category */
  websiteCategory?: TemplateCategory;
  subcategory?: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  features?: string[];
  author?: string;
  supportStatus: TemplateSupportStatus;
  verificationStatus: TemplateVerificationStatus;
  runtimeType: TemplateRuntimeType;
  projectType: ProjectType; // Strictly 'plain' | 'react' | 'vue' for ProjectRecord compatibility
  legacyProjectType?: 'plain' | 'react' | 'vue' | 'nextjs';
  recommendedEditor: 'plain' | 'vscode';
  packageManager: 'npm' | 'pnpm' | 'yarn';
  entry: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  startupConfig: TemplateStartupConfig;
  assets?: string[];
  targetMilestone?: string;
  icon: string;
  iconKey: TemplateIconKey;
  badge?: string;
  tags: string[];
  isOfficial: boolean;
  requiresBuildStep: boolean;
  runtimeNotes: string;
  featured?: boolean;
  legacy?: boolean;
  custom?: boolean;
}

export type TemplateLoader = () => Promise<TemplatePayload> | TemplatePayload;

export interface TemplateRegistryEntry {
  descriptor: UnifiedTemplateDescriptor;
  loader: TemplateLoader;
}

export interface TemplateCompatibilityInfo {
  compatible: boolean;
  verificationStatus: TemplateVerificationStatus;
  reason?: string;
  recommendedEditor: 'plain' | 'vscode';
  requiresSandbox?: boolean;
  requiresInstall: boolean;
  autoInstall: boolean;
  autoStart: boolean;
  runtimeNote?: string;
}

export interface TemplateRegistryValidationIssue {
  templateId: string;
  field: string;
  message: string;
}

export interface TemplateRegistryValidationResult {
  valid: boolean;
  issues: TemplateRegistryValidationIssue[];
}

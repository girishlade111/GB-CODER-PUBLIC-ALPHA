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
  | 'vite'
  | 'react'
  | 'react-vite'
  | 'vue'
  | 'vue-vite'
  | 'nextjs'
  | 'astro'
  | 'gatsby'
  | 'angular'
  | 'preact'
  | 'lit'
  | 'svelte'
  | 'sveltekit'
  | 'nuxt'
  | 'remix'
  | 'quasar'
  | 'webcontainer-api'
  | 'eleventy'
  | 'docusaurus'
  | 'slidev'
  | 'astro-starlight'
  | 'vitepress'
  | 'ladle'
  | 'tresjs'
  | 'remotion'
  | 'gsap'
  | 'nativescript'
  | 'nativescript-visionos'
  | 'python'
  | 'php'
  | 'wordpress'
  | 'ruby'
  | 'jq'
  | 'qwik'
  | 'solid'
  | 'ember'
  | 'effector'
  | 'bootstrap'
  | 'express'
  | 'fastify'
  | 'hono'
  | 'nestjs'
  | 'koa'
  | 'egg'
  | 'feathers'
  | 'graphql'
  | 'json-server'
  | 'json-graphql-server'
  | 'h3'
  | 'nitro'
  | 'node-cli'
  | 'node-server'
  | 'vitest'
  | 'webpack'
  | 'rxjs'
  | 'micropython'
  | 'quickjs'
  | 'lua'
  | 'webr'
  | 'prolog'
  | 'wasi'
  | 'sqlite'
  | 'pglite'
  | 'duckdb'
  | 'assemblyscript'
  | 'wat'
  | 'c'
  | 'cpp';

export type TemplateSupportStatus =
  | 'ready'
  | 'experimental'
  | 'client_simulated'
  | 'native_only'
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
  | 'wasm-sandbox'
  | 'client-simulated'
  | 'native-toolchain'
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
  | 'nuxt'
  | 'remix'
  | 'sveltekit'
  | 'quasar'
  | 'webcontainer'
  | 'eleventy'
  | 'docusaurus'
  | 'slidev'
  | 'starlight'
  | 'vitepress'
  | 'ladle'
  | 'tresjs'
  | 'remotion'
  | 'gsap'
  | 'nativescript'
  | 'visionos'
  | 'python'
  | 'php'
  | 'wordpress'
  | 'ruby'
  | 'jq'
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
  | 'book'
  | 'atom'
  | 'layers'
  | 'blocks'
  | 'terminal'
  | 'server'
  | 'database'
  | 'webhook'
  | 'zap'
  | 'file-code';

export interface TemplateStartupConfig {
  requiresInstall: boolean;
  requiresBuildStep: boolean;
  devCommand: string | null;
  buildCommand: string | null;
  testCommand?: string | null;
  defaultPort: number | null;
  executionKind:
    | 'dev-server'
    | 'web-server'
    | 'static-preview'
    | 'test-runner'
    | 'cli-only'
    | 'empty'
    | 'planned'
    | 'unsupported';
  autoInstall: boolean;
  autoStart: boolean;
}

export type TemplateSourceKind = 'bundled' | 'remote' | 'custom';

export interface RemoteTemplateArtifactMetadata {
  version: string;
  commitSha?: string;
  archivePath: string;
  manifestPath?: string;
  sha256: string;
  archiveSize: number;
  uncompressedSize?: number;
  fileCount?: number;
  catalogUrl?: string;
  cdnBaseUrl?: string;
  /**
   * True ONLY when (id, version, sha256, archiveSize) matches the app-controlled
   * pinnedRemoteManifest. Remote catalog self-declarations cannot set this true.
   */
  trustVerifiedByPinnedManifest: boolean;
}

export interface RemoteLoadProgress {
  templateId: string;
  stage: 'checking-cache' | 'downloading' | 'verifying' | 'extracting' | 'cached' | 'ready';
  message: string;
  loadedBytes?: number;
  totalBytes?: number;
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
  variantGroup?: string;
  source?: TemplateSourceKind;
  remoteMetadata?: RemoteTemplateArtifactMetadata;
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

export interface TemplateLoaderOptions {
  signal?: AbortSignal;
  onProgress?: (event: RemoteLoadProgress) => void;
  bypassCache?: boolean;
}

export type TemplateLoader = (
  options?: TemplateLoaderOptions,
) => Promise<TemplatePayload> | TemplatePayload;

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

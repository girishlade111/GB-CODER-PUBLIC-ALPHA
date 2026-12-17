import React from 'react';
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
import type {
  TemplateIconKey,
  TemplateRuntimeType,
  TemplateSourceKind,
  TemplateStartupConfig,
  TemplateVerificationStatus,
  UnifiedTemplateCategory,
} from '../../services/templates/templateTypes';

export type StarterCategory = Exclude<UnifiedTemplateCategory, 'Ready-Made Websites'>;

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
  runtimeType?: TemplateRuntimeType;
  executionKind: TemplateStartupConfig['executionKind'];
  trustVerifiedByPinnedManifest: boolean;
  /** Legacy scaffold key preserved for test IDs and backwards compatibility */
  builtinTemplate?: 'starter' | 'blank' | 'empty' | 'react' | 'vue';
  /** Authoritative registry key resolved via unifiedTemplateRegistry */
  unifiedTemplateId: string;
  iconKey: TemplateIconKey;
  tags: string[];
}

export interface WebsiteTemplateShortcut {
  id: string;
  name: string;
  categoryLabel: string;
  projectType: 'plain' | 'react' | 'vue' | 'nextjs';
  description: string;
}

/**
 * Lightweight precomputed shortcuts for Dashboard Home first paint so Home
 * renders zero-spinner cards without dragging all 150 template descriptors
 * and SHA-256 manifest data into the critical initial JS payload.
 */
export const POPULAR_STARTER_SHORTCUTS: readonly FrameworkStarterSpec[] = [
  {
    id: 'react',
    name: 'React (Vite)',
    framework: 'react-vite',
    language: 'JavaScript',
    languageVariant: 'JavaScript + JSX',
    description: 'Vite-ready React workspace with instant component preview.',
    categories: ['Popular', 'Frontend'],
    compatibility: 'ready',
    verificationStatus: 'verified',
    compatibilityLabel: 'Ready · WebContainer & Preview',
    runtimeNotes: 'Runs immediately in VS Code IDE with live bundler preview.',
    projectType: 'react',
    source: 'bundled',
    runtimeType: 'webcontainer',
    executionKind: 'dev-server',
    trustVerifiedByPinnedManifest: true,
    builtinTemplate: 'react',
    unifiedTemplateId: 'react',
    iconKey: 'react',
    tags: ['react', 'vite', 'jsx', 'starter'],
  },
  {
    id: 'vue',
    name: 'Vue (Vite)',
    framework: 'vue-vite',
    language: 'JavaScript',
    languageVariant: 'JavaScript + SFC',
    description: 'Vue 3 Single File Component starter with reactive state.',
    categories: ['Popular', 'Frontend'],
    compatibility: 'ready',
    verificationStatus: 'verified',
    compatibilityLabel: 'Ready · WebContainer & Preview',
    runtimeNotes: 'Compiles .vue single-file components directly in the IDE.',
    projectType: 'vue',
    source: 'bundled',
    runtimeType: 'webcontainer',
    executionKind: 'dev-server',
    trustVerifiedByPinnedManifest: true,
    builtinTemplate: 'vue',
    unifiedTemplateId: 'vue',
    iconKey: 'vue',
    tags: ['vue', 'vite', 'sfc', 'starter'],
  },
  {
    id: 'starter',
    name: 'HTML / CSS / JS',
    framework: 'vanilla',
    language: 'HTML/CSS/JS',
    languageVariant: 'HTML5 · CSS3 · ES2022',
    description: 'Responsive static starter with live browser preview and console.',
    categories: ['Popular', 'Vanilla'],
    compatibility: 'ready',
    verificationStatus: 'verified',
    compatibilityLabel: 'Ready · Instant Preview',
    runtimeNotes: 'Zero install overhead; opens directly in VS Code IDE.',
    projectType: 'plain',
    source: 'bundled',
    runtimeType: 'webcontainer',
    executionKind: 'static-preview',
    trustVerifiedByPinnedManifest: true,
    builtinTemplate: 'starter',
    unifiedTemplateId: 'starter',
    iconKey: 'html',
    tags: ['html', 'css', 'javascript', 'vanilla', 'starter'],
  },
  {
    id: 'express-starter',
    name: 'Express.js (JavaScript)',
    framework: 'express',
    language: 'JavaScript',
    languageVariant: 'Node.js ESM',
    description: 'Modular Express 4 REST API with CORS, JSON routes, in-memory data, and interactive API docs.',
    categories: ['Popular', 'Backend'],
    compatibility: 'ready',
    verificationStatus: 'verified',
    compatibilityLabel: 'Verified · Web Server',
    runtimeNotes: 'Verified in browser WebContainer: runs Express 4 HTTP server on port 3000 with live API explorer.',
    projectType: 'plain',
    source: 'remote',
    runtimeType: 'webcontainer',
    executionKind: 'web-server',
    trustVerifiedByPinnedManifest: true,
    unifiedTemplateId: 'express-starter',
    iconKey: 'server',
    tags: ['express', 'expressjs', 'rest', 'api', 'node', 'javascript', 'backend'],
  },
  {
    id: 'h3-ts',
    name: 'H3 (TypeScript)',
    framework: 'h3',
    language: 'TypeScript',
    languageVariant: 'TypeScript + UnJS H3',
    description: 'Minimal high-performance UnJS H3 HTTP server with typed router, event handlers, and Node HTTP adapter.',
    categories: ['Popular', 'Backend'],
    compatibility: 'ready',
    verificationStatus: 'verified',
    compatibilityLabel: 'Verified · Web Server',
    runtimeNotes: 'Verified in browser WebContainer: runs UnJS H3 v1 + Node HTTP adapter with tsx watch on port 3000.',
    projectType: 'plain',
    source: 'remote',
    runtimeType: 'webcontainer',
    executionKind: 'web-server',
    trustVerifiedByPinnedManifest: true,
    unifiedTemplateId: 'h3-ts',
    iconKey: 'zap',
    tags: ['h3', 'unjs', 'http', 'api', 'typescript', 'backend'],
  },
  {
    id: 'nestjs-ts',
    name: 'NestJS (TypeScript)',
    framework: 'nestjs',
    language: 'TypeScript',
    languageVariant: 'TypeScript + Decorators',
    description: 'Structured NestJS 10 backend with dependency injection, controllers, services, and TypeScript compilation.',
    categories: ['Popular', 'Backend'],
    compatibility: 'ready',
    verificationStatus: 'verified',
    compatibilityLabel: 'Verified · Web Server',
    runtimeNotes: 'Verified in browser WebContainer: compiles TypeScript with decorator metadata (tsc) and boots NestJS Express adapter on port 3000.',
    projectType: 'plain',
    source: 'remote',
    runtimeType: 'webcontainer',
    executionKind: 'web-server',
    trustVerifiedByPinnedManifest: true,
    unifiedTemplateId: 'nestjs-ts',
    iconKey: 'server',
    tags: ['nestjs', 'nest', 'typescript', 'decorators', 'di', 'api', 'backend'],
  },
];

export const FEATURED_WEBSITE_SHORTCUTS: readonly WebsiteTemplateShortcut[] = [
  {
    id: 'ai-chatbot',
    name: 'AI Chatbot',
    categoryLabel: 'AI Agents',
    projectType: 'plain',
    description: 'Enterprise AI chat interface: conversation sidebar, simulated streaming replies, custom markdown renderer, code blocks and a script-response engine.',
  },
  {
    id: 'startup-landing',
    name: 'Startup Landing Page',
    categoryLabel: 'Startup',
    projectType: 'plain',
    description: 'Full startup launch page: kinetic hero, logo marquee, interactive product tabs, testimonial slider, pricing preview and FAQ accordion.',
  },
  {
    id: 'saas-dashboard',
    name: 'SaaS Dashboard',
    categoryLabel: 'SaaS',
    projectType: 'plain',
    description: 'Complete admin dashboard: collapsible sidebar, 4 KPI cards with sparklines, hand-built SVG area/bar/donut charts with hover tooltips and a sortable table.',
  },
  {
    id: 'portfolio-developer',
    name: 'Developer Portfolio',
    categoryLabel: 'Portfolio',
    projectType: 'plain',
    description: 'Engineer portfolio: terminal typing hero, animated skill meters, 6 case-study modals, expandable timeline and a seeded GitHub contribution heatmap.',
  },
  {
    id: 'react-saas-platform',
    name: 'Nexus AI Enterprise Platform',
    categoryLabel: 'React',
    projectType: 'react',
    description: 'Enterprise AI orchestration & workspace: interactive prompt playground, model switcher, live KPI cards with SVG sparklines, workflow pipelines, and audit log.',
  },
  {
    id: 'vue-cloud-dashboard',
    name: 'CloudPulse DevOps Console',
    categoryLabel: 'Vue',
    projectType: 'vue',
    description: 'Enterprise serverless & container monitoring dashboard built with Vue 3 Composition API: real-time server health matrix, live SVG metric gauges, CI/CD pipeline visualizer, and log stream viewer.',
  },
];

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

import React from 'react';
import {
  Atom,
  Blocks,
  BookOpen,
  Code2,
  Cpu,
  FileCode2,
  FilePlus2,
  Globe,
  Layers,
  Shapes,
  Terminal,
  Triangle,
} from 'lucide-react';
import type { ProjectType } from '../../types/files';

export type StarterCategory =
  | 'Popular'
  | 'Frontend'
  | 'Backend'
  | 'Fullstack'
  | 'Docs/Blogs/Slides'
  | 'Creative'
  | 'Mobile/VR'
  | 'Vanilla'
  | 'Native Languages';

export const ALL_STARTER_CATEGORIES: readonly StarterCategory[] = [
  'Popular',
  'Frontend',
  'Backend',
  'Fullstack',
  'Docs/Blogs/Slides',
  'Creative',
  'Mobile/VR',
  'Vanilla',
  'Native Languages',
];

export type StarterCompatibility = 'ready' | 'experimental';

export interface FrameworkStarterSpec {
  id: string;
  name: string;
  framework: string;
  languageVariant: string;
  description: string;
  categories: StarterCategory[];
  compatibility: StarterCompatibility;
  compatibilityLabel: string;
  runtimeNotes: string;
  projectType: ProjectType;
  /** Built-in scaffold key used by App.handleCreateProject */
  builtinTemplate?: 'starter' | 'blank' | 'empty' | 'react' | 'vue';
  /** Registry key resolved via unifiedTemplateRegistry.generateTemplateFiles */
  unifiedTemplateId?: string;
  iconKey:
    | 'react'
    | 'vue'
    | 'html'
    | 'blank'
    | 'empty'
    | 'nextjs'
    | 'astro'
    | 'angular'
    | 'node';
}

export const FRAMEWORK_STARTERS: FrameworkStarterSpec[] = [
  {
    id: 'react',
    name: 'React (Vite)',
    framework: 'React 18',
    languageVariant: 'JavaScript + JSX',
    description: 'Vite-ready React workspace with instant component preview.',
    categories: ['Popular', 'Frontend'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · WebContainer & Preview',
    runtimeNotes: 'Runs immediately in VS Code IDE with live bundler preview.',
    projectType: 'react',
    builtinTemplate: 'react',
    iconKey: 'react',
  },
  {
    id: 'vue',
    name: 'Vue (Vite)',
    framework: 'Vue 3',
    languageVariant: 'JavaScript + SFC',
    description: 'Vue 3 Single File Component starter with reactive state.',
    categories: ['Popular', 'Frontend'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · WebContainer & Preview',
    runtimeNotes: 'Compiles .vue single-file components directly in the IDE.',
    projectType: 'vue',
    builtinTemplate: 'vue',
    iconKey: 'vue',
  },
  {
    id: 'starter',
    name: 'HTML / CSS / JS',
    framework: 'Vanilla Web',
    languageVariant: 'HTML5 · CSS3 · ES2022',
    description: 'Responsive static starter with live browser preview and console.',
    categories: ['Popular', 'Vanilla'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · Instant Preview',
    runtimeNotes: 'Zero install overhead; opens directly in VS Code IDE.',
    projectType: 'plain',
    builtinTemplate: 'starter',
    iconKey: 'html',
  },
  {
    id: 'nextjs-genuine-starter',
    name: 'Next.js 16 App Router',
    framework: 'Next.js',
    languageVariant: 'TypeScript',
    description: 'App Router starter running Node SSR inside WebContainer.',
    categories: ['Popular', 'Fullstack'],
    compatibility: 'experimental',
    compatibilityLabel: 'Experimental · Node SSR',
    runtimeNotes: 'Uses Webpack and WASM SWC in WebContainer; requires npm install.',
    projectType: 'react',
    unifiedTemplateId: 'nextjs-genuine-starter',
    iconKey: 'nextjs',
  },
  {
    id: 'astro-starter',
    name: 'Astro Islands',
    framework: 'Astro 5',
    languageVariant: 'Astro + TypeScript',
    description: 'Content-first islands architecture with zero-JS defaults.',
    categories: ['Popular', 'Frontend', 'Docs/Blogs/Slides'],
    compatibility: 'experimental',
    compatibilityLabel: 'Experimental · WebContainer',
    runtimeNotes: 'Runs Astro dev server inside WebContainer on port 4321.',
    projectType: 'plain',
    unifiedTemplateId: 'astro-starter',
    iconKey: 'astro',
  },
  {
    id: 'angular-starter',
    name: 'Angular Standalone',
    framework: 'Angular 22',
    languageVariant: 'TypeScript',
    description: 'Standalone components with reactive signals and zoneless support.',
    categories: ['Frontend'],
    compatibility: 'experimental',
    compatibilityLabel: 'Experimental · WebContainer',
    runtimeNotes: 'Runs Angular CLI inside WebContainer on port 4200.',
    projectType: 'plain',
    unifiedTemplateId: 'angular-starter',
    iconKey: 'angular',
  },
  {
    id: 'node-cli-starter',
    name: 'Node.js CLI Tool',
    framework: 'Node.js',
    languageVariant: 'JavaScript',
    description: 'Executable Node.js CLI script for WebContainer terminal.',
    categories: ['Backend'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · Terminal Runtime',
    runtimeNotes: 'Execute with `node bin/cli.js` in the IDE terminal.',
    projectType: 'plain',
    unifiedTemplateId: 'node-cli-starter',
    iconKey: 'node',
  },
  {
    id: 'hello-world',
    name: 'Hello World',
    framework: 'Vanilla Web',
    languageVariant: 'HTML · CSS · JS',
    description: 'Minimal three-file static web page with centered layout.',
    categories: ['Vanilla'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · Instant Preview',
    runtimeNotes: 'Zero install overhead; runs directly in live preview.',
    projectType: 'plain',
    unifiedTemplateId: 'hello-world',
    iconKey: 'html',
  },
  {
    id: 'blank',
    name: 'Blank Canvas',
    framework: 'Vanilla Web',
    languageVariant: 'HTML · CSS · JS',
    description: 'Empty HTML, CSS, and JavaScript buffers ready to write.',
    categories: ['Vanilla'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · Instant Preview',
    runtimeNotes: 'Minimal starter scaffold with clean files.',
    projectType: 'plain',
    builtinTemplate: 'blank',
    iconKey: 'blank',
  },
  {
    id: 'empty',
    name: 'Empty Workspace',
    framework: 'Multi-file',
    languageVariant: 'Custom',
    description: 'Zero files. Create, import, or scaffold only what you need.',
    categories: ['Vanilla'],
    compatibility: 'ready',
    compatibilityLabel: 'Ready · VS Code IDE',
    runtimeNotes: 'Starts an empty project workspace in the IDE.',
    projectType: 'plain',
    builtinTemplate: 'empty',
    iconKey: 'empty',
  },
];

/**
 * Returns only categories that currently contain at least one genuinely available starter.
 * Empty categories remain hidden until their runtimes are implemented.
 */
export const getAvailableStarterCategories = (): StarterCategory[] =>
  ALL_STARTER_CATEGORIES.filter((cat) =>
    FRAMEWORK_STARTERS.some((starter) => starter.categories.includes(cat)),
  );

export interface WebsiteTemplateShortcut {
  id: string;
  name: string;
  categoryLabel: string;
  projectType: 'plain' | 'react' | 'vue' | 'nextjs';
  description: string;
}

export const FEATURED_WEBSITE_TEMPLATES: WebsiteTemplateShortcut[] = [
  {
    id: 'saas-dashboard',
    name: 'SaaS Operations Dashboard',
    categoryLabel: 'SaaS',
    projectType: 'plain',
    description: 'Responsive analytics layout with KPI cards and workspace tables.',
  },
  {
    id: 'ai-chatbot',
    name: 'AI Assistant Interface',
    categoryLabel: 'AI Agents',
    projectType: 'plain',
    description: 'Conversational prompt UI with message history and quick actions.',
  },
  {
    id: 'react-saas-platform',
    name: 'React SaaS Platform',
    categoryLabel: 'React',
    projectType: 'react',
    description: 'Multi-file React workspace with billing views and team controls.',
  },
  {
    id: 'vue-cloud-dashboard',
    name: 'Vue Cloud Operations',
    categoryLabel: 'Vue',
    projectType: 'vue',
    description: 'Vue 3 Composition API console with resource status panels.',
  },
  {
    id: 'startup-landing',
    name: 'Startup Product Launch',
    categoryLabel: 'Startup',
    projectType: 'plain',
    description: 'Conversion-focused product landing page with feature sections.',
  },
  {
    id: 'portfolio-developer',
    name: 'Developer Portfolio',
    categoryLabel: 'Portfolio',
    projectType: 'plain',
    description: 'Clean engineering portfolio with project showcase and bio.',
  },
];

export const renderStarterIcon = (
  iconKey: FrameworkStarterSpec['iconKey'],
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

export { Code2, Cpu };

/**
 * Project and framework type detection.
 *
 * Pure and synchronous: analyzes manifests, paths, configurations, and dependencies
 * to produce deterministic, evidence-based framework recognition without executing
 * imported code or performing network requests.
 */
import { ProjectType } from '../../types/files';
import { auditNextJsSecurity } from '../security/nextjsSecurityAudit';

export type DetectedProjectKind = 'simple' | 'react' | 'vue' | 'fullstack';

export type FrameworkId =
  | 'vanilla'
  | 'typescript'
  | 'vite'
  | 'react'
  | 'react-vite'
  | 'vue'
  | 'vue-vite'
  | 'preact'
  | 'solid'
  | 'nextjs'
  | 'astro'
  | 'gatsby'
  | 'angular'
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
  | 'nativescript'
  | 'nativescript-visionos'
  | 'python'
  | 'php'
  | 'wordpress'
  | 'ruby'
  | 'jq'
  | 'express'
  | 'fastify'
  | 'nestjs'
  | 'hono'
  | 'koa'
  | 'node-cli'
  | 'unknown';

export type FrameworkRuntimeSupport =
  | 'verified'         // Vanilla, React+Vite, Vue+Vite, Node-CLI
  | 'experimental'     // Svelte, SvelteKit, Express
  | 'not_implemented' // Genuine Next.js (Phase 1E), Astro (Phase 1F), Angular (Phase 1F)
  | 'unsupported'      // Non-JS backend / Docker
  | 'unverified';      // Unrecognized or missing manifest

export interface FrameworkCapabilities {
  supportsSSR: boolean;
  supportsAPI: boolean;
  supportsHMR: boolean;
  requiresBuildStep: boolean;
  recommendedEditor: 'plain' | 'vscode';
  defaultPort: number;
}

/** A single piece of evidence, shown to the user in the override dialog. */
export interface DetectionSignal {
  label: string;
  detail: string;
}

export interface FrameworkDetectionResult {
  primaryFramework: FrameworkId;
  displayName: string;
  technologies: string[];
  confidence: 'high' | 'medium' | 'low';
  evidence: DetectionSignal[];
  configFiles: string[];
  manifestPath?: string | null;
  workspaceRoot?: string | null;
  packageManager: 'npm' | 'pnpm' | 'yarn';
  runtimeSupport: FrameworkRuntimeSupport;
  detectedScripts: Record<string, string>;
  routerType?: 'app-router' | 'pages-router' | 'none';
  warnings: string[];
  conflicts: string[];
  entry?: string;
  projectType: ProjectType;
  requiresAdvancedMode: boolean;
}

export interface DetectionResult {
  kind: DetectedProjectKind;
  /** Rough certainty, used to decide how loudly to offer the override. */
  confidence: 'high' | 'medium' | 'low';
  signals: DetectionSignal[];
  /** Best guess at the entry file to open once imported. */
  entry?: string;
  /**
   * True for full-stack projects, which need the editor mode that does not exist
   * yet. Detection flags them; nothing tries to open them.
   */
  requiresAdvancedMode: boolean;
  framework?: FrameworkDetectionResult;
}

/** One manifest entry. `content` is only needed for files that carry signal. */
export interface ManifestEntry {
  path: string;
  content?: string;
}

/**
 * Dependencies that mean a server is part of the project.
 */
const BACKEND_DEPENDENCIES = [
  'express',
  'fastify',
  'koa',
  'hono',
  '@hono/node-server',
  'hapi',
  '@hapi/hapi',
  '@nestjs/core',
  '@nestjs/common',
  'nest',
  'egg',
  '@feathersjs/feathers',
  '@feathersjs/koa',
  '@feathersjs/express',
  'h3',
  'nitropack',
  'json-server',
  'json-graphql-server',
  'graphql-yoga',
  'apollo-server',
  '@apollo/server',
  'mongoose',
  'prisma',
  '@prisma/client',
  'sequelize',
  'typeorm',
  'pg',
  'mysql',
  'mysql2',
  'socket.io',
  'ws',
  'passport',
  'jsonwebtoken',
];

/** Files that mean a non-JS backend or a container build is involved. */
const BACKEND_FILE_PATTERNS: { pattern: RegExp; label: string; detail: string }[] = [
  {
    pattern: /(^|\/)requirements\.txt$/i,
    label: 'Python dependencies',
    detail: 'requirements.txt is present, so this project has a Python backend.',
  },
  {
    pattern: /(^|\/)pyproject\.toml$/i,
    label: 'Python project',
    detail: 'pyproject.toml is present, so this project has a Python backend.',
  },
  {
    pattern: /(^|\/)Pipfile$/i,
    label: 'Python dependencies',
    detail: 'A Pipfile is present, so this project has a Python backend.',
  },
  {
    pattern: /(^|\/)Dockerfile$/i,
    label: 'Container build',
    detail: 'A Dockerfile is present, so this project expects a container runtime.',
  },
  {
    pattern: /(^|\/)docker-compose\.ya?ml$/i,
    label: 'Multi-service setup',
    detail: 'docker-compose defines services that cannot run in the browser.',
  },
  {
    pattern: /(^|\/)(go\.mod|Cargo\.toml|composer\.json|Gemfile|pom\.xml|build\.gradle)$/i,
    label: 'Non-JavaScript backend',
    detail: 'A backend manifest for another language is present.',
  },
];

/** Server entry points that sit alongside a client folder. */
const SERVER_FILE_PATTERN =
  /(^|\/)(server|api|backend)(\/|\.)|(^|\/)(server|app|index)\.(js|ts|mjs|cjs)$/i;
const CLIENT_FOLDER_PATTERN = /(^|\/)(client|frontend|web|public|src)\//i;

/** Next.js API routes make an otherwise-React project full-stack. */
const NEXT_API_PATTERN = /(^|\/)(pages|app|src\/pages|src\/app)\/api\//i;

export interface PackageManifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  main?: string;
  packageManager?: string;
  bin?: unknown;
}

/** Parses package.json defensively; a malformed one must not throw. */
export const parsePackageJson = (content: string | undefined): PackageManifest | null => {
  if (!content) return null;
  try {
    const parsed = JSON.parse(content);
    return typeof parsed === 'object' && parsed !== null ? (parsed as PackageManifest) : null;
  } catch {
    return null;
  }
};

const allDependencies = (manifest: PackageManifest | null): Record<string, string> => ({
  ...(manifest?.dependencies ?? {}),
  ...(manifest?.devDependencies ?? {}),
});

const hasExtension = (paths: string[], extensions: string[]): boolean =>
  paths.some((path) => extensions.some((extension) => path.toLowerCase().endsWith(extension)));

export const FRAMEWORK_LABELS: Record<FrameworkId, string> = {
  vanilla: 'Static HTML/CSS/JS',
  typescript: 'TypeScript',
  vite: 'Vite',
  react: 'React',
  'react-vite': 'React + Vite',
  vue: 'Vue',
  'vue-vite': 'Vue + Vite',
  preact: 'Preact',
  solid: 'SolidJS',
  nextjs: 'Next.js',
  astro: 'Astro',
  gatsby: 'Gatsby',
  angular: 'Angular',
  svelte: 'Svelte',
  sveltekit: 'SvelteKit',
  nuxt: 'Nuxt',
  remix: 'Remix / React Router',
  quasar: 'Quasar',
  'webcontainer-api': 'WebContainer API',
  eleventy: 'Eleventy (11ty)',
  docusaurus: 'Docusaurus',
  slidev: 'Slidev',
  'astro-starlight': 'Astro Starlight',
  vitepress: 'VitePress',
  ladle: 'Ladle',
  tresjs: 'TresJS (Vue + Three.js)',
  remotion: 'Remotion (React Video)',
  nativescript: 'NativeScript (Mobile)',
  'nativescript-visionos': 'NativeScript + visionOS',
  python: 'Python (Pyodide WASM)',
  php: 'PHP (WASM)',
  wordpress: 'WordPress Playground',
  ruby: 'Ruby (WASM)',
  jq: 'jq (WASM JSON Processor)',
  express: 'Express / Node.js',
  fastify: 'Fastify',
  nestjs: 'NestJS',
  hono: 'Hono',
  koa: 'Koa',
  'node-cli': 'Node.js CLI',
  unknown: 'Web Project',
};

export const FRAMEWORK_CAPABILITIES: Record<FrameworkId, FrameworkCapabilities> = {
  vanilla: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'plain',
    defaultPort: 3000,
  },
  typescript: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  vite: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  react: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  'react-vite': {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  vue: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  'vue-vite': {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  preact: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  solid: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  nextjs: {
    supportsSSR: true,
    supportsAPI: true,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  astro: {
    supportsSSR: true,
    supportsAPI: true,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 4321,
  },
  gatsby: {
    supportsSSR: true,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 8000,
  },
  angular: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 4200,
  },
  svelte: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  sveltekit: {
    supportsSSR: true,
    supportsAPI: true,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  nuxt: {
    supportsSSR: true,
    supportsAPI: true,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  remix: {
    supportsSSR: true,
    supportsAPI: true,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  quasar: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 9000,
  },
  'webcontainer-api': {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  eleventy: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 8080,
  },
  docusaurus: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  slidev: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3030,
  },
  'astro-starlight': {
    supportsSSR: true,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 4321,
  },
  vitepress: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  ladle: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 61000,
  },
  tresjs: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  remotion: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: true,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 5173,
  },
  nativescript: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  'nativescript-visionos': {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  python: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  php: {
    supportsSSR: true,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  wordpress: {
    supportsSSR: true,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  ruby: {
    supportsSSR: false,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  jq: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 0,
  },
  express: {
    supportsSSR: false,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  fastify: {
    supportsSSR: false,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  nestjs: {
    supportsSSR: false,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: true,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  hono: {
    supportsSSR: false,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  koa: {
    supportsSSR: false,
    supportsAPI: true,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  'node-cli': {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'vscode',
    defaultPort: 3000,
  },
  unknown: {
    supportsSSR: false,
    supportsAPI: false,
    supportsHMR: false,
    requiresBuildStep: false,
    recommendedEditor: 'plain',
    defaultPort: 3000,
  },
};

/**
 * Performs comprehensive, evidence-based framework recognition.
 */
export function detectFramework(entries: ManifestEntry[]): FrameworkDetectionResult {
  const paths = entries.map((e) => e.path.replace(/^\.\//, '').replace(/^\/+/, ''));
  const lowerPaths = paths.map((p) => p.toLowerCase());
  const evidence: DetectionSignal[] = [];
  const configFiles: string[] = [];
  const warnings: string[] = [];
  const conflicts: string[] = [];
  const technologies: string[] = [];

  // 1. Locate manifest(s)
  const rootPackageEntry = entries.find((e) => {
    const clean = e.path.replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
    return clean === 'package.json';
  });

  const allPackageEntries = entries.filter((e) => {
    const clean = e.path.replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
    return clean.endsWith('package.json');
  });

  if (allPackageEntries.length > 1) {
    warnings.push(`Monorepo or nested package.json manifests detected (${allPackageEntries.length} manifests found). GB Coder executes root workspace by default.`);
  }

  if (rootPackageEntry?.content) {
    try {
      const parsed = JSON.parse(rootPackageEntry.content);
      if (!parsed || typeof parsed !== 'object') {
        warnings.push('Failed to parse package.json: content is not a valid JSON object.');
      }
    } catch (err) {
      warnings.push(`Failed to parse package.json: ${(err as Error).message}`);
    }
  }

  const manifest = parsePackageJson(rootPackageEntry?.content);
  const dependencies = allDependencies(manifest);
  const depNames = Object.keys(dependencies);
  const scripts = manifest?.scripts || {};

  // 2. Identify Package Manager
  let packageManager: 'npm' | 'pnpm' | 'yarn' = 'npm';
  if (lowerPaths.includes('pnpm-lock.yaml') || lowerPaths.includes('pnpm-lock.yml')) {
    packageManager = 'pnpm';
  } else if (lowerPaths.includes('yarn.lock')) {
    packageManager = 'yarn';
  } else if (manifest?.packageManager) {
    if (manifest.packageManager.toLowerCase().startsWith('pnpm')) packageManager = 'pnpm';
    else if (manifest.packageManager.toLowerCase().startsWith('yarn')) packageManager = 'yarn';
  }

  // 3. Scan Config Files
  const hasNextConfig = lowerPaths.some((p) => /^next\.config\.(js|mjs|ts)$/i.test(p));
  if (hasNextConfig) configFiles.push('next.config');

  const hasAstroConfig = lowerPaths.some((p) => /^astro\.config\.(mjs|js|ts)$/i.test(p));
  if (hasAstroConfig) configFiles.push('astro.config');

  const hasAngularJson = lowerPaths.includes('angular.json');
  if (hasAngularJson) configFiles.push('angular.json');

  const hasSvelteConfig = lowerPaths.some((p) => /^svelte\.config\.(js|ts|cjs)$/i.test(p));
  if (hasSvelteConfig) configFiles.push('svelte.config');

  const hasNuxtConfig = lowerPaths.some((p) => /^nuxt\.config\.(js|ts|mjs)$/i.test(p));
  if (hasNuxtConfig) configFiles.push('nuxt.config');

  const hasQuasarConfig = lowerPaths.some((p) => /^quasar\.config\.(js|ts|mjs)$/i.test(p));
  if (hasQuasarConfig) configFiles.push('quasar.config');

  const hasViteConfig = lowerPaths.some((p) => /^vite\.config\.(js|ts|mjs)$/i.test(p));
  if (hasViteConfig) configFiles.push('vite.config');

  const hasDocusaurusConfig = lowerPaths.some((p) => /^docusaurus\.config\.(js|ts|mjs)$/i.test(p));
  if (hasDocusaurusConfig) configFiles.push('docusaurus.config');

  const hasVitePressConfig = lowerPaths.some((p) => /(^|\/)\.vitepress\/config\.(js|ts|mjs|mts)$/i.test(p));
  if (hasVitePressConfig) configFiles.push('.vitepress/config');

  const hasEleventyConfig = lowerPaths.some((p) => /^(\.eleventy|eleventy\.config)\.(js|mjs|cjs)$/i.test(p));
  if (hasEleventyConfig) configFiles.push('eleventy.config');

  const hasLadleConfig = lowerPaths.some((p) => /^\.ladle\/config\.(js|mjs|ts)$/i.test(p));
  if (hasLadleConfig) configFiles.push('.ladle/config');

  const hasNativeScriptConfig = lowerPaths.some((p) => /^nativescript\.config\.(ts|js|mjs)$/i.test(p));
  if (hasNativeScriptConfig) configFiles.push('nativescript.config');

  const hasVisionOSResources = lowerPaths.some((p) => /(^|\/)app_resources\/visionos\//i.test(p));
  if (hasVisionOSResources) configFiles.push('App_Resources/visionOS');

  const hasTsConfig = lowerPaths.includes('tsconfig.json');
  if (hasTsConfig) configFiles.push('tsconfig.json');

  const hasGatsbyConfig = lowerPaths.some((p) => /^gatsby-config\.(js|ts|mjs|cjs)$/i.test(p));
  if (hasGatsbyConfig) configFiles.push('gatsby-config');

  const hasReactRouterConfig = lowerPaths.some((p) => /^react-router\.config\.(js|ts|mjs)$/i.test(p));
  if (hasReactRouterConfig) configFiles.push('react-router.config');

  const hasNestCliConfig = lowerPaths.includes('nest-cli.json');
  if (hasNestCliConfig) configFiles.push('nest-cli.json');

  // Multi-manifest monorepo detection
  if (allPackageEntries.length > 1) {
    warnings.push(`Monorepo structure detected (${allPackageEntries.length} manifests). Root workspace prioritized.`);
  }

  // 4. Framework Recognition with Precedence

  // NEXT.JS
  const hasNextDep = depNames.includes('next');
  const hasNextScript = Object.values(scripts).some((s) => /\bnext\s+(dev|build|start)\b/i.test(s));
  const hasAppRouter = lowerPaths.some((p) => /(^|\/)(app|src\/app)\//i.test(p));
  const hasPagesRouter = lowerPaths.some((p) => /(^|\/)(pages|src\/pages)\//i.test(p));

  const isNextJs = hasNextDep || hasNextConfig || (hasNextScript && (hasAppRouter || hasPagesRouter));

  // ASTRO
  const hasAstroDep = depNames.includes('astro');
  const hasAstroFiles = lowerPaths.some((p) => p.endsWith('.astro'));
  const hasAstroScript = Object.values(scripts).some((s) => /\bastro\s+(dev|build|preview)\b/i.test(s));

  const isAstro = hasAstroDep || hasAstroConfig || hasAstroFiles || hasAstroScript;
  const isStarlight = isAstro && depNames.includes('@astrojs/starlight');

  // DOCUSAURUS / VITEPRESS / SLIDEV / ELEVENTY / LADLE
  const isDocusaurus =
    depNames.includes('@docusaurus/core') ||
    depNames.includes('@docusaurus/preset-classic') ||
    hasDocusaurusConfig;
  const isVitePress = depNames.includes('vitepress') || hasVitePressConfig;
  const isSlidev = depNames.includes('@slidev/cli');
  const isEleventy = depNames.includes('@11ty/eleventy') || hasEleventyConfig;
  const isLadle = depNames.includes('@ladle/react') || hasLadleConfig;
  const isTresJs = depNames.includes('@tresjs/core');
  const isRemotion = depNames.includes('remotion') || depNames.includes('@remotion/player');
  const hasGsap = depNames.includes('gsap') || depNames.includes('@gsap/react');

  // NATIVESCRIPT (MOBILE & VISIONOS)
  const hasNativeScriptDep =
    depNames.includes('@nativescript/core') ||
    depNames.includes('@nativescript/angular') ||
    depNames.includes('nativescript-vue') ||
    depNames.includes('@nativescript-community/svelte-native') ||
    depNames.includes('svelte-native') ||
    depNames.includes('react-nativescript') ||
    depNames.includes('@nativescript-community/solid-js') ||
    depNames.includes('@nativescript/visionos');
  const isNativeScript = hasNativeScriptDep || hasNativeScriptConfig;
  const isNativeScriptVisionOS =
    isNativeScript && (depNames.includes('@nativescript/visionos') || hasVisionOSResources);

  // ANGULAR
  const hasAngularDep = depNames.some((d) => d.startsWith('@angular/'));
  const isAngular = hasAngularJson || hasAngularDep;

  // SVELTE / SVELTEKIT
  const hasSvelteKitDep = depNames.includes('@sveltejs/kit');
  const hasSvelteDep = depNames.includes('svelte');
  const hasSvelteFiles = lowerPaths.some((p) => p.endsWith('.svelte'));
  const hasRoutesFolder = lowerPaths.some((p) => /(^|\/)(src\/routes|routes)\//i.test(p));

  const isSvelteKit = hasSvelteKitDep || (hasSvelteConfig && hasRoutesFolder);
  const isSvelte = !isSvelteKit && (hasSvelteDep || hasSvelteFiles);

  // NUXT
  const nuxtVersion = dependencies['nuxt'] || '';
  const hasNuxtDep = depNames.includes('nuxt') || depNames.includes('nuxt3');
  const isNuxt = hasNuxtDep || hasNuxtConfig;
  const isNuxt2Legacy = isNuxt && /^(?:[\^~>=<\s]*2\.|2$)/.test(nuxtVersion.trim());

  // REMIX / REACT ROUTER v7
  const hasRemixDep = depNames.some((d) => d.startsWith('@remix-run/'));
  const hasReactRouterFrameworkDep =
    depNames.includes('@react-router/dev') ||
    depNames.includes('@react-router/node') ||
    depNames.includes('@react-router/serve');
  const isRemix = hasRemixDep || hasReactRouterFrameworkDep || hasReactRouterConfig;

  // GATSBY
  const hasGatsbyDep = depNames.includes('gatsby');
  const isGatsby = hasGatsbyDep || hasGatsbyConfig;

  // PREACT
  const hasPreactDep = depNames.includes('preact') || depNames.includes('@preact/preset-vite');
  const isPreact = hasPreactDep && !isNativeScript;

  // SOLIDJS
  const hasSolidDep =
    depNames.includes('solid-js') ||
    depNames.includes('vite-plugin-solid') ||
    depNames.includes('@solidjs/start');
  const isSolid = hasSolidDep && !isNativeScript;

  // QUASAR
  const hasQuasarDep = depNames.includes('quasar') || depNames.includes('@quasar/app-vite');
  const isQuasar = hasQuasarDep || hasQuasarConfig;

  // WEBCONTAINER API
  const isWebContainerApi = depNames.includes('@webcontainer/api');

  // VUE
  const hasVueDep = depNames.includes('vue');
  const hasVuePlugin = depNames.includes('@vitejs/plugin-vue');
  const hasVueFiles = hasExtension(lowerPaths, ['.vue']);
  const isVueVite =
    (hasVueDep || hasVueFiles) &&
    (hasViteConfig || hasVuePlugin || depNames.includes('vite')) &&
    !isNuxt &&
    !isQuasar &&
    !isVitePress &&
    !isSlidev &&
    !isTresJs;
  const isVue =
    (hasVueDep || hasVueFiles) &&
    !isVueVite &&
    !isNuxt &&
    !isQuasar &&
    !isVitePress &&
    !isSlidev &&
    !isTresJs;

  // REACT
  const hasReactDep = depNames.includes('react');
  const hasReactPlugin = depNames.includes('@vitejs/plugin-react');
  const hasJsx = hasExtension(lowerPaths, ['.jsx', '.tsx']);
  const isReactVite =
    (hasReactDep || hasJsx) &&
    (hasViteConfig || hasReactPlugin || depNames.includes('vite')) &&
    !isNextJs &&
    !isRemix &&
    !isGatsby &&
    !isPreact &&
    !isSolid &&
    !isDocusaurus &&
    !isLadle &&
    !isRemotion;
  const isReact =
    (hasReactDep || hasJsx) &&
    !isReactVite &&
    !isNextJs &&
    !isRemix &&
    !isGatsby &&
    !isPreact &&
    !isSolid &&
    !isDocusaurus &&
    !isLadle &&
    !isRemotion;

  // STANDALONE VITE
  const isStandaloneVite =
    (depNames.includes('vite') || hasViteConfig) &&
    !isNextJs &&
    !isAstro &&
    !isAngular &&
    !isNuxt &&
    !isRemix &&
    !isGatsby &&
    !isQuasar &&
    !isDocusaurus &&
    !isVitePress &&
    !isSlidev &&
    !isEleventy &&
    !isLadle &&
    !isTresJs &&
    !isRemotion &&
    !isSvelte &&
    !isSvelteKit &&
    !isVue &&
    !isVueVite &&
    !isReact &&
    !isReactVite &&
    !isPreact &&
    !isSolid;

  // NODE.JS BACKEND FRAMEWORKS
  const isNestJs = depNames.includes('@nestjs/core') || depNames.includes('@nestjs/common') || hasNestCliConfig;
  const isFastify = depNames.includes('fastify') && !isNestJs;
  const isHono = (depNames.includes('hono') || depNames.includes('@hono/node-server')) && !isNestJs;
  const isKoa = (depNames.includes('koa') || depNames.includes('@koa/router')) && !isNestJs && !isFastify && !isHono;

  // EXPRESS / NODE BACKEND
  const backendDepsFound = BACKEND_DEPENDENCIES.filter((d) => depNames.includes(d));
  const hasNonJsBackend = BACKEND_FILE_PATTERNS.some(({ pattern }) => paths.some((p) => pattern.test(p)));
  const isExpress =
    backendDepsFound.length > 0 &&
    !isNestJs &&
    !isFastify &&
    !isHono &&
    !isKoa &&
    !isNextJs &&
    !isAstro &&
    !isNuxt &&
    !isRemix &&
    !isGatsby &&
    !isQuasar &&
    !isDocusaurus &&
    !isVitePress &&
    !isSlidev &&
    !isEleventy &&
    !isLadle &&
    !isTresJs &&
    !isRemotion &&
    !isReactVite &&
    !isVueVite &&
    !isPreact &&
    !isSolid;

  // TYPESCRIPT
  const isTypeScript =
    (hasTsConfig || hasExtension(lowerPaths, ['.ts'])) &&
    !isNextJs &&
    !isAngular &&
    !isReact &&
    !isReactVite &&
    !isPreact &&
    !isSolid &&
    !isVue &&
    !isVueVite &&
    !isSvelte &&
    !isSvelteKit &&
    !isAstro &&
    !isGatsby &&
    !isNuxt &&
    !isRemix &&
    !isQuasar &&
    !isDocusaurus &&
    !isVitePress &&
    !isSlidev &&
    !isEleventy &&
    !isLadle &&
    !isTresJs &&
    !isRemotion &&
    !isStandaloneVite &&
    !isNestJs &&
    !isFastify &&
    !isHono &&
    !isKoa &&
    !isExpress &&
    !isWebContainerApi;

  // NODE CLI
  const hasBinField = Boolean(manifest?.bin);
  const isNodeCli =
    Boolean(rootPackageEntry) &&
    !isNextJs &&
    !isAstro &&
    !isGatsby &&
    !isAngular &&
    !isNuxt &&
    !isRemix &&
    !isQuasar &&
    !isDocusaurus &&
    !isVitePress &&
    !isSlidev &&
    !isEleventy &&
    !isLadle &&
    !isTresJs &&
    !isRemotion &&
    !isWebContainerApi &&
    !isReact &&
    !isReactVite &&
    !isPreact &&
    !isSolid &&
    !isVue &&
    !isVueVite &&
    !isStandaloneVite &&
    !isNestJs &&
    !isFastify &&
    !isHono &&
    !isKoa &&
    !isExpress &&
    !isTypeScript &&
    (hasBinField || depNames.length > 0);

  // SERVER & CLIENT PATTERNS
  const hasServerFile = paths.some((p) => SERVER_FILE_PATTERN.test(p));
  const hasClientFolder = paths.some((p) => CLIENT_FOLDER_PATTERN.test(p));
  const hasNextApi = paths.some((p) => NEXT_API_PATTERN.test(p));

  if (hasNextApi) {
    evidence.push({
      label: 'Next.js API routes',
      detail: 'Project contains API route files under pages/api or app/api.',
    });
  }
  if (hasServerFile && hasClientFolder) {
    evidence.push({
      label: 'Multi-tier codebase',
      detail: 'Found server entry files alongside client directory structure.',
    });
  }

  // NATIVE LANGUAGES / WASM SANDBOXES (WORDPRESS, PHP, PYTHON, JQ)
  const hasContainerConfig = lowerPaths.some((p) =>
    /(^|\/)(dockerfile|docker-compose\.ya?ml|go\.mod|cargo\.toml|gemfile|pom\.xml|build\.gradle)$/i.test(p),
  );
  const isWordPress =
    !hasContainerConfig &&
    lowerPaths.some(
      (p) =>
        p.startsWith('wp-content/') ||
        p === 'wp-config.php' ||
        p === 'wp-load.php' ||
        p === 'blueprint.json',
    );
  const hasPhpFiles = lowerPaths.some((p) => p.endsWith('.php'));
  const composerEntry = entries.find((e) => (e.path || '').replace(/^\/+/, '').toLowerCase() === 'composer.json');
  const composerText = (composerEntry?.content || '').toLowerCase();
  const hasHeavyPhpFramework =
    composerText.includes('laravel/framework') || composerText.includes('symfony/framework-bundle');
  const isPhpProject = !hasContainerConfig && !isWordPress && hasPhpFiles;

  const isJqProject = !hasContainerConfig && lowerPaths.some((p) => p.endsWith('.jq'));

  const hasRubyFiles = lowerPaths.some(
    (p) => p.endsWith('.rb') || p === 'gemfile' || p.endsWith('/gemfile') || p === 'config.ru',
  );
  const gemfileEntry = entries.find((e) => {
    const clean = (e.path || '').replace(/^\/+/, '').toLowerCase();
    return clean === 'gemfile' || clean.endsWith('/gemfile');
  });
  const gemfileText = (gemfileEntry?.content || '').toLowerCase();
  const hasNativeRubyFramework = /\b(?:rails|hanami|nokogiri|pg|mysql2|sqlite3|puma|unicorn|bootsnap)\b/.test(
    gemfileText,
  );
  const isRubyProject =
    !hasContainerConfig && !isWordPress && !isPhpProject && hasRubyFiles && !rootPackageEntry;

  const hasPythonFiles = lowerPaths.some((p) => p.endsWith('.py'));
  const pyReqEntry = entries.find((e) => {
    const clean = (e.path || '').replace(/^\/+/, '').toLowerCase();
    return clean === 'requirements.txt' || clean === 'pyproject.toml';
  });
  const pyReqText = (pyReqEntry?.content || '').toLowerCase();
  const hasNativePythonServerOrCExt = /\b(django|fastapi|flask|uvicorn|gunicorn|psycopg2|torch|tensorflow|celery|aiohttp)\b/.test(
    pyReqText,
  );
  const isPythonProject =
    !hasContainerConfig && !isWordPress && !isPhpProject && hasPythonFiles && !rootPackageEntry;

  // CONFLICT DETECTION
  if (isNextJs && isAngular) {
    conflicts.push('Conflicting framework evidence: Next.js and Angular indicators detected simultaneously.');
  }
  if (isNextJs && isAstro) {
    conflicts.push('Conflicting framework evidence: Next.js and Astro indicators detected simultaneously.');
  }
  if (isAstro && isAngular) {
    conflicts.push('Conflicting framework evidence: Astro and Angular indicators detected simultaneously.');
  }

  // 5. Apply Explicit Precedence

  let primaryFramework: FrameworkId = 'unknown';
  let displayName = 'Web Project';
  let confidence: 'high' | 'medium' | 'low' = 'low';
  let runtimeSupport: FrameworkRuntimeSupport = 'unverified';
  let routerType: 'app-router' | 'pages-router' | 'none' = 'none';
  let projectType: ProjectType = 'plain';
  let requiresAdvancedMode = false;

  if (isNativeScriptVisionOS) {
    primaryFramework = 'nativescript-visionos';
    displayName = 'NativeScript + visionOS';
    technologies.push('nativescript', 'visionos');
    if (depNames.includes('@nativescript/angular')) technologies.push('angular');
    if (depNames.includes('nativescript-vue')) technologies.push('vue');
    if (depNames.includes('@nativescript-community/svelte-native') || depNames.includes('svelte-native')) {
      technologies.push('svelte');
    }
    if (depNames.includes('react-nativescript')) technologies.push('react');
    if (depNames.includes('@nativescript-community/solid-js')) technologies.push('solid');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts', '.tsx'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'unsupported';
    projectType = depNames.includes('nativescript-vue')
      ? 'vue'
      : depNames.includes('react-nativescript')
        ? 'react'
        : 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'NativeScript + visionOS project',
      detail: hasVisionOSResources
        ? '@nativescript/visionos with App_Resources/visionOS SwiftUI entry'
        : '@nativescript/visionos dependency',
    });
    warnings.push(
      'NativeScript + visionOS requires macOS, Xcode 15.2+, visionOS SDK, Vision Pro Simulator, and NativeScript CLI (`ns run vision --no-hmr`). Opened in VS Code edit-only mode.',
    );
  } else if (isNativeScript) {
    primaryFramework = 'nativescript';
    displayName = 'NativeScript (Mobile)';
    technologies.push('nativescript');
    if (depNames.includes('@nativescript/angular')) technologies.push('angular');
    if (depNames.includes('nativescript-vue')) technologies.push('vue');
    if (depNames.includes('@nativescript-community/svelte-native') || depNames.includes('svelte-native')) {
      technologies.push('svelte');
    }
    if (depNames.includes('react-nativescript')) technologies.push('react');
    if (depNames.includes('@nativescript-community/solid-js')) technologies.push('solid');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts', '.tsx'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'unsupported';
    projectType = depNames.includes('nativescript-vue')
      ? 'vue'
      : depNames.includes('react-nativescript')
        ? 'react'
        : 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'NativeScript Mobile project',
      detail: hasNativeScriptConfig ? 'nativescript.config and @nativescript/core dependencies' : '@nativescript/core mobile dependencies',
    });
    warnings.push(
      'NativeScript Mobile requires local NativeScript CLI (`ns`), Android SDK (JDK + API 23+), or macOS + Xcode for native builds and simulators. Opened in VS Code edit-only mode.',
    );
  } else if (isNextJs) {
    primaryFramework = 'nextjs';
    displayName = 'Next.js';
    technologies.push('nextjs', 'react');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts', '.tsx'])) technologies.push('typescript');
    confidence = hasNextDep && (hasNextConfig || hasAppRouter || hasPagesRouter) ? 'high' : 'medium';
    routerType = hasAppRouter ? 'app-router' : hasPagesRouter ? 'pages-router' : 'none';
    projectType = 'react';
    requiresAdvancedMode = true;

    // Phase 1E.1: Evaluate WebContainer Next.js security and runtime compatibility
    const devScript = scripts['dev'] || '';
    const hasTurbo = devScript.includes('--turbo');
    const hasSwcWasm = depNames.includes('@next/swc-wasm-nodejs');
    const nextVersion = dependencies['next'] || '';

    // Phase 1H.1: Inspect lockfile if present for resolved version
    let resolvedNextVersion: string | undefined;
    const lockEntry = entries.find(
      (e) => e.path === 'package-lock.json' || e.path.endsWith('/package-lock.json')
    );
    if (lockEntry && lockEntry.content) {
      try {
        const lockParsed = JSON.parse(lockEntry.content);
        resolvedNextVersion =
          lockParsed.packages?.['node_modules/next']?.version ||
          lockParsed.dependencies?.['next']?.version;
      } catch {
        // Ignored if lockfile is malformed
      }
    }

    if (nextVersion) {
      const audit = auditNextJsSecurity(nextVersion, resolvedNextVersion);
      if (audit.isVulnerable || audit.hasPotentialVulnerabilities) {
        warnings.push(audit.summary);
      }
    }

    if (hasTurbo) {
      runtimeSupport = 'unsupported';
      warnings.push('Next.js Turbopack (--turbo) is not supported in WebContainers. Use standard "next dev --webpack" with Webpack and @next/swc-wasm-nodejs.');
    } else {
      runtimeSupport = 'experimental'; // Phase 1E.1: Experimental runtime due to browser WebAssembly sandbox memory and execution limits
      evidence.push({
        label: 'Next.js WebContainer Runtime',
        detail: hasSwcWasm
          ? 'Runs in WebContainer in experimental mode using Webpack and bundled @next/swc-wasm-nodejs compiler bindings.'
          : 'Runs in WebContainer in experimental mode using Webpack and WASM SWC fallback.',
      });
      warnings.push('Next.js in browser WebContainers is experimental. Large dependency trees may cause high memory usage or long install times in the browser sandbox.');
    }

    evidence.push({
      label: 'Next.js framework',
      detail: hasNextDep
        ? `next dependency (${dependencies['next'] || 'detected'})`
        : 'Next.js configuration and router structure',
    });
  } else if (isStarlight) {
    primaryFramework = 'astro-starlight';
    displayName = 'Astro Starlight';
    technologies.push('astro', 'starlight', 'mdx');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Astro Starlight framework',
      detail: '@astrojs/starlight documentation integration',
    });
  } else if (isAstro) {
    primaryFramework = 'astro';
    displayName = 'Astro';
    technologies.push('astro');
    if (hasReactDep) technologies.push('react');
    if (hasVueDep) technologies.push('vue');
    if (hasSvelteDep) technologies.push('svelte');
    confidence = hasAstroConfig || (hasAstroDep && hasAstroFiles) ? 'high' : 'medium';
    runtimeSupport = 'experimental'; // Phase 1F
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Astro framework',
      detail: hasAstroDep
        ? `astro dependency (${dependencies['astro'] || 'detected'})`
        : 'Astro configuration (.astro files)',
    });
    warnings.push(
      'Astro project detected. Astro server execution is supported in experimental mode in WebContainer IDE (port 4321). Node.js >=22.23.4 engine constraint on Astro 7+ requires Astro 5.x or --ignore-engines.'
    );
  } else if (isAngular) {
    primaryFramework = 'angular';
    displayName = 'Angular';
    technologies.push('angular', 'typescript');
    confidence = hasAngularJson ? 'high' : 'medium';
    runtimeSupport = 'experimental'; // Phase 1F
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Angular framework',
      detail: hasAngularJson ? 'angular.json workspace configuration' : 'Angular core dependencies',
    });
    warnings.push(
      'Angular project detected. Angular CLI runtime build is supported in experimental mode in WebContainer IDE (port 4200). Esbuild builder may require Webpack browser target.'
    );
  } else if (isNuxt) {
    primaryFramework = 'nuxt';
    displayName = isNuxt2Legacy ? 'Nuxt 2 (Legacy)' : 'Nuxt';
    technologies.push('nuxt', 'vue');
    if (hasTsConfig) technologies.push('typescript');
    confidence = hasNuxtDep || hasNuxtConfig ? 'high' : 'medium';
    runtimeSupport = isNuxt2Legacy ? 'unsupported' : 'experimental';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: isNuxt2Legacy ? 'Legacy Nuxt 2 framework' : 'Nuxt framework',
      detail: hasNuxtDep ? `nuxt dependency (${nuxtVersion || 'detected'})` : 'nuxt.config configuration',
    });
    if (isNuxt2Legacy) {
      warnings.push(
        'Nuxt 2 reached End-of-Life (June 2024) and relies on Webpack 4 / legacy Node tooling incompatible with WebContainer Node v22. Opened in edit-only mode.',
      );
    }
  } else if (isRemix) {
    primaryFramework = 'remix';
    displayName = hasReactRouterFrameworkDep || hasReactRouterConfig ? 'React Router / Remix' : 'Remix';
    technologies.push(hasReactRouterFrameworkDep || hasReactRouterConfig ? 'react-router' : 'remix', 'react', 'vite');
    if (hasTsConfig) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: hasReactRouterFrameworkDep || hasReactRouterConfig ? 'React Router framework' : 'Remix framework',
      detail: hasReactRouterFrameworkDep || hasReactRouterConfig
        ? '@react-router/* framework mode with Vite SSR'
        : '@remix-run/* dependencies with Vite SSR',
    });
  } else if (isGatsby) {
    primaryFramework = 'gatsby';
    displayName = 'Gatsby';
    technologies.push('gatsby', 'react');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts', '.tsx'])) technologies.push('typescript');
    confidence = hasGatsbyDep || hasGatsbyConfig ? 'high' : 'medium';
    const hasNativeGatsbyDeps = depNames.some((d) =>
      ['sharp', 'lmdb', 'gatsby-plugin-sharp', 'gatsby-transformer-sharp'].includes(d),
    );
    runtimeSupport = hasNativeGatsbyDeps ? 'unsupported' : 'experimental';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Gatsby framework',
      detail: hasGatsbyConfig ? 'gatsby-config configuration' : `gatsby dependency (${dependencies['gatsby'] || 'detected'})`,
    });
    warnings.push(
      hasNativeGatsbyDeps
        ? 'Gatsby project uses native C++/binary dependencies (sharp/lmdb/gatsby-plugin-sharp) unsupported in browser WebContainer. Use plain SSG/React+Vite or run Gatsby locally.'
        : 'Gatsby support in browser WebContainer is experimental and limited by LMDB/Sharp native addon constraints; static builds without sharp plugins work best.',
    );
  } else if (isQuasar) {
    primaryFramework = 'quasar';
    displayName = 'Quasar';
    technologies.push('quasar', 'vue', 'vite');
    if (hasTsConfig) technologies.push('typescript');
    confidence = hasQuasarConfig || hasQuasarDep ? 'high' : 'medium';
    runtimeSupport = 'experimental';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Quasar framework',
      detail: hasQuasarConfig ? 'quasar.config configuration' : 'Quasar dependencies',
    });
  } else if (isDocusaurus) {
    primaryFramework = 'docusaurus';
    displayName = 'Docusaurus';
    technologies.push('docusaurus', 'react', 'mdx');
    if (hasTsConfig) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Docusaurus documentation framework',
      detail: hasDocusaurusConfig ? 'docusaurus.config configuration' : '@docusaurus/* dependencies',
    });
  } else if (isVitePress) {
    primaryFramework = 'vitepress';
    displayName = 'VitePress';
    technologies.push('vitepress', 'vue', 'vite');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'VitePress documentation framework',
      detail: hasVitePressConfig ? '.vitepress/config configuration' : 'vitepress dependency',
    });
  } else if (isSlidev) {
    primaryFramework = 'slidev';
    displayName = 'Slidev';
    technologies.push('slidev', 'vue', 'vite');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Slidev presentation framework',
      detail: '@slidev/cli dependency with slides.md',
    });
  } else if (isEleventy) {
    primaryFramework = 'eleventy';
    displayName = 'Eleventy (11ty)';
    technologies.push('eleventy', 'markdown', 'nunjucks');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Eleventy static site generator',
      detail: hasEleventyConfig ? 'eleventy.config configuration' : '@11ty/eleventy dependency',
    });
  } else if (isLadle) {
    primaryFramework = 'ladle';
    displayName = 'Ladle';
    technologies.push('ladle', 'react', 'vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.tsx'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Ladle React stories workbench',
      detail: hasLadleConfig ? '.ladle/config configuration' : '@ladle/react dependency',
    });
  } else if (isSvelteKit) {
    primaryFramework = 'sveltekit';
    displayName = 'SvelteKit';
    technologies.push('sveltekit', 'svelte');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'SvelteKit framework',
      detail: '@sveltejs/kit dependency and routes structure',
    });
  } else if (isSvelte) {
    primaryFramework = 'svelte';
    displayName = 'Svelte';
    technologies.push('svelte');
    confidence = hasSvelteDep && hasSvelteFiles ? 'high' : 'medium';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Svelte component framework',
      detail: 'svelte dependency with .svelte files',
    });
  } else if (isTresJs) {
    primaryFramework = 'tresjs';
    displayName = 'TresJS (Vue + Three.js)';
    technologies.push('tresjs', 'three', 'vue', 'vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'TresJS 3D framework',
      detail: '@tresjs/core Three.js Vue renderer',
    });
  } else if (isRemotion) {
    primaryFramework = 'remotion';
    displayName = 'Remotion (React Video)';
    technologies.push('remotion', 'react', 'vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.tsx'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Remotion video framework',
      detail: 'remotion composition and @remotion/player runtime',
    });
    warnings.push(
      'Remotion browser preview executes via @remotion/player; native headless Chromium/FFmpeg video export requires a desktop or CI Node.js environment.',
    );
  } else if (isVueVite) {
    primaryFramework = 'vue-vite';
    displayName = 'Vue + Vite';
    technologies.push('vue', 'vite');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Vue + Vite project',
      detail: 'vue dependency with vite build tool',
    });
  } else if (isVue) {
    primaryFramework = 'vue';
    displayName = 'Vue';
    technologies.push('vue');
    confidence = hasVueDep && hasVueFiles ? 'high' : 'medium';
    runtimeSupport = 'verified';
    projectType = 'vue';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Vue project',
      detail: 'vue dependency with .vue components',
    });
  } else if (isReactVite) {
    primaryFramework = 'react-vite';
    displayName = 'React + Vite';
    technologies.push('react', 'vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.tsx'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'React + Vite project',
      detail: 'react dependency with vite bundler',
    });
  } else if (isReact) {
    primaryFramework = 'react';
    displayName = 'React';
    technologies.push('react');
    if (hasTsConfig || hasExtension(lowerPaths, ['.tsx'])) technologies.push('typescript');
    confidence = hasReactDep && hasJsx ? 'high' : 'medium';
    runtimeSupport = 'verified';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'React project',
      detail: 'react dependency with JSX components',
    });
  } else if (isPreact) {
    primaryFramework = 'preact';
    displayName = 'Preact';
    technologies.push('preact');
    if (hasViteConfig || depNames.includes('vite') || depNames.includes('@preact/preset-vite')) technologies.push('vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.tsx'])) technologies.push('typescript');
    confidence = hasPreactDep ? 'high' : 'medium';
    runtimeSupport = 'experimental';
    projectType = 'react';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Preact framework',
      detail: depNames.includes('@preact/preset-vite') ? 'preact with @preact/preset-vite' : 'preact dependency',
    });
  } else if (isSolid) {
    primaryFramework = 'solid';
    displayName = 'SolidJS';
    technologies.push('solid');
    if (hasViteConfig || depNames.includes('vite') || depNames.includes('vite-plugin-solid')) technologies.push('vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.tsx'])) technologies.push('typescript');
    confidence = hasSolidDep ? 'high' : 'medium';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'SolidJS framework',
      detail: depNames.includes('@solidjs/start')
        ? '@solidjs/start full-stack framework'
        : depNames.includes('vite-plugin-solid')
          ? 'solid-js with vite-plugin-solid'
          : 'solid-js dependency',
    });
  } else if (isStandaloneVite) {
    primaryFramework = 'vite';
    displayName = 'Vite';
    technologies.push('vite');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Vite build tool',
      detail: hasViteConfig ? 'vite.config configuration' : 'vite dependency',
    });
  } else if (isWebContainerApi) {
    primaryFramework = 'webcontainer-api';
    displayName = 'WebContainer API';
    technologies.push('webcontainer-api', 'typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'WebContainer API SDK',
      detail: '@webcontainer/api dependency',
    });
    warnings.push(
      'Nested WebContainer.boot() inside an active WebContainer preview iframe is unsupported. Export and run on a top-level COOP/COEP host for nested container execution.',
    );
  } else if (isNestJs) {
    primaryFramework = 'nestjs';
    displayName = 'NestJS';
    technologies.push('nestjs', 'node', 'typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'NestJS backend framework',
      detail: hasNestCliConfig ? 'nest-cli.json and @nestjs/* dependencies' : '@nestjs/core backend dependencies',
    });
    warnings.push(
      'NestJS requires TypeScript decorator metadata (emitDecoratorMetadata + reflect-metadata). Prefer `npm run start:dev` or build with `tsc` inside WebContainer.',
    );
  } else if (isFastify) {
    primaryFramework = 'fastify';
    displayName = 'Fastify';
    technologies.push('fastify', 'node');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Fastify backend framework',
      detail: `fastify dependency (${dependencies['fastify'] || 'detected'})`,
    });
  } else if (isHono) {
    primaryFramework = 'hono';
    displayName = 'Hono';
    technologies.push('hono', 'node');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    const hasNodeAdapter = depNames.includes('@hono/node-server');
    evidence.push({
      label: 'Hono backend framework',
      detail: hasNodeAdapter ? 'hono with @hono/node-server adapter' : 'hono dependency',
    });
    if (!hasNodeAdapter) {
      warnings.push(
        'Hono detected without @hono/node-server. Browser WebContainer runs Node.js HTTP servers; install @hono/node-server to serve Hono routes locally instead of edge-only Workers exports.',
      );
    }
  } else if (isKoa) {
    primaryFramework = 'koa';
    displayName = 'Koa';
    technologies.push('koa', 'node');
    if (hasTsConfig || hasExtension(lowerPaths, ['.ts'])) technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Koa backend framework',
      detail: `koa dependency (${dependencies['koa'] || 'detected'})`,
    });
  } else if (isExpress) {
    primaryFramework = 'express';
    displayName = 'Express / Node.js';
    technologies.push('express', 'node');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Node.js backend dependencies',
      detail: `Backend modules: ${backendDepsFound.slice(0, 3).join(', ')}`,
    });
  } else if (isWordPress) {
    primaryFramework = 'wordpress';
    displayName = 'WordPress Playground';
    technologies.push('wordpress', 'php', 'sqlite');
    confidence = 'high';
    runtimeSupport = 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'WordPress Playground workspace',
      detail: 'WordPress content/plugin/theme files detected for WASM Playground runtime',
    });
    warnings.push(
      'WordPress runs experimentally inside an isolated PHP 8.3 + SQLite WASM worker. Remote WP.org installs and outbound SMTP are disabled.',
    );
  } else if (isPhpProject) {
    primaryFramework = 'php';
    displayName = 'PHP (WASM)';
    technologies.push('php');
    confidence = 'high';
    runtimeSupport = hasHeavyPhpFramework ? 'unsupported' : 'verified';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'PHP scripts detected',
      detail: hasHeavyPhpFramework
        ? 'Laravel/Symfony Composer server framework detected'
        : 'PHP 8.3 WebAssembly runtime supported via @php-wasm/web',
    });
    if (hasHeavyPhpFramework) {
      warnings.push(
        'Laravel/Symfony Composer applications require local PHP CLI and vendor dependencies; opened in edit-only mode.',
      );
    }
  } else if (isRubyProject) {
    primaryFramework = 'ruby';
    displayName = hasNativeRubyFramework ? 'Ruby (Native Gems / Server)' : 'Ruby (WASM)';
    technologies.push('ruby');
    confidence = 'high';
    runtimeSupport = hasNativeRubyFramework ? 'unsupported' : 'experimental';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Ruby project detected',
      detail: hasNativeRubyFramework
        ? 'Rails/Hanami or native C-extension gems detected in Gemfile'
        : 'Ruby 3.4 WASM runtime supported via @ruby/3.4-wasm-wasi@2.10.1',
    });
    if (hasNativeRubyFramework) {
      warnings.push(
        'Ruby on Rails, Hanami, or native C gems (nokogiri, pg, sqlite3, puma) cannot run in browser WASI. Pure-Ruby scripts and Rack handlers are supported.',
      );
    }
  } else if (isJqProject) {
    primaryFramework = 'jq';
    displayName = 'jq (WASM JSON Processor)';
    technologies.push('jq', 'json');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'jq filter detected',
      detail: '.jq filter executed natively via jq-wasm 1.8.2',
    });
  } else if (isPythonProject) {
    primaryFramework = 'python';
    displayName = hasNativePythonServerOrCExt ? 'Python (Native Backend)' : 'Python (Pyodide WASM)';
    technologies.push('python');
    confidence = 'high';
    runtimeSupport = hasNativePythonServerOrCExt ? 'unsupported' : 'verified';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Python project detected',
      detail: hasNativePythonServerOrCExt
        ? 'Native Python web/DB/C-extension dependencies require server runtime'
        : 'Pure-Python / Pyodide WASM workspace supported in isolated worker',
    });
    if (hasNativePythonServerOrCExt) {
      warnings.push(
        'Python server frameworks or native C-extension packages (Django, FastAPI, Flask, psycopg2, torch) are not supported in browser WASM; opened in edit-only mode.',
      );
    }
  } else if (hasNonJsBackend) {
    primaryFramework = 'unknown';
    displayName = 'Non-JS Backend Project';
    confidence = 'high';
    runtimeSupport = 'unsupported';
    projectType = 'plain';
    requiresAdvancedMode = true;

    warnings.push('Non-JavaScript backend manifest detected (e.g. Python, Docker, Go). Browser WebContainers execute Node.js only.');
    evidence.push({
      label: 'External runtime manifest',
      detail: 'Project contains non-JS backend configuration files',
    });
  } else if (isTypeScript) {
    primaryFramework = 'typescript';
    displayName = 'TypeScript';
    technologies.push('typescript');
    confidence = 'high';
    runtimeSupport = 'verified';
    projectType = 'plain';
    requiresAdvancedMode = false;

    evidence.push({
      label: 'TypeScript configuration',
      detail: 'tsconfig.json or .ts files without frontend framework',
    });
  } else if (isNodeCli) {
    primaryFramework = 'node-cli';
    displayName = 'Node.js CLI';
    technologies.push('node');
    confidence = 'medium';
    runtimeSupport = 'verified';
    projectType = 'plain';
    requiresAdvancedMode = true;

    evidence.push({
      label: 'Node.js package',
      detail: 'package.json with Node scripts or binary entries',
    });
  } else {
    const rootHtml = lowerPaths.find((p) => !p.includes('/') && p.endsWith('.html'));
    if (rootHtml || lowerPaths.includes('index.html')) {
      primaryFramework = 'vanilla';
      displayName = 'Static HTML/CSS/JS';
      technologies.push('html', 'css', 'javascript');
      confidence = 'high';
      runtimeSupport = 'verified';
      projectType = 'plain';
      requiresAdvancedMode = false;

      evidence.push({
        label: 'Static web page',
        detail: 'index.html entry at root without build step',
      });
    } else {
      primaryFramework = 'unknown';
      displayName = 'Web Project';
      confidence = 'low';
      runtimeSupport = 'unverified';
      projectType = 'plain';
      requiresAdvancedMode = false;

      evidence.push({
        label: 'Generic workspace',
        detail: 'Standard web files without explicit framework manifests',
      });
    }
  }

  if (hasGsap) {
    if (!technologies.includes('gsap')) technologies.push('gsap');
    evidence.push({
      label: 'GSAP animation library',
      detail: 'gsap motion dependency detected (client-side execution)',
    });
  }

  // Pick Entry Point
  const entry = pickEntry(paths, [
    'src/app/home/home.component.ts',
    'src/app/spatial/spatial.component.ts',
    'src/components/Home.vue',
    'src/components/ScreenOne.tsx',
    'src/components/SpatialHome.tsx',
    'src/routes/home.tsx',
    'src/main-page.ts',
    'app/main-page.js',
    'main.py',
    'index.php',
    'wp-content/plugins/gb-starter-plugin/gb-starter-plugin.php',
    'filter.jq',
    'src/remotion/ShowcaseVideo.tsx',
    'app/components/GsapShowcase.tsx',
    'pages/index.vue',
    'src/routes/+page.svelte',
    'src/main.jsx',
    'src/main.tsx',
    'src/main.js',
    'src/main.ts',
    'src/index.jsx',
    'src/index.tsx',
    'src/index.js',
    'src/index.ts',
    'src/App.jsx',
    'src/App.vue',
    'src/app/page.tsx',
    'src/app/page.jsx',
    'app/page.tsx',
    'app/page.jsx',
    'docs/intro.md',
    'docs/index.md',
    'slides.md',
    'src/content/docs/index.mdx',
    'src/index.md',
    'src/components/Button.stories.tsx',
    'src/pages/index.astro',
    'src/pages/index.tsx',
    'src/pages/index.jsx',
    'index.html',
  ]);

  return {
    primaryFramework,
    displayName,
    technologies,
    confidence,
    evidence,
    configFiles,
    manifestPath: rootPackageEntry?.path || null,
    workspaceRoot: '.',
    packageManager,
    runtimeSupport,
    detectedScripts: scripts,
    routerType,
    warnings,
    conflicts,
    entry,
    projectType,
    requiresAdvancedMode,
  };
}

/**
 * Classifies a project (backward-compatible API with rich framework metadata).
 */
export const detectProject = (entries: ManifestEntry[]): DetectionResult => {
  const fw = detectFramework(entries);

  // Backward-compatible kind mapping
  let kind: DetectedProjectKind = 'simple';
  if (
    fw.primaryFramework === 'nextjs' ||
    fw.primaryFramework === 'astro' ||
    fw.primaryFramework === 'astro-starlight' ||
    fw.primaryFramework === 'gatsby' ||
    fw.primaryFramework === 'angular' ||
    fw.primaryFramework === 'sveltekit' ||
    fw.primaryFramework === 'nuxt' ||
    fw.primaryFramework === 'remix' ||
    fw.primaryFramework === 'quasar' ||
    fw.primaryFramework === 'docusaurus' ||
    fw.primaryFramework === 'vitepress' ||
    fw.primaryFramework === 'slidev' ||
    fw.primaryFramework === 'eleventy' ||
    fw.primaryFramework === 'ladle' ||
    fw.primaryFramework === 'python' ||
    fw.primaryFramework === 'php' ||
    fw.primaryFramework === 'wordpress' ||
    fw.primaryFramework === 'ruby' ||
    fw.primaryFramework === 'jq' ||
    fw.primaryFramework === 'webcontainer-api' ||
    fw.primaryFramework === 'express' ||
    fw.primaryFramework === 'fastify' ||
    fw.primaryFramework === 'nestjs' ||
    fw.primaryFramework === 'hono' ||
    fw.primaryFramework === 'koa' ||
    fw.runtimeSupport === 'unsupported'
  ) {
    kind = 'fullstack';
  } else if (
    fw.primaryFramework === 'vue' ||
    fw.primaryFramework === 'vue-vite' ||
    fw.primaryFramework === 'tresjs'
  ) {
    kind = 'vue';
  } else if (
    fw.primaryFramework === 'react' ||
    fw.primaryFramework === 'react-vite' ||
    fw.primaryFramework === 'preact' ||
    fw.primaryFramework === 'remotion'
  ) {
    kind = 'react';
  } else {
    kind = 'simple';
  }

  return {
    kind,
    confidence: fw.confidence,
    signals: fw.evidence,
    entry: fw.entry,
    requiresAdvancedMode: fw.requiresAdvancedMode,
    framework: fw,
  };
};

/** First candidate that exists, else the first source file we can find. */
const pickEntry = (paths: string[], candidates: string[]): string | undefined => {
  const lower = paths.map((path) => path.toLowerCase());
  for (const candidate of candidates) {
    const index = lower.indexOf(candidate.toLowerCase());
    if (index !== -1) return paths[index];
  }
  return paths.find((path) => /^src\/.*\.(jsx|tsx|vue|astro|svelte|js|ts)$/i.test(path));
};

/** Maps a detected kind onto the editor's project model. */
export const projectTypeForKind = (kind: DetectedProjectKind): ProjectType => {
  if (kind === 'react') return 'react';
  if (kind === 'vue') return 'vue';
  return 'plain';
};

/** Human label for the "Detected as …" line. */
export const KIND_LABEL: Record<DetectedProjectKind, string> = {
  simple: 'Static HTML/CSS/JS',
  react: 'React project',
  vue: 'Vue project',
  fullstack: 'Full-stack project',
};

/** Options offered in the override dropdown. */
export const OVERRIDE_OPTIONS: { kind: DetectedProjectKind; label: string }[] = [
  { kind: 'simple', label: KIND_LABEL.simple },
  { kind: 'react', label: KIND_LABEL.react },
  { kind: 'vue', label: KIND_LABEL.vue },
];

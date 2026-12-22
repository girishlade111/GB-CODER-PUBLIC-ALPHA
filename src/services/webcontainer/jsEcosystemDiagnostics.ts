import type { ProjectFile } from '../../types/files';
import type { FrameworkId } from '../import/projectDetection';
import { diagnoseAngularOutput } from './angularDiagnostics';
import { diagnoseAstroOutput } from './astroDiagnostics';
import { diagnoseNextJsOutput } from './nextjsDiagnostics';

/**
 * Unified JS/TS Ecosystem Diagnostics & Compatibility Matrix (MR-07).
 *
 * Reuses existing Next.js, Angular, and Astro diagnostic modules and adds
 * compatibility inspection and error guidance across all 18 tracked JS/TS
 * frameworks. Pure and passive: never executes user code or performs network
 * calls; never falls back to hidden cloud execution.
 */

export type EcosystemCategory = 'ui' | 'fullstack' | 'content-build' | 'backend';
export type CapabilityTier = 'supported' | 'limited' | 'experimental' | 'unsupported';

export interface EcosystemCapabilityMatrix {
  install: CapabilityTier;
  devServer: CapabilityTier;
  hmr: CapabilityTier;
  preview: CapabilityTier;
  build: CapabilityTier;
  test: CapabilityTier;
  ssr: CapabilityTier;
  ssg: CapabilityTier;
  apiRoutes: CapabilityTier;
  middleware: CapabilityTier;
  typescript: CapabilityTier;
  sourceMaps: CapabilityTier;
  workspaces: CapabilityTier;
  packageManagers: {
    npm: CapabilityTier;
    pnpm: CapabilityTier;
    yarnClassic: CapabilityTier;
    yarnBerryPnp: CapabilityTier;
  };
}

export interface JsEcosystemEntry {
  id: FrameworkId;
  category: EcosystemCategory;
  displayName: string;
  recommendedVersions: string;
  defaultPort: number;
  configFiles: string[];
  capabilities: EcosystemCapabilityMatrix;
  nativeConstraints: string[];
  knownLimitations: string[];
  templateRef: string;
  verificationStatus: 'source-inspection' | 'browser-verified';
}

const DEFAULT_PM_TIERS = {
  npm: 'supported' as const,
  pnpm: 'experimental' as const,
  yarnClassic: 'supported' as const,
  yarnBerryPnp: 'unsupported' as const,
};

export const JS_TS_ECOSYSTEM_MATRIX: readonly JsEcosystemEntry[] = [
  // UI Frameworks
  {
    id: 'react',
    category: 'ui',
    displayName: 'React',
    recommendedVersions: 'react@^18.3.1 | ^19.0.0',
    defaultPort: 5173,
    configFiles: ['vite.config.ts', 'package.json'],
    capabilities: {
      install: 'supported', devServer: 'supported', hmr: 'supported', preview: 'supported',
      build: 'supported', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: [],
    knownLimitations: ['Requires COOP/COEP headers for WebContainer mode.'],
    templateRef: 'react / react-ts',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'vue',
    category: 'ui',
    displayName: 'Vue',
    recommendedVersions: 'vue@^3.5.13',
    defaultPort: 5173,
    configFiles: ['vite.config.ts', 'package.json'],
    capabilities: {
      install: 'supported', devServer: 'supported', hmr: 'supported', preview: 'supported',
      build: 'supported', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: [],
    knownLimitations: ['Requires @vitejs/plugin-vue for Vite SFC compilation in WebContainer.'],
    templateRef: 'vue / vue-ts',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'angular',
    category: 'ui',
    displayName: 'Angular',
    recommendedVersions: '@angular/core@^22.2.4',
    defaultPort: 4200,
    configFiles: ['angular.json', 'tsconfig.app.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'limited', preview: 'experimental',
      build: 'experimental', test: 'limited', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'limited', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['esbuild native builder may fail; use @angular-devkit/build-angular:browser.'],
    knownLimitations: ['Heavy install footprint and high WASM memory usage in browser WebContainer.'],
    templateRef: 'angular-starter',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'svelte',
    category: 'ui',
    displayName: 'Svelte',
    recommendedVersions: 'svelte@^5.x',
    defaultPort: 5173,
    configFiles: ['svelte.config.js', 'vite.config.ts'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'experimental', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: [],
    knownLimitations: ['Requires @sveltejs/vite-plugin-svelte and COOP/COEP headers.'],
    templateRef: 'svelte-js / svelte-ts',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'solid',
    category: 'ui',
    displayName: 'SolidJS',
    recommendedVersions: 'solid-js@^1.9.x',
    defaultPort: 5173,
    configFiles: ['vite.config.ts', 'tsconfig.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'experimental', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'limited', ssg: 'limited',
      apiRoutes: 'limited', middleware: 'limited', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['SolidStart Vinxi/Nitro native bindings may be constrained in browser sandbox.'],
    knownLimitations: ['SPA mode with vite-plugin-solid is most reliable inside WebContainer.'],
    templateRef: 'solid-js / solid-ts',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'preact',
    category: 'ui',
    displayName: 'Preact',
    recommendedVersions: 'preact@^10.25.x | ^11.x',
    defaultPort: 5173,
    configFiles: ['vite.config.ts', 'tsconfig.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'experimental', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: [],
    knownLimitations: ['Use @preact/preset-vite with jsxImportSource: "preact".'],
    templateRef: 'preact-js / preact-ts',
    verificationStatus: 'browser-verified',
  },

  // Full-stack Frameworks
  {
    id: 'nextjs',
    category: 'fullstack',
    displayName: 'Next.js',
    recommendedVersions: 'next@16.4.x (Webpack + @next/swc-wasm-nodejs)',
    defaultPort: 3000,
    configFiles: ['next.config.ts', 'next.config.mjs', 'next.config.js'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'limited', preview: 'experimental',
      build: 'limited', test: 'experimental', ssr: 'experimental', ssg: 'limited',
      apiRoutes: 'experimental', middleware: 'experimental', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'limited', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Turbopack (--turbo) native Rust bindings unsupported.', 'Native @next/swc-* binaries unsupported; requires @next/swc-wasm-nodejs.'],
    knownLimitations: ['High memory consumption on large App Router trees inside browser WebContainer.'],
    templateRef: 'nextjs-genuine-starter / nextjs-pages-router',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'nuxt',
    category: 'fullstack',
    displayName: 'Nuxt',
    recommendedVersions: 'nuxt@^3.15.x | ^4.x',
    defaultPort: 3000,
    configFiles: ['nuxt.config.ts', 'nuxt.config.js'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'limited', preview: 'experimental',
      build: 'limited', test: 'experimental', ssr: 'experimental', ssg: 'limited',
      apiRoutes: 'experimental', middleware: 'experimental', typescript: 'supported',
      sourceMaps: 'limited', workspaces: 'limited', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Nuxt 2 EOL (Webpack 4) is unsupported on WebContainer Node.js 22.'],
    knownLimitations: ['Nitro server builds and cold starts are heavier inside WASM sandbox.'],
    templateRef: 'nuxt-3',
    verificationStatus: 'source-inspection',
  },
  {
    id: 'sveltekit',
    category: 'fullstack',
    displayName: 'SvelteKit',
    recommendedVersions: '@sveltejs/kit@^2.x',
    defaultPort: 5173,
    configFiles: ['svelte.config.js', 'vite.config.ts'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'experimental', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'experimental', ssg: 'limited',
      apiRoutes: 'experimental', middleware: 'experimental', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'limited', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Platform-native deployment adapters (e.g. native SQLite bindings) cannot run in browser.'],
    knownLimitations: ['Use adapter-auto or adapter-static for portable builds.'],
    templateRef: 'sveltekit-starter',
    verificationStatus: 'source-inspection',
  },
  {
    id: 'remix',
    category: 'fullstack',
    displayName: 'Remix / React Router',
    recommendedVersions: '@react-router/dev@^7.x | @remix-run/dev@^2.x',
    defaultPort: 5173,
    configFiles: ['react-router.config.ts', 'vite.config.ts'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'experimental', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'experimental', ssg: 'limited',
      apiRoutes: 'experimental', middleware: 'experimental', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'limited', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Native database drivers (better-sqlite3, sharp) unsupported in WebContainer.'],
    knownLimitations: ['Supports both legacy @remix-run/* and React Router v7 framework mode (@react-router/dev).'],
    templateRef: 'remix-starter',
    verificationStatus: 'browser-verified',
  },

  // Content / Build Frameworks
  {
    id: 'astro',
    category: 'content-build',
    displayName: 'Astro',
    recommendedVersions: 'astro@^5.4.2 (Node 22 compatible)',
    defaultPort: 4321,
    configFiles: ['astro.config.mjs', 'astro.config.ts'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'experimental', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'experimental', ssg: 'experimental',
      apiRoutes: 'experimental', middleware: 'experimental', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['sharp native image service unsupported; use astro/assets/services/noop.', 'Astro 7+ requires Node >=22.23.4.'],
    knownLimitations: ['Pin Astro 5.x for guaranteed compatibility with WebContainer Node.js 22.x.'],
    templateRef: 'astro-starter / astro-minimal',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'gatsby',
    category: 'content-build',
    displayName: 'Gatsby',
    recommendedVersions: 'gatsby@^5.x (no sharp/lmdb plugins)',
    defaultPort: 8000,
    configFiles: ['gatsby-config.ts', 'gatsby-config.js', 'gatsby-node.ts'],
    capabilities: {
      install: 'limited', devServer: 'limited', hmr: 'limited', preview: 'limited',
      build: 'limited', test: 'experimental', ssr: 'limited', ssg: 'limited',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'limited', workspaces: 'unsupported', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['lmdb and sharp/gatsby-plugin-sharp native C++ bindings are unsupported in WebContainer.'],
    knownLimitations: [
      'Most real-world Gatsby starters depend on sharp and lmdb; native addon execution is unsupported in browser WebContainer.',
      'Browser-compatible alternatives: Astro 5 (astro/assets/services/noop), Vite + React SSG, or SvelteKit with adapter-static.',
    ],
    templateRef: 'gatsby-starter',
    verificationStatus: 'source-inspection',
  },
  {
    id: 'vite',
    category: 'content-build',
    displayName: 'Vite',
    recommendedVersions: 'vite@^6.x | ^7.x',
    defaultPort: 5173,
    configFiles: ['vite.config.ts', 'vite.config.js', 'index.html'],
    capabilities: {
      install: 'supported', devServer: 'supported', hmr: 'supported', preview: 'supported',
      build: 'supported', test: 'experimental', ssr: 'unsupported', ssg: 'supported',
      apiRoutes: 'unsupported', middleware: 'unsupported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Optional native Rollup binary warnings fall back to pure JS/WASM in WebContainer.'],
    knownLimitations: ['Fastest baseline bundler inside WebContainer.'],
    templateRef: 'vite-ts-starter',
    verificationStatus: 'browser-verified',
  },

  // Backend Frameworks
  {
    id: 'express',
    category: 'backend',
    displayName: 'Express',
    recommendedVersions: 'express@^4.21.x | ^5.x',
    defaultPort: 3000,
    configFiles: ['package.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'unsupported', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'limited', ssg: 'unsupported',
      apiRoutes: 'supported', middleware: 'supported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Native DB drivers (pg, mysql2 native, better-sqlite3, bcrypt) unsupported.'],
    knownLimitations: ['Loopback virtual HTTP only; no arbitrary external inbound sockets.'],
    templateRef: 'express-starter / express-ts',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'fastify',
    category: 'backend',
    displayName: 'Fastify',
    recommendedVersions: 'fastify@^5.x',
    defaultPort: 3000,
    configFiles: ['package.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'unsupported', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'supported', middleware: 'supported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Bind to host 0.0.0.0 or 127.0.0.1 for WebContainer port forwarding.'],
    knownLimitations: ['Loopback virtual HTTP only; no raw cluster/OS socket tuning.'],
    templateRef: 'fastify-starter',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'nestjs',
    category: 'backend',
    displayName: 'NestJS',
    recommendedVersions: '@nestjs/core@^11.x',
    defaultPort: 3000,
    configFiles: ['nest-cli.json', 'tsconfig.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'unsupported', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'experimental', middleware: 'experimental', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'limited', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Requires emitDecoratorMetadata + reflect-metadata in tsconfig.json.'],
    knownLimitations: ['Larger dependency graph and slower cold tsc compile inside WebContainer.'],
    templateRef: 'nestjs-ts',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'hono',
    category: 'backend',
    displayName: 'Hono',
    recommendedVersions: 'hono@^4.x + @hono/node-server@^1.x',
    defaultPort: 3000,
    configFiles: ['package.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'unsupported', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'limited', ssg: 'unsupported',
      apiRoutes: 'supported', middleware: 'supported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Edge-only Cloudflare Workers / Deno exports need @hono/node-server for WebContainer HTTP.'],
    knownLimitations: ['Pure Web Standards fetch handler works with zero native dependencies.'],
    templateRef: 'hono-starter',
    verificationStatus: 'browser-verified',
  },
  {
    id: 'koa',
    category: 'backend',
    displayName: 'Koa',
    recommendedVersions: 'koa@^2.15.x | ^3.x',
    defaultPort: 3000,
    configFiles: ['package.json'],
    capabilities: {
      install: 'experimental', devServer: 'experimental', hmr: 'unsupported', preview: 'experimental',
      build: 'experimental', test: 'experimental', ssr: 'unsupported', ssg: 'unsupported',
      apiRoutes: 'supported', middleware: 'supported', typescript: 'supported',
      sourceMaps: 'supported', workspaces: 'experimental', packageManagers: DEFAULT_PM_TIERS,
    },
    nativeConstraints: ['Native addons used by downstream plugins are unsupported.'],
    knownLimitations: ['Loopback virtual HTTP only.'],
    templateRef: 'koa-js',
    verificationStatus: 'browser-verified',
  },
];

export interface EcosystemDiagnosticResult {
  framework: string;
  category: string;
  title: string;
  message: string;
  recoveryAction: string;
  suggestedCommand?: string;
}

/**
 * Diagnoses terminal/build/server logs across all supported JS/TS frameworks.
 * Delegates first to existing Next.js, Angular, and Astro diagnostic modules.
 */
export function diagnoseJsEcosystemOutput(
  log: string,
  frameworkId?: FrameworkId | string,
): EcosystemDiagnosticResult | null {
  if (!log || typeof log !== 'string') return null;

  if (!frameworkId || frameworkId === 'nextjs') {
    const next = diagnoseNextJsOutput(log);
    if (next) return { framework: 'nextjs', ...next };
  }
  if (!frameworkId || frameworkId === 'angular') {
    const ng = diagnoseAngularOutput(log);
    if (ng) return { framework: 'angular', ...ng };
  }
  if (!frameworkId || frameworkId === 'astro' || frameworkId === 'astro-starlight') {
    const astro = diagnoseAstroOutput(log);
    if (astro) return { framework: 'astro', ...astro };
  }

  const lower = log.toLowerCase();

  // Gatsby native addon failures (lmdb / sharp)
  if (lower.includes('lmdb') && (lower.includes('cannot find module') || lower.includes('failed') || lower.includes('gyp'))) {
    return {
      framework: 'gatsby',
      category: 'native_addon_unsupported',
      title: 'Gatsby LMDB Native Binding Unsupported',
      message: 'Gatsby relies on native LMDB C++ bindings that cannot execute in the browser WebAssembly sandbox.',
      recoveryAction: 'Run Gatsby locally outside WebContainer, or migrate static content sites to Astro or Vite.',
    };
  }
  if (lower.includes('sharp') && (lower.includes('gatsby') || lower.includes('could not load'))) {
    return {
      framework: 'gatsby',
      category: 'native_addon_unsupported',
      title: 'Sharp Native Image Addon Unsupported',
      message: 'gatsby-plugin-sharp requires native C++ binaries unavailable in browser WebContainer.',
      recoveryAction: 'Remove sharp-based image transforms or run the build locally.',
    };
  }

  // Hono missing Node HTTP adapter
  if (lower.includes('@hono/node-server') && lower.includes('cannot find module')) {
    return {
      framework: 'hono',
      category: 'missing_adapter',
      title: 'Missing @hono/node-server Adapter',
      message: 'WebContainer executes Node.js HTTP servers and requires @hono/node-server to serve Hono apps.',
      recoveryAction: 'Install @hono/node-server and call serve({ fetch: app.fetch, port: 3000 }).',
      suggestedCommand: 'npm install @hono/node-server',
    };
  }

  // NestJS decorator metadata / reflect-metadata
  if (lower.includes('reflect-metadata') || lower.includes('emitdecoratormetadata')) {
    return {
      framework: 'nestjs',
      category: 'typescript_metadata',
      title: 'NestJS Decorator Metadata Configuration Issue',
      message: 'NestJS dependency injection requires reflect-metadata and emitDecoratorMetadata enabled in tsconfig.json.',
      recoveryAction: 'Ensure "experimentalDecorators": true and "emitDecoratorMetadata": true are set and import "reflect-metadata" first.',
    };
  }

  // Generic ESM / CJS mismatch
  if (
    log.includes('ERR_REQUIRE_ESM') ||
    log.includes('SyntaxError: Cannot use import statement outside a module')
  ) {
    return {
      framework: frameworkId || 'node',
      category: 'module_format_mismatch',
      title: 'ESM / CommonJS Module Mismatch',
      message: 'Node.js attempted to load an ES module as CommonJS (or vice versa).',
      recoveryAction: 'Add "type": "module" to package.json or rename the file to .mjs / .cjs.',
    };
  }

  // Generic TypeScript type error / source map failure
  if (/error TS\d+:/.test(log)) {
    return {
      framework: frameworkId || 'typescript',
      category: 'typescript_error',
      title: 'TypeScript Compilation Error',
      message: 'Type checking or transpilation reported one or more TS diagnostics.',
      recoveryAction: 'Run `npx tsc --noEmit` to inspect full type errors and fix reported lines.',
      suggestedCommand: 'npx tsc --noEmit',
    };
  }

  // Generic port conflict
  if (log.includes('EADDRINUSE')) {
    return {
      framework: frameworkId || 'node',
      category: 'port_conflict',
      title: 'Server Port Already In Use',
      message: 'Another process inside WebContainer is already bound to this port.',
      recoveryAction: 'Stop the existing server session or pass an alternate port (e.g. PORT=3001).',
    };
  }

  return null;
}

export interface EcosystemCompatibilityIssue {
  code:
    | 'NATIVE_DEPENDENCY'
    | 'UNSUPPORTED_OS_API'
    | 'TURBOPACK_UNSUPPORTED'
    | 'GATSBY_NATIVE_PLUGIN'
    | 'HONO_EDGE_ONLY'
    | 'NESTJS_METADATA_MISSING'
    | 'NUXT2_EOL'
    | 'ASTRO_NODE_ENGINE';
  severity: 'error' | 'warning';
  message: string;
  remediation: string;
  sourcePath: string;
}

const INCOMPATIBLE_NODE_DEPS: Record<string, string> = {
  sharp: 'Uses native libvips C++ binaries; use noop/passthrough image service or run locally.',
  lmdb: 'Uses native LMDB C++ bindings unsupported in WebContainer.',
  'better-sqlite3': 'Uses native SQLite C++ addon; use sql.js or WebAssembly SQLite instead.',
  sqlite3: 'Uses native SQLite C++ addon; use sql.js instead.',
  'node-gyp': 'Cannot compile native C/C++ addons inside browser WebContainer.',
  'node-pty': 'Uses native OS PTY bindings unsupported in browser sandbox.',
  bcrypt: 'Uses native C++ addon; replace with pure-JS bcryptjs.',
  argon2: 'Uses native C++ addon; use a WASM or pure-JS alternative.',
  canvas: 'Uses native Cairo bindings unavailable in WebContainer.',
  'node-sass': 'Deprecated native Sass binary; migrate to pure-JS `sass` (Dart Sass).',
  puppeteer: 'Downloads native Chromium binary; run browser automation outside WebContainer.',
  playwright: 'Downloads native browser binaries; run Playwright outside WebContainer.',
  electron: 'Desktop native runtime unavailable in browser WebContainer.',
};

const UNSUPPORTED_OS_API_PATTERNS: Array<{ regex: RegExp; detail: string }> = [
  { regex: /from\s+['"](?:node:)?cluster['"]|require\(\s*['"](?:node:)?cluster['"]\s*\)/, detail: 'Node.js cluster module requires multi-process OS forks unavailable in WebContainer.' },
  { regex: /from\s+['"](?:node:)?dgram['"]|require\(\s*['"](?:node:)?dgram['"]\s*\)/, detail: 'Node.js UDP sockets (dgram) are unsupported in browser WebContainer.' },
];

/**
 * Pure passive inspection of project files for native deps, OS APIs, and
 * framework-adapter incompatibilities. Never falls back to remote cloud execution.
 */
export function inspectJsEcosystemCompatibility(files: ProjectFile[]): EcosystemCompatibilityIssue[] {
  const issues: EcosystemCompatibilityIssue[] = [];
  const pkgFile = files.find((f) => (f.path || '').replace(/^\/+/, '').toLowerCase() === 'package.json');
  const tsconfigFile = files.find((f) => (f.path || '').replace(/^\/+/, '').toLowerCase() === 'tsconfig.json');

  if (pkgFile?.content) {
    try {
      const pkg = JSON.parse(pkgFile.content) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        scripts?: Record<string, string>;
      };
      const allDeps: Record<string, string> = {
        ...(pkg.dependencies ?? {}),
        ...(pkg.devDependencies ?? {}),
      };
      for (const [dep, reason] of Object.entries(INCOMPATIBLE_NODE_DEPS)) {
        if (dep in allDeps) {
          issues.push({
            code: 'NATIVE_DEPENDENCY',
            severity: 'error',
            message: `Incompatible native dependency "${dep}" detected.`,
            remediation: `${reason} No hidden cloud fallback is performed.`,
            sourcePath: pkgFile.path,
          });
        }
      }
      if (pkg.scripts?.dev?.includes('--turbo')) {
        issues.push({
          code: 'TURBOPACK_UNSUPPORTED',
          severity: 'error',
          message: 'Next.js Turbopack (--turbo) relies on native Rust bindings unavailable in WebContainer.',
          remediation: 'Remove --turbo from scripts.dev to run with Webpack and @next/swc-wasm-nodejs.',
          sourcePath: pkgFile.path,
        });
      }
      if ('gatsby-plugin-sharp' in allDeps || 'gatsby-transformer-sharp' in allDeps) {
        issues.push({
          code: 'GATSBY_NATIVE_PLUGIN',
          severity: 'error',
          message: 'Gatsby sharp image plugins require native C++ binaries unsupported in browser WebContainer.',
          remediation: 'Run Gatsby locally or migrate static sites to Astro/Vite without sharp.',
          sourcePath: pkgFile.path,
        });
      }
      if ('hono' in allDeps && !('@hono/node-server' in allDeps)) {
        issues.push({
          code: 'HONO_EDGE_ONLY',
          severity: 'warning',
          message: 'Hono project lacks @hono/node-server adapter.',
          remediation: 'Install @hono/node-server to run Hono HTTP servers inside WebContainer.',
          sourcePath: pkgFile.path,
        });
      }
      if ('@nestjs/core' in allDeps && tsconfigFile?.content) {
        if (!/emitDecoratorMetadata\s*:\s*true/.test(tsconfigFile.content) && !/"emitDecoratorMetadata"\s*:\s*true/.test(tsconfigFile.content)) {
          issues.push({
            code: 'NESTJS_METADATA_MISSING',
            severity: 'warning',
            message: 'tsconfig.json does not enable emitDecoratorMetadata required by NestJS DI.',
            remediation: 'Set "emitDecoratorMetadata": true and "experimentalDecorators": true in compilerOptions.',
            sourcePath: tsconfigFile.path,
          });
        }
      }
      if ('nuxt' in allDeps && /^(?:[\^~>=<\s]*2\.|2$)/.test(allDeps.nuxt.trim())) {
        issues.push({
          code: 'NUXT2_EOL',
          severity: 'error',
          message: 'Nuxt 2 is EOL and incompatible with WebContainer Node.js 22.',
          remediation: 'Upgrade to Nuxt 3/4 or open in edit-only mode.',
          sourcePath: pkgFile.path,
        });
      }
      if ('astro' in allDeps && /^(?:[\^~>=<\s]*[7-9]\.)/.test(allDeps.astro.trim())) {
        issues.push({
          code: 'ASTRO_NODE_ENGINE',
          severity: 'warning',
          message: 'Astro 7+ requires Node.js >=22.23.4 which may exceed the bundled WebContainer Node version.',
          remediation: 'Pin astro@^5.4.2 for reliable WebContainer execution.',
          sourcePath: pkgFile.path,
        });
      }
    } catch {
      // Malformed package.json is handled by detectProjectCommands
    }
  }

  for (const file of files) {
    if (!/\.(?:js|mjs|cjs|ts|mts|cts)$/i.test(file.path || '')) continue;
    const content = typeof file.content === 'string' ? file.content : '';
    for (const rule of UNSUPPORTED_OS_API_PATTERNS) {
      if (rule.regex.test(content)) {
        issues.push({
          code: 'UNSUPPORTED_OS_API',
          severity: 'warning',
          message: rule.detail,
          remediation: 'Refactor to single-process HTTP/Web Standards APIs or run locally.',
          sourcePath: file.path,
        });
      }
    }
  }

  return issues;
}

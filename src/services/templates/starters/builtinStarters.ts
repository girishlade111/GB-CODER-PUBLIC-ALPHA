import { createProjectOfType } from '../../../types/files';
import type { TemplatePayload } from '../templateTypes';
import {
  DEFAULT_STARTER_CSS,
  DEFAULT_STARTER_HTML,
  DEFAULT_STARTER_JS,
} from './defaultWebStarter';

const BUILTIN_STARTER_FILES: Record<string, Record<string, string>> = {
  blank: {
    'index.html': `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>New Project</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <h1>Blank Project</h1>
  <p>Start editing to build something great.</p>
  <script src="script.js"></script>
</body>
</html>`,
    'style.css': `* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

body {
  font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  line-height: 1.6;
  padding: 2rem;
  background-color: #f8fafc;
  color: #0f172a;
}`,
    'script.js': `console.log("Blank project loaded");`,
  },
  'hello-world': {
    'index.html': `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Hello World</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <div class="card">
    <h1>Hello World</h1>
    <p>Welcome to GB Coder IDE.</p>
  </div>
  <script src="script.js"></script>
</body>
</html>`,
    'style.css': `body {
  font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  display: grid;
  place-content: center;
  min-height: 100vh;
  margin: 0;
  background: #0f172a;
  color: #f8fafc;
}

.card {
  padding: 2rem;
  border-radius: 12px;
  background: #1e293b;
  box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
  text-align: center;
}`,
    'script.js': `console.log("Hello World initialized");`,
  },
  'node-cli-starter': {
    'package.json': JSON.stringify(
      {
        name: 'node-cli-starter',
        version: '1.0.0',
        description: 'Interactive Node.js CLI tool in WebContainer',
        main: 'bin/cli.js',
        bin: {
          'my-cli': './bin/cli.js',
        },
        scripts: {
          start: 'node bin/cli.js',
          test: 'node bin/cli.js --help',
        },
        keywords: ['cli', 'node', 'webcontainer'],
        author: 'GB Coder',
        license: 'MIT',
      },
      null,
      2,
    ),
    'bin/cli.js': `#!/usr/bin/env node
console.log("=========================================");
console.log("  GB Coder Node CLI Starter");
console.log("=========================================");

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("\\nUsage: my-cli [options]");
  console.log("Options:");
  console.log("  --help, -h     Show help");
  console.log("  --version, -v  Show version");
  process.exit(0);
}

if (args.includes("--version") || args.includes("-v")) {
  console.log("v1.0.0");
  process.exit(0);
}

console.log("Node runtime:", process.version);
console.log("Platform:", process.platform);
console.log("Command line args:", args);
`,
    'README.md': `# Node CLI Starter

Run via interactive terminal:
\`\`\`bash
node bin/cli.js
\`\`\`
`,
  },
  'nextjs-genuine-starter': {
    'package.json': JSON.stringify(
      {
        name: 'nextjs-app',
        version: '0.1.0',
        private: true,
        scripts: {
          dev: 'next dev --webpack',
          build: 'next build',
          start: 'next start',
          lint: 'next lint',
        },
        dependencies: {
          next: '16.4.4',
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          '@next/swc-wasm-nodejs': '16.4.4',
        },
        devDependencies: {
          '@types/node': '^22.0.0',
          '@types/react': '^19.0.0',
          '@types/react-dom': '^19.0.0',
          typescript: '^5.7.0',
        },
      },
      null,
      2,
    ),
    'next.config.mjs': `/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  swcMinify: true,
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    return config;
  },
};

export default nextConfig;
`,
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          lib: ['dom', 'dom.iterable', 'esnext'],
          allowJs: true,
          skipLibCheck: true,
          strict: true,
          noEmit: true,
          esModuleInterop: true,
          module: 'esnext',
          moduleResolution: 'bundler',
          resolveJsonModule: true,
          isolatedModules: true,
          jsx: 'preserve',
          incremental: true,
          plugins: [{ name: 'next' }],
          paths: { '@/*': ['./*'] },
        },
        include: ['next-env.d.ts', '**/*.ts', '**/*.tsx', '.next/types/**/*.ts'],
        exclude: ['node_modules'],
      },
      null,
      2,
    ),
    'next-env.d.ts': `/// <reference types="next" />
/// <reference types="next/image-types/global" />

// NOTE: This file should not be edited
// see https://nextjs.org/docs/basic-features/typescript for more information.
`,
    'app/layout.tsx': `import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Next.js App | GB Coder',
  description: 'Genuine Next.js SSR running inside WebContainer',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`,
    'app/globals.css': `:root {
  --bg: #0f172a;
  --card: #1e293b;
  --border: #334155;
  --text: #f8fafc;
  --muted: #94a3b8;
  --accent: #38bdf8;
  --accent-hover: #0ea5e9;
  --success: #22c55e;
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  background-color: var(--bg);
  color: var(--text);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  line-height: 1.5;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

main {
  max-width: 800px;
  margin: 0 auto;
  padding: 2.5rem 1.5rem;
  width: 100%;
}

.header {
  margin-bottom: 2rem;
  border-bottom: 1px solid var(--border);
  padding-bottom: 1.5rem;
}

.badge {
  display: inline-block;
  background: rgba(56, 189, 248, 0.15);
  color: var(--accent);
  padding: 0.25rem 0.75rem;
  border-radius: 9999px;
  font-size: 0.8125rem;
  font-weight: 600;
  margin-bottom: 0.75rem;
  border: 1px solid rgba(56, 189, 248, 0.3);
}

.title {
  font-size: 2.25rem;
  font-weight: 700;
  letter-spacing: -0.025em;
  margin-bottom: 0.5rem;
}

.description {
  color: var(--muted);
  font-size: 1.125rem;
}

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1.5rem;
  margin-bottom: 1.5rem;
}

.card-title {
  font-size: 1.25rem;
  font-weight: 600;
  margin-bottom: 0.75rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.server-tag {
  font-size: 0.75rem;
  background: #4338ca;
  color: #e0e7ff;
  padding: 0.15rem 0.5rem;
  border-radius: 4px;
}

.client-tag {
  font-size: 0.75rem;
  background: #047857;
  color: #d1fae5;
  padding: 0.15rem 0.5rem;
  border-radius: 4px;
}

.code-box {
  background: #0b1120;
  border: 1px solid #1e293b;
  border-radius: 8px;
  padding: 0.75rem 1rem;
  font-family: monospace;
  font-size: 0.875rem;
  overflow-x: auto;
  color: #38bdf8;
}

.counter-btn {
  background: var(--accent);
  color: #0f172a;
  border: none;
  border-radius: 6px;
  padding: 0.5rem 1.25rem;
  font-weight: 600;
  cursor: pointer;
  font-size: 0.95rem;
  transition: background 0.15s ease;
}

.counter-btn:hover {
  background: var(--accent-hover);
}
`,
    'app/components/Counter.tsx': `'use client';

import { useState } from 'react';

export default function Counter() {
  const [count, setCount] = useState(0);

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginTop: '0.75rem' }}>
      <button className="counter-btn" onClick={() => setCount((c) => c + 1)}>
        Clicks: {count}
      </button>
      <span style={{ color: 'var(--muted)', fontSize: '0.875rem' }}>
        Interactive React Client Component hydrated in browser
      </span>
    </div>
  );
}
`,
    'app/page.tsx': `import Counter from './components/Counter';

export default function HomePage() {
  const serverTime = new Date().toISOString();

  return (
    <main>
      <header className="header">
        <span className="badge">WebContainer Node.js SSR</span>
        <h1 className="title">Next.js App Router</h1>
        <p className="description">
          Genuine Next.js development server running inside GB Coder WebContainer runtime.
        </p>
      </header>

      <section className="card">
        <h2 className="card-title">
          <span>Server-Side Rendered (RSC)</span>
          <span className="server-tag">RSC</span>
        </h2>
        <p style={{ color: 'var(--muted)', marginBottom: '0.5rem' }}>
          This component rendered on the Next.js server instance:
        </p>
        <div className="code-box">Server Rendered at: {serverTime}</div>
      </section>

      <section className="card">
        <h2 className="card-title">
          <span>Client Component Hydration</span>
          <span className="client-tag">use client</span>
        </h2>
        <p style={{ color: 'var(--muted)', marginBottom: '0.5rem' }}>
          Fast Refresh and state hydration work seamlessly:
        </p>
        <Counter />
      </section>

      <section className="card">
        <h2 className="card-title">
          <span>API Route Handler</span>
          <span className="server-tag">Route Handler</span>
        </h2>
        <p style={{ color: 'var(--muted)', marginBottom: '0.5rem' }}>
          Test the WebContainer server endpoint at <code>/api/health</code>:
        </p>
        <div className="code-box">GET /api/health -&gt; 200 OK &#123; status: &quot;ok&quot; &#125;</div>
      </section>
    </main>
  );
}
`,
    'app/api/health/route.ts': `export async function GET() {
  return Response.json({
    status: 'ok',
    framework: 'Next.js',
    router: 'app-router',
    runtime: 'WebContainer Node.js',
    timestamp: new Date().toISOString(),
  });
}
`,
    'README.md': `# Next.js App Router Starter

Runs with genuine Next.js in WebContainers using Webpack and WASM SWC compiler bindings.

## Development
\`\`\`bash
npm run dev
\`\`\`

## Features
- Next.js App Router
- React Server Components (RSC) & Client Hydration
- Route Handlers (\`app/api/health/route.ts\`)
- TypeScript & WebContainer Fast Refresh
`,
  },
  'astro-starter': {
    'package.json': JSON.stringify(
      {
        name: 'astro-starter',
        type: 'module',
        version: '0.0.1',
        scripts: {
          dev: 'astro dev',
          start: 'astro dev',
          build: 'astro build',
          preview: 'astro preview',
        },
        dependencies: {
          astro: '^5.4.2',
        },
      },
      null,
      2,
    ),
    'astro.config.mjs': `import { defineConfig } from 'astro/config';

// https://astro.build/config
export default defineConfig({
  server: {
    port: 4321,
    host: true,
  },
  image: {
    service: {
      entrypoint: 'astro/assets/services/noop',
    },
  },
});
`,
    'tsconfig.json': JSON.stringify(
      {
        extends: 'astro/tsconfigs/strict',
        compilerOptions: {
          jsx: 'preserve',
        },
      },
      null,
      2,
    ),
    'src/pages/index.astro': `---
import Layout from '../layouts/Layout.astro';
import Welcome from '../components/Welcome.astro';
const serverTime = new Date().toISOString();
---

<Layout title="Welcome to Astro on GB Coder">
  <main>
    <Welcome serverTime={serverTime} />
  </main>
</Layout>

<style>
  main {
    margin: auto;
    padding: 2rem;
    width: 800px;
    max-width: calc(100% - 2rem);
    color: #f8fafc;
    font-size: 18px;
    line-height: 1.6;
  }
</style>
`,
    'src/layouts/Layout.astro': `---
interface Props {
  title: string;
}

const { title } = Astro.props;
---

<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="description" content="Astro starter running inside GB Coder WebContainer" />
    <meta name="viewport" content="width=device-width" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <meta name="generator" content={Astro.generator} />
    <title>{title}</title>
  </head>
  <body>
    <slot />
  </body>
</html>

<style is:global>
  :root {
    --accent: 136, 58, 234;
    --accent-light: 224, 204, 250;
    --accent-dark: 49, 10, 101;
    --bg-gradient: linear-gradient(45deg, rgb(var(--accent)), rgb(var(--accent-light)) 30%, #0f172a 60%);
  }
  html {
    font-family: system-ui, sans-serif;
    background: #0f172a;
    background-size: 224px;
  }
  body {
    margin: 0;
    min-height: 100vh;
  }
</style>
`,
    'src/components/Welcome.astro': `---
interface Props {
  serverTime: string;
}
const { serverTime } = Astro.props;
---

<div class="welcome-card">
  <h1>Welcome to <span class="text-gradient">Astro</span></h1>
  <p class="subtitle">
    Genuine Astro content-focused architecture running inside WebContainer.
  </p>
  <div class="meta-box">
    <p><strong>Server Render Time:</strong> {serverTime}</p>
    <p><strong>Default Port:</strong> 4321</p>
    <p><strong>Island Architecture:</strong> Zero JS by default</p>
  </div>
</div>

<style>
  .welcome-card {
    background: #1e293b;
    border: 1px solid #334155;
    border-radius: 12px;
    padding: 2.5rem;
    text-align: center;
    box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5);
  }
  h1 {
    font-size: 2.5rem;
    font-weight: 700;
    line-height: 1.2;
    margin-bottom: 0.5rem;
  }
  .text-gradient {
    background-image: var(--bg-gradient);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-size: 400%;
    background-position: 0%;
  }
  .subtitle {
    color: #94a3b8;
    font-size: 1.15rem;
    margin-bottom: 2rem;
  }
  .meta-box {
    background: #0b1120;
    border: 1px solid #1e293b;
    border-radius: 8px;
    padding: 1.25rem;
    text-align: left;
    font-family: monospace;
    font-size: 0.9rem;
    color: #38bdf8;
  }
  .meta-box p {
    margin: 0.4rem 0;
  }
</style>
`,
    'src/styles/global.css': `* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}
body {
  font-family: system-ui, -apple-system, sans-serif;
  background-color: #0f172a;
  color: #f8fafc;
}
`,
    'public/favicon.svg': `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>`,
    'README.md': `# Astro Starter

Genuine Astro project with islands architecture running inside GB Coder WebContainer runtime.

## Development
\`\`\`bash
npm run dev
\`\`\`
Server listens on \`http://localhost:4321\`.
`,
  },
  'angular-starter': {
    'package.json': JSON.stringify(
      {
        name: 'angular-starter',
        version: '0.0.0',
        private: true,
        scripts: {
          ng: 'ng',
          start: 'ng serve',
          build: 'ng build',
          watch: 'ng build --watch --configuration development',
        },
        dependencies: {
          '@angular/animations': '^22.2.4',
          '@angular/common': '^22.2.4',
          '@angular/compiler': '^22.2.4',
          '@angular/core': '^22.2.4',
          '@angular/forms': '^22.2.4',
          '@angular/platform-browser': '^22.2.4',
          '@angular/platform-browser-dynamic': '^22.2.4',
          '@angular/router': '^22.2.4',
          rxjs: '~7.8.0',
          tslib: '^2.3.0',
          'zone.js': '~0.15.0',
        },
        devDependencies: {
          '@angular-devkit/build-angular': '^22.2.4',
          '@angular/cli': '^22.2.4',
          '@angular/compiler-cli': '^22.2.4',
          typescript: '~6.0.0',
        },
      },
      null,
      2,
    ),
    'angular.json': JSON.stringify(
      {
        $schema: './node_modules/@angular/cli/lib/config/schema.json',
        version: 1,
        newProjectRoot: 'projects',
        projects: {
          'angular-starter': {
            projectType: 'application',
            schematics: {},
            root: '',
            sourceRoot: 'src',
            prefix: 'app',
            architect: {
              build: {
                builder: '@angular-devkit/build-angular:browser',
                options: {
                  outputPath: 'dist/angular-starter',
                  index: 'src/index.html',
                  main: 'src/main.ts',
                  polyfills: ['zone.js'],
                  tsConfig: 'tsconfig.app.json',
                  assets: ['src/favicon.ico', 'src/assets'],
                  styles: ['src/styles.css'],
                  scripts: [],
                },
                configurations: {
                  production: {
                    budgets: [
                      {
                        type: 'initial',
                        maximumWarning: '500kb',
                        maximumError: '1mb',
                      },
                    ],
                    outputHashing: 'all',
                  },
                  development: {
                    optimization: false,
                    extractLicenses: false,
                    sourceMap: true,
                  },
                },
                defaultConfiguration: 'production',
              },
              serve: {
                builder: '@angular-devkit/build-angular:dev-server',
                configurations: {
                  production: {
                    buildTarget: 'angular-starter:build:production',
                  },
                  development: {
                    buildTarget: 'angular-starter:build:development',
                  },
                },
                defaultConfiguration: 'development',
                options: {
                  port: 4200,
                  host: '0.0.0.0',
                },
              },
            },
          },
        },
      },
      null,
      2,
    ),
    'tsconfig.json': JSON.stringify(
      {
        compileOnSave: false,
        compilerOptions: {
          outDir: './dist/out-tsc',
          strict: true,
          noImplicitOverride: true,
          noPropertyAccessFromIndexSignature: true,
          noImplicitReturns: true,
          noFallthroughCasesInSwitch: true,
          skipLibCheck: true,
          isolatedModules: true,
          esModuleInterop: true,
          experimentalDecorators: true,
          moduleResolution: 'bundler',
          importHelpers: true,
          target: 'ES2022',
          module: 'ES2022',
        },
        angularCompilerOptions: {
          enableI18nLegacyMessageIdFormat: false,
          strictInjectionParameters: true,
          strictInputAccessModifiers: true,
          strictTemplates: true,
        },
      },
      null,
      2,
    ),
    'tsconfig.app.json': JSON.stringify(
      {
        extends: './tsconfig.json',
        compilerOptions: {
          outDir: './out-tsc/app',
          types: [],
        },
        files: ['src/main.ts'],
        include: ['src/**/*.d.ts'],
      },
      null,
      2,
    ),
    'src/index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Angular Standalone App | GB Coder</title>
  <base href="/">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/x-icon" href="favicon.ico">
</head>
<body>
  <app-root></app-root>
</body>
</html>
`,
    'src/main.ts': `import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { AppComponent } from './app/app.component';

bootstrapApplication(AppComponent, appConfig)
  .catch((err) => console.error(err));
`,
    'src/app/app.config.ts': `import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
  ],
};
`,
    'src/app/app.routes.ts': `import { Routes } from '@angular/router';

export const routes: Routes = [];
`,
    'src/app/app.component.ts': `import { Component, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent {
  title = signal('Angular Standalone on GB Coder');
  count = signal(0);

  increment() {
    this.count.update(c => c + 1);
  }
}
`,
    'src/app/app.component.html': `<main class="container">
  <header class="header">
    <span class="badge">Angular 22 Standalone</span>
    <h1 class="title">{{ title() }}</h1>
    <p class="subtitle">
      Genuine Angular standalone components with reactive signals running inside WebContainer.
    </p>
  </header>

  <div class="card">
    <h2>Reactive Signals Counter</h2>
    <p>Click count: <strong>{{ count() }}</strong></p>
    <button class="btn" (click)="increment()">Increment Counter</button>
  </div>

  <div class="info-card">
    <p><strong>Dev Server Port:</strong> 4200</p>
    <p><strong>Architecture:</strong> Standalone Component (Zoneless/Zone.js compatible)</p>
    <p><strong>Workspace:</strong> angular.json configured for browser builder</p>
  </div>

  <router-outlet></router-outlet>
</main>
`,
    'src/app/app.component.css': `.container {
  max-width: 800px;
  margin: 2rem auto;
  padding: 1.5rem;
  font-family: system-ui, -apple-system, sans-serif;
  color: #f8fafc;
}
.header {
  text-align: center;
  margin-bottom: 2rem;
}
.badge {
  background: rgba(221, 0, 49, 0.15);
  color: #dd0031;
  border: 1px solid rgba(221, 0, 49, 0.3);
  padding: 0.25rem 0.75rem;
  border-radius: 9999px;
  font-size: 0.85rem;
  font-weight: 600;
}
.title {
  font-size: 2.25rem;
  margin: 0.75rem 0 0.5rem;
}
.subtitle {
  color: #94a3b8;
}
.card, .info-card {
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 12px;
  padding: 1.5rem;
  margin-bottom: 1.5rem;
}
.btn {
  background: #dd0031;
  color: white;
  border: none;
  padding: 0.6rem 1.25rem;
  border-radius: 6px;
  font-weight: 600;
  cursor: pointer;
  margin-top: 1rem;
}
.btn:hover {
  background: #b50028;
}
.info-card {
  font-family: monospace;
  color: #38bdf8;
  font-size: 0.9rem;
}
`,
    'src/styles.css': `body {
  margin: 0;
  background-color: #0f172a;
  font-family: system-ui, -apple-system, sans-serif;
}
`,
    'src/favicon.ico': '',
    'README.md': `# Angular Standalone Starter

Genuine Angular standalone application running inside GB Coder WebContainer runtime.

## Development
\`\`\`bash
npm start
\`\`\`
Server listens on \`http://localhost:4200\`.
`,
  },
};

export function getBuiltinStarterPayload(templateId: string): TemplatePayload | null {
  if (templateId === 'starter') {
    return {
      html: DEFAULT_STARTER_HTML,
      css: DEFAULT_STARTER_CSS,
      javascript: DEFAULT_STARTER_JS,
    };
  }
  if (templateId === 'empty') {
    return { files: [] };
  }
  if (templateId === 'react' || templateId === 'vue') {
    const project = createProjectOfType(templateId);
    return {
      files: project.files.map((f) => ({ path: f.path, content: f.content })),
    };
  }
  const dict = BUILTIN_STARTER_FILES[templateId];
  if (!dict) return null;
  return {
    files: Object.entries(dict).map(([path, content]) => ({ path, content })),
  };
}

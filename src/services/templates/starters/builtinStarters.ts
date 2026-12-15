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

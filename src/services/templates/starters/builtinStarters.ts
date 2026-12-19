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
  'vite-ts-starter': {
    'package.json': JSON.stringify(
      {
        name: 'vite-ts-starter',
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          dev: 'vite --host 0.0.0.0 --port 5173',
          build: 'vite build',
          preview: 'vite preview --host 0.0.0.0 --port 4173',
          typecheck: 'tsc --noEmit',
        },
        devDependencies: {
          typescript: '5.8.3',
          vite: '6.3.5',
        },
      },
      null,
      2,
    ),
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          noEmit: true,
          sourceMap: true,
          skipLibCheck: true,
        },
        include: ['src'],
      },
      null,
      2,
    ),
    'vite.config.ts': `import { defineConfig } from 'vite';

export default defineConfig({
  server: { host: '0.0.0.0', port: 5173 },
  build: { sourcemap: true },
});
`,
    'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Vite TypeScript Starter</title>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="/src/main.ts"></script>
</body>
</html>
`,
    'src/main.ts': `const app = document.querySelector<HTMLDivElement>('#app');
if (app) {
  app.innerHTML = '<h1>Vite + TypeScript</h1><p>Browser-verified build and HMR starter.</p>';
}
`,
  },
  'fastify-starter': {
    'package.json': JSON.stringify(
      {
        name: 'fastify-starter',
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          dev: 'node --watch src/server.js',
          start: 'node src/server.js',
          test: 'node --test test/server.test.js',
        },
        dependencies: {
          fastify: '5.2.1',
        },
      },
      null,
      2,
    ),
    'src/server.js': `import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';

export function buildApp() {
  const app = Fastify({ logger: false });
  app.get('/api/health', async () => ({ ok: true, framework: 'fastify' }));
  app.get('/', async () => ({ message: 'Fastify running in WebContainer' }));
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = buildApp();
  const port = Number(process.env.PORT || 3000);
  await app.listen({ port, host: '0.0.0.0' });
  console.log(\`Fastify listening on http://127.0.0.1:\${port}\`);
}
`,
    'test/server.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/server.js';

test('GET /api/health returns ok', async () => {
  const app = buildApp();
  const res = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, framework: 'fastify' });
  await app.close();
});
`,
  },
  'hono-starter': {
    'package.json': JSON.stringify(
      {
        name: 'hono-starter',
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          dev: 'node --watch src/server.js',
          start: 'node src/server.js',
          test: 'node --test test/app.test.js',
        },
        dependencies: {
          '@hono/node-server': '1.14.1',
          hono: '4.7.10',
        },
      },
      null,
      2,
    ),
    'src/app.js': `import { Hono } from 'hono';

export const app = new Hono();

app.use('*', async (c, next) => {
  await next();
  c.header('x-powered-by', 'hono-webcontainer');
});

app.get('/', (c) => c.json({ message: 'Hono running in WebContainer' }));
app.get('/api/health', (c) => c.json({ ok: true, framework: 'hono' }));
`,
    'src/server.js': `import { serve } from '@hono/node-server';
import { app } from './app.js';

const port = Number(process.env.PORT || 3000);
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(\`Hono listening on http://127.0.0.1:\${info.port}\`);
});
`,
    'test/app.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/app.js';

test('GET /api/health returns ok with middleware header', async () => {
  const res = await app.request('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), 'hono-webcontainer');
  assert.deepEqual(await res.json(), { ok: true, framework: 'hono' });
});
`,
  },
  'gatsby-starter': {
    'package.json': JSON.stringify(
      {
        name: 'gatsby-starter',
        version: '1.0.0',
        private: true,
        scripts: {
          develop: 'gatsby develop -H 0.0.0.0 -p 8000',
          build: 'gatsby build',
          serve: 'gatsby serve -H 0.0.0.0 -p 9000',
        },
        dependencies: {
          gatsby: '5.14.1',
          react: '18.3.1',
          'react-dom': '18.3.1',
        },
      },
      null,
      2,
    ),
    'gatsby-config.js': `/** @type {import('gatsby').GatsbyConfig} */
module.exports = {
  siteMetadata: {
    title: 'Gatsby Minimal Starter',
  },
  plugins: [],
};
`,
    'src/pages/index.js': `import * as React from 'react';

export default function IndexPage() {
  return (
    <main>
      <h1>Gatsby Minimal Starter</h1>
      <p>No sharp/lmdb plugins configured. Note: full Gatsby runtime relies on LMDB native bindings and may require local Node.js.</p>
    </main>
  );
}
`,
    'README.md': `# Gatsby Minimal Starter

Version-pinned Gatsby 5 starter without \`gatsby-plugin-sharp\`.

## Compatibility Note
Gatsby core uses native LMDB bindings that are unsupported or limited inside browser WebContainers. Use local Node.js for full Gatsby builds or Astro/Vite for browser-native SSG.
`,
  },
  'python-scientific-starter': {
    'requirements.txt': [
      'numpy==2.0.2',
      'pandas==2.2.3',
      'scipy==1.14.1',
      'matplotlib==3.8.4',
      'scikit-learn==1.6.1',
      'sympy==1.13.3',
      'networkx==3.4.2',
      'pytest==8.1.1',
    ].join('\n'),
    'data/sample.csv': [
      'x,y',
      '1,2.1',
      '2,4.0',
      '3,6.2',
      '4,7.9',
      '5,10.1',
    ].join('\n'),
    'analysis.py': `import json
import numpy as np
import pandas as pd
from scipy import stats
from sklearn.linear_model import LinearRegression
import sympy as sp
import networkx as nx
import matplotlib.pyplot as plt

df = pd.read_csv('data/sample.csv')
X = df[['x']].to_numpy()
y = df['y'].to_numpy()

model = LinearRegression().fit(X, y)
slope = float(model.coef_[0])
intercept = float(model.intercept_)
r_value = float(stats.linregress(df['x'], df['y']).rvalue)

sym_x = sp.Symbol('x')
deriv = str(sp.diff(sym_x**3 + 2 * sym_x, sym_x))

g = nx.Graph()
g.add_edges_from([('a', 'b'), ('b', 'c'), ('c', 'd'), ('a', 'c')])
shortest = nx.shortest_path(g, 'a', 'd')

fig, ax = plt.subplots(figsize=(4, 3))
ax.scatter(df['x'], df['y'], label='Data')
ax.plot(df['x'], model.predict(X), label='Fit')
ax.set_title('Linear Regression (Pyodide)')
ax.legend()

summary = {
    'rows': int(len(df)),
    'mean_y': float(np.mean(y)),
    'slope': round(slope, 4),
    'intercept': round(intercept, 4),
    'r_value': round(r_value, 4),
    'sympy_deriv': deriv,
    'shortest_path': shortest,
}
print(json.dumps(summary))
`,
    'test_analysis.py': `import pandas as pd
import numpy as np

def test_sample_csv_integrity():
    df = pd.read_csv('data/sample.csv')
    assert len(df) == 5
    assert list(df.columns) == ['x', 'y']
    assert float(np.mean(df['x'])) == 3.0
`,
  },
  'python-pytest-starter': {
    'pyproject.toml': `[project]
name = "python-pytest-starter"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = [
  "pytest==8.1.1",
]
`,
    'src/calc.py': `def add(a: int, b: int) -> int:
    return a + b

def factorial(n: int) -> int:
    if n < 0:
        raise ValueError("n must be non-negative")
    return 1 if n <= 1 else n * factorial(n - 1)
`,
    'tests/test_calc.py': `import pytest
from src.calc import add, factorial

def test_add():
    assert add(2, 3) == 5

def test_factorial():
    assert factorial(5) == 120

def test_factorial_negative():
    with pytest.raises(ValueError):
        factorial(-1)
`,
  },
  'python-wsgi-starter': {
    'app.py': `import json

def application(environ, start_response):
    path = environ.get('PATH_INFO', '/')
    method = environ.get('REQUEST_METHOD', 'GET')
    if path == '/api/health':
        body = json.dumps({'ok': True, 'mode': 'wsgi', 'method': method}).encode('utf-8')
        start_response('200 OK', [('Content-Type', 'application/json')])
        return [body]
    html = f"""<!doctype html>
<html><body><h1>Python WSGI Handler</h1><p>Path: {path} ({method})</p><p>Zero TCP sockets required inside Pyodide.</p></body></html>"""
    start_response('200 OK', [('Content-Type', 'text/html; charset=utf-8')])
    return [html.encode('utf-8')]
`,
    'README.md': `# Pure-Python WSGI Starter

Runs natively in Pyodide 0.27.8 via in-process PEP 3333 request dispatch (zero sockets).

Note: Flask/Django require PyPI access (blocked by sandbox CSP) and cannot bind raw TCP sockets (\`app.run()\` / \`runserver\`) inside WebAssembly.
`,
  },
  'python-asgi-starter': {
    'app.py': `import json

async def app(scope, receive, send):
    path = scope.get('path', '/')
    method = scope.get('method', 'GET')
    if path == '/api/health':
        body = json.dumps({'ok': True, 'mode': 'asgi', 'method': method}).encode('utf-8')
        await send({'type': 'http.response.start', 'status': 200, 'headers': [(b'content-type', b'application/json')]})
        await send({'type': 'http.response.body', 'body': body})
        return
    html = f"<!doctype html><html><body><h1>Python ASGI Handler</h1><p>Path: {path} ({method})</p></body></html>".encode('utf-8')
    await send({'type': 'http.response.start', 'status': 200, 'headers': [(b'content-type', b'text/html; charset=utf-8')]})
    await send({'type': 'http.response.body', 'body': html})
`,
    'README.md': `# Pure-Python ASGI Starter

Runs natively in Pyodide 0.27.8 via in-process ASGI 3.0 async dispatch (zero sockets).

Note: FastAPI/Uvicorn require PyPI wheels (blocked by sandbox CSP) and cannot bind raw TCP sockets in browser WASM.
`,
  },
  'php-mvc-starter': {
    'composer.json': JSON.stringify(
      {
        name: 'gb-coder/php-mvc-starter',
        description: 'Pure-PHP 8.3 PSR-4 MVC starter with routing, sessions, and PDO SQLite',
        require: { php: '^8.3' },
        autoload: { 'psr-4': { 'App\\\\': 'src/' } },
      },
      null,
      2,
    ),
    'src/Database.php': `<?php
namespace App;

use PDO;

class Database {
    private PDO $pdo;

    public function __construct(string $path = '/www/app.sqlite') {
        $this->pdo = new PDO('sqlite:' . $path);
        $this->pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->pdo->exec('CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)');
    }

    public function all(): array {
        return $this->pdo->query('SELECT id, title FROM notes ORDER BY id DESC')->fetchAll(PDO::FETCH_ASSOC);
    }

    public function add(string $title): void {
        $stmt = $this->pdo->prepare('INSERT INTO notes (title) VALUES (:t)');
        $stmt->execute([':t' => $title]);
    }
}
`,
    'src/Router.php': `<?php
namespace App;

class Router {
    public static function autoload(string $class): void {
        if (str_starts_with($class, 'App\\\\')) {
            $rel = str_replace('\\\\', '/', substr($class, 4));
            $file = __DIR__ . '/' . $rel . '.php';
            if (is_file($file)) require_once $file;
        }
    }
}
`,
    'index.php': `<?php
require_once __DIR__ . '/src/Router.php';
spl_autoload_register([\\App\\Router::class, 'autoload']);
session_start();

$db = new \\App\\Database();
$path = parse_url($_SERVER['HTTP_X_GB_ORIGINAL_URI'] ?? $_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($path === '/api/health') {
    header('Content-Type: application/json');
    echo json_encode(['ok' => true, 'php' => PHP_VERSION, 'notes' => count($db->all())]);
    exit;
}

if ($method === 'POST' && $path === '/notes') {
    $title = trim((string)($_POST['title'] ?? ''));
    if ($title !== '') {
        $db->add($title);
        $_SESSION['flash'] = 'Saved: ' . $title;
    }
}

$notes = $db->all();
$flash = $_SESSION['flash'] ?? '';
header('Content-Type: text/html; charset=utf-8');
?>
<!doctype html>
<html>
<body>
  <h1>PHP 8.3 MVC Starter</h1>
  <?php if ($flash): ?><p data-flash="1"><?= htmlspecialchars($flash) ?></p><?php endif; ?>
  <form method="POST" action="/notes">
    <input name="title" placeholder="New note" />
    <button type="submit">Add</button>
  </form>
  <ul>
    <?php foreach ($notes as $n): ?>
      <li><?= htmlspecialchars($n['title']) ?></li>
    <?php endforeach; ?>
  </ul>
</body>
</html>
`,
    'cli.php': `<?php
$input = defined('GB_STDIN_DATA') ? trim((string)GB_STDIN_DATA) : '';
echo json_encode(['argv' => array_slice($argv ?? [], 1), 'stdin' => $input, 'cwd' => getcwd()]);
`,
  },
  'wordpress-theme-plugin-starter': {
    'blueprint.json': JSON.stringify(
      {
        siteTitle: 'GB Coder WP Site',
        activatePlugin: 'gb-demo/gb-demo.php',
        activateTheme: 'gb-theme',
      },
      null,
      2,
    ),
    'wp-content/plugins/gb-demo/gb-demo.php': `<?php
/**
 * Plugin Name: GB Demo Plugin
 * Version: 1.0.0
 * Description: Local WordPress Playground demo plugin.
 */
add_filter('the_content', function ($content) {
    return $content . '<p data-gb-plugin="1">GB Demo Plugin Active</p>';
});
`,
    'wp-content/themes/gb-theme/style.css': `/*
Theme Name: GB Theme
Version: 1.0.0
*/
body { font-family: system-ui, sans-serif; padding: 2rem; }
`,
    'wp-content/themes/gb-theme/index.php': `<?php
?><!doctype html>
<html>
<head><meta charset="utf-8"><title><?php bloginfo('name'); ?></title><?php wp_head(); ?></head>
<body>
  <h1><?php bloginfo('name'); ?></h1>
  <p data-gb-theme="1">Custom Theme Ready</p>
  <?php wp_footer(); ?>
</body>
</html>
`,
  },
  'ruby-starter': {
    'Gemfile': `source 'https://rubygems.org'
ruby '3.4'
# Pure-Ruby vendored libraries live under vendor/*/lib
`,
    'lib/greeter.rb': `module Greeter
  def self.greet(name)
    "hello:#{name}"
  end
end
`,
    'vendor/mini_slug/lib/mini_slug.rb': `module MiniSlug
  def self.slugify(text)
    text.to_s.downcase.gsub(/[^a-z0-9]+/, '-').gsub(/^-|-$/, '')
  end
end
`,
    'main.rb': `require 'json'
require 'greeter'
require 'mini_slug'

input = $stdin.read.to_s.strip
puts JSON.generate({
  ruby: RUBY_VERSION,
  greet: Greeter.greet(ARGV[0] || 'world'),
  slug: MiniSlug.slugify(input.empty? ? 'Ruby WASM Demo' : input),
  cwd: Dir.pwd,
})
`,
  },
  'ruby-rack-starter': {
    'app.rb': `require 'json'

APP = lambda do |env|
  path = env['PATH_INFO'] || '/'
  method = env['REQUEST_METHOD'] || 'GET'
  if path == '/api/health'
    body = JSON.generate({ ok: true, mode: 'rack', method: method, ruby: RUBY_VERSION })
    return [200, { 'content-type' => 'application/json' }, [body]]
  end
  html = "<!doctype html><html><body><h1>Ruby Rack Handler</h1><p>#{method} #{path}</p></body></html>"
  [200, { 'content-type' => 'text/html; charset=utf-8' }, [html]]
end
`,
    'config.ru': `require_relative 'app'
run APP
`,
  },
  // MR-10 Native Runtimes
  'micropython-starter': {
    'main.py': `# runtime: micropython
import sys
import ujson

data = {"runtime": "micropython", "version": sys.version, "sum": sum(range(1, 11))}
print("MICROPYTHON_OK:", ujson.dumps(data))
`,
    'micropython.json': JSON.stringify({ runtime: 'micropython', version: '1.29.0-6' }, null, 2),
    'README.md': `# MicroPython WASM Starter\n\nPinned runtime: @micropython/micropython-webassembly-pyscript@1.29.0-6.\n\nExpected output:\nMICROPYTHON_OK: {"runtime": "micropython", ..., "sum": 55}\n`,
  },
  'quickjs-starter': {
    'main.js': `// QuickJS WASM (0.32.0) isolated ES2023 sandbox
const nums = [10, 20, 12];
const total = nums.reduce((a, b) => a + b, 0);
console.log(JSON.stringify({ runtime: "quickjs-wasm", version: "0.32.0", total }));
`,
    'README.md': `# QuickJS WASM Starter\n\nPinned runtime: quickjs-emscripten-core@0.32.0.\n\nExpected output:\n{"runtime":"quickjs-wasm","version":"0.32.0","total":42}\n`,
  },
  'lua-wasmoon-starter': {
    'main.lua': `-- Wasmoon (Lua 5.4 WASM, 1.16.0)
local total = 0
for i = 1, 10 do
  total = total + i
end
print("LUA54_OK:" .. _VERSION .. ":sum=" .. tostring(total))
`,
    'README.md': `# Lua 5.4 (Wasmoon) Starter\n\nPinned runtime: wasmoon@1.16.0 (Lua 5.4).\n\nExpected output:\nLUA54_OK:Lua 5.4:sum=55\n`,
  },
  'fengari-lua-starter': {
    'main.lua': `-- Fengari (Lua 5.3 pure JS, 0.1.4)
local items = { "alpha", "beta", "gamma" }
print("LUA53_OK:" .. _VERSION .. ":" .. table.concat(items, ","))
`,
    'README.md': `# Lua 5.3 (Fengari) Starter\n\nPinned runtime: fengari-web@0.1.4 (Lua 5.3 pure-JS).\n\nExpected output:\nLUA53_OK:Lua 5.3:alpha,beta,gamma\n`,
  },
  'webr-stats-starter': {
    'main.R': `# webR 0.6.1 (R compiled to WASM)
values <- c(10, 20, 30, 40, 50)
cat(sprintf("WEBR_OK:mean=%.1f:sd=%.2f\\n", mean(values), sd(values)))
`,
    'README.md': `# R (webR) Statistical Starter\n\nPinned runtime: webR v0.6.1 (repo.r-wasm.org curated packages: ggplot2, dplyr, tidyr, readr).\n\nExpected output:\nWEBR_OK:mean=30.0:sd=15.81\n`,
  },
  'swi-prolog-starter': {
    'main.pl': `% SWI-Prolog WASM (swipl-wasm 8.3.1)
parent(alice, bob).
parent(bob, carol).
grandparent(X, Z) :- parent(X, Y), parent(Y, Z).

:- initialization(main).
main :-
    grandparent(alice, Who),
    format("PROLOG_OK:grandparent=~w~n", [Who]),
    halt.
`,
    'README.md': `# SWI-Prolog WASM Starter\n\nPinned runtime: swipl-wasm@8.3.1.\n\nExpected output:\nPROLOG_OK:grandparent=carol\n`,
  },
  'wasi-precompiled-starter': {
    'README.md': `# Precompiled WASI Preview 1 Module Guide\n\nExecute precompiled wasm32-wasi / wasm32-wasip1 binaries via @wasmer/sdk@0.8.0.\n\nNote: Rust, Go, TinyGo, Zig, and Swift source compilation is unsupported client-side.\nBuild your .wasm binary locally (for example: cargo build --target wasm32-wasip1 --release), then upload and run it in Runtime Manager.\n`,
  },
  // MR-11 Embedded Browser Databases
  'sqlite-wasm-starter': {
    'schema.sql': `-- SQLite WASM 3.55.0-build1 (Apache-2.0 AND Blessing)
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0
);
INSERT INTO tasks (title, done) VALUES
  ('Inspect schema', 1),
  ('Run parameterized query', 0);
SELECT id, title, done FROM tasks ORDER BY id;
`,
    'README.md': `# SQLite WASM Starter\n\nPinned engine: @sqlite.org/sqlite-wasm@3.55.0-build1.\nOpen the Database sidebar panel, create a SQLite database, and run schema.sql.\n\nExpected output: 2 rows returned from tasks table.\n`,
  },
  'pglite-starter': {
    'schema.sql': `-- PGlite 0.6.3 (PostgreSQL WASM, Apache-2.0 AND PostgreSQL)
CREATE TABLE IF NOT EXISTS notes (
  id SERIAL PRIMARY KEY,
  meta JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO notes (meta) VALUES ('{"tag":"local","ok":true}'::jsonb) RETURNING id, meta;
SELECT id, meta->>'tag' AS tag FROM notes WHERE meta->>'ok' = 'true';
`,
    'README.md': `# PGlite (PostgreSQL WASM) Starter\n\nPinned engine: @electric-sql/pglite@0.6.3.\nOpen the Database sidebar panel, create a PGlite database, and run schema.sql.\n\nExpected output: 1 row with tag = 'local'.\n`,
  },
  'duckdb-parquet-starter': {
    'analytics.sql': `-- DuckDB-WASM 1.32.0 (MIT)
CREATE TABLE sales AS
SELECT * FROM (VALUES
  ('North', 1200),
  ('South', 950),
  ('North', 800),
  ('West', 1500)
) AS t(region, revenue);
SELECT region, SUM(revenue) AS total_revenue
FROM sales
GROUP BY region
ORDER BY total_revenue DESC;
`,
    'README.md': `# DuckDB-WASM Analytics Starter\n\nPinned engine: @duckdb/duckdb-wasm@1.32.0.\nOpen the Database sidebar panel, create a DuckDB-WASM database, and run analytics.sql.\n\nExpected output: North=2000, West=1500, South=950.\n`,
  },
  // MR-12 Browser-Side Compilers
  'assemblyscript-wasm-starter': {
    'assembly/math.as': `export function add(a: i32, b: i32): i32 {\n  return a + b;\n}\n`,
    'assembly/index.as': `import { add } from "./math";\n\nexport function compute(x: i32): i32 {\n  return add(x, 21);\n}\n`,
    'README.md': `# AssemblyScript WASM Starter\n\nPinned compiler: assemblyscript@0.28.21 (Apache-2.0).\nOpen Runtime Manager -> Workflows & Tooling -> Compiler and click Compile & Run.\n\nExpected output: valid .wasm and .wat artifacts exporting add and compute.\n`,
  },
  'wat-wabt-starter': {
    'main.wat': `(module\n  (func (export "add") (param i32 i32) (result i32)\n    local.get 0\n    local.get 1\n    i32.add))\n`,
    'README.md': `# WebAssembly Text (WAT) Starter\n\nPinned compiler: wabt@1.0.39 (Apache-2.0).\nOpen Runtime Manager -> Workflows & Tooling -> Compiler and click Compile & Run.\n\nExpected output: valid .wasm binary exporting add(i32, i32) -> i32.\n`,
  },
  'clang-c-wasi-starter': {
    'main.c': `#include <stdio.h>\n\nint main(void) {\n  printf("Hello from browser Clang C!\\n");\n  return 0;\n}\n`,
    'README.md': `# C (Clang 22 WASI) Starter\n\nPinned compiler: @live-codes/clang-wasm@0.3.0 (LLVM/Clang 22.1.8, MIT).\nNote: ~29 MB lazy download on first compile.\n\nExpected output:\nHello from browser Clang C!\n`,
  },
  'clang-cpp-wasi-starter': {
    'main.cpp': `#include <iostream>\n#include <vector>\n\nint main() {\n  std::vector<int> xs{10, 20, 12};\n  int sum = 0;\n  for (int x : xs) sum += x;\n  std::cout << "CPP_SUM=" << sum << std::endl;\n  return 0;\n}\n`,
    'README.md': `# C++20 (Clang 22 WASI) Starter\n\nPinned compiler: @live-codes/clang-wasm@0.3.0 (LLVM/Clang 22.1.8, MIT).\nNote: ~29 MB lazy download on first compile.\n\nExpected output:\nCPP_SUM=42\n`,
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

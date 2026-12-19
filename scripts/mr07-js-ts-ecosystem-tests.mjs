/**
 * MR-07 Targeted Unit & Static Verification Suite:
 * Advanced JavaScript/TypeScript Ecosystem & Lazy TerminalTab Lifecycle
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr07-tests-'));

async function bundleAndImport(entryRelPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    sourcemap: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-webcontainer',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
            path: '@webcontainer/api',
            namespace: 'stub',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const WebContainer = { boot: async () => { throw new Error("stub"); } };',
            loader: 'js',
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const pd = await bundleAndImport('src/services/import/projectDetection.ts', 'pd.mjs');
  const pcd = await bundleAndImport('src/services/webcontainer/projectCommandDetection.ts', 'pcd.mjs');
  const diag = await bundleAndImport('src/services/webcontainer/jsEcosystemDiagnostics.ts', 'diag.mjs');
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');
  const starters = await bundleAndImport('src/services/templates/starters/builtinStarters.ts', 'starters.mjs');
  const catalog = await bundleAndImport('src/services/templates/templateCatalogData.ts', 'catalog.mjs');

  await test('T01: TerminalTab removes eager boot on open and routes through RuntimeSupervisor/TerminalRouter', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/components/Console/TerminalTab.tsx'), 'utf8');
    assert.ok(src.includes('defaultRuntimeSupervisor.start('), 'TerminalTab must route boot through defaultRuntimeSupervisor.start');
    assert.ok(src.includes('defaultTerminalRouter.registerSession('), 'TerminalTab must register live PTY sessions in defaultTerminalRouter');
    assert.ok(src.includes('defaultTerminalRouter.sendInput('), 'TerminalTab must route input through defaultTerminalRouter.sendInput');
    assert.ok(src.includes('defaultTerminalRouter.interrupt('), 'TerminalTab must route Ctrl+C through defaultTerminalRouter.interrupt');
    assert.ok(src.includes('if (autoStartProject) {\n        void initWebContainerSession(') || src.includes('if (autoStartProject) {\r\n        void initWebContainerSession('), 'TerminalTab must only auto-boot when autoStartProject is true');
    assert.ok(src.includes('data-testid="terminal-start-runtime-btn"'), 'TerminalTab must expose explicit Start WebContainer action button');
    assert.ok(src.includes('[autoStartProject, isWebContainerSupported, projectId]'), 'initWebContainerSession must include autoStartProject in deps');
  });

  await test('T02: All 18 JS/TS ecosystem frameworks are present in compatibility matrix and webcontainer catalog', () => {
    const expected = [
      'react', 'vue', 'angular', 'svelte', 'solid', 'preact',
      'nextjs', 'nuxt', 'sveltekit', 'remix',
      'astro', 'gatsby', 'vite',
      'express', 'fastify', 'nestjs', 'hono', 'koa',
    ];
    const matrixIds = diag.JS_TS_ECOSYSTEM_MATRIX.map((e) => e.id);
    const wcDesc = rt.defaultRuntimeRegistry.get('webcontainer');
    assert.ok(wcDesc, 'webcontainer descriptor must exist');
    for (const id of expected) {
      assert.ok(matrixIds.includes(id), `Missing ${id} in JS_TS_ECOSYSTEM_MATRIX`);
      assert.ok(wcDesc.capabilities.framework.frameworks.includes(id), `Missing ${id} in webcontainer descriptor frameworks`);
    }
  });

  await test('T03: Accurate detection for React Router v7, SolidJS, Preact, Gatsby, Vite, Fastify, NestJS, Hono, Koa', () => {
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { '@react-router/dev': '^7.0.0', react: '^19.0.0' } }) },
        { path: 'react-router.config.ts', content: 'export default {};' },
      ]).primaryFramework,
      'remix',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { 'solid-js': '^1.9.0' }, devDependencies: { 'vite-plugin-solid': '^2.11.0', vite: '^6.0.0' } }) },
      ]).primaryFramework,
      'solid',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { preact: '^10.25.0' }, devDependencies: { '@preact/preset-vite': '^2.9.0', vite: '^6.0.0' } }) },
      ]).primaryFramework,
      'preact',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { gatsby: '5.14.1', react: '18.3.1' } }) },
        { path: 'gatsby-config.js', content: 'module.exports = {};' },
      ]).primaryFramework,
      'gatsby',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ devDependencies: { vite: '6.3.5', typescript: '5.8.3' } }) },
        { path: 'vite.config.ts', content: 'export default {};' },
      ]).primaryFramework,
      'vite',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { fastify: '5.2.1' } }) },
      ]).primaryFramework,
      'fastify',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { '@nestjs/core': '^11.0.0', '@nestjs/common': '^11.0.0' } }) },
        { path: 'nest-cli.json', content: '{}' },
      ]).primaryFramework,
      'nestjs',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { hono: '4.7.10', '@hono/node-server': '1.14.1' } }) },
      ]).primaryFramework,
      'hono',
    );
    assert.equal(
      pd.detectFramework([
        { path: 'package.json', content: JSON.stringify({ dependencies: { koa: '^2.15.0' } }) },
      ]).primaryFramework,
      'koa',
    );
  });

  await test('T04: Package manager, workspace commands, start:dev, typecheck, test, and env file detection', () => {
    const info = pcd.detectProjectCommands([
      {
        path: 'package.json',
        language: 'json',
        content: JSON.stringify({
          packageManager: 'pnpm@9.15.0',
          workspaces: ['packages/*', 'apps/*'],
          scripts: { 'start:dev': 'nest start --watch', build: 'tsc', test: 'node --test' },
          devDependencies: { typescript: '5.8.3' },
        }),
      },
      { path: 'tsconfig.json', language: 'json', content: '{}' },
      { path: 'pnpm-workspace.yaml', language: 'yaml', content: 'packages:\n  - apps/*\n' },
      { path: '.env.example', language: 'text', content: 'PORT=3000\n' },
    ]);
    assert.equal(info.packageManager, 'pnpm');
    assert.equal(info.isWorkspace, true);
    assert.equal(info.devCommand, 'pnpm start:dev');
    assert.equal(info.testCommand, 'pnpm test');
    assert.equal(info.typecheckCommand, 'npx tsc --noEmit');
    assert.equal(info.workspaceCommand('@app/web', 'build'), 'pnpm --filter @app/web build');
    assert.deepEqual(info.envFiles, ['.env.example']);
    assert.ok(info.supportedActions.includes('typecheck'));
  });

  await test('T05: Yarn Berry PnP and conflicting lockfiles produce actionable diagnostics', () => {
    const info = pcd.detectProjectCommands([
      { path: 'package.json', language: 'json', content: JSON.stringify({ packageManager: 'yarn@4.5.0', dependencies: { vite: '6.3.5' } }) },
      { path: 'yarn.lock', language: 'text', content: '__metadata:\n  version: 8\n' },
      { path: 'package-lock.json', language: 'json', content: '{}' },
    ]);
    assert.equal(info.hasConflictingLockfiles, true);
    assert.equal(info.compatibilityStatus, 'unsupported_version');
    assert.match(info.runtimeWarning || '', /nodeLinker/i);
  });

  await test('T06: Compatibility inspector flags native deps, OS APIs, Turbopack, Gatsby sharp, Hono edge, NestJS metadata', () => {
    const issues = diag.inspectJsEcosystemCompatibility([
      {
        path: 'package.json',
        language: 'json',
        content: JSON.stringify({
          scripts: { dev: 'next dev --turbo' },
          dependencies: {
            sharp: '^0.33.0',
            lmdb: '^3.0.0',
            'gatsby-plugin-sharp': '^5.14.0',
            hono: '4.7.10',
            '@nestjs/core': '^11.0.0',
            astro: '^7.0.0',
          },
        }),
      },
      { path: 'tsconfig.json', language: 'json', content: JSON.stringify({ compilerOptions: {} }) },
      { path: 'src/worker.js', language: 'javascript', content: "import cluster from 'node:cluster';\nconsole.log(cluster.isPrimary);\n" },
    ]);
    const codes = new Set(issues.map((i) => i.code));
    assert.ok(codes.has('NATIVE_DEPENDENCY'));
    assert.ok(codes.has('TURBOPACK_UNSUPPORTED'));
    assert.ok(codes.has('GATSBY_NATIVE_PLUGIN'));
    assert.ok(codes.has('HONO_EDGE_ONLY'));
    assert.ok(codes.has('NESTJS_METADATA_MISSING'));
    assert.ok(codes.has('ASTRO_NODE_ENGINE'));
    assert.ok(codes.has('UNSUPPORTED_OS_API'));
  });

  await test('T07: Log diagnostics delegate to existing Next.js/Angular/Astro modules and cover new ecosystems', () => {
    assert.equal(diag.diagnoseJsEcosystemOutput('Turbopack is currently not supported', 'nextjs')?.framework, 'nextjs');
    assert.equal(diag.diagnoseJsEcosystemOutput('Cannot find "angular.json"', 'angular')?.framework, 'angular');
    assert.equal(diag.diagnoseJsEcosystemOutput('could not load the "sharp" module', 'astro')?.framework, 'astro');
    assert.equal(diag.diagnoseJsEcosystemOutput("Cannot find module '@hono/node-server'", 'hono')?.category, 'missing_adapter');
    assert.equal(diag.diagnoseJsEcosystemOutput('error TS2322: Type string is not assignable', 'vite')?.category, 'typescript_error');
    assert.equal(diag.diagnoseJsEcosystemOutput('Error: listen EADDRINUSE: address already in use', 'fastify')?.category, 'port_conflict');
    assert.equal(diag.diagnoseJsEcosystemOutput('SyntaxError: Cannot use import statement outside a module', 'koa')?.category, 'module_format_mismatch');
  });

  await test('T08: WebContainer licensing gate blocks unauthorized commercial production distribution', () => {
    const wcDesc = rt.defaultRuntimeRegistry.get('webcontainer');
    assert.equal(wcDesc.license.commercialUseStatus, 'review-required');
    assert.equal(wcDesc.license.redistributionStatus, 'review-required');
    assert.match(wcDesc.license.upstreamSource, /webcontainers\.io\/guides\/commercial-usage/);
    const authBlocked = rt.defaultRuntimeRegistry.authorizeRuntimeExecution(
      'webcontainer',
      { projectId: 'lic-check', intent: 'terminal', files: [], trustLevel: 'trusted' },
      { requireApprovedLicense: true },
    );
    assert.equal(authBlocked.allowed, false);
  });

  await test('T09: New builtin starters are version-pinned, lazy (autoStart: false), and registered', () => {
    for (const id of ['vite-ts-starter', 'fastify-starter', 'hono-starter', 'gatsby-starter']) {
      const entry = catalog.BUILTIN_REGISTRY_ENTRIES.find((e) => e.descriptor.id === id);
      assert.ok(entry, `Catalog missing ${id}`);
      assert.equal(entry.descriptor.startupConfig.autoStart, false, `${id} must stay lazy (autoStart: false)`);
      const payload = starters.getBuiltinStarterPayload(id);
      assert.ok(payload && payload.files && payload.files.length >= 3, `Payload missing/empty for ${id}`);
      const pkg = JSON.parse(payload.files.find((f) => f.path === 'package.json').content);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const [k, v] of Object.entries(deps)) {
        assert.match(v, /^\d+\.\d+\.\d+$/, `Dependency ${k} in ${id} must be exact-pinned, got ${v}`);
      }
    }
  });

  console.log(`\nALL ${passed}/${passed} MR-07 targeted tests passed.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

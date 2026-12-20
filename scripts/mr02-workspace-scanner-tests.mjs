/**
 * MR-02 Targeted Verification Suite — Passive Project Scanner, Manifest Parsers,
 * Project Graph Builder & Corrected Registry Support Classifications.
 *
 * Usage: node scripts/mr02-workspace-scanner-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(process.cwd());
const tempDir = mkdtempSync(join(tmpdir(), 'gbcoder-mr02-'));

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error('Network calls are forbidden during passive MR-02 scanning');
};

const outfile = join(tempDir, 'mr02-bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './src/services/runtime/index.ts';
    `,
    resolveDir: ROOT,
    sourcefile: 'mr02-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  logLevel: 'silent',
});

const {
  defaultRuntimeRegistry,
  validateRuntimeDescriptor,
  RUNTIME_DESCRIPTORS,
  WorkspaceScanner,
  ProjectGraphBuilder,
  parseManifestFile,
  scanAndBuildProjectGraph,
} = await import(pathToFileURL(outfile).href);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const f = (path, content = '', language = 'plaintext') => ({ path, content, language });

describe('MR-02 — Passive Project Scanner & Monorepo Detection', () => {
  test('1. Corrected MR-01 support classifications reject source-inspection-only verified status', () => {
    assert.equal(defaultRuntimeRegistry.getBySupportLevel('verified-full').length, 0);
    assert.equal(defaultRuntimeRegistry.getBySupportLevel('verified-partial').length, 0);

    for (const id of ['webcontainer', 'pyodide', 'php-wasm', 'wordpress-playground', 'jq-wasm']) {
      const desc = defaultRuntimeRegistry.get(id);
      assert.equal(desc.supportLevel, 'experimental');
      assert.ok(desc.evidence.historicalEvidence?.length > 0, `${id} should preserve historical evidence`);
      for (const h of desc.evidence.historicalEvidence) {
        assert.equal(existsSync(join(ROOT, h.ref)), true, `Missing historical ref ${h.ref}`);
      }
    }

    const base = RUNTIME_DESCRIPTORS.find((d) => d.id === 'pyodide');
    const rejected = validateRuntimeDescriptor({
      ...base,
      id: 'bad-verified',
      supportLevel: 'verified-partial',
      evidence: {
        testedVersions: ['0.27.8'],
        testedBrowsers: [],
        verificationMethod: 'source-inspection',
        evidenceRefs: ['src/services/nativeRuntime/adapters/pyodideWorkerAdapter.ts'],
      },
    });
    assert.equal(rejected.valid, false);
    assert.match(rejected.errors.join(' '), /source-inspection or unit-test alone cannot certify real browser execution/i);
  });

  test('2. Node/Vite single-language scan builds deterministic RunTargets and task deps', () => {
    const files = [
      f(
        'package.json',
        JSON.stringify({
          name: 'web-app',
          scripts: {
            dev: 'vite',
            build: 'vite build',
            test: 'vitest run',
            ci: 'npm run build && npm run test',
          },
          dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
          devDependencies: { vite: '^6.0.0', typescript: '^5.5.0' },
        }),
        'json',
      ),
      f('pnpm-lock.yaml', 'lockfileVersion: 9.0', 'yaml'),
      f('index.html', '<html></html>', 'html'),
      f('src/main.tsx', 'console.log(1)', 'typescript'),
    ];

    const scan = WorkspaceScanner.scan({ projectId: 'node-demo', sourceKind: 'local', files });
    assert.equal(scan.isEmpty, false);
    assert.equal(scan.isMonorepo, false);
    assert.equal(scan.isMixedLanguage, false);
    assert.equal(scan.executedCode, false);
    assert.equal(scan.networkRequests, 0);
    assert.equal(scan.subprojects.length, 1);

    const sp = scan.subprojects[0];
    assert.ok(sp.packageManagers.includes('pnpm'));
    assert.ok(sp.languages.includes('typescript'));
    assert.equal(sp.support.editorSupport, 'supported');
    assert.equal(sp.support.compilationSupport, 'browser-wasm');

    const graph = ProjectGraphBuilder.build(scan);
    const devTarget = graph.runTargets.find((t) => t.name === 'dev');
    const ciTarget = graph.runTargets.find((t) => t.name === 'ci');
    assert.equal(devTarget?.kind, 'dev-server');
    assert.ok(devTarget?.candidateEngineIds.includes('webcontainer'));
    assert.equal(ciTarget?.dependsOn.length, 2);
    assert.equal(graph.circularDependencies.length, 0);
    assert.equal(fetchCalls, 0);
  });

  test('3. Python scan flags unsupported native dependencies and discovers candidate engines', () => {
    const files = [
      f('pyproject.toml', '[tool.poetry]\nname = "ml-api"\n[tool.poetry.dependencies]\npython = "^3.12"\nfastapi = "^0.115"\n', 'toml'),
      f('requirements.txt', 'torch==2.5.0\npsycopg2-binary==2.9.9\npytest==8.3.0\n'),
      f('main.py', 'print("hi")', 'python'),
    ];
    const scan = WorkspaceScanner.scan({ projectId: 'py-demo', sourceKind: 'github', files });
    assert.equal(scan.trustLevel, 'untrusted');
    const sp = scan.subprojects[0];
    assert.equal(sp.hasNativeDependencyWarnings, true);
    assert.ok(sp.frameworks.includes('fastapi'));
    assert.ok(sp.databaseHints.includes('postgresql'));

    const graph = scanAndBuildProjectGraph(scan);
    assert.ok(graph.candidateEngines.some((e) => e.engineId === 'pyodide'));
    assert.ok(graph.candidateEngines.some((e) => e.engineId === 'micropython-wasm'));
    const entryTarget = graph.runTargets.find((t) => t.name === 'main.py');
    assert.ok(entryTarget.ambiguityReasons.some((r) => /Multiple candidate engines/i.test(r)));
  });

  test('4. Mixed-language monorepo detects subprojects, database target, and distinct support matrices', () => {
    const files = [
      f('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - services/*\n', 'yaml'),
      f('apps/web/package.json', JSON.stringify({ name: '@mono/web', scripts: { dev: 'vite' }, dependencies: { react: '^18.0.0' } }), 'json'),
      f('services/api/requirements.txt', 'flask==3.0.0\n'),
      f('services/api/app.py', 'from flask import Flask\n', 'python'),
      f('crates/core/Cargo.toml', '[package]\nname = "core"\n[dependencies]\nserde = "1.0"\n', 'toml'),
      f('crates/core/src/lib.rs', 'pub fn x() {}', 'rust'),
      f('services/api/schema.sql', 'CREATE TABLE users (id INT);', 'sql'),
    ];

    const scan = WorkspaceScanner.scan({ projectId: 'mono', sourceKind: 'zip', files });
    assert.equal(scan.isMonorepo, true);
    assert.equal(scan.isMixedLanguage, true);
    assert.ok(scan.workspaceConfigs.some((c) => c.kind === 'pnpm-workspace.yaml'));

    const rustSp = scan.subprojects.find((s) => s.rootPath === 'crates/core');
    assert.ok(rustSp);
    assert.equal(rustSp.support.editorSupport, 'syntax-only');
    assert.equal(rustSp.support.compilationSupport, 'unsupported');
    assert.equal(rustSp.support.runtimeSupport, 'unsupported');

    const graph = ProjectGraphBuilder.build(scan);
    assert.ok(graph.runTargets.some((t) => t.kind === 'database'));
    assert.ok(graph.candidateEngines.some((e) => e.engineId === 'webcontainer'));
    assert.ok(graph.candidateEngines.some((e) => e.engineId === 'pyodide'));
  });

  test('5. All required manifest parsers execute passively and accurately', () => {
    assert.equal(parseManifestFile('composer.json', '{"require":{"laravel/framework":"^11.0"}}').frameworkHints[0], 'laravel');
    assert.equal(parseManifestFile('Gemfile', 'gem "rails", "~> 7.2"').frameworkHints[0], 'rails');
    assert.equal(parseManifestFile('Cargo.toml', '[workspace]\nmembers = ["a", "b"]\n').workspaces.length, 2);
    assert.equal(parseManifestFile('go.mod', 'module example.com/app\nrequire (\n  github.com/gin-gonic/gin v1.10.0\n)\n').dependencies['github.com/gin-gonic/gin'], 'v1.10.0');
    assert.equal(parseManifestFile('pom.xml', '<project><dependencies><dependency><artifactId>spring-boot</artifactId></dependency></dependencies></project>').frameworkHints[0], 'spring-boot');
    assert.equal(parseManifestFile('build.gradle.kts', 'plugins { id("org.springframework.boot") }').languages[0], 'kotlin');
    assert.equal(parseManifestFile('App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Serilog" Version="4.0.0" /></ItemGroup></Project>').dependencies.Serilog, '4.0.0');
    assert.equal(parseManifestFile('App.sln', 'Project("{FAE04EC0}") = "App", "src\\App\\App.csproj", "{1}"').workspaces[0], 'src/App/App.csproj');
    assert.equal(parseManifestFile('pubspec.yaml', 'name: demo\nflutter:\n  uses-material-design: true\n').frameworkHints[0], 'flutter');
    assert.equal(parseManifestFile('Package.swift', 'import PackageDescription\n.package(url: "vapor")').frameworkHints[0], 'vapor');
    assert.equal(parseManifestFile('build.zig', 'const std = @import("std");').languages[0], 'zig');
    assert.ok(parseManifestFile('CMakeLists.txt', 'add_executable(my_app main.cpp)').scripts.my_app);
    assert.ok(parseManifestFile('Makefile', 'build:\n\techo ok\ntest:\n\techo t\n').scripts.test);
    assert.ok(parseManifestFile('Dockerfile', 'FROM node:22').nativeDependencyWarnings.length > 0);
  });

  test('6. Malformed manifests, conflicting lockfiles, empty projects, and circular dependencies', () => {
    const emptyScan = WorkspaceScanner.scan({ projectId: 'empty', files: [] });
    assert.equal(emptyScan.isEmpty, true);
    assert.equal(emptyScan.subprojects.length, 0);

    const conflictScan = WorkspaceScanner.scan({
      projectId: 'conflict',
      files: [
        f('package.json', '{ invalid json', 'json'),
        f('package-lock.json', '{}', 'json'),
        f('yarn.lock', '', 'plaintext'),
      ],
    });
    assert.ok(conflictScan.warnings.some((w) => /Malformed manifest/i.test(w)));
    assert.ok(conflictScan.conflicts.some((c) => /lockfile/i.test(c)));

    const cycleScan = WorkspaceScanner.scan({
      projectId: 'cycle',
      files: [
        f('packages/a/package.json', JSON.stringify({ name: '@c/a', dependencies: { '@c/b': '*' }, scripts: { s1: 'npm run s2', s2: 'npm run s1' } }), 'json'),
        f('packages/b/package.json', JSON.stringify({ name: '@c/b', dependencies: { '@c/a': '*' } }), 'json'),
      ],
    });
    const cycleGraph = ProjectGraphBuilder.build(cycleScan);
    assert.ok(cycleGraph.circularDependencies.length >= 2, 'Expected both subproject and script cycles');
  });

  test('7. Traversal rejection, sensitive file exclusion, vendor ignore, limits, cancellation, incremental diff', () => {
    const files = [
      f('../escape.js', 'evil'),
      f('/etc/passwd', 'root'),
      f('C:\\Windows\\win.ini', 'ini'),
      f('bad\0name.js', 'null'),
      f('.env', 'SECRET=12345'),
      f('certs/server.key', 'PRIVATE KEY'),
      f('node_modules/pkg/index.js', 'ignored'),
      f('dist/bundle.js', 'ignored'),
      f('package.json', '{"name":"inc","scripts":{"dev":"vite"}}', 'json'),
      f('src/a.js', 'const a = 1;'),
    ];

    const first = WorkspaceScanner.scan({ projectId: 'sec', files });
    assert.equal(first.rejectedPaths.length, 4);
    assert.equal(first.hasSensitiveFiles, true);
    assert.equal(first.sensitiveFileCount, 2);
    assert.equal(first.fileCountIgnored, 2);
    assert.equal(first.fileFingerprints['.env'], undefined);
    assert.equal(first.fileFingerprints['../escape.js'], undefined);

    // Incremental scan with one added file and unchanged manifest reuses manifest parse.
    const second = WorkspaceScanner.scan({
      projectId: 'sec',
      files: [...files, f('src/b.js', 'const b = 2;')],
      previousScan: first,
    });
    assert.equal(second.diff.incremental, true);
    assert.deepEqual(second.diff.addedPaths, ['src/b.js']);
    assert.equal(second.diff.reusedManifestCount, 1);
    assert.equal(second.diff.reparsedManifestCount, 0);

    // Limits
    const limited = WorkspaceScanner.scan({
      projectId: 'lim',
      files: [f('a.js', '1'), f('b.js', '2'), f('c.js', '3')],
      limits: { maxFiles: 2 },
    });
    assert.equal(limited.fileCountScanned, 2);
    assert.ok(limited.limitWarnings.some((w) => /maxFiles/.test(w)));

    // Cancellation
    const controller = new AbortController();
    controller.abort();
    const cancelled = WorkspaceScanner.scan({ projectId: 'can', files, signal: controller.signal });
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.executedCode, false);
  });

  test('8. Deterministic graph output independent of input file ordering', () => {
    const filesA = [
      f('package.json', '{"name":"det","scripts":{"build":"tsc","test":"node --test"}}', 'json'),
      f('src/index.ts', 'export const x = 1;', 'typescript'),
      f('db/init.sql', 'SELECT 1;', 'sql'),
    ];
    const filesB = [...filesA].reverse();

    const graphA = ProjectGraphBuilder.build(WorkspaceScanner.scan({ projectId: 'det', files: filesA }));
    const graphB = ProjectGraphBuilder.build(WorkspaceScanner.scan({ projectId: 'det', files: filesB }));

    assert.deepEqual({ ...graphA, builtAt: 0 }, { ...graphB, builtAt: 0 });
    assert.equal(fetchCalls, 0);
  });
});

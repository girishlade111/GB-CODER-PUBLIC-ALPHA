/**
 * BUG-005 unit tests:
 * - Multi-signal starter contamination detection & false-positive avoidance
 * - Single outer prefix stripping for local folder imports
 * - Selective recovery comparison & user-edit preservation
 * - FileSyncCoordinator A -> B -> A scopeVersion write isolation
 * - Zero emoji / em-dash / en-dash check on new recovery files
 *
 * Run with: node scripts/bug005-recovery-and-isolation-tests.mjs
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Minimal polyfill for IndexedDB imports pulled in by recovery service
import 'fake-indexeddb/auto';

const outdir = mkdtempSync(join(tmpdir(), 'gb-bug005-test-'));
const outfile = join(outdir, 'bundle.mjs');

await build({
  stdin: {
    contents: `
      export {
        detectProjectContamination,
        buildRecoveryComparisonPlan,
        matchesDefaultStarterHtml,
        sha256Hex,
      } from './src/services/recovery/projectRecoveryService.ts';
      export { stripSingleOuterPrefix } from './src/services/import/importEngine.ts';
      export { FileSyncCoordinator } from './src/services/webcontainer/fileSyncCoordinator.ts';
      export {
        DEFAULT_STARTER_HTML,
        DEFAULT_STARTER_CSS,
        DEFAULT_STARTER_JS,
      } from './src/services/templates/starters/defaultWebStarter.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile,
  logLevel: 'error',
  plugins: [
    {
      name: 'stub-browser-deps',
      setup(b) {
        b.onResolve({ filter: /^(jszip|isomorphic-git|@isomorphic-git\/lightning-fs)$/ }, (args) => ({
          path: args.path,
          namespace: 'stub-dep',
        }));
        b.onLoad({ filter: /.*/, namespace: 'stub-dep' }, () => ({
          contents: 'export default function Stub() {}; export const log = async () => []; export const listFiles = async () => []; export const readBlob = async () => ({ blob: new Uint8Array() });',
          loader: 'js',
        }));
      },
    },
  ],
});

const mod = await import(pathToFileURL(outfile).href);
const {
  detectProjectContamination,
  buildRecoveryComparisonPlan,
  stripSingleOuterPrefix,
  FileSyncCoordinator,
  DEFAULT_STARTER_HTML,
  DEFAULT_STARTER_CSS,
  DEFAULT_STARTER_JS,
} = mod;

const makeReactProjectFiles = () => [
  {
    path: 'package.json',
    language: 'json',
    content: JSON.stringify({
      name: 'sample-vite-app',
      scripts: { dev: 'vite --port=3000' },
      dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
      devDependencies: { vite: '^6.0.0' },
    }),
  },
  {
    path: 'index.html',
    language: 'html',
    content: '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
  },
  {
    path: 'docs/index.html',
    language: 'html',
    content: '<!doctype html><html><head><title>Docs</title></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>',
  },
  {
    path: 'src/main.tsx',
    language: 'tsx',
    content: 'import React from "react"; console.log("boot");',
  },
  {
    path: 'src/App.tsx',
    language: 'tsx',
    content: 'export default function App() { return <div>App</div>; }',
  },
  {
    path: 'README.md',
    language: 'javascript',
    content: '# Sample App\n',
  },
];

describe('BUG-005 contamination detection', () => {
  test('does not flag healthy React + Vite project', () => {
    const report = detectProjectContamination({
      projectId: 'p-healthy',
      projectType: 'react',
      entry: 'src/main.tsx',
      files: makeReactProjectFiles(),
    });
    assert.equal(report.detected, false);
    assert.equal(report.confidence, 'none');
  });

  test('does not flag legitimate plain static starter project', () => {
    const report = detectProjectContamination({
      projectId: 'p-static',
      projectType: 'plain',
      files: [
        { path: 'index.html', language: 'html', content: DEFAULT_STARTER_HTML },
        { path: 'style.css', language: 'css', content: DEFAULT_STARTER_CSS },
        { path: 'script.js', language: 'javascript', content: DEFAULT_STARTER_JS },
      ],
    });
    assert.equal(report.detected, false);
  });

  test('does not false-positive solely because custom HTML contains Welcome to GB Coder heading', () => {
    const files = makeReactProjectFiles().map((f) =>
      f.path === 'index.html'
        ? {
            ...f,
            content:
              '<!doctype html><html><body><h1>Welcome to GB Coder</h1><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
          }
        : f,
    );
    const report = detectProjectContamination({
      projectId: 'p-custom-heading',
      projectType: 'react',
      entry: 'src/main.tsx',
      files,
    });
    assert.equal(report.detected, false);
  });

  test('detects exact DEFAULT_STARTER_HTML contamination and flags injected companions separately', () => {
    const corrupted = [
      ...makeReactProjectFiles().map((f) =>
        f.path === 'index.html' ? { ...f, content: DEFAULT_STARTER_HTML } : f,
      ),
      { path: 'style.css', language: 'css', content: DEFAULT_STARTER_CSS },
      { path: 'script.js', language: 'javascript', content: DEFAULT_STARTER_JS },
    ];
    const report = detectProjectContamination({
      projectId: 'p-corrupt',
      projectType: 'react',
      entry: 'src/main.tsx',
      files: corrupted,
    });
    assert.equal(report.detected, true);
    assert.equal(report.confidence, 'high');
    assert.deepEqual(report.affectedPaths, ['index.html']);
    assert.deepEqual(
      report.suspectedInjectedFiles.map((s) => s.path).sort(),
      ['script.js', 'style.css'],
    );
  });

  test('detects missing root index.html even when docs/index.html exists', () => {
    const missingRoot = makeReactProjectFiles().filter((f) => f.path !== 'index.html');
    const report = detectProjectContamination({
      projectId: 'p-missing',
      projectType: 'react',
      entry: 'src/main.tsx',
      files: missingRoot,
    });
    assert.equal(report.detected, true);
    assert.equal(report.confidence, 'high');
    assert.deepEqual(report.affectedPaths, ['index.html']);
  });
});

describe('BUG-005 folder prefix normalization', () => {
  test('strips only one outer folder prefix and preserves nested src/', () => {
    assert.deepEqual(
      stripSingleOuterPrefix(['webos/index.html', 'webos/docs/index.html', 'webos/src/App.tsx']),
      ['index.html', 'docs/index.html', 'src/App.tsx'],
    );
    assert.deepEqual(
      stripSingleOuterPrefix(['outer/src/index.ts', 'outer/src/helper.ts']),
      ['src/index.ts', 'src/helper.ts'],
    );
    assert.deepEqual(
      stripSingleOuterPrefix(['index.html', 'src/App.tsx']),
      ['index.html', 'src/App.tsx'],
    );
  });
});

describe('BUG-005 selective recovery comparison', () => {
  test('preselects only damaged entry file and preserves unrelated user edits and injected companions', async () => {
    const original = makeReactProjectFiles();
    const corrupted = [
      ...original.map((f) => {
        if (f.path === 'index.html') return { ...f, content: DEFAULT_STARTER_HTML };
        if (f.path === 'README.md') return { ...f, content: '# User custom note\n' };
        return f;
      }),
      { path: 'style.css', language: 'css', content: DEFAULT_STARTER_CSS },
      { path: 'script.js', language: 'javascript', content: DEFAULT_STARTER_JS },
    ];
    const report = detectProjectContamination({
      projectId: 'p-corrupt',
      projectType: 'react',
      entry: 'src/main.tsx',
      files: corrupted,
    });
    const plan = await buildRecoveryComparisonPlan(
      corrupted,
      original,
      { id: 'local-folder:1', kind: 'local-folder', priority: 4, label: 'Original folder', detail: '6 files' },
      report,
    );
    const preselected = plan.entries.filter((e) => e.preselected).map((e) => e.path);
    assert.deepEqual(preselected, ['index.html']);

    const readme = plan.entries.find((e) => e.path === 'README.md');
    assert.equal(readme.status, 'modified_user_file');
    assert.equal(readme.preselected, false);

    const docs = plan.entries.find((e) => e.path === 'docs/index.html');
    assert.equal(docs.status, 'unchanged');

    assert.deepEqual(
      plan.suspectedInjected.map((e) => e.path).sort(),
      ['script.js', 'style.css'],
    );
    assert.equal(
      plan.suspectedInjected.every((e) => e.preselected === false),
      true,
    );
  });
});

describe('BUG-005 FileSyncCoordinator A -> B -> A write isolation', () => {
  test('rejects stale write from first activation of A after A -> B -> A switch', async () => {
    const written = [];
    const coordinator = new FileSyncCoordinator({
      debounceMs: 20,
      rawWrite: async (path, content) => {
        written.push({ path, content, scope: coordinator.getScope() });
      },
      rawDelete: async () => {},
    });

    coordinator.setScope('proj-A');
    const firstGen = coordinator.getScopeVersion();
    coordinator.queueSync('index.html', 'STALE_FROM_FIRST_A', 'proj-A', firstGen);

    // Switch A -> B -> A
    coordinator.setScope('proj-B');
    coordinator.queueSync('index.html', 'B_CONTENT', 'proj-B', coordinator.getScopeVersion());
    coordinator.setScope('proj-A');
    const secondGen = coordinator.getScopeVersion();

    assert.notEqual(firstGen, secondGen, 'scopeVersion must advance across A -> B -> A');

    // Attempt delayed callback carrying firstGen
    coordinator.queueSync('index.html', 'DELAYED_STALE_A', 'proj-A', firstGen);
    // Legitimate write for second activation of A
    coordinator.queueSync('src/App.tsx', 'FRESH_SECOND_A', 'proj-A', secondGen);

    await coordinator.flush();

    assert.deepEqual(written, [
      { path: 'src/App.tsx', content: 'FRESH_SECOND_A', scope: 'proj-A' },
    ]);
  });

  test('drops explicit null-project write while a project scope is active', async () => {
    const written = [];
    const coordinator = new FileSyncCoordinator({
      debounceMs: 20,
      rawWrite: async (path, content) => {
        written.push({ path, content });
      },
      rawDelete: async () => {},
    });
    coordinator.setScope('proj-A');
    coordinator.queueSync('index.html', 'UNSCOPED_WRITE', null);
    await coordinator.flush();
    assert.equal(written.length, 0);
  });
});

describe('BUG-005 UI hygiene check', () => {
  test('new recovery files contain no em-dash, en-dash, or native select', () => {
    for (const filePath of [
      'src/services/recovery/projectRecoveryService.ts',
      'src/components/recovery/ProjectFileRecoveryModal.tsx',
    ]) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.equal(/[\u2013\u2014]/.test(content), false, `${filePath} contains en/em dash`);
      assert.equal(/<select\b/i.test(content), false, `${filePath} contains native select`);
    }
  });
});

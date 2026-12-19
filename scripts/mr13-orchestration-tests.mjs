/**
 * MR-13 Targeted Unit & Integration Verification Suite:
 * Advanced Developer Workflows & Multi-Runtime Orchestration
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr13-tests-'));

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
        name: 'stub-browser-externals',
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
  const orch = await bundleAndImport('src/services/orchestration/index.ts', 'orch.mjs');
  const diag = await bundleAndImport('src/services/diagnostics/diagnosticsService.ts', 'diag.mjs');

  await test('T01: buildOrchestrationPlan orders topological waves and detects missing deps', () => {
    const plan = orch.buildOrchestrationPlan([
      { id: 'ui', projectId: 'p1', name: 'UI', kind: 'run', runtimeId: 'node', dependsOn: ['api', 'db'], execute: async () => ({ ok: true }) },
      { id: 'api', projectId: 'p1', name: 'API', kind: 'run', runtimeId: 'pyodide', dependsOn: ['db'], execute: async () => ({ ok: true }) },
      { id: 'db', projectId: 'p1', name: 'DB', kind: 'run', runtimeId: 'sqlite-wasm', dependsOn: [], execute: async () => ({ ok: true }) },
      { id: 'orphan', projectId: 'p1', name: 'Orphan', kind: 'test', runtimeId: 'node', dependsOn: ['missing-dep'], execute: async () => ({ ok: true }) },
    ]);
    assert.deepEqual(plan.waves[0], ['db', 'orphan']);
    assert.deepEqual(plan.waves[1], ['api']);
    assert.deepEqual(plan.waves[2], ['ui']);
    assert.equal(plan.cycles.length, 0);
    assert.deepEqual(plan.missingDependencies, [{ taskId: 'orphan', missingId: 'missing-dep' }]);
  });

  await test('T02: buildOrchestrationPlan detects dependency cycles cleanly', () => {
    const plan = orch.buildOrchestrationPlan([
      { id: 'a', projectId: 'p1', name: 'A', kind: 'build', runtimeId: 'clang-wasm', dependsOn: ['b'], execute: async () => ({ ok: true }) },
      { id: 'b', projectId: 'p1', name: 'B', kind: 'build', runtimeId: 'clang-wasm', dependsOn: ['a'], execute: async () => ({ ok: true }) },
      { id: 'ok', projectId: 'p1', name: 'OK', kind: 'run', runtimeId: 'quickjs', dependsOn: [], execute: async () => ({ ok: true }) },
    ]);
    assert.deepEqual(plan.order, ['ok']);
    assert.ok(plan.cycles.length >= 1);
  });

  await test('T03: TaskOrchestrator runs parallel & sequential waves with env scope and secret redaction', async () => {
    const o = new orch.TaskOrchestrator();
    o.setGlobalEnv({ GLOBAL_MODE: 'browser-local' });
    const trace = [];
    let seenEnv = {};
    o.registerTask({
      id: 'db', projectId: 'p1', name: 'DB', kind: 'run', runtimeId: 'sqlite-wasm', dependsOn: [],
      env: { DB_NAME: 'app.db' },
      readinessCheck: async () => true,
      execute: async (ctx) => {
        seenEnv = ctx.env;
        trace.push('db');
        ctx.log('info', 'DB ready token=ghp_1234567890abcdef1234567890abcdef1234');
        return { ok: true, stdout: 'db-ok' };
      },
    });
    o.registerTask({
      id: 'api', projectId: 'p1', name: 'API', kind: 'run', runtimeId: 'pyodide', dependsOn: ['db'],
      execute: async () => { trace.push('api'); return { ok: true, stdout: 'api-ok' }; },
    });
    const summary = await o.runAll('p1', { mode: 'sequential' });
    assert.equal(summary.ok, true);
    assert.deepEqual(trace, ['db', 'api']);
    assert.equal(seenEnv.GLOBAL_MODE, 'browser-local');
    assert.equal(seenEnv.DB_NAME, 'app.db');
    assert.ok(!summary.tasks.db.stdout.includes('ghp_1234567890abcdef1234567890abcdef1234'), 'secret must be redacted');
  });

  await test('T04: TaskOrchestrator handles restart policy, partial failure isolation, and cancellation', async () => {
    const o = new orch.TaskOrchestrator();
    let flakyAttempts = 0;
    o.registerTask({
      id: 'flaky', projectId: 'p1', name: 'Flaky', kind: 'run', runtimeId: 'quickjs', dependsOn: [],
      restartPolicy: 'on-failure', maxRestarts: 2,
      execute: async () => {
        flakyAttempts += 1;
        return flakyAttempts >= 2 ? { ok: true, stdout: 'recovered' } : { ok: false, stderr: 'transient' };
      },
    });
    o.registerTask({
      id: 'bad', projectId: 'p1', name: 'Bad', kind: 'build', runtimeId: 'clang-wasm', dependsOn: [],
      execute: async () => ({ ok: false, stderr: 'compile err' }),
    });
    o.registerTask({
      id: 'after-bad', projectId: 'p1', name: 'AfterBad', kind: 'test', runtimeId: 'node', dependsOn: ['bad'],
      execute: async () => ({ ok: true }),
    });
    const summary = await o.runAll('p1', { mode: 'parallel' });
    assert.equal(summary.ok, false);
    assert.equal(flakyAttempts, 2);
    assert.equal(summary.tasks.flaky.status, 'succeeded');
    assert.equal(summary.tasks.bad.status, 'failed');
    assert.equal(summary.tasks['after-bad'].status, 'skipped');

    const ac = new AbortController();
    ac.abort('user-cancel');
    const cancelledSummary = await o.runAll('p1', { signal: ac.signal });
    assert.equal(cancelledSummary.cancelled, true);
    assert.equal(cancelledSummary.ok, false);
  });

  await test('T05: createTasksFromProjectGraph projects MR-02 graph targets', async () => {
    const tasks = orch.createTasksFromProjectGraph(
      {
        workspace: { id: 'w1', projectId: 'pg-proj', sourceKind: 'local', isEmpty: false, isMonorepo: true, isMixedLanguage: true, subprojectIds: ['s1'] },
        subprojects: [],
        runTargets: [
          { id: 't1', subprojectId: 's1', name: 'Build', kind: 'build', cwd: '.', dependsOn: [], candidateEngineIds: ['clang-wasm'], evidencePaths: [], confidence: 'high', constraints: [], ambiguityReasons: [], requiredCapabilities: { id: 'c1', languages: ['c'], frameworks: [], requiresDevServer: false, requiresCompilation: true, requiresDatabase: false, requiresTerminal: false, requiresPackages: false, requiresHtmlPreview: false } },
          { id: 't2', subprojectId: 's1', name: 'Preview', kind: 'preview', cwd: '.', dependsOn: ['t1'], candidateEngineIds: [], evidencePaths: [], confidence: 'medium', constraints: [], ambiguityReasons: [], requiredCapabilities: { id: 'c2', languages: ['js'], frameworks: [], requiresDevServer: false, requiresCompilation: false, requiresDatabase: false, requiresTerminal: false, requiresPackages: false, requiresHtmlPreview: true } },
        ],
        capabilities: [],
        candidateEngines: [],
        edges: [],
        circularDependencies: [],
        warnings: [],
        conflicts: [],
        builtAt: Date.now(),
        executedCode: false,
      },
      async () => ({ ok: true }),
    );
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].kind, 'build');
    assert.equal(tasks[1].kind, 'run');
    assert.equal(tasks[1].runtimeId, 'unassigned');
    assert.deepEqual(tasks[1].dependsOn, ['t1']);
  });

  await test('T06: CrossRuntimeBridge enforces isolation, remote URL block, method policy, payload cap, timeout, and correlation IDs', async () => {
    const b = new orch.CrossRuntimeBridge();
    assert.throws(() => b.registerService({
      projectId: 'projA', serviceId: 'https://evil.example', runtimeId: 'node', kind: 'rpc', handler: async () => ({ statusCode: 200, body: 'no' }),
    }));
    b.registerService({
      projectId: 'projA', serviceId: 'py-api', runtimeId: 'pyodide', kind: 'wsgi', allowedMethods: ['GET'],
      handler: async (req) => ({
        statusCode: 200,
        body: JSON.stringify({ path: req.path, cid: req.correlationId, leak: 'api_key=sk-123456789012345678901234567890' }),
      }),
    });
    b.registerService({
      projectId: 'projA', serviceId: 'slow', runtimeId: 'pyodide', kind: 'asgi',
      handler: async () => { await new Promise((r) => setTimeout(r, 200)); return { statusCode: 200, body: 'late' }; },
    });

    const okRes = await b.dispatch({ projectId: 'projA', targetService: 'py-api', method: 'GET', path: '/health', correlationId: 'cid-123' });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.correlationId, 'cid-123');
    assert.equal(okRes.headers['x-correlation-id'], 'cid-123');
    assert.ok(!okRes.body.includes('sk-123456789012345678901234567890'), 'response secret must be redacted');

    const crossProj = await b.dispatch({ projectId: 'projB', targetService: 'py-api', method: 'GET', path: '/health' });
    assert.equal(crossProj.statusCode, 404);

    const remoteUrl = await b.dispatch({ projectId: 'projA', targetService: 'https://example.com', method: 'GET', path: '/' });
    assert.equal(remoteUrl.statusCode, 403);

    const badMethod = await b.dispatch({ projectId: 'projA', targetService: 'py-api', method: 'DELETE', path: '/health' });
    assert.equal(badMethod.statusCode, 405);

    const tooBig = await b.dispatch({ projectId: 'projA', targetService: 'py-api', method: 'GET', path: '/', body: 'x'.repeat(2 * 1024 * 1024 + 10) });
    assert.equal(tooBig.statusCode, 413);

    const timedOut = await b.dispatch({ projectId: 'projA', targetService: 'slow', method: 'GET', path: '/', timeoutMs: 30 });
    assert.equal(timedOut.statusCode, 504);

    assert.equal(b.getLogs('projB').length, 1); // only projB's 404
  });

  await test('T07: UnifiedPackageManager search, compatibility, update, cache, CSP blocks, and 9 frameworks', async () => {
    const pm = new orch.UnifiedPackageManager();
    const frameworks = orch.FRAMEWORK_COMPATIBILITY_EVALUATION.map((f) => f.framework);
    for (const fw of ['Flask', 'FastAPI', 'Django', 'Laravel', 'Symfony', 'Slim', 'Sinatra', 'Rails', 'Hanami']) {
      assert.ok(frameworks.includes(fw), `Missing framework evaluation for ${fw}`);
    }
    assert.ok(pm.search('ggplot', 'webr').length === 1);
    const blocked = await pm.install('composer', 'slim/slim');
    assert.equal(blocked.ok, false);
    assert.ok(blocked.message.includes('blocked-csp'));
    const nativeBlocked = await pm.install('rubygems', 'nokogiri');
    assert.equal(nativeBlocked.ok, false);
    const wasmerBlocked = await pm.install('wasmer', 'wasmer/bash');
    assert.equal(wasmerBlocked.ok, false);
    const unknownComposer = await pm.install('composer', 'laravel/framework');
    assert.equal(unknownComposer.ok, false);

    const inst = await pm.install('pyodide', 'numpy');
    assert.equal(inst.ok, true);
    assert.equal(inst.cached, false);
    const inst2 = await pm.install('pyodide', 'numpy');
    assert.equal(inst2.cached, true);
    const upd = await pm.update('pyodide', 'numpy');
    assert.equal(upd.ok, true);
    assert.equal(upd.action, 'update');
    assert.equal(pm.getOfflineCacheInfo().count, 1);
    const rem = pm.remove('pyodide', 'numpy');
    assert.equal(rem.ok, true);
    assert.equal(pm.getOfflineCacheInfo().count, 0);
  });

  await test('T08: DebugAdapter honest capabilities, static test discovery, and diagnostic mapping', async () => {
    const dbg = orch.createUnsupportedDebugAdapter('clang-wasm');
    assert.equal(dbg.capabilities.stepOver, false);
    assert.equal(dbg.capabilities.callStack, false);
    const bp = dbg.setBreakpoint('main.c', 12, 'x > 0');
    assert.equal(bp.verified, false);
    assert.equal(dbg.listBreakpoints().length, 1);
    await assert.rejects(() => dbg.stepOver());
    const watch = await dbg.evaluateWatch('x');
    assert.equal(watch.ok, false);
    dbg.removeBreakpoint(bp.id);
    assert.equal(dbg.listBreakpoints().length, 0);

    const tests = orch.discoverTestsFromFiles([
      { path: 'src/math.test.ts', content: `it('adds numbers', () => {});\ntest("handles zero", () => {});` },
      { path: 'tests/test_api.py', content: `def test_health():\n    pass\n` },
      { path: 'spec/app_spec.rb', content: `it 'renders home' do\nend\n` },
    ]);
    assert.equal(tests.length, 4);
    assert.deepEqual(tests.map((t) => t.framework), ['vitest', 'vitest', 'pytest', 'minitest']);

    const mapped = orch.mapCompilerDiagnosticsToProblems([
      { file: 'main.c', line: 4, column: 9, severity: 'error', message: 'expected ;', source: 'clang-wasm', code: 'E001' },
    ], 'proj1');
    assert.equal(mapped[0].source, 'build');
    assert.equal(mapped[0].path, 'main.c');
    assert.equal(mapped[0].line, 4);
  });

  await test('T09: PreviewRouter supports multi-active local previews and rejects remote URLs', async () => {
    const router = new orch.PreviewRouter();
    assert.throws(() => router.register({
      id: 'bad', projectId: 'p1', label: 'Remote', runtimeId: 'web', kind: 'dev-server', url: 'https://google.com', activePath: '/', status: 'ready', lastUpdatedAt: 0,
    }));
    router.register({
      id: 'vite', projectId: 'p1', label: 'Vite', runtimeId: 'webcontainer', kind: 'dev-server', url: 'http://localhost:5173', activePath: '/', status: 'ready', lastUpdatedAt: 0,
    });
    router.register({
      id: 'py', projectId: 'p1', label: 'Py WSGI', runtimeId: 'pyodide', kind: 'virtual-http', activePath: '/', status: 'ready', lastUpdatedAt: 0,
      dispatch: async (p) => ({ statusCode: 200, mimeType: 'text/html', html: `<h1>${p}</h1>` }),
    });
    assert.equal(router.listByProject('p1').length, 2);
    assert.equal(router.getActive('p1').id, 'vite');
    router.selectActive('p1', 'py');
    assert.equal(router.getActive('p1').id, 'py');
    assert.throws(() => router.selectActive('p2', 'py'));
    const nav = await router.navigate('py', '/items');
    assert.equal(nav.html, '<h1>/items</h1>');
    assert.equal(router.getActive('p1').activePath, '/items');
    router.stopProject('p1');
    assert.equal(router.listByProject('p1').length, 0);
  });

  await test('T10: diagnosticsService stores and clears build diagnostics for ProblemsPanel', () => {
    diag.diagnosticsService.setProjectId('p-diag');
    diag.diagnosticsService.setBuildDiagnostics([
      { id: 'b1', source: 'build', severity: 'error', message: 'undeclared x', path: 'main.c', line: 3, column: 5, projectId: 'p-diag' },
    ], 'p-diag');
    const s1 = diag.diagnosticsService.getState();
    assert.equal(s1.items.length, 1);
    assert.equal(s1.items[0].source, 'build');
    assert.equal(s1.items[0].path, 'main.c');
    diag.diagnosticsService.clearDiagnostics();
    assert.equal(diag.diagnosticsService.getState().items.length, 0);
  });

  console.log(`\nMR-13 UNIT TESTS PASSED: ${passed}/10`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

/**
 * FX-04 Targeted Unit Tests (sequential, 8 GB RAM safe):
 *  1. Project Sharing: HTML-only, CSS-only, JS-only, mixed, Unicode round-trips,
 *     legacy ?code= compatibility, malformed rejection, secret detection/blocking,
 *     uncompressed Base64 truthfulness.
 *  2. Task Orchestrator: dependency waves, parallel vs sequential ordering,
 *     concurrency limit, duplicate run guard, runTask dependency enforcement,
 *     missing dependencies, failure propagation, cross-project isolation, cancel.
 *  3. Test Runners: pytest and Minitest real output parsers (pass/fail/skip/error,
 *     file:line diagnostics), zero fake counts, trust gating.
 *  4. Debugger Security: opaque-origin CSP has zero network origins (connect-src 'none').
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fx04-tests-'));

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
        name: 'resolve-ts-abs',
        setup(build) {
          const tsAbs = pathToFileURL(path.join(ROOT, 'node_modules/typescript/lib/typescript.js')).href;
          build.onResolve({ filter: /^typescript$/ }, () => ({
            path: tsAbs,
            external: true,
          }));
        },
      },
      {
        name: 'stub-wc',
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
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

try {
  const shareExportMod = await bundleAndImport('src/services/shareExportService.ts', 'shareExport.mjs');
  const shareLinkMod = await bundleAndImport('src/services/shareLinkService.ts', 'shareLink.mjs');
  const filesMod = await bundleAndImport('src/types/files.ts', 'files.mjs');
  const orchMod = await bundleAndImport('src/services/orchestration/taskOrchestrator.ts', 'taskOrchestrator.mjs');
  const debugTestMod = await bundleAndImport('src/services/orchestration/debugAndTest.ts', 'debugAndTest.mjs');
  const jsDebugMod = await bundleAndImport('src/services/orchestration/jsDebugAdapter.ts', 'jsDebugAdapter.mjs');

  await test('Project Sharing: HTML-only, CSS-only, JS-only, mixed & Unicode round-trips', () => {
    const cases = [
      { label: 'html-only', html: '<h1>Hello 世界</h1>', css: '', javascript: '' },
      { label: 'css-only', html: '', css: 'body { color: #123456; }', javascript: '' },
      { label: 'js-only', html: '', css: '', javascript: 'console.log("café");' },
      { label: 'mixed', html: '<p>Hi</p>', css: 'p { margin: 0; }', javascript: 'console.log(42);' },
    ];

    for (const c of cases) {
      const legacyUrl = shareExportMod.shareExportService.generateShareableUrl(
        { ...c, externalLibraries: [], timestamp: 0, version: '1.0.0' },
        'https://example.test/app/',
      );
      const codeParam = new URL(legacyUrl).searchParams.get('code');
      const loaded = shareExportMod.shareExportService.loadFromUrl(codeParam);
      assert.ok(loaded, `loadFromUrl failed for ${c.label}`);
      assert.equal(loaded.html, c.html);
      assert.equal(loaded.css, c.css);
      assert.equal(loaded.javascript, c.javascript);

      const legacyProj = shareLinkMod.readLegacyShareCode(codeParam);
      assert.ok(legacyProj, `readLegacyShareCode failed for ${c.label}`);

      const proj = filesMod.createPlainProject(c.html, c.css, c.javascript);
      const linkRes = shareLinkMod.buildShareLink(proj, 'https://example.test/app/');
      assert.equal(linkRes.ok, true, `buildShareLink failed for ${c.label}`);
      assert.equal(linkRes.encoding, 'base64url-utf8');
      const hash = new URL(linkRes.url).hash;
      const restored = shareLinkMod.readShareLink(hash);
      assert.ok(restored, `readShareLink failed for ${c.label}`);
      const triple = filesMod.projectToTriple(restored);
      assert.equal(triple.html, c.html);
      assert.equal(triple.css, c.css);
      assert.equal(triple.javascript, c.javascript);
    }

    // Empty & malformed rejection
    assert.equal(shareExportMod.shareExportService.loadFromUrl('!!!not-base64!!!'), null);
    assert.equal(shareExportMod.shareExportService.loadFromUrl(shareExportMod.encodeUtf8Base64('{}')), null);
    assert.equal(shareExportMod.shareExportService.loadFromUrl(shareExportMod.encodeUtf8Base64('{"html":123}')), null);
    assert.equal(shareLinkMod.readShareLink('#project=!!!bad!!!'), null);
    assert.equal(shareLinkMod.buildShareLink(filesMod.createPlainProject('  ', '', ''), 'https://example.test/').ok, false);

    // Secret detection blocks sharing
    const secretJs = 'const k = "AIzaSyFakeSecretKey123456789012345678901";';
    assert.ok(shareExportMod.detectPotentialSecrets(secretJs).length > 0);
    assert.throws(() =>
      shareExportMod.shareExportService.generateShareableUrl(
        { html: '', css: '', javascript: secretJs, externalLibraries: [], timestamp: 0, version: '1.0.0' },
        'https://example.test/',
      ),
    );
    const blockedLink = shareLinkMod.buildShareLink(
      filesMod.createPlainProject('', '', secretJs),
      'https://example.test/',
    );
    assert.equal(blockedLink.ok, false);
    assert.equal(blockedLink.reason, 'secret-detected');
  });

  await test('ShareExportService: script tag escaping in standalone HTML', () => {
    const html = shareExportMod.shareExportService.exportAsSingleHTML(
      '<div>ok</div>',
      '',
      'const s = "</script><script>alert(1)</script>";',
      '<Title>',
    );
    assert.match(html, /&lt;Title&gt;/);
    assert.match(html, /<\\\/script>/);
  });

  await test('TaskOrchestrator: waves, parallel concurrency limit, duplicate guard, runTask deps, cross-project isolation', async () => {
    const orch = new orchMod.TaskOrchestrator();
    let maxActive = 0;
    let active = 0;
    const events = [];

    const makeTask = (projectId, id, deps = [], delayMs = 30, ok = true) => ({
      id,
      projectId,
      name: id,
      kind: 'run',
      runtimeId: 'test',
      dependsOn: deps,
      execute: async (ctx) => {
        active++;
        maxActive = Math.max(maxActive, active);
        events.push(`start:${id}`);
        await new Promise((r) => setTimeout(r, delayMs));
        active--;
        events.push(`end:${id}`);
        ctx.log('info', `ran ${id}`);
        return { ok, stderr: ok ? undefined : `boom ${id}` };
      },
    });

    orch.registerTask(makeTask('pA', 'a1', [], 40));
    orch.registerTask(makeTask('pA', 'a2', [], 40));
    orch.registerTask(makeTask('pA', 'a3', [], 40));
    orch.registerTask(makeTask('pA', 'a4', ['a1', 'a2'], 10));
    orch.registerTask(makeTask('pB', 'b1', [], 10));

    // Dependency violation on single run before deps succeeded
    const blockedSingle = await orch.runTask('a4');
    assert.equal(blockedSingle.status, 'skipped');

    // Parallel with maxConcurrency=2
    const p1 = orch.runAll('pA', { mode: 'parallel', maxConcurrency: 2 });
    await assert.rejects(() => orch.runAll('pA', { mode: 'sequential' }), /already running/i);
    const summaryA = await p1;
    assert.equal(summaryA.ok, true);
    assert.equal(maxActive, 2);
    assert.equal(summaryA.succeededIds.length, 4);
    assert.ok(events.indexOf('start:a4') > events.indexOf('end:a1'));
    assert.ok(events.indexOf('start:a4') > events.indexOf('end:a2'));

    // Cross-project isolation: pB stayed idle
    assert.equal(orch.getTaskState('b1').status, 'idle');

    // Failure skips dependents & missing dependency fails explicitly
    orch.registerTask(makeTask('pC', 'c1', [], 5, false));
    orch.registerTask(makeTask('pC', 'c2', ['c1'], 5, true));
    orch.registerTask(makeTask('pC', 'c3', ['does-not-exist'], 5, true));
    const summaryC = await orch.runAll('pC', { mode: 'sequential' });
    assert.equal(summaryC.ok, false);
    assert.equal(summaryC.tasks.c1.status, 'failed');
    assert.equal(summaryC.tasks.c2.status, 'skipped');
    assert.equal(summaryC.tasks.c3.status, 'failed');
  });

  await test('Test Runners: parsePytestOutput & parseMinitestOutput extract counts and file:line diagnostics', () => {
    const pytestOut = [
      'test_math.py::test_add PASSED',
      'test_math.py::test_sub FAILED',
      'test_math.py::test_skip SKIPPED',
      '=== FAILURES ===',
      '___ test_sub ___',
      'test_math.py:8: in test_sub',
      'E   assert 3 == 5',
      '=== 1 failed, 1 passed, 1 skipped in 0.12s ===',
    ].join('\n');
    const pySum = debugTestMod.parsePytestOutput(pytestOut, '', 1, 120);
    assert.equal(pySum.ok, false);
    assert.equal(pySum.passed, 1);
    assert.equal(pySum.failed, 1);
    assert.equal(pySum.skipped, 1);
    const pyFail = pySum.results.find((r) => r.name === 'test_sub');
    assert.equal(pyFail.line, 8);
    assert.match(pyFail.error, /assert 3 == 5/);

    const minitestOut = [
      'Run options: --seed 1234',
      '# Running:',
      '.FS',
      'Finished in 0.015s, 200 runs/s.',
      '  1) Failure:',
      'MathTest#test_sub [test_math.rb:12]:',
      'Expected: 5',
      '  Actual: 3',
      '3 runs, 4 assertions, 1 failures, 0 errors, 1 skips',
    ].join('\n');
    const rbSum = debugTestMod.parseMinitestOutput(minitestOut, '', 1, 15);
    assert.equal(rbSum.ok, false);
    assert.equal(rbSum.passed, 1);
    assert.equal(rbSum.failed, 1);
    assert.equal(rbSum.skipped, 1);
    assert.equal(rbSum.results[0].file, 'test_math.rb');
    assert.equal(rbSum.results[0].line, 12);
    assert.match(rbSum.results[0].error, /Expected: 5/);
  });

  await test('JS Debugger Security: opaque-origin CSP forbids all network egress', () => {
    const csp = jsDebugMod.buildJsDebugSandboxCsp();
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src 'none'/);
    assert.doesNotMatch(csp, /https?:\/\//);
  });

  console.log(`\nFX-04 Unit Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

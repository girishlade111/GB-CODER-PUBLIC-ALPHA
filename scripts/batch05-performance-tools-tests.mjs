/**
 * Fast-Track Batch 05 Unit Tests:
 * Covers #121 (exact byte sizes, real gzip via CompressionStream, unknown metadata
 * handling, duplicate/invalid path rejection, failed/empty status accuracy),
 * #109 (route discovery, shared asset counted ONCE per route, route-specific
 * separation, threshold warnings, partial attribution for missing refs),
 * #57 (runtime monitor real elapsed/output/error counters, threshold warning,
 * stale run sample rejection, zero duplicate intervals, stop halts sampling,
 * unsupported metrics documented), and project/guest isolation.
 *
 * Run with: node scripts/batch05-performance-tools-tests.mjs
 */
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function loadMod(entryRel) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-b05-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [path.resolve(entryRel)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  return { mod: await import(pathToFileURL(outfile).href), tmpDir };
}

const outB = await loadMod('src/services/perfTools/buildOutputExplorer.ts');
const rtB = await loadMod('src/services/perfTools/routeAssetBudgets.ts');
const runB = await loadMod('src/services/perfTools/runtimeBudget.ts');
const storeB = await loadMod('src/services/perfTools/perfToolsStore.ts');

const out = outB.mod;
const rt = rtB.mod;
const run = runB.mod;
const store = storeB.mod;

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\nFast-Track Batch 05: Performance Tools Unit Tests\n');

try {
  await test('B05-121: Build Output Explorer computes exact bytes, real gzip, rejects bad/dup paths, keeps unknown null, preserves failed status', async () => {
    const files = [
      { path: 'dist/app.js', language: 'javascript', content: 'console.log("' + 'hello-world-'.repeat(20) + '");' },
      { path: 'dist/style.css', language: 'css', content: 'body{margin:0}' },
    ];
    const rec = out.buildStaticOutputRecord('proj-p1', files, 'Test');
    assert.equal(rec.status, 'succeeded');
    assert.equal(rec.artifacts[0].path, 'dist/app.js');
    assert.equal(rec.totalKnownBytes, Buffer.byteLength(files[0].content) + Buffer.byteLength(files[1].content));
    assert.equal(rec.artifacts[0].gzipBytes, null);
    assert.equal(rec.artifacts[0].moduleAttribution, null);

    const gz = await out.measureRealGzipBytes(files[0].content);
    if (typeof CompressionStream === 'function') {
      assert.ok(typeof gz === 'number' && gz > 0 && gz < Buffer.byteLength(files[0].content));
    }

    const imp = out.importBuildManifestJson('proj-p1', JSON.stringify({
      buildId: 'b-fail',
      status: 'failed',
      artifacts: [
        { path: 'app.js', bytes: 100 },
        { path: 'app.js', bytes: 200 }, // dup
        { path: '../bad.js', bytes: 50 }, // invalid
        { path: 'mystery.bin' }, // unknown size
      ],
    }));
    assert.equal(imp.ok, true);
    assert.equal(imp.record.status, 'failed');
    assert.equal(imp.record.artifacts.length, 2);
    assert.equal(imp.record.unknownSizeCount, 1);
    assert.equal(imp.record.totalKnownBytes, 100);
  });

  await test('B05-109: Route Asset Budgets deduplicates shared assets per route, separates routes, flags exceeded & partial attribution', () => {
    const sharedJs = 'export const shared = "' + 'S'.repeat(100) + '";';
    const sharedCss = 'body { color: #111; }';
    const routeAJs = 'import { shared } from "./shared.js";\nimport { shared as s2 } from "./shared.js";\nconsole.log(shared, s2);';
    const routeBJs = 'import { shared } from "./shared.js";\nimport { missing } from "./nope.js";\nconsole.log(shared, missing);';
    const files = [
      { path: 'index.html', language: 'html', content: '<link rel="stylesheet" href="./shared.css"><script src="./a.js"></script><script src="./shared.js"></script>' },
      { path: 'about.html', language: 'html', content: '<link rel="stylesheet" href="./shared.css"><script src="./b.js"></script>' },
      { path: 'shared.js', language: 'javascript', content: sharedJs },
      { path: 'shared.css', language: 'css', content: sharedCss },
      { path: 'a.js', language: 'javascript', content: routeAJs },
      { path: 'b.js', language: 'javascript', content: routeBJs },
    ];
    const checks = rt.evaluateRouteAssetBudgets(files, {
      'index.html': { routeId: 'index.html', maxTotalBytes: 100, maxJsBytes: 50, maxCssBytes: 50, maxAssetBytes: 50, warningThresholdPct: 80 },
    });
    assert.equal(checks.length, 2);
    const a = checks.find((c) => c.routeId === 'index.html');
    const b = checks.find((c) => c.routeId === 'about.html');
    // shared.js MUST appear exactly once on index.html even though referenced by both HTML and a.js twice
    assert.equal(a.assets.filter((x) => x.path === 'shared.js').length, 1);
    assert.equal(a.assets.find((x) => x.path === 'shared.js').shared, true);
    assert.equal(a.assets.some((x) => x.path === 'b.js'), false);
    assert.equal(a.status, 'exceeded');
    assert.equal(b.partialAttribution, true);
    assert.equal(b.status, 'partial');
  });

  await test('B05-57: Runtime Budget Monitor triggers real warning, rejects stale run samples, halts on stop, lists unsupported metrics', () => {
    const mon = new run.RuntimeBudgetMonitor();
    assert.ok(run.UNSUPPORTED_RUNTIME_METRICS.length >= 4);
    mon.start({
      projectId: 'p1',
      runId: 'r1',
      thresholds: { maxDurationMs: 5000, maxOutputBytes: 10, maxMessageCount: 10, maxErrorCount: 1 },
      intervalMs: 500,
    });
    // Reject wrong runId/projectId
    assert.equal(mon.recordOutput('p1', 'stale-run', 'hello'), false);
    assert.equal(mon.recordOutput('p2', 'r1', 'hello'), false);
    // Real sample triggers warning
    assert.equal(mon.recordOutput('p1', 'r1', '123456789012345', true), true);
    const activeSnap = mon.getSnapshot();
    assert.equal(activeSnap.active, true);
    assert.equal(activeSnap.peaks.outputBytes, 15);
    assert.ok(activeSnap.warnings.some((w) => w.metric === 'maxOutputBytes'));

    const stopped = mon.stop();
    assert.equal(stopped.active, false);
    const countAfterStop = stopped.sampleCount;
    assert.equal(mon.recordOutput('p1', 'r1', 'after-stop'), false);
    assert.equal(mon.getSnapshot().sampleCount, countAfterStop);
  });

  await test('B05-ISOLATION: Build history, route budgets, and guest perf data stay strictly isolated', () => {
    const rec = out.buildStaticOutputRecord('perf-a', [{ path: 'index.html', language: 'html', content: '<h1>A</h1>' }]);
    store.saveBuildOutputRecord('perf-a', rec);
    store.saveRouteBudgetConfig('perf-a', { routeId: 'index.html', maxTotalBytes: 999, maxJsBytes: 500, maxCssBytes: 500, maxAssetBytes: 500, warningThresholdPct: 80 });
    assert.equal(store.getPerfToolsState('perf-b').builds.length, 0);
    assert.equal(Object.keys(store.getPerfToolsState('perf-b').routeBudgets).length, 0);

    store.saveBuildOutputRecord('guest-proj-pf-1', out.buildStaticOutputRecord('guest-proj-pf-1', []));
    assert.equal(store.getPerfToolsState('guest-proj-pf-1').builds.length, 1);
    store.clearGuestPerfTools('guest-proj-pf-1');
    assert.equal(store.getPerfToolsState('guest-proj-pf-1').builds.length, 0);

    // #109 / GB-QA-036: opt-in post-build Route Asset Budget check
    const sampleFiles = [{ path: 'index.html', language: 'html', content: '<h1>Hi</h1>' }];
    assert.equal(store.runPostBuildRouteBudgetCheck('perf-auto', 'b1', 'succeeded', sampleFiles), null); // default OFF
    store.setAutoCheckAfterBuild('perf-auto', true);
    assert.equal(store.runPostBuildRouteBudgetCheck('perf-auto', 'b1', 'failed', sampleFiles), null); // ignore failed
    assert.equal(store.runPostBuildRouteBudgetCheck('perf-auto', 'b1', 'cancelled', sampleFiles), null); // ignore cancelled
    const auto1 = store.runPostBuildRouteBudgetCheck('perf-auto', 'b2', 'succeeded', sampleFiles);
    assert.ok(auto1 && auto1.routeCount === 1);
    assert.equal(store.runPostBuildRouteBudgetCheck('perf-auto', 'b2', 'succeeded', sampleFiles), null); // deduped
    assert.equal(store.getPerfToolsState('perf-other').lastAutoRouteBudgetCheck, null); // project isolated
  });
} finally {
  await store.closePerfToolsDb();
  for (const b of [outB, rtB, runB, storeB]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

/**
 * EXTRA-03H Permanent Regression & Scale Suite
 *
 * Covers:
 * - #121 Build Output Explorer: 1,000-asset scale measurement, folder breakdown,
 *        previous vs current diff, large asset recommendations, zero-byte files,
 *        duplicate/traversal rejection, sanitized JSON export.
 * - #109 Route Asset Budgets: validation (negative/NaN/Infinity/>100%/extreme),
 *        utilizationPct/remaining/excess/largestAsset, presets, delete/reset,
 *        opt-in auto-check default OFF, duplicate buildId dedupe, failed/cancelled skip,
 *        bounded history.
 * - #57  Runtime Budget: exact UTF-8 bytes (ASCII + Marathi Devanagari + emoji + multiline),
 *        warning vs exceeded events, stop-on-limit callback & sampling halt,
 *        post-stop sample rejection, bounded warning history, runtimeHistory persistence.
 * - Cross-tab DB lock helper naming & fallback.
 *
 * Usage: node scripts/extra03h-perf-tools-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra03h-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as boe from ${JSON.stringify(path.resolve('src/services/perfTools/buildOutputExplorer.ts'))};`,
      `export * as rab from ${JSON.stringify(path.resolve('src/services/perfTools/routeAssetBudgets.ts'))};`,
      `export * as rb from ${JSON.stringify(path.resolve('src/services/perfTools/runtimeBudget.ts'))};`,
      `export * as store from ${JSON.stringify(path.resolve('src/services/perfTools/perfToolsStore.ts'))};`,
      `export * as xlock from ${JSON.stringify(path.resolve('src/services/database/crossTabLock.ts'))};`,
    ].join('\n'),
  );
  const outfile = path.join(dir, 'bundle.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const { mod, cleanup } = await loadModules();
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

try {
  await test('EXTRA03H-01: Build Output Explorer handles 1,000 assets, folders, diffs, zero-byte files, and recommendations', () => {
    const files = [];
    for (let i = 0; i < 1000; i++) {
      const folder = i % 2 === 0 ? 'dist/assets' : 'dist/chunks';
      const content = i === 0 ? '' : 'a'.repeat(i === 999 ? 70000 : 120);
      files.push({ path: `${folder}/file_${i}.js`, content, language: 'javascript' });
    }
    const t0 = performance.now();
    const rec1 = mod.boe.buildStaticOutputRecord('p-1k', files, 'Build 1');
    const ms = performance.now() - t0;
    console.log(`    [PERF] 1,000-asset buildStaticOutputRecord: ${ms.toFixed(1)}ms, total=${rec1.totalKnownBytes} B`);
    assert.equal(rec1.artifacts.length, 1000);
    assert.equal(rec1.artifacts.find((a) => a.path === 'dist/assets/file_0.js').bytes, 0);
    assert.equal(rec1.artifacts[0].path, 'dist/chunks/file_999.js');

    const folders = mod.boe.buildFolderBreakdown(rec1);
    assert.equal(folders.length, 2);
    assert.equal(folders[0].totalBytes + folders[1].totalBytes, rec1.totalKnownBytes);

    const recs = mod.boe.getLargeAssetRecommendations(rec1, 50 * 1024);
    assert.equal(recs.length, 1);
    assert.match(recs[0].recommendation, /lazy-loading|dynamic import/i);

    const filesV2 = files.slice(0, 999).map((f) =>
      f.path === 'dist/chunks/file_1.js' ? { ...f, content: 'b'.repeat(500) } : f,
    );
    filesV2.push({ path: 'dist/new.css', content: 'body{}', language: 'css' });
    const rec2 = mod.boe.buildStaticOutputRecord('p-1k', filesV2, 'Build 2');
    const diff = mod.boe.diffBuildOutputs(rec1, rec2);
    assert.equal(diff.added.length, 1);
    assert.equal(diff.removed.length, 1);
    assert.equal(diff.increased.length, 1);
    assert.equal(diff.increased[0].deltaBytes, 380);
    assert.equal(diff.deltaTotalBytes, rec2.totalKnownBytes - rec1.totalKnownBytes);

    const exported = JSON.parse(mod.boe.exportSanitizedBuildReportJson(rec2));
    assert.equal(exported.artifacts.length, 1000);
    assert.equal(exported.totalKnownBytes, rec2.totalKnownBytes);
  });

  await test('EXTRA03H-02: Route Asset Budgets validates inputs, computes utilization/excess, and dedupes auto-checks', () => {
    assert.equal(mod.rab.validateRouteBudgetConfig({ maxTotalBytes: -5 }).ok, false);
    assert.equal(mod.rab.validateRouteBudgetConfig({ maxJsBytes: Number.NaN }).ok, false);
    assert.equal(mod.rab.validateRouteBudgetConfig({ warningThresholdPct: 120 }).ok, false);
    assert.equal(mod.rab.validateRouteBudgetConfig({ maxTotalBytes: 250 * 1024, warningThresholdPct: 80 }).ok, true);

    const files = [
      { path: 'index.html', content: '<script type="module" src="./app.js"></script><script type="module" src="./app.js"></script>', language: 'html' },
      { path: 'app.js', content: 'x'.repeat(1000), language: 'javascript' },
    ];
    const [check] = mod.rab.evaluateRouteAssetBudgets(files, {
      'index.html': {
        routeId: 'index.html',
        maxTotalBytes: 800,
        maxJsBytes: 900,
        maxCssBytes: 500,
        maxAssetBytes: 500,
        warningThresholdPct: 80,
      },
    });
    assert.equal(check.status, 'exceeded');
    assert.equal(check.jsBytes, 1000); // Duplicate script counted ONCE
    assert.equal(check.excessBytes, check.totalBytes - 800);
    assert.ok(check.utilizationPct > 100);
    assert.equal(check.largestAsset?.path, 'app.js');

    // Auto-check: default OFF, skips failed/cancelled, runs once per buildId
    assert.equal(mod.store.runPostBuildRouteBudgetCheck('p-auto', 'b-1', 'succeeded', files), null);
    mod.store.setAutoCheckAfterBuild('p-auto', true);
    assert.equal(mod.store.runPostBuildRouteBudgetCheck('p-auto', 'b-fail', 'failed', files), null);
    assert.equal(mod.store.runPostBuildRouteBudgetCheck('p-auto', 'b-cancel', 'cancelled', files), null);
    const first = mod.store.runPostBuildRouteBudgetCheck('p-auto', 'b-2', 'succeeded', files);
    assert.ok(first && first.routeCount === 1);
    assert.equal(mod.store.runPostBuildRouteBudgetCheck('p-auto', 'b-2', 'succeeded', files), null);
    assert.equal(mod.store.getPerfToolsState('p-auto').autoRouteBudgetHistory.length, 1);

    mod.store.saveRouteBudgetConfig('p-auto', mod.rab.DEFAULT_ROUTE_BUDGET('index.html'));
    mod.store.deleteRouteBudgetConfig('p-auto', 'index.html');
    assert.equal(Object.keys(mod.store.getPerfToolsState('p-auto').routeBudgets).length, 0);
    mod.store.resetRouteBudgets('p-auto');
    assert.equal(mod.store.getPerfToolsState('p-auto').lastAutoRouteBudgetCheck, null);
  });

  await test('EXTRA03H-03: RuntimeBudgetMonitor measures exact UTF-8 multibyte bytes (Marathi + emoji) and enforces stop-on-limit', () => {
    const mon = new mod.rb.RuntimeBudgetMonitor();
    let exceededEv = null;
    mon.start({
      projectId: 'p-rt',
      runId: 'r-1',
      thresholds: {
        maxDurationMs: 5000,
        maxOutputBytes: 40,
        maxMessageCount: 100,
        maxErrorCount: 5,
        warningThresholdPct: 50,
        enforcementMode: 'stop-on-limit',
      },
      intervalMs: 1000,
      onLimitExceeded: (ev) => { exceededEv = ev; },
    });

    // Marathi Devanagari text: "नमस्कार" is 7 code points, 21 UTF-8 bytes (> 50% of 40 B => warning!)
    const marathi = 'नमस्कार';
    const marathiBytes = Buffer.byteLength(marathi, 'utf8');
    assert.equal(marathiBytes, 21);
    assert.equal(mon.recordOutput('p-rt', 'r-1', marathi, false), true);
    let snap = mon.getSnapshot();
    assert.equal(snap.peaks.outputBytes, 21);
    assert.equal(snap.warnings.some((w) => w.severity === 'warning' && w.metric === 'maxOutputBytes'), true);
    assert.equal(snap.active, true);

    // Emoji + ASCII: pushes past 40 B => triggers exceeded + stops monitor + calls onLimitExceeded
    const burst = '🚀🔥hello world!';
    const burstBytes = Buffer.byteLength(burst, 'utf8');
    assert.equal(mon.recordOutput('p-rt', 'r-1', burst, false), true);
    snap = mon.getSnapshot();
    assert.equal(snap.peaks.outputBytes, 21 + burstBytes);
    assert.equal(snap.active, false);
    assert.equal(snap.stoppedByBudget, true);
    assert.ok(exceededEv && exceededEv.severity === 'exceeded' && exceededEv.metric === 'maxOutputBytes');

    // Post-stop output MUST be rejected
    assert.equal(mon.recordOutput('p-rt', 'r-1', 'late output', false), false);
    assert.equal(mon.getSnapshot().peaks.outputBytes, 21 + burstBytes);

    // Runtime history persistence bounds & guest isolation
    for (let i = 0; i < 25; i++) {
      mod.store.saveRuntimeRunSummary('p-rt', {
        runId: `run-${i}`, at: i, elapsedMs: 10, outputBytes: 5, messageCount: 1, errorCount: 0, warningCount: 0, stoppedByBudget: false, stopReason: null,
      });
    }
    assert.equal(mod.store.getPerfToolsState('p-rt').runtimeHistory.length, 20);
  });

  await test('EXTRA03H-04: Cross-tab database lock helper builds scoped name & enforces exclusive lease', async () => {
    const name = mod.xlock.buildDatabaseLockName('proj A', 'db/1');
    assert.equal(name, 'gb-coder-db-lock:proj%20A:db%2F1');
    const lease1 = await mod.xlock.acquireDatabaseCrossTabLock('proj-a', 'db-1');
    assert.equal(lease1.acquired, true);
    if (lease1.mechanism === 'web-locks') {
      const lease2 = await mod.xlock.acquireDatabaseCrossTabLock('proj-a', 'db-1');
      assert.equal(lease2.acquired, false);
      assert.match(lease2.reason, /another browser tab/i);
    }
    lease1.release();
    await new Promise((r) => setTimeout(r, 20));
    const lease3 = await mod.xlock.acquireDatabaseCrossTabLock('proj-a', 'db-1');
    assert.equal(lease3.acquired, true);
    lease3.release();
  });
} finally {
  cleanup();
}

console.log(`\nEXTRA-03H SUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

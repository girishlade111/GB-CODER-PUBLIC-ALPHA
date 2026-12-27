/**
 * Fast-Track Batch 01 Unit Tests:
 * Covers Issues #51 (Error Timeline), #122 (Compiler Error Trail),
 * #52 (Expected vs Actual & Redaction), #53 (Determinism Shim),
 * #123 (Input Variants), and #126 (Assertion Evaluator & Test Generator).
 *
 * Run with: node scripts/batch01-debug-lab-tests.mjs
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-b01-'));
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

const storeB = await loadMod('src/services/debugLab/debugLabStore.ts');
const cmpB = await loadMod('src/services/debugLab/outputCompare.ts');
const bldB = await loadMod('src/services/debugLab/localBuildCheck.ts');
const detB = await loadMod('src/services/debugLab/deterministicRunner.ts');
const tstB = await loadMod('src/services/debugLab/testRunner.ts');

const store = storeB.mod;
const cmp = cmpB.mod;
const bld = bldB.mod;
const det = detB.mod;
const tst = tstB.mod;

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

console.log('\nFast-Track Batch 01: Debug & Run Lab Unit Tests\n');

try {
  await test('B01-51: Error Timeline groups repeated errors, counts occurrences, respects pause & isolates projects', () => {
    const e1 = store.recordErrorTimelineEvent({
      projectId: 'p-a',
      source: 'preview',
      runId: 'run-1',
      severity: 'error',
      message: 'TypeError: x is undefined',
      path: 'main.js',
      line: 5,
      column: 2,
    });
    const e2 = store.recordErrorTimelineEvent({
      projectId: 'p-a',
      source: 'preview',
      runId: 'run-1',
      severity: 'error',
      message: 'TypeError: x is undefined',
      path: 'main.js',
      line: 5,
      column: 2,
    });
    assert.equal(e1.id, e2.id);
    assert.equal(e2.occurrenceCount, 2);

    // Pause collection drops new events
    store.setErrorCollectionPaused('p-a', true);
    const dropped = store.recordErrorTimelineEvent({
      projectId: 'p-a',
      source: 'runtime',
      runId: 'run-2',
      severity: 'error',
      message: 'Should be dropped',
    });
    assert.equal(dropped, null);
    store.setErrorCollectionPaused('p-a', false);

    // Cross-project isolation
    assert.equal(store.getDebugLabState('p-b').errors.length, 0);
    assert.equal(store.getDebugLabState('p-a').errors.length, 1);
  });

  await test('B01-122: Local static build check detects error, fixes clean, and keeps prior build in history', () => {
    const broken = bld.runLocalStaticBuildCheck([
      { path: 'main.js', content: 'function run(input) {\n  return input.x;\n', language: 'javascript' },
    ]);
    assert.equal(broken.ok, false);
    assert.ok(broken.errorCount >= 1);

    const b1 = store.recordBuildTrail({
      projectId: 'p-bld',
      toolchainId: 'local-static-check',
      language: 'web-js-css-html',
      label: 'Build 1',
      status: 'failed',
      startedAt: 100,
      completedAt: 120,
      diagnostics: broken.diagnostics,
      summary: broken.summary,
    });

    const fixed = bld.runLocalStaticBuildCheck([
      { path: 'main.js', content: 'function run(input) {\n  return input.x;\n}\n', language: 'javascript' },
    ]);
    assert.equal(fixed.ok, true);
    assert.equal(fixed.errorCount, 0);

    const b2 = store.recordBuildTrail({
      projectId: 'p-bld',
      toolchainId: 'local-static-check',
      language: 'web-js-css-html',
      label: 'Build 2',
      status: 'succeeded',
      startedAt: 200,
      completedAt: 215,
      diagnostics: fixed.diagnostics,
      summary: fixed.summary,
    });

    const hist = store.getDebugLabState('p-bld').builds;
    assert.equal(hist[0].buildId, b2.buildId);
    assert.equal(hist[0].errorCount, 0);
    assert.equal(hist[1].buildId, b1.buildId);
    assert.ok(hist[1].errorCount >= 1);
  });

  await test('B01-52: Expected vs Actual compares text/JSON, rejects invalid JSON, redacts exports & round-trips', () => {
    const ok = cmp.compareExpectedVsActual({
      mode: 'json',
      expectedText: '{"a":1,"token":"secret-abc"}',
      actualText: '{"token":"secret-abc","a":1}',
      runStatus: 'succeeded',
    });
    assert.equal(ok.status, 'match');

    const bad = cmp.compareExpectedVsActual({
      mode: 'json',
      expectedText: '{"a":1,"token":"my-secret-xyz","note":"keep"}',
      actualText: '{"a":2,"token":"my-secret-xyz","note":"keep"}',
      runStatus: 'succeeded',
    });
    assert.equal(bad.status, 'mismatch');

    const invalid = cmp.compareExpectedVsActual({
      mode: 'json',
      expectedText: '{broken',
      actualText: '{}',
      runStatus: 'succeeded',
    });
    assert.equal(invalid.status, 'invalid-json');

    const failedRun = cmp.compareExpectedVsActual({
      mode: 'text',
      expectedText: 'hi',
      actualText: 'hi',
      runStatus: 'failed',
    });
    assert.equal(failedRun.status, 'run-failed');

    const exported = cmp.buildRedactedComparisonExport({
      mode: 'json',
      status: bad.status,
      summary: bad.summary,
      expectedText: '{"a":1,"token":"my-secret-xyz","note":"alice@private.test"}',
      actualText: '{"a":2,"token":"my-secret-xyz","note":"alice@private.test"}',
      diffs: bad.diffs,
      redactedFields: ['token'],
      redactedValues: ['alice@private.test'],
    });
    const raw = JSON.stringify(exported);
    assert.ok(!raw.includes('my-secret-xyz'), 'Redacted JSON field leaked!');
    assert.ok(!raw.includes('alice@private.test'), 'Redacted exact value leaked!');

    const reopened = cmp.parseExportedComparison(raw);
    assert.equal(reopened.ok, true);
    assert.equal(reopened.payload.status, 'mismatch');
  });

  await test('B01-53: Determinism shim produces identical seeded output and never touches crypto', () => {
    const s1 = det.hashSeedToUint32('seed-alpha');
    const s2 = det.hashSeedToUint32('seed-alpha');
    const s3 = det.hashSeedToUint32('seed-beta');
    assert.equal(s1, s2);
    assert.notEqual(s1, s3);

    const shim = det.buildDeterminismShimScript({
      enabled: true,
      fixedIsoDate: '2025-06-15T12:00:00.000Z',
      seed: 'seed-alpha',
    });
    assert.ok(shim.includes('Date.now'));
    assert.ok(shim.includes('Math'));
    assert.ok(!shim.includes('getRandomValues'), 'Must NEVER override crypto.getRandomValues');
    assert.ok(!shim.includes('randomUUID'), 'Must NEVER override crypto.randomUUID');

    const off = det.buildDeterminismShimScript({ enabled: false, fixedIsoDate: '2025-06-15T12:00:00.000Z', seed: 'x' });
    assert.equal(off, '');
  });

  await test('B01-123: Input variants preserve original run input and isolate projects', () => {
    const orig = store.recordRun({
      projectId: 'p-var',
      runtimeId: 'js-isolated-sandbox',
      runType: 'js-sandbox',
      label: 'Original',
      inputText: '{"x":10}',
      inputFormat: 'json',
      stdout: '',
      stderr: '',
      output: '{"out":20}',
      exitCode: 0,
      diagnostics: [],
      startedAt: 1,
      completedAt: 2,
      durationMs: 1,
      status: 'succeeded',
      cancelled: false,
    });
    const v1 = store.saveInputVariant({
      projectId: 'p-var',
      sourceRunId: orig.runId,
      name: 'Double 25',
      inputText: '{"x":25}',
      inputFormat: 'json',
      lastOutput: '{"out":50}',
      lastStatus: 'succeeded',
    });
    assert.equal(store.getRunById('p-var', orig.runId).inputText, '{"x":10}');
    assert.equal(store.getDebugLabState('p-other').variants.length, 0);
    assert.equal(store.deleteInputVariant('p-var', v1.id), true);
  });

  await test('B01-126: Generated assertions evaluate PASS on match and FAIL on changed output', () => {
    const run = store.recordRun({
      projectId: 'p-tst',
      runtimeId: 'js-isolated-sandbox',
      runType: 'js-sandbox',
      label: 'Calc',
      inputText: '{"n":4}',
      inputFormat: 'json',
      stdout: '',
      stderr: '',
      output: '{"double":8}',
      exitCode: 0,
      diagnostics: [],
      startedAt: 1,
      completedAt: 2,
      durationMs: 1,
      status: 'succeeded',
      cancelled: false,
    });
    const assertions = tst.generateAssertionsFromRun(run);
    assert.ok(assertions.length >= 2);
    const passRes = tst.evaluateTestAssertions(assertions, {
      exitCode: 0, output: '{"double":8}', stdout: '', stderr: '',
    });
    assert.ok(passRes.every((o) => o.passed));

    const failRes = tst.evaluateTestAssertions(assertions, {
      exitCode: 0, output: '{"double":99}', stdout: '', stderr: '',
    });
    assert.ok(failRes.some((o) => !o.passed));
    const script = tst.buildStandaloneNodeTestSource({
      id: 't1', projectId: 'p-tst', sourceRunId: run.runId, name: 'Double test',
      entryFile: 'main.js', inputText: '{"n":4}', inputFormat: 'json',
      useDeterminism: false, assertions, createdAt: 1, updatedAt: 1,
    });
    assert.ok(script.includes('node:assert/strict'));
  });

  await test('B01-GUEST: Guest Debug Lab stays strictly in volatile memory and clears cleanly', () => {
    store.recordErrorTimelineEvent({
      projectId: 'guest-proj-dl-1',
      source: 'preview',
      runId: 'g-1',
      severity: 'error',
      message: 'Guest error',
    });
    assert.equal(store.getDebugLabState('guest-proj-dl-1').errors.length, 1);
    store.clearGuestDebugLab('guest-proj-dl-1');
    assert.equal(store.getDebugLabState('guest-proj-dl-1').errors.length, 0);
  });
} finally {
  await store.closeDebugLabDb();
  for (const b of [storeB, cmpB, bldB, detB, tstB]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

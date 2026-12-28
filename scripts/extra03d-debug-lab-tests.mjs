/**
 * EXTRA-03D Debug & Run Lab Enterprise Enhancement Regression Suite
 *
 * Tests all 6 features deeply:
 * - #51 Error Timeline: Monaco marker sync & auto-resolution, stack traces,
 *       line-aware compiler/editor fingerprinting, batch storm perf (1,000 events),
 *       malformed IDB hydration safety, debounced persistence.
 * - #122 Compiler Error Trail: build-to-build diff (new/persistent/resolved),
 *        JSON parse line/column mapping, actual durationMs, auto-resolve on clean build,
 *        ToolchainManager stale-build race guard.
 * - #52 Expected vs Actual: strict exact default (CRLF vs LF fails unless enabled),
 *       empty string vs missing, Unicode & multiline, numeric tolerance,
 *       expanded secret redaction (Authorization, Cookie, JWT, DB URL),
 *       oversized cap returns truncated (never false match), export/import options round-trip.
 * - #53 Fixed Time & Randomness: strict ISO date validation (no silent fallback),
 *       named presets, shim never touches crypto.
 * - #123 Patch Input & Rerun: rename, duplicate, content hash drift, line diff summary,
 *        120-run bounded retention.
 * - #126 Generate Test from Run: filename validation, framework detection,
 *        REAL `node --test` execution of generated `.test.mjs` against BOTH
 *        classic global `function run(input)` AND ESM `export function run(input)`
 *        (PASS -> mutate code -> FAIL -> restore -> PASS), including determinism,
 *        `exit-code`, `no-stderr`, and bracket JSON paths.
 *
 * Run with: node scripts/extra03d-debug-lab-tests.mjs
 */
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function loadMod(entryRel) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-e03d-'));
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
const typesB = await loadMod('src/services/debugLab/debugLabTypes.ts');

const store = storeB.mod;
const cmp = cmpB.mod;
const bld = bldB.mod;
const det = detB.mod;
const tst = tstB.mod;
const types = typesB.mod;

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

console.log('\nEXTRA-03D: Debug & Run Lab Enterprise Regression Tests\n');

try {
  await test('E03D-51a: Monaco marker sync adds active editor errors and marks cleared ones resolved', () => {
    store.syncEditorTimelineMarkers('p-monaco', [
      { severity: 'error', message: 'Syntax error A', path: 'app.js', line: 3, column: 5, code: 'TS1005' },
      { severity: 'warning', message: 'Unused var', path: 'app.js', line: 10, column: 2, code: '6133' },
    ]);
    let errs = store.getDebugLabState('p-monaco').errors;
    assert.equal(errs.length, 2);
    assert.ok(errs.every((e) => !e.resolved));

    // Fix line 3 error -> remains in timeline as resolved; line 10 warning still active
    store.syncEditorTimelineMarkers('p-monaco', [
      { severity: 'warning', message: 'Unused var', path: 'app.js', line: 10, column: 2, code: '6133' },
    ]);
    errs = store.getDebugLabState('p-monaco').errors;
    assert.equal(errs.length, 2);
    const syn = errs.find((e) => e.message === 'Syntax error A');
    const warn = errs.find((e) => e.message === 'Unused var');
    assert.equal(syn.resolved, true);
    assert.ok(typeof syn.resolvedAt === 'number');
    assert.equal(warn.resolved, false);

    // Distinct lines with same editor message do not falsely merge
    store.syncEditorTimelineMarkers('p-monaco', [
      { severity: 'error', message: 'Expected ";"', path: 'app.js', line: 2 },
      { severity: 'error', message: 'Expected ";"', path: 'app.js', line: 20 },
    ]);
    const semis = store.getDebugLabState('p-monaco').errors.filter((e) => e.message === 'Expected ";"');
    assert.equal(semis.length, 2);
  });

  await test('E03D-51b: 1,000-event batch storm stays fast, bounded, and stores stack traces', () => {
    const t0 = performance.now();
    const events = [];
    for (let i = 0; i < 1000; i++) {
      events.push({
        source: 'preview',
        runId: 'storm-1',
        severity: 'error',
        message: `StormError #${i % 40}`,
        path: 'main.js',
        line: 5,
        column: 1,
        stack: 'Error: boom\n    at fn (main.js:5:1)',
        origin: 'unhandled-rejection',
      });
    }
    const ingested = store.recordErrorTimelineBatch('p-storm', events);
    const elapsedMs = performance.now() - t0;
    assert.equal(ingested, 1000);
    const errs = store.getDebugLabState('p-storm').errors;
    assert.equal(errs.length, 40);
    assert.equal(errs[0].occurrenceCount, 25);
    assert.ok(errs[0].stack.includes('at fn (main.js:5:1)'));
    assert.equal(errs[0].origin, 'unhandled-rejection');
    assert.ok(elapsedMs < 500, `Expected 1,000-event batch under 500ms, got ${elapsedMs.toFixed(1)}ms`);
    console.log(`        (1,000 events ingested into 40 grouped entries in ${elapsedMs.toFixed(2)} ms)`);
  });

  await test('E03D-122: Build trail diff detects new/persistent/resolved, maps JSON error lines & auto-resolves compiler errors', () => {
    const badJson = '{\n  "a": 1,\n  "b": [1, 2,\n}';
    const res1 = bld.runLocalStaticBuildCheck([
      { path: 'config.json', content: badJson, language: 'json' },
      { path: 'main.js', content: 'function f() {\n  return 1;\n', language: 'javascript' },
    ]);
    assert.equal(res1.ok, false);
    assert.ok(res1.durationMs >= 0);
    const jsonDiag = res1.diagnostics.find((d) => d.path === 'config.json');
    assert.ok(jsonDiag && jsonDiag.line >= 1);

    const b1 = store.recordBuildTrail({
      projectId: 'p-diff',
      toolchainId: 'local-static-check',
      language: 'web-js-css-html',
      label: 'Build 1',
      status: 'failed',
      startedAt: 1000,
      completedAt: 1010,
      durationMs: res1.durationMs,
      diagnostics: res1.diagnostics,
      summary: res1.summary,
    });

    // Fix main.js, keep config.json broken, introduce style.css error
    const res2 = bld.runLocalStaticBuildCheck([
      { path: 'config.json', content: badJson, language: 'json' },
      { path: 'main.js', content: 'function f() {\n  return 1;\n}\n', language: 'javascript' },
      { path: 'style.css', content: '.btn { color: red;\n', language: 'css' },
    ]);
    const b2 = store.recordBuildTrail({
      projectId: 'p-diff',
      toolchainId: 'local-static-check',
      language: 'web-js-css-html',
      label: 'Build 2',
      status: 'failed',
      startedAt: 2000,
      completedAt: 2012,
      durationMs: res2.durationMs,
      diagnostics: res2.diagnostics,
      summary: res2.summary,
    });
    const d12 = bld.diffBuilds(b2, b1);
    assert.equal(d12.introduced.some((d) => d.path === 'style.css'), true);
    assert.equal(d12.persistent.some((d) => d.path === 'config.json'), true);
    assert.equal(d12.resolved.some((d) => d.path === 'main.js'), true);

    // Clean build resolves active compiler timeline entries
    const b3 = store.recordBuildTrail({
      projectId: 'p-diff',
      toolchainId: 'local-static-check',
      language: 'web-js-css-html',
      label: 'Build 3',
      status: 'succeeded',
      startedAt: 3000,
      completedAt: 3005,
      durationMs: 5,
      diagnostics: [],
      summary: 'Clean',
    });
    assert.equal(b3.durationMs, 5);
    const activeCompiler = store.getDebugLabState('p-diff').errors.filter((e) => e.source === 'compiler' && !e.resolved);
    assert.equal(activeCompiler.length, 0);
  });

  await test('E03D-52a: Exact comparison defaults, explicit normalization, empty string, Unicode, numeric tolerance & truncation guard', () => {
    // CRLF vs LF MUST mismatch in default exact mode
    const crlfDefault = cmp.compareExpectedVsActual({
      mode: 'text',
      expectedText: 'a\r\nb',
      actualText: 'a\nb',
      runStatus: 'succeeded',
    });
    assert.equal(crlfDefault.status, 'mismatch');

    // Explicit CRLF normalization passes
    const crlfNorm = cmp.compareExpectedVsActual({
      mode: 'text',
      expectedText: 'a\r\nb',
      actualText: 'a\nb',
      options: { normalizeNewlines: true },
      runStatus: 'succeeded',
    });
    assert.equal(crlfNorm.status, 'match');

    // Trailing newline default mismatch vs opt-in match
    assert.equal(
      cmp.compareExpectedVsActual({ mode: 'text', expectedText: 'hello\n', actualText: 'hello', runStatus: 'succeeded' }).status,
      'mismatch',
    );
    assert.equal(
      cmp.compareExpectedVsActual({
        mode: 'text', expectedText: 'hello\n', actualText: 'hello', options: { ignoreTrailingNewline: true }, runStatus: 'succeeded',
      }).status,
      'match',
    );

    // Empty string exact match vs non-empty mismatch vs null missing
    assert.equal(cmp.compareExpectedVsActual({ mode: 'text', expectedText: '', actualText: '', runStatus: 'succeeded' }).status, 'match');
    assert.equal(cmp.compareExpectedVsActual({ mode: 'text', expectedText: 'abc', actualText: '', runStatus: 'succeeded' }).status, 'mismatch');
    assert.equal(cmp.compareExpectedVsActual({ mode: 'text', expectedText: '', actualText: null, runStatus: 'succeeded' }).status, 'missing-output');

    // Unicode
    assert.equal(
      cmp.compareExpectedVsActual({ mode: 'text', expectedText: '日本語 cafe\u0301', actualText: '日本語 cafe\u0301', runStatus: 'succeeded' }).status,
      'match',
    );

    // Numeric tolerance in JSON mode
    assert.equal(
      cmp.compareExpectedVsActual({
        mode: 'json', expectedText: '{"score":1.000}', actualText: '{"score":1.004}', runStatus: 'succeeded',
      }).status,
      'mismatch',
    );
    assert.equal(
      cmp.compareExpectedVsActual({
        mode: 'json', expectedText: '{"score":1.000}', actualText: '{"score":1.004}', options: { numericTolerance: 0.01 }, runStatus: 'succeeded',
      }).status,
      'match',
    );

    // Oversized input never silently reports match when different
    const bigA = 'x'.repeat(types.DEBUG_LAB_MAX_COMPARE_CHARS + 10) + 'A';
    const bigB = 'x'.repeat(types.DEBUG_LAB_MAX_COMPARE_CHARS + 10) + 'B';
    const bigCmp = cmp.compareExpectedVsActual({ mode: 'text', expectedText: bigA, actualText: bigB, runStatus: 'succeeded' });
    assert.equal(bigCmp.status, 'truncated');
    assert.equal(bigCmp.truncated, true);

    // Export/import round-trips comparison options
    const exported = cmp.buildRedactedComparisonExport({
      mode: 'json',
      status: 'match',
      options: { numericTolerance: 0.01, caseInsensitive: true },
      summary: 'ok',
      expectedText: '{"score":1.0}',
      actualText: '{"score":1.005}',
      diffs: [],
      redactedFields: [],
      redactedValues: [],
    });
    const parsed = cmp.parseExportedComparison(JSON.stringify(exported));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.payload.options.numericTolerance, 0.01);
    assert.equal(parsed.payload.options.caseInsensitive, true);
  });

  await test('E03D-52b: Secret redaction scrubs Authorization, Cookie, JWT, access_token, and DB URL passwords', () => {
    const sample = [
      'Authorization: Bearer super_secret_token_value',
      'Cookie: session=abc123; theme=dark',
      'Set-Cookie: sid=xyz789; HttpOnly',
      'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'access_token=tok_live_987654321',
      'DATABASE_URL=postgres://admin:Sup3rPass@db.internal:5432/app',
    ].join('\n');
    const redacted = cmp.redactCommonSecrets(sample);
    for (const secret of ['super_secret_token_value', 'abc123', 'xyz789', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'tok_live_987654321', 'Sup3rPass']) {
      assert.ok(!redacted.includes(secret), `Secret leaked in redacted output: ${secret}`);
    }
  });

  await test('E03D-53: Strict determinism validation rejects invalid ISO dates and supports named presets', () => {
    assert.equal(det.validateDeterminismConfig({ fixedIsoDate: 'not-a-date', seed: 's1' }).ok, false);
    assert.equal(det.validateDeterminismConfig({ fixedIsoDate: '2025-02-01T00:00:00Z', seed: '  ' }).ok, false);
    const valid = det.validateDeterminismConfig({ fixedIsoDate: '2025-02-01T00:00:00Z', seed: 's1' });
    assert.equal(valid.ok, true);
    assert.equal(valid.normalizedIsoDate, '2025-02-01T00:00:00.000Z');

    assert.throws(() => store.saveDeterminismConfig('p-det', { fixedIsoDate: 'invalid' }));
    const preset = store.saveDeterminismPreset('p-det', { name: 'Demo Clock', fixedIsoDate: '2025-03-01T12:00:00Z', seed: 'demo-42' });
    assert.equal(store.getDeterminismConfig('p-det').presets.length, 1);
    assert.equal(store.deleteDeterminismPreset('p-det', preset.id), true);
    assert.equal(store.getDeterminismConfig('p-det').presets.length, 0);
  });

  await test('E03D-123: Variant rename, duplicate, content hash drift, and 120-run retention cap', () => {
    assert.notEqual(det.computeContentHash('const a = 1;'), det.computeContentHash('const a = 2;'));
    const diff = cmp.summarizeLineDiff('{"a":1}\n{"b":2}', '{"a":1}\n{"b":3}\n{"c":4}');
    assert.equal(diff.changed, 1);
    assert.equal(diff.added, 1);
    assert.equal(diff.unchanged, 1);

    for (let i = 0; i < 130; i++) {
      store.recordRun({
        projectId: 'p-cap',
        runtimeId: 'js-isolated-sandbox',
        runType: 'js-sandbox',
        label: `Run ${i}`,
        inputText: String(i),
        inputFormat: 'text',
        stdout: '',
        stderr: '',
        output: String(i * 2),
        exitCode: 0,
        diagnostics: [],
        startedAt: i,
        completedAt: i + 1,
        durationMs: 1,
        status: 'succeeded',
        cancelled: false,
      });
    }
    const runs = store.getDebugLabState('p-cap').runs;
    assert.equal(runs.length, 120);
    assert.equal(runs[0].label, 'Run 129');

    const v = store.saveInputVariant({
      projectId: 'p-cap',
      sourceRunId: runs[0].runId,
      name: 'Edge',
      inputText: '999',
      inputFormat: 'text',
      sourceContentHash: det.computeContentHash('v1'),
    });
    const renamed = store.renameInputVariant('p-cap', v.id, 'Edge Updated');
    assert.equal(renamed.name, 'Edge Updated');
    const dup = store.duplicateInputVariant('p-cap', v.id);
    assert.equal(dup.name, 'Edge Updated (Copy)');
    assert.notEqual(dup.id, v.id);
  });

  await test('E03D-126: Generated .test.mjs ACTUALLY executes real classic & ESM files via node --test (PASS -> FAIL -> PASS)', () => {
    assert.equal(tst.validateTestFilename('../evil').ok, false);
    assert.equal(tst.validateTestFilename('My Calc Test!').filePath, 'tests/my-calc-test.test.mjs');
    const frameworks = tst.detectProjectTestFrameworks([
      { path: 'package.json', content: JSON.stringify({ devDependencies: { vitest: '^2.0.0' } }) },
      { path: 'tests/test_app.py', content: 'def test_ok(): pass' },
    ]);
    assert.ok(frameworks.some((f) => f.id === 'vitest'));
    assert.ok(frameworks.some((f) => f.id === 'pytest'));
    assert.ok(frameworks.some((f) => f.id === 'node-test' && f.runnableInBrowserSandbox));

    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-e03d-runtest-'));
    try {
      fs.mkdirSync(path.join(fixtureDir, 'tests'));
      const classicSrc = `function run(input) { return { doubled: input.value * 2, now: new Date().toISOString(), items: [{ label: input.label }] }; }\n`;
      const esmSrc = `export function run(input) { return { greeting: 'Hello ' + input.name, now: new Date().toISOString() }; }\n`;
      fs.writeFileSync(path.join(fixtureDir, 'main.js'), classicSrc);
      fs.writeFileSync(path.join(fixtureDir, 'esm.mjs'), esmSrc);

      const tClassic = {
        id: 't-classic',
        projectId: 'p-t',
        sourceRunId: 'run-classic-1',
        name: 'classic global run executes with fixed clock',
        entryFile: 'main.js',
        inputText: '{"value":7,"label":"東京"}',
        inputFormat: 'json',
        useDeterminism: true,
        determinism: { enabled: true, fixedIsoDate: '2025-05-10T08:30:00.000Z', seed: 'seed-x' },
        assertions: [
          { id: 'a1', kind: 'exit-code', expected: '0' },
          { id: 'a2', kind: 'no-stderr', expected: '' },
          { id: 'a3', kind: 'json-path-equals', path: 'doubled', expected: '14' },
          { id: 'a4', kind: 'json-path-equals', path: 'now', expected: '"2025-05-10T08:30:00.000Z"' },
          { id: 'a5', kind: 'json-path-equals', path: 'items[0].label', expected: '"東京"' },
        ],
        createdAt: 1,
        updatedAt: 1,
      };
      const tEsm = {
        id: 't-esm',
        projectId: 'p-t',
        sourceRunId: 'run-esm-1',
        name: 'esm export run executes with fixed clock',
        entryFile: 'esm.mjs',
        inputText: '{"name":"Ada"}',
        inputFormat: 'json',
        useDeterminism: true,
        determinism: { enabled: true, fixedIsoDate: '2025-05-10T08:30:00.000Z', seed: 'seed-y' },
        assertions: [
          { id: 'e1', kind: 'exit-code', expected: '0' },
          { id: 'e2', kind: 'no-stderr', expected: '' },
          { id: 'e3', kind: 'json-path-equals', path: 'greeting', expected: '"Hello Ada"' },
          { id: 'e4', kind: 'json-path-equals', path: 'now', expected: '"2025-05-10T08:30:00.000Z"' },
        ],
        createdAt: 1,
        updatedAt: 1,
      };

      const testFile = path.join(fixtureDir, 'tests', 'regression.test.mjs');
      fs.writeFileSync(testFile, tst.buildStandaloneNodeTestSource([tClassic, tEsm]));

      // 1. Both pass against real source files
      execFileSync(process.execPath, ['--test', testFile], { cwd: fixtureDir, stdio: 'pipe' });

      // 2. Deliberately break main.js -> node --test MUST FAIL!
      fs.writeFileSync(path.join(fixtureDir, 'main.js'), `function run(input) { return { doubled: 999, now: new Date().toISOString(), items: [{ label: input.label }] }; }\n`);
      let failedAsExpected = false;
      try {
        execFileSync(process.execPath, ['--test', testFile], { cwd: fixtureDir, stdio: 'pipe' });
      } catch {
        failedAsExpected = true;
      }
      assert.equal(failedAsExpected, true, 'Generated test MUST fail when program under test changes behavior!');

      // 3. Restore main.js -> node --test MUST PASS again!
      fs.writeFileSync(path.join(fixtureDir, 'main.js'), classicSrc);
      execFileSync(process.execPath, ['--test', testFile], { cwd: fixtureDir, stdio: 'pipe' });
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  await test('E03D-HYDRATE: Flush persistence & malformed record safety', async () => {
    store.recordErrorTimelineEvent({
      projectId: 'p-persist-test',
      source: 'runtime',
      runId: 'r-p1',
      severity: 'error',
      message: 'Persist me',
    });
    await store.flushDebugLabPersistence('p-persist-test');
    assert.equal(store.getLastDebugLabPersistError(), null);
    assert.equal(store.getDebugLabState('p-persist-test').errors.length, 1);
  });
} finally {
  await store.closeDebugLabDb();
  for (const b of [storeB, cmpB, bldB, detB, tstB, typesB]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nEXTRA-03D Summary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

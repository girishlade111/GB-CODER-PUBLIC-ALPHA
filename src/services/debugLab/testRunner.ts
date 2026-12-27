/**
 * Generate & Execute Reusable Tests from Real Runs (Issue #126).
 *
 * Pure assertion evaluator (`evaluateTestAssertions`) is exported for Node unit
 * testing; `executeGeneratedTest()` executes the actual project code inside the
 * isolated opaque-origin JS sandbox (`runInIsolatedJsSandbox`).
 */
import type {
  GeneratedTestRecord,
  GeneratedTestRunResult,
  RunRecord,
  TestAssertion,
  TestAssertionOutcome,
} from './debugLabTypes.ts';
import { resolveJsonPath } from './outputCompare.ts';
import { runInIsolatedJsSandbox } from './deterministicRunner.ts';

function makeAssertId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

export function generateAssertionsFromRun(run: RunRecord): TestAssertion[] {
  const assertions: TestAssertion[] = [
    {
      id: makeAssertId('asrt-exit'),
      kind: 'exit-code',
      expected: String(run.exitCode ?? 0),
    },
  ];
  if (!run.stderr.trim()) {
    assertions.push({
      id: makeAssertId('asrt-err'),
      kind: 'no-stderr',
      expected: '',
    });
  }
  const actualOut = run.output || run.stdout || '';
  if (actualOut) {
    try {
      const parsed = JSON.parse(actualOut);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 3);
        for (const k of keys) {
          assertions.push({
            id: makeAssertId('asrt-jp'),
            kind: 'json-path-equals',
            path: k,
            expected: JSON.stringify((parsed as Record<string, unknown>)[k]),
          });
        }
        return assertions;
      }
    } catch {
      // Plain text fallback below
    }
    assertions.push({
      id: makeAssertId('asrt-eq'),
      kind: 'equals',
      expected: actualOut,
    });
  }
  return assertions;
}

export function evaluateTestAssertions(
  assertions: TestAssertion[],
  actual: { exitCode: number | null; output: string; stdout: string; stderr: string },
): TestAssertionOutcome[] {
  const actualOut = (actual.output || actual.stdout || '').replace(/\r\n/g, '\n');
  return assertions.map((a) => {
    switch (a.kind) {
      case 'exit-code': {
        const got = String(actual.exitCode ?? '');
        const passed = got === a.expected.trim();
        return {
          assertionId: a.id,
          kind: a.kind,
          expected: a.expected.trim(),
          actual: got,
          passed,
          reason: passed ? undefined : `Expected exit code ${a.expected.trim()}, got ${got || 'null'}.`,
        };
      }
      case 'no-stderr': {
        const passed = actual.stderr.trim() === '';
        return {
          assertionId: a.id,
          kind: a.kind,
          expected: '(empty stderr)',
          actual: actual.stderr.trim(),
          passed,
          reason: passed ? undefined : `Unexpected stderr: ${actual.stderr.trim().slice(0, 200)}`,
        };
      }
      case 'contains': {
        const passed = actualOut.includes(a.expected);
        return {
          assertionId: a.id,
          kind: a.kind,
          expected: a.expected,
          actual: actualOut,
          passed,
          reason: passed ? undefined : `Output does not contain expected substring.`,
        };
      }
      case 'json-path-equals': {
        let parsed: unknown;
        try {
          parsed = JSON.parse(actualOut);
        } catch (err) {
          return {
            assertionId: a.id,
            kind: a.kind,
            path: a.path,
            expected: a.expected,
            actual: actualOut,
            passed: false,
            reason: `Output is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        const resolved = resolveJsonPath(parsed, a.path ?? '');
        if (!resolved.found) {
          return {
            assertionId: a.id,
            kind: a.kind,
            path: a.path,
            expected: a.expected,
            actual: '(missing path)',
            passed: false,
            reason: `JSON path "${a.path}" not found in actual output.`,
          };
        }
        const gotStr = JSON.stringify(resolved.value);
        let expNorm = a.expected.trim();
        try {
          expNorm = JSON.stringify(JSON.parse(expNorm));
        } catch {
          // Compare literal string if user entered unquoted string
        }
        const passed = gotStr === expNorm || String(resolved.value) === a.expected.trim();
        return {
          assertionId: a.id,
          kind: a.kind,
          path: a.path,
          expected: expNorm,
          actual: gotStr,
          passed,
          reason: passed ? undefined : `At "${a.path}": expected ${expNorm}, got ${gotStr}.`,
        };
      }
      case 'equals':
      default: {
        const expNorm = a.expected.replace(/\r\n/g, '\n');
        const passed = actualOut === expNorm;
        return {
          assertionId: a.id,
          kind: a.kind,
          expected: expNorm,
          actual: actualOut,
          passed,
          reason: passed ? undefined : 'Actual output differs from expected text.',
        };
      }
    }
  });
}

export async function executeGeneratedTest(
  test: GeneratedTestRecord,
  liveCode: string,
  runId: string,
): Promise<GeneratedTestRunResult> {
  const exec = await runInIsolatedJsSandbox({
    code: liveCode,
    inputText: test.inputText,
    inputFormat: test.inputFormat,
    entryFile: test.entryFile,
    determinism:
      test.useDeterminism && test.determinism?.enabled
        ? {
            enabled: true,
            fixedIsoDate: test.determinism.fixedIsoDate,
            seed: test.determinism.seed,
            updatedAt: Date.now(),
          }
        : null,
  });
  const outcomes = evaluateTestAssertions(test.assertions, {
    exitCode: exec.exitCode,
    output: exec.output,
    stdout: exec.stdout,
    stderr: exec.stderr,
  });
  const passed = outcomes.length > 0 && outcomes.every((o) => o.passed);
  return {
    runId,
    passed,
    executedAt: Date.now(),
    durationMs: exec.durationMs,
    exitCode: exec.exitCode,
    actualOutput: exec.output || exec.stdout,
    actualStderr: exec.stderr,
    outcomes,
    error: passed
      ? undefined
      : outcomes.find((o) => !o.passed)?.reason ?? (exec.stderr || 'One or more assertions failed.'),
  };
}

/** Generates a standalone runnable Node `.test.mjs` script from a saved test definition. */
export function buildStandaloneNodeTestSource(test: GeneratedTestRecord): string {
  const header = `// Generated by GB Coder (#126) from run ${test.sourceRunId}\nimport assert from 'node:assert/strict';\nimport test from 'node:test';\n\n`;
  const inputLiteral = JSON.stringify(test.inputText);
  const assertionsLiteral = JSON.stringify(test.assertions, null, 2);
  const entryPath = test.entryFile || 'main.js';

  return `${header}test(${JSON.stringify(test.name)}, async () => {\n` +
    `  const inputRaw = ${inputLiteral};\n` +
    `  const input = ${test.inputFormat === 'json' ? 'JSON.parse(inputRaw)' : 'inputRaw'};\n` +
    `  // Execute project module "${entryPath}" exporting run(input)\n` +
    `  const mod = await import(${JSON.stringify(`./${entryPath.replace(/^\.?\//, '')}`)});\n` +
    `  const actual = await mod.run(input);\n` +
    `  const actualStr = typeof actual === 'string' ? actual : JSON.stringify(actual);\n` +
    `  const assertions = ${assertionsLiteral};\n` +
    `  for (const a of assertions) {\n` +
    `    if (a.kind === 'equals') assert.equal(actualStr, a.expected);\n` +
    `    if (a.kind === 'contains') assert.ok(actualStr.includes(a.expected));\n` +
    `    if (a.kind === 'json-path-equals') {\n` +
    `      const val = a.path.split('.').reduce((acc, k) => acc?.[k], JSON.parse(actualStr));\n` +
    `      assert.equal(JSON.stringify(val), JSON.stringify(JSON.parse(a.expected)));\n` +
    `    }\n` +
    `  }\n` +
    `});\n`;
}

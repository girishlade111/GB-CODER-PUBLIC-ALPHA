/**
 * Generate & Execute Reusable Tests from Real Runs (Issue #126).
 *
 * Pure assertion evaluator (`evaluateTestAssertions`) and standalone Node test
 * generator (`buildStandaloneNodeTestSource`) are exported for Node testing;
 * `executeGeneratedTest()` executes the actual project code inside the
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
import { hashSeedToUint32, runInIsolatedJsSandbox } from './deterministicRunner.ts';

function makeAssertId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Validates and normalizes a generated test filename into a safe `tests/<slug>.test.mjs` path. */
export function validateTestFilename(name: string): { ok: boolean; filePath: string; slug: string; error?: string } {
  const raw = String(name ?? '').trim();
  if (!raw) {
    return { ok: false, filePath: 'tests/generated.test.mjs', slug: 'generated', error: 'Test name is required.' };
  }
  if (raw.includes('..') || raw.includes('\\') || raw.startsWith('/')) {
    return { ok: false, filePath: 'tests/generated.test.mjs', slug: 'generated', error: 'Test name cannot contain path traversal characters.' };
  }
  const slug = raw
    .toLowerCase()
    .replace(/\.test\.(?:m?js|ts)$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug) {
    return { ok: false, filePath: 'tests/generated.test.mjs', slug: 'generated', error: 'Test name must include at least one letter or digit.' };
  }
  return { ok: true, slug, filePath: `tests/${slug}.test.mjs` };
}

export interface DetectedTestFramework {
  id: 'node-test' | 'vitest' | 'jest' | 'pytest' | 'minitest';
  label: string;
  runnableInBrowserSandbox: boolean;
  note: string;
}

/** Detects project test framework hints statically without running code or installing packages. */
export function detectProjectTestFrameworks(
  files: Array<{ path: string; content?: string }>,
): DetectedTestFramework[] {
  const found: DetectedTestFramework[] = [];
  const pkgFile = files.find((f) => /(?:^|\/)package\.json$/i.test(f.path));
  let deps: Record<string, string> = {};
  if (pkgFile?.content) {
    try {
      const parsed = JSON.parse(pkgFile.content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      deps = { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
    } catch {
      // ignore malformed package.json
    }
  }
  if (deps.vitest) {
    found.push({
      id: 'vitest',
      label: 'Vitest',
      runnableInBrowserSandbox: false,
      note: 'Detected in package.json; run via WebContainer/local terminal (`npx vitest`).',
    });
  }
  if (deps.jest) {
    found.push({
      id: 'jest',
      label: 'Jest',
      runnableInBrowserSandbox: false,
      note: 'Detected in package.json; run via WebContainer/local terminal (`npx jest`).',
    });
  }
  if (files.some((f) => /(?:^|\/)test_[^/]+\.py$|_test\.py$/i.test(f.path))) {
    found.push({
      id: 'pytest',
      label: 'pytest',
      runnableInBrowserSandbox: false,
      note: 'Python tests detected; run via Workflows & Tooling (Pyodide pytest).',
    });
  }
  if (files.some((f) => /_test\.rb$|_spec\.rb$/i.test(f.path))) {
    found.push({
      id: 'minitest',
      label: 'Minitest',
      runnableInBrowserSandbox: false,
      note: 'Ruby tests detected; run via Workflows & Tooling (ruby.wasm Minitest).',
    });
  }
  found.push({
    id: 'node-test',
    label: 'node:test + Isolated JS Sandbox',
    runnableInBrowserSandbox: true,
    note: 'Built-in regression runner executes actual project JS code with zero extra dependencies.',
  });
  return found;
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
        const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 6);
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
          reason: passed ? undefined : 'Output does not contain expected substring.',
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

function buildTestCaseBlock(test: GeneratedTestRecord): string {
  const entryPath = (test.entryFile || 'main.js').replace(/\\/g, '/').replace(/^\.?\//, '');
  const relativeTarget = `../${entryPath}`;
  const detEnabled = Boolean(test.useDeterminism && test.determinism?.enabled);
  const fixedMs =
    detEnabled && test.determinism?.fixedIsoDate && Number.isFinite(Date.parse(test.determinism.fixedIsoDate))
      ? Date.parse(test.determinism.fixedIsoDate)
      : null;
  const seedUint = detEnabled && test.determinism?.seed ? hashSeedToUint32(test.determinism.seed) : null;

  return (
    `test(${JSON.stringify(test.name)}, async () => {\n` +
    `  // Source run: ${test.sourceRunId} | Entry: ${entryPath}\n` +
    `  const inputRaw = ${JSON.stringify(test.inputText)};\n` +
    `  const input = ${test.inputFormat === 'json' ? 'JSON.parse(inputRaw)' : 'inputRaw'};\n` +
    `  const targetUrl = new URL(${JSON.stringify(relativeTarget)}, import.meta.url);\n` +
    `  const result = await executeTarget(targetUrl, input, ${JSON.stringify(
      detEnabled && fixedMs !== null && seedUint !== null ? { fixedMs, seedUint } : null,
    )});\n` +
    `  const actualStr = result.output.replace(/\\r\\n/g, '\\n');\n` +
    `  const assertions = ${JSON.stringify(test.assertions, null, 2)};\n` +
    `  for (const a of assertions) {\n` +
    `    if (a.kind === 'exit-code') assert.equal(String(result.exitCode), a.expected.trim());\n` +
    `    if (a.kind === 'no-stderr') assert.equal(result.stderr.trim(), '');\n` +
    `    if (a.kind === 'equals') assert.equal(actualStr, a.expected.replace(/\\r\\n/g, '\\n'));\n` +
    `    if (a.kind === 'contains') assert.ok(actualStr.includes(a.expected), \`Expected output to contain: \${a.expected}\`);\n` +
    `    if (a.kind === 'json-path-equals') {\n` +
    `      const val = resolveJsonPath(JSON.parse(actualStr), a.path || '');\n` +
    `      assert.ok(val.found, \`Missing JSON path: \${a.path}\`);\n` +
    `      let expectedNorm = a.expected.trim();\n` +
    `      try { expectedNorm = JSON.stringify(JSON.parse(expectedNorm)); } catch {}\n` +
    `      assert.ok(JSON.stringify(val.value) === expectedNorm || String(val.value) === a.expected.trim(), \`At \${a.path}: expected \${expectedNorm}, got \${JSON.stringify(val.value)}\`);\n` +
    `    }\n` +
    `  }\n` +
    `});\n`
  );
}

/**
 * Generates a standalone runnable Node `.test.mjs` suite executing the ACTUAL
 * project source file under test (either ESM `export function run` or classic
 * global `function run(input)` / `window.__GB_OUTPUT__` via `node:vm`).
 * Never compares hardcoded expected constants against captured constants.
 *
 * SECURITY BOUNDARY: `node:vm` is NOT a security sandbox for untrusted code.
 * Execute generated Node tests only for code you trust, or inside an isolated OS container/VM.
 */
export function buildStandaloneNodeTestSource(
  testOrList: GeneratedTestRecord | GeneratedTestRecord[],
): string {
  const list = Array.isArray(testOrList) ? testOrList : [testOrList];
  const header = [
    '// Generated by GB Coder (#126): executes actual project code under test',
    '// SECURITY NOTE: node:vm is NOT a security boundary for untrusted code.',
    '// Run this file only for trusted code or inside an isolated OS container/VM.',
    "import assert from 'node:assert/strict';",
    "import fs from 'node:fs';",
    "import test from 'node:test';",
    "import vm from 'node:vm';",
    '',
    'function resolveJsonPath(root, pathExpr) {',
    "  const cleaned = String(pathExpr || '').trim().replace(/^\\$\\.?/, '');",
    '  if (!cleaned) return { found: true, value: root };',
    '  const tokens = [];',
    '  const re = /([^.[\\]]+)|\\[(\\d+)\\]/g;',
    '  let m;',
    '  while ((m = re.exec(cleaned)) !== null) {',
    '    if (m[1] !== undefined) tokens.push(m[1]);',
    '    else if (m[2] !== undefined) tokens.push(Number(m[2]));',
    '  }',
    '  let cur = root;',
    '  for (const tok of tokens) {',
    "    if (cur === null || cur === undefined || typeof cur !== 'object') return { found: false, value: undefined };",
    "    if (typeof tok === 'number') {",
    '      if (!Array.isArray(cur) || tok < 0 || tok >= cur.length) return { found: false, value: undefined };',
    '      cur = cur[tok];',
    '    } else {',
    '      if (!(tok in cur)) return { found: false, value: undefined };',
    '      cur = cur[tok];',
    '    }',
    '  }',
    '  return { found: true, value: cur };',
    '}',
    '',
    'function makeDeterminismOverrides(det) {',
    '  if (!det) return null;',
    '  const FIXED_MS = det.fixedMs;',
    '  let state = det.seedUint >>> 0;',
    '  const nextRand = () => {',
    '    state = (state + 0x6D2B79F5) >>> 0;',
    '    let t = state;',
    '    t = Math.imul(t ^ (t >>> 15), t | 1);',
    '    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);',
    '    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;',
    '  };',
    '  const NativeDate = Date;',
    '  function FixedDate(...args) {',
    '    if (!(this instanceof FixedDate)) return new NativeDate(FIXED_MS).toString();',
    '    if (args.length === 0) return new NativeDate(FIXED_MS);',
    '    return new NativeDate(...args);',
    '  }',
    '  FixedDate.prototype = NativeDate.prototype;',
    '  FixedDate.now = () => FIXED_MS;',
    '  FixedDate.parse = NativeDate.parse;',
    '  FixedDate.UTC = NativeDate.UTC;',
    '  return { FixedDate, nextRand };',
    '}',
    '',
    'async function executeTarget(targetUrl, input, det) {',
    "  const source = fs.readFileSync(targetUrl, 'utf8');",
    '  const stdout = [];',
    '  const stderr = [];',
    '  const fmt = (a) => (typeof a === "string" ? a : a instanceof Error ? a.name + ": " + a.message : (() => { try { return JSON.stringify(a); } catch { return String(a); } })());',
    '  const overrides = makeDeterminismOverrides(det);',
    '  if (/^\\s*export\\s+(?:async\\s+)?function\\s+run\\b|^\\s*export\\s+const\\s+run\\b|^\\s*export\\s*\\{[^}]*\\brun\\b/m.test(source)) {',
    '    const origDate = globalThis.Date;',
    '    const origRand = Math.random;',
    '    const origErr = console.error;',
    '    const origWarn = console.warn;',
    '    try {',
    '      if (overrides) { globalThis.Date = overrides.FixedDate; Math.random = overrides.nextRand; }',
    '      console.error = (...args) => stderr.push(args.map(fmt).join(" "));',
    '      console.warn = (...args) => stderr.push("[WARN] " + args.map(fmt).join(" "));',
    '      const mod = await import(`${targetUrl.href}?t=${Date.now()}`);',
    '      const value = await mod.run(input);',
    '      const output = value !== undefined ? (typeof value === "string" ? value : fmt(value)) : stdout.join("\\n");',
    '      return { exitCode: 0, output, stderr: stderr.join("\\n") };',
    '    } catch (err) {',
    '      stderr.push(fmt(err));',
    '      return { exitCode: 1, output: "", stderr: stderr.join("\\n") };',
    '    } finally {',
    '      globalThis.Date = origDate;',
    '      Math.random = origRand;',
    '      console.error = origErr;',
    '      console.warn = origWarn;',
    '    }',
    '  }',
    '  const sandboxConsole = {',
    '    log: (...args) => stdout.push(args.map(fmt).join(" ")),',
    '    info: (...args) => stdout.push(args.map(fmt).join(" ")),',
    '    warn: (...args) => stderr.push("[WARN] " + args.map(fmt).join(" ")),',
    '    error: (...args) => stderr.push(args.map(fmt).join(" ")),',
    '  };',
    '  const sandbox = {',
    '    console: sandboxConsole,',
    '    __GB_INPUT__: input,',
    '    INPUT: input,',
    '    __GB_OUTPUT__: undefined,',
    '    Date: overrides ? overrides.FixedDate : Date,',
    '    Math: overrides ? Object.assign(Object.create(Math), { random: overrides.nextRand }) : Math,',
    '  };',
    '  sandbox.window = sandbox;',
    '  sandbox.globalThis = sandbox;',
    '  const ctx = vm.createContext(sandbox);',
    '  try {',
    '    vm.runInContext(source, ctx, { filename: targetUrl.pathname, timeout: 5000 });',
    '    let value = sandbox.__GB_OUTPUT__;',
    '    if (value === undefined && typeof sandbox.run === "function") {',
    '      value = await sandbox.run(input);',
    '    }',
    '    const output = value !== undefined ? (typeof value === "string" ? value : fmt(value)) : stdout.join("\\n");',
    '    return { exitCode: 0, output, stderr: stderr.join("\\n") };',
    '  } catch (err) {',
    '    stderr.push(fmt(err));',
    '    return { exitCode: 1, output: "", stderr: stderr.join("\\n") };',
    '  }',
    '}',
    '',
  ].join('\n');

  return `${header}\n${list.map(buildTestCaseBlock).join('\n')}`;
}

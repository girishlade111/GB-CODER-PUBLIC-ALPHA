import type { CompilerDiagnostic } from '../compiler/contracts';
import type { ProjectFile } from '../../types/files';
import { runtimeTrustRegistry } from '../webcontainer/runtimeTrust';
import { parsePytestSummary } from '../nativeRuntime/pythonEcosystem';

/**
 * MR-13 Capability-Aware DebugAdapter & TestRunner Interfaces +
 * ProblemsPanel diagnostic bridge helpers.
 *
 * Explicitly reports unsupported operations so UI never shows fake debugger controls.
 */

export interface DebugCapabilities {
  breakpoints: boolean;
  stepOver: boolean;
  stepInto: boolean;
  stepOut: boolean;
  callStack: boolean;
  variables: boolean;
  watchExpressions: boolean;
  sourceMaps: boolean;
}

export interface DebugBreakpoint {
  id: string;
  file: string;
  line: number;
  condition?: string;
  verified: boolean;
}

export interface DebugStackFrame {
  id: number;
  name: string;
  file: string;
  line: number;
  column: number;
}

export interface DebugVariable {
  name: string;
  value: string;
  type: string;
}

export interface DebugAdapter {
  readonly runtimeId: string;
  readonly capabilities: DebugCapabilities;
  setBreakpoint(file: string, line: number, condition?: string): DebugBreakpoint;
  removeBreakpoint(id: string): void;
  listBreakpoints(): DebugBreakpoint[];
  continue(): Promise<void>;
  stepOver(): Promise<void>;
  stepInto(): Promise<void>;
  stepOut(): Promise<void>;
  getCallStack(): Promise<DebugStackFrame[]>;
  getVariables(frameId?: number): Promise<DebugVariable[]>;
  evaluateWatch(expression: string): Promise<{ ok: boolean; value: string; error?: string }>;
}

/**
 * Returns a specific, actionable explanation for runtimes that do not expose
 * browser-local interactive step debugging.
 */
export function getDebugUnsupportedReason(runtimeId: string): string {
  switch (runtimeId) {
    case 'webcontainer':
      return 'WebContainer Node.js processes do not expose a CDP inspector socket inside browser-only cross-origin isolation. Use javascript-local for client-side JS/TS step debugging, or console output and Problems diagnostics for Node server code.';
    case 'pyodide':
    case 'micropython-wasm':
      return `${runtimeId} does not expose a DAP/pdb stepping transport to the IDE UI. Use console output, traceback diagnostics, or run targeted unit assertions in the runtime terminal.`;
    case 'php-wasm':
    case 'wordpress-playground':
      return `${runtimeId} does not include an Xdebug socket inside browser WASM. Use error_log output, runtime console output, and Problems panel diagnostics.`;
    case 'ruby-wasm':
      return 'ruby-wasm does not expose a remote debug/rdbg socket in browser WASM. Use runtime console output and unit test output.';
    case 'dotnet-wasm':
      return 'Browser .NET WASM debugging requires a DevTools Mono debug proxy server, which violates zero-backend browser-only execution. Use console stdout/stderr and diagnostic logs.';
    default:
      return `Interactive step debugging is unavailable on browser runtime "${runtimeId}". Use javascript-local for JS/TS step debugging, or inspect runtime console output and Problems diagnostics.`;
  }
}

/**
 * Creates a capability-honest DebugAdapter for runtimes without live step-debugging
 * (returns typed errors for unsupported stepping ops while still tracking breakpoints
 * and diagnostics metadata cleanly).
 */
export function createUnsupportedDebugAdapter(runtimeId: string): DebugAdapter {
  const breakpoints = new Map<string, DebugBreakpoint>();
  const unsupported = (op: string) =>
    Promise.reject(new Error(`Debug operation "${op}" is not supported by browser runtime "${runtimeId}".`));

  return {
    runtimeId,
    capabilities: {
      breakpoints: false,
      stepOver: false,
      stepInto: false,
      stepOut: false,
      callStack: false,
      variables: false,
      watchExpressions: false,
      sourceMaps: false,
    },
    setBreakpoint(file, line, condition) {
      const id = `bp-${file}:${line}`;
      const bp: DebugBreakpoint = { id, file, line, condition, verified: false };
      breakpoints.set(id, bp);
      return bp;
    },
    removeBreakpoint(id) {
      breakpoints.delete(id);
    },
    listBreakpoints() {
      return [...breakpoints.values()];
    },
    continue: () => unsupported('continue'),
    stepOver: () => unsupported('stepOver'),
    stepInto: () => unsupported('stepInto'),
    stepOut: () => unsupported('stepOut'),
    getCallStack: () => unsupported('getCallStack'),
    getVariables: () => unsupported('getVariables'),
    evaluateWatch: async (expression) => ({
      ok: false,
      value: '',
      error: `Watch expression "${expression}" unsupported on "${runtimeId}".`,
    }),
  };
}

export interface DiscoveredTest {
  id: string;
  framework: 'vitest' | 'jest' | 'pytest' | 'minitest' | 'unittest';
  file: string;
  name: string;
}

export interface TestCaseResult {
  testId: string;
  name: string;
  file: string;
  line?: number;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  error?: string;
}

export interface TestRunSummary {
  ok: boolean;
  framework: string;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  results: TestCaseResult[];
  stdout?: string;
  stderr?: string;
  error?: string;
  cancelled?: boolean;
}

export interface NativeTestRunOptions {
  projectId?: string;
  target?: DiscoveredTest;
  signal?: AbortSignal;
  onLog?: (level: 'info' | 'warn' | 'error' | 'success', message: string) => void;
  onProgress?: (label: string) => void;
}

/**
 * Parses real pytest `-v --tb=short` output into structured results and diagnostics.
 * Never fabricates pass/fail/skip counts.
 */
export function parsePytestOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  durationMs: number,
  discovered: DiscoveredTest[] = [],
): TestRunSummary {
  const combined = [stdout, stderr].filter(Boolean).join('\n');
  const lines = combined.split(/\r?\n/);
  const results: TestCaseResult[] = [];
  const failureByTest = new Map<string, { line?: number; error: string }>();

  let currentFailKey: string | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    const failHeader = /^_{3,}\s+([^\s]+)\s+_{3,}$/.exec(line);
    if (failHeader) {
      currentFailKey = failHeader[1];
      continue;
    }
    const locMatch = /^([^:\s]+\.py):(\d+):\s*(.+)$/.exec(line);
    if (locMatch && currentFailKey) {
      const existing = failureByTest.get(currentFailKey);
      if (!existing) {
        failureByTest.set(currentFailKey, { line: Number(locMatch[2]), error: locMatch[3] });
      } else {
        existing.error = `${existing.error}\n${locMatch[3]}`;
      }
      continue;
    }
    const assertMatch = /^E\s+(.+)$/.exec(line);
    if (assertMatch && currentFailKey) {
      const existing = failureByTest.get(currentFailKey);
      if (existing) {
        existing.error = `${existing.error}\n${assertMatch[1]}`;
      } else {
        failureByTest.set(currentFailKey, { error: assertMatch[1] });
      }
    }
  }

  for (const raw of lines) {
    const m = /^([^\s:]+\.py)::([^\s]+)\s+(PASSED|FAILED|SKIPPED|ERROR)\b/i.exec(raw.trim());
    if (!m) continue;
    const file = m[1];
    const name = m[2];
    const rawStatus = m[3].toUpperCase();
    const status: TestCaseResult['status'] =
      rawStatus === 'PASSED' ? 'passed' : rawStatus === 'SKIPPED' ? 'skipped' : 'failed';
    const testId = `${file}::${name}`;
    const shortName = name.includes('::') ? name.split('::').pop()! : name;
    const failInfo = failureByTest.get(shortName) ?? failureByTest.get(name) ?? failureByTest.get(testId);
    results.push({
      testId,
      name,
      file,
      line: failInfo?.line,
      status,
      durationMs: 0,
      error: status === 'failed' ? failInfo?.error ?? 'Assertion or runtime error (see output).' : undefined,
    });
  }

  const summary = parsePytestSummary(combined);
  const passed = summary ? summary.passed : results.filter((r) => r.status === 'passed').length;
  const failed = summary
    ? summary.failed + summary.errors
    : results.filter((r) => r.status === 'failed').length;
  const skipped = summary ? summary.skipped : results.filter((r) => r.status === 'skipped').length;

  void discovered;
  return {
    ok: exitCode === 0 && failed === 0,
    framework: 'pytest',
    passed,
    failed,
    skipped,
    durationMs,
    results,
    stdout,
    stderr,
    error: exitCode !== 0 && failed === 0 ? stderr || stdout || `pytest exited with code ${exitCode}.` : undefined,
  };
}

/**
 * Parses real Ruby Minitest output (`N runs, M assertions, F failures, E errors, S skips`)
 * and extracts file:line failure diagnostics. Never fabricates counts.
 */
export function parseMinitestOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  durationMs: number,
): TestRunSummary {
  const combined = [stdout, stderr].filter(Boolean).join('\n');
  const results: TestCaseResult[] = [];

  const summaryMatch =
    /(\d+)\s+runs?,\s*(\d+)\s+assertions?,\s*(\d+)\s+failures?,\s*(\d+)\s+errors?,\s*(\d+)\s+skips?/i.exec(
      combined,
    );
  const totalRuns = summaryMatch ? Number(summaryMatch[1]) : 0;
  const failures = summaryMatch ? Number(summaryMatch[3]) : 0;
  const errors = summaryMatch ? Number(summaryMatch[4]) : 0;
  const skips = summaryMatch ? Number(summaryMatch[5]) : 0;

  const failRegex =
    /^\s*\d+\)\s+(Failure|Error):\s*\n([^\n[]+)\s*\[([^:\]]+):(\d+)\]:\s*\n([\s\S]*?)(?=\n\s*\d+\)\s+(?:Failure|Error):|\n\d+\s+runs?,|\s*$)/gm;
  let m: RegExpExecArray | null;
  while ((m = failRegex.exec(combined)) !== null) {
    const rawName = m[2].trim();
    const file = m[3].trim().replace(/^\/workspace\//, '');
    const line = Number(m[4]);
    const detail = m[5].trim();
    results.push({
      testId: `${file}::${rawName}`,
      name: rawName,
      file,
      line: Number.isFinite(line) ? line : undefined,
      status: 'failed',
      durationMs: 0,
      error: detail,
    });
  }

  const passed = Math.max(0, totalRuns - failures - errors - skips);
  const failed = failures + errors;
  return {
    ok: exitCode === 0 && failed === 0 && totalRuns >= 0,
    framework: 'minitest',
    passed,
    failed,
    skipped: skips,
    durationMs,
    results,
    stdout,
    stderr,
    error:
      exitCode !== 0 && failed === 0
        ? stderr || stdout || `Minitest exited with code ${exitCode}.`
        : undefined,
  };
}

/**
 * Executes real pytest tests inside the isolated opaque-origin Pyodide WASM worker.
 */
export async function runPytestTests(
  files: ProjectFile[],
  options: NativeTestRunOptions = {},
): Promise<TestRunSummary> {
  const t0 = Date.now();
  if (options.projectId) {
    const trust = runtimeTrustRegistry.canExecute(options.projectId);
    if (!trust.allowed) {
      return {
        ok: false,
        framework: 'pytest',
        passed: 0,
        failed: 0,
        skipped: 0,
        durationMs: 0,
        results: [],
        error: trust.reason || 'Execution blocked until workspace is trusted.',
      };
    }
  }

  const { PyodideWorkerAdapter } = await import('../nativeRuntime/adapters/pyodideWorkerAdapter');
  const adapter = new PyodideWorkerAdapter();
  const forwardLog = (entry: { level: 'info' | 'warn' | 'error' | 'success'; message: string }) => {
    options.onLog?.(entry.level, entry.message);
  };

  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    adapter.cancel(forwardLog);
  };
  if (options.signal) {
    if (options.signal.aborted) {
      return {
        ok: false,
        framework: 'pytest',
        passed: 0,
        failed: 0,
        skipped: 0,
        durationMs: 0,
        results: [],
        cancelled: true,
        error: 'pytest run cancelled before start.',
      };
    }
    options.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    await adapter.init(files, forwardLog, options.onProgress);
    const pytestArgs = options.target
      ? [`${options.target.file}::${options.target.name}`, '-v', '--tb=short']
      : ['-v', '--tb=short'];
    const req = {
      mode: 'pytest' as const,
      entryFile: options.target?.file || 'test_main.py',
      pytestArgs,
      _files: files,
    };
    const res = await adapter.execute(req, forwardLog);
    if (cancelled) {
      return {
        ok: false,
        framework: 'pytest',
        passed: 0,
        failed: 0,
        skipped: 0,
        durationMs: Date.now() - t0,
        results: [],
        cancelled: true,
        error: 'pytest run cancelled.',
      };
    }
    return parsePytestOutput(
      res.stdout || '',
      res.stderr || '',
      res.exitCode,
      res.durationMs || Date.now() - t0,
      discoverTestsFromFiles(files),
    );
  } catch (err) {
    return {
      ok: false,
      framework: 'pytest',
      passed: 0,
      failed: 0,
      skipped: 0,
      durationMs: Date.now() - t0,
      results: [],
      cancelled,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    adapter.dispose();
  }
}

/**
 * Executes real Ruby Minitest tests inside the isolated opaque-origin ruby.wasm worker.
 * Never installs unsupported native gems or fabricates pass/fail results.
 */
export async function runMinitestTests(
  files: ProjectFile[],
  options: NativeTestRunOptions = {},
): Promise<TestRunSummary> {
  const t0 = Date.now();
  if (options.projectId) {
    const trust = runtimeTrustRegistry.canExecute(options.projectId);
    if (!trust.allowed) {
      return {
        ok: false,
        framework: 'minitest',
        passed: 0,
        failed: 0,
        skipped: 0,
        durationMs: 0,
        results: [],
        error: trust.reason || 'Execution blocked until workspace is trusted.',
      };
    }
  }

  const testFiles = options.target
    ? [options.target.file]
    : files
        .map((f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, ''))
        .filter((p) => /_test\.rb$|_spec\.rb$/i.test(p));

  if (testFiles.length === 0) {
    return {
      ok: false,
      framework: 'minitest',
      passed: 0,
      failed: 0,
      skipped: 0,
      durationMs: 0,
      results: [],
      error: 'No *_test.rb or *_spec.rb files found in workspace.',
    };
  }

  const filterArg = options.target?.name
    ? `ARGV.concat(['-n', ${JSON.stringify(options.target.name)}])`
    : '';
  const runnerScript = [
    "require 'minitest'",
    'module GbSyncExecutor',
    '  def self.start; end',
    '  def self.shutdown; end',
    '  def self.<<(work)',
    '    klass, method, reporter = work',
    '    reporter.record(Minitest.run_one_method(klass, method))',
    '  end',
    'end',
    'Minitest.parallel_executor = GbSyncExecutor',
    testFiles.map((tf) => `require_relative ${JSON.stringify(tf)}`).join('\n'),
    filterArg,
    'Minitest.run(ARGV) ? exit(0) : exit(1)',
  ]
    .filter(Boolean)
    .join('\n');

  const runnerFile: ProjectFile = {
    path: '__gb_minitest_runner.rb',
    language: 'javascript',
    content: runnerScript,
  };

  const { RubyWorkerAdapter } = await import('../nativeRuntime/adapters/rubyWorkerAdapter');
  const adapter = new RubyWorkerAdapter();
  const forwardLog = (entry: { level: 'info' | 'warn' | 'error' | 'success'; message: string }) => {
    options.onLog?.(entry.level, entry.message);
  };

  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    adapter.cancel(forwardLog);
  };
  if (options.signal) {
    if (options.signal.aborted) {
      return {
        ok: false,
        framework: 'minitest',
        passed: 0,
        failed: 0,
        skipped: 0,
        durationMs: 0,
        results: [],
        cancelled: true,
        error: 'Minitest run cancelled before start.',
      };
    }
    options.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const combinedFiles = [...files, runnerFile];
    await adapter.init(combinedFiles, forwardLog, options.onProgress);
    const req = {
      mode: 'script' as const,
      entryFile: '__gb_minitest_runner.rb',
      _files: combinedFiles,
    };
    const res = await adapter.execute(req, forwardLog);
    if (cancelled) {
      return {
        ok: false,
        framework: 'minitest',
        passed: 0,
        failed: 0,
        skipped: 0,
        durationMs: Date.now() - t0,
        results: [],
        cancelled: true,
        error: 'Minitest run cancelled.',
      };
    }
    return parseMinitestOutput(
      res.stdout || '',
      res.stderr || '',
      res.exitCode,
      res.durationMs || Date.now() - t0,
    );
  } catch (err) {
    return {
      ok: false,
      framework: 'minitest',
      passed: 0,
      failed: 0,
      skipped: 0,
      durationMs: Date.now() - t0,
      results: [],
      cancelled,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    adapter.dispose();
  }
}

/** Deterministic static test discovery without executing any code. */
export function discoverTestsFromFiles(
  files: Array<{ path: string; content?: string }>,
): DiscoveredTest[] {
  const discovered: DiscoveredTest[] = [];
  for (const f of files || []) {
    const p = (f.path || '').replace(/\\/g, '/');
    const text = f.content || '';
    if (/(?:\.test|\.spec)\.(?:[mc]?[jt]sx?)$/i.test(p)) {
      const re = /\b(?:it|test)\s*\(\s*['"`]([^'"`]+)['"`]/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        discovered.push({ id: `${p}::${m[1]}`, framework: 'vitest', file: p, name: m[1] });
      }
    } else if (/(?:^|\/)test_[^/]+\.py$|_test\.py$/i.test(p)) {
      const re = /^\s*def\s+(test_[a-zA-Z0-9_]+)\s*\(/gm;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        discovered.push({ id: `${p}::${m[1]}`, framework: 'pytest', file: p, name: m[1] });
      }
    } else if (/_test\.rb$|_spec\.rb$/i.test(p)) {
      const re = /^\s*(?:def\s+(test_[a-zA-Z0-9_]+)|it\s+['"]([^'"]+)['"])/gm;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const name = m[1] || m[2];
        discovered.push({ id: `${p}::${name}`, framework: 'minitest', file: p, name });
      }
    }
  }
  return discovered;
}

/** Converts CompilerDiagnostic[] into DiagnosticItem[] compatible with ProblemsPanel. */
export function mapCompilerDiagnosticsToProblems(
  diagnostics: CompilerDiagnostic[],
  projectId?: string,
) {
  return diagnostics.map((d, idx) => ({
    id: `build-${d.source}-${d.file}-${d.line}-${d.column}-${idx}`,
    source: 'build' as const,
    severity: d.severity,
    message: d.message,
    path: d.file,
    line: d.line,
    column: d.column,
    code: d.code,
    projectId,
  }));
}

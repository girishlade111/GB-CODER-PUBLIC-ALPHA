import type { CompilerDiagnostic } from '../compiler/contracts';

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

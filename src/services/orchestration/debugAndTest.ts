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

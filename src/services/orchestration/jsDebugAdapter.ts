import type {
  DebugAdapter,
  DebugBreakpoint,
  DebugCapabilities,
  DebugStackFrame,
  DebugVariable,
} from './debugAndTest';
import { buildSandboxIframeCsp, redactNativeOutput } from '../nativeRuntime/security';
import { runtimeTrustRegistry } from '../webcontainer/runtimeTrust';

/**
 * Returns the strict CSP applied to the opaque-origin JS/TS debugger iframe.
 * Zero network origins permitted (`connect-src 'none'`).
 */
export function buildJsDebugSandboxCsp(): string {
  // Derive from shared opaque-origin CSP policy, then tighten connect-src to 'none'
  // because JS/TS debugging requires zero network, blob, or data fetches.
  return buildSandboxIframeCsp([]).replace(/connect-src [^;]*;/, "connect-src 'none';");
}

/**
 * Real browser-local JavaScript/TypeScript DebugAdapter.
 *
 * Uses TypeScript's AST compiler API (lazily imported only when a debug session
 * starts or verifies breakpoints) to:
 *  - identify real executable statement lines (verified vs unverified breakpoints)
 *  - transpile TS to JS with a decoded VLQ source map for accurate line mapping
 *  - instrument statements and user-declared functions with async pause gates
 *  - execute inside an isolated Blob Web Worker in browsers (with network globals
 *    disabled and hard worker.terminate() on stop), or an AsyncFunction controller
 *    in headless Node test environments
 *
 * No fabricated debugger states, no remote execution, no eager runtime boot.
 */

export type JsDebugStatus = 'idle' | 'running' | 'paused' | 'completed' | 'stopped' | 'error';

export interface JsDebugWatchResult {
  expression: string;
  ok: boolean;
  value: string;
  error?: string;
}

export interface JsDebugSnapshot {
  status: JsDebugStatus;
  entryFile: string | null;
  pausedFrame: DebugStackFrame | null;
  callStack: DebugStackFrame[];
  variables: DebugVariable[];
  breakpoints: DebugBreakpoint[];
  stdout: string[];
  stderr: string[];
  lastError: string | null;
  watches: JsDebugWatchResult[];
}

export interface JsDebugStartOptions {
  projectId?: string;
  entryFile: string;
  source: string;
  /** Optional override for Node tests or callers preferring direct execution. */
  forceDirectRunner?: boolean;
}

export interface JsDebugSessionAdapter extends DebugAdapter {
  getSnapshot(): JsDebugSnapshot;
  subscribe(listener: (snapshot: JsDebugSnapshot) => void): () => void;
  verifyBreakpointsForSource(file: string, source: string): Promise<DebugBreakpoint[]>;
  getExecutableLines(file: string, source: string): Promise<number[]>;
  start(options: JsDebugStartOptions): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  clearOutput(): void;
}

type StepMode = 'none' | 'pause' | 'into' | 'over' | 'out';

type TsModule = typeof import('typescript');

const VLQ_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VLQ_LOOKUP = new Map<string, number>();
for (let i = 0; i < VLQ_CHARS.length; i++) {
  VLQ_LOOKUP.set(VLQ_CHARS[i], i);
}

function decodeVlqSegment(segment: string): number[] {
  const values: number[] = [];
  let i = 0;
  while (i < segment.length) {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont && i < segment.length) {
      const digit = VLQ_LOOKUP.get(segment[i++]);
      if (digit === undefined) return values;
      cont = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
    }
    const isNeg = (result & 1) === 1;
    const mag = result >> 1;
    values.push(isNeg ? -mag : mag);
  }
  return values;
}

/**
 * Decodes a v3 source map `mappings` string into generated 1-based line ->
 * original 1-based line.
 */
function buildLineMapFromSourceMap(sourceMapText: string | undefined): Map<number, number> {
  const lineMap = new Map<number, number>();
  if (!sourceMapText) return lineMap;
  try {
    const parsed = JSON.parse(sourceMapText) as { mappings?: string };
    const mappings = parsed.mappings || '';
    const genLines = mappings.split(';');
    let origLine = 0;
    for (let genLineIdx = 0; genLineIdx < genLines.length; genLineIdx++) {
      const lineStr = genLines[genLineIdx];
      if (!lineStr) continue;
      const segments = lineStr.split(',');
      let firstMappedOrigLine: number | null = null;
      for (const seg of segments) {
        if (!seg) continue;
        const fields = decodeVlqSegment(seg);
        if (fields.length >= 4) {
          origLine += fields[2];
          if (firstMappedOrigLine === null) {
            firstMappedOrigLine = origLine + 1;
          }
        }
      }
      if (firstMappedOrigLine !== null) {
        lineMap.set(genLineIdx + 1, firstMappedOrigLine);
      }
    }
  } catch {
    return new Map<number, number>();
  }
  return lineMap;
}

function safeFormatValue(val: unknown, depth = 0): { value: string; type: string } {
  if (val === null) return { value: 'null', type: 'null' };
  const t = typeof val;
  if (t === 'undefined') return { value: 'undefined', type: 'undefined' };
  if (t === 'string') return { value: JSON.stringify(val), type: 'string' };
  if (t === 'number' || t === 'boolean' || t === 'bigint') {
    return { value: String(val), type: t };
  }
  if (t === 'symbol') return { value: String(val), type: 'symbol' };
  if (t === 'function') {
    const fn = val as { name?: string };
    return { value: `[Function: ${fn.name || 'anonymous'}]`, type: 'function' };
  }
  if (depth >= 2) return { value: Array.isArray(val) ? '[Array]' : '[Object]', type: Array.isArray(val) ? 'array' : 'object' };
  try {
    if (Array.isArray(val)) {
      const items = val.slice(0, 20).map((item) => safeFormatValue(item, depth + 1).value);
      const suffix = val.length > 20 ? `, ... (${val.length - 20} more)` : '';
      return { value: `[${items.join(', ')}${suffix}]`, type: 'array' };
    }
    const keys = Object.keys(val as Record<string, unknown>).slice(0, 20);
    const pairs = keys.map((k) => `${k}: ${safeFormatValue((val as Record<string, unknown>)[k], depth + 1).value}`);
    return { value: `{ ${pairs.join(', ')} }`, type: 'object' };
  } catch {
    return { value: '[Unserializable]', type: 'object' };
  }
}

function collectBindingNames(ts: TsModule, node: import('typescript').Node, out: Set<string>): void {
  if (ts.isIdentifier(node)) {
    if (node.text && !node.text.startsWith('__dbg')) {
      out.add(node.text);
    }
    return;
  }
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
    for (const el of node.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(ts, el.name, out);
      }
    }
  }
}

function collectScopeVarNames(ts: TsModule, stmts: readonly import('typescript').Statement[], params?: readonly import('typescript').ParameterDeclaration[]): string[] {
  const names = new Set<string>();
  if (params) {
    for (const p of params) {
      collectBindingNames(ts, p.name, names);
    }
  }
  const visit = (n: import('typescript').Node) => {
    if (ts.isVariableDeclaration(n)) {
      collectBindingNames(ts, n.name, names);
    } else if (ts.isFunctionDeclaration(n) && n.name) {
      names.add(n.name.text);
    } else if (
      ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isClassDeclaration(n)
    ) {
      return;
    }
    ts.forEachChild(n, visit);
  };
  for (const s of stmts) {
    if (ts.isVariableStatement(s)) {
      for (const decl of s.declarationList.declarations) {
        collectBindingNames(ts, decl.name, names);
      }
    } else if (ts.isFunctionDeclaration(s) && s.name) {
      names.add(s.name.text);
    } else if (ts.isForStatement(s) && s.initializer && ts.isVariableDeclarationList(s.initializer)) {
      for (const decl of s.initializer.declarations) {
        collectBindingNames(ts, decl.name, names);
      }
    } else if (
      (ts.isForOfStatement(s) || ts.isForInStatement(s)) &&
      ts.isVariableDeclarationList(s.initializer)
    ) {
      for (const decl of s.initializer.declarations) {
        collectBindingNames(ts, decl.name, names);
      }
    } else if (ts.isBlock(s) || ts.isIfStatement(s) || ts.isTryStatement(s)) {
      visit(s);
    }
  }
  return [...names];
}

function isExecutableStatement(ts: TsModule, stmt: import('typescript').Statement): boolean {
  if (ts.isEmptyStatement(stmt)) return false;
  if (ts.isBlock(stmt)) return false;
  if (ts.isFunctionDeclaration(stmt)) return false;
  if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) return false;
  return true;
}

interface CompiledDebugProgram {
  instrumentedCode: string;
  executableLines: number[];
  hasSourceMap: boolean;
}

async function loadTypeScript(): Promise<TsModule> {
  const mod = await import('typescript');
  return (mod.default ?? mod) as TsModule;
}

async function compileForDebug(
  file: string,
  source: string,
): Promise<CompiledDebugProgram> {
  const ts = await loadTypeScript();
  const isTs = /\.(?:[mc]?tsx?)$/i.test(file);

  let jsSource = source;
  let lineMap = new Map<number, number>();
  let hasSourceMap = false;

  if (isTs) {
    const out = ts.transpileModule(source, {
      fileName: file,
      reportDiagnostics: false,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.None,
        sourceMap: true,
        removeComments: false,
        inlineSources: false,
        jsx: ts.JsxEmit.React,
      },
    });
    jsSource = out.outputText.replace(/\/\/# sourceMappingURL=.*$/gm, '');
    lineMap = buildLineMapFromSourceMap(out.sourceMapText);
    hasSourceMap = lineMap.size > 0;
  }

  const sf = ts.createSourceFile(
    file.replace(/\.(?:[mc]?tsx?)$/i, '.js'),
    jsSource,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  const mapLoc = (pos: number): { line: number; column: number } => {
    const lc = sf.getLineAndCharacterOfPosition(pos);
    const genLine = lc.line + 1;
    const mappedLine = lineMap.get(genLine) ?? genLine;
    return { line: mappedLine, column: lc.character + 1 };
  };

  // Discover named user-declared functions so we can make them async and await calls to them.
  const userFunctionNames = new Set<string>();
  const discoverFunctions = (n: import('typescript').Node) => {
    if (ts.isFunctionDeclaration(n) && n.name) {
      userFunctionNames.add(n.name.text);
    } else if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      (ts.isFunctionExpression(n.initializer) || ts.isArrowFunction(n.initializer))
    ) {
      userFunctionNames.add(n.name.text);
    }
    ts.forEachChild(n, discoverFunctions);
  };
  discoverFunctions(sf);

  const execLines = new Set<number>();
  const f = ts.factory;

  const makeVarsClosure = (varNames: string[]): import('typescript').ArrowFunction => {
    const props = varNames.map((name) =>
      f.createPropertyAssignment(
        f.createIdentifier(name),
        f.createConditionalExpression(
          f.createBinaryExpression(
            f.createTypeOfExpression(f.createIdentifier(name)),
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
            f.createStringLiteral('undefined'),
          ),
          f.createToken(ts.SyntaxKind.QuestionToken),
          f.createIdentifier(name),
          f.createToken(ts.SyntaxKind.ColonToken),
          f.createIdentifier('undefined'),
        ),
      ),
    );
    return f.createArrowFunction(
      undefined,
      undefined,
      [],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createObjectLiteralExpression(props, false),
    );
  };

  const makeSafeVarsClosure = (varNames: string[]): import('typescript').ArrowFunction => {
    const assigns = varNames.map((name) =>
      f.createTryStatement(
        f.createBlock(
          [
            f.createExpressionStatement(
              f.createBinaryExpression(
                f.createElementAccessExpression(
                  f.createIdentifier('__v'),
                  f.createStringLiteral(name),
                ),
                ts.SyntaxKind.EqualsToken,
                f.createIdentifier(name),
              ),
            ),
          ],
          false,
        ),
        f.createCatchClause(undefined, f.createBlock([], false)),
        undefined,
      ),
    );
    return f.createArrowFunction(
      undefined,
      undefined,
      [],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(
        [
          f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(
              [
                f.createVariableDeclaration(
                  '__v',
                  undefined,
                  undefined,
                  f.createObjectLiteralExpression([], false),
                ),
              ],
              ts.NodeFlags.Const,
            ),
          ),
          ...assigns,
          f.createReturnStatement(f.createIdentifier('__v')),
        ],
        false,
      ),
    );
  };
  void makeVarsClosure;

  const makeEvalClosure = (): import('typescript').ArrowFunction =>
    f.createArrowFunction(
      undefined,
      undefined,
      [f.createParameterDeclaration(undefined, undefined, '__expr')],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createCallExpression(f.createIdentifier('eval'), undefined, [
        f.createIdentifier('__expr'),
      ]),
    );

  const makeStepStmt = (
    line: number,
    column: number,
    scopeVars: string[],
  ): import('typescript').Statement =>
    f.createExpressionStatement(
      f.createAwaitExpression(
        f.createCallExpression(
          f.createPropertyAccessExpression(f.createIdentifier('__dbg'), 'step'),
          undefined,
          [
            f.createStringLiteral(file),
            f.createNumericLiteral(line),
            f.createNumericLiteral(column),
            makeSafeVarsClosure(scopeVars),
            makeEvalClosure(),
          ],
        ),
      ),
    );

  const makeEnterExitBlock = (
    fnName: string,
    line: number,
    column: number,
    bodyStmts: import('typescript').Statement[],
  ): import('typescript').Block => {
    const enterCall = f.createExpressionStatement(
      f.createCallExpression(
        f.createPropertyAccessExpression(f.createIdentifier('__dbg'), 'enter'),
        undefined,
        [
          f.createStringLiteral(fnName),
          f.createStringLiteral(file),
          f.createNumericLiteral(line),
          f.createNumericLiteral(column),
        ],
      ),
    );
    const exitCall = f.createExpressionStatement(
      f.createCallExpression(
        f.createPropertyAccessExpression(f.createIdentifier('__dbg'), 'exit'),
        undefined,
        [],
      ),
    );
    return f.createBlock(
      [enterCall, f.createTryStatement(f.createBlock(bodyStmts, true), undefined, f.createBlock([exitCall], true))],
      true,
    );
  };

  const isCallbackArg = (node: import('typescript').Node): boolean => {
    const parent = node.parent;
    if (!parent || !ts.isCallExpression(parent)) return false;
    if (!parent.arguments.includes(node as import('typescript').Expression)) return false;
    if (ts.isPropertyAccessExpression(parent.expression)) {
      const m = parent.expression.name.text;
      if (['map', 'filter', 'reduce', 'reduceRight', 'forEach', 'some', 'every', 'find', 'findIndex', 'sort', 'flatMap'].includes(m)) {
        return true;
      }
    }
    return false;
  };

  const makeTransformer = (context: import('typescript').TransformationContext) => {
    const transformStmtList = (
      stmts: readonly import('typescript').Statement[],
      scopeVars: string[],
    ): import('typescript').Statement[] => {
      const out: import('typescript').Statement[] = [];
      for (const stmt of stmts) {
        if (isExecutableStatement(ts, stmt)) {
          const loc = mapLoc(stmt.getStart(sf));
          execLines.add(loc.line);
          out.push(makeStepStmt(loc.line, loc.column, scopeVars));
        }
        const transformed = ts.visitNode(stmt, (n) => visitNode(n, scopeVars)) as import('typescript').Statement;
        out.push(transformed);
      }
      return out;
    };

    const ensureAsyncModifier = (
      mods: readonly import('typescript').ModifierLike[] | undefined,
    ): import('typescript').Modifier[] => {
      const existing = (mods ?? []).filter(
        (m): m is import('typescript').Modifier => ts.isModifier(m),
      );
      if (existing.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return existing;
      return [...existing, f.createModifier(ts.SyntaxKind.AsyncKeyword)];
    };

    const visitNode = (
      node: import('typescript').Node,
      currentScopeVars: string[],
    ): import('typescript').Node => {
      // Await calls to user-declared instrumented functions
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        userFunctionNames.has(node.expression.text)
      ) {
        const parent = node.parent;
        const alreadyAwaited = parent && ts.isAwaitExpression(parent);
        const visitedCall = ts.visitEachChild(node, (c) => visitNode(c, currentScopeVars), context);
        if (!alreadyAwaited) {
          return f.createAwaitExpression(visitedCall as import('typescript').Expression);
        }
        return visitedCall;
      }

      if (ts.isFunctionDeclaration(node) && node.body) {
        const fnName = node.name?.text ?? '<anonymous>';
        const loc = mapLoc(node.getStart(sf));
        const localVars = [
          ...new Set([...currentScopeVars, ...collectScopeVarNames(ts, node.body.statements, node.parameters)]),
        ];
        const bodyStmts = transformStmtList(node.body.statements, localVars);
        return f.updateFunctionDeclaration(
          node,
          ensureAsyncModifier(node.modifiers),
          node.asteriskToken,
          node.name,
          node.typeParameters,
          node.parameters,
          node.type,
          makeEnterExitBlock(fnName, loc.line, loc.column, bodyStmts),
        );
      }

      if (ts.isFunctionExpression(node) && node.body && !isCallbackArg(node)) {
        const varName =
          node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
            ? node.parent.name.text
            : undefined;
        const fnName = node.name?.text ?? varName ?? '<anonymous>';
        const loc = mapLoc(node.getStart(sf));
        const localVars = [
          ...new Set([...currentScopeVars, ...collectScopeVarNames(ts, node.body.statements, node.parameters)]),
        ];
        const bodyStmts = transformStmtList(node.body.statements, localVars);
        return f.updateFunctionExpression(
          node,
          ensureAsyncModifier(node.modifiers),
          node.asteriskToken,
          node.name,
          node.typeParameters,
          node.parameters,
          node.type,
          makeEnterExitBlock(fnName, loc.line, loc.column, bodyStmts),
        );
      }

      if (ts.isArrowFunction(node) && !isCallbackArg(node)) {
        const varName =
          node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
            ? node.parent.name.text
            : undefined;
        if (!varName || !userFunctionNames.has(varName)) {
          return ts.visitEachChild(node, (c) => visitNode(c, currentScopeVars), context);
        }
        const loc = mapLoc(node.getStart(sf));
        const rawStmts: import('typescript').Statement[] = ts.isBlock(node.body)
          ? [...node.body.statements]
          : [f.createReturnStatement(node.body)];
        const localVars = [
          ...new Set([...currentScopeVars, ...collectScopeVarNames(ts, rawStmts, node.parameters)]),
        ];
        const bodyStmts = transformStmtList(rawStmts, localVars);
        return f.updateArrowFunction(
          node,
          ensureAsyncModifier(node.modifiers),
          node.typeParameters,
          node.parameters,
          node.type,
          node.equalsGreaterThanToken,
          makeEnterExitBlock(varName, loc.line, loc.column, bodyStmts),
        );
      }

      if (ts.isBlock(node)) {
        const blockVars = [
          ...new Set([...currentScopeVars, ...collectScopeVarNames(ts, node.statements)]),
        ];
        return f.updateBlock(node, transformStmtList(node.statements, blockVars));
      }

      return ts.visitEachChild(node, (c) => visitNode(c, currentScopeVars), context);
    };

    return (sourceFile: import('typescript').SourceFile) => {
      const topVars = collectScopeVarNames(ts, sourceFile.statements);
      const bodyStmts = transformStmtList(sourceFile.statements, topVars);
      const wrapped = makeEnterExitBlock('<module>', 1, 1, bodyStmts);
      return f.updateSourceFile(sourceFile, wrapped.statements);
    };
  };

  const result = ts.transform(sf, [makeTransformer]);
  const printer = ts.createPrinter({ removeComments: true });
  const instrumentedCode = printer.printFile(result.transformed[0]);
  result.dispose();

  return {
    instrumentedCode,
    executableLines: [...execLines].sort((a, b) => a - b),
    hasSourceMap,
  };
}

function buildWorkerScriptSource(): string {
  return `
    'use strict';
    const disabledNet = (name) => () => { throw new Error(name + ' is disabled in opaque-origin debug sandbox.'); };
    for (const [k, v] of [
      ['fetch', disabledNet('fetch')],
      ['XMLHttpRequest', function() { throw new Error('XMLHttpRequest is disabled in opaque-origin debug sandbox.'); }],
      ['WebSocket', function() { throw new Error('WebSocket is disabled in opaque-origin debug sandbox.'); }],
      ['EventSource', function() { throw new Error('EventSource is disabled in opaque-origin debug sandbox.'); }],
      ['importScripts', disabledNet('importScripts')],
      ['BroadcastChannel', function() { throw new Error('BroadcastChannel is disabled in opaque-origin debug sandbox.'); }],
      ['indexedDB', undefined],
      ['caches', undefined],
    ]) {
      try {
        Object.defineProperty(self, k, { value: v, writable: false, configurable: false });
      } catch (_) {}
    }

    const formatVal = (val, depth = 0) => {
      if (val === null) return { value: 'null', type: 'null' };
      const t = typeof val;
      if (t === 'undefined') return { value: 'undefined', type: 'undefined' };
      if (t === 'string') return { value: JSON.stringify(val), type: 'string' };
      if (t === 'number' || t === 'boolean' || t === 'bigint') return { value: String(val), type: t };
      if (t === 'symbol') return { value: String(val), type: 'symbol' };
      if (t === 'function') return { value: '[Function: ' + (val.name || 'anonymous') + ']', type: 'function' };
      if (depth >= 2) return { value: Array.isArray(val) ? '[Array]' : '[Object]', type: Array.isArray(val) ? 'array' : 'object' };
      try {
        if (Array.isArray(val)) {
          const items = val.slice(0, 20).map((it) => formatVal(it, depth + 1).value);
          return { value: '[' + items.join(', ') + (val.length > 20 ? ', ...' : '') + ']', type: 'array' };
        }
        const keys = Object.keys(val).slice(0, 20);
        return { value: '{ ' + keys.map((k) => k + ': ' + formatVal(val[k], depth + 1).value).join(', ') + ' }', type: 'object' };
      } catch (_) {
        return { value: '[Unserializable]', type: 'object' };
      }
    };

    const serializeConsoleArg = (a) => {
      if (typeof a === 'string') return a;
      return formatVal(a, 0).value;
    };

    let breakpoints = [];
    let stepMode = 'none';
    let targetDepth = 0;
    let callStack = [];
    let resumeFn = null;
    let activeEval = null;
    let nextFrameId = 1;

    const captureVars = (getter) => {
      try {
        const obj = getter() || {};
        return Object.keys(obj).map((k) => {
          const f = formatVal(obj[k], 0);
          return { name: k, value: f.value, type: f.type };
        });
      } catch (_) {
        return [];
      }
    };

    const shouldPause = (file, line, evalFn) => {
      const depth = callStack.length;
      if (stepMode === 'pause') return true;
      if (stepMode === 'into') return true;
      if (stepMode === 'over' && depth <= targetDepth) return true;
      if (stepMode === 'out' && depth < targetDepth) return true;
      for (const bp of breakpoints) {
        if (bp.file === file && bp.line === line) {
          if (!bp.condition) return true;
          try {
            if (evalFn(bp.condition)) return true;
          } catch (err) {
            self.postMessage({ type: 'stderr', text: 'Breakpoint condition error at ' + file + ':' + line + ': ' + (err && err.message ? err.message : String(err)) });
          }
        }
      }
      return false;
    };

    const dbg = {
      enter(name, file, line, column) {
        callStack.push({ id: nextFrameId++, name, file, line, column });
      },
      exit() {
        callStack.pop();
      },
      async step(file, line, column, getVars, evalFn) {
        if (callStack.length > 0) {
          const top = callStack[callStack.length - 1];
          top.file = file;
          top.line = line;
          top.column = column;
        }
        if (shouldPause(file, line, evalFn)) {
          stepMode = 'none';
          activeEval = evalFn;
          const frames = [...callStack].reverse();
          const variables = captureVars(getVars);
          self.postMessage({
            type: 'paused',
            pausedFrame: frames[0] || { id: 0, name: '<module>', file, line, column },
            callStack: frames,
            variables,
          });
          await new Promise((resolve) => {
            resumeFn = resolve;
          });
          activeEval = null;
        }
      },
    };

    const sandboxConsole = {
      log: (...args) => self.postMessage({ type: 'stdout', text: args.map(serializeConsoleArg).join(' ') }),
      info: (...args) => self.postMessage({ type: 'stdout', text: args.map(serializeConsoleArg).join(' ') }),
      warn: (...args) => self.postMessage({ type: 'stderr', text: args.map(serializeConsoleArg).join(' ') }),
      error: (...args) => self.postMessage({ type: 'stderr', text: args.map(serializeConsoleArg).join(' ') }),
    };

    const doResume = (nextMode) => {
      stepMode = nextMode;
      targetDepth = callStack.length;
      if (resumeFn) {
        const fn = resumeFn;
        resumeFn = null;
        fn();
      }
    };

    self.onmessage = async (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'setBreakpoints') {
        breakpoints = Array.isArray(msg.breakpoints) ? msg.breakpoints : [];
        return;
      }
      if (msg.type === 'continue') { doResume('none'); return; }
      if (msg.type === 'pause') { stepMode = 'pause'; return; }
      if (msg.type === 'stepOver') { doResume('over'); return; }
      if (msg.type === 'stepInto') { doResume('into'); return; }
      if (msg.type === 'stepOut') { doResume('out'); return; }
      if (msg.type === 'evaluateWatch') {
        if (!activeEval) {
          self.postMessage({ type: 'watchResult', id: msg.id, ok: false, value: '', error: 'Execution is not paused.' });
          return;
        }
        try {
          const out = activeEval(msg.expression);
          const f = formatVal(out, 0);
          self.postMessage({ type: 'watchResult', id: msg.id, ok: true, value: f.value });
        } catch (err) {
          self.postMessage({ type: 'watchResult', id: msg.id, ok: false, value: '', error: err && err.message ? err.message : String(err) });
        }
        return;
      }
      if (msg.type === 'start') {
        breakpoints = Array.isArray(msg.breakpoints) ? msg.breakpoints : [];
        stepMode = 'none';
        callStack = [];
        activeEval = null;
        nextFrameId = 1;
        try {
          const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
          const runner = new AsyncFunction('__dbg', 'console', msg.code);
          await runner(dbg, sandboxConsole);
          self.postMessage({ type: 'completed' });
        } catch (err) {
          self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
        }
      }
    };
  `;
}

export function createJsDebugAdapter(): JsDebugSessionAdapter {
  const breakpoints = new Map<string, DebugBreakpoint>();
  const executableLinesCache = new Map<string, Set<number>>();
  const listeners = new Set<(snapshot: JsDebugSnapshot) => void>();

  let status: JsDebugStatus = 'idle';
  let entryFile: string | null = null;
  let pausedFrame: DebugStackFrame | null = null;
  let callStack: DebugStackFrame[] = [];
  let variables: DebugVariable[] = [];
  let stdout: string[] = [];
  let stderr: string[] = [];
  let lastError: string | null = null;
  let watches: JsDebugWatchResult[] = [];
  let hasSourceMap = false;

  // Opaque-origin sandboxed iframe + inner worker transport state
  let activeIframe: HTMLIFrameElement | null = null;
  let activePort: MessagePort | null = null;
  let watchSeq = 0;
  const pendingWatches = new Map<number, (res: { ok: boolean; value: string; error?: string }) => void>();

  // Direct Node fallback runner state
  let directStepMode: StepMode = 'none';
  let directTargetDepth = 0;
  let directCallStack: DebugStackFrame[] = [];
  let directResume: (() => void) | null = null;
  let directEval: ((expr: string) => unknown) | null = null;
  let directAborted = false;
  let directNextFrameId = 1;

  const capabilities: DebugCapabilities = {
    breakpoints: true,
    stepOver: true,
    stepInto: true,
    stepOut: true,
    callStack: true,
    variables: true,
    watchExpressions: true,
    get sourceMaps() {
      return hasSourceMap;
    },
  };

  const getSnapshot = (): JsDebugSnapshot => ({
    status,
    entryFile,
    pausedFrame: pausedFrame ? { ...pausedFrame } : null,
    callStack: callStack.map((f) => ({ ...f })),
    variables: variables.map((v) => ({ ...v })),
    breakpoints: [...breakpoints.values()].map((b) => ({ ...b })),
    stdout: [...stdout],
    stderr: [...stderr],
    lastError,
    watches: watches.map((w) => ({ ...w })),
  });

  const emit = () => {
    const snap = getSnapshot();
    for (const listener of listeners) {
      try {
        listener(snap);
      } catch {
        // Ignore subscriber errors
      }
    }
  };

  const postToSandbox = (payload: Record<string, unknown>) => {
    if (activePort) {
      activePort.postMessage(payload);
    }
  };

  const syncBreakpointsToWorker = () => {
    postToSandbox({
      type: 'setBreakpoints',
      breakpoints: [...breakpoints.values()],
    });
  };

  const cleanupWorker = () => {
    if (activePort) {
      try {
        activePort.postMessage({ __gbTerminate: true });
      } catch {
        // Ignore
      }
      try {
        activePort.close();
      } catch {
        // Ignore
      }
      activePort = null;
    }
    if (activeIframe) {
      try {
        activeIframe.remove();
      } catch {
        // Ignore
      }
      activeIframe = null;
    }
    for (const resolve of pendingWatches.values()) {
      resolve({ ok: false, value: '', error: 'Debug session ended.' });
    }
    pendingWatches.clear();
  };

  const verifyAgainstCache = (file: string, line: number): boolean => {
    const lines = executableLinesCache.get(file);
    if (!lines) return false;
    return lines.has(line);
  };

  const setBreakpoint = (file: string, line: number, condition?: string): DebugBreakpoint => {
    const normFile = file.replace(/\\/g, '/');
    const cleanLine = Math.max(1, Math.floor(line));
    const id = `bp-${normFile}:${cleanLine}`;
    const bp: DebugBreakpoint = {
      id,
      file: normFile,
      line: cleanLine,
      condition: condition?.trim() ? condition.trim() : undefined,
      verified: verifyAgainstCache(normFile, cleanLine),
    };
    breakpoints.set(id, bp);
    syncBreakpointsToWorker();
    emit();
    return bp;
  };

  const removeBreakpoint = (id: string): void => {
    breakpoints.delete(id);
    syncBreakpointsToWorker();
    emit();
  };

  const listBreakpoints = (): DebugBreakpoint[] => [...breakpoints.values()].map((b) => ({ ...b }));

  const getExecutableLines = async (file: string, source: string): Promise<number[]> => {
    const normFile = file.replace(/\\/g, '/');
    const compiled = await compileForDebug(normFile, source);
    executableLinesCache.set(normFile, new Set(compiled.executableLines));
    hasSourceMap = compiled.hasSourceMap;
    return compiled.executableLines;
  };

  const verifyBreakpointsForSource = async (
    file: string,
    source: string,
  ): Promise<DebugBreakpoint[]> => {
    const normFile = file.replace(/\\/g, '/');
    await getExecutableLines(normFile, source);
    for (const bp of breakpoints.values()) {
      if (bp.file === normFile) {
        bp.verified = verifyAgainstCache(normFile, bp.line);
      }
    }
    syncBreakpointsToWorker();
    emit();
    return listBreakpoints();
  };

  const sendControl = async (type: 'continue' | 'pause' | 'stepOver' | 'stepInto' | 'stepOut') => {
    if (status === 'idle' || status === 'completed' || status === 'stopped' || status === 'error') {
      throw new Error(`Cannot execute debug operation "${type}" when session status is "${status}".`);
    }
    if (activePort) {
      if (type !== 'pause') {
        status = 'running';
        pausedFrame = null;
        emit();
      }
      postToSandbox({ type });
      return;
    }
    if (type === 'pause') {
      directStepMode = 'pause';
      return;
    }
    directStepMode =
      type === 'continue' ? 'none' : type === 'stepOver' ? 'over' : type === 'stepInto' ? 'into' : 'out';
    directTargetDepth = directCallStack.length;
    status = 'running';
    pausedFrame = null;
    emit();
    if (directResume) {
      const fn = directResume;
      directResume = null;
      fn();
    }
  };

  const stop = async (): Promise<void> => {
    directAborted = true;
    cleanupWorker();
    if (directResume) {
      const fn = directResume;
      directResume = null;
      fn();
    }
    directEval = null;
    pausedFrame = null;
    callStack = [];
    variables = [];
    if (status === 'running' || status === 'paused') {
      status = 'stopped';
      emit();
    }
  };

  const start = async (options: JsDebugStartOptions): Promise<void> => {
    if (options.projectId) {
      const trust = runtimeTrustRegistry.canExecute(options.projectId);
      if (!trust.allowed) {
        lastError = trust.reason || 'Debug execution blocked until workspace is trusted.';
        status = 'error';
        emit();
        throw new Error(lastError);
      }
    }

    await stop();
    const normFile = options.entryFile.replace(/\\/g, '/');
    entryFile = normFile;
    stdout = [];
    stderr = [];
    lastError = null;
    watches = [];
    pausedFrame = null;
    callStack = [];
    variables = [];
    directAborted = false;

    const compiled = await compileForDebug(normFile, options.source);
    executableLinesCache.set(normFile, new Set(compiled.executableLines));
    hasSourceMap = compiled.hasSourceMap;
    for (const bp of breakpoints.values()) {
      if (bp.file === normFile) {
        bp.verified = executableLinesCache.get(normFile)?.has(bp.line) ?? false;
      }
    }

    status = 'running';
    emit();

    const canUseOpaqueSandbox =
      !options.forceDirectRunner &&
      typeof document !== 'undefined' &&
      Boolean(document.body) &&
      typeof MessageChannel !== 'undefined';

    if (canUseOpaqueSandbox) {
      const csp = buildJsDebugSandboxCsp();
      const workerScript = buildWorkerScriptSource();
      const hostHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}"></head><body><script>
(function () {
  var worker = null;
  var blobUrl = null;
  var hostPort = null;
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent || !ev.data || ev.data.__gbBootDebugSandbox !== true) return;
    hostPort = ev.ports && ev.ports[0];
    if (!hostPort) return;
    try {
      var blob = new Blob([ev.data.workerScript], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);
      worker.onmessage = function (wEv) {
        hostPort.postMessage(wEv.data);
      };
      worker.onerror = function (wErr) {
        hostPort.postMessage({
          type: 'error',
          message: (wErr && wErr.message) ? wErr.message : 'Opaque sandbox debug worker error.'
        });
      };
      hostPort.onmessage = function (pEv) {
        if (pEv.data && pEv.data.__gbTerminate === true) {
          if (worker) { try { worker.terminate(); } catch (e) {} worker = null; }
          if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} blobUrl = null; }
          return;
        }
        if (worker) worker.postMessage(pEv.data);
      };
      hostPort.postMessage({ type: 'sandbox_ready' });
    } catch (err) {
      hostPort.postMessage({
        type: 'error',
        message: err && err.message ? err.message : String(err)
      });
    }
  });
})();
</script></body></html>`;

      const iframe = document.createElement('iframe');
      // Opaque null origin: NO allow-same-origin, NO allow-top-navigation, NO allow-forms
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.setAttribute('title', 'Isolated JS/TS Debugger Sandbox');
      iframe.setAttribute('data-testid', 'js-debug-sandbox-iframe');
      iframe.style.display = 'none';
      activeIframe = iframe;

      const channel = new MessageChannel();
      activePort = channel.port1;

      await new Promise<void>((resolveReady, rejectReady) => {
        const bootTimer = setTimeout(() => {
          cleanupWorker();
          rejectReady(new Error('Debugger sandbox iframe initialization timed out.'));
        }, 10_000);

        channel.port1.onmessage = (ev: MessageEvent) => {
          const msg = ev.data || {};
          if (msg.type === 'sandbox_ready') {
            clearTimeout(bootTimer);
            resolveReady();
            return;
          }
          if (msg.type === 'stdout') {
            stdout.push(redactNativeOutput(String(msg.text ?? '')));
            emit();
          } else if (msg.type === 'stderr') {
            stderr.push(redactNativeOutput(String(msg.text ?? '')));
            emit();
          } else if (msg.type === 'paused') {
            status = 'paused';
            pausedFrame = msg.pausedFrame ?? null;
            callStack = Array.isArray(msg.callStack) ? msg.callStack : [];
            variables = Array.isArray(msg.variables) ? msg.variables : [];
            emit();
          } else if (msg.type === 'watchResult') {
            const resolve = pendingWatches.get(msg.id);
            if (resolve) {
              pendingWatches.delete(msg.id);
              resolve({
                ok: Boolean(msg.ok),
                value: redactNativeOutput(String(msg.value ?? '')),
                error: msg.error ? redactNativeOutput(String(msg.error)) : undefined,
              });
            }
          } else if (msg.type === 'completed') {
            cleanupWorker();
            status = 'completed';
            pausedFrame = null;
            callStack = [];
            variables = [];
            emit();
          } else if (msg.type === 'error') {
            clearTimeout(bootTimer);
            const message = redactNativeOutput(String(msg.message ?? 'Runtime error.'));
            cleanupWorker();
            status = 'error';
            lastError = message;
            stderr.push(message);
            pausedFrame = null;
            emit();
            rejectReady(new Error(message));
          }
        };

        iframe.onload = () => {
          try {
            if (!iframe.contentWindow) {
              clearTimeout(bootTimer);
              cleanupWorker();
              rejectReady(new Error('Debugger sandbox iframe window unavailable.'));
              return;
            }
            iframe.contentWindow.postMessage(
              { __gbBootDebugSandbox: true, workerScript },
              '*',
              [channel.port2],
            );
          } catch (err) {
            clearTimeout(bootTimer);
            cleanupWorker();
            rejectReady(err instanceof Error ? err : new Error(String(err)));
          }
        };

        iframe.srcdoc = hostHtml;
        document.body.appendChild(iframe);
      });

      postToSandbox({
        type: 'start',
        code: compiled.instrumentedCode,
        breakpoints: listBreakpoints(),
      });
      return;
    }

    // Direct async runner (headless Node tests without Worker/Blob globals)
    directStepMode = 'none';
    directTargetDepth = 0;
    directCallStack = [];
    directNextFrameId = 1;
    directEval = null;

    const shouldPauseDirect = (file: string, line: number, evalFn: (expr: string) => unknown): boolean => {
      const depth = directCallStack.length;
      if (directStepMode === 'pause') return true;
      if (directStepMode === 'into') return true;
      if (directStepMode === 'over' && depth <= directTargetDepth) return true;
      if (directStepMode === 'out' && depth < directTargetDepth) return true;
      for (const bp of breakpoints.values()) {
        if (bp.file === file && bp.line === line) {
          if (!bp.condition) return true;
          try {
            if (evalFn(bp.condition)) return true;
          } catch (err) {
            stderr.push(
              `Breakpoint condition error at ${file}:${line}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
      return false;
    };

    const dbg = {
      enter(name: string, file: string, line: number, column: number) {
        directCallStack.push({ id: directNextFrameId++, name, file, line, column });
      },
      exit() {
        directCallStack.pop();
      },
      async step(
        file: string,
        line: number,
        column: number,
        getVars: () => Record<string, unknown>,
        evalFn: (expr: string) => unknown,
      ) {
        if (directAborted) {
          throw new Error('__GB_DEBUG_ABORTED__');
        }
        if (directCallStack.length > 0) {
          const top = directCallStack[directCallStack.length - 1];
          top.file = file;
          top.line = line;
          top.column = column;
        }
        if (shouldPauseDirect(file, line, evalFn)) {
          directStepMode = 'none';
          directEval = evalFn;
          const frames = [...directCallStack].reverse().map((fr) => ({ ...fr }));
          let captured: DebugVariable[] = [];
          try {
            const obj = getVars() || {};
            captured = Object.keys(obj).map((k) => {
              const formatted = safeFormatValue(obj[k]);
              return { name: k, value: formatted.value, type: formatted.type };
            });
          } catch {
            captured = [];
          }
          status = 'paused';
          pausedFrame = frames[0] ?? { id: 0, name: '<module>', file, line, column };
          callStack = frames;
          variables = captured;
          emit();
          await new Promise<void>((resolve) => {
            directResume = resolve;
          });
          directEval = null;
          if (directAborted) {
            throw new Error('__GB_DEBUG_ABORTED__');
          }
        }
      },
    };

    const sandboxConsole = {
      log: (...args: unknown[]) => {
        stdout.push(args.map((a) => (typeof a === 'string' ? a : safeFormatValue(a).value)).join(' '));
        emit();
      },
      info: (...args: unknown[]) => {
        stdout.push(args.map((a) => (typeof a === 'string' ? a : safeFormatValue(a).value)).join(' '));
        emit();
      },
      warn: (...args: unknown[]) => {
        stderr.push(args.map((a) => (typeof a === 'string' ? a : safeFormatValue(a).value)).join(' '));
        emit();
      },
      error: (...args: unknown[]) => {
        stderr.push(args.map((a) => (typeof a === 'string' ? a : safeFormatValue(a).value)).join(' '));
        emit();
      },
    };

    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...args: string[]
    ) => (__dbg: typeof dbg, console: typeof sandboxConsole) => Promise<void>;
    const runner = new AsyncFunction('__dbg', 'console', compiled.instrumentedCode);

    // Run asynchronously so start() returns once execution is initiated (matching worker behavior).
    void runner(dbg, sandboxConsole)
      .then(() => {
        if (!directAborted) {
          status = 'completed';
          pausedFrame = null;
          callStack = [];
          variables = [];
          emit();
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (directAborted || msg === '__GB_DEBUG_ABORTED__') return;
        status = 'error';
        lastError = msg;
        stderr.push(msg);
        pausedFrame = null;
        emit();
      });
  };

  const evaluateWatch = async (
    expression: string,
  ): Promise<{ ok: boolean; value: string; error?: string }> => {
    const expr = expression.trim();
    if (!expr) return { ok: false, value: '', error: 'Watch expression is empty.' };

    let res: { ok: boolean; value: string; error?: string };
    if (activePort) {
      if (status !== 'paused') {
        res = { ok: false, value: '', error: 'Execution must be paused to evaluate watch expressions.' };
      } else {
        const id = ++watchSeq;
        res = await new Promise((resolve) => {
          pendingWatches.set(id, resolve);
          postToSandbox({ type: 'evaluateWatch', id, expression: expr });
        });
      }
    } else if (!directEval || status !== 'paused') {
      res = { ok: false, value: '', error: 'Execution must be paused to evaluate watch expressions.' };
    } else {
      try {
        const raw = directEval(expr);
        const formatted = safeFormatValue(raw);
        res = { ok: true, value: formatted.value };
      } catch (err) {
        res = {
          ok: false,
          value: '',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    watches = [...watches.filter((w) => w.expression !== expr), { expression: expr, ...res }];
    emit();
    return res;
  };

  return {
    runtimeId: 'javascript-local',
    capabilities,
    setBreakpoint,
    removeBreakpoint,
    listBreakpoints,
    verifyBreakpointsForSource,
    getExecutableLines,
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    pause: () => sendControl('pause'),
    continue: () => sendControl('continue'),
    stepOver: () => sendControl('stepOver'),
    stepInto: () => sendControl('stepInto'),
    stepOut: () => sendControl('stepOut'),
    stop,
    getCallStack: async () => callStack.map((f) => ({ ...f })),
    getVariables: async () => variables.map((v) => ({ ...v })),
    evaluateWatch,
    clearOutput() {
      stdout = [];
      stderr = [];
      lastError = null;
      emit();
    },
  };
}

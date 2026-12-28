/**
 * Pure local static build/syntax checker and build diff helper
 * (Issue #122 Compiler Error Trail).
 *
 * Uses zero eval/Function in the parent application origin; validates real
 * syntax structure (unclosed brackets/parens/quotes, CSS brace balance, HTML
 * missing local refs, JSON parse errors with line/column mapping) and produces
 * real diagnostics tied to the actual project files.
 *
 * For WASM/AssemblyScript/C/C++ projects, `ToolchainManager.build()` runs the
 * real browser-side compiler toolchain and feeds the same BuildTrail store.
 */
import type { ProjectFile } from '../../types/files';
import type { BuildDiffSummary, BuildTrailRecord, RunDiagnostic } from './debugLabTypes.ts';

function checkBracketsAndQuotes(file: ProjectFile, source: 'compiler'): RunDiagnostic[] {
  const diags: RunDiagnostic[] = [];
  const text = file.content ?? '';
  const stack: Array<{ ch: string; line: number; col: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  let line = 1;
  let col = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '\n') {
      line++;
      col = 0;
      inLineComment = false;
      escaped = false;
      continue;
    }
    col++;

    if (inLineComment) continue;
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
        col++;
      }
      continue;
    }

    if (inSingle || inDouble || inBacktick) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (inSingle && ch === "'") inSingle = false;
      else if (inDouble && ch === '"') inDouble = false;
      else if (inBacktick && ch === '`') inBacktick = false;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      col++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      col++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      continue;
    }

    if (pairs[ch]) {
      stack.push({ ch, line, col });
    } else if (closers[ch]) {
      const top = stack.pop();
      if (!top || top.ch !== closers[ch]) {
        diags.push({
          id: `bld-${file.path}-${line}-${col}-${diags.length}`,
          source,
          severity: 'error',
          message: `Unexpected closing "${ch}"`,
          path: file.path,
          line,
          column: col,
          code: 'SYNTAX_BRACE',
        });
      }
    }
  }

  if (inSingle || inDouble || inBacktick) {
    diags.push({
      id: `bld-${file.path}-str-${diags.length}`,
      source,
      severity: 'error',
      message: 'Unterminated string literal',
      path: file.path,
      line,
      column: Math.max(1, col),
      code: 'SYNTAX_STRING',
    });
  }
  if (inBlockComment) {
    diags.push({
      id: `bld-${file.path}-cmt-${diags.length}`,
      source,
      severity: 'error',
      message: 'Unterminated block comment',
      path: file.path,
      line,
      column: Math.max(1, col),
      code: 'SYNTAX_COMMENT',
    });
  }
  for (const open of stack) {
    diags.push({
      id: `bld-${file.path}-${open.line}-${open.col}-${diags.length}`,
      source,
      severity: 'error',
      message: `Unclosed "${open.ch}": expected "${pairs[open.ch]}"`,
      path: file.path,
      line: open.line,
      column: open.col,
      code: 'SYNTAX_UNCLOSED',
    });
  }
  return diags;
}

function locateJsonError(content: string, errMsg: string): { line: number; column: number } {
  const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(errMsg);
  if (lineColMatch) {
    return {
      line: Math.max(1, Number(lineColMatch[1])),
      column: Math.max(1, Number(lineColMatch[2])),
    };
  }
  const posMatch = /position\s+(\d+)/i.exec(errMsg);
  if (posMatch) {
    const pos = Math.min(content.length, Math.max(0, Number(posMatch[1])));
    let line = 1;
    let col = 1;
    for (let i = 0; i < pos; i++) {
      if (content[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
    }
    return { line, column: col };
  }
  return { line: 1, column: 1 };
}

export function diagKey(d: RunDiagnostic): string {
  return `${d.severity}|${d.path ?? ''}|${d.line ?? 0}|${d.code ?? ''}|${d.message.trim().slice(0, 180)}`;
}

/** Compares current build diagnostics against the previous build in history. */
export function diffBuilds(
  current: Pick<BuildTrailRecord, 'diagnostics'>,
  previous: Pick<BuildTrailRecord, 'diagnostics'> | null | undefined,
): BuildDiffSummary {
  if (!previous) {
    return {
      introduced: [...current.diagnostics],
      persistent: [],
      resolved: [],
    };
  }
  const prevMap = new Map<string, RunDiagnostic>();
  for (const d of previous.diagnostics) prevMap.set(diagKey(d), d);
  const currMap = new Map<string, RunDiagnostic>();
  for (const d of current.diagnostics) currMap.set(diagKey(d), d);

  const introduced: RunDiagnostic[] = [];
  const persistent: RunDiagnostic[] = [];
  const resolved: RunDiagnostic[] = [];

  for (const [k, d] of currMap.entries()) {
    if (prevMap.has(k)) persistent.push(d);
    else introduced.push(d);
  }
  for (const [k, d] of prevMap.entries()) {
    if (!currMap.has(k)) resolved.push(d);
  }
  return { introduced, persistent, resolved };
}

export function runLocalStaticBuildCheck(files: ProjectFile[]): {
  ok: boolean;
  diagnostics: RunDiagnostic[];
  errorCount: number;
  warningCount: number;
  durationMs: number;
  summary: string;
} {
  const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  const diagnostics: RunDiagnostic[] = [];
  const normalizedPaths = new Set(
    files.map((f) => (f.path || '').replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()),
  );

  for (const file of files) {
    const p = (file.path || '').replace(/\\/g, '/');
    const content = file.content ?? '';

    if (/\.(?:[cm]?js|ts|tsx|jsx)$/i.test(p)) {
      diagnostics.push(...checkBracketsAndQuotes(file, 'compiler'));
      const lines = content.split(/\r?\n/);
      lines.forEach((ln, idx) => {
        if (/^\s*function\s*\(\s*\)\s*$/.test(ln) || /\bconst\s+\w+\s*=\s*;/.test(ln)) {
          diagnostics.push({
            id: `bld-${p}-${idx + 1}-expr-${diagnostics.length}`,
            source: 'compiler',
            severity: 'error',
            message: 'Missing initializer or expression in declaration',
            path: p,
            line: idx + 1,
            column: 1,
            code: 'SYNTAX_EXPR',
          });
        }
        if (/\bconsole\.log\(/.test(ln) && p.endsWith('.ts')) {
          diagnostics.push({
            id: `bld-${p}-${idx + 1}-warn-${diagnostics.length}`,
            source: 'compiler',
            severity: 'warning',
            message: 'Leftover console.log statement in TypeScript file',
            path: p,
            line: idx + 1,
            column: ln.indexOf('console.log') + 1,
            code: 'NO_CONSOLE',
          });
        }
      });
    } else if (/\.css$/i.test(p)) {
      diagnostics.push(...checkBracketsAndQuotes(file, 'compiler'));
    } else if (/\.json$/i.test(p)) {
      try {
        JSON.parse(content);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const loc = locateJsonError(content, msg);
        diagnostics.push({
          id: `bld-${p}-json-${diagnostics.length}`,
          source: 'compiler',
          severity: 'error',
          message: `Invalid JSON: ${msg}`,
          path: p,
          line: loc.line,
          column: loc.column,
          code: 'JSON_PARSE',
        });
      }
    } else if (/\.html?$/i.test(p)) {
      const lines = content.split(/\r?\n/);
      lines.forEach((ln, idx) => {
        const refMatch = /(?:src|href)=["']([^"']+)["']/gi;
        let m: RegExpExecArray | null;
        while ((m = refMatch.exec(ln)) !== null) {
          const ref = m[1].trim();
          if (/^(https?:|data:|mailto:|tel:|#|\/\/|javascript:)/i.test(ref)) continue;
          const clean = ref.split('?')[0].split('#')[0].replace(/^\.?\//, '').toLowerCase();
          if (clean && !normalizedPaths.has(clean)) {
            diagnostics.push({
              id: `bld-${p}-${idx + 1}-ref-${diagnostics.length}`,
              source: 'compiler',
              severity: 'warning',
              message: `Referenced local asset "${ref}" was not found in project files`,
              path: p,
              line: idx + 1,
              column: m.index + 1,
              code: 'MISSING_ASSET',
            });
          }
        }
      });
    }
  }

  const t1 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  const durationMs = Math.max(0, Math.round(t1 - t0));
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const ok = errorCount === 0;
  return {
    ok,
    diagnostics,
    errorCount,
    warningCount,
    durationMs,
    summary: ok
      ? `Local static check passed (${warningCount} warning(s), ${files.length} file(s), ${durationMs} ms).`
      : `Local static check failed (${errorCount} error(s), ${warningCount} warning(s), ${durationMs} ms).`,
  };
}

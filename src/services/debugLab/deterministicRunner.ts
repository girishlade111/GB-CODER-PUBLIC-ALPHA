/**
 * Isolated Sandboxed JavaScript Execution & Deterministic Time/Randomness Shim
 * (Issues #53, #123, #126, #52).
 *
 * Security invariants:
 * - ALWAYS executes inside a detached opaque-origin `iframe` with
 *   `sandbox="allow-scripts"` (NO `allow-same-origin`).
 * - Verifies `event.source === iframe.contentWindow && event.origin === 'null'`
 *   and a per-run random `runToken` before accepting any result.
 * - NEVER modifies parent `Date`, `Math.random`, or `crypto.getRandomValues` /
 *   `crypto.randomUUID`.
 * - Always removes the sandboxed iframe cleanly in `finally`.
 */
import type { DeterminismConfig, RunDiagnostic } from './debugLabTypes.ts';

export interface SandboxExecutionRequest {
  code: string;
  inputText: string;
  inputFormat: 'json' | 'text';
  determinism?: DeterminismConfig | null;
  entryFile?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SandboxExecutionResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  output: string;
  exitCode: number | null;
  durationMs: number;
  cancelled: boolean;
  diagnostics: RunDiagnostic[];
}

export function hashSeedToUint32(seed: string): number {
  let h = 2166136261 >>> 0;
  const s = seed || 'gb-coder-seed-1';
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic FNV-1a hex content hash for detecting source drift on saved runs/variants. */
export function computeContentHash(content: string): string {
  const s = String(content ?? '');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Validates fixed UTC ISO-8601 date and seed input before applying determinism config. */
export function validateDeterminismConfig(input: {
  fixedIsoDate: string;
  seed: string;
}): { ok: boolean; normalizedIsoDate?: string; normalizedSeed?: string; error?: string } {
  const rawDate = String(input.fixedIsoDate ?? '').trim();
  if (!rawDate) {
    return { ok: false, error: 'Fixed date/time is required (ISO-8601, e.g. 2025-01-01T00:00:00.000Z).' };
  }
  const parsed = Date.parse(rawDate);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `Invalid ISO-8601 date/time: "${rawDate}".` };
  }
  const rawSeed = String(input.seed ?? '').trim();
  if (!rawSeed) {
    return { ok: false, error: 'Random seed cannot be empty.' };
  }
  return {
    ok: true,
    normalizedIsoDate: new Date(parsed).toISOString(),
    normalizedSeed: rawSeed.slice(0, 80),
  };
}

/**
 * Generates an ES5-compatible `<script>` shim that overrides ONLY wall-clock
 * `Date` (zero-arg & `Date.now()`) and `Math.random()` inside an isolated
 * opaque-origin iframe. Never touches `crypto.getRandomValues` or
 * `crypto.randomUUID`.
 */
export function buildDeterminismShimScript(config: {
  enabled: boolean;
  fixedIsoDate: string;
  seed: string;
}): string {
  if (!config.enabled) return '';
  const parsedMs = Date.parse(config.fixedIsoDate);
  const fixedMs = Number.isFinite(parsedMs) ? parsedMs : Date.parse('2025-01-01T00:00:00.000Z');
  const seedUint = hashSeedToUint32(config.seed);

  return `<script>
(function () {
  var FIXED_MS = ${fixedMs};
  var state = ${seedUint} >>> 0;
  function nextRand() {
    state = (state + 0x6D2B79F5) >>> 0;
    var t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  var NativeDate = Date;
  function FixedDate() {
    if (!(this instanceof FixedDate)) {
      return new NativeDate(FIXED_MS).toString();
    }
    if (arguments.length === 0) return new NativeDate(FIXED_MS);
    if (arguments.length === 1) return new NativeDate(arguments[0]);
    return new NativeDate(
      arguments[0],
      arguments[1],
      arguments.length > 2 ? arguments[2] : 1,
      arguments.length > 3 ? arguments[3] : 0,
      arguments.length > 4 ? arguments[4] : 0,
      arguments.length > 5 ? arguments[5] : 0,
      arguments.length > 6 ? arguments[6] : 0
    );
  }
  FixedDate.prototype = NativeDate.prototype;
  FixedDate.now = function () { return FIXED_MS; };
  FixedDate.parse = NativeDate.parse;
  FixedDate.UTC = NativeDate.UTC;
  try {
    Object.defineProperty(window, 'Date', { value: FixedDate, configurable: true, writable: true });
  } catch (e) {
    window.Date = FixedDate;
  }
  try {
    Object.defineProperty(Math, 'random', { value: nextRand, configurable: true, writable: true });
  } catch (e) {
    Math.random = nextRand;
  }
})();
</script>`;
}

const RUN_CHANNEL = 'gb-coder-debug-sandbox-v1';

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function makeRunToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fallback
  }
  return `rt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function runInIsolatedJsSandbox(
  req: SandboxExecutionRequest,
): Promise<SandboxExecutionResult> {
  const startedAt = Date.now();
  if (req.signal?.aborted) {
    return {
      ok: false,
      stdout: '',
      stderr: 'Execution cancelled before start.',
      output: '',
      exitCode: 130,
      durationMs: 0,
      cancelled: true,
      diagnostics: [],
    };
  }

  let parsedInput: unknown = req.inputText;
  if (req.inputFormat === 'json' && req.inputText.trim() !== '') {
    try {
      parsedInput = JSON.parse(req.inputText);
    } catch (err) {
      const msg = `Invalid JSON input: ${err instanceof Error ? err.message : String(err)}`;
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        output: '',
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        cancelled: false,
        diagnostics: [
          {
            id: `sb-input-${Date.now()}`,
            source: 'sandbox',
            severity: 'error',
            message: msg,
            path: req.entryFile,
            line: 1,
            column: 1,
            code: 'INPUT_JSON',
          },
        ],
      };
    }
  }

  const token = makeRunToken();
  const timeoutMs = Math.min(15_000, Math.max(500, req.timeoutMs ?? 5_000));
  const determinismShim = req.determinism?.enabled
    ? buildDeterminismShimScript(req.determinism)
    : '';
  const escapedCode = req.code.replace(/<\/script/gi, '<\\/script');

  const srcDoc = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
${determinismShim}
<script>
(function () {
  var CHANNEL = ${safeJsonForInlineScript(RUN_CHANNEL)};
  var TOKEN = ${safeJsonForInlineScript(token)};
  var INPUT = ${safeJsonForInlineScript(parsedInput)};
  var stdout = [];
  var stderr = [];
  var errors = [];
  var finished = false;
  var formatArg = function (a) {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.name + ': ' + a.message;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  };
  var emit = function (ok, exitCode, resultValue) {
    if (finished) return;
    finished = true;
    var outStr = '';
    if (resultValue !== undefined) {
      outStr = typeof resultValue === 'string' ? resultValue : formatArg(resultValue);
    } else if (stdout.length > 0) {
      outStr = stdout.join('\\n');
    }
    try {
      window.parent.postMessage({
        channel: CHANNEL,
        token: TOKEN,
        ok: ok,
        exitCode: exitCode,
        stdout: stdout.join('\\n'),
        stderr: stderr.join('\\n'),
        output: outStr,
        errors: errors
      }, '*');
    } catch (e) {}
  };
  var origConsole = {
    log: console.log ? console.log.bind(console) : function () {},
    info: console.info ? console.info.bind(console) : function () {},
    warn: console.warn ? console.warn.bind(console) : function () {},
    error: console.error ? console.error.bind(console) : function () {}
  };
  console.log = function () {
    var parts = Array.prototype.slice.call(arguments).map(formatArg);
    stdout.push(parts.join(' '));
    origConsole.log.apply(null, arguments);
  };
  console.info = console.log;
  console.warn = function () {
    var parts = Array.prototype.slice.call(arguments).map(formatArg);
    stderr.push('[WARN] ' + parts.join(' '));
    origConsole.warn.apply(null, arguments);
  };
  console.error = function () {
    var parts = Array.prototype.slice.call(arguments).map(formatArg);
    stderr.push(parts.join(' '));
    origConsole.error.apply(null, arguments);
  };
  window.addEventListener('error', function (ev) {
    var msg = (ev.error && ev.error.message) ? (ev.error.name + ': ' + ev.error.message) : String(ev.message || 'Runtime error');
    stderr.push(msg);
    errors.push({ message: msg, line: Number(ev.lineno) || 1, column: Number(ev.colno) || 1 });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev.reason;
    var msg = r instanceof Error ? (r.name + ': ' + r.message) : String(r);
    stderr.push('Unhandled rejection: ' + msg);
    errors.push({ message: 'Unhandled rejection: ' + msg, line: 1, column: 1 });
  });
  window.__GB_INPUT__ = INPUT;
  window.INPUT = INPUT;
  window.__GB_OUTPUT__ = undefined;
  window.__GB_FINISH__ = emit;
})();
</script>
</head>
<body>
<script>
${escapedCode}
</script>
<script>
(function () {
  var finalize = function (res, hasError) {
    if (hasError) {
      window.__GB_FINISH__(false, 1, res);
    } else {
      window.__GB_FINISH__(true, 0, res);
    }
  };
  try {
    var val = window.__GB_OUTPUT__;
    if (val === undefined && typeof window.run === 'function') {
      val = window.run(window.__GB_INPUT__);
    }
    if (val && typeof val.then === 'function') {
      val.then(
        function (resolved) { finalize(resolved, false); },
        function (err) {
          var msg = err instanceof Error ? (err.name + ': ' + err.message) : String(err);
          console.error(msg);
          finalize(undefined, true);
        }
      );
    } else {
      finalize(val, false);
    }
  } catch (err) {
    var msg = err instanceof Error ? (err.name + ': ' + err.message) : String(err);
    console.error(msg);
    finalize(undefined, true);
  }
})();
</script>
</body>
</html>`;

  if (req.signal?.aborted) {
    return Promise.resolve({
      ok: false,
      stdout: '',
      stderr: 'Execution cancelled before start.',
      output: '',
      exitCode: 130,
      durationMs: 0,
      cancelled: true,
      diagnostics: [],
    });
  }

  return new Promise<SandboxExecutionResult>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';

    let settled = false;
    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      req.signal?.removeEventListener('abort', onAbort);
      window.clearTimeout(timer);
      iframe.remove();
    };

    const finish = (res: SandboxExecutionResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const onAbort = () => {
      finish({
        ok: false,
        stdout: '',
        stderr: 'Execution cancelled by user.',
        output: '',
        exitCode: 130,
        durationMs: Date.now() - startedAt,
        cancelled: true,
        diagnostics: [],
      });
    };

    const onMessage = (event: MessageEvent) => {
      if (!iframe.contentWindow || event.source !== iframe.contentWindow || event.origin !== 'null') {
        return;
      }
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.channel !== RUN_CHANNEL || data.token !== token) return;
      const errArr = Array.isArray(data.errors) ? data.errors : [];
      const diags: RunDiagnostic[] = errArr.map((e, idx) => {
        const rec = e as { message?: unknown; line?: unknown; column?: unknown };
        return {
          id: `sb-err-${Date.now()}-${idx}`,
          source: 'sandbox',
          severity: 'error',
          message: String(rec?.message ?? 'Runtime error'),
          path: req.entryFile,
          line: Number(rec?.line) || 1,
          column: Number(rec?.column) || 1,
        };
      });
      const ok = Boolean(data.ok) && errArr.length === 0;
      finish({
        ok,
        stdout: String(data.stdout ?? ''),
        stderr: String(data.stderr ?? ''),
        output: String(data.output ?? ''),
        exitCode: ok ? 0 : (typeof data.exitCode === 'number' && data.exitCode !== 0 ? data.exitCode : 1),
        durationMs: Date.now() - startedAt,
        cancelled: false,
        diagnostics: diags,
      });
    };

    const timer = window.setTimeout(() => {
      finish({
        ok: false,
        stdout: '',
        stderr: `Sandbox execution timed out after ${timeoutMs} ms.`,
        output: '',
        exitCode: 124,
        durationMs: Date.now() - startedAt,
        cancelled: true,
        diagnostics: [
          {
            id: `sb-timeout-${Date.now()}`,
            source: 'sandbox',
            severity: 'error',
            message: `Execution timed out after ${timeoutMs} ms.`,
            path: req.entryFile,
            line: 1,
            column: 1,
            code: 'TIMEOUT',
          },
        ],
      });
    }, timeoutMs);

    window.addEventListener('message', onMessage);
    req.signal?.addEventListener('abort', onAbort, { once: true });
    iframe.srcdoc = srcDoc;
    document.body.appendChild(iframe);
  });
}

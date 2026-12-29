/**
 * Narrowly scoped presentation-layer deduplicator for Node.js/WebContainer
 * `ExperimentalWarning: WASI` stderr bursts.
 *
 * Preserves:
 * - Raw `session.outputBuffer` untouched (this only transforms display output).
 * - First genuine WASI warning (and its paired `--trace-warnings` hint line).
 * - Every unrelated warning, error, stack trace, exit code, and console line verbatim.
 * - Chronological ordering across bursts and errors.
 * - Interactive prompts and cursor-control ANSI sequences with zero delay and zero timers.
 *
 * Bounded O(1) memory: pending partial line is capped at 512 chars and tracked
 * PID counters are capped at 32 entries.
 */

export interface WasiWarningStats {
  total: number;
  collapsed: number;
  byPid: Record<string, number>;
}

export interface WasiWarningDeduplicatorOptions {
  /** When false, all output passes through verbatim while totals are still counted. */
  enabled?: boolean;
  /** Optional listener invoked when total/collapsed counts change. */
  onStatsChange?: (stats: WasiWarningStats) => void;
}

const MAX_PENDING_LINE_CHARS = 512;
const MAX_TRACKED_PIDS = 32;

// Built from String.fromCharCode to avoid no-control-regex lint errors cleanly.
const ESC = String.fromCharCode(0x1b);
const CSI_8BIT = String.fromCharCode(0x9b);
const OSC_8BIT = String.fromCharCode(0x9d);
const BEL = String.fromCharCode(0x07);
const ST_8BIT = String.fromCharCode(0x9c);

const ANSI_STRIP_RE = new RegExp(
  [
    `${ESC}\\[[0-?]*[ -/]*[@-~]`, // CSI (7-bit)
    `${CSI_8BIT}[0-?]*[ -/]*[@-~]`, // CSI (8-bit)
    `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)?`, // OSC
    `${OSC_8BIT}[^${BEL}${ST_8BIT}]*(?:${BEL}|${ST_8BIT})?`, // OSC (8-bit)
    `${ESC}[ -/]*[0-Z\\\\^-~]`, // two-byte Fe/nF (excludes '[' CSI and ']' OSC)
  ].join('|'),
  'g',
);

// Trailing incomplete ANSI sequence when a chunk splits mid-escape (e.g. "\x1b", "\x1b[3", "\x1b[39").
const INCOMPLETE_ANSI_TAIL_RE = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*|\\][^${BEL}${ESC}]*)?$`,
);

// Any CSI cursor movement, erase, clear, save/restore, or scroll sequence must flush immediately.
const CURSOR_OR_CLEAR_CONTROL_RE = new RegExp(
  `${ESC}\\[[0-9;?]*[ABCDEFGHJKSTfsu]`,
);

const WASI_WARNING_RE =
  /^\(node:(\d+)\)\s+ExperimentalWarning:\s+WASI is an experimental feature and might change at any time$/;
const WASI_WARNING_SUFFIX =
  ' ExperimentalWarning: WASI is an experimental feature and might change at any time';
const WASI_TRACE_HINT =
  '(Use `node --trace-warnings ...` to show where the warning was created)';

const NODE_PREFIX = '(node:';

function stripAnsi(value: string): string {
  return value.replace(ANSI_STRIP_RE, '');
}

function stripAnsiForPrefix(value: string): string {
  return value.replace(ANSI_STRIP_RE, '').replace(INCOMPLETE_ANSI_TAIL_RE, '');
}

function isPrefixOfWasiWarning(plain: string): boolean {
  if (!plain) return false;
  if (plain.length <= NODE_PREFIX.length) {
    return NODE_PREFIX.startsWith(plain);
  }
  if (!plain.startsWith(NODE_PREFIX)) return false;
  let i = NODE_PREFIX.length;
  while (i < plain.length && plain.charCodeAt(i) >= 48 && plain.charCodeAt(i) <= 57) {
    i += 1;
  }
  if (i === NODE_PREFIX.length) return false; // Need at least one digit
  if (i === plain.length) return true; // Still reading PID digits
  if (plain[i] !== ')') return false;
  const rest = plain.slice(i + 1);
  if (rest.length === 0) return true;
  if (rest.length > WASI_WARNING_SUFFIX.length) return false;
  return WASI_WARNING_SUFFIX.startsWith(rest);
}

function isPrefixOfTraceHint(plain: string): boolean {
  if (!plain) return false;
  return plain.length <= WASI_TRACE_HINT.length && WASI_TRACE_HINT.startsWith(plain);
}

function formatSummaryLine(pid: string, repeated: number, totalInRun: number): string {
  const unit = repeated === 1 ? 'time' : 'times';
  return `\x1b[90m[... repeated ${repeated} more ${unit} (${totalInRun} total): (node:${pid}) ExperimentalWarning: WASI]\x1b[0m\r\n`;
}

export class WasiWarningDeduplicator {
  private enabled: boolean;
  private onStatsChange?: (stats: WasiWarningStats) => void;

  private pendingLine = '';
  private activeWarningKey: string | null = null;
  private activeWarningPid = '';
  private pendingRepeatCount = 0;
  private expectingTraceHint = false;

  private total = 0;
  private collapsed = 0;
  private byPid = new Map<string, number>();

  constructor(options: WasiWarningDeduplicatorOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.onStatsChange = options.onStatsChange;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public getStats(): WasiWarningStats {
    const byPidObj: Record<string, number> = {};
    for (const [k, v] of this.byPid.entries()) {
      byPidObj[k] = v;
    }
    return {
      total: this.total,
      collapsed: this.collapsed,
      byPid: byPidObj,
    };
  }

  public reset(): void {
    const hadStats = this.total > 0 || this.collapsed > 0;
    this.pendingLine = '';
    this.activeWarningKey = null;
    this.activeWarningPid = '';
    this.pendingRepeatCount = 0;
    this.expectingTraceHint = false;
    this.total = 0;
    this.collapsed = 0;
    this.byPid.clear();
    if (hadStats) {
      this.emitStats();
    }
  }

  private emitStats(): void {
    if (!this.onStatsChange) return;
    try {
      this.onStatsChange(this.getStats());
    } catch {
      // Ignore observer errors
    }
  }

  private recordPid(pid: string): void {
    if (this.byPid.has(pid)) {
      this.byPid.set(pid, (this.byPid.get(pid) ?? 0) + 1);
      return;
    }
    if (this.byPid.size < MAX_TRACKED_PIDS) {
      this.byPid.set(pid, 1);
      return;
    }
    this.byPid.set('other', (this.byPid.get('other') ?? 0) + 1);
  }

  private flushPendingSummary(): string {
    if (this.pendingRepeatCount <= 0) return '';
    const count = this.pendingRepeatCount;
    const pid = this.activeWarningPid;
    this.pendingRepeatCount = 0;
    return formatSummaryLine(pid, count, count + 1);
  }

  private processCompleteLine(rawLineWithNewline: string): { output: string; statsChanged: boolean } {
    const hasCrlf = rawLineWithNewline.endsWith('\r\n');
    const rawBody = hasCrlf
      ? rawLineWithNewline.slice(0, -2)
      : rawLineWithNewline.endsWith('\n')
        ? rawLineWithNewline.slice(0, -1)
        : rawLineWithNewline;

    // A bare \r inside a line indicates in-place progress/overwrite semantics: never collapse.
    if (rawBody.includes('\r') || CURSOR_OR_CLEAR_CONTROL_RE.test(rawBody)) {
      this.expectingTraceHint = false;
      const summary = this.enabled ? this.flushPendingSummary() : '';
      this.activeWarningKey = null;
      this.activeWarningPid = '';
      return { output: summary + rawLineWithNewline, statsChanged: false };
    }

    const plain = stripAnsi(rawBody);
    const wasiMatch = WASI_WARNING_RE.exec(plain);
    if (wasiMatch) {
      const pid = wasiMatch[1];
      const key = `(node:${pid}) ExperimentalWarning: WASI`;
      this.total += 1;
      this.recordPid(pid);
      this.expectingTraceHint = true;

      if (!this.enabled) {
        return { output: rawLineWithNewline, statsChanged: true };
      }

      if (this.activeWarningKey === key) {
        this.pendingRepeatCount += 1;
        this.collapsed += 1;
        return { output: '', statsChanged: true };
      }

      const summary = this.flushPendingSummary();
      this.activeWarningKey = key;
      this.activeWarningPid = pid;
      this.pendingRepeatCount = 0;
      return { output: summary + rawLineWithNewline, statsChanged: true };
    }

    if (this.expectingTraceHint && plain === WASI_TRACE_HINT) {
      this.expectingTraceHint = false;
      if (this.enabled && this.pendingRepeatCount > 0) {
        return { output: '', statsChanged: false };
      }
      return { output: rawLineWithNewline, statsChanged: false };
    }

    this.expectingTraceHint = false;
    const summary = this.enabled ? this.flushPendingSummary() : '';
    this.activeWarningKey = null;
    this.activeWarningPid = '';
    return { output: summary + rawLineWithNewline, statsChanged: false };
  }

  public push(chunk: string): string {
    if (!chunk) return '';
    const combined = this.pendingLine + chunk;
    this.pendingLine = '';

    let out = '';
    let statsChanged = false;
    let searchStart = 0;

    while (searchStart < combined.length) {
      const nlIdx = combined.indexOf('\n', searchStart);
      if (nlIdx === -1) break;
      const line = combined.slice(searchStart, nlIdx + 1);
      const res = this.processCompleteLine(line);
      out += res.output;
      if (res.statsChanged) statsChanged = true;
      searchStart = nlIdx + 1;
    }

    const tail = searchStart < combined.length ? combined.slice(searchStart) : '';
    if (tail) {
      // Never buffer mid-line bare CR overwrites, cursor-control sequences, or oversized lines.
      // Allow a single trailing '\r' so chunks split between '\r' and '\n' still match CRLF lines.
      const hasControl =
        (tail.length > 1 && tail.slice(0, -1).includes('\r')) ||
        CURSOR_OR_CLEAR_CONTROL_RE.test(tail);
      const plainTail = stripAnsiForPrefix(tail.endsWith('\r') ? tail.slice(0, -1) : tail);
      const hasIncompleteAnsiTail = INCOMPLETE_ANSI_TAIL_RE.test(tail);
      const mightBeWasi =
        !hasControl &&
        tail.length <= MAX_PENDING_LINE_CHARS &&
        ((hasIncompleteAnsiTail && plainTail === '') ||
          isPrefixOfWasiWarning(plainTail) ||
          (this.expectingTraceHint && isPrefixOfTraceHint(plainTail)));

      if (mightBeWasi) {
        this.pendingLine = tail;
      } else {
        // Flush any pending summary only when actual non-WASI visible output or cursor control arrives
        // (never split a repeated warning from its paired trace hint on a bare SGR color code).
        if (plainTail.length > 0 || hasControl) {
          if (this.enabled && this.pendingRepeatCount > 0) {
            out += this.flushPendingSummary();
          }
          if (this.activeWarningKey !== null) {
            this.activeWarningKey = null;
            this.activeWarningPid = '';
            this.expectingTraceHint = false;
          }
        }
        out += tail;
      }
    }

    if (statsChanged) {
      this.emitStats();
    }
    return out;
  }

  public flush(): string {
    let out = '';
    let statsChanged = false;
    if (this.pendingLine) {
      const res = this.processCompleteLine(this.pendingLine);
      out += res.output;
      if (res.statsChanged) statsChanged = true;
      this.pendingLine = '';
    }
    if (this.enabled) {
      out += this.flushPendingSummary();
    }
    this.activeWarningKey = null;
    this.activeWarningPid = '';
    this.expectingTraceHint = false;
    if (statsChanged) {
      this.emitStats();
    }
    return out;
  }
}

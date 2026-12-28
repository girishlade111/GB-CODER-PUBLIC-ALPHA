/**
 * Pure Expected vs Actual Output comparison & export redaction engine
 * (Issue #52 & #126). Zero DOM dependencies so Node tests execute the exact
 * production algorithm.
 */
import {
  DEBUG_LAB_MAX_COMPARE_CHARS,
  DEBUG_LAB_MAX_COMPARE_LINES,
  DEFAULT_COMPARE_OPTIONS,
  type CompareOptions,
  type ExportedComparisonPayload,
  type OutputCompareMode,
  type OutputCompareStatus,
  type OutputDiffItem,
} from './debugLabTypes.ts';

export const REDACTED_MARKER = '[REDACTED]';

export function redactCommonSecrets(text: string): string {
  return String(text ?? '')
    .replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_API_KEY]')
    .replace(
      /\b(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,}|AKIA[0-9A-Z]{16})\b/g,
      '[REDACTED_TOKEN]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .replace(
      /(\b(?:authorization)\s*[:=]\s*['"]?)(?:(?:Bearer|Basic|Token|Digest)\s+)?[^\s'",;}\]]+/gi,
      '$1[REDACTED_AUTH]',
    )
    .replace(/(\b(?:set-)?cookie\s*[:=]\s*['"]?)[^\r\n]+/gi, '$1[REDACTED_COOKIE]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(
      /(\b(?:x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|session[-_]?id|aws[-_]?secret[-_]?access[-_]?key|private[-_]?key|secret|token|password)\s*[:=]\s*['"]?)[^\s'",}\]]+/gi,
      '$1[REDACTED]',
    )
    .replace(/((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:)[^@\s/]+@/gi, '$1[REDACTED]@');
}

function resolveCompareOptions(opts?: CompareOptions): Required<CompareOptions> {
  return {
    normalizeNewlines: Boolean(opts?.normalizeNewlines),
    ignoreWhitespace: Boolean(opts?.ignoreWhitespace),
    ignoreTrailingNewline: Boolean(opts?.ignoreTrailingNewline),
    caseInsensitive: Boolean(opts?.caseInsensitive),
    numericTolerance:
      typeof opts?.numericTolerance === 'number' && Number.isFinite(opts.numericTolerance) && opts.numericTolerance >= 0
        ? opts.numericTolerance
        : DEFAULT_COMPARE_OPTIONS.numericTolerance,
  };
}

function applyTextNormalization(value: string, opts: Required<CompareOptions>): string {
  let out = value;
  if (opts.normalizeNewlines) {
    out = out.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  if (opts.ignoreTrailingNewline) {
    out = out.replace(/(?:\r\n|\r|\n)+$/, '');
  }
  if (opts.caseInsensitive) {
    out = out.toLowerCase();
  }
  return out;
}

function normalizeLineWhitespace(line: string, ignoreWhitespace: boolean): string {
  if (!ignoreWhitespace) return line;
  return line.trim().replace(/[ \t]+/g, ' ');
}

function stableFormat(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function diffJsonValues(
  expected: unknown,
  actual: unknown,
  path: string,
  diffs: OutputDiffItem[],
  opts: Required<CompareOptions>,
  budget: { remaining: number; truncated: boolean },
): void {
  if (budget.remaining <= 0) {
    budget.truncated = true;
    return;
  }

  if (
    opts.numericTolerance !== null &&
    typeof expected === 'number' &&
    typeof actual === 'number' &&
    Number.isFinite(expected) &&
    Number.isFinite(actual)
  ) {
    if (Math.abs(expected - actual) <= opts.numericTolerance) {
      budget.remaining--;
      diffs.push({
        kind: 'match',
        location: path || '$',
        expected: stableFormat(expected),
        actual: stableFormat(actual),
      });
      return;
    }
  }

  if (typeof expected === 'string' && typeof actual === 'string') {
    const eNorm = normalizeLineWhitespace(applyTextNormalization(expected, opts), opts.ignoreWhitespace);
    const aNorm = normalizeLineWhitespace(applyTextNormalization(actual, opts), opts.ignoreWhitespace);
    if (eNorm === aNorm) {
      budget.remaining--;
      diffs.push({
        kind: 'match',
        location: path || '$',
        expected: stableFormat(expected),
        actual: stableFormat(actual),
      });
      return;
    }
  }

  if (Object.is(expected, actual)) {
    budget.remaining--;
    diffs.push({
      kind: 'match',
      location: path || '$',
      expected: stableFormat(expected),
      actual: stableFormat(actual),
    });
    return;
  }

  const expIsArr = Array.isArray(expected);
  const actIsArr = Array.isArray(actual);
  if (expIsArr && actIsArr) {
    const maxLen = Math.max(expected.length, actual.length);
    for (let i = 0; i < maxLen; i++) {
      if (budget.remaining <= 0) {
        budget.truncated = true;
        return;
      }
      const childPath = `${path || '$'}[${i}]`;
      if (i >= expected.length) {
        budget.remaining--;
        diffs.push({ kind: 'added', location: childPath, actual: stableFormat(actual[i]) });
      } else if (i >= actual.length) {
        budget.remaining--;
        diffs.push({ kind: 'removed', location: childPath, expected: stableFormat(expected[i]) });
      } else {
        diffJsonValues(expected[i], actual[i], childPath, diffs, opts, budget);
      }
    }
    return;
  }

  const expIsObj = expected !== null && typeof expected === 'object' && !expIsArr;
  const actIsObj = actual !== null && typeof actual === 'object' && !actIsArr;
  if (expIsObj && actIsObj) {
    const expRec = expected as Record<string, unknown>;
    const actRec = actual as Record<string, unknown>;
    const keys = Array.from(new Set([...Object.keys(expRec), ...Object.keys(actRec)])).sort();
    for (const k of keys) {
      if (budget.remaining <= 0) {
        budget.truncated = true;
        return;
      }
      const childPath = path ? `${path}.${k}` : k;
      if (!(k in expRec)) {
        budget.remaining--;
        diffs.push({ kind: 'added', location: childPath, actual: stableFormat(actRec[k]) });
      } else if (!(k in actRec)) {
        budget.remaining--;
        diffs.push({ kind: 'removed', location: childPath, expected: stableFormat(expRec[k]) });
      } else {
        diffJsonValues(expRec[k], actRec[k], childPath, diffs, opts, budget);
      }
    }
    return;
  }

  budget.remaining--;
  diffs.push({
    kind: 'mismatch',
    location: path || '$',
    expected: stableFormat(expected),
    actual: stableFormat(actual),
  });
}

export function compareExpectedVsActual(input: {
  expectedText: string;
  actualText: string | null | undefined;
  mode: OutputCompareMode;
  options?: CompareOptions;
  runStatus?: 'running' | 'succeeded' | 'failed' | 'cancelled';
}): {
  status: OutputCompareStatus;
  summary: string;
  diffs: OutputDiffItem[];
  truncated?: boolean;
} {
  if (input.runStatus === 'failed' || input.runStatus === 'cancelled') {
    return {
      status: 'run-failed',
      summary: `Cannot mark match: selected run status is "${input.runStatus}".`,
      diffs: [],
    };
  }

  if (input.actualText === null || input.actualText === undefined) {
    return {
      status: 'missing-output',
      summary: 'Actual run output is missing.',
      diffs: [],
    };
  }

  const opts = resolveCompareOptions(input.options);
  const expectedLen = input.expectedText.length;
  const actualLen = input.actualText.length;
  if (expectedLen > DEBUG_LAB_MAX_COMPARE_CHARS || actualLen > DEBUG_LAB_MAX_COMPARE_CHARS) {
    const exactQuickEqual =
      input.mode === 'text' &&
      expectedLen === actualLen &&
      input.expectedText === input.actualText;
    return {
      status: exactQuickEqual ? 'match' : 'truncated',
      truncated: !exactQuickEqual,
      summary: exactQuickEqual
        ? `Exact match (oversized output ${actualLen} chars; detailed diff skipped above ${DEBUG_LAB_MAX_COMPARE_CHARS} char cap).`
        : `Comparison exceeds ${DEBUG_LAB_MAX_COMPARE_CHARS} character diff cap (expected ${expectedLen}, actual ${actualLen}). Detailed diff was not silently passed.`,
      diffs: exactQuickEqual
        ? []
        : [
            {
              kind: 'mismatch',
              location: 'size-cap',
              expected: `${expectedLen} chars (preview: ${input.expectedText.slice(0, 120)})`,
              actual: `${actualLen} chars (preview: ${input.actualText.slice(0, 120)})`,
            },
          ],
    };
  }

  const activeOptTags: string[] = [];
  if (opts.normalizeNewlines) activeOptTags.push('CRLF=LF');
  if (opts.ignoreTrailingNewline) activeOptTags.push('trim-trailing-nl');
  if (opts.ignoreWhitespace) activeOptTags.push('ignore-ws');
  if (opts.caseInsensitive) activeOptTags.push('case-insensitive');
  if (opts.numericTolerance !== null) activeOptTags.push(`tol=${opts.numericTolerance}`);
  const optSuffix = activeOptTags.length > 0 ? ` [${activeOptTags.join(', ')}]` : ' [exact]';

  if (input.mode === 'json') {
    let expVal: unknown;
    let actVal: unknown;
    try {
      expVal = JSON.parse(input.expectedText);
    } catch (err) {
      return {
        status: 'invalid-json',
        summary: `Invalid expected JSON: ${err instanceof Error ? err.message : String(err)}`,
        diffs: [],
      };
    }
    try {
      actVal = JSON.parse(input.actualText);
    } catch (err) {
      return {
        status: 'invalid-json',
        summary: `Invalid actual JSON: ${err instanceof Error ? err.message : String(err)}`,
        diffs: [],
      };
    }

    const diffs: OutputDiffItem[] = [];
    const budget = { remaining: 5000, truncated: false };
    diffJsonValues(expVal, actVal, '', diffs, opts, budget);
    const nonMatch = diffs.filter((d) => d.kind !== 'match').length;
    if (budget.truncated && nonMatch === 0) {
      return {
        status: 'truncated',
        truncated: true,
        summary: `JSON diff reached 5000 node inspection cap${optSuffix}. Cannot confirm full match.`,
        diffs: diffs.slice(0, 200),
      };
    }
    return {
      status: nonMatch === 0 ? 'match' : 'mismatch',
      truncated: budget.truncated || undefined,
      summary:
        nonMatch === 0
          ? `JSON match (${diffs.length} matching field(s))${optSuffix}.`
          : `JSON mismatch (${nonMatch} differing field(s) out of ${diffs.length}${budget.truncated ? ', truncated' : ''})${optSuffix}.`,
      diffs: diffs.slice(0, 200),
    };
  }

  const expectedNorm = applyTextNormalization(input.expectedText, opts);
  const actualNorm = applyTextNormalization(input.actualText, opts);
  const expLines = expectedNorm.split('\n');
  const actLines = actualNorm.split('\n');
  const maxLines = Math.max(expLines.length, actLines.length);

  if (maxLines > DEBUG_LAB_MAX_COMPARE_LINES) {
    const exactEq = expectedNorm === actualNorm;
    return {
      status: exactEq ? 'match' : 'truncated',
      truncated: !exactEq,
      summary: exactEq
        ? `Text match (${maxLines} lines; line diff skipped above ${DEBUG_LAB_MAX_COMPARE_LINES} line cap)${optSuffix}.`
        : `Text exceeds ${DEBUG_LAB_MAX_COMPARE_LINES} line cap (expected ${expLines.length}, actual ${actLines.length}). Cannot confirm full match.`,
      diffs: [],
    };
  }

  const diffs: OutputDiffItem[] = [];
  let mismatchCount = 0;

  for (let i = 0; i < maxLines; i++) {
    const loc = `line ${i + 1}`;
    if (i >= expLines.length) {
      mismatchCount++;
      if (diffs.length < 250) diffs.push({ kind: 'added', location: loc, actual: actLines[i] });
    } else if (i >= actLines.length) {
      mismatchCount++;
      if (diffs.length < 250) diffs.push({ kind: 'removed', location: loc, expected: expLines[i] });
    } else {
      const eCmp = normalizeLineWhitespace(expLines[i], opts.ignoreWhitespace);
      const aCmp = normalizeLineWhitespace(actLines[i], opts.ignoreWhitespace);
      if (eCmp === aCmp) {
        if (diffs.length < 250) diffs.push({ kind: 'match', location: loc, expected: expLines[i], actual: actLines[i] });
      } else {
        mismatchCount++;
        if (diffs.length < 250) diffs.push({ kind: 'mismatch', location: loc, expected: expLines[i], actual: actLines[i] });
      }
    }
  }

  const truncated = maxLines > 250;
  return {
    status: mismatchCount === 0 ? 'match' : 'mismatch',
    truncated: truncated || undefined,
    summary:
      mismatchCount === 0
        ? `Text match (${maxLines} line(s))${optSuffix}.`
        : `Text mismatch (${mismatchCount} differing line(s) out of ${maxLines}${truncated ? '; showing first 250' : ''})${optSuffix}.`,
    diffs,
  };
}

export function summarizeLineDiff(beforeText: string, afterText: string): {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  rows: OutputDiffItem[];
} {
  const before = (beforeText ?? '').replace(/\r\n/g, '\n').split('\n');
  const after = (afterText ?? '').replace(/\r\n/g, '\n').split('\n');
  const max = Math.min(Math.max(before.length, after.length), 200);
  const rows: OutputDiffItem[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;
  for (let i = 0; i < max; i++) {
    const loc = `line ${i + 1}`;
    if (i >= before.length) {
      added++;
      rows.push({ kind: 'added', location: loc, actual: after[i] });
    } else if (i >= after.length) {
      removed++;
      rows.push({ kind: 'removed', location: loc, expected: before[i] });
    } else if (before[i] === after[i]) {
      unchanged++;
      rows.push({ kind: 'match', location: loc, expected: before[i], actual: after[i] });
    } else {
      changed++;
      rows.push({ kind: 'mismatch', location: loc, expected: before[i], actual: after[i] });
    }
  }
  return { added, removed, changed, unchanged, rows };
}

function redactJsonFields(value: unknown, fieldSet: Set<string>, path = ''): unknown {
  if (Array.isArray(value)) {
    return value.map((item, idx) => redactJsonFields(item, fieldSet, `${path}[${idx}]`));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const fullPath = path ? `${path}.${k}` : k;
      if (fieldSet.has(k) || fieldSet.has(fullPath) || fieldSet.has(k.toLowerCase())) {
        out[k] = REDACTED_MARKER;
      } else {
        out[k] = redactJsonFields(v, fieldSet, fullPath);
      }
    }
    return out;
  }
  return value;
}

function applyValueRedaction(text: string, values: string[]): string {
  let out = redactCommonSecrets(text);
  const sorted = values
    .map((v) => v.trim())
    .filter((v) => v.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const needle of sorted) {
    out = out.split(needle).join(REDACTED_MARKER);
  }
  return out;
}

export function buildRedactedComparisonExport(input: {
  mode: OutputCompareMode;
  status: OutputCompareStatus;
  options?: CompareOptions;
  truncated?: boolean;
  summary: string;
  expectedText: string;
  actualText: string;
  diffs: OutputDiffItem[];
  redactedFields: string[];
  redactedValues: string[];
}): ExportedComparisonPayload {
  const cleanFields = Array.from(
    new Set(input.redactedFields.map((f) => f.trim()).filter(Boolean)),
  );
  const cleanValues = Array.from(
    new Set(input.redactedValues.map((v) => v.trim()).filter(Boolean)),
  );
  const fieldSet = new Set([
    ...cleanFields,
    ...cleanFields.map((f) => f.toLowerCase()),
  ]);

  const redactStructuredOrText = (raw: string): string => {
    let working = raw;
    if (input.mode === 'json' && fieldSet.size > 0) {
      try {
        const parsed = JSON.parse(raw);
        working = JSON.stringify(redactJsonFields(parsed, fieldSet), null, 2);
      } catch {
        // Fallback to plain-text line/value redaction below
      }
    } else if (fieldSet.size > 0) {
      working = working
        .split('\n')
        .map((line) => {
          for (const field of cleanFields) {
            const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const re = new RegExp(`("${escaped}"|\\b${escaped}\\b)(\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;}\\]]+)`, 'gi');
            line = line.replace(re, `$1$2"${REDACTED_MARKER}"`);
          }
          return line;
        })
        .join('\n');
    }
    return applyValueRedaction(working, cleanValues);
  };

  const isFieldRedacted = (location: string): boolean => {
    if (fieldSet.size === 0) return false;
    const normalized = location.replace(/^\$\.?/, '');
    const leaf = normalized.split('.').pop()?.replace(/\[\d+\]$/, '') ?? '';
    return (
      fieldSet.has(normalized) ||
      fieldSet.has(normalized.toLowerCase()) ||
      fieldSet.has(leaf) ||
      fieldSet.has(leaf.toLowerCase())
    );
  };

  const sanitizedDiffs: OutputDiffItem[] = input.diffs.map((d) => {
    if (isFieldRedacted(d.location)) {
      return {
        kind: d.kind,
        location: d.location,
        ...(d.expected !== undefined ? { expected: REDACTED_MARKER } : {}),
        ...(d.actual !== undefined ? { actual: REDACTED_MARKER } : {}),
      };
    }
    return {
      kind: d.kind,
      location: d.location,
      ...(d.expected !== undefined ? { expected: applyValueRedaction(d.expected, cleanValues) } : {}),
      ...(d.actual !== undefined ? { actual: applyValueRedaction(d.actual, cleanValues) } : {}),
    };
  });

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    mode: input.mode,
    status: input.status,
    ...(input.options ? { options: input.options } : {}),
    ...(input.truncated ? { truncated: true } : {}),
    summary: applyValueRedaction(input.summary, cleanValues),
    expectedText: redactStructuredOrText(input.expectedText),
    actualText: redactStructuredOrText(input.actualText),
    diffs: sanitizedDiffs,
    redactionApplied: {
      fields: cleanFields,
      valueCount: cleanValues.length,
      autoSecretRedaction: true,
    },
  };
}

export function parseExportedComparison(rawJson: string): {
  ok: boolean;
  payload?: ExportedComparisonPayload;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid export JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Export file must be a JSON object.' };
  }
  const obj = parsed as Partial<ExportedComparisonPayload>;
  if (obj.schemaVersion !== 1) {
    return { ok: false, error: 'Unsupported comparison export schemaVersion.' };
  }
  if (
    (obj.mode !== 'text' && obj.mode !== 'json') ||
    typeof obj.expectedText !== 'string' ||
    typeof obj.actualText !== 'string' ||
    typeof obj.status !== 'string' ||
    !Array.isArray(obj.diffs)
  ) {
    return { ok: false, error: 'Export file is missing required comparison fields.' };
  }
  return { ok: true, payload: obj as ExportedComparisonPayload };
}

/** Resolves a simple dot/bracket JSON path (e.g. `user.name` or `items[0].id`). */
export function resolveJsonPath(root: unknown, pathExpr: string): { found: boolean; value: unknown } {
  const cleaned = pathExpr.trim().replace(/^\$\.?/, '');
  if (!cleaned) return { found: true, value: root };
  const tokens: Array<string | number> = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    if (m[1] !== undefined) tokens.push(m[1]);
    else if (m[2] !== undefined) tokens.push(Number(m[2]));
  }
  let cur: unknown = root;
  for (const tok of tokens) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return { found: false, value: undefined };
    }
    if (typeof tok === 'number') {
      if (!Array.isArray(cur) || tok < 0 || tok >= cur.length) {
        return { found: false, value: undefined };
      }
      cur = cur[tok];
    } else {
      if (!(tok in (cur as Record<string, unknown>))) {
        return { found: false, value: undefined };
      }
      cur = (cur as Record<string, unknown>)[tok];
    }
  }
  return { found: true, value: cur };
}

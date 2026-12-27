/**
 * Pure Expected vs Actual Output comparison & export redaction engine
 * (Issue #52 & #126). Zero DOM dependencies so Node tests execute the exact
 * production algorithm.
 */
import type {
  ExportedComparisonPayload,
  OutputCompareMode,
  OutputCompareStatus,
  OutputDiffItem,
} from './debugLabTypes.ts';

export const REDACTED_MARKER = '[REDACTED]';

export function redactCommonSecrets(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,})\b/g, '[REDACTED_TOKEN]')
    .replace(/(\b(?:x-api-key|api[-_]?key|secret|token|password)\s*[:=]\s*['"]?)[^\s'",}\]]+/gi, '$1[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/g, 'Bearer [REDACTED_TOKEN]');
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, '\n');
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
): void {
  if (Object.is(expected, actual)) {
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
      const childPath = `${path || '$'}[${i}]`;
      if (i >= expected.length) {
        diffs.push({ kind: 'added', location: childPath, actual: stableFormat(actual[i]) });
      } else if (i >= actual.length) {
        diffs.push({ kind: 'removed', location: childPath, expected: stableFormat(expected[i]) });
      } else {
        diffJsonValues(expected[i], actual[i], childPath, diffs);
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
      const childPath = path ? `${path}.${k}` : k;
      if (!(k in expRec)) {
        diffs.push({ kind: 'added', location: childPath, actual: stableFormat(actRec[k]) });
      } else if (!(k in actRec)) {
        diffs.push({ kind: 'removed', location: childPath, expected: stableFormat(expRec[k]) });
      } else {
        diffJsonValues(expRec[k], actRec[k], childPath, diffs);
      }
    }
    return;
  }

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
  runStatus?: 'running' | 'succeeded' | 'failed' | 'cancelled';
}): {
  status: OutputCompareStatus;
  summary: string;
  diffs: OutputDiffItem[];
} {
  if (input.runStatus === 'failed' || input.runStatus === 'cancelled') {
    return {
      status: 'run-failed',
      summary: `Cannot mark match: selected run status is "${input.runStatus}".`,
      diffs: [],
    };
  }

  if (input.actualText === null || input.actualText === undefined || input.actualText === '') {
    return {
      status: 'missing-output',
      summary: 'Actual run output is empty or missing.',
      diffs: [],
    };
  }

  const expectedNorm = normalizeText(input.expectedText);
  const actualNorm = normalizeText(input.actualText);

  if (input.mode === 'json') {
    let expVal: unknown;
    let actVal: unknown;
    try {
      expVal = JSON.parse(expectedNorm);
    } catch (err) {
      return {
        status: 'invalid-json',
        summary: `Invalid expected JSON: ${err instanceof Error ? err.message : String(err)}`,
        diffs: [],
      };
    }
    try {
      actVal = JSON.parse(actualNorm);
    } catch (err) {
      return {
        status: 'invalid-json',
        summary: `Invalid actual JSON: ${err instanceof Error ? err.message : String(err)}`,
        diffs: [],
      };
    }

    const diffs: OutputDiffItem[] = [];
    diffJsonValues(expVal, actVal, '', diffs);
    const nonMatch = diffs.filter((d) => d.kind !== 'match').length;
    return {
      status: nonMatch === 0 ? 'match' : 'mismatch',
      summary:
        nonMatch === 0
          ? `JSON match (${diffs.length} matching field(s)).`
          : `JSON mismatch (${nonMatch} differing field(s) out of ${diffs.length}).`,
      diffs: diffs.slice(0, 200),
    };
  }

  const expLines = expectedNorm.split('\n');
  const actLines = actualNorm.split('\n');
  const maxLines = Math.max(expLines.length, actLines.length);
  const diffs: OutputDiffItem[] = [];
  let mismatchCount = 0;

  for (let i = 0; i < maxLines; i++) {
    const loc = `line ${i + 1}`;
    if (i >= expLines.length) {
      mismatchCount++;
      diffs.push({ kind: 'added', location: loc, actual: actLines[i] });
    } else if (i >= actLines.length) {
      mismatchCount++;
      diffs.push({ kind: 'removed', location: loc, expected: expLines[i] });
    } else if (expLines[i] === actLines[i]) {
      diffs.push({ kind: 'match', location: loc, expected: expLines[i], actual: actLines[i] });
    } else {
      mismatchCount++;
      diffs.push({ kind: 'mismatch', location: loc, expected: expLines[i], actual: actLines[i] });
    }
  }

  return {
    status: mismatchCount === 0 ? 'match' : 'mismatch',
    summary:
      mismatchCount === 0
        ? `Exact text match (${maxLines} line(s)).`
        : `Text mismatch (${mismatchCount} differing line(s) out of ${maxLines}).`,
    diffs: diffs.slice(0, 200),
  };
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
      // Redact key=value / key: value lines matching field names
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

/**
 * Pure Design Token Diff & Alias Graph Engine (Issue #75).
 *
 * Zero DOM dependencies so Node tests run the exact production algorithm.
 * Supports W3C Design Token JSON (`$value`/`$type`), legacy `{ value, type }`,
 * and nested flat key/value JSON documents.
 *
 * Security & bounds:
 * - Never executes imported data.
 * - Strict byte, depth, and token-count caps.
 */

export const MAX_TOKEN_FILE_BYTES = 512 * 1024;
export const MAX_TOKEN_COUNT = 2000;
export const MAX_TOKEN_DEPTH = 12;

export interface ParsedToken {
  path: string;
  group: string;
  value: unknown;
  rawValue: string;
  type: string;
  aliasRef: string | null;
}

export interface TokenParseIssue {
  kind: 'invalid-json' | 'oversized' | 'missing-value' | 'duplicate-conflict' | 'max-depth' | 'max-tokens' | 'unresolved-alias' | 'circular-alias';
  path: string;
  message: string;
}

export interface ParsedTokenDocument {
  ok: boolean;
  tokens: Record<string, ParsedToken>;
  issues: TokenParseIssue[];
  resolvedValues: Record<string, string>;
  aliasChains?: Record<string, string[]>;
}

export type TokenDiffKind = 'added' | 'removed' | 'changed' | 'unchanged';

export interface TokenDiffEntry {
  path: string;
  group: string;
  kind: TokenDiffKind;
  beforeValue?: string;
  afterValue?: string;
  resolvedBeforeValue?: string;
  resolvedAfterValue?: string;
  beforeType?: string;
  afterType?: string;
  beforeAlias?: string | null;
  afterAlias?: string | null;
  beforeAliasChain?: string[];
  afterAliasChain?: string[];
  aliasIssues: string[];
}

export interface TokenDiffResult {
  ok: boolean;
  entries: TokenDiffEntry[];
  groups: string[];
  summary: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
    unresolvedAliases: number;
    circularAliases: number;
    parseIssues: number;
  };
  issues: TokenParseIssue[];
  error?: string;
}

const ALIAS_RE = /^\{([^{}]+)\}$/;

function extractAlias(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const m = ALIAS_RE.exec(val.trim());
  return m ? m[1].trim() : null;
}

function formatVal(val: unknown): string {
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function parseTokenJson(rawJson: string): ParsedTokenDocument {
  const issues: TokenParseIssue[] = [];
  const tokens: Record<string, ParsedToken> = {};
  const resolvedValues: Record<string, string> = {};

  if (typeof rawJson !== 'string' || rawJson.length > MAX_TOKEN_FILE_BYTES) {
    return {
      ok: false,
      tokens,
      resolvedValues,
      issues: [{ kind: 'oversized', path: '$', message: `Token document exceeds ${MAX_TOKEN_FILE_BYTES} bytes.` }],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      tokens,
      resolvedValues,
      issues: [{ kind: 'invalid-json', path: '$', message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      tokens,
      resolvedValues,
      issues: [{ kind: 'invalid-json', path: '$', message: 'Token root must be a JSON object.' }],
    };
  }

  let tokenCount = 0;

  const walk = (node: Record<string, unknown>, prefix: string, depth: number, inheritedType: string) => {
    if (depth > MAX_TOKEN_DEPTH) {
      issues.push({ kind: 'max-depth', path: prefix || '$', message: `Exceeded max nesting depth (${MAX_TOKEN_DEPTH}).` });
      return;
    }
    const localType = typeof node.$type === 'string' ? node.$type : inheritedType;

    for (const [key, val] of Object.entries(node)) {
      if (key.startsWith('$')) continue;
      if (tokenCount >= MAX_TOKEN_COUNT) {
        issues.push({ kind: 'max-tokens', path: prefix || '$', message: `Exceeded max token limit (${MAX_TOKEN_COUNT}).` });
        return;
      }
      const fullPath = prefix ? `${prefix}.${key}` : key;
      const group = prefix || '(root)';

      if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>;
        const hasW3C = '$value' in rec;
        const hasLegacy = 'value' in rec && Object.keys(rec).every((k) => k === 'value' || k === 'type' || k === 'description');
        if (hasW3C || hasLegacy) {
          const rawVal = hasW3C ? rec.$value : rec.value;
          const extraChildren = Object.keys(rec).filter((k) => !k.startsWith('$') && !(hasLegacy && (k === 'value' || k === 'type' || k === 'description')));
          if (extraChildren.length > 0) {
            issues.push({
              kind: 'duplicate-conflict',
              path: fullPath,
              message: `Token "${fullPath}" defines both a value and nested children (${extraChildren.join(', ')}).`,
            });
          }
          if (rawVal === undefined || rawVal === null || rawVal === '') {
            issues.push({ kind: 'missing-value', path: fullPath, message: `Token "${fullPath}" is missing a value.` });
          } else {
            const typeVal =
              typeof rec.$type === 'string'
                ? rec.$type
                : typeof rec.type === 'string'
                  ? rec.type
                  : localType || typeof rawVal;
            tokens[fullPath] = {
              path: fullPath,
              group,
              value: rawVal,
              rawValue: formatVal(rawVal),
              type: typeVal,
              aliasRef: extractAlias(rawVal),
            };
            tokenCount++;
          }
        } else {
          walk(rec, fullPath, depth + 1, localType);
        }
      } else if (val === undefined || val === null) {
        issues.push({ kind: 'missing-value', path: fullPath, message: `Token "${fullPath}" has empty/null value.` });
      } else {
        tokens[fullPath] = {
          path: fullPath,
          group,
          value: val,
          rawValue: formatVal(val),
          type: localType || typeof val,
          aliasRef: extractAlias(val),
        };
        tokenCount++;
      }
    }
  };

  walk(parsed as Record<string, unknown>, '', 0, '');

  // Resolve aliases with memoization & bounded depth to prevent exponential DAG blowup or cycles
  const resolvedMemo = new Map<string, string | null>();
  const cycleNodes = new Set<string>();
  const aliasChains: Record<string, string[]> = {};
  const MAX_ALIAS_DEPTH = 32;

  const resolveToken = (pathKey: string, stack: string[]): string | null => {
    if (resolvedMemo.has(pathKey)) {
      const cached = resolvedMemo.get(pathKey) ?? null;
      if (cached === null && stack.length === 0 && cycleNodes.has(pathKey)) {
        issues.push({
          kind: 'circular-alias',
          path: pathKey,
          message: `Circular alias detected involving "${pathKey}".`,
        });
      }
      return cached;
    }
    const tok = tokens[pathKey];
    if (!tok) return null;
    if (!tok.aliasRef) {
      resolvedMemo.set(pathKey, tok.rawValue);
      return tok.rawValue;
    }
    const ref = tok.aliasRef;
    if (stack.length >= MAX_ALIAS_DEPTH) {
      cycleNodes.add(pathKey);
      issues.push({
        kind: 'circular-alias',
        path: pathKey,
        message: `Alias chain exceeded max depth (${MAX_ALIAS_DEPTH}): ${[...stack, pathKey, ref].join(' -> ')}`,
      });
      resolvedMemo.set(pathKey, null);
      return null;
    }
    if (ref === pathKey || stack.includes(ref)) {
      const cycleStart = stack.indexOf(ref);
      const members = cycleStart >= 0 ? [...stack.slice(cycleStart), pathKey] : [pathKey];
      for (const m of members) cycleNodes.add(m);
      issues.push({
        kind: 'circular-alias',
        path: pathKey,
        message: `Circular alias detected: ${[...stack, pathKey, ref].join(' -> ')}`,
      });
      resolvedMemo.set(pathKey, null);
      return null;
    }
    if (!(ref in tokens)) {
      issues.push({
        kind: 'unresolved-alias',
        path: pathKey,
        message: `Unresolved alias "{${ref}}" referenced by "${pathKey}".`,
      });
      resolvedMemo.set(pathKey, null);
      return null;
    }
    const result = resolveToken(ref, [...stack, pathKey]);
    resolvedMemo.set(pathKey, result);
    return result;
  };

  for (const pathKey of Object.keys(tokens)) {
    const resolved = resolveToken(pathKey, []);
    if (resolved !== null) resolvedValues[pathKey] = resolved;
    if (tokens[pathKey].aliasRef) {
      const chain: string[] = [];
      const seen = new Set<string>([pathKey]);
      let cur: string | null = tokens[pathKey].aliasRef;
      while (cur && chain.length < MAX_ALIAS_DEPTH) {
        chain.push(cur);
        if (seen.has(cur) || !(cur in tokens)) break;
        seen.add(cur);
        cur = tokens[cur].aliasRef;
      }
      aliasChains[pathKey] = chain;
    }
  }

  return { ok: true, tokens, issues, resolvedValues, aliasChains };
}

export function diffDesignTokens(beforeJson: string, afterJson: string): TokenDiffResult {
  const before = parseTokenJson(beforeJson);
  const after = parseTokenJson(afterJson);
  if (!before.ok || !after.ok) {
    const issues = [...before.issues, ...after.issues];
    return {
      ok: false,
      entries: [],
      groups: [],
      summary: {
        added: 0,
        removed: 0,
        changed: 0,
        unchanged: 0,
        unresolvedAliases: 0,
        circularAliases: 0,
        parseIssues: issues.length,
      },
      issues,
      error: issues[0]?.message ?? 'Failed to parse token file(s).',
    };
  }

  const allPaths = Array.from(
    new Set([...Object.keys(before.tokens), ...Object.keys(after.tokens)]),
  ).sort();

  const issueByPath = new Map<string, string[]>();
  const combinedIssues = [...before.issues, ...after.issues];
  for (const iss of combinedIssues) {
    if (iss.kind === 'unresolved-alias' || iss.kind === 'circular-alias') {
      if (!issueByPath.has(iss.path)) issueByPath.set(iss.path, []);
      issueByPath.get(iss.path)!.push(iss.message);
    }
  }

  const entries: TokenDiffEntry[] = [];
  const groupSet = new Set<string>();
  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;

  for (const p of allPaths) {
    const b = before.tokens[p];
    const a = after.tokens[p];
    const group = a?.group ?? b?.group ?? '(root)';
    groupSet.add(group);
    const aliasIssues = Array.from(new Set(issueByPath.get(p) ?? []));

    if (!b && a) {
      added++;
      entries.push({
        path: p,
        group,
        kind: 'added',
        afterValue: a.rawValue,
        resolvedAfterValue: after.resolvedValues[p],
        afterType: a.type,
        afterAlias: a.aliasRef,
        afterAliasChain: after.aliasChains?.[p],
        aliasIssues,
      });
    } else if (b && !a) {
      removed++;
      entries.push({
        path: p,
        group,
        kind: 'removed',
        beforeValue: b.rawValue,
        resolvedBeforeValue: before.resolvedValues[p],
        beforeType: b.type,
        beforeAlias: b.aliasRef,
        beforeAliasChain: before.aliasChains?.[p],
        aliasIssues,
      });
    } else if (b && a) {
      const valChanged = b.rawValue !== a.rawValue || b.type !== a.type;
      if (valChanged) {
        changed++;
        entries.push({
          path: p,
          group,
          kind: 'changed',
          beforeValue: b.rawValue,
          afterValue: a.rawValue,
          resolvedBeforeValue: before.resolvedValues[p],
          resolvedAfterValue: after.resolvedValues[p],
          beforeType: b.type,
          afterType: a.type,
          beforeAlias: b.aliasRef,
          afterAlias: a.aliasRef,
          beforeAliasChain: before.aliasChains?.[p],
          afterAliasChain: after.aliasChains?.[p],
          aliasIssues,
        });
      } else {
        unchanged++;
        entries.push({
          path: p,
          group,
          kind: 'unchanged',
          beforeValue: b.rawValue,
          afterValue: a.rawValue,
          resolvedBeforeValue: before.resolvedValues[p],
          resolvedAfterValue: after.resolvedValues[p],
          beforeType: b.type,
          afterType: a.type,
          beforeAlias: b.aliasRef,
          afterAlias: a.aliasRef,
          beforeAliasChain: before.aliasChains?.[p],
          afterAliasChain: after.aliasChains?.[p],
          aliasIssues,
        });
      }
    }
  }

  return {
    ok: true,
    entries,
    groups: Array.from(groupSet).sort(),
    summary: {
      added,
      removed,
      changed,
      unchanged,
      unresolvedAliases: combinedIssues.filter((i) => i.kind === 'unresolved-alias').length,
      circularAliases: combinedIssues.filter((i) => i.kind === 'circular-alias').length,
      parseIssues: combinedIssues.filter((i) => i.kind !== 'unresolved-alias' && i.kind !== 'circular-alias').length,
    },
    issues: combinedIssues,
  };
}
